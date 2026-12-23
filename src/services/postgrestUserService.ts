import { GameSaveData, DiaryEntry } from '../types';
import { getPostgrestBaseUrl, isPostgrestEnabled, getPostgrestHeaders } from './postgrestConfig';
import { formatPostgrestError, POSTGREST_AUTH_ERROR_MESSAGE } from './postgrestMasterService';
import {
  extractBestProgressMap,
  mergeGameSaveWithServerRecord,
  mergeSnapshotArrays,
  deduplicateDiarySafe,
} from '../utils/dataSeparation';

export interface UserSaveRecord {
  user_id: string;
  version: number;
  revision?: number;
  updated_at: string;
  stats: any;
  inventory: any;
  rewards: any;
  nyan_progress: Record<string, any>;
  diary: DiaryEntry[];
  raw_save?: any;
}

export interface UserSaveHistoryRecord {
  id: number;
  user_id: string;
  revision: number;
  operation: string;
  reason?: string | null;
  discovered_count: number;
  diary_count: number;
  version?: number;
  stats: any;
  inventory: any;
  rewards: any;
  nyan_progress: Record<string, any>;
  diary: DiaryEntry[];
  raw_save?: any;
  original_updated_at?: string;
  archived_at: string;
}

export type FetchUserSaveResult =
  | { status: 'found'; record: UserSaveRecord }
  | { status: 'not_found' }
  | { status: 'auth_error'; error: string; httpStatus: 401 }
  | { status: 'network_error'; error: string; httpStatus?: number };

export interface SaveUserSaveOptions {
  /** 明示的な初期化リセット時のみ true（通常保存では必ず false） */
  forceReset?: boolean;
  /** ページ離脱時（beforeunload / pagehide）の keepalive 送信 */
  keepalive?: boolean;
}

export interface SaveUserSaveResult {
  success: boolean;
  error?: string;
  status?: number;
  revision?: number;
  /** 競合・後退検知によりサーバー最新データと有利マージされた場合、マージ後の最新データ */
  mergedSave?: GameSaveData;
  wasMergedWithServer?: boolean;
  usedRpc?: boolean;
}

let lastPostgrestAuthError: string | null = null;
const postgrestAuthErrorListeners = new Set<(error: string | null) => void>();

// Per-user optimistic lock revision cache
const userRevisionMap = new Map<string, number>();

// Per-user serialized write queue (prevents POST / PATCH race conditions)
const userWriteQueues = new Map<string, Promise<any>>();

// Capability cache for PostgreSQL RPC & history table (graceful fallback before SQL migration)
let rpcSupportState: 'unknown' | 'available' | 'unavailable' = 'unknown';
let historyTableSupportState: 'unknown' | 'available' | 'unavailable' = 'unknown';

export function getKnownUserRevision(userId: string): number | null {
  const cleanId = userId?.trim().toLowerCase();
  if (!cleanId) return null;
  return userRevisionMap.get(cleanId) ?? null;
}

export function setKnownUserRevision(userId: string, revision: number | null | undefined): void {
  const cleanId = userId?.trim().toLowerCase();
  if (!cleanId) return;
  if (typeof revision === 'number' && Number.isFinite(revision) && revision > 0) {
    userRevisionMap.set(cleanId, revision);
  }
}

export function clearKnownUserRevision(userId?: string): void {
  if (!userId) {
    userRevisionMap.clear();
    return;
  }
  userRevisionMap.delete(userId.trim().toLowerCase());
}

export function getPostgrestDbProtectionStatus(): {
  rpcAvailable: boolean | null;
  historyTableAvailable: boolean | null;
} {
  return {
    rpcAvailable: rpcSupportState === 'unknown' ? null : rpcSupportState === 'available',
    historyTableAvailable:
      historyTableSupportState === 'unknown' ? null : historyTableSupportState === 'available',
  };
}

export function getPostgrestAuthError(): string | null {
  return lastPostgrestAuthError;
}

export function clearPostgrestAuthError(): void {
  if (lastPostgrestAuthError !== null) {
    lastPostgrestAuthError = null;
    postgrestAuthErrorListeners.forEach((cb) => {
      try { cb(null); } catch {}
    });
  }
}

export function reportPostgrestAuthError(message: string = POSTGREST_AUTH_ERROR_MESSAGE): void {
  if (lastPostgrestAuthError !== message) {
    lastPostgrestAuthError = message;
    postgrestAuthErrorListeners.forEach((cb) => {
      try { cb(message); } catch {}
    });
  }
}

export function subscribePostgrestAuthError(listener: (error: string | null) => void): () => void {
  postgrestAuthErrorListeners.add(listener);
  return () => {
    postgrestAuthErrorListeners.delete(listener);
  };
}

/**
 * 同一ユーザーに対するクラウド書き込みを完全直列化し、レースコンディションを防ぐ。
 */
function enqueueUserWrite<T>(userId: string, task: () => Promise<T>): Promise<T> {
  const cleanId = userId.trim().toLowerCase();
  const prev = userWriteQueues.get(cleanId) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(() => task());
  userWriteQueues.set(cleanId, next);
  next.finally(() => {
    if (userWriteQueues.get(cleanId) === next) {
      userWriteQueues.delete(cleanId);
    }
  });
  return next;
}

/**
 * GameSaveData から DB 保存用の nyan_progress 辞書を安全に生成する。
 * discoveryDate を含め、characters / nyanProgress どちらからも欠落なく抽出する。
 */
function buildNyanProgressPayload(saveData: GameSaveData): Record<string, any> {
  const mergedProgress = extractBestProgressMap(saveData);
  const memoMap = new Map<number, string>();
  if (Array.isArray(saveData.characters)) {
    for (const c of saveData.characters) {
      if (c && c.no && (c as any).memo) {
        memoMap.set(Number(c.no), String((c as any).memo));
      }
    }
  }

  const nyanProgressMap: Record<string, any> = {};
  for (const [key, prog] of Object.entries(mergedProgress)) {
    const no = Number(key);
    if (!no || !prog) continue;
    const entry: Record<string, any> = {
      discovered: Boolean(prog.discovered),
      friendshipLevel: Math.max(1, prog.friendshipLevel || 1),
      lastMetAt: prog.lastMetAt || 0,
      playCount: prog.playCount || 0,
    };
    if (prog.discoveryDate) {
      entry.discoveryDate = prog.discoveryDate;
    }
    const memo = memoMap.get(no);
    if (memo) {
      entry.memo = memo;
    }
    nyanProgressMap[String(no)] = entry;
  }

  return nyanProgressMap;
}

function buildCompactKenchikoForCloud(kenchiko: any): Record<string, any> {
  const copy: Record<string, any> = { ...(kenchiko || {}) };
  // Base64画像が巨大な場合はクラウド行の肥大化を防ぐ（URLはそのまま保持）
  if (typeof copy.customImageUrl === 'string' && copy.customImageUrl.startsWith('data:') && copy.customImageUrl.length > 50000) {
    delete copy.customImageUrl;
  }
  return copy;
}

function readLocalSnapshotsForUser(cleanId: string): any[] {
  try {
    if (typeof window === 'undefined') return [];
    const raw = localStorage.getItem(`kenchiko_snapshots_${cleanId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * 厳密なステータス付きでユーザーセーブデータを取得する。
 * 「本当に新規（not_found）」と「認証エラー／通信エラー」を明確に区別する。
 */
export async function fetchUserSaveDetailed(userId: string): Promise<FetchUserSaveResult> {
  if (!isPostgrestEnabled() || !userId) {
    return { status: 'network_error', error: 'PostgREST disabled or invalid user ID' };
  }
  const baseUrl = getPostgrestBaseUrl();
  const cleanId = encodeURIComponent(userId.trim().toLowerCase());

  try {
    const res = await fetch(`${baseUrl}/user_saves?user_id=eq.${cleanId}&limit=1`, {
      method: 'GET',
      headers: getPostgrestHeaders({
        'Accept': 'application/json',
      }),
    });

    if (!res.ok) {
      if (res.status === 401) {
        reportPostgrestAuthError(POSTGREST_AUTH_ERROR_MESSAGE);
        console.warn(`[Synology] ${POSTGREST_AUTH_ERROR_MESSAGE} (user_saves read: ${userId})`);
        return { status: 'auth_error', error: POSTGREST_AUTH_ERROR_MESSAGE, httpStatus: 401 };
      }
      const errText = await res.text().catch(() => '');
      console.warn(`[Synology] Failed to fetch user save for ${userId}: HTTP ${res.status}`);
      return {
        status: 'network_error',
        error: formatPostgrestError(res.status, errText, 'user_saves'),
        httpStatus: res.status,
      };
    }

    clearPostgrestAuthError();
    const rows: UserSaveRecord[] = await res.json();
    if (!Array.isArray(rows) || rows.length === 0) {
      console.log(`[Synology] No existing save record found for user "${userId}".`);
      return { status: 'not_found' };
    }

    const record = rows[0];
    if (typeof record.revision === 'number' && record.revision > 0) {
      setKnownUserRevision(userId, record.revision);
    }

    console.log(`[Synology] 🐾 ユーザー "${userId}" のセーブデータを取得しました (rev:${record.revision ?? '-'}, 絵日記: ${record.diary?.length || 0}件)`);
    return { status: 'found', record };
  } catch (err: any) {
    console.warn(`[Synology] Network error fetching user save for ${userId}:`, err);
    return {
      status: 'network_error',
      error: err?.message || 'ネットワーク接続エラー',
    };
  }
}

/**
 * Fetch user save progress from Synology PostgreSQL (backward-compatible wrapper)
 */
export async function fetchUserSaveFromPostgrest(userId: string): Promise<UserSaveRecord | null> {
  const result = await fetchUserSaveDetailed(userId);
  return result.status === 'found' ? result.record : null;
}

/**
 * RPC api.save_user_progress を呼び出して安全に保存を試みる。
 * DB側にRPCがまだ未導入（404 / PGRST202）の場合は { fallbackNeeded: true } を返す。
 */
async function callSaveUserProgressRpc(
  cleanId: string,
  saveData: GameSaveData,
  expectedRevision: number | null,
  forceReset: boolean,
  keepalive: boolean,
  snapshotsToSend?: any[]
): Promise<{
  fallbackNeeded?: boolean;
  result?: SaveUserSaveResult;
  conflictServerRecord?: UserSaveRecord;
  conflictReason?: string;
}> {
  const baseUrl = getPostgrestBaseUrl();
  const nyanProgressMap = buildNyanProgressPayload(saveData);
  const rawSaveObj: Record<string, any> = {
    kenchiko: buildCompactKenchikoForCloud(saveData.kenchiko),
    lastSaved: Date.now(),
  };
  if (Array.isArray(snapshotsToSend) && snapshotsToSend.length > 0 && !keepalive) {
    rawSaveObj.snapshots = snapshotsToSend;
  }

  const rpcBody = {
    p_user_id: cleanId,
    p_expected_revision: forceReset ? null : expectedRevision,
    p_force_reset: forceReset,
    p_version: saveData.version || 1,
    p_stats: saveData.stats || {},
    p_inventory: Array.isArray(saveData.inventory) ? saveData.inventory : [],
    p_rewards: saveData.rewards || {},
    p_nyan_progress: nyanProgressMap,
    p_diary: deduplicateDiarySafe(saveData.diary || []),
    p_raw_save: rawSaveObj,
  };

  const bodyStr = JSON.stringify(rpcBody);
  const useKeepalive = keepalive && bodyStr.length < 60000;

  const res = await fetch(`${baseUrl}/rpc/save_user_progress`, {
    method: 'POST',
    headers: getPostgrestHeaders({
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    }),
    body: bodyStr,
    ...(useKeepalive ? { keepalive: true } : {}),
  });

  if (res.status === 404) {
    const errText = await res.text().catch(() => '');
    if (errText.includes('PGRST202') || errText.includes('save_user_progress') || !errText) {
      rpcSupportState = 'unavailable';
      return { fallbackNeeded: true };
    }
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (errText.includes('PGRST202')) {
      rpcSupportState = 'unavailable';
      return { fallbackNeeded: true };
    }
    const formattedError = formatPostgrestError(res.status, errText, 'user_saves');
    if (res.status === 401) {
      reportPostgrestAuthError(formattedError);
    }
    return {
      result: { success: false, error: formattedError, status: res.status },
    };
  }

  rpcSupportState = 'available';
  clearPostgrestAuthError();

  const data = await res.json().catch(() => null);
  if (!data || typeof data !== 'object') {
    return { result: { success: true, status: res.status, usedRpc: true } };
  }

  if (data.status === 'saved' || data.status === 'created' || data.status === 'reset') {
    if (typeof data.revision === 'number') {
      setKnownUserRevision(cleanId, data.revision);
    }
    console.log(
      `[Synology] 💾 安全保存RPC (${data.status}) 完了: "${cleanId}" (rev:${data.revision ?? '-'})`
    );
    return {
      result: {
        success: true,
        status: res.status,
        revision: data.revision,
        usedRpc: true,
      },
    };
  }

  if (data.status === 'conflict' || data.status === 'regression_blocked') {
    const serverRecord = data.server_record as UserSaveRecord | undefined;
    if (typeof data.revision === 'number') {
      setKnownUserRevision(cleanId, data.revision);
    }
    console.warn(
      `[Synology] 🛡️ サーバー保護発動 (${data.status}): ${data.reason || '競合または進行度後退を検知'} — 有利マージで自動修復します`
    );
    return {
      conflictServerRecord: serverRecord,
      conflictReason: data.reason || data.status,
    };
  }

  return {
    result: {
      success: false,
      error: data.reason || '安全保存RPCエラー',
      status: res.status,
      usedRpc: true,
    },
  };
}

/**
 * RPC未導入環境向けの安全フォールバック保存。
 * 書き込み前に必ずサーバー最新行を取得して有利マージし、
 * 別ブラウザの空スナップショットや古いデータによる破壊的上書きを防ぐ。
 */
async function fallbackSafeDirectUpsert(
  cleanId: string,
  saveData: GameSaveData,
  options: SaveUserSaveOptions
): Promise<SaveUserSaveResult> {
  const baseUrl = getPostgrestBaseUrl();
  let effectiveSave = saveData;
  let mergedWithServer = false;
  let existingServerSnapshots: any[] = [];

  if (!options.forceReset && !options.keepalive) {
    const serverFetch = await fetchUserSaveDetailed(cleanId);
    if (serverFetch.status === 'auth_error') {
      return { success: false, error: serverFetch.error, status: 401 };
    }
    if (serverFetch.status === 'network_error') {
      // サーバー状態を確認できないまま無条件UPSERTすると破壊の原因になるため安全に中止
      return {
        success: false,
        error: serverFetch.error || 'サーバー状態を確認できないため上書きを中止しました',
        status: serverFetch.httpStatus,
      };
    }
    if (serverFetch.status === 'found') {
      const serverRec = serverFetch.record;
      existingServerSnapshots = Array.isArray(serverRec.raw_save?.snapshots)
        ? serverRec.raw_save.snapshots
        : [];
      effectiveSave = mergeGameSaveWithServerRecord(saveData, serverRec);
      mergedWithServer = true;
    }
  }

  const nyanProgressMap = buildNyanProgressPayload(effectiveSave);
  const localSnapshots = options.forceReset ? [] : readLocalSnapshotsForUser(cleanId);
  const mergedSnapshots = options.forceReset
    ? undefined
    : mergeSnapshotArrays(
        Array.isArray((effectiveSave as any).snapshots) ? (effectiveSave as any).snapshots : localSnapshots,
        existingServerSnapshots
      );

  const rawSaveObj: Record<string, any> = {
    kenchiko: buildCompactKenchikoForCloud(effectiveSave.kenchiko),
    lastSaved: Date.now(),
  };
  if (mergedSnapshots && mergedSnapshots.length > 0 && !options.keepalive) {
    rawSaveObj.snapshots = mergedSnapshots;
  }

  const payload = {
    user_id: cleanId,
    version: effectiveSave.version || 1,
    updated_at: new Date().toISOString(),
    stats: effectiveSave.stats || {},
    inventory: Array.isArray(effectiveSave.inventory) ? effectiveSave.inventory : [],
    rewards: effectiveSave.rewards || {},
    nyan_progress: nyanProgressMap,
    diary: deduplicateDiarySafe(effectiveSave.diary || []),
    raw_save: rawSaveObj,
  };

  const bodyStr = JSON.stringify(payload);
  const useKeepalive = Boolean(options.keepalive) && bodyStr.length < 60000;

  const res = await fetch(`${baseUrl}/user_saves`, {
    method: 'POST',
    headers: getPostgrestHeaders({
      'Content-Type': 'application/json',
      'Prefer': 'resolution=merge-duplicates',
    }),
    body: bodyStr,
    ...(useKeepalive ? { keepalive: true } : {}),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const formattedError = formatPostgrestError(res.status, errText, 'user_saves');
    if (res.status === 401) {
      reportPostgrestAuthError(formattedError);
    }
    console.warn(`[Synology] Save failed for ${cleanId}: HTTP ${res.status} - ${errText}`);
    return { success: false, error: formattedError, status: res.status };
  }

  clearPostgrestAuthError();
  console.log(`[Synology] 💾 ユーザー "${cleanId}" のセーブデータを安全保存しました (マージ: ${mergedWithServer ? 'あり' : '新規/強制'})`);
  return {
    success: true,
    status: res.status,
    mergedSave: mergedWithServer ? effectiveSave : undefined,
    wasMergedWithServer: mergedWithServer,
    usedRpc: false,
  };
}

/**
 * Save user save progress to Synology PostgreSQL safely:
 * 1. Serialized per user to prevent race conditions
 * 2. Prefers PostgreSQL RPC `api.save_user_progress` (optimistic lock + server-side regression guard + DB trigger history)
 * 3. On conflict or regression block, automatically performs Advantageous Merge with server record and retries once
 * 4. If RPC is not installed yet on Synology, falls back to pre-fetch & Advantageous Merge upsert
 */
export async function saveUserSaveToPostgrest(
  userId: string,
  saveData: GameSaveData,
  options: SaveUserSaveOptions = {}
): Promise<SaveUserSaveResult> {
  if (!isPostgrestEnabled() || !userId) {
    return { success: false, error: 'PostgREST disabled or invalid user ID' };
  }

  const cleanId = userId.trim().toLowerCase();

  const executeSave = async (): Promise<SaveUserSaveResult> => {
    try {
      const localSnaps = options.forceReset ? undefined : readLocalSnapshotsForUser(cleanId);

      // 1. Try PostgreSQL safe RPC first (if available or not yet probed)
      if (rpcSupportState !== 'unavailable') {
        const expectedRev = getKnownUserRevision(cleanId);
        const firstAttempt = await callSaveUserProgressRpc(
          cleanId,
          saveData,
          expectedRev,
          Boolean(options.forceReset),
          Boolean(options.keepalive),
          localSnaps
        );

        if (!firstAttempt.fallbackNeeded) {
          if (firstAttempt.result) {
            return firstAttempt.result;
          }

          // Conflict or Regression Blocked -> Advantageous Merge with server_record and retry ONCE
          if (firstAttempt.conflictServerRecord && !options.keepalive) {
            const serverRec = firstAttempt.conflictServerRecord;
            const mergedSave = mergeGameSaveWithServerRecord(saveData, serverRec);
            const serverSnaps = Array.isArray(serverRec.raw_save?.snapshots)
              ? serverRec.raw_save.snapshots
              : [];
            const mergedSnaps = mergeSnapshotArrays(localSnaps, serverSnaps);
            const latestRev =
              typeof serverRec.revision === 'number'
                ? serverRec.revision
                : getKnownUserRevision(cleanId);

            const retryAttempt = await callSaveUserProgressRpc(
              cleanId,
              mergedSave,
              latestRev,
              false,
              false,
              mergedSnaps
            );

            if (retryAttempt.result?.success) {
              return {
                ...retryAttempt.result,
                mergedSave,
                wasMergedWithServer: true,
              };
            }
            return (
              retryAttempt.result || {
                success: false,
                error: retryAttempt.conflictReason || '競合解決後の再保存に失敗しました',
              }
            );
          }

          return {
            success: false,
            error: firstAttempt.conflictReason || '競合または進行度後退により保存がブロックされました',
          };
        }
      }

      // 2. Fallback when RPC migration SQL hasn't been applied on Synology yet
      return await fallbackSafeDirectUpsert(cleanId, saveData, options);
    } catch (err: any) {
      console.error(`[Synology] Error saving user data for ${cleanId}:`, err);
      return { success: false, error: err?.message || String(err) };
    }
  };

  // Page exit keepalive fires immediately without waiting in an async queue
  if (options.keepalive) {
    return executeSave();
  }

  return enqueueUserWrite(cleanId, executeSave);
}

/**
 * Fetch immutable PostgreSQL trigger-archived history records from api.user_save_history
 */
export async function fetchHistoryFromCloudDb(
  userId: string,
  limit: number = 50
): Promise<UserSaveHistoryRecord[]> {
  if (!isPostgrestEnabled() || !userId || historyTableSupportState === 'unavailable') return [];
  const baseUrl = getPostgrestBaseUrl();
  const cleanId = encodeURIComponent(userId.trim().toLowerCase());

  try {
    const res = await fetch(
      `${baseUrl}/user_save_history?user_id=eq.${cleanId}&order=archived_at.desc&limit=${limit}`,
      {
        method: 'GET',
        headers: getPostgrestHeaders({
          'Accept': 'application/json',
        }),
      }
    );

    if (res.status === 404) {
      historyTableSupportState = 'unavailable';
      return [];
    }

    if (!res.ok) {
      if (res.status === 401) {
        reportPostgrestAuthError(POSTGREST_AUTH_ERROR_MESSAGE);
      }
      return [];
    }

    historyTableSupportState = 'available';
    clearPostgrestAuthError();
    const rows: UserSaveHistoryRecord[] = await res.json();
    return Array.isArray(rows) ? rows : [];
  } catch (err) {
    console.warn(`[Synology] Error fetching user_save_history for ${userId}:`, err);
    return [];
  }
}

/**
 * Record an explicit manual snapshot in api.user_save_history via RPC (if installed)
 */
export async function recordManualSnapshotInHistory(
  userId: string,
  reason: string
): Promise<boolean> {
  if (!isPostgrestEnabled() || !userId || rpcSupportState === 'unavailable') return false;
  const baseUrl = getPostgrestBaseUrl();
  const cleanId = userId.trim().toLowerCase();

  try {
    const res = await fetch(`${baseUrl}/rpc/record_manual_user_snapshot`, {
      method: 'POST',
      headers: getPostgrestHeaders({
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      }),
      body: JSON.stringify({
        p_user_id: cleanId,
        p_reason: reason || '手動スナップショット',
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Fetch all registered users from Synology PostgreSQL
 */
export async function fetchAllUsersFromPostgrest(): Promise<UserSaveRecord[]> {
  if (!isPostgrestEnabled()) return [];
  const baseUrl = getPostgrestBaseUrl();

  try {
    const res = await fetch(`${baseUrl}/user_saves?order=updated_at.desc`, {
      method: 'GET',
      headers: getPostgrestHeaders({
        'Accept': 'application/json',
      }),
    });

    if (!res.ok) {
      if (res.status === 401) {
        reportPostgrestAuthError(POSTGREST_AUTH_ERROR_MESSAGE);
        console.warn(`[Synology] ${POSTGREST_AUTH_ERROR_MESSAGE} (user_saves list)`);
      } else {
        console.warn(`[Synology] Failed to fetch all user saves: HTTP ${res.status}`);
      }
      return [];
    }

    clearPostgrestAuthError();
    const rows: UserSaveRecord[] = await res.json();
    return Array.isArray(rows) ? rows : [];
  } catch (err) {
    console.warn('[Synology] Error fetching all user saves:', err);
    return [];
  }
}

/**
 * Delete a user save record from Synology PostgreSQL
 */
export async function deleteUserFromPostgrest(
  userId: string
): Promise<{ success: boolean; error?: string; status?: number }> {
  if (!isPostgrestEnabled() || !userId) {
    return { success: false, error: 'PostgREST disabled or invalid user ID' };
  }

  const baseUrl = getPostgrestBaseUrl();
  const cleanId = encodeURIComponent(userId.trim().toLowerCase());

  return enqueueUserWrite(userId, async () => {
    try {
      const res = await fetch(`${baseUrl}/user_saves?user_id=eq.${cleanId}`, {
        method: 'DELETE',
        headers: getPostgrestHeaders({
          'Accept': 'application/json',
        }),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const formattedError = formatPostgrestError(res.status, errText, 'user_saves');
        if (res.status === 401) {
          reportPostgrestAuthError(formattedError);
        }
        return { success: false, error: formattedError, status: res.status };
      }

      clearKnownUserRevision(userId);
      clearPostgrestAuthError();
      console.log(`[Synology] 🗑️ ユーザー "${userId}" をSynology PostgreSQLから削除しました`);
      return { success: true, status: res.status };
    } catch (err: any) {
      console.error(`[Synology] Error deleting user ${userId}:`, err);
      return { success: false, error: err?.message || String(err) };
    }
  });
}

/**
 * Save user snapshots directly into Synology PostgreSQL (user_saves.raw_save.snapshots)
 * Serialized in the user write queue and merged with existing cloud snapshots so snapshots are never wiped.
 */
export async function saveSnapshotsToCloudDb(
  userId: string,
  snapshots: any[]
): Promise<boolean> {
  if (!isPostgrestEnabled() || !userId || !Array.isArray(snapshots) || snapshots.length === 0) {
    return false;
  }
  const baseUrl = getPostgrestBaseUrl();
  const cleanId = encodeURIComponent(userId.trim().toLowerCase());

  return enqueueUserWrite(userId, async () => {
    try {
      const fetchRes = await fetchUserSaveDetailed(userId);
      if (fetchRes.status !== 'found') return false;
      const current = fetchRes.record;

      const existingCloudSnaps = Array.isArray(current.raw_save?.snapshots)
        ? current.raw_save.snapshots
        : [];
      const mergedSnapshots = mergeSnapshotArrays(snapshots, existingCloudSnaps).slice(0, 30);

      const updatedRawSave = {
        ...(current.raw_save || {}),
        snapshots: mergedSnapshots,
        lastSaved: Date.now(),
      };

      const res = await fetch(`${baseUrl}/user_saves?user_id=eq.${cleanId}`, {
        method: 'PATCH',
        headers: getPostgrestHeaders({
          'Content-Type': 'application/json',
          'Prefer': 'return=minimal',
        }),
        body: JSON.stringify({
          raw_save: updatedRawSave,
          updated_at: new Date().toISOString(),
        }),
      });

      if (res.ok) {
        clearPostgrestAuthError();
        console.log(`[Synology] 📸 スナップショット ${mergedSnapshots.length}件をSynology PostgreSQLに安全永続化しました`);
        return true;
      }
      if (res.status === 401) {
        reportPostgrestAuthError(POSTGREST_AUTH_ERROR_MESSAGE);
        console.warn(`[Synology] ${POSTGREST_AUTH_ERROR_MESSAGE} (user_saves snapshot PATCH)`);
      }
    } catch (err) {
      console.warn(`[Synology] Error saving snapshots to cloud DB for ${userId}:`, err);
    }
    return false;
  });
}

/**
 * Fetch snapshots directly from Synology PostgreSQL (user_saves.raw_save.snapshots)
 */
export async function fetchSnapshotsFromCloudDb(userId: string): Promise<any[] | null> {
  if (!isPostgrestEnabled() || !userId) return null;
  try {
    const res = await fetchUserSaveDetailed(userId);
    if (res.status === 'found' && res.record.raw_save && Array.isArray(res.record.raw_save.snapshots)) {
      return res.record.raw_save.snapshots;
    }
  } catch (err) {
    console.warn(`[Synology] Error fetching snapshots from cloud DB for ${userId}:`, err);
  }
  return null;
}

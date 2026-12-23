// User management and persistence service for Multi-user support via query parameters (?user=yumi etc.)

import { GameSaveData, NyanCharacter, KenchikoAsobi, OuenItem, OuenCategory } from '../types';
import { DEFAULT_INITIAL_STATE } from './storage';
import { INITIAL_NYANS } from '../data/defaultNyans';
import { INITIAL_ASOBI_LIST } from '../data/defaultAsobi';
import { INITIAL_ITEMS } from '../data/items';
import { reconstructGameSaveData } from './cloudSync';
import {
  fetchAllUsersFromPostgrest,
  fetchUserSaveDetailed,
  saveUserSaveToPostgrest,
  deleteUserFromPostgrest,
} from './postgrestUserService';
import { cleanseMasterCharacters, createCompactLocalSave } from '../utils/dataSeparation';

export const DEFAULT_GLOBAL_DOC_ID = 'ken-chiko-global-master';
export const USER_LOCAL_KEY_PREFIX = 'kenchiko_save_state_user_';
const ACTIVE_USER_STORAGE_KEY = 'kenchiko_active_user_id';
const KNOWN_USERS_STORAGE_KEY = 'kenchiko_known_user_ids_list';

/**
 * Standard user accounts for the application:
 * - default: 基本ユーザー
 * - yumi: ゆみさん
 * - chiko: ちこ
 */
export const DEFAULT_USER_IDS = ['default', 'yumi', 'chiko'] as const;

/**
 * System and master data document IDs that must NEVER be treated as user accounts.
 */
export const SYSTEM_DOC_IDS = [
  DEFAULT_GLOBAL_DOC_ID, // 'ken-chiko-global-master'
  'ken-chiko-global-state', // legacy master doc
  'ken-chiko-master-meta',
  'ken-chiko-master-nyans',
  'nyanko_stories_meta',
] as const;

/**
 * Checks if a given userId or document ID represents system metadata or an internal system document.
 * Also strictly excludes banned/purged accounts such as 'kensuke'.
 */
export function isSystemUserId(userId: string | null | undefined): boolean {
  if (!userId) return false;
  const lower = userId.trim().toLowerCase();
  if (
    lower === 'kensuke' ||
    lower === 'global' ||
    lower === 'system' ||
    lower === DEFAULT_GLOBAL_DOC_ID.toLowerCase() ||
    lower === 'ken-chiko-master-meta' ||
    lower === 'ken-chiko-master-nyans' ||
    lower === 'nyanko_stories_meta' ||
    lower.startsWith('ken-chiko-master-') ||
    lower.startsWith('ken-chiko-global-') ||
    lower.startsWith('nyanko_story') ||
    lower.startsWith('nyanko_stories') ||
    lower.startsWith('master-')
  ) {
    return true;
  }
  return false;
}

export interface UserCompanionSummary {
  nyanId: number | null;
  name: string;
  reading?: string;
  motif?: string;
  imageUrl?: string;
}

export interface UserDetailData {
  userId: string;
  docId: string;
  isCurrent: boolean;
  source: 'firestore' | 'local' | 'both';
  lastSaved: number;
  updatedAt?: string;
  dataSizeEstimate: number; // in bytes
  kenchiko: {
    currentLocation: string;
    targetLocation: string | null;
    transportMethod: string | null;
    currentActivityTitle: string;
    monologue: string;
    currentCompanionNyanId: number | null;
    totalPlayTimeSec: number;
  };
  companionNyan: UserCompanionSummary | null;
  discoveredCount: number;
  totalNyans: number;
  discoveredNyans: Array<{
    no: number;
    name: string;
    reading?: string;
    motif?: string;
    friendshipLevel: number;
    playCount: number;
    discoveryDate?: string;
    imageUrl?: string;
  }>;
  inventoryCount: number;
  inventory: Array<{
    id: string;
    name: string;
    category: string;
    count: number;
    icon: string;
    effectText?: string;
  }>;
  diaryCount: number;
  diaries: Array<{
    id: string;
    timestamp: number;
    dateFormatted: string;
    locationName: string;
    activityTitle: string;
    nyanName: string | null;
    text: string;
  }>;
  ticketCount: number;
  totalTicketCount: number;
  rewards: {
    points: number;
    lifetimePoints: number;
    ticketCount: number;
    totalTicketCount: number;
    usedTicketCount: number;
    ticketsByType: {
      karuchieratan: number;
      nyanko_book: number;
      combini_snack: number;
    };
    tickets: Array<{
      id: string;
      type: string;
      title: string;
      description: string;
      rarity: string;
      obtainedAt: number;
      isUsed: boolean;
      usedAt?: number;
    }>;
    claimedSpecialGiftIds?: string[];
  };
  stats: {
    totalEncounters: number;
    totalSnacksEaten: number;
    totalNapMinutes: number;
    totalTrips: number;
  };
  rawSaveData: GameSaveData;
}

/**
 * Completely purges and erases @kensuke from all client storages and remote DB
 */
export function purgeKensukeAccount(): void {
  if (typeof window === 'undefined') return;
  try {
    // 1. Purge direct local storage keys
    localStorage.removeItem('kenchiko_save_state_user_kensuke');
    localStorage.removeItem('kenchiko_save_state_backup_kensuke');

    // Scan all keys in localStorage for anything mentioning kensuke
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.toLowerCase().includes('kensuke')) {
        try {
          localStorage.removeItem(k);
        } catch (_) {}
      }
    }

    // 2. Clear active user if set to kensuke
    const active = localStorage.getItem(ACTIVE_USER_STORAGE_KEY);
    if (active && active.toLowerCase() === 'kensuke') {
      localStorage.removeItem(ACTIVE_USER_STORAGE_KEY);
      try {
        const url = new URL(window.location.href);
        if (
          url.searchParams.get('user')?.toLowerCase() === 'kensuke' ||
          url.searchParams.get('uid')?.toLowerCase() === 'kensuke' ||
          url.searchParams.get('player')?.toLowerCase() === 'kensuke' ||
          url.searchParams.get('u')?.toLowerCase() === 'kensuke'
        ) {
          url.searchParams.delete('user');
          url.searchParams.delete('uid');
          url.searchParams.delete('player');
          url.searchParams.delete('u');
          window.history.replaceState({}, '', url.pathname + (url.search ? url.search : ''));
        }
      } catch {}
    }

    // 3. Purge from known user IDs
    const raw = localStorage.getItem(KNOWN_USERS_STORAGE_KEY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const filtered = parsed.filter(
            (id) => typeof id === 'string' && id.toLowerCase() !== 'kensuke' && !isSystemUserId(id)
          );
          localStorage.setItem(KNOWN_USERS_STORAGE_KEY, JSON.stringify(filtered));
        }
      } catch {}
    }

    // 4. Purge from Synology PostgreSQL api.user_saves in background
    deleteUserFromPostgrest('kensuke').catch(() => {});
  } catch (e) {
    console.warn('purgeKensukeAccount error:', e);
  }
}

// Auto-run purge immediately on module execution
purgeKensukeAccount();

/**
 * Gets the locally stored list of known user IDs.
 * Strictly guarantees that 'default' is present, and purged/banned accounts (kensuke) are permanently absent.
 */
export function getKnownUserIds(): string[] {
  if (typeof window === 'undefined') return [...DEFAULT_USER_IDS];
  try {
    const raw = localStorage.getItem(KNOWN_USERS_STORAGE_KEY);
    if (!raw) {
      const initial = [...DEFAULT_USER_IDS];
      localStorage.setItem(KNOWN_USERS_STORAGE_KEY, JSON.stringify(initial));
      return initial;
    }
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const sanitizedList = Array.from(
        new Set([
          'default',
          ...parsed.filter((id) => {
            if (!id || typeof id !== 'string') return false;
            if (id.toLowerCase() === 'kensuke') return false;
            if (isSystemUserId(id)) return false;
            if (/^\d+$/.test(id)) return false;
            if (id.includes('[object')) return false;
            if (id.includes('backup')) return false;
            if (id.length > 50) return false;
            return true;
          }),
        ])
      );

      // Clip to maximum safe user count
      const finalIds = sanitizedList.slice(0, 8);

      if (parsed.length !== finalIds.length || parsed.some((id) => typeof id === 'string' && id.toLowerCase() === 'kensuke')) {
        localStorage.setItem(KNOWN_USERS_STORAGE_KEY, JSON.stringify(finalIds));
      }
      return finalIds;
    }
  } catch {
  }
  return [...DEFAULT_USER_IDS];
}

/**
 * Registers a user ID in the locally stored known users list
 */
export function registerKnownUserId(userId: string): void {
  if (typeof window === 'undefined' || !userId || isSystemUserId(userId) || userId.toLowerCase() === 'kensuke') return;
  try {
    const list = getKnownUserIds();
    if (!list.includes(userId)) {
      list.push(userId);
      localStorage.setItem(KNOWN_USERS_STORAGE_KEY, JSON.stringify(list));
    }
  } catch {
    // Ignore error
  }
}

/**
 * Removes a user ID from the locally stored known users list
 */
export function unregisterKnownUserId(userId: string): void {
  if (typeof window === 'undefined' || !userId || userId === 'default') return;
  try {
    const raw = localStorage.getItem(KNOWN_USERS_STORAGE_KEY);
    const existing: string[] = raw ? JSON.parse(raw) : getKnownUserIds();
    const list = existing.filter(
      (id) => id !== userId && id.toLowerCase() !== 'kensuke' && !isSystemUserId(id)
    );
    if (!list.includes('default')) {
      list.unshift('default');
    }
    localStorage.setItem(KNOWN_USERS_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Ignore error
  }
}

/**
 * Sanitizes a user string from URL params into a safe Firestore document ID & storage key
 */
export function sanitizeUserId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Keep alphanumeric, underscores, hyphens, and common safe unicode characters
  const sanitized = trimmed.replace(/[^a-zA-Z0-9_\-\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/g, '').slice(0, 64);
  if (!sanitized || isSystemUserId(sanitized) || sanitized.toLowerCase() === 'kensuke') return null;
  return sanitized;
}

/**
 * Reads the active user ID from URL query params (e.g. ?user=yumi, ?uid=yumi, ?player=yumi)
 * Falls back to session/local storage if previously opened with a user.
 */
export function getActiveUserId(): string | null {
  if (typeof window === 'undefined') return null;

  try {
    const params = new URLSearchParams(window.location.search);
    const userParam = params.get('user') || params.get('uid') || params.get('player') || params.get('u');

    // 1. If explicit user param is present in URL
    if (userParam !== null) {
      const sanitized = sanitizeUserId(userParam);
      if (sanitized) {
        localStorage.setItem(ACTIVE_USER_STORAGE_KEY, sanitized);
        registerKnownUserId(sanitized);
        return sanitized;
      }
      // If user explicitly specified ?user=default or empty, clear active user to return to default
      localStorage.removeItem(ACTIVE_USER_STORAGE_KEY);
      return null;
    }

    // 2. If no user parameter in URL, fall back to previously saved user in LocalStorage
    const saved = localStorage.getItem(ACTIVE_USER_STORAGE_KEY);
    const sanitizedSaved = sanitizeUserId(saved);
    if (sanitizedSaved) {
      return sanitizedSaved;
    }
    return null;
  } catch (_e) {
    return null;
  }
}

/**
 * Sets the active user explicitly and updates the URL parameter without reloading
 */
export function setActiveUserId(userId: string | null): void {
  if (typeof window === 'undefined') return;

  try {
    const url = new URL(window.location.href);
    if (userId) {
      const sanitized = sanitizeUserId(userId);
      if (sanitized) {
        localStorage.setItem(ACTIVE_USER_STORAGE_KEY, sanitized);
        registerKnownUserId(sanitized);
        url.searchParams.set('user', sanitized);
      }
    } else {
      localStorage.removeItem(ACTIVE_USER_STORAGE_KEY);
      url.searchParams.delete('user');
      url.searchParams.delete('uid');
      url.searchParams.delete('player');
      url.searchParams.delete('u');
    }
    window.history.replaceState({}, '', url.pathname + (url.search ? url.search : ''));
  } catch {
    // Ignore history errors
  }
}

/**
 * Returns the Firestore document ID for the current active user's progress.
 * Default user: "ken-chiko-user-default"
 * User "ken": "ken-chiko-user-ken"
 * User "chiko": "ken-chiko-user-chiko"
 * (Note: Shared master data like Kenchiko avatar and Asobi list always reads from DEFAULT_GLOBAL_DOC_ID)
 */
export function getFirestoreDocIdForUser(userId: string | null): string {
  if (!userId || userId === 'default' || userId === 'global') {
    return 'ken-chiko-user-default';
  }
  return `ken-chiko-user-${userId}`;
}

/**
 * Returns the LocalStorage backup key for the current active user's progress.
 */
export function getLocalStorageKeyForUser(userId: string | null): string {
  if (!userId || userId === 'default' || userId === 'global') {
    return 'kenchiko_save_state_backup_v2';
  }
  return `${USER_LOCAL_KEY_PREFIX}${userId}`;
}

/**
 * Parses raw save data and master nyans into a detailed UserDetailData representation
 */
function buildUserDetailData(
  userId: string,
  docId: string,
  saveData: GameSaveData,
  source: 'firestore' | 'local' | 'both',
  updatedAt?: string,
  currentActiveId?: string | null
): UserDetailData {
  const isCurrent =
    userId === currentActiveId ||
    (userId === 'default' && (!currentActiveId || currentActiveId === 'default'));

  // Discovered nyans
  const discoveredNyans = (saveData.characters || [])
    .filter((c) => c.discovered)
    .map((c) => ({
      no: c.no,
      name: c.name,
      reading: c.reading,
      motif: c.motif,
      friendshipLevel: c.friendshipLevel || 1,
      playCount: c.playCount || 1,
      discoveryDate: c.discoveryDate,
      imageUrl: c.customImageUrl || c.rawImageUrl,
    }))
    .sort((a, b) => b.friendshipLevel - a.friendshipLevel || a.no - b.no);

  // Companion nyan info
  let companionNyan: UserCompanionSummary | null = null;
  if (saveData.kenchiko?.currentCompanionNyanId) {
    const compChar = (saveData.characters || []).find(
      (c) => c.no === saveData.kenchiko.currentCompanionNyanId
    );
    if (compChar) {
      companionNyan = {
        nyanId: compChar.no,
        name: compChar.name,
        reading: compChar.reading,
        motif: compChar.motif,
        imageUrl: compChar.customImageUrl || compChar.rawImageUrl,
      };
    }
  }

  // Inventory count & list
  const invList = (saveData.inventory || []).map((item) => ({
    id: item.id,
    name: item.name,
    category: item.category,
    count: item.count || 0,
    icon: item.icon,
    effectText: item.effectText,
  }));
  const inventoryCount = invList.reduce((sum, item) => sum + item.count, 0);

  // Diaries
  const diaryList = (saveData.diary || []).map((d) => ({
    id: d.id,
    timestamp: d.timestamp,
    dateFormatted: d.dateFormatted,
    locationName: d.locationName,
    activityTitle: d.activityTitle,
    nyanName: d.nyanName,
    text: d.text,
  }));

  // Rewards & Tickets
  const rawTickets = saveData.rewards?.tickets || [];
  const activeTickets = rawTickets.filter((t) => !t.isUsed);
  const usedTickets = rawTickets.filter((t) => t.isUsed);
  const ticketsByType = {
    karuchieratan: activeTickets.filter((t) => t.type === 'karuchieratan').length,
    nyanko_book: activeTickets.filter((t) => t.type === 'nyanko_book').length,
    combini_snack: activeTickets.filter((t) => t.type === 'combini_snack').length,
  };

  // Estimate JSON size
  let dataSizeEstimate = 0;
  try {
    dataSizeEstimate = new Blob([JSON.stringify(saveData)]).size;
  } catch {
    dataSizeEstimate = 2048;
  }

  return {
    userId,
    docId,
    isCurrent,
    source,
    lastSaved: saveData.lastSaved || Date.now(),
    updatedAt: updatedAt || (saveData.lastSaved ? new Date(saveData.lastSaved).toISOString() : undefined),
    dataSizeEstimate,
    kenchiko: {
      currentLocation: saveData.kenchiko?.currentLocation || 'living',
      targetLocation: saveData.kenchiko?.targetLocation || null,
      transportMethod: saveData.kenchiko?.transportMethod || null,
      currentActivityTitle: saveData.kenchiko?.currentActivityTitle || 'のんびり過ごしている',
      monologue: saveData.kenchiko?.monologue || '',
      currentCompanionNyanId: saveData.kenchiko?.currentCompanionNyanId || null,
      totalPlayTimeSec: saveData.kenchiko?.totalPlayTimeSec || 0,
    },
    companionNyan,
    discoveredCount: discoveredNyans.length,
    totalNyans: saveData.characters?.length || INITIAL_NYANS.length,
    discoveredNyans,
    inventoryCount,
    inventory: invList,
    diaryCount: diaryList.length,
    diaries: diaryList,
    ticketCount: activeTickets.length,
    totalTicketCount: rawTickets.length,
    rewards: {
      points: saveData.rewards?.points || 0,
      lifetimePoints: saveData.rewards?.lifetimePoints || 0,
      ticketCount: activeTickets.length,
      totalTicketCount: rawTickets.length,
      usedTicketCount: usedTickets.length,
      ticketsByType,
      tickets: rawTickets.map((t) => ({
        id: t.id,
        type: t.type,
        title: t.title,
        description: t.description,
        rarity: t.rarity,
        obtainedAt: t.obtainedAt,
        isUsed: t.isUsed,
        usedAt: t.usedAt,
      })),
      claimedSpecialGiftIds: saveData.rewards?.claimedSpecialGiftIds || [],
    },
    stats: saveData.stats || {
      totalEncounters: 0,
      totalSnacksEaten: 0,
      totalNapMinutes: 0,
      totalTrips: 0,
    },
    rawSaveData: saveData,
  };
}

let cachedUsersData: UserDetailData[] | null = null;
let lastUsersFetchTime = 0;
const USERS_CACHE_TTL = 60000; // 60 seconds (1 minute cache to avoid repeated Firestore collection reads)
let inFlightUsersPromise: Promise<UserDetailData[]> | null = null;

export function invalidateUsersCache(): void {
  cachedUsersData = null;
  lastUsersFetchTime = 0;
  inFlightUsersPromise = null;
}

/**
 * Fetches all registered users from both Firestore and LocalStorage
 */
/**
 * Fetches all registered users from both Synology PostgreSQL and LocalStorage
 */
export async function fetchAllRegisteredUsers(
  masterNyans: NyanCharacter[] = INITIAL_NYANS,
  forceRefresh: boolean = false,
  currentActiveSave?: GameSaveData
): Promise<UserDetailData[]> {
  const now = Date.now();
  if (!forceRefresh && !currentActiveSave && cachedUsersData && now - lastUsersFetchTime < USERS_CACHE_TTL) {
    return cachedUsersData;
  }

  if (!forceRefresh && !currentActiveSave && inFlightUsersPromise) {
    return inFlightUsersPromise;
  }

  inFlightUsersPromise = (async () => {
    try {
      const currentActiveId = getActiveUserId();
      const userMap = new Map<
        string,
        {
          saveData: GameSaveData;
          source: 'firestore' | 'local' | 'both';
          docId: string;
          updatedAt?: string;
        }
      >();

      const pureMasterNyans = cleanseMasterCharacters(masterNyans);

      // 1. Fetch from Synology PostgreSQL (api.user_saves)
      try {
        const pgUsers = await fetchAllUsersFromPostgrest();
        console.log(`[Synology] 👥 全ユーザーセーブデータ取得: ${pgUsers.length}件検出`);
        for (const row of pgUsers) {
          if (!row.user_id || isSystemUserId(row.user_id) || row.user_id.toLowerCase() === 'kensuke') {
            if (row.user_id && row.user_id.toLowerCase() === 'kensuke') {
              deleteUserFromPostgrest('kensuke').catch(() => {});
            }
            continue;
          }
          const userRaw = {
            version: row.version,
            stats: row.stats,
            inventory: row.inventory,
            rewards: row.rewards,
            nyanProgress: row.nyan_progress,
            diary: row.diary,
            ...(row.raw_save || {}),
          };
          const parsed = reconstructGameSaveData(userRaw, pureMasterNyans);
          userMap.set(row.user_id, {
            saveData: parsed,
            source: 'firestore', // displays as 'クラウド' in UI
            docId: `synology-user-${row.user_id}`,
            updatedAt: row.updated_at,
          });
          registerKnownUserId(row.user_id);
        }
      } catch (synErr) {
        console.warn('[Synology] Error fetching registered users from PostgREST:', synErr);
      }

  // 2. Scan LocalStorage for default user backup and per-user backups
  if (typeof window !== 'undefined') {
    // Check default user backup
    try {
      const defRaw = localStorage.getItem('kenchiko_save_state_backup_v2');
      if (defRaw) {
        const parsed = JSON.parse(defRaw);
        const reconstructed = reconstructGameSaveData(parsed, pureMasterNyans);
        if (userMap.has('default')) {
          const existing = userMap.get('default')!;
          existing.source = 'both';
          if (!existing.saveData.lastSaved || (reconstructed.lastSaved && reconstructed.lastSaved >= existing.saveData.lastSaved)) {
            existing.saveData = reconstructed;
          }
        } else {
          userMap.set('default', {
            saveData: reconstructed,
            source: 'local',
            docId: 'ken-chiko-user-default',
          });
        }
      }
    } catch (_e) {}

    // Check all `kenchiko_save_state_user_*` keys
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith(USER_LOCAL_KEY_PREFIX)) {
          const uid = key.slice(USER_LOCAL_KEY_PREFIX.length);
          if (!uid || isSystemUserId(uid) || uid.toLowerCase() === 'kensuke') {
            if (uid && (isSystemUserId(uid) || uid.toLowerCase() === 'kensuke')) {
              try {
                localStorage.removeItem(key);
              } catch (_) {}
            }
            continue;
          }
          const rawStr = localStorage.getItem(key);
          if (rawStr) {
            const parsed = JSON.parse(rawStr);
            const reconstructed = reconstructGameSaveData(parsed, pureMasterNyans);
            if (userMap.has(uid)) {
              const existing = userMap.get(uid)!;
              existing.source = 'both';
              if (!existing.saveData.lastSaved || (reconstructed.lastSaved && reconstructed.lastSaved >= existing.saveData.lastSaved)) {
                existing.saveData = reconstructed;
              }
            } else {
              userMap.set(uid, {
                saveData: reconstructed,
                source: 'local',
                docId: getFirestoreDocIdForUser(uid),
              });
            }
            registerKnownUserId(uid);
          }
        }
      }
    } catch (_e) {}

    // Check known user ids list
    const knownList = getKnownUserIds();
    for (const kid of knownList) {
      if (isSystemUserId(kid) || kid.toLowerCase() === 'kensuke') continue;
      if (!userMap.has(kid)) {
        // Prepare initial empty state
        const fresh: GameSaveData = {
          ...DEFAULT_INITIAL_STATE,
          characters: pureMasterNyans.map((n) => ({
            ...n,
            discovered: false,
            playCount: 0,
            friendshipLevel: 0,
          })),
          asobiList: INITIAL_ASOBI_LIST.map((a) => ({ ...a })),
          lastSaved: Date.now(),
        };
        userMap.set(kid, {
          saveData: fresh,
          source: 'local',
          docId: getFirestoreDocIdForUser(kid),
        });
      }
    }
  }

  // 3. Merge currently active session save data if provided
  if (currentActiveSave) {
    const activeKey = currentActiveId || 'default';
    const existing = userMap.get(activeKey);
    if (existing) {
      existing.saveData = currentActiveSave;
      existing.source = existing.source === 'firestore' ? 'both' : existing.source;
    } else {
      userMap.set(activeKey, {
        saveData: currentActiveSave,
        source: 'local',
        docId: getFirestoreDocIdForUser(activeKey),
      });
    }
  }

  // Ensure default user is always in the list
  if (!userMap.has('default')) {
    userMap.set('default', {
      saveData: {
        ...DEFAULT_INITIAL_STATE,
        characters: pureMasterNyans.map((n) => ({
          ...n,
          discovered: false,
          playCount: 0,
          friendshipLevel: 0,
        })),
        asobiList: INITIAL_ASOBI_LIST.map((a) => ({ ...a })),
      },
      source: 'local',
      docId: 'ken-chiko-user-default',
    });
  }

  // Build the detailed list (strictly excluding kensuke)
  const results: UserDetailData[] = [];
  for (const [uid, info] of userMap.entries()) {
    if (uid.toLowerCase() === 'kensuke' || isSystemUserId(uid)) continue;
    results.push(
      buildUserDetailData(
        uid,
        info.docId,
        info.saveData,
        info.source,
        info.updatedAt,
        currentActiveId
      )
    );
  }

  // Sort: current user first, then by lastSaved descending
  const sorted = results.sort((a, b) => {
    if (a.isCurrent) return -1;
    if (b.isCurrent) return 1;
    return b.lastSaved - a.lastSaved;
  });

  cachedUsersData = sorted;
      lastUsersFetchTime = Date.now();
      return sorted;
    } finally {
      inFlightUsersPromise = null;
    }
  })();

  return inFlightUsersPromise;
}

/**
 * Completely deletes a user's account from both Firestore and LocalStorage
 */
export async function deleteUserAccount(
  userId: string
): Promise<{ success: boolean; error?: string }> {
  if (!userId || userId === 'default' || (isSystemUserId(userId) && userId.toLowerCase() !== 'kensuke')) {
    return { success: false, error: '基本ユーザー・システム管理ドキュメントは削除できません' };
  }

  try {
    invalidateUsersCache();
    // 1. Remove from LocalStorage
    if (typeof window !== 'undefined') {
      localStorage.removeItem(getLocalStorageKeyForUser(userId));
      localStorage.removeItem(`${USER_LOCAL_KEY_PREFIX}${userId}`);
      localStorage.removeItem(`kenchiko_save_state_backup_${userId}`);
      unregisterKnownUserId(userId);

      if (userId.toLowerCase() === 'kensuke') {
        purgeKensukeAccount();
      }

      // If this was the active user, reset active user to default
      const currentActive = getActiveUserId();
      if (currentActive === userId) {
        setActiveUserId(null);
      }
    }

    // 2. Delete from Synology PostgreSQL
    await deleteUserFromPostgrest(userId);

    invalidateUsersCache();
    return { success: true };
  } catch (err: any) {
    console.error('deleteUserAccount error:', err);
    return { success: false, error: err?.message || '削除中にエラーが発生しました' };
  }
}

/**
 * Resets a user's data back to default initial game state
 */
export async function resetUserAccount(
  userId: string,
  masterNyans: NyanCharacter[] = INITIAL_NYANS,
  masterAsobi: KenchikoAsobi[] = INITIAL_ASOBI_LIST,
  masterOuenList?: OuenItem[],
  masterOuenCategories?: OuenCategory[]
): Promise<{ success: boolean; error?: string; freshData?: GameSaveData }> {
  if (!userId || isSystemUserId(userId)) {
    return { success: false, error: 'システム管理ドキュメントは初期化できません' };
  }

  try {
    invalidateUsersCache();
    const freshData: GameSaveData = {
      ...DEFAULT_INITIAL_STATE,
      characters: masterNyans.map((n) => ({
        ...n,
        discovered: false,
        friendshipLevel: 1,
        playCount: 0,
      })),
      inventory: INITIAL_ITEMS.map((item) => ({ ...item })),
      asobiList: masterAsobi.map((a) => ({ ...a })),
      ouenList: masterOuenList && masterOuenList.length > 0 ? masterOuenList : DEFAULT_INITIAL_STATE.ouenList,
      ouenCategories: masterOuenCategories && masterOuenCategories.length > 0 ? masterOuenCategories : DEFAULT_INITIAL_STATE.ouenCategories,
      diary: [],
      stats: {
        totalEncounters: 0,
        totalSnacksEaten: 0,
        totalNapMinutes: 0,
        totalTrips: 0,
      },
      lastSaved: Date.now(),
    };

    // 1. Save compact data to LocalStorage
    if (typeof window !== 'undefined') {
      localStorage.setItem(
        getLocalStorageKeyForUser(userId),
        JSON.stringify(createCompactLocalSave(freshData))
      );
      registerKnownUserId(userId);
    }

    // 2. Sync to Synology PostgreSQL with explicit forceReset (archives BEFORE_RESET in DB history)
    const saveRes = await saveUserSaveToPostgrest(userId, freshData, { forceReset: true });
    if (!saveRes.success) {
      return { success: false, error: saveRes.error || 'クラウド側の初期化に失敗しました' };
    }

    return { success: true, freshData };
  } catch (err: any) {
    console.error('resetUserAccount error:', err);
    return { success: false, error: err?.message || '初期化中にエラーが発生しました' };
  }
}

/**
 * Creates a brand new user account with clean initial state
 * Strictly verifies that the user does NOT already exist in Synology PostgreSQL before creating.
 */
export async function createNewUserAccount(
  newUserId: string,
  masterNyans: NyanCharacter[] = INITIAL_NYANS,
  masterAsobi: KenchikoAsobi[] = INITIAL_ASOBI_LIST
): Promise<{ success: boolean; error?: string; userId?: string; freshData?: GameSaveData }> {
  const sanitized = sanitizeUserId(newUserId);
  if (!sanitized) {
    return {
      success: false,
      error: '有効なユーザー名を入力してください（英数字・ひらがな・カタカナ・漢字など）',
    };
  }

  try {
    // 既存ユーザーを誤って空データで上書きする事故を防止
    const existingCheck = await fetchUserSaveDetailed(sanitized);
    if (existingCheck.status === 'found') {
      return {
        success: false,
        error: `ユーザー「${sanitized}」はすでにクラウドに存在するため、データ保護のため新規作成を中止しました。`,
      };
    }
    if (existingCheck.status === 'auth_error' || existingCheck.status === 'network_error') {
      return {
        success: false,
        error: `クラウド上の重複確認に失敗したため作成を中止しました: ${existingCheck.error}`,
      };
    }

    invalidateUsersCache();
    const freshData: GameSaveData = {
      ...DEFAULT_INITIAL_STATE,
      characters: masterNyans.map((n) => ({
        ...n,
        discovered: false,
        friendshipLevel: 1,
        playCount: 0,
      })),
      inventory: INITIAL_ITEMS.map((item) => ({ ...item })),
      asobiList: masterAsobi.map((a) => ({ ...a })),
      diary: [],
      stats: {
        totalEncounters: 0,
        totalSnacksEaten: 0,
        totalNapMinutes: 0,
        totalTrips: 0,
      },
      lastSaved: Date.now(),
    };

    // 1. Save compact data to LocalStorage
    if (typeof window !== 'undefined') {
      localStorage.setItem(
        getLocalStorageKeyForUser(sanitized),
        JSON.stringify(createCompactLocalSave(freshData))
      );
      registerKnownUserId(sanitized);
    }

    // 2. Sync to Synology PostgreSQL
    const saveRes = await saveUserSaveToPostgrest(sanitized, freshData);
    if (!saveRes.success) {
      return { success: false, error: saveRes.error || 'クラウドへのユーザー作成に失敗しました' };
    }

    return { success: true, userId: sanitized, freshData };
  } catch (err: any) {
    console.error('createNewUserAccount error:', err);
    return { success: false, error: err?.message || 'ユーザー作成中にエラーが発生しました' };
  }
}


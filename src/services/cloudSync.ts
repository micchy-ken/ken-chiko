/**
 * cloudSync: Cloud synchronization service for Kenchiko World.
 * Exclusively uses Synology NAS PostgreSQL (via PostgREST) and LocalStorage.
 * Completely free of Firebase dependencies.
 */

import {
  GameSaveData,
  NyanCharacter,
  MasterNyanCharacter,
  GiftItem,
  DiaryEntry,
  KenchikoAsobi,
  KenchikoState,
  OuenCategory,
  OuenItem,
} from '../types';
import { UserRewardState, RewardTicket, GaraponHistoryEntry } from '../types/rewards';
import { createInitialRewardState } from './rewardService';
import { DEFAULT_INITIAL_STATE } from './storage';
import { DEFAULT_KOUNICHAN_SETTINGS } from '../types/kounichan';
import { INITIAL_NYANS } from '../data/defaultNyans';
import { INITIAL_ASOBI_LIST } from '../data/defaultAsobi';
import { INITIAL_OUEN_CATEGORIES, INITIAL_OUEN_LIST, mergeOuenCategories, mergeOuenList } from '../data/defaultOuen';
import { getActiveUserId, DEFAULT_GLOBAL_DOC_ID, getLocalStorageKeyForUser, USER_LOCAL_KEY_PREFIX } from './userService';
import { loadLocalKenchikoImage, saveLocalKenchikoImage } from './imageCompression';
import {
  cleanseMasterCharacters,
  extractProgressMap,
  extractBestProgressMap,
  composeCharacters,
  mergeUserProgressSafely,
  mergeGameSaveWithServerRecord,
  createCompactLocalSave,
  deduplicateDiarySafe,
  mergeRewardStatesSafe,
  mergeInventorySafe,
  mergeSnapshotArrays,
} from '../utils/dataSeparation';
import {
  fetchFullMasterDataFromPostgrest,
  saveMasterAsobiToPostgrest,
  saveMasterOuenToPostgrest,
  saveMasterSettingsToPostgrest,
  saveSingleMasterAsobiToPostgrest,
  deleteSingleMasterAsobiFromPostgrest,
  saveSingleMasterOuenItemToPostgrest,
  deleteSingleMasterOuenItemFromPostgrest,
  saveSingleMasterOuenCategoryToPostgrest,
  deleteSingleMasterOuenCategoryFromPostgrest,
  saveSingleMasterNyanToPostgrest,
  deleteSingleMasterNyanFromPostgrest,
  POSTGREST_AUTH_ERROR_MESSAGE,
} from './postgrestMasterService';
import {
  fetchUserSaveFromPostgrest,
  fetchUserSaveDetailed,
  saveUserSaveToPostgrest,
  deleteUserFromPostgrest,
  getPostgrestAuthError,
  clearPostgrestAuthError,
  reportPostgrestAuthError,
  SaveUserSaveOptions,
} from './postgrestUserService';
import { getPostgrestBaseUrl, isPostgrestEnabled, getPostgrestHeaders } from './postgrestConfig';
import { recordAuditLog } from './firestoreTrafficLogger';
import { saveSnapshotIfAdvantageous } from './snapshotService';

// Re-export single-row master functions for direct component usage
export {
  saveSingleMasterAsobiToPostgrest,
  deleteSingleMasterAsobiFromPostgrest,
  saveSingleMasterOuenItemToPostgrest,
  deleteSingleMasterOuenItemFromPostgrest,
  saveSingleMasterOuenCategoryToPostgrest,
  deleteSingleMasterOuenCategoryFromPostgrest,
  saveSingleMasterNyanToPostgrest,
  deleteSingleMasterNyanFromPostgrest,
};

export const GLOBAL_SHARED_DOC_ID = DEFAULT_GLOBAL_DOC_ID;
export const MAX_DAILY_WRITES = 999999; // Unlimited on Synology PostgreSQL

export interface CloudCustomConfig {
  baseUrl?: string;
  authToken?: string;
  apiKey?: string;
  projectId?: string;
  appId?: string;
  authDomain?: string;
  firestoreDatabaseId?: string;
  storageBucket?: string;
  messagingSenderId?: string;
}

// Backward-compatibility interface
export type FirebaseCustomConfig = CloudCustomConfig;

export interface NyanProgressEntry {
  discovered?: boolean;
  discoveryDate?: string;
  lastMetAt?: number;
  friendshipLevel?: number;
  playCount?: number;
}

export interface KenchikoSyncState {
  currentLocation: string;
  targetLocation: string | null;
  transportMethod: string | null;
  currentActivity: string;
  currentActivityTitle: string;
  activityStartedAt: number;
  activityDurationSec: number;
  currentCompanionNyanId: number | null;
  customImageUrl?: string;
  monologue: string;
  equippedItem?: string | null;
  totalPlayTimeSec?: number;
  hintLocation?: string | null;
}

export interface UserProgressDoc {
  version: number;
  kenchiko: KenchikoSyncState;
  nyanProgress: Record<number, NyanProgressEntry>;
  inventory: GiftItem[];
  diary: DiaryEntry[];
  asobiList?: KenchikoAsobi[];
  ouenList?: OuenItem[];
  ouenCategories?: OuenCategory[];
  rewards?: UserRewardState;
  stats?: {
    totalEncounters: number;
    totalSnacksEaten: number;
    totalNapMinutes: number;
    totalTrips: number;
  };
  lastSaved: number;
  userId?: string;
}

export interface DailyWriteStats {
  count: number;
  max: number;
  date: string;
  remaining: number;
  isLimitReached: boolean;
  isDisabled: boolean;
}

export type MasterFetchStatus = 'idle' | 'fetching' | 'synced' | 'failed' | 'fallback_local';

export interface CloudConnectionStatus {
  isConnected: boolean;
  isOffline: boolean;
  lastError: string | null;
  lastSyncTime: number | null;
  docId: string;
  isInitialConnection?: boolean;
  dailyWriteCount: number;
  isDailyLimitDisabled: boolean;
  isAutoSyncEnabled: boolean;
  isQuotaExhausted: boolean;
  masterStatus?: MasterFetchStatus;
  masterErrorDetail?: string;
}

// Backward compatibility alias
export type FirebaseConnectionStatus = CloudConnectionStatus;

export interface CloudAccessStats {
  sessionReads: number;
  sessionWrites: number;
  readLogs: Array<{ path: string; time: number }>;
  writeLogs: Array<{ path: string; time: number }>;
}

export type FirebaseAccessStats = CloudAccessStats;

export interface InitialStateFetchResult {
  success: boolean;
  data: GameSaveData;
  state: GameSaveData;
  masterChanged: boolean;
  masterStatus: MasterFetchStatus;
  masterVersion?: number;
  isNewUser: boolean;
  isOffline: boolean;
  masterErrorDetail?: string;
  error?: string;
  connectionMessage?: string;
}

/**
 * Remove undefined values deeply
 */
export function removeUndefinedDeep<T>(obj: T): T {
  if (obj === undefined) return null as any;
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) {
    return obj.map(removeUndefinedDeep) as any;
  }
  const result: Record<string, any> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      result[key] = removeUndefinedDeep(value);
    }
  }
  return result as T;
}

/**
 * Extracts purely user progress into a UserProgressDoc
 */
export function extractUserProgress(data: GameSaveData): UserProgressDoc {
  const nyanProgress: Record<number, NyanProgressEntry> = {};

  if (Array.isArray(data.characters)) {
    for (const char of data.characters) {
      if (char.discovered || char.friendshipLevel || char.playCount || char.discoveryDate) {
        nyanProgress[char.no] = {
          discovered: Boolean(char.discovered),
          discoveryDate: char.discoveryDate,
          lastMetAt: char.lastMetAt,
          friendshipLevel: char.friendshipLevel || 0,
          playCount: char.playCount || 0,
        };
      }
    }
  }

  const kenchikoSync: KenchikoSyncState = {
    currentLocation: data.kenchiko.currentLocation,
    targetLocation: data.kenchiko.targetLocation || null,
    transportMethod: data.kenchiko.transportMethod || null,
    currentActivity: data.kenchiko.currentActivity,
    currentActivityTitle: data.kenchiko.currentActivityTitle,
    activityStartedAt: data.kenchiko.activityStartedAt,
    activityDurationSec: data.kenchiko.activityDurationSec,
    currentCompanionNyanId: data.kenchiko.currentCompanionNyanId ?? null,
    monologue: data.kenchiko.monologue || '',
    equippedItem: data.kenchiko.equippedItem || null,
    totalPlayTimeSec: data.kenchiko.totalPlayTimeSec || 0,
    hintLocation: data.kenchiko.hintLocation || null,
  };

  return {
    version: data.version || 1,
    kenchiko: kenchikoSync,
    nyanProgress,
    inventory: data.inventory || [],
    diary: deduplicateDiary(data.diary || []),
    rewards: data.rewards || createInitialRewardState(),
    stats: data.stats || {
      totalEncounters: 0,
      totalSnacksEaten: 0,
      totalNapMinutes: 0,
      totalTrips: 0,
    },
    lastSaved: Date.now(),
    userId: getActiveUserId() || 'default',
  };
}

export function deduplicateDiary(diary: DiaryEntry[]): DiaryEntry[] {
  if (!Array.isArray(diary)) return [];
  const seen = new Set<string>();
  const unique: DiaryEntry[] = [];
  for (const d of diary) {
    if (!d || !d.id) continue;
    if (!seen.has(d.id)) {
      seen.add(d.id);
      unique.push(d);
    }
  }
  return unique;
}

export function mergeRewardStates(
  localRewards?: UserRewardState,
  remoteRewards?: UserRewardState
): UserRewardState {
  if (!localRewards && !remoteRewards) return createInitialRewardState();
  if (!remoteRewards) return localRewards || createInitialRewardState();
  if (!localRewards) return remoteRewards;

  const mergedPoints = Math.max(localRewards.points || 0, remoteRewards.points || 0);
  const mergedLifetime = Math.max(localRewards.lifetimePoints || 0, remoteRewards.lifetimePoints || 0);

  const ticketMap = new Map<string, RewardTicket>();
  for (const t of [...(localRewards.tickets || []), ...(remoteRewards.tickets || [])]) {
    if (!ticketMap.has(t.id)) {
      ticketMap.set(t.id, t);
    } else {
      const existing = ticketMap.get(t.id)!;
      if (t.isUsed || existing.isUsed) {
        ticketMap.set(t.id, { ...existing, isUsed: true, usedAt: t.usedAt || existing.usedAt });
      }
    }
  }

  const historyMap = new Map<string, GaraponHistoryEntry>();
  for (const g of [...(localRewards.history || []), ...(remoteRewards.history || [])]) {
    if (!historyMap.has(g.id)) {
      historyMap.set(g.id, g);
    }
  }

  const readStoryIds = Array.from(
    new Set([...(localRewards.readStoryIds || []), ...(remoteRewards.readStoryIds || [])])
  );

  const claimedSpecialGiftIds = Array.from(
    new Set([...(localRewards.claimedSpecialGiftIds || []), ...(remoteRewards.claimedSpecialGiftIds || [])])
  );

  return {
    points: mergedPoints,
    lifetimePoints: mergedLifetime,
    hasClaimedInitialDiscoveryBonus: localRewards.hasClaimedInitialDiscoveryBonus || remoteRewards.hasClaimedInitialDiscoveryBonus || false,
    initialBonusAmount: Math.max(localRewards.initialBonusAmount || 0, remoteRewards.initialBonusAmount || 0),
    lastPettedDate: remoteRewards.lastPettedDate || localRewards.lastPettedDate,
    readStoryIds,
    claimedSpecialGiftIds,
    tickets: Array.from(ticketMap.values()).sort((a, b) => b.obtainedAt - a.obtainedAt),
    history: Array.from(historyMap.values()).sort((a, b) => b.timestamp - a.timestamp),
    lastUpdated: Math.max(localRewards.lastUpdated || 0, remoteRewards.lastUpdated || 0),
  };
}

export function mergeDiaryEntriesSafely(localDiary: DiaryEntry[], remoteDiary: DiaryEntry[]): DiaryEntry[] {
  return deduplicateDiary([...(remoteDiary || []), ...(localDiary || [])]);
}

export function reconstructGameSaveData(
  userDocOrData: any,
  masterNyans: MasterNyanCharacter[] | NyanCharacter[]
): GameSaveData {
  const pureMaster = cleanseMasterCharacters(masterNyans || INITIAL_NYANS);
  const progressMap = extractBestProgressMap(userDocOrData);
  const mergedCharacters = composeCharacters(pureMaster, progressMap);

  const kenchikoState: KenchikoState = {
    currentLocation: userDocOrData?.kenchiko?.currentLocation || DEFAULT_INITIAL_STATE.kenchiko.currentLocation,
    targetLocation: userDocOrData?.kenchiko?.targetLocation || null,
    transportMethod: userDocOrData?.kenchiko?.transportMethod || null,
    currentActivity: userDocOrData?.kenchiko?.currentActivity || DEFAULT_INITIAL_STATE.kenchiko.currentActivity,
    currentActivityTitle: userDocOrData?.kenchiko?.currentActivityTitle || DEFAULT_INITIAL_STATE.kenchiko.currentActivityTitle,
    activityStartedAt: userDocOrData?.kenchiko?.activityStartedAt || Date.now(),
    activityDurationSec: userDocOrData?.kenchiko?.activityDurationSec || DEFAULT_INITIAL_STATE.kenchiko.activityDurationSec,
    currentCompanionNyanId: userDocOrData?.kenchiko?.currentCompanionNyanId ?? null,
    customImageUrl: userDocOrData?.kenchiko?.customImageUrl || loadLocalKenchikoImage() || undefined,
    monologue: userDocOrData?.kenchiko?.monologue || DEFAULT_INITIAL_STATE.kenchiko.monologue,
    equippedItem: userDocOrData?.kenchiko?.equippedItem || null,
    totalPlayTimeSec: userDocOrData?.kenchiko?.totalPlayTimeSec || 0,
    hintLocation: userDocOrData?.kenchiko?.hintLocation || null,
  };

  const inventory = Array.isArray(userDocOrData?.inventory) ? userDocOrData.inventory : DEFAULT_INITIAL_STATE.inventory;
  const diary = deduplicateDiary(userDocOrData?.diary || DEFAULT_INITIAL_STATE.diary);
  const rewards = mergeRewardStates(DEFAULT_INITIAL_STATE.rewards, userDocOrData?.rewards);
  const stats = userDocOrData?.stats || DEFAULT_INITIAL_STATE.stats;

  return {
    version: userDocOrData?.version || 1,
    kenchiko: kenchikoState,
    characters: mergedCharacters,
    inventory,
    diary,
    asobiList: userDocOrData?.asobiList || INITIAL_ASOBI_LIST,
    ouenCategories: userDocOrData?.ouenCategories || INITIAL_OUEN_CATEGORIES,
    ouenList: userDocOrData?.ouenList || INITIAL_OUEN_LIST,
    rewards,
    kounichan: userDocOrData?.kounichan || DEFAULT_KOUNICHAN_SETTINGS,
    stats,
    lastSaved: userDocOrData?.lastSaved || Date.now(),
    githubRepo: '',
    autoSyncGithub: false,
  };
}

export function mergeCharactersWithDefaults(
  currentNyans: NyanCharacter[],
  defaultNyans: MasterNyanCharacter[] = INITIAL_NYANS
): NyanCharacter[] {
  const pureMaster = cleanseMasterCharacters(defaultNyans);
  const progressMap = extractProgressMap(currentNyans);
  return composeCharacters(pureMaster, progressMap);
}

export function sanitizeAsobiList(list?: KenchikoAsobi[]): KenchikoAsobi[] {
  if (!Array.isArray(list) || list.length === 0) return INITIAL_ASOBI_LIST;
  return list;
}

export function mergeAsobiLists(
  currentList: KenchikoAsobi[] = [],
  defaultList: KenchikoAsobi[] = INITIAL_ASOBI_LIST
): KenchikoAsobi[] {
  const map = new Map<string, KenchikoAsobi>();
  for (const item of defaultList) {
    map.set(item.id, item);
  }
  for (const item of currentList) {
    if (item && item.id) {
      map.set(item.id, item);
    }
  }
  return Array.from(map.values());
}

export function getEnvFirebaseConfig(): FirebaseCustomConfig {
  return { baseUrl: getPostgrestBaseUrl() };
}

export function loadSavedFirebaseConfig(): FirebaseCustomConfig {
  return { baseUrl: getPostgrestBaseUrl() };
}

export function saveFirebaseConfig(_config: FirebaseCustomConfig): void {}

export function isDailyLimitDisabled(): boolean {
  return true;
}

export function setDailyLimitDisabled(_disabled: boolean): void {}

export function isAdminSessionActive(): boolean {
  return true;
}

export function resetDailyWriteCount(): void {}

export function getDailyWriteStats(): DailyWriteStats {
  return {
    count: 0,
    max: 999999,
    date: new Date().toISOString().slice(0, 10),
    remaining: 999999,
    isLimitReached: false,
    isDisabled: true,
  };
}

export function incrementDailyWriteCount(): number {
  return 0;
}

export function isCloudAutoSyncEnabled(): boolean {
  return true;
}

export function setCloudAutoSyncEnabled(_enabled: boolean): void {}

export function markQuotaExhausted(_durationMs: number = 0): void {}

export function clearQuotaExhausted(): void {}

const LAST_CLOUD_SYNC_KEY = 'kenchiko_last_cloud_sync_time';

export function getLastCloudSyncTime(): number | null {
  if (typeof window !== 'undefined') {
    try {
      const saved = localStorage.getItem(LAST_CLOUD_SYNC_KEY);
      if (saved) {
        const num = Number(saved);
        if (!isNaN(num) && num > 0) return num;
      }
    } catch {}
  }
  return connectionStatus.lastSyncTime || null;
}

export function recordCloudSyncTime(ts: number = Date.now()): void {
  connectionStatus.lastSyncTime = ts;
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(LAST_CLOUD_SYNC_KEY, String(ts));
    } catch {}
  }
  notifyStatusChange();
}

let connectionStatus: CloudConnectionStatus = {
  isConnected: true,
  isOffline: false,
  lastError: null,
  lastSyncTime: typeof window !== 'undefined'
    ? (Number(localStorage.getItem(LAST_CLOUD_SYNC_KEY)) || Date.now())
    : Date.now(),
  docId: 'synology-postgres',
  isInitialConnection: false,
  dailyWriteCount: 0,
  isDailyLimitDisabled: true,
  isAutoSyncEnabled: true,
  isQuotaExhausted: false,
  masterStatus: 'synced',
};

let statusListeners: Array<(status: CloudConnectionStatus) => void> = [];

export function getFirebaseConnectionStatus(): CloudConnectionStatus {
  return { ...connectionStatus };
}

export function getCloudConnectionStatus(): CloudConnectionStatus {
  return { ...connectionStatus };
}

export function endInitialConnectionPhase(): void {
  connectionStatus.isInitialConnection = false;
  notifyStatusChange();
}

export function subscribeFirebaseConnectionStatus(
  callback: (status: CloudConnectionStatus) => void
): () => void {
  statusListeners.push(callback);
  callback(getCloudConnectionStatus());
  return () => {
    statusListeners = statusListeners.filter((l) => l !== callback);
  };
}

export function subscribeCloudConnectionStatus(
  callback: (status: CloudConnectionStatus) => void
): () => void {
  return subscribeFirebaseConnectionStatus(callback);
}

function notifyStatusChange(): void {
  const current = getCloudConnectionStatus();
  for (const listener of statusListeners) {
    try {
      listener(current);
    } catch {}
  }
}

export function setQuotaStatusCallback(_cb: (exhausted: boolean) => void) {}

export function getIsQuotaExhausted(): boolean {
  return false;
}

export function initFirebase(_config?: FirebaseCustomConfig): {
  app: any;
  db: any;
  docId: string;
} {
  return {
    app: null,
    db: null,
    docId: 'synology-postgres',
  };
}

export function getFirestoreDbInstance(): any {
  return null;
}

export async function writeUserDocExplicit(userId: string, data: GameSaveData): Promise<boolean> {
  const res = await saveUserSaveToPostgrest(userId, data);
  return res.success;
}

export async function deleteUserDocExplicit(userId: string): Promise<boolean> {
  const res = await deleteUserFromPostgrest(userId);
  return res.success;
}

export async function testFirebaseConnection(
  _config?: FirebaseCustomConfig
): Promise<{ success: boolean; error?: string }> {
  try {
    const res = await fetch(`${getPostgrestBaseUrl()}/master_settings?limit=1`, {
      method: 'GET',
      headers: getPostgrestHeaders({ 'Accept': 'application/json' }),
    });
    if (!res.ok) {
      const errorMsg = res.status === 401 ? POSTGREST_AUTH_ERROR_MESSAGE : `HTTP ${res.status}`;
      connectionStatus.isConnected = false;
      connectionStatus.isOffline = true;
      connectionStatus.lastError = errorMsg;
      notifyStatusChange();
      return { success: false, error: errorMsg };
    }

    // If user_saves previously failed with 401, verify user_saves authentication as well
    if (getPostgrestAuthError() || getActiveUserId()) {
      const userCheckRes = await fetch(`${getPostgrestBaseUrl()}/user_saves?limit=1`, {
        method: 'GET',
        headers: getPostgrestHeaders({ 'Accept': 'application/json' }),
      });
      if (userCheckRes.status === 401) {
        reportPostgrestAuthError(POSTGREST_AUTH_ERROR_MESSAGE);
        connectionStatus.isConnected = false;
        connectionStatus.isOffline = true;
        connectionStatus.lastError = POSTGREST_AUTH_ERROR_MESSAGE;
        notifyStatusChange();
        return { success: false, error: POSTGREST_AUTH_ERROR_MESSAGE };
      }
      if (userCheckRes.ok) {
        clearPostgrestAuthError();
      }
    }

    connectionStatus.isConnected = true;
    connectionStatus.isOffline = false;
    connectionStatus.lastError = undefined;
    notifyStatusChange();
    return { success: true };
  } catch (err: any) {
    const errorMsg = err?.message || 'Synology接続エラー';
    connectionStatus.isConnected = false;
    connectionStatus.isOffline = true;
    connectionStatus.lastError = errorMsg;
    notifyStatusChange();
    return { success: false, error: errorMsg };
  }
}

export async function testCloudConnection(): Promise<{ success: boolean; error?: string }> {
  return testFirebaseConnection();
}

export function subscribeToRemoteChanges(_onRemoteUpdate: any): () => void {
  return () => {};
}

// Cloud Write Gate: Tracks users whose remote state has been safely verified (found or confirmed not_found).
// Prevents unhydrated / failed-fetch sessions from ever overwriting cloud data with empty defaults.
const hydratedCloudUsers = new Set<string>();
const mergedCloudSaveListeners = new Set<(merged: GameSaveData) => void>();

export function isUserCloudHydrated(userId?: string | null): boolean {
  const uid = (userId || getActiveUserId() || '').trim().toLowerCase();
  if (!uid || uid === 'default' || uid === 'global') return false;
  return hydratedCloudUsers.has(uid);
}

export function markUserCloudHydrated(userId: string): void {
  const uid = userId.trim().toLowerCase();
  if (uid && uid !== 'default' && uid !== 'global') {
    hydratedCloudUsers.add(uid);
  }
}

export function clearUserCloudHydrated(userId?: string | null): void {
  if (!userId) {
    hydratedCloudUsers.clear();
    return;
  }
  hydratedCloudUsers.delete(userId.trim().toLowerCase());
}

export function subscribeMergedCloudSave(listener: (merged: GameSaveData) => void): () => void {
  mergedCloudSaveListeners.add(listener);
  return () => {
    mergedCloudSaveListeners.delete(listener);
  };
}

function notifyMergedCloudSave(merged: GameSaveData): void {
  mergedCloudSaveListeners.forEach((cb) => {
    try { cb(merged); } catch {}
  });
}

export function saveLocalBackup(data: GameSaveData, userId?: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const key = getLocalStorageKeyForUser(userId || getActiveUserId());
    const compact = createCompactLocalSave(data);
    localStorage.setItem(key, JSON.stringify(compact));
  } catch (err) {
    console.warn('[SynologySync] LocalStorage backup save failed:', err);
  }
}

export function loadLocalBackup(userId?: string | null): GameSaveData | null {
  if (typeof window === 'undefined') return null;
  try {
    const key = getLocalStorageKeyForUser(userId || getActiveUserId());
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function resetUserData(userId?: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const key = getLocalStorageKeyForUser(userId || getActiveUserId());
    localStorage.removeItem(key);
  } catch {}
}

export function purgeLocalData(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem('kenchiko_save_state_backup_v2');
  } catch {}
}

export async function fetchInitialFirebaseState(
  _config?: FirebaseCustomConfig,
  _isManualRetry?: boolean
): Promise<InitialStateFetchResult> {
  return fetchInitialCloudState(_config, _isManualRetry);
}

export async function fetchInitialCloudState(
  _config?: CloudCustomConfig,
  _isManualRetry?: boolean
): Promise<InitialStateFetchResult> {
  const activeUid = getActiveUserId();
  const localBackup = loadLocalBackup(activeUid);

  try {
    // 1. Fetch official Master Data from Synology PostgreSQL
    const masterData = await fetchFullMasterDataFromPostgrest();
    const pureMasterNyans = cleanseMasterCharacters(masterData?.characters || INITIAL_NYANS);

    // 2. Fetch User Save Data from Synology PostgreSQL with strict status distinction
    let userRaw: any = null;
    let userFetchError: string | null = null;
    let confirmedNotFound = false;

    if (activeUid && activeUid !== 'default' && activeUid !== 'global') {
      const fetchResult = await fetchUserSaveDetailed(activeUid);
      if (fetchResult.status === 'found') {
        const pgUser = fetchResult.record;
        markUserCloudHydrated(activeUid);
        userRaw = {
          ...(pgUser.raw_save || {}),
          version: pgUser.version,
          stats: pgUser.stats,
          inventory: pgUser.inventory,
          rewards: pgUser.rewards,
          nyanProgress: pgUser.nyan_progress,
          diary: pgUser.diary,
        };

        // Sync cloud snapshots into local cache (merged, never overwriting local)
        try {
          if (typeof window !== 'undefined' && Array.isArray(pgUser.raw_save?.snapshots) && pgUser.raw_save.snapshots.length > 0) {
            const snapKey = `kenchiko_snapshots_${activeUid.trim().toLowerCase()}`;
            const rawLocal = localStorage.getItem(snapKey);
            const localSnaps = rawLocal ? JSON.parse(rawLocal) : [];
            const mergedSnaps = mergeSnapshotArrays(
              Array.isArray(localSnaps) ? localSnaps : [],
              pgUser.raw_save.snapshots
            ).slice(0, 30);
            localStorage.setItem(snapKey, JSON.stringify(mergedSnaps));
          }
        } catch {}
      } else if (fetchResult.status === 'not_found') {
        confirmedNotFound = true;
        markUserCloudHydrated(activeUid);
      } else {
        // auth_error or network_error -> KEEP CLOUD WRITE LOCKED!
        clearUserCloudHydrated(activeUid);
        userFetchError = fetchResult.error;
      }
    }

    let baseData: any = DEFAULT_INITIAL_STATE;
    if (userRaw && localBackup) {
      // Advantageously merge remote and local so that neither local nor remote progress is lost
      const mergedProg = mergeUserProgressSafely(
        extractBestProgressMap(localBackup),
        extractBestProgressMap(userRaw)
      );
      const mergedRewards = mergeRewardStatesSafe(localBackup.rewards, userRaw.rewards);
      const mergedDiary = deduplicateDiarySafe([...(userRaw.diary || []), ...(localBackup.diary || [])]);
      const mergedInventory = mergeInventorySafe(localBackup.inventory, userRaw.inventory);

      baseData = {
        ...localBackup,
        ...userRaw,
        nyanProgress: mergedProg,
        rewards: mergedRewards,
        diary: mergedDiary,
        inventory: mergedInventory,
        stats: {
          totalTrips: Math.max(localBackup.stats?.totalTrips || 0, userRaw.stats?.totalTrips || 0),
          totalEncounters: Math.max(localBackup.stats?.totalEncounters || 0, userRaw.stats?.totalEncounters || 0),
          totalPetCount: Math.max((localBackup.stats as any)?.totalPetCount || 0, (userRaw.stats as any)?.totalPetCount || 0),
          totalNapMinutes: Math.max(localBackup.stats?.totalNapMinutes || 0, userRaw.stats?.totalNapMinutes || 0),
          totalSnacksEaten: Math.max(localBackup.stats?.totalSnacksEaten || 0, userRaw.stats?.totalSnacksEaten || 0),
        },
      };
    } else {
      baseData = userRaw || localBackup || DEFAULT_INITIAL_STATE;
    }

    const reconstructed = reconstructGameSaveData(baseData, pureMasterNyans);

    // Inject shared master data (asobi, ouen, kounichan)
    if (masterData) {
      if (masterData.asobiList && masterData.asobiList.length > 0) {
        reconstructed.asobiList = masterData.asobiList;
      }
      if (masterData.ouenList && masterData.ouenList.length > 0) {
        reconstructed.ouenList = masterData.ouenList;
      }
      if (masterData.ouenCategories && masterData.ouenCategories.length > 0) {
        reconstructed.ouenCategories = masterData.ouenCategories;
      }
      if (masterData.kounichan) {
        reconstructed.kounichan = masterData.kounichan;
      }
    }

    // Only write local backup if we actually have data (don't overwrite an existing local backup with empty defaults on error)
    if (!userFetchError || localBackup) {
      saveLocalBackup(reconstructed, activeUid);
    }

    const authError = activeUid ? getPostgrestAuthError() : null;
    const effectiveError = userFetchError || authError;
    if (effectiveError) {
      connectionStatus.isConnected = false;
      connectionStatus.isOffline = true;
      connectionStatus.masterStatus = masterData ? 'synced' : 'fallback_local';
      connectionStatus.lastError = effectiveError;
      notifyStatusChange();

      return {
        success: false,
        data: reconstructed,
        state: reconstructed,
        masterChanged: false,
        masterStatus: masterData ? 'synced' : 'fallback_local',
        masterVersion: masterData?.version || 1,
        isNewUser: false, // NEVER treat fetch failure as a new user!
        isOffline: true,
        error: effectiveError,
        connectionMessage: effectiveError,
      };
    }

    connectionStatus.isConnected = true;
    connectionStatus.isOffline = false;
    connectionStatus.masterStatus = 'synced';
    connectionStatus.lastError = undefined;
    recordCloudSyncTime();
    notifyStatusChange();

    return {
      success: true,
      data: reconstructed,
      state: reconstructed,
      masterChanged: false,
      masterStatus: 'synced',
      masterVersion: masterData?.version || 1,
      isNewUser: confirmedNotFound && !localBackup,
      isOffline: false,
      connectionMessage: 'Synology PostgreSQL クラウド同期完了',
    };
  } catch (err: any) {
    console.warn('[SynologySync] Initial state fetch fallback to local:', err);
    if (activeUid) {
      clearUserCloudHydrated(activeUid);
    }
    const fallback = localBackup
      ? reconstructGameSaveData(localBackup, INITIAL_NYANS)
      : DEFAULT_INITIAL_STATE;
    connectionStatus.isConnected = false;
    connectionStatus.isOffline = true;
    connectionStatus.masterStatus = 'fallback_local';
    connectionStatus.lastError = err?.message;
    notifyStatusChange();

    return {
      success: false,
      data: fallback,
      state: fallback,
      masterChanged: false,
      masterStatus: 'fallback_local',
      isNewUser: false, // NEVER treat exception as a new user!
      isOffline: true,
      masterErrorDetail: err?.message,
      error: err?.message,
      connectionMessage: 'オフライン（端末ローカルで動作中・クラウド上書き保護中）',
    };
  }
}

/**
 * タブ復帰（visibilitychange）や別端末併用時の巻き戻しを防ぐため、
 * サーバー上の最新レコードを取得して現在のメモリ状態と有利マージする。
 */
export async function pullAndMergeCloudState(
  currentSave: GameSaveData
): Promise<{ merged: GameSaveData; updated: boolean } | null> {
  const activeUid = getActiveUserId();
  if (!activeUid || activeUid === 'default' || activeUid === 'global') return null;

  const fetchRes = await fetchUserSaveDetailed(activeUid);
  if (fetchRes.status === 'auth_error') {
    connectionStatus.isConnected = false;
    connectionStatus.isOffline = true;
    connectionStatus.lastError = fetchRes.error;
    notifyStatusChange();
    return null;
  }
  if (fetchRes.status === 'network_error') {
    return null;
  }

  markUserCloudHydrated(activeUid);
  if (fetchRes.status === 'not_found') {
    return { merged: currentSave, updated: false };
  }

  const merged = mergeGameSaveWithServerRecord(currentSave, fetchRes.record);
  saveLocalBackup(merged, activeUid);

  if (connectionStatus.isOffline) {
    connectionStatus.isConnected = true;
    connectionStatus.isOffline = false;
    connectionStatus.lastError = undefined;
    notifyStatusChange();
  }

  return { merged, updated: true };
}

export function updateLastWrittenHash(_hash: string): void {}

export function recordFirestoreWrite(_docName: string, _count: number = 1): void {
  recordAuditLog('WRITE', 'SynologySync', 'synology_pg');
}

export function recordFirestoreRead(_docName: string, _count: number = 1): void {
  recordAuditLog('READ', 'SynologySync', 'synology_pg');
}

export function getFirebaseAccessStats(): CloudAccessStats {
  return {
    sessionReads: 0,
    sessionWrites: 0,
    readLogs: [],
    writeLogs: [],
  };
}

export function resetFirebaseAccessStats(): void {}

export function getMeaningfulUserProgressHash(doc: UserProgressDoc): string {
  try {
    return JSON.stringify({
      v: doc.version,
      np: doc.nyanProgress,
      k: {
        loc: doc.kenchiko.currentLocation,
        act: doc.kenchiko.currentActivityTitle,
        comp: doc.kenchiko.currentCompanionNyanId,
      },
      invCount: doc.inventory?.length || 0,
      diaryCount: doc.diary?.length || 0,
    });
  } catch {
    return String(Date.now());
  }
}

export async function executeFirestoreWrite(
  _dataToSync: GameSaveData,
  _activeConfig?: FirebaseCustomConfig,
  _options?: any
): Promise<{ success: boolean; error?: string }> {
  return syncSaveDataToCloud(_dataToSync);
}

export async function syncSaveDataToFirebase(
  dataToSync: GameSaveData,
  _isImmediate: boolean = false,
  _customConfig?: FirebaseCustomConfig
): Promise<{ success: boolean; error?: string; timestamp?: number }> {
  return syncSaveDataToCloud(dataToSync, _isImmediate, _customConfig);
}

/**
 * 書き込みロック（Write Gate）を通した安全なクラウド保存の共通パイプライン。
 * 未ハイドレート状態（初回取得失敗・タイムアウト等）の場合は、
 * いきなり上書きせず「最新サーバー状態を取得→有利マージ」に成功してから初めて保存する。
 */
async function guardedCloudWrite(
  activeUid: string,
  dataToSync: GameSaveData,
  options: SaveUserSaveOptions = {}
): Promise<{ success: boolean; error?: string; timestamp?: number; mergedSave?: GameSaveData }> {
  if (!activeUid || activeUid === 'default' || activeUid === 'global') {
    return { success: false, error: 'デフォルトユーザーはクラウド保存の対象外です' };
  }

  let effectiveSave = dataToSync;

  // Write Gate: 未ハイドレートなら、まずサーバーから最新を取得して有利マージを試みる
  if (!options.forceReset && !isUserCloudHydrated(activeUid)) {
    if (options.keepalive) {
      // ページ離脱時はハイドレート確認ができないため、ローカル保護のみに留めてクラウド上書きを中止
      console.warn(`[SynologySync] 🛡️ Write Gate: "${activeUid}" は未同期のため終了時クラウド上書きを安全にスキップしました`);
      return { success: false, error: '未同期状態のためクラウド上書きを保護停止しました' };
    }

    const hydrateRes = await fetchUserSaveDetailed(activeUid);
    if (hydrateRes.status === 'auth_error' || hydrateRes.status === 'network_error') {
      connectionStatus.isConnected = false;
      connectionStatus.isOffline = true;
      connectionStatus.lastError = hydrateRes.error;
      notifyStatusChange();
      console.warn(`[SynologySync] 🛡️ Write Gate: "${activeUid}" のクラウド状態未確認のため上書きを阻止しました (${hydrateRes.error})`);
      return { success: false, error: hydrateRes.error };
    }

    markUserCloudHydrated(activeUid);
    if (hydrateRes.status === 'found') {
      effectiveSave = mergeGameSaveWithServerRecord(dataToSync, hydrateRes.record);
      saveLocalBackup(effectiveSave, activeUid);
      notifyMergedCloudSave(effectiveSave);
    }
  }

  const res = await saveUserSaveToPostgrest(activeUid, effectiveSave, options);
  if (!res.success) {
    if (res.status === 401) {
      connectionStatus.isConnected = false;
      connectionStatus.isOffline = true;
      connectionStatus.lastError = res.error || POSTGREST_AUTH_ERROR_MESSAGE;
      notifyStatusChange();
    }
    return { success: false, error: res.error };
  }

  if (res.wasMergedWithServer && res.mergedSave) {
    saveLocalBackup(res.mergedSave, activeUid);
    notifyMergedCloudSave(res.mergedSave);
  }

  connectionStatus.isConnected = true;
  connectionStatus.isOffline = false;
  connectionStatus.lastError = undefined;
  recordAuditLog('WRITE', 'guardedCloudWrite', `user_saves/${activeUid}`);
  recordCloudSyncTime();
  notifyStatusChange();
  return {
    success: true,
    timestamp: Date.now(),
    mergedSave: res.mergedSave,
  };
}

export async function syncSaveDataToCloud(
  dataToSync: GameSaveData,
  _isImmediate: boolean = false,
  _customConfig?: CloudCustomConfig
): Promise<{ success: boolean; error?: string; timestamp?: number }> {
  const activeUid = getActiveUserId() || 'default';
  saveLocalBackup(dataToSync, activeUid);

  try {
    return await guardedCloudWrite(activeUid, dataToSync);
  } catch (err: any) {
    return { success: false, error: err?.message || 'Synology保存エラー' };
  }
}

export async function saveResetStateToCloud(
  freshData: GameSaveData
): Promise<{ success: boolean; error?: string; timestamp?: number }> {
  const activeUid = getActiveUserId() || 'default';
  saveLocalBackup(freshData, activeUid);
  if (activeUid && activeUid !== 'default' && activeUid !== 'global') {
    markUserCloudHydrated(activeUid);
  }
  try {
    return await guardedCloudWrite(activeUid, freshData, { forceReset: true });
  } catch (err: any) {
    return { success: false, error: err?.message || 'Synology初期化保存エラー' };
  }
}

export async function saveOnUserAction(
  saveData: GameSaveData,
  _activeConfig?: CloudCustomConfig | boolean
): Promise<void> {
  const activeUid = getActiveUserId() || 'default';
  saveLocalBackup(saveData, activeUid);

  // クラウド保存を先に直列実行し、完了後に優位変更スナップショットを記録（レースコンディション根絶）
  const writeRes = await guardedCloudWrite(activeUid, saveData).catch((e) => {
    console.warn('[SynologySync] saveOnUserAction background notice:', e);
    return { success: false as const, mergedSave: undefined };
  });

  // 優位な進捗変更があれば10日分スナップショットに自動記録（未同期状態では空スナップショットを作らない）
  if (isUserCloudHydrated(activeUid)) {
    try {
      saveSnapshotIfAdvantageous(activeUid, writeRes.mergedSave || saveData);
    } catch (err) {
      console.warn('[SnapshotService] auto-snapshot error:', err);
    }
  }
}

export async function saveOnAppExit(
  saveData: GameSaveData,
  _activeConfig?: CloudCustomConfig | boolean
): Promise<void> {
  const activeUid = getActiveUserId() || 'default';
  saveLocalBackup(saveData, activeUid);

  if (!isUserCloudHydrated(activeUid)) {
    return;
  }

  try {
    saveSnapshotIfAdvantageous(activeUid, saveData, 'アプリ終了時セーブ');
  } catch (err) {
    console.warn('[SnapshotService] exit-snapshot error:', err);
  }

  await guardedCloudWrite(activeUid, saveData, { keepalive: true }).catch(() => {});
}

export async function saveGlobalAsobiList(
  asobiList: KenchikoAsobi[]
): Promise<{ success: boolean; error?: string }> {
  return saveMasterAsobiToPostgrest(asobiList);
}

export async function saveGlobalOuenList(
  arg1: OuenItem[] | OuenCategory[],
  arg2?: OuenCategory[] | OuenItem[]
): Promise<{ success: boolean; error?: string }> {
  let items: OuenItem[] = [];
  let categories: OuenCategory[] = [];

  if (Array.isArray(arg1) && arg1.length > 0 && 'message' in (arg1[0] as any)) {
    items = arg1 as OuenItem[];
    categories = (arg2 as OuenCategory[]) || [];
  } else if (Array.isArray(arg1) && arg1.length > 0 && 'label' in (arg1[0] as any)) {
    categories = arg1 as OuenCategory[];
    items = (arg2 as OuenItem[]) || [];
  } else if (Array.isArray(arg2) && arg2.length > 0 && 'message' in (arg2[0] as any)) {
    items = arg2 as OuenItem[];
    categories = (arg1 as OuenCategory[]) || [];
  } else {
    items = (arg1 as any[]) || [];
    categories = (arg2 as any[]) || [];
  }

  return saveMasterOuenToPostgrest(categories, items);
}

export async function fetchGlobalOuenList(): Promise<{
  success: boolean;
  ouenList: OuenItem[];
  ouenCategories: OuenCategory[];
  categories: OuenCategory[];
  items: OuenItem[];
  error?: string;
}> {
  const master = await fetchFullMasterDataFromPostgrest();
  if (!master) {
    return {
      success: false,
      ouenList: INITIAL_OUEN_LIST,
      ouenCategories: INITIAL_OUEN_CATEGORIES,
      categories: INITIAL_OUEN_CATEGORIES,
      items: INITIAL_OUEN_LIST,
      error: '取得できませんでした',
    };
  }
  const cats = master.ouenCategories || INITIAL_OUEN_CATEGORIES;
  const items = master.ouenList || INITIAL_OUEN_LIST;
  return {
    success: true,
    ouenList: items,
    ouenCategories: cats,
    categories: cats,
    items: items,
  };
}

export async function saveGlobalKounichanSettings(
  settings: any
): Promise<{ success: boolean; error?: string }> {
  return saveMasterSettingsToPostgrest({ kounichan_settings: settings });
}

export function subscribeToFirebaseState(_onUpdate: any): () => void {
  return () => {};
}

export function subscribeToCloudState(_onUpdate: any): () => void {
  return () => {};
}

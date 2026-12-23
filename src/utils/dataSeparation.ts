/**
 * Data Separation & Transformation Utilities
 * 
 * けんちこワールドの「公式マスターデータ」と「ユーザー固有進行度データ」を
 * 構造的・論理的に完全分離し、安全に合成・変換するためのユーティリティです。
 * 
 * 4重セーフティネット原則:
 * 1. 公式マスターデータにはユーザー進行度（発見・親密度など）を1ミリも混入させない
 * 2. ユーザー個別データにはマスター定義（セリフ・画像など）を混入させない
 * 3. 常に「ユーザーに有利なマージ（進行度が高い方を絶対採用）」を適用する
 * 4. 寛容な抽出（旧形式や破損形式のデータからも進行度を100%救出する）
 */

import {
  MasterNyanCharacter,
  UserNyanProgress,
  NyanCharacter,
  GameMasterData,
  UserProgressData,
  GameSaveData,
} from '../types';

/**
 * 任意のキャラクターオブジェクトからマスター定義のみを抽出・クレンジングする。
 * ユーザー進行度（discovered, friendshipLevel, playCount, lastMetAt など）は
 * 完全に削除されます。
 */
export function cleanseMasterCharacter(raw: any): MasterNyanCharacter {
  if (!raw || typeof raw !== 'object') {
    return {
      no: 0,
      name: '不明なにゃんこ',
      reading: 'ふめいなにゃんこ',
      motif: '',
      firstAppeared: '',
      episode: '',
      promptJa: '',
      promptEn: '',
    };
  }

  const clean: MasterNyanCharacter = {
    no: Number(raw.no) || 0,
    name: String(raw.name || '').trim() || `にゃんこ No.${raw.no}`,
    reading: String(raw.reading || raw.name || '').trim(),
    motif: String(raw.motif || '').trim(),
    firstAppeared: String(raw.firstAppeared || '').trim(),
    episode: String(raw.episode || '').trim(),
    promptJa: String(raw.promptJa || '').trim(),
    promptEn: String(raw.promptEn || '').trim(),
  };

  if (raw.dialogue) clean.dialogue = String(raw.dialogue).trim();
  if (raw.dialogueMeaning) clean.dialogueMeaning = String(raw.dialogueMeaning).trim();
  if (typeof raw.hasStory === 'boolean') clean.hasStory = raw.hasStory;
  if (raw.customImageUrl) clean.customImageUrl = String(raw.customImageUrl);
  if (raw.rawImageUrl) clean.rawImageUrl = String(raw.rawImageUrl);
  if (typeof raw.hasCustomImage === 'boolean') clean.hasCustomImage = raw.hasCustomImage;
  if (raw.transparency && typeof raw.transparency === 'object') {
    clean.transparency = {
      enableTransparency: Boolean(raw.transparency.enableTransparency),
      tolerance: Math.max(5, Math.min(80, Number(raw.transparency.tolerance) || 30)),
      trimPadding: Boolean(raw.transparency.trimPadding),
    };
  }
  if (Array.isArray(raw.favoriteItems)) {
    clean.favoriteItems = raw.favoriteItems.map(String);
  }
  if (Array.isArray(raw.favoriteLocations)) {
    clean.favoriteLocations = raw.favoriteLocations as any[];
  }

  return clean;
}

/**
 * マスターキャラクター配列を一括クレンジング・整列する。
 */
export function cleanseMasterCharacters(rawList: any[]): MasterNyanCharacter[] {
  if (!Array.isArray(rawList)) return [];
  const map = new Map<number, MasterNyanCharacter>();

  for (const item of rawList) {
    const cleansed = cleanseMasterCharacter(item);
    if (cleansed.no > 0) {
      // 既存定義があれば上書き（後勝ち）、または保持
      map.set(cleansed.no, cleansed);
    }
  }

  return Array.from(map.values()).sort((a, b) => a.no - b.no);
}

/**
 * 任意のオブジェクトからユーザー進行度のみを安全に抽出する。
 */
export function extractUserNyanProgress(raw: any): UserNyanProgress {
  if (!raw || typeof raw !== 'object') {
    return {
      discovered: false,
      playCount: 0,
      friendshipLevel: 1,
    };
  }

  const isDiscovered = Boolean(raw.discovered || raw.discoveryDate);
  const friendshipLevel = Math.max(1, Number(raw.friendshipLevel) || 1);
  const playCount = Math.max(0, Number(raw.playCount) || 0);
  const lastMetAt = Number(raw.lastMetAt) || undefined;
  const discoveryDate = raw.discoveryDate ? String(raw.discoveryDate) : undefined;

  const progress: UserNyanProgress = {
    discovered: isDiscovered,
    playCount,
    friendshipLevel,
  };

  if (discoveryDate) progress.discoveryDate = discoveryDate;
  if (lastMetAt && lastMetAt > 0) progress.lastMetAt = lastMetAt;

  return progress;
}

/**
 * キャラクターリストまたは旧形式オブジェクトから進行度マップを作成する。
 */
export function extractProgressMap(
  charactersOrProgress: any
): Record<number, UserNyanProgress> {
  const result: Record<number, UserNyanProgress> = {};
  if (!charactersOrProgress) return result;

  // 1. すでにマップ形式 (nyanProgress: Record<number, ...>) の場合
  if (!Array.isArray(charactersOrProgress) && typeof charactersOrProgress === 'object') {
    for (const [key, val] of Object.entries(charactersOrProgress)) {
      const no = Number(key);
      if (no > 0 && val) {
        const p = extractUserNyanProgress(val);
        // 意味のある進行度がある場合のみ保持
        if (p.discovered || p.friendshipLevel > 1 || p.playCount > 0 || p.lastMetAt) {
          result[no] = p;
        }
      }
    }
    return result;
  }

  // 2. 配列形式 (characters: NyanCharacter[]) の場合
  if (Array.isArray(charactersOrProgress)) {
    for (const item of charactersOrProgress) {
      if (item && typeof item === 'object') {
        const no = Number(item.no);
        if (no > 0) {
          const p = extractUserNyanProgress(item);
          if (p.discovered || p.friendshipLevel > 1 || p.playCount > 0 || p.lastMetAt) {
            result[no] = p;
          }
        }
      }
    }
  }

  return result;
}

/**
 * 2つのユーザー進行度マップを「ユーザー有利マージ（Advantageous Merge）」で統合する。
 * - 発見済み (discovered) は true が絶対優先
 * - 親密度 (friendshipLevel) は大きい方が優先
 * - 遊び回数 (playCount) は大きい方が優先
 * - 最終遭遇時刻 (lastMetAt) は新しい方が優先
 * - 発見日 (discoveryDate) はすでにある方が優先（古い初遭遇日を保護）
 */
export function mergeUserProgressSafely(
  base: Record<number, UserNyanProgress> = {},
  incoming: Record<number, UserNyanProgress> = {}
): Record<number, UserNyanProgress> {
  const merged: Record<number, UserNyanProgress> = { ...base };

  for (const [key, incVal] of Object.entries(incoming)) {
    const no = Number(key);
    if (!no || !incVal) continue;

    const baseVal = merged[no];
    if (!baseVal) {
      merged[no] = { ...incVal };
      continue;
    }

    // 有利マージロジック
    const isDiscovered = Boolean(baseVal.discovered || incVal.discovered);
    const discoveryDate = baseVal.discoveryDate || incVal.discoveryDate;
    const friendshipLevel = Math.max(baseVal.friendshipLevel || 1, incVal.friendshipLevel || 1);
    const playCount = Math.max(baseVal.playCount || 0, incVal.playCount || 0);
    const lastMetAt = Math.max(baseVal.lastMetAt || 0, incVal.lastMetAt || 0);

    merged[no] = {
      discovered: isDiscovered,
      friendshipLevel,
      playCount,
      ...(discoveryDate ? { discoveryDate } : {}),
      ...(lastMetAt > 0 ? { lastMetAt } : {}),
    };
  }

  return merged;
}

/**
 * 公式マスター定義とユーザー進行度を安全に合成し、UIコンポーネント用の
 * NyanCharacter[] を生成する。
 * 
 * 整合性保証:
 * - キャラの名前・画像・セリフ・設定などは100%公式マスターの値を使用
 * - 発見状態・親密度・遭遇日は100%ユーザー進行度の値を使用
 */
export function composeCharacters(
  masterNyans: MasterNyanCharacter[],
  progressMap: Record<number, UserNyanProgress> = {}
): NyanCharacter[] {
  if (!Array.isArray(masterNyans)) return [];

  return masterNyans.map((master) => {
    const progress = progressMap[master.no];

    return {
      ...master,
      discovered: Boolean(progress?.discovered),
      discoveryDate: progress?.discoveryDate,
      lastMetAt: progress?.lastMetAt || 0,
      friendshipLevel: Math.max(progress?.friendshipLevel || 1, 1),
      playCount: progress?.playCount || 0,
    };
  });
}

/**
 * 統合GameSaveDataから純粋なUserProgressDataを抽出する。
 */
export function extractUserProgressFromSaveData(
  saveData: GameSaveData,
  userId?: string
): UserProgressData {
  const progressMap = extractProgressMap(saveData.characters);
  const discoveredNos = Object.entries(progressMap)
    .filter(([_, p]) => p.discovered)
    .map(([no]) => Number(no))
    .sort((a, b) => a - b);

  return {
    version: saveData.version || 1,
    userId: userId || undefined,
    kenchiko: { ...saveData.kenchiko },
    discoveredNyanNos: discoveredNos,
    nyanProgress: progressMap,
    inventory: Array.isArray(saveData.inventory) ? [...saveData.inventory] : [],
    diary: Array.isArray(saveData.diary) ? [...saveData.diary] : [],
    stats: {
      totalEncounters: saveData.stats?.totalEncounters || 0,
      totalSnacksEaten: saveData.stats?.totalSnacksEaten || 0,
      totalNapMinutes: saveData.stats?.totalNapMinutes || 0,
      totalTrips: saveData.stats?.totalTrips || 0,
    },
    rewards: saveData.rewards ? { ...saveData.rewards } : undefined,
    lastSaved: saveData.lastSaved || Date.now(),
  };
}

/**
 * 公式マスターとユーザー進行度から、React state用のGameSaveDataを合成する。
 */
export function composeGameSaveData(
  master: GameMasterData,
  progress: UserProgressData,
  extra?: Partial<GameSaveData>
): GameSaveData {
  const characters = composeCharacters(master.characters, progress.nyanProgress);

  return {
    version: master.version || 1,
    kenchiko: { ...progress.kenchiko },
    characters,
    inventory: progress.inventory ? [...progress.inventory] : [],
    diary: progress.diary ? [...progress.diary] : [],
    asobiList: master.asobiList ? [...master.asobiList] : [],
    ouenCategories: master.ouenCategories ? [...master.ouenCategories] : [],
    ouenList: master.ouenList ? [...master.ouenList] : [],
    kihonNyanCustomImageUrl: master.kihonNyanCustomImageUrl,
    googleDriveFolderUrl: master.googleDriveFolderUrl,
    stats: { ...progress.stats },
    rewards: progress.rewards ? { ...progress.rewards } : undefined,
    kounichan: master.kounichan,
    lastSaved: progress.lastSaved || Date.now(),
    githubRepo: extra?.githubRepo || 'ken-chiko',
    autoSyncGithub: extra?.autoSyncGithub ?? true,
  };
}

/**
 * nyanProgress と characters の両方から進行度を抽出し、有利マージした完全なマップを返す。
 * 空の nyanProgress: {} が characters 配列を覆い隠してしまう事故を防止する。
 */
export function extractBestProgressMap(source: any): Record<number, UserNyanProgress> {
  if (!source || typeof source !== 'object') return {};
  const fromMap = extractProgressMap(source.nyanProgress || source.nyan_progress);
  const fromChars = extractProgressMap(source.characters);
  return mergeUserProgressSafely(fromMap, fromChars);
}

/**
 * 進行度マップ・配列・セーブデータから発見済みにゃんこ数を集計する。
 */
export function countDiscoveredNyans(source: any): number {
  const map =
    source && typeof source === 'object' && ('characters' in source || 'nyanProgress' in source || 'nyan_progress' in source)
      ? extractBestProgressMap(source)
      : extractProgressMap(source);
  let count = 0;
  for (const val of Object.values(map)) {
    if (val?.discovered) count++;
  }
  return count;
}

/**
 * 絵日記エントリを ID ベースで重複排除し、新しい順に整列する。
 */
export function deduplicateDiarySafe(diary: any[]): any[] {
  if (!Array.isArray(diary)) return [];
  const seen = new Set<string>();
  const unique: any[] = [];
  for (const d of diary) {
    if (!d || !d.id) continue;
    if (!seen.has(d.id)) {
      seen.add(d.id);
      unique.push(d);
    }
  }
  return unique.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
}

/**
 * リワード状態（ポイント・チケット・ガラポン履歴・読了ストーリー・特別ギフト）を有利マージする。
 */
export function mergeRewardStatesSafe(localRewards?: any, remoteRewards?: any): any {
  const defaultRewards = {
    points: 0,
    lifetimePoints: 0,
    hasClaimedInitialDiscoveryBonus: false,
    initialBonusAmount: 0,
    readStoryIds: [],
    claimedSpecialGiftIds: [],
    tickets: [],
    history: [],
    lastUpdated: 0,
  };
  if (!localRewards && !remoteRewards) return defaultRewards;
  if (!remoteRewards) return { ...defaultRewards, ...localRewards };
  if (!localRewards) return { ...defaultRewards, ...remoteRewards };

  const mergedPoints = Math.max(localRewards.points || 0, remoteRewards.points || 0);
  const mergedLifetime = Math.max(localRewards.lifetimePoints || 0, remoteRewards.lifetimePoints || 0);

  const ticketMap = new Map<string, any>();
  for (const t of [...(localRewards.tickets || []), ...(remoteRewards.tickets || [])]) {
    if (!t || !t.id) continue;
    if (!ticketMap.has(t.id)) {
      ticketMap.set(t.id, { ...t });
    } else {
      const existing = ticketMap.get(t.id)!;
      if (t.isUsed || existing.isUsed) {
        ticketMap.set(t.id, { ...existing, isUsed: true, usedAt: t.usedAt || existing.usedAt });
      }
    }
  }

  const historyMap = new Map<string, any>();
  for (const g of [...(localRewards.history || []), ...(remoteRewards.history || [])]) {
    if (!g || !g.id) continue;
    if (!historyMap.has(g.id)) {
      historyMap.set(g.id, { ...g });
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
    hasClaimedInitialDiscoveryBonus: Boolean(
      localRewards.hasClaimedInitialDiscoveryBonus || remoteRewards.hasClaimedInitialDiscoveryBonus
    ),
    initialBonusAmount: Math.max(localRewards.initialBonusAmount || 0, remoteRewards.initialBonusAmount || 0),
    lastPettedDate: remoteRewards.lastPettedDate || localRewards.lastPettedDate,
    readStoryIds,
    claimedSpecialGiftIds,
    tickets: Array.from(ticketMap.values()).sort((a, b) => (b.obtainedAt || 0) - (a.obtainedAt || 0)),
    history: Array.from(historyMap.values()).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)),
    lastUpdated: Math.max(localRewards.lastUpdated || 0, remoteRewards.lastUpdated || 0),
  };
}

/**
 * インベントリ配列をアイテムIDごとに数量の大きい方で有利マージする。
 */
export function mergeInventorySafe(localInv?: any[], remoteInv?: any[]): any[] {
  const invMap = new Map<string, any>();
  for (const item of [...(remoteInv || []), ...(localInv || [])]) {
    if (!item || !item.id) continue;
    if (!invMap.has(item.id)) {
      invMap.set(item.id, { ...item });
    } else {
      const cur = invMap.get(item.id)!;
      invMap.set(item.id, {
        ...cur,
        ...item,
        count: Math.max(Number(cur.count) || 0, Number(item.count) || 0),
      });
    }
  }
  return Array.from(invMap.values());
}

/**
 * ローカルとクラウドのスナップショット配列を ID ベースで安全統合する。
 * 片方が空でも、もう片方のスナップショットを決して消去しない。
 */
export function mergeSnapshotArrays(localSnaps?: any[], remoteSnaps?: any[]): any[] {
  const map = new Map<string, any>();
  for (const snap of [...(remoteSnaps || []), ...(localSnaps || [])]) {
    if (!snap || typeof snap !== 'object') continue;
    const key = snap.id || `${snap.dateStr || ''}_${snap.timestamp || 0}`;
    if (!map.has(key)) {
      map.set(key, snap);
    }
  }
  return Array.from(map.values()).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
}

/**
 * クライアント上の GameSaveData とサーバー上の user_saves レコードを
 * 1ビットも失わない「有利マージ」で統合する。
 */
export function mergeGameSaveWithServerRecord(
  localSave: GameSaveData,
  serverRecord: {
    version?: number;
    stats?: any;
    inventory?: any;
    rewards?: any;
    nyan_progress?: Record<string, any>;
    diary?: any[];
    raw_save?: any;
  }
): GameSaveData {
  const localProg = extractBestProgressMap(localSave);
  const remoteProg = extractProgressMap(serverRecord.nyan_progress || serverRecord.raw_save?.nyanProgress);
  const mergedProg = mergeUserProgressSafely(remoteProg, localProg);

  const mergedCharacters: NyanCharacter[] = Array.isArray(localSave.characters) && localSave.characters.length > 0
    ? localSave.characters.map((ch) => {
        const prog = mergedProg[ch.no];
        if (!prog) return ch;
        return {
          ...ch,
          discovered: Boolean(ch.discovered || prog.discovered),
          discoveryDate: ch.discoveryDate || prog.discoveryDate,
          friendshipLevel: Math.max(ch.friendshipLevel || 1, prog.friendshipLevel || 1),
          playCount: Math.max(ch.playCount || 0, prog.playCount || 0),
          lastMetAt: Math.max(ch.lastMetAt || 0, prog.lastMetAt || 0),
        };
      })
    : [];

  const mergedRewards = mergeRewardStatesSafe(localSave.rewards, serverRecord.rewards);
  const mergedDiary = deduplicateDiarySafe([
    ...(localSave.diary || []),
    ...(Array.isArray(serverRecord.diary) ? serverRecord.diary : []),
  ]);
  const mergedInventory = mergeInventorySafe(
    localSave.inventory,
    Array.isArray(serverRecord.inventory) ? serverRecord.inventory : []
  );

  const serverStats = serverRecord.stats || {};
  const localStats = localSave.stats || ({} as any);
  const mergedStats = {
    totalTrips: Math.max(Number(localStats.totalTrips) || 0, Number(serverStats.totalTrips) || 0),
    totalEncounters: Math.max(Number(localStats.totalEncounters) || 0, Number(serverStats.totalEncounters) || 0),
    totalNapMinutes: Math.max(Number(localStats.totalNapMinutes) || 0, Number(serverStats.totalNapMinutes) || 0),
    totalSnacksEaten: Math.max(Number(localStats.totalSnacksEaten) || 0, Number(serverStats.totalSnacksEaten) || 0),
    ...(localStats.totalPetCount !== undefined || serverStats.totalPetCount !== undefined
      ? { totalPetCount: Math.max(Number(localStats.totalPetCount) || 0, Number(serverStats.totalPetCount) || 0) }
      : {}),
  };

  const serverKenchiko = serverRecord.raw_save?.kenchiko || {};
  const localKenchiko = localSave.kenchiko || ({} as any);
  const localLastSaved = Number(localSave.lastSaved) || 0;
  const serverLastSaved = Number(serverRecord.raw_save?.lastSaved) || 0;
  const preferServerKenchiko = serverLastSaved > localLastSaved + 5000 && Boolean(serverKenchiko.currentLocation);

  const mergedKenchiko = {
    ...(preferServerKenchiko ? localKenchiko : serverKenchiko),
    ...(preferServerKenchiko ? serverKenchiko : localKenchiko),
    customImageUrl: localKenchiko.customImageUrl || serverKenchiko.customImageUrl,
    totalPlayTimeSec: Math.max(
      Number(localKenchiko.totalPlayTimeSec) || 0,
      Number(serverKenchiko.totalPlayTimeSec) || 0
    ),
  };

  return {
    ...localSave,
    version: Math.max(Number(localSave.version) || 1, Number(serverRecord.version) || 1),
    characters: mergedCharacters,
    nyanProgress: mergedProg,
    rewards: mergedRewards,
    diary: mergedDiary,
    inventory: mergedInventory,
    stats: mergedStats,
    kenchiko: mergedKenchiko,
    lastSaved: Math.max(Date.now(), localLastSaved, serverLastSaved),
  };
}

/**
 * LocalStorage 保存用にマスターデータと巨大Base64画像を除外した軽量セーブ形式を生成する。
 * 400KB+ の肥大化による QuotaExceededError（サイレント保存失敗）を根本解消する。
 */
export function createCompactLocalSave(saveData: GameSaveData): Record<string, any> {
  const progressMap = extractBestProgressMap(saveData);
  const cleanKenchiko: Record<string, any> = { ...(saveData.kenchiko || {}) };
  if (typeof cleanKenchiko.customImageUrl === 'string' && cleanKenchiko.customImageUrl.length > 256) {
    delete cleanKenchiko.customImageUrl;
  }

  return {
    version: saveData.version || 1,
    lastSaved: saveData.lastSaved || Date.now(),
    nyanProgress: progressMap,
    kenchiko: cleanKenchiko,
    inventory: Array.isArray(saveData.inventory) ? saveData.inventory : [],
    diary: deduplicateDiarySafe(saveData.diary || []),
    rewards: saveData.rewards || undefined,
    stats: saveData.stats || {
      totalEncounters: 0,
      totalSnacksEaten: 0,
      totalNapMinutes: 0,
      totalTrips: 0,
    },
  };
}


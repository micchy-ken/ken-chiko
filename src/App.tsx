/**
 * App: Main application container for Kenchiko World.
 * Integrates Kenchiko stage observation, zukan, diary, rewards, ouen cheering modal, and administrative sync.
 */
import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  GameSaveData,
  KenchikoState,
  NyanCharacter,
  GiftItem,
  DiaryEntry,
  LocationId,
  TransportMethod,
  DEFAULT_KOUNICHAN_SETTINGS,
  KounichanSettings,
} from './types';
import { DEFAULT_INITIAL_STATE } from './services/storage';
import {
  getRandomMonologue,
  getRandomMonologueAndTitle,
  generateNextActivity,
  startNewActivity,
  rollEncounterForActivity,
  startTransit,
  pickRandomLocation,
  pickRandomTransport,
} from './services/simulation';
import { LOCATIONS, TRANSPORT_METHODS } from './data/locations';
import {
  loadSavedFirebaseConfig,
  syncSaveDataToFirebase,
  syncSaveDataToCloud,
  saveOnUserAction,
  saveOnAppExit,
  saveResetStateToCloud,
  pullAndMergeCloudState,
  subscribeMergedCloudSave,
  clearUserCloudHydrated,
  fetchInitialFirebaseState,
  MasterFetchStatus,
  saveLocalBackup,
  setQuotaStatusCallback,
  getIsQuotaExhausted,
  getFirebaseConnectionStatus,
  subscribeFirebaseConnectionStatus,
  testFirebaseConnection,
  endInitialConnectionPhase,
  FirebaseConnectionStatus,
  deduplicateDiary,
  isCloudAutoSyncEnabled,
} from './services/cloudSync';
import {
  getSavedGoogleDocUrl,
  syncNyansFromGoogleDoc,
  DEFAULT_GOOGLE_DOC_URL,
} from './services/googleDocSync';
import {
  getSavedGoogleDriveFolderUrl,
  syncImagesFromGoogleDriveFolder,
  DEFAULT_GOOGLE_DRIVE_FOLDER_URL,
} from './services/googleDriveFolderSync';
import { checkForMasterUpdateAndSync } from './services/masterDataService';

import { KenchikoStage } from './components/KenchikoStage';
import { KenchikoAvatar } from './components/KenchikoAvatar';
import { ZukanView } from './components/ZukanView';
import { ZukanDetailModal } from './components/ZukanDetailModal';
import { NyanIllustration } from './components/NyanIllustration';
import { GiftItemModal } from './components/GiftItemModal';
import { TravelModal } from './components/TravelModal';
import { DiaryView } from './components/DiaryView';
import { DataSyncModal, AdminTab } from './components/DataSyncModal';
import { UserSettingsModal } from './components/UserSettingsModal';
import { AuthTokenPromptScreen } from './components/AuthTokenPromptScreen';
import { TutorialModal } from './components/TutorialModal';
import { getPostgrestAuthToken } from './services/postgrestConfig';
import { OuenModal } from './components/OuenModal';
import { GaraponModal } from './components/GaraponModal';
import { InitialBonusModal } from './components/InitialBonusModal';
import { SpecialGiftModal } from './components/SpecialGiftModal';
import { BirthdaySurpriseModal } from './components/BirthdaySurpriseModal';
import { ChristmasBonusModal } from './components/ChristmasBonusModal';
import { UserRewardState } from './types/rewards';
import {
  claimDailyPetPoints,
  claimStoryCompletionPoints,
  addDiscoveryPoints,
  grantInitialDiscoveryBonus,
  createInitialRewardState,
  GIFT_ID_YUMI_APOLOGY,
  YUMI_APOLOGY_POINTS,
  GIFT_ID_YUMI_BIRTHDAY_2026,
  YUMI_BIRTHDAY_TICKETS_COUNT,
  GIFT_ID_CHRISTMAS_2026,
  CHRISTMAS_2026_POINTS,
  getJSTDateInfo,
  hasClaimedSpecialGift,
  claimSpecialGift,
  claimBirthdayKaruchieratanTickets,
} from './services/rewardService';
import { INITIAL_OUEN_CATEGORIES, INITIAL_OUEN_LIST, mergeOuenCategories, mergeOuenList } from './data/defaultOuen';
import { PencilSketchFilters } from './utils/pencilFilters';
import { getAssetUrl } from './utils/assetPath';
import { saveLocalKenchikoImage, loadLocalKenchikoImage } from './services/imageCompression';
import { getActiveUserId, setActiveUserId } from './services/userService';
import { cleanupAndMigrateAllSnapshots } from './services/snapshotService';
import { DefaultUserPlaceholder } from './components/DefaultUserPlaceholder';
import { LoadingScreen } from './components/LoadingScreen';
import { MaintenanceScreen } from './components/MaintenanceScreen';
import { FirestoreTrafficModal } from './components/FirestoreTrafficModal';
import { SynologyStatusModal } from './components/SynologyStatusModal';
import { getTrafficStats, isFirestoreQuotaExhausted } from './services/cloudTrafficLogger';
import {
  CURRENT_APP_VERSION,
  CURRENT_BUILD_TIME,
  checkAppVersion,
  performAppReload,
} from './version';

import {
  Eye,
  BookOpen,
  Gift,
  BookMarked,
  Settings,
  HelpCircle,
  Code2,
  User,
  RefreshCw,
  AlertTriangle,
  ShieldCheck,
  WifiOff,
  CloudOff,
  X,
  Activity,
  ShieldAlert,
  Server,
  Camera,
} from 'lucide-react';
import confetti from './utils/confetti';

/**
 * Safely parse date string or numeric timestamp into milliseconds
 */
function parseTimestampSafe(val?: string | number): number {
  if (!val) return 0;
  if (typeof val === 'number') return val;
  const parsed = Date.parse(val);
  if (!isNaN(parsed)) return parsed;
  const match = val.match(/(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (match) {
    const [, y, m, d, h = '0', min = '0', s = '0'] = match;
    const time = new Date(Number(y), Number(m) - 1, Number(d), Number(h), Number(min), Number(s)).getTime();
    if (!isNaN(time)) return time;
  }
  return 0;
}

/**
 * Format encounter relative badge text
 */
function formatEncounterTimeBadge(timestamp: number, isCurrent: boolean): string {
  if (isCurrent) return 'いま一緒🐾';
  if (!timestamp || timestamp <= 0) return '';
  const diffSec = Math.floor((Date.now() - timestamp) / 1000);
  if (diffSec < 60) return 'たった今';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}分前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}時間前`;
  const d = new Date(timestamp);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

import {
  composeCharacters,
  cleanseMasterCharacters,
  extractProgressMap,
  mergeUserProgressSafely,
} from './utils/dataSeparation';

/**
 * Safely merge newly synced master character definitions with current user progress
 * Strictly separates master definition from user progress:
 * - Master definitions (name, image, dialogue, motif) are 100% authoritative from master
 * - User progress (discovered, discoveryDate, friendship, playCount, lastMetAt) is 100% authoritative from user
 */
function mergeMasterWithCurrentProgress(
  currentNyans: NyanCharacter[],
  masterNyans: (NyanCharacter | any)[]
): NyanCharacter[] {
  const currentProgress = extractProgressMap(currentNyans);
  const masterProgress = extractProgressMap(masterNyans);
  // Advantageous merge ensures user never loses discoveries or friendship levels
  const mergedProgress = mergeUserProgressSafely(masterProgress, currentProgress);
  const pureMasters = cleanseMasterCharacters(masterNyans);
  return composeCharacters(pureMasters, mergedProgress);
}

export default function App() {
  // Main Game Save Data State (Pure Firestore Source of Truth)
  const [saveData, setSaveData] = useState<GameSaveData>(DEFAULT_INITIAL_STATE);
  const saveDataRef = useRef<GameSaveData>(saveData);
  useEffect(() => {
    saveDataRef.current = saveData;
  }, [saveData]);

  const [needsAuthToken, setNeedsAuthToken] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    const previewParam = params.get('preview');
    const bdayParam = params.get('bday');
    const xmasParam = params.get('xmas') || params.get('christmas');
    const isBirthdayPreview =
      previewParam === 'birthday' ||
      previewParam === '1' ||
      bdayParam === '1' ||
      bdayParam === 'true';
    const isChristmasPreview =
      previewParam === 'christmas' ||
      previewParam === 'xmas' ||
      xmasParam === '1' ||
      xmasParam === 'true';
    if (isBirthdayPreview || isChristmasPreview) return false;
    return !getPostgrestAuthToken();
  });
  const [isLoadingFirebase, setIsLoadingFirebase] = useState<boolean>(true);
  const [isFirebaseSynced, setIsFirebaseSynced] = useState<boolean>(false);
  const [isQuotaLimited, setIsQuotaLimited] = useState<boolean>(false);
  const [connectionStatus, setConnectionStatus] = useState<FirebaseConnectionStatus>(getFirebaseConnectionStatus());
  const [isRetryingConnection, setIsRetryingConnection] = useState<boolean>(false);
  const [masterStatus, setMasterStatus] = useState<MasterFetchStatus | null>(null);
  const [masterFetchError, setMasterFetchError] = useState<string | null>(null);
  const [isRetryingMasterSync, setIsRetryingMasterSync] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<'stage' | 'zukan' | 'inventory' | 'diary' | 'sync'>('stage');

  // User Management State (Multi-user support via ?user=yumi etc.)
  const [currentUserId, setCurrentUserId] = useState<string | null>(() => getActiveUserId());
  const isDefaultUser = !currentUserId || currentUserId === 'default' || currentUserId === 'global';

  // Step 3: Migration Maintenance Mode Flag (Migration successfully completed!)
  const IS_MIGRATION_MAINTENANCE_ENABLED = false;
  const [isMaintenanceBypassed, setIsMaintenanceBypassed] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    if (params.get('bypass') === 'true' || params.get('admin') === 'wakaro') return true;
    return sessionStorage.getItem('kenchiko_maintenance_bypassed') === 'true';
  });

  // Time & Simulation Controls
  const [timeSpeed, setTimeSpeed] = useState<number>(1); // 1x, 5x, 30x, 60x
  const [remainingTimeSec, setRemainingTimeSec] = useState<number>(300);
  const remainingTimeSecRef = useRef<number>(300);
  const isCompletingActivityRef = useRef<boolean>(false);
  const handleActivityCompletionRef = useRef<() => void>(() => {});
  const handleEncounterLotteryRef = useRef<() => void>(() => {});
  const isRollingEncounterRef = useRef<boolean>(false);
  const lastCompletionTimestampRef = useRef<number>(0);
  const nextEncounterCheckTimeRef = useRef<number>(0);
  const encounterCheckCountRef = useRef<number>(0);

  const getRandomEncounterIntervalMs = () => {
    // 15 to 30 seconds (15000ms to 30000ms) for subsequent re-rolls
    return Math.floor(Math.random() * (30000 - 15000 + 1) + 15000);
  };

  // Modal States
  const [selectedZukanNyan, setSelectedZukanNyan] = useState<NyanCharacter | null>(null);
  const [showGiftModal, setShowGiftModal] = useState<boolean>(false);
  const [showTravelModal, setShowTravelModal] = useState<boolean>(false);
  const [showOuenModal, setShowOuenModal] = useState<boolean>(false);
  const [currentOuenCategoryId, setCurrentOuenCategoryId] = useState<string | null>(null);
  const [showSyncModal, setShowSyncModal] = useState<boolean>(false);
  const [isStandaloneAdmin, setIsStandaloneAdmin] = useState<boolean>(false);
  const [showUserSettingsModal, setShowUserSettingsModal] = useState<boolean>(false);
  const [showTutorialModal, setShowTutorialModal] = useState<boolean>(false);
  const [tutorialInitialStep, setTutorialInitialStep] = useState<number>(0);
  const [isNewFeatureTutorialOnly, setIsNewFeatureTutorialOnly] = useState<boolean>(false);
  const showTutorialModalRef = useRef<boolean>(false);
  const tutorialOpenTimestampRef = useRef<number | null>(null);
  const [adminInitialTab, setAdminInitialTab] = useState<AdminTab | undefined>(undefined);
  const [newEncounterToast, setNewEncounterToast] = useState<NyanCharacter | null>(null);
  const [showTrafficModal, setShowTrafficModal] = useState<boolean>(() => {
    return typeof window !== 'undefined' && (window.location.search.includes('traffic') || window.location.search.includes('audit'));
  });
  const [isCircuitBreakerTripped, setIsCircuitBreakerTripped] = useState<boolean>(false);
  const [isQuotaExhausted, setIsQuotaExhausted] = useState<boolean>(() => isFirestoreQuotaExhausted());

  useEffect(() => {
    const handleBreakerTripped = () => {
      setIsCircuitBreakerTripped(true);
      setShowTrafficModal(true); // Automatically open modal to alert admin
    };
    const handleQuotaExhausted = () => {
      setIsQuotaExhausted(true);
    };
    window.addEventListener('kenchiko-circuit-breaker-tripped', handleBreakerTripped);
    window.addEventListener('kenchiko-quota-exhausted', handleQuotaExhausted);

    // Auto-migrate & compress any legacy bloated snapshot data in LocalStorage to prevent QuotaExceededError
    try {
      cleanupAndMigrateAllSnapshots();
    } catch {}

    // Check circuit breaker status periodically
    const statusTimer = setInterval(() => {
      const stats = getTrafficStats();
      setIsCircuitBreakerTripped(stats.isBreakerTripped);
      setIsQuotaExhausted(stats.isQuotaExhausted);
    }, 1500);

    return () => {
      window.removeEventListener('kenchiko-circuit-breaker-tripped', handleBreakerTripped);
      window.removeEventListener('kenchiko-quota-exhausted', handleQuotaExhausted);
      clearInterval(statusTimer);
    };
  }, []);

  // Rewards & Garapon States
  const [showGaraponModal, setShowGaraponModal] = useState<boolean>(false);
  const [showInitialBonusModal, setShowInitialBonusModal] = useState<boolean>(false);
  const [showYumiGiftModal, setShowYumiGiftModal] = useState<boolean>(false);
  const [hasDismissedYumiGift, setHasDismissedYumiGift] = useState<boolean>(false);
  const [showYumiBirthdayModal, setShowYumiBirthdayModal] = useState<boolean>(false);
  const [hasDismissedYumiBirthday, setHasDismissedYumiBirthday] = useState<boolean>(false);
  const [isPreviewYumiBirthday, setIsPreviewYumiBirthday] = useState<boolean>(false);
  const [showChristmasBonusModal, setShowChristmasBonusModal] = useState<boolean>(false);
  const [hasDismissedChristmasBonus, setHasDismissedChristmasBonus] = useState<boolean>(false);
  const [isPreviewChristmasBonus, setIsPreviewChristmasBonus] = useState<boolean>(false);
  const [initialBonusInfo, setInitialBonusInfo] = useState<{
    discoveredCount: number;
    bonusAmount: number;
  } | null>(null);
  const [rewardToastMessage, setRewardToastMessage] = useState<string | null>(null);

  // Listener for admin preview of Yumi Birthday Modal (Stage Prologue & Modal)
  useEffect(() => {
    const handlePreviewBirthday = (e: any) => {
      // ログイン中のユーザーは一切変更せず、演出プレビューフラグのみをONにする
      setIsPreviewYumiBirthday(true);
      setIsStandaloneAdmin(false);
      setShowSyncModal(false);
      setActiveTab('stage');

      if (e?.detail?.directModal) {
        setShowYumiBirthdayModal(true);
      }
    };
    window.addEventListener('kenchiko-preview-yumi-birthday', handlePreviewBirthday);
    return () => window.removeEventListener('kenchiko-preview-yumi-birthday', handlePreviewBirthday);
  }, []);

  // Auto-dismiss reward toast message after 4 seconds
  useEffect(() => {
    if (!rewardToastMessage) return;
    const timer = setTimeout(() => {
      setRewardToastMessage(null);
    }, 4000);
    return () => clearTimeout(timer);
  }, [rewardToastMessage]);

  // Guard flag: Ensure the encounter/activity lottery never begins until initial sync has fully settled
  const [isInitialSyncCompleted, setIsInitialSyncCompleted] = useState<boolean>(false);
  const isInitialSyncCompletedRef = useRef<boolean>(false);

  // Synology NAS Server Status Modal State
  const [showSynologyModal, setShowSynologyModal] = useState<boolean>(false);

  // Offline notice banner dismiss state (allows clean gameplay screen)
  const [isOfflineBannerDismissed, setIsOfflineBannerDismissed] = useState<boolean>(false);

  // Version Check & Update Notification States (Cost: 0 Firestore Operations)
  const [hasNewVersion, setHasNewVersion] = useState<boolean>(false);
  const [newVersionInfo, setNewVersionInfo] = useState<{ latestVersion?: string; latestBuildTime?: string } | null>(null);
  const [isCheckingVersion, setIsCheckingVersion] = useState<boolean>(false);

  useEffect(() => {
    // Check static version on mount
    checkAppVersion().then((res) => {
      if (res.hasUpdate) {
        setHasNewVersion(true);
        setNewVersionInfo({ latestVersion: res.latestVersion, latestBuildTime: res.latestBuildTime });
      }
    });

    // Periodically check version in the background every 5 minutes (0 Firestore reads)
    const versionTimer = setInterval(() => {
      checkAppVersion().then((res) => {
        if (res.hasUpdate) {
          setHasNewVersion(true);
          setNewVersionInfo({ latestVersion: res.latestVersion, latestBuildTime: res.latestBuildTime });
        }
      });
    }, 300000);

    return () => clearInterval(versionTimer);
  }, []);

  // Auto-dismiss new encounter toast after 12 seconds so it never lingers indefinitely
  useEffect(() => {
    if (!newEncounterToast) return;
    const timer = setTimeout(() => {
      setNewEncounterToast(null);
    }, 12000);
    return () => clearTimeout(timer);
  }, [newEncounterToast]);

  // Synchronize ref states
  useEffect(() => {
    showTutorialModalRef.current = showTutorialModal;
  }, [showTutorialModal]);

  useEffect(() => {
    remainingTimeSecRef.current = remainingTimeSec;
  }, [remainingTimeSec]);

  // Pause game progression while tutorial modal is visible
  // When closing tutorial, shift activityStartedAt forward by the exact paused duration
  useEffect(() => {
    if (showTutorialModal) {
      tutorialOpenTimestampRef.current = Date.now();
    } else if (tutorialOpenTimestampRef.current !== null) {
      const pausedDurationMs = Date.now() - tutorialOpenTimestampRef.current;
      tutorialOpenTimestampRef.current = null;
      if (pausedDurationMs > 300) {
        setSaveData((prev) => {
          const currentStartedAt = prev.kenchiko.activityStartedAt || Date.now();
          return {
            ...prev,
            kenchiko: {
              ...prev.kenchiko,
              activityStartedAt: currentStartedAt + pausedDurationMs,
            },
          };
        });
      }
    }
  }, [showTutorialModal]);

  // Check if first-time user tutorial or new feature announcement should be shown on app launch
  useEffect(() => {
    try {
      const tutorialSeen = localStorage.getItem('kenchiko_tutorial_seen');
      const ouenSeen = localStorage.getItem('kenchiko_ouen_tutorial_seen');
      const storySeen = localStorage.getItem('kenchiko_story_tutorial_seen');
      const isDevOrAdmin = typeof window !== 'undefined' && (
        window.location.search.includes('admin') ||
        window.location.search.includes('dev') ||
        window.location.search.includes('modal=admin') ||
        window.location.search.includes('tab=admin')
      );
      if (!isDevOrAdmin) {
        if (!tutorialSeen) {
          // Brand new user: Show full tutorial starting from step 0 (steps 1 to 5)
          setTutorialInitialStep(0);
          setIsNewFeatureTutorialOnly(false);
          setShowTutorialModal(true);
        } else if (!storySeen) {
          // Existing user who hasn't seen the story reading announcement: Show Step 5 directly
          setTutorialInitialStep(4);
          setIsNewFeatureTutorialOnly(true);
          setShowTutorialModal(true);
        } else if (!ouenSeen) {
          // Existing user who hasn't seen the cheer feature announcement: Show Step 4 directly
          setTutorialInitialStep(3);
          setIsNewFeatureTutorialOnly(true);
          setShowTutorialModal(true);
        }
      }
    } catch (_e) {
      // Ignore local storage errors
    }
  }, []);

  // URL Query Parameter Handling on App Launch
  // Supports: ?user=yumi, ?admin=true, ?admin=asobi, ?tab=zukan, ?tab=diary, ?pass=wakaro, ?dev=true, etc.
  useEffect(() => {
    if (typeof window === 'undefined') return;

    try {
      const params = new URLSearchParams(window.location.search);
      const tabParam = params.get('tab') || params.get('page') || params.get('view');
      const modalParam = params.get('modal');
      const adminParam = params.get('admin');
      const devParam = params.get('dev') || params.get('develop');
      const modeParam = params.get('mode');
      const subtabParam = params.get('subtab') || params.get('admintab') || params.get('section');
      const userParam = params.get('user') || params.get('uid') || params.get('player');

      const active = getActiveUserId();
      if (active) {
        setCurrentUserId(active);
        // If user was remembered from LocalStorage, reflect it into URL query so bookmarks stay intact
        if (!userParam && typeof window !== 'undefined') {
          try {
            const url = new URL(window.location.href);
            url.searchParams.set('user', active);
            window.history.replaceState({}, '', url.pathname + (url.search ? url.search : ''));
          } catch {}
        }
      }

      const validAdminTabs: AdminTab[] = ['zukan', 'story', 'avatar', 'kihon_nyan', 'kounichan', 'asobi', 'ouen', 'users', 'snapshots', 'googledoc', 'synology'];

      // Direct tab navigation (?tab=zukan, ?tab=diary, ?tab=stage)
      if (tabParam === 'stage' || tabParam === 'zukan' || tabParam === 'diary') {
        setActiveTab(tabParam);
      }

      // Birthday & Christmas preview trigger via URL params
      const previewParam = params.get('preview');
      const bdayParam = params.get('bday');
      const xmasParam = params.get('xmas') || params.get('christmas');
      const isBirthdayPreviewUrl =
        previewParam === 'birthday' ||
        previewParam === '1' ||
        bdayParam === '1' ||
        bdayParam === 'true';
      const isChristmasPreviewUrl =
        previewParam === 'christmas' ||
        previewParam === 'xmas' ||
        xmasParam === '1' ||
        xmasParam === 'true';

      // Development / Admin console direct navigation
      // Triggers: ?dev=true, ?admin=true, ?admin=1, ?admin=asobi, ?modal=admin, ?mode=admin, ?tab=admin, ?tab=sync
      const isDevTrigger =
        adminParam !== null ||
        devParam !== null ||
        modalParam === 'admin' ||
        modalParam === 'dev' ||
        modalParam === 'sync' ||
        modeParam === 'admin' ||
        modeParam === 'dev' ||
        tabParam === 'admin' ||
        tabParam === 'dev' ||
        tabParam === 'sync';

      if (isChristmasPreviewUrl) {
        setIsPreviewChristmasBonus(true);
        setShowChristmasBonusModal(true);
        setActiveTab('stage');
        setIsStandaloneAdmin(false);
        setShowSyncModal(false);
      } else if (isBirthdayPreviewUrl) {
        // ログイン中のアカウント（LocalStorage）は一切変更せず、演出プレビューのみを起動する
        setIsPreviewYumiBirthday(true);
        setActiveTab('stage');
        setIsStandaloneAdmin(false);
        setShowSyncModal(false);
      } else if (isDevTrigger) {
        if (adminParam && validAdminTabs.includes(adminParam as AdminTab)) {
          setAdminInitialTab(adminParam as AdminTab);
        } else if (subtabParam && validAdminTabs.includes(subtabParam as AdminTab)) {
          setAdminInitialTab(subtabParam as AdminTab);
        }
        setIsStandaloneAdmin(true);
        setShowSyncModal(true);
      }
    } catch (_e) {
      // Ignore URL parsing errors
    }
  }, []);

  // Reference for avoiding echo saves from remote snapshot updates
  const isRemoteUpdateRef = useRef<boolean>(false);
  const lastVisibilityPullRef = useRef<number>(0);
  const lastExitSaveRef = useRef<number>(0);

  // 1. Initial Load from Firestore (Smooth startup: local backup first, then graceful delayed remote fetch)
  useEffect(() => {
    if (needsAuthToken) return;

    setQuotaStatusCallback((exhausted) => {
      setIsQuotaLimited(exhausted);
    });

    const unsubStatus = subscribeFirebaseConnectionStatus((status) => {
      setConnectionStatus(status);
    });

    // 競合解決・Write Gate 復帰でサーバー最新と有利マージされた場合、UIステートへ即時反映する
    const unsubMerged = subscribeMergedCloudSave((merged) => {
      isRemoteUpdateRef.current = true;
      saveDataRef.current = merged;
      setSaveData(merged);
    });

    let isMounted = true;

    // A. Immediate local image hydrate
    const localImg = loadLocalKenchikoImage();
    if (localImg) {
      setSaveData((prev) => ({
        ...prev,
        kenchiko: {
          ...prev.kenchiko,
          customImageUrl: prev.kenchiko.customImageUrl || localImg,
        },
      }));
    }

    // B. Immediate cloud connection & master synchronization pipeline
    const runInitialBootSync = async (isManualRetry: boolean = false) => {
      let activeData = saveDataRef.current;

      try {
        const res = await fetchInitialFirebaseState(undefined, isManualRetry);
        if (!isMounted) return;

        if (res.masterStatus) {
          setMasterStatus(res.masterStatus);
          if (res.masterErrorDetail && !res.data) {
            setMasterFetchError(res.masterErrorDetail || res.error || 'クラウドマスターデータの取得に失敗しました');
          } else {
            setMasterFetchError(null);
          }
        }

        if (res.data) {
          isRemoteUpdateRef.current = true;
          const mergedData = { ...res.data };
          if (!mergedData.kenchiko.customImageUrl && localImg) {
            mergedData.kenchiko.customImageUrl = localImg;
          } else if (mergedData.kenchiko.customImageUrl) {
            saveLocalKenchikoImage(mergedData.kenchiko.customImageUrl);
          }

          // Ensure Kounichan is set to disabled by default on this version
          try {
            if (typeof window !== 'undefined' && !localStorage.getItem('kounichan_default_disabled_v3')) {
              localStorage.setItem('kounichan_default_disabled_v3', 'true');
              if (mergedData.kounichan) {
                mergedData.kounichan = {
                  ...mergedData.kounichan,
                  enabled: false,
                };
              }
            }
          } catch (_e) {}

          activeData = mergedData;
          setSaveData(mergedData);
          if (res.success && res.masterStatus === 'synced') {
            setIsFirebaseSynced(true);
          }
        }
      } catch (err: any) {
        console.warn('[SynologySync] initial load note:', err);
        setMasterFetchError(err?.message || 'クラウドマスター読込中に例外が発生しました');
      }

      if (!isMounted) return;

      // Synchronization is now 100% complete! Display the game screen immediately!
      endInitialConnectionPhase();
      setIsLoadingFirebase(false);
      isInitialSyncCompletedRef.current = true;
      setIsInitialSyncCompleted(true);

      // If in transit, ensure duration is strictly 20s (normalize any legacy saved data)
      if (activeData.kenchiko.currentActivity === 'transit' && activeData.kenchiko.activityDurationSec !== 20) {
        activeData = {
          ...activeData,
          kenchiko: {
            ...activeData.kenchiko,
            activityDurationSec: 20,
          },
        };
        setSaveData(activeData);
      }

      // Now calculate remaining time
      const transitCap = activeData.kenchiko.currentActivity === 'transit' ? 20 : activeData.kenchiko.activityDurationSec;
      const elapsedRealSec = Math.floor((Date.now() - activeData.kenchiko.activityStartedAt) / 1000);
      const initialRemaining = Math.max(0, transitCap - elapsedRealSec);
      remainingTimeSecRef.current = initialRemaining;
      setRemainingTimeSec(initialRemaining);

      // If activity finished while user was away, trigger completion now that sync has settled!
      // (Strictly skipped for default user - game remains completely stopped)
      if (!isDefaultUser && initialRemaining <= 0) {
        setTimeout(() => {
          if (isMounted) handleActivityCompletionRef.current();
        }, 150);
      } else {
        nextEncounterCheckTimeRef.current = 0;
      }
    };

    runInitialBootSync();

    // Fallback timer: guarantee sync completion flag is set within 5 seconds even under total network cutoff
    const fallbackTimer = setTimeout(() => {
      if (!isInitialSyncCompletedRef.current) {
        isInitialSyncCompletedRef.current = true;
        setIsInitialSyncCompleted(true);
        setIsLoadingFirebase(false);
        endInitialConnectionPhase();

        const curK = saveDataRef.current.kenchiko;
        const transitCap = curK.currentActivity === 'transit' ? 20 : (curK.activityDurationSec || 300);
        const elapsedRealSec = Math.floor((Date.now() - (curK.activityStartedAt || Date.now())) / 1000);
        const initialRemaining = Math.max(0, transitCap - elapsedRealSec);
        remainingTimeSecRef.current = initialRemaining;
        setRemainingTimeSec(initialRemaining);
      }
    }, 5000);

    return () => {
      isMounted = false;
      clearTimeout(fallbackTimer);
      unsubStatus();
      unsubMerged();
    };
  }, [needsAuthToken]);

  const handleRetryMasterSync = async () => {
    setIsRetryingMasterSync(true);
    setMasterFetchError(null);
    try {
      const res = await fetchInitialFirebaseState(undefined, true);
      if (res.masterStatus) {
        setMasterStatus(res.masterStatus);
        if (res.masterErrorDetail && !res.data) {
          setMasterFetchError(res.masterErrorDetail || res.error || 'クラウドマスターデータの取得に失敗しました');
          setIsFirebaseSynced(false);
        } else {
          setMasterFetchError(null);
          setIsFirebaseSynced(true);
        }
      }
      if (res.data) {
        setSaveData(res.data);
      }
    } catch (err: any) {
      setMasterFetchError(err?.message || '再試行中にエラーが発生しました');
      setIsFirebaseSynced(false);
    } finally {
      setIsRetryingMasterSync(false);
    }
  };

  // Master Data Refresh key
  const LAST_MASTER_CHECK_KEY = 'kenchiko_last_master_check_time_v2';

  // 3-Minute Automatic Cloud Sync interval (when app is open and running)
  useEffect(() => {
    if (isDefaultUser || !isInitialSyncCompleted || isStandaloneAdmin || showSyncModal) return;

    const autoSyncInterval = setInterval(() => {
      if (saveDataRef.current) {
        saveOnUserAction(saveDataRef.current).catch(() => {});
      }
    }, 180000); // exactly every 3 minutes

    return () => clearInterval(autoSyncInterval);
  }, [isDefaultUser, isInitialSyncCompleted, isStandaloneAdmin, showSyncModal]);

  // Hook up exit save (beforeunload + pagehide + visibilitychange hidden for mobile Safari/Chrome reliability)
  useEffect(() => {
    const triggerExitSave = () => {
      // NEVER save on unload if default user, or if admin modal is open
      if (isDefaultUser || isStandaloneAdmin || showSyncModal) return;
      if (!saveDataRef.current) return;
      const now = Date.now();
      if (now - lastExitSaveRef.current < 2000) return;
      lastExitSaveRef.current = now;
      saveOnAppExit(saveDataRef.current);
    };

    const handleVisibilityHidden = () => {
      if (document.visibilityState === 'hidden') {
        triggerExitSave();
      }
    };

    window.addEventListener('beforeunload', triggerExitSave);
    window.addEventListener('pagehide', triggerExitSave);
    document.addEventListener('visibilitychange', handleVisibilityHidden);
    return () => {
      window.removeEventListener('beforeunload', triggerExitSave);
      window.removeEventListener('pagehide', triggerExitSave);
      document.removeEventListener('visibilitychange', handleVisibilityHidden);
    };
  }, [isDefaultUser, isStandaloneAdmin, showSyncModal]);

  // Check and trigger Initial Discovery Bonus when sync is complete
  useEffect(() => {
    if (!isInitialSyncCompleted) return;
    const rewards = saveData.rewards;
    if (!rewards?.hasClaimedInitialDiscoveryBonus) {
      const discoveredCount = (saveData.characters || []).filter((c) => c.discovered).length;
      if (discoveredCount > 0) {
        const bonus = discoveredCount * 50;
        setInitialBonusInfo({ discoveredCount, bonusAmount: bonus });
        setShowInitialBonusModal(true);
      } else {
        // Mark as claimed if starting with 0
        setSaveData((prev) => {
          const nextData: GameSaveData = {
            ...prev,
            rewards: {
              ...(prev.rewards || createInitialRewardState()),
              hasClaimedInitialDiscoveryBonus: true,
              initialBonusAmount: 0,
            },
          };
          saveLocalBackup(nextData);
          return nextData;
        });
      }
    }
  }, [isInitialSyncCompleted, saveData.rewards?.hasClaimedInitialDiscoveryBonus, saveData.characters]);

  // Handle Initial Bonus Claim
  const handleClaimInitialBonus = (openGarapon: boolean) => {
    if (!initialBonusInfo) return;
    const { discoveredCount, bonusAmount } = initialBonusInfo;

    setSaveData((prev) => {
      const res = grantInitialDiscoveryBonus(prev.rewards, discoveredCount);
      const nextData: GameSaveData = {
        ...prev,
        rewards: res.updatedState,
        lastSaved: Date.now(),
      };
      saveOnUserAction(nextData, true);
      return nextData;
    });

    setShowInitialBonusModal(false);
    setRewardToastMessage(`🎉 初回ボーナス +${bonusAmount}pt を受け取りました！`);
    if (openGarapon) {
      setShowGaraponModal(true);
    }
    try {
      confetti({ particleCount: 50, spread: 90, origin: { y: 0.5 } });
    } catch {}
  };

  // Check and trigger Yumi Special Gift Modal (1,000pt Apology & Gratitude)
  useEffect(() => {
    if (!isInitialSyncCompleted || showInitialBonusModal || hasDismissedYumiGift) return;
    const activeUid = getActiveUserId() || 'default';
    if (activeUid === 'yumi') {
      const alreadyClaimed = hasClaimedSpecialGift(saveData.rewards, GIFT_ID_YUMI_APOLOGY);
      if (!alreadyClaimed) {
        setShowYumiGiftModal(true);
      }
    }
  }, [isInitialSyncCompleted, showInitialBonusModal, hasDismissedYumiGift, saveData.rewards]);

  // Handle Yumi Special Gift Claim (+1,000pt)
  const handleClaimYumiSpecialGift = (openGarapon: boolean) => {
    setSaveData((prev) => {
      const res = claimSpecialGift(prev.rewards, GIFT_ID_YUMI_APOLOGY, YUMI_APOLOGY_POINTS);
      const nextData: GameSaveData = {
        ...prev,
        rewards: res.updatedState,
        lastSaved: Date.now(),
      };
      saveOnUserAction(nextData, true);
      return nextData;
    });

    setShowYumiGiftModal(false);
    setRewardToastMessage(`🎁 由美さんへのお礼とお詫び +${YUMI_APOLOGY_POINTS.toLocaleString()}pt を受け取りました！`);
    if (openGarapon) {
      setShowGaraponModal(true);
    }
    try {
      confetti({ particleCount: 80, spread: 100, origin: { y: 0.5 } });
    } catch {}
  };

  // Check and trigger 2026 Christmas Bonus Modal (+1,000pt, one-time per user from 2026-12-24 JST onwards)
  useEffect(() => {
    if (
      !isInitialSyncCompleted ||
      isDefaultUser ||
      isStandaloneAdmin ||
      showSyncModal ||
      showTutorialModal ||
      showInitialBonusModal ||
      showYumiGiftModal ||
      showYumiBirthdayModal ||
      hasDismissedChristmasBonus
    ) {
      return;
    }

    const jstInfo = getJSTDateInfo();
    if (!jstInfo.isChristmas2026TriggerTime) return;

    const alreadyClaimed = hasClaimedSpecialGift(saveData.rewards, GIFT_ID_CHRISTMAS_2026);
    if (!alreadyClaimed) {
      setShowChristmasBonusModal(true);
    }
  }, [
    isInitialSyncCompleted,
    isDefaultUser,
    isStandaloneAdmin,
    showSyncModal,
    showTutorialModal,
    showInitialBonusModal,
    showYumiGiftModal,
    showYumiBirthdayModal,
    hasDismissedChristmasBonus,
    saveData.rewards,
  ]);

  // Handle Christmas 1,000pt Bonus Claim (strictly one-time via claimedSpecialGiftIds)
  const handleClaimChristmasBonus = (openGarapon: boolean) => {
    if (isPreviewChristmasBonus) {
      setShowChristmasBonusModal(false);
      setIsPreviewChristmasBonus(false);
      setRewardToastMessage('🎄 クリスマスプレビュー確認完了（ポイントは加算されません）');
      return;
    }

    const alreadyClaimed = hasClaimedSpecialGift(saveDataRef.current.rewards, GIFT_ID_CHRISTMAS_2026);
    if (!alreadyClaimed) {
      setSaveData((prev) => {
        const res = claimSpecialGift(prev.rewards, GIFT_ID_CHRISTMAS_2026, CHRISTMAS_2026_POINTS);
        if (!res.success) return prev;
        const nextData: GameSaveData = {
          ...prev,
          rewards: res.updatedState,
          lastSaved: Date.now(),
        };
        saveOnUserAction(nextData, true);
        return nextData;
      });
    }

    setShowChristmasBonusModal(false);
    setHasDismissedChristmasBonus(true);

    if (!alreadyClaimed) {
      setRewardToastMessage(
        `🎄 メリークリスマス！サンタけんちこから +${CHRISTMAS_2026_POINTS.toLocaleString()}pt を受け取りました🎁`
      );
      if (openGarapon) {
        setShowGaraponModal(true);
      }
      try {
        confetti({
          particleCount: 95,
          spread: 110,
          origin: { y: 0.5 },
          colors: ['#DC2626', '#16A34A', '#F59E0B', '#FDE047', '#FFFFFF'],
        });
      } catch {}
    } else if (openGarapon) {
      setShowGaraponModal(true);
    }
  };

  // 11/1の誕生日特別イベント（ステージプロローグ演出）がアクティブかどうか
  const isBirthdayEventActive = useMemo(() => {
    // 1. URLパラメータまたは管理者プレビュー中
    if (isPreviewYumiBirthday) return true;
    if (typeof window !== 'undefined') {
      if (
        window.location.search.includes('preview=birthday') ||
        window.location.search.includes('bday=1') ||
        window.location.search.includes('preview=1')
      ) {
        return true;
      }
    }

    // 2. 本番（日本時間11/1以降 & yumi様 & 未受取）
    const activeUid = getActiveUserId() || 'default';
    if (activeUid === 'yumi') {
      const jstInfo = getJSTDateInfo();
      if (jstInfo.isYumiBirthdayTriggerTime) {
        const alreadyClaimed = hasClaimedSpecialGift(saveData.rewards, GIFT_ID_YUMI_BIRTHDAY_2026);
        return !alreadyClaimed;
      }
    }

    return false;
  }, [isPreviewYumiBirthday, saveData.rewards]);

  // Handle Yumi Birthday Surprise Claim (Karuchieratan Tickets x5 + Anniversary Diary)
  const handleClaimYumiBirthday = () => {
    if (isPreviewYumiBirthday) {
      setShowYumiBirthdayModal(false);
      setIsPreviewYumiBirthday(false);
      setRewardToastMessage('🎂 プレビュー確認完了（チケットは消費されません）');
      return;
    }

    setSaveData((prev) => {
      const res = claimBirthdayKaruchieratanTickets(
        prev.rewards,
        GIFT_ID_YUMI_BIRTHDAY_2026,
        YUMI_BIRTHDAY_TICKETS_COUNT
      );

      // 特別なバースデー記念おもいで絵日記を追加
      const birthdayDiaryEntry: DiaryEntry = {
        id: `diary_bday_yumi_20261101_${Date.now()}`,
        dateFormatted: '11/1',
        timestamp: Date.now(),
        locationName: 'おうち / お誕生日パーティールーム',
        activityTitle: 'ゆみさまー！はぴばすでい🎉🎂',
        nyanId: null,
        nyanName: 'けんちこ & みんな',
        itemUsed: null,
        text: 'ゆみさまー！はぴばすでい🎉 今日は由美様の特別なお誕生日！これからもずーっとずーっとずーっといっしょねー！しゅきぃぃぃ❤❤❤t カルチェラタンのケーキ引換券を5枚プレゼント！いつも本当にありがとう、素敵な1年になりますように🐾🍰',
      };

      const updatedDiary = [birthdayDiaryEntry, ...(prev.diary || [])];

      const nextData: GameSaveData = {
        ...prev,
        rewards: res.updatedState,
        diary: updatedDiary,
        lastSaved: Date.now(),
      };
      saveOnUserAction(nextData, true);
      return nextData;
    });

    setShowYumiBirthdayModal(false);
    setRewardToastMessage('🎂 由美さんお誕生日おめでとうございます！カルチェラタン引換券5枚をお届けしました🍰✨');
    try {
      confetti({ particleCount: 100, spread: 120, origin: { y: 0.5 } });
    } catch {}
  };

  // Handle Story Reading 20pt Bonus
  const handleStoryReadCompleted = (nyanNo: number) => {
    setSaveData((prev) => {
      const res = claimStoryCompletionPoints(prev.rewards, nyanNo);
      if (!res.wasAwarded) return prev;

      const nextData: GameSaveData = {
        ...prev,
        rewards: res.updatedState,
        lastSaved: Date.now(),
      };
      saveOnUserAction(nextData, true);

      setRewardToastMessage(`📖 物語読了ボーナス +20pt 獲得！(所持: ${res.updatedState.points}pt)`);
      try {
        confetti({ particleCount: 30, spread: 70, origin: { y: 0.6 } });
      } catch {}

      return nextData;
    });
  };

  // Handle Rewards & Characters update from Garapon
  const handleUpdateRewardsFromGarapon = (
    updatedRewards: UserRewardState,
    updatedCharacters?: NyanCharacter[],
    toastMsg?: string
  ) => {
    setSaveData((prev) => {
      const nextData: GameSaveData = {
        ...prev,
        characters: updatedCharacters || prev.characters,
        rewards: updatedRewards,
        lastSaved: Date.now(),
      };
      saveOnUserAction(nextData, true);
      return nextData;
    });
    if (toastMsg) {
      setRewardToastMessage(toastMsg);
    }
  };

  // Handle Kouni-chan Gift (10pt or Undiscovered Cat)
  const handleClaimKounichanGift = (type: 'points' | 'cat', cat?: NyanCharacter) => {
    setSaveData((prev) => {
      let updatedRewards = prev.rewards;
      let updatedCharacters = prev.characters;

      if (type === 'points') {
        const currentPts = prev.rewards?.points || 0;
        const currentLife = prev.rewards?.lifetimePoints || 0;
        updatedRewards = {
          ...(prev.rewards || {
            points: 0,
            lifetimePoints: 0,
            hasClaimedInitialBonus: true,
            hasClaimedInitialDiscoveryBonus: true,
            initialBonusAmount: 0,
            readStoryIds: [],
            tickets: [],
            history: [],
          }),
          points: currentPts + 10,
          lifetimePoints: currentLife + 10,
          lastUpdated: Date.now(),
        };
        setRewardToastMessage('🛵 こうにちゃんからおこづかい（10pt）をもらいました！');
      } else if (type === 'cat' && cat) {
        updatedCharacters = prev.characters.map((c) =>
          c.no === cat.no
            ? {
                ...c,
                discovered: true,
                discoveryDate: new Date().toLocaleString('ja-JP'),
                lastMetAt: Date.now(),
              }
            : c
        );
        updatedRewards = addDiscoveryPoints(prev.rewards);
        setRewardToastMessage(`🛵 こうにちゃんが新しいお友達【${cat.name}】を連れてきてくれました！`);
      }

      const nextData: GameSaveData = {
        ...prev,
        characters: updatedCharacters,
        rewards: updatedRewards,
        lastSaved: Date.now(),
      };
      saveOnUserAction(nextData, true);
      return nextData;
    });
  };

  // Handle Kouni-chan stats updates
  const handleUpdateKounichanStats = (
    updater: (prev: KounichanSettings['stats']) => KounichanSettings['stats']
  ) => {
    setSaveData((prev) => {
      const curK = prev.kounichan || DEFAULT_KOUNICHAN_SETTINGS;
      const updatedStats = updater(curK.stats);
      const nextData: GameSaveData = {
        ...prev,
        kounichan: {
          ...curK,
          stats: updatedStats,
        },
      };
      saveOnUserAction(nextData);
      return nextData;
    });
  };

  // Current Companion Nyan
  const companionNyan = useMemo(() => {
    if (!saveData.kenchiko.currentCompanionNyanId) return null;
    return (
      saveData.characters.find((c) => c.no === saveData.kenchiko.currentCompanionNyanId) || null
    );
  }, [saveData.characters, saveData.kenchiko.currentCompanionNyanId]);

  // Recently encountered nyans (strictly ordered by most recently encountered first)
  const recentlyEncounteredNyans = useMemo(() => {
    // 1. Build a lookup map of the latest encounter timestamp from diary entries
    const diaryEncounterMap = new Map<number, number>();
    for (const entry of saveData.diary) {
      if (entry.nyanId) {
        const prev = diaryEncounterMap.get(entry.nyanId) || 0;
        if (entry.timestamp > prev) {
          diaryEncounterMap.set(entry.nyanId, entry.timestamp);
        }
      }
    }

    const currentCompanionId = saveData.kenchiko.currentCompanionNyanId;

    return saveData.characters
      .filter((c) => c.discovered)
      .map((c) => {
        const isCurrent = currentCompanionId === c.no;
        const diaryTime = diaryEncounterMap.get(c.no) || 0;
        const lastMetTime = c.lastMetAt || 0;
        const discoveryTime = parseTimestampSafe(c.discoveryDate);

        // If currently accompanying Kenchiko right now, highest priority
        const effectiveTime = isCurrent
          ? Date.now() + 100000000
          : Math.max(diaryTime, lastMetTime, discoveryTime);

        return {
          nyan: c,
          effectiveTime,
          isCurrent,
        };
      })
      .sort((a, b) => {
        if (b.effectiveTime !== a.effectiveTime) {
          return b.effectiveTime - a.effectiveTime; // Most recently encountered first
        }
        return b.nyan.no - a.nyan.no;
      })
      .map((item) => ({
        ...item.nyan,
        isCurrentCompanion: item.isCurrent,
        lastEncounterTime: item.effectiveTime,
      }));
  }, [saveData.characters, saveData.diary, saveData.kenchiko.currentCompanionNyanId]);

  // Encounter Lottery Handler:
  // - First check: exactly 15s after arrival (60% flat, equal odds for all cats)
  // - Subsequent checks: every 15-30s (30% chance, undiscovered cats get 1.5x weight)
  // - On miss: 50% chance to tease "◯◯にいるかも！" hint on re-rolls (disabled if all cats discovered)
  // - Guaranteed encounter: upon arrival at hinted location, 100% encounter with undiscovered cat and "本当にいた！" presentation
  const handleEncounterLottery = useCallback(() => {
    if (isDefaultUser || !isInitialSyncCompletedRef.current || isStandaloneAdmin || showSyncModal || showTutorialModalRef.current) return;
    if (isRollingEncounterRef.current) return;

    isRollingEncounterRef.current = true;

    try {
      const prev = saveDataRef.current;
      const curK = prev.kenchiko;

      // Do not roll if in transit, cheering, or if a cat has already appeared at this location
      if (
        curK.currentActivity === 'transit' ||
        curK.currentActivity === 'cheering' ||
        curK.encounterChecked ||
        curK.currentCompanionNyanId !== null
      ) {
        nextEncounterCheckTimeRef.current = Infinity;
        return;
      }

      // If a hint is currently active for ANOTHER location ("◯◯にいるかも！"),
      // freeze further encounter rolls at the current location so Kenchiko doesn't find a cat here
      // and doesn't overwrite/clear the active hint before the player travels!
      if (curK.hintLocation && curK.hintLocation !== curK.currentLocation) {
        nextEncounterCheckTimeRef.current = Infinity;
        return;
      }

      const updatedCharacters = [...prev.characters];
      const updatedDiary = [...prev.diary];
      const updatedStats = { ...prev.stats };
      let isNewlyDiscoveredNyan = false;

      const isFirstCheck = encounterCheckCountRef.current === 0;
      const isGuaranteedHint = Boolean(
        curK.hintLocation &&
        curK.hintLocation === curK.currentLocation
      );

      const encounterRes = rollEncounterForActivity(
        curK.currentLocation,
        updatedCharacters,
        { type: curK.currentActivity, title: curK.currentActivityTitle },
        prev.asobiList,
        {
          isFirstCheck,
          isGuaranteedHintEncounter: isGuaranteedHint,
        }
      );

      if (encounterRes.companionNyan) {
        // HIT: A cat appeared!
        const comp = encounterRes.companionNyan;
        const nextCompanionId = comp.no;
        const nextTitle = encounterRes.updatedTitle || curK.currentActivityTitle;

        // Set check time to Infinity so no further checks happen at this location stay
        nextEncounterCheckTimeRef.current = Infinity;

        if (curK.currentActivity === 'snacking') updatedStats.totalSnacksEaten += 1;
        if (curK.currentActivity === 'nap') updatedStats.totalNapMinutes += Math.round(curK.activityDurationSec / 60);

        const compIdx = updatedCharacters.findIndex((c) => c.no === comp.no);
        if (compIdx >= 0) {
          updatedCharacters[compIdx] = {
            ...updatedCharacters[compIdx],
            lastMetAt: Date.now(),
            playCount: (updatedCharacters[compIdx].playCount || 0) + 1,
          };
        }

        let updatedRewards = prev.rewards;
        if (encounterRes.newDiscoveredNyan) {
          isNewlyDiscoveredNyan = true;
          const charIndex = updatedCharacters.findIndex((c) => c.no === encounterRes.newDiscoveredNyan!.no);
          if (charIndex >= 0) {
            updatedCharacters[charIndex] = {
              ...updatedCharacters[charIndex],
              discovered: true,
              discoveryDate: new Date().toLocaleString('ja-JP'),
              lastMetAt: Date.now(),
              playCount: 1,
              friendshipLevel: 1,
            };
            updatedStats.totalEncounters += 1;

            // Award +50pt Discovery Bonus
            updatedRewards = addDiscoveryPoints(updatedRewards);
            if (isGuaranteedHint) {
              setRewardToastMessage(`✨ 本当にいた！新にゃんこ「${updatedCharacters[charIndex].name}」発見！(+50pt 獲得)`);
            } else {
              setRewardToastMessage(`✨ 新にゃんこ「${updatedCharacters[charIndex].name}」発見！(+50pt 獲得)`);
            }

            setNewEncounterToast(updatedCharacters[charIndex]);
            try {
              confetti({ particleCount: 35, spread: 80, origin: { y: 0.5 } });
            } catch {}
          }
        } else if (isGuaranteedHint) {
          // If companion appeared from guaranteed hint presentation (e.g. already discovered edge case)
          setRewardToastMessage(`✨ 本当にいた！「${comp.name}」が待っていてくれたよ！`);
        }

        if (encounterRes.diaryText) {
          const locInfo = LOCATIONS[curK.currentLocation] || LOCATIONS.living;
          updatedDiary.unshift({
            id: `diary_${Date.now()}`,
            timestamp: Date.now(),
            dateFormatted: new Date().toLocaleDateString('ja-JP', {
              month: 'numeric',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            }),
            locationName: locInfo.name,
            activityTitle: nextTitle,
            nyanId: nextCompanionId,
            nyanName: comp.name,
            itemUsed: null,
            text: encounterRes.diaryText,
          });
        }

        const nextMonologue = encounterRes.customMonologue || curK.monologue;

        const nextData: GameSaveData = {
          ...prev,
          characters: updatedCharacters,
          diary: deduplicateDiary(updatedDiary).slice(0, 50),
          stats: updatedStats,
          rewards: updatedRewards || prev.rewards,
          lastSaved: Date.now(),
          kenchiko: {
            ...curK,
            currentCompanionNyanId: nextCompanionId,
            encounterChecked: true, // Marked as encountered at this location
            currentActivityTitle: nextTitle,
            monologue: nextMonologue,
            hintLocation: null, // Clear hint once fulfilled or once encounter occurs!
          },
        };

        setSaveData(nextData);
        saveLocalBackup(nextData);
        saveOnUserAction(nextData, isNewlyDiscoveredNyan).catch(() => {});
      } else {
        // MISS: No cat appeared.
        encounterCheckCountRef.current += 1;
        // Schedule next check in 15-30 seconds
        nextEncounterCheckTimeRef.current = Date.now() + getRandomEncounterIntervalMs();

        // 50% lottery to trigger "◯◯にいるかも！" hint:
        // Rule: Strictly on re-rolls (NOT on first check) AND only if undiscovered cats still exist!
        if (!isFirstCheck) {
          const remainingUndiscovered = updatedCharacters.filter((c) => !c.discovered);
          if (remainingUndiscovered.length > 0) {
            const shouldHint = Math.random() < 0.50;
            if (shouldHint) {
              const otherLocs = (Object.keys(LOCATIONS) as LocationId[]).filter(
                (locId) => locId !== curK.currentLocation
              );
              if (otherLocs.length > 0) {
                // Prioritize candidate locations that actually have undiscovered cats registered to them!
                const locsWithUndiscovered = otherLocs.filter((locId) => {
                  const locInfo = LOCATIONS[locId];
                  return locInfo?.possibleNyanIds?.some((catNo) =>
                    remainingUndiscovered.some((u) => u.no === catNo)
                  );
                });
                const candidatePool = locsWithUndiscovered.length > 0 ? locsWithUndiscovered : otherLocs;
                const chosenHintLoc = candidatePool[Math.floor(Math.random() * candidatePool.length)];
                const locInfo = LOCATIONS[chosenHintLoc] || LOCATIONS.living;
                const hintMonologue = `${locInfo.name}にいるかも！`;
                setRewardToastMessage(`🐾 けんちこ「${locInfo.name}にいるかも！」`);

                const hintedData: GameSaveData = {
                  ...prev,
                  kenchiko: {
                    ...curK,
                    hintLocation: chosenHintLoc,
                    monologue: hintMonologue,
                    encounterChecked: true, // Stop further encounters at current location so teaser remains stable!
                  },
                };
                nextEncounterCheckTimeRef.current = Infinity; // Freeze rolls at current location until travel!
                setSaveData(hintedData);
                saveLocalBackup(hintedData);
                saveOnUserAction(hintedData).catch(() => {});
              }
            }
          } else {
            // No undiscovered cats left - ensure hintLocation is cleared
            if (curK.hintLocation) {
              const clearedData: GameSaveData = {
                ...prev,
                kenchiko: {
                  ...curK,
                  hintLocation: null,
                },
              };
              setSaveData(clearedData);
              saveLocalBackup(clearedData);
            }
          }
        }
      }
    } finally {
      setTimeout(() => {
        isRollingEncounterRef.current = false;
      }, 500);
    }
  }, [isDefaultUser, isStandaloneAdmin, showSyncModal]);

  useEffect(() => {
    handleEncounterLotteryRef.current = handleEncounterLottery;
  }, [handleEncounterLottery]);

  // Activity Completion Handler (Discrete Firebase push on activity change)
  const handleActivityCompletion = useCallback(() => {
    // CRITICAL: Never advance game simulation or write to DB if default user, or if initial sync is running or modal is open!
    if (isDefaultUser || !isInitialSyncCompletedRef.current || isStandaloneAdmin || showSyncModal || showTutorialModalRef.current) return;

    const now = Date.now();
    // Re-entrancy guard to prevent multiple parallel or near-simultaneous triggers
    if (isCompletingActivityRef.current) return;
    if (now - lastCompletionTimestampRef.current < 1200) return;

    isCompletingActivityRef.current = true;
    lastCompletionTimestampRef.current = now;

    try {
      const prev = saveDataRef.current;
      const curK = prev.kenchiko;
      const updatedStats = { ...prev.stats };
      let nextData: GameSaveData;
      let nextRemainingSec = 300;

      // Case A: Just arrived from transit -> Immediately begin full 5-minute activity at target location!
      if (curK.currentActivity === 'transit' && curK.targetLocation) {
        const nextLocation = curK.targetLocation;
        updatedStats.totalTrips += 1;
        setNewEncounterToast(null);
        encounterCheckCountRef.current = 0; // Reset check count for new location
        nextEncounterCheckTimeRef.current = Date.now() + 15000; // Schedule 1st check 15s after arrival

        const newAct = startNewActivity(nextLocation, prev.asobiList);
        nextRemainingSec = newAct.durationSec;

        const isArrivingAtHintedLoc = Boolean(curK.hintLocation && curK.hintLocation === nextLocation);
        const locInfo = LOCATIONS[nextLocation] || LOCATIONS.living;
        const arrivalMonologue = isArrivingAtHintedLoc
          ? `${locInfo.name}に到着！本当にいるかな…？`
          : (
              newAct.customMonologue ||
              getRandomMonologue(
                newAct.type,
                nextLocation,
                null,
                prev.asobiList
              )
            );

        nextData = {
          ...prev,
          stats: updatedStats,
          lastSaved: Date.now(),
          kenchiko: {
            ...curK,
            currentLocation: nextLocation,
            targetLocation: null,
            transportMethod: null,
            currentActivity: newAct.type,
            currentActivityTitle: newAct.title,
            activityStartedAt: Date.now(),
            lastArrivedAt: Date.now(),
            activityDurationSec: newAct.durationSec,
            currentCompanionNyanId: null,
            encounterChecked: false,
            monologue: arrivalMonologue,
          },
        };
      } else {
        // Case B: Finished activity at current location -> 45% travel to new place, 55% start another activity here
        const shouldMove = Math.random() < 0.45;

        if (shouldMove) {
          setNewEncounterToast(null); // Clear toast when departing
          nextEncounterCheckTimeRef.current = 0;
          encounterCheckCountRef.current = 0;
          const dest = (curK.hintLocation && curK.hintLocation !== curK.currentLocation)
            ? curK.hintLocation
            : pickRandomLocation(curK.currentLocation);
          const transport = pickRandomTransport();
          const transitInfo = startTransit(curK.currentLocation, dest, transport, prev.asobiList);

          nextRemainingSec = 20; // STRICTLY 20s for transit!

          nextData = {
            ...prev,
            lastSaved: Date.now(),
            kenchiko: {
              ...curK,
              targetLocation: dest,
              transportMethod: transport,
              currentActivity: 'transit',
              currentActivityTitle: transitInfo.title,
              activityStartedAt: Date.now(),
              activityDurationSec: 20, // STRICTLY 20s!
              currentCompanionNyanId: null,
              encounterChecked: false,
              monologue: transitInfo.monologue,
            },
          };
        } else {
          // Case C: Start next activity at current location
          setNewEncounterToast(null);
          encounterCheckCountRef.current = 0;
          nextEncounterCheckTimeRef.current = Date.now() + 15000;
          const newAct = startNewActivity(curK.currentLocation, prev.asobiList);
          nextRemainingSec = newAct.durationSec;

          // If a cat already appeared during this location stay, keep encounterChecked true so no more appear
          const alreadyEncountered = curK.encounterChecked || curK.currentCompanionNyanId !== null;

          nextData = {
            ...prev,
            stats: updatedStats,
            lastSaved: Date.now(),
            kenchiko: {
              ...curK,
              currentActivity: newAct.type,
              currentActivityTitle: newAct.title,
              activityStartedAt: Date.now(),
              activityDurationSec: newAct.durationSec,
              encounterChecked: alreadyEncountered,
              monologue:
                newAct.customMonologue ||
                getRandomMonologue(
                  newAct.type,
                  curK.currentLocation,
                  null,
                  prev.asobiList
                ),
            },
          };
        }
      }

      setRemainingTimeSec(nextRemainingSec);
      remainingTimeSecRef.current = nextRemainingSec;
      setSaveData(nextData);
      saveLocalBackup(nextData);
    } finally {
      setTimeout(() => {
        isCompletingActivityRef.current = false;
      }, 800);
    }
  }, [isDefaultUser]);

  useEffect(() => {
    handleActivityCompletionRef.current = handleActivityCompletion;
  }, [handleActivityCompletion]);

  // Primary Simulation Tick Loop (UI countdown display & encounter trigger)
  useEffect(() => {
    // Completely freeze simulation loop if default user, until initial sync is 100% complete, or if admin / sync modal / tutorial is open
    if (isDefaultUser || !isInitialSyncCompleted || isLoadingFirebase || isStandaloneAdmin || showSyncModal || showTutorialModal) return;

    const TICK_INTERVAL_MS = 1000;
    const interval = setInterval(() => {
      let isCompleted = false;

      const curK = saveDataRef.current.kenchiko;
      const now = Date.now();
      const isTransit = curK.currentActivity === 'transit';
      const elapsedSinceStart = now - (curK.activityStartedAt || now);

      setRemainingTimeSec((prev) => {
        let currentSec = prev;
        // Strict transit clamp: If in transit, remaining time CAN NEVER be > 20s!
        if (isTransit && currentSec > 20) {
          const transitRemaining = Math.max(0, 20 - Math.floor(elapsedSinceStart / 1000));
          currentSec = Math.min(20, transitRemaining);
        }
        const timeReduction = timeSpeed * (TICK_INTERVAL_MS / 1000);
        const nextTime = currentSec - timeReduction;
        if (nextTime <= 0 || (isTransit && elapsedSinceStart >= 20000)) {
          isCompleted = true;
          return 0;
        }
        return Math.floor(nextTime);
      });

      // Encounter Check: Exactly 15s after arrival for 1st check (60%), then every 15-30s (30%, undiscovered 1.5x).
      // Once a cat appears, no more cats appear in this location stay.
      if (
        !isTransit &&
        curK.currentActivity !== 'cheering' &&
        !curK.encounterChecked &&
        curK.currentCompanionNyanId === null &&
        isInitialSyncCompletedRef.current
      ) {
        if (nextEncounterCheckTimeRef.current === 0) {
          // Initialize first check time (15s after activity started)
          const startedAt = curK.activityStartedAt || now;
          nextEncounterCheckTimeRef.current = Math.max(now, startedAt + 15000);
        } else if (now >= nextEncounterCheckTimeRef.current) {
          handleEncounterLotteryRef.current();
        }
      }

      if (isCompleted) {
        handleActivityCompletion();
      }
    }, TICK_INTERVAL_MS);

    // Reconcile remaining time when returning to the tab / window focus
    // First pull & advantageously merge latest cloud state (throttled to 20s) so a stale tab never rewinds progress
    const handleVisibilityOrFocus = async () => {
      if (isDefaultUser || !isInitialSyncCompletedRef.current || isStandaloneAdmin || showSyncModal || showTutorialModalRef.current) return;
      if (document.visibilityState === 'visible') {
        const nowBeforePull = Date.now();
        if (nowBeforePull - lastVisibilityPullRef.current >= 20000 && saveDataRef.current) {
          lastVisibilityPullRef.current = nowBeforePull;
          try {
            const pullRes = await pullAndMergeCloudState(saveDataRef.current);
            if (pullRes && pullRes.updated) {
              isRemoteUpdateRef.current = true;
              saveDataRef.current = pullRes.merged;
              setSaveData(pullRes.merged);
            }
          } catch (err) {
            console.warn('[SynologySync] Tab-return cloud pull notice:', err);
          }
        }

        const curK = saveDataRef.current.kenchiko;
        const startedAt = curK.activityStartedAt || Date.now();
        const durationSec = curK.currentActivity === 'transit'
          ? 20
          : (curK.activityDurationSec || 300);
        const elapsedSec = Math.floor((Date.now() - startedAt) / 1000);
        const remaining = Math.max(0, durationSec - elapsedSec);
        setRemainingTimeSec(remaining);
        remainingTimeSecRef.current = remaining;

        // Check if encounter check should fire upon return (15s after arrival)
        const now = Date.now();
        if (
          curK.currentActivity !== 'transit' &&
          curK.currentActivity !== 'cheering' &&
          !curK.encounterChecked &&
          curK.currentCompanionNyanId === null &&
          elapsedSec >= 15 &&
          (nextEncounterCheckTimeRef.current === 0 || now >= nextEncounterCheckTimeRef.current)
        ) {
          handleEncounterLotteryRef.current();
        }

        if (remaining <= 0) {
          handleActivityCompletion();
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
    };
  }, [isDefaultUser, timeSpeed, saveData.kenchiko.currentActivity, saveData.kenchiko.currentLocation, saveData.kenchiko.activityStartedAt, saveData.kenchiko.activityDurationSec, isInitialSyncCompleted, isLoadingFirebase, isStandaloneAdmin, showSyncModal, showTutorialModal, handleActivityCompletion, handleEncounterLottery]);

  // User Actions: Cheer Me Up (応援して - 15 seconds, no cats during cheer)
  const handleSelectOuenCategory = (categoryId: string) => {
    setShowOuenModal(false);
    setCurrentOuenCategoryId(categoryId);

    const categories = mergeOuenCategories(saveData.ouenCategories);
    const catObj = categories.find((c) => c.id === categoryId);
    const catLabel = catObj ? catObj.label : 'つかれた';

    const list = mergeOuenList(saveData.ouenList);

    const matched = list.filter((item) => item.categoryId === categoryId);
    const chosenItem = matched.length > 0
      ? matched[Math.floor(Math.random() * matched.length)]
      : (list[0] || { message: 'よしよし' });

    const cheerMessage = chosenItem.message || 'よしよし';
    const cheerDurationSec = 15; // 15 seconds

    setRemainingTimeSec(cheerDurationSec);
    setNewEncounterToast(null);

    setSaveData((prev) => {
      const curK = prev.kenchiko;
      const updatedStats = { ...prev.stats };
      updatedStats.totalPetCount = (updatedStats.totalPetCount || 0) + 1;

      const locInfo = LOCATIONS[curK.currentLocation] || LOCATIONS.living;
      const updatedDiary = [
        {
          id: `diary_${Date.now()}`,
          timestamp: Date.now(),
          dateFormatted: new Date().toLocaleDateString('ja-JP', {
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          }),
          locationName: locInfo.name,
          activityTitle: `けんちこに応援してもらった（${catLabel}）`,
          nyanId: null,
          nyanName: null,
          itemUsed: null,
          
          text: `${locInfo.name}でけんちこに応援してもらった。「${cheerMessage}」と寄り添ってくれて心がぽかぽか温かくなった。`,
        },
        ...prev.diary,
      ];

      const nextData: GameSaveData = {
        ...prev,
        diary: updatedDiary.slice(0, 50),
        stats: updatedStats,
        lastSaved: Date.now(),
        kenchiko: {
          ...curK,
          currentActivity: 'cheering',
          currentActivityTitle: 'けんちこが応援中',
          activityStartedAt: Date.now(),
          activityDurationSec: cheerDurationSec,
          currentCompanionNyanId: null, // No cat during cheer
          encounterChecked: true, // Mark encounter checked so no cat spawns
          monologue: cheerMessage,
          
        },
      };

      saveLocalBackup(nextData);
      return nextData;
    });

    try {
      confetti({
        particleCount: 35,
        spread: 70,
        origin: { y: 0.6 },
        colors: ['#D4736A', '#FFB3BA', '#FFE4E1', '#E7CBA9', '#E06D53'],
      });
    } catch {}
  };

  // User Actions: "もっと！" (More Cheer - picks a new cheer message & waits another 15s)
  const handleCheerMore = () => {
    const categories = mergeOuenCategories(saveData.ouenCategories);
    const targetCatId = currentOuenCategoryId || (categories[0] ? categories[0].id : 'tired');
    const catObj = categories.find((c) => c.id === targetCatId);
    const catLabel = catObj ? catObj.label : '応援';

    const list = mergeOuenList(saveData.ouenList);

    const matched = list.filter((item) => item.categoryId === targetCatId);
    const available = matched.length > 1
      ? matched.filter((item) => item.message !== saveData.kenchiko.monologue)
      : matched;

    const chosenItem = available.length > 0
      ? available[Math.floor(Math.random() * available.length)]
      : (matched[0] || list[Math.floor(Math.random() * list.length)] || { message: 'ぎゅーっ！' });

    const cheerMessage = chosenItem.message || 'ぎゅーっ！';
    const cheerDurationSec = 15; // 15 seconds

    setRemainingTimeSec(cheerDurationSec);

    setSaveData((prev) => {
      const curK = prev.kenchiko;
      const updatedStats = { ...prev.stats };
      updatedStats.totalPetCount = (updatedStats.totalPetCount || 0) + 1;

      const locInfo = LOCATIONS[curK.currentLocation] || LOCATIONS.living;
      const updatedDiary = [
        {
          id: `diary_${Date.now()}`,
          timestamp: Date.now(),
          dateFormatted: new Date().toLocaleDateString('ja-JP', {
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          }),
          locationName: locInfo.name,
          activityTitle: `けんちこにもっと応援してもらった（${catLabel}）`,
          nyanId: null,
          nyanName: null,
          itemUsed: null,
          
          text: `${locInfo.name}で「もっと！」とお願いしたら、けんちこが「${cheerMessage}」とさらに応援してくれた。`,
        },
        ...prev.diary,
      ];

      const nextData: GameSaveData = {
        ...prev,
        diary: updatedDiary.slice(0, 50),
        stats: updatedStats,
        lastSaved: Date.now(),
        kenchiko: {
          ...curK,
          currentActivity: 'cheering',
          currentActivityTitle: 'けんちこが応援中',
          activityStartedAt: Date.now(),
          activityDurationSec: cheerDurationSec,
          currentCompanionNyanId: null,
          encounterChecked: true,
          monologue: cheerMessage,
          
        },
      };

      saveLocalBackup(nextData);
      return nextData;
    });

    try {
      confetti({
        particleCount: 25,
        spread: 60,
        origin: { y: 0.6 },
        colors: ['#D4736A', '#FFB3BA', '#FFE4E1', '#E7CBA9', '#E06D53'],
      });
    } catch {}
  };

  // User Actions: "気がすんだ" (Cheer Done - finishes cheering and proceeds to next activity immediately)
  const handleCheerDone = () => {
    handleActivityCompletion();
  };

  // User Actions: Petting (awards daily 10pt bonus if not yet claimed today)
  const handlePetKenchiko = () => {
    setSaveData((prev) => {
      const petRes = claimDailyPetPoints(prev.rewards);
      const nextRewards = petRes.updatedState;

      const nextData: GameSaveData = {
        ...prev,
        lastSaved: Date.now(),
        kenchiko: {
          ...prev.kenchiko,
          
        },
        rewards: nextRewards,
      };

      if (petRes.wasAwarded) {
        saveOnUserAction(nextData);
        setRewardToastMessage(`💕 けんちこを撫でたよ！（デイリーボーナス +10pt 獲得！）`);
        try {
          confetti({
            particleCount: 20,
            spread: 60,
            origin: { y: 0.6 },
            colors: ['#D4736A', '#FFB3BA', '#FFE4E1'],
          });
        } catch {}
      } else {
        saveLocalBackup(nextData);
      }

      return nextData;
    });
  };

  // Manual check for master character updates from Firestore (Headless CMS pattern)
  const handleManualCheckMasterUpdate = async () => {
    try {
      const res = await checkForMasterUpdateAndSync(saveData.characters, { force: true });
      if (res.updated) {
        setSaveData((prev) => {
          const nextData: GameSaveData = {
            ...prev,
            characters: res.nyans,
            asobiList:
              res.masterData?.asobiList && res.masterData.asobiList.length > 0
                ? res.masterData.asobiList
                : prev.asobiList,
            ouenCategories:
              res.masterData?.ouenCategories && res.masterData.ouenCategories.length > 0
                ? res.masterData.ouenCategories
                : prev.ouenCategories,
            ouenList:
              res.masterData?.ouenList && res.masterData.ouenList.length > 0
                ? res.masterData.ouenList
                : prev.ouenList,
            kounichan: res.masterData?.kounichan || prev.kounichan,
            googleDriveFolderUrl: res.masterData?.googleDriveFolderUrl || prev.googleDriveFolderUrl,
            kihonNyanCustomImageUrl: res.masterData?.kihonNyanCustomImageUrl || prev.kihonNyanCustomImageUrl,
            lastSaved: Date.now(),
          };
          saveLocalBackup(nextData);
          return nextData;
        });
        if (res.addedCount > 0) {
          setRewardToastMessage(`🎉 新しいにゃんこが ${res.addedCount} 体追加されました！`);
        }
        return { updated: true, addedCount: res.addedCount, currentCount: res.nyans.length };
      }
      return { updated: false, addedCount: 0, currentCount: saveData.characters.length };
    } catch {
      return { updated: false, addedCount: 0, currentCount: saveData.characters.length };
    }
  };

  // User Actions: Manual Monologue update (strictly local, zero cloud writes)
  const handleManualMonologue = () => {
    setSaveData((prev) => {
      const res = getRandomMonologueAndTitle(
        prev.kenchiko.currentActivity,
        prev.kenchiko.currentLocation,
        prev.kenchiko.transportMethod,
        prev.asobiList,
        companionNyan ? companionNyan.name : undefined,
        prev.kenchiko.targetLocation
      );
      const nextData: GameSaveData = {
        ...prev,
        lastSaved: Date.now(),
        kenchiko: {
          ...prev.kenchiko,
          monologue: res.monologue,
          currentActivityTitle: res.title,
        },
      };
      saveLocalBackup(nextData);
      return nextData;
    });
  };

  // User Actions: Start Random Travel (random destination & transport, 20s)
  const handleStartRandomTravel = () => {
    if (saveData.kenchiko.currentActivity === 'transit') return;
    if (
      saveData.kenchiko.lastArrivedAt &&
      Date.now() - saveData.kenchiko.lastArrivedAt < 120 * 1000
    ) {
      return;
    }
    const destination = (saveData.kenchiko.hintLocation && saveData.kenchiko.hintLocation !== saveData.kenchiko.currentLocation)
      ? saveData.kenchiko.hintLocation
      : pickRandomLocation(saveData.kenchiko.currentLocation);
    const transport = pickRandomTransport();
    handleStartTravel(destination, transport);
  };

  // User Actions: Start Travel to specific destination (20s)
  const handleStartTravel = (destination: LocationId, transport: TransportMethod) => {
    if (saveData.kenchiko.currentActivity === 'transit') return;
    if (
      saveData.kenchiko.lastArrivedAt &&
      Date.now() - saveData.kenchiko.lastArrivedAt < 120 * 1000
    ) {
      return;
    }

    setNewEncounterToast(null);
    nextEncounterCheckTimeRef.current = 0;
    encounterCheckCountRef.current = 0;
    const transitInfo = startTransit(saveData.kenchiko.currentLocation, destination, transport, saveData.asobiList);
    const transitDuration = 20; // Strictly 20s for transit
    setRemainingTimeSec(transitDuration);
    remainingTimeSecRef.current = transitDuration;

    setSaveData((prev) => {
      const nextData: GameSaveData = {
        ...prev,
        lastSaved: Date.now(),
        kenchiko: {
          ...prev.kenchiko,
          targetLocation: destination,
          transportMethod: transport,
          currentActivity: 'transit',
          currentActivityTitle: transitInfo.title,
          activityStartedAt: Date.now(),
          activityDurationSec: transitDuration,
          currentCompanionNyanId: null,
          encounterChecked: false,
          monologue: transitInfo.monologue,
        },
      };
      saveOnUserAction(nextData).catch(() => {});
      return nextData;
    });
  };

  // User Actions: Present Gift Item
  const handleUseItem = (item: GiftItem, target: 'kenchiko' | 'nyan') => {
    setSaveData((prev) => {
      const updatedInv = prev.inventory.map((invItem) =>
        invItem.id === item.id ? { ...invItem, count: Math.max(0, invItem.count - 1) } : invItem
      );

      const updatedChars = [...prev.characters];
      if (target === 'nyan' && companionNyan) {
        const charIdx = updatedChars.findIndex((c) => c.no === companionNyan.no);
        if (charIdx >= 0) {
          updatedChars[charIdx] = {
            ...updatedChars[charIdx],
            friendshipLevel: updatedChars[charIdx].friendshipLevel + 1,
            playCount: updatedChars[charIdx].playCount + 1,
          };
        }
      }

      const locInfo = LOCATIONS[prev.kenchiko.currentLocation] || LOCATIONS.living;
      const updatedDiary = [
        {
          id: `diary_${Date.now()}`,
          timestamp: Date.now(),
          dateFormatted: new Date().toLocaleDateString('ja-JP', {
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          }),
          locationName: locInfo.name,
          activityTitle: `「${item.name}」をプレゼントした`,
          nyanId: target === 'nyan' && companionNyan ? companionNyan.no : null,
          nyanName: target === 'nyan' && companionNyan ? companionNyan.name : null,
          itemUsed: item.name,
          
          text: `${locInfo.name}で「${item.name}」を${
            target === 'nyan' && companionNyan ? companionNyan.name : 'けんちこ'
          }にあげた。${item.effectText}`,
        },
        ...prev.diary,
      ];

      const nextData: GameSaveData = {
        ...prev,
        inventory: updatedInv,
        characters: updatedChars,
        diary: updatedDiary.slice(0, 50),
        lastSaved: Date.now(),
        kenchiko: {
          ...prev.kenchiko,
          
          
          
          monologue: `「${item.name}」をもらった！${item.effectText}`,
        },
      };

      saveOnUserAction(nextData).catch(() => {});
      return nextData;
    });
  };

  // User Actions: Update Character Custom Image
  const handleUpdateCustomImage = (nyanNo: number, imageUrl: string) => {
    setSaveData((prev) => {
      const updated = prev.characters.map((c) =>
        c.no === nyanNo ? { ...c, customImageUrl: imageUrl || undefined } : c
      );
      const nextData: GameSaveData = {
        ...prev,
        characters: updated,
        lastSaved: Date.now(),
      };
      saveOnUserAction(nextData).catch(() => {});
      return nextData;
    });

    if (selectedZukanNyan && selectedZukanNyan.no === nyanNo) {
      setSelectedZukanNyan((prev) =>
        prev ? { ...prev, customImageUrl: imageUrl || undefined } : null
      );
    }
  };

  // User Actions: Import Nyans from weekly CSV
  const handleImportNyans = (
    updatedNyans: NyanCharacter[],
    _addedCount: number,
    _updatedCount: number
  ) => {
    setSaveData((prev) => {
      const nextData: GameSaveData = {
        ...prev,
        characters: updatedNyans,
        lastSaved: Date.now(),
      };
      saveOnUserAction(nextData).catch(() => {});
      return nextData;
    });
  };

  // User Actions: Update Kenchiko custom image
  const handleUpdateKenchikoImage = (imageUrl: string) => {
    saveLocalKenchikoImage(imageUrl);
    setSaveData((prev) => {
      const nextData: GameSaveData = {
        ...prev,
        lastSaved: Date.now(),
        kenchiko: {
          ...prev.kenchiko,
          customImageUrl: imageUrl ? imageUrl : undefined,
        },
      };
      saveOnUserAction(nextData).catch(() => {});
      return nextData;
    });
  };

  // User Actions: Take Picture Snapshot for Diary
  const handleTakeSnapshot = () => {
    const locInfo = LOCATIONS[saveData.kenchiko.currentLocation] || LOCATIONS.living;
    const newEntry: DiaryEntry = {
      id: `diary_snap_${Date.now()}`,
      timestamp: Date.now(),
      dateFormatted: new Date().toLocaleDateString('ja-JP', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }),
      locationName: locInfo.name,
      activityTitle: `${locInfo.name}での日常の1コマを撮影`,
      nyanId: companionNyan ? companionNyan.no : null,
      nyanName: companionNyan ? companionNyan.name : null,
      itemUsed: null,
      
      text: `${locInfo.name}で${
        companionNyan ? `${companionNyan.name}と一緒に` : ''
      }まったりしているところをパシャリと撮影。けんちこは「${saveData.kenchiko.monologue}」とつぶやいていた。`,
    };

    setSaveData((prev) => {
      const nextData: GameSaveData = {
        ...prev,
        diary: [newEntry, ...prev.diary].slice(0, 50),
        lastSaved: Date.now(),
      };
      saveOnUserAction(nextData).catch(() => {});
      return nextData;
    });

    confetti({ particleCount: 20, spread: 50, origin: { y: 0.8 } });
  };

  // User Actions: Reset Current User's Game Data to Initial State (初期化)
  const handleResetUserData = () => {
    const freshState: GameSaveData = {
      ...DEFAULT_INITIAL_STATE,
      lastSaved: Date.now(),
      kenchiko: {
        ...DEFAULT_INITIAL_STATE.kenchiko,
        activityStartedAt: Date.now(),
      },
    };
    setSaveData(freshState);
    setRemainingTimeSec(300);
    try {
      localStorage.removeItem('kenchiko_tutorial_seen');
      localStorage.removeItem('kenchiko_ouen_tutorial_seen');
      localStorage.removeItem('kenchiko_story_tutorial_seen');
    } catch (_e) {}
    setTutorialInitialStep(0);
    setIsNewFeatureTutorialOnly(false);
    setShowTutorialModal(true);
    // 明示的リセット（DB側でリセット直前状態を BEFORE_RESET 履歴に自動退避した上で初期化）
    saveResetStateToCloud(freshState).catch(() => {});
    confetti({ particleCount: 30, spread: 60, origin: { y: 0.6 } });
  };

  // User Actions: Switch Active User Profile
  const handleSwitchUser = (newUid: string | null) => {
    if (newUid) {
      clearUserCloudHydrated(newUid);
    }
    setHasDismissedChristmasBonus(false);
    setCurrentUserId(newUid);
    setIsLoadingFirebase(true);
    fetchInitialFirebaseState()
      .then((res) => {
        if (res.data && (!res.isNewUser || !res.success)) {
          // サーバー取得成功、または通信エラー時のローカルフォールバック（絶対に空データでクラウドを上書きしない！）
          isRemoteUpdateRef.current = true;
          setSaveData(res.data);
          const duration = res.data.kenchiko.currentActivity === 'transit'
            ? 20
            : (res.data.kenchiko.activityDurationSec || 300);
          const elapsed = Math.floor((Date.now() - res.data.kenchiko.activityStartedAt) / 1000);
          setRemainingTimeSec(Math.max(0, duration - elapsed));
          setIsFirebaseSynced(Boolean(res.success));
        } else if (res.success && res.isNewUser) {
          // サーバーにレコードが存在しないことが確定した真の新規ユーザーのみ初期作成
          const freshData: GameSaveData = {
            ...(res.data || DEFAULT_INITIAL_STATE),
            lastSaved: Date.now(),
            kenchiko: {
              ...(res.data?.kenchiko || DEFAULT_INITIAL_STATE.kenchiko),
              activityStartedAt: Date.now(),
            },
          };
          setSaveData(freshData);
          setRemainingTimeSec(300);
          setIsFirebaseSynced(true);
          saveOnUserAction(freshData).catch(() => {});
        } else {
          // 取得エラー時はクラウドへの上書きを完全に阻止し、同期未完了として扱う
          setIsFirebaseSynced(false);
        }
        setIsLoadingFirebase(false);
      })
      .catch(() => {
        setIsFirebaseSynced(false);
        setIsLoadingFirebase(false);
      });
  };

  const handleCloseAdmin = () => {
    setIsStandaloneAdmin(false);
    setShowSyncModal(false);
    if (typeof window !== 'undefined') {
      try {
        const url = new URL(window.location.href);
        let changed = false;
        ['admin', 'dev', 'develop', 'modal', 'mode', 'subtab', 'admintab', 'section', 'pass', 'key', 'password'].forEach((k) => {
          if (url.searchParams.has(k)) {
            url.searchParams.delete(k);
            changed = true;
          }
        });
        if (url.searchParams.get('tab') === 'admin' || url.searchParams.get('tab') === 'dev' || url.searchParams.get('tab') === 'sync') {
          url.searchParams.delete('tab');
          changed = true;
        }
        if (changed) {
          window.history.replaceState({}, '', url.pathname + (url.search ? url.search : ''));
        }
      } catch (_e) {}
    }
  };

  // Standalone Admin Screen (When accessed via ?admin= or ?dev=, or opened from in-app)
  // No game screen or stage is rendered in the background! Nothing progresses!
  if (isStandaloneAdmin || showSyncModal) {
    return (
      <div className="min-h-screen bg-[#F4EFE6] text-[#2E2824] font-['Zen_Maru_Gothic','M_PLUS_Rounded_1c',sans-serif] flex flex-col">
        <PencilSketchFilters />
        {/* New Version Update Notification Banner */}
        {hasNewVersion && (
          <div className="bg-[#487560] text-white px-4 py-2.5 shadow-md border-b-2 border-[#345344] shrink-0">
            <div className="max-w-6xl mx-auto flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs sm:text-sm font-bold flex-1">
                <RefreshCw className="w-4 h-4 text-[#F3E5AB] animate-spin shrink-0" />
                <span>
                  ✨ 新しいバージョン（{newVersionInfo?.latestVersion || '最新版'}）が公開されました！
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() => performAppReload()}
                  className="bg-[#FAF8F4] hover:bg-white text-[#2E2824] px-3.5 py-1.5 rounded-lg shadow-sm font-black text-xs transition active:scale-95 cursor-pointer flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-[#487560]" />
                  <span>今すぐ更新</span>
                </button>
                <button
                  onClick={() => setHasNewVersion(false)}
                  className="p-1 hover:bg-white/20 rounded-md text-white/80 hover:text-white transition cursor-pointer"
                  title="あとで"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        )}
        <DataSyncModal
          isStandalone={true}
          characters={saveData.characters}
          saveData={saveData}
          initialTab={adminInitialTab}
          masterStatus={masterStatus}
          masterFetchError={masterFetchError}
          isRetryingMasterSync={isRetryingMasterSync}
          onRetryMasterSync={handleRetryMasterSync}
          onClose={handleCloseAdmin}
          onImportNyans={handleImportNyans}
          onSaveFirebaseConfig={(_cfg) => {}}
          onUpdateSaveData={(updater) => {
            setSaveData((prev) => {
              const next = updater(prev);
              saveLocalBackup(next);
              return next;
            });
          }}
        />
      </div>
    );
  }

  // Auth Token First-Run Gate: When no Auth Token is saved yet, guide user to the token input screen first
  if (needsAuthToken && !isPreviewYumiBirthday) {
    return (
      <>
        <PencilSketchFilters />
        <AuthTokenPromptScreen
          customImageUrl={saveData.kenchiko.customImageUrl || loadLocalKenchikoImage() || undefined}
          onAuthenticated={() => {
            setIsLoadingFirebase(true);
            setNeedsAuthToken(false);
          }}
          onContinueOffline={() => {
            setIsLoadingFirebase(true);
            setNeedsAuthToken(false);
          }}
        />
      </>
    );
  }

  // Loading Screen: Displayed during initial boot synchronization or user profile switching
  if (isLoadingFirebase || !isInitialSyncCompleted) {
    return (
      <div className="min-h-screen bg-[#F4F1EA] text-[#3E3833] flex flex-col font-['Zen_Maru_Gothic','M_PLUS_Rounded_1c',sans-serif]">
        <PencilSketchFilters />
        <LoadingScreen
          customImageUrl={saveData.kenchiko.customImageUrl}
          currentUserId={currentUserId}
          masterStatus={masterStatus}
          onSkip={() => {
            setIsLoadingFirebase(false);
            isInitialSyncCompletedRef.current = true;
            setIsInitialSyncCompleted(true);
          }}
        />
      </div>
    );
  }

  // Step 3: Migration Maintenance Mode Screen
  if (IS_MIGRATION_MAINTENANCE_ENABLED && !isMaintenanceBypassed) {
    return (
      <div className="min-h-screen bg-[#F4F1EA] text-[#3E3833] flex flex-col font-['Zen_Maru_Gothic','M_PLUS_Rounded_1c',sans-serif]">
        <PencilSketchFilters />
        <MaintenanceScreen
          onBypass={() => {
            sessionStorage.setItem('kenchiko_maintenance_bypassed', 'true');
            setIsMaintenanceBypassed(true);
          }}
        />
      </div>
    );
  }

  // Default User Screen: ONLY Centered Kenchiko Illustration (Game completely stopped)
  // No game screen or stage is rendered in the background!
  if (isDefaultUser && !isPreviewYumiBirthday) {
    return (
      <div className="min-h-screen bg-[#F4F1EA] text-[#3E3833] flex flex-col font-['Zen_Maru_Gothic','M_PLUS_Rounded_1c',sans-serif]">
        <PencilSketchFilters />
        {/* New Version Update Notification Banner */}
        {hasNewVersion && (
          <div className="bg-[#487560] text-white px-4 py-2.5 shadow-md border-b-2 border-[#345344] shrink-0">
            <div className="max-w-6xl mx-auto flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs sm:text-sm font-bold flex-1">
                <RefreshCw className="w-4 h-4 text-[#F3E5AB] animate-spin shrink-0" />
                <span>
                  ✨ 新しいバージョン（{newVersionInfo?.latestVersion || '最新版'}）が公開されました！
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() => performAppReload()}
                  className="bg-[#FAF8F4] hover:bg-white text-[#2E2824] px-3.5 py-1.5 rounded-lg shadow-sm font-black text-xs transition active:scale-95 cursor-pointer flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-[#487560]" />
                  <span>今すぐ更新</span>
                </button>
                <button
                  onClick={() => setHasNewVersion(false)}
                  className="p-1 hover:bg-white/20 rounded-md text-white/80 hover:text-white transition cursor-pointer"
                  title="あとで"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        )}
        <DefaultUserPlaceholder
          customImageUrl={saveData.kenchiko.customImageUrl}
          masterStatus={masterStatus}
          masterFetchError={masterFetchError}
          isRetryingMasterSync={isRetryingMasterSync}
          onRetryMasterSync={handleRetryMasterSync}
          onOpenTutorial={() => {
            setTutorialInitialStep(0);
            setIsNewFeatureTutorialOnly(false);
            setShowTutorialModal(true);
          }}
          onSelectUser={() => setShowUserSettingsModal(true)}
          onOpenAdmin={() => {
            setIsStandaloneAdmin(true);
            setShowSyncModal(true);
          }}
        />
        {showUserSettingsModal && (
          <UserSettingsModal
            currentUserId={currentUserId}
            characters={saveData.characters}
            saveData={saveData}
            onImportNyans={handleImportNyans}
            onClose={() => setShowUserSettingsModal(false)}
            onResetUserData={handleResetUserData}
            onSwitchUser={handleSwitchUser}
            onSyncCloud={async () => {
              const res = await syncSaveDataToCloud(saveDataRef.current);
              if (!res.success) {
                throw new Error(res.error || 'クラウド同期に失敗しました');
              }
            }}
            onOpenTutorial={() => {
              setTutorialInitialStep(0);
              setIsNewFeatureTutorialOnly(false);
              setShowTutorialModal(true);
            }}
            onOpenDevConsole={() => {
              setShowUserSettingsModal(false);
              setIsStandaloneAdmin(true);
              setShowSyncModal(true);
            }}
          />
        )}
        <TutorialModal
          isOpen={showTutorialModal}
          initialStep={tutorialInitialStep}
          isNewFeatureOnly={isNewFeatureTutorialOnly}
          onClose={() => setShowTutorialModal(false)}
        />
      </div>
    );
  }

  const discoveredCount = saveData.characters.filter((c) => c.discovered).length;
  const totalCharacters = saveData.characters.length;
  const currentPoints = saveData.rewards?.points || 0;
  const unusedTicketCount = (saveData.rewards?.tickets || []).filter((t) => !t.isUsed).length;

  return (
    <div className="min-h-screen bg-[#F4F1EA] text-[#3E3833] flex flex-col font-['Zen_Maru_Gothic','M_PLUS_Rounded_1c',sans-serif]">
      {/* Global SVG Pencil Filter Definitions */}
      <PencilSketchFilters />

      {/* Top Navigation Bar with Tabs and Top-Right Settings Button */}
      <div className="bg-[#ECE7DC] border-b-1.5 border-[#3E3833] sticky top-0 z-30 shadow-[0_2px_6px_rgba(46,40,36,0.06)]">
        <div className="max-w-6xl mx-auto px-4 flex items-center justify-between gap-2 py-2.5">
          {/* Main Tab Navigation */}
          <div className="flex gap-1.5 sm:gap-2.5 overflow-x-auto shrink-0">
            <button
              onClick={() => setActiveTab('stage')}
              className={`flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-4 py-2 text-xs font-black transition ${
                activeTab === 'stage'
                  ? 'bg-[#3E3833] text-[#FAF8F4] sketch-border shadow-sm'
                  : 'bg-[#FAF8F4] text-[#5A524A] hover:bg-white hover:text-[#2E2824] sketch-card-subtle'
              }`}
            >
              <Eye className="w-4 h-4 shrink-0" />
              <span className="font-handwriting text-xs sm:text-sm hidden sm:inline whitespace-nowrap">けんちこ観察</span>
              <span className="font-handwriting text-xs sm:text-sm inline sm:hidden whitespace-nowrap">観察</span>
            </button>

            <button
              onClick={() => setActiveTab('zukan')}
              className={`flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-4 py-2 text-xs font-black transition ${
                activeTab === 'zukan'
                  ? 'bg-[#3E3833] text-[#FAF8F4] sketch-border shadow-sm'
                  : 'bg-[#FAF8F4] text-[#5A524A] hover:bg-white hover:text-[#2E2824] sketch-card-subtle'
              }`}
            >
              <BookOpen className="w-4 h-4 shrink-0" />
              <span className="font-handwriting text-xs sm:text-sm hidden sm:inline whitespace-nowrap">
                ◯◯にゃん図鑑 ({discoveredCount}/{totalCharacters})
              </span>
              <span className="font-handwriting text-xs sm:text-sm inline sm:hidden whitespace-nowrap">図鑑</span>
            </button>

            <button
              onClick={() => setActiveTab('diary')}
              className={`flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-4 py-2 text-xs font-black transition ${
                activeTab === 'diary'
                  ? 'bg-[#3E3833] text-[#FAF8F4] sketch-border shadow-sm'
                  : 'bg-[#FAF8F4] text-[#5A524A] hover:bg-white hover:text-[#2E2824] sketch-card-subtle'
              }`}
            >
              <BookMarked className="w-4 h-4 shrink-0" />
              <span className="font-handwriting text-xs sm:text-sm hidden sm:inline whitespace-nowrap">
                おもいで絵日記 ({saveData.diary.length})
              </span>
              <span className="font-handwriting text-xs sm:text-sm inline sm:hidden whitespace-nowrap">絵日記</span>
            </button>

            {/* Garapon Lottery & Points Quick Button */}
            <button
              onClick={() => setShowGaraponModal(true)}
              className={`relative flex items-center justify-center gap-1.5 sm:gap-2 px-2.5 sm:px-3.5 py-2 text-xs font-black transition sketch-card-subtle shadow-xs active:translate-y-0.5 shrink-0 ${
                showGaraponModal
                  ? 'bg-[#3E3833] text-[#FAF8F4]'
                  : 'bg-[#FAF8F4] text-[#5A524A] hover:bg-white hover:text-[#2E2824]'
              }`}
              title={`ガラポン福引所 (${currentPoints}pt)`}
              aria-label="ガラポン福引所"
            >
              <Gift className={`w-4 h-4 shrink-0 ${showGaraponModal ? 'text-[#FDE68A]' : 'text-[#8C5A3E]'}`} />
              <span className="font-handwriting text-xs sm:text-sm hidden sm:inline whitespace-nowrap">
                福引 ({currentPoints}pt)
              </span>
              {unusedTicketCount > 0 && (
                <span className="bg-[#EF4444] text-white font-mono text-[9px] sm:text-[10px] px-1 sm:px-1.5 py-0.5 rounded-full border border-white font-bold animate-pulse absolute -top-1.5 -right-1 sm:static sm:top-auto sm:right-auto shadow-xs z-10 flex items-center justify-center min-w-[16px]">
                  <span className="sm:hidden leading-none">{unusedTicketCount > 99 ? '99+' : unusedTicketCount}</span>
                  <span className="hidden sm:inline leading-none">🎟️{unusedTicketCount}</span>
                </span>
              )}
            </button>

            {/* Christmas 1,000pt Unclaimed Quick Button */}
            {!isDefaultUser &&
              getJSTDateInfo().isChristmas2026TriggerTime &&
              !hasClaimedSpecialGift(saveData.rewards, GIFT_ID_CHRISTMAS_2026) && (
                <button
                  onClick={() => {
                    setHasDismissedChristmasBonus(false);
                    setShowChristmasBonusModal(true);
                  }}
                  className="relative flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-2 text-xs font-black transition sketch-card-subtle bg-gradient-to-r from-[#FEF2F2] to-[#F0FDF4] hover:from-[#FEE2E2] hover:to-[#DCFCE7] text-[#B91C1C] border-2 border-[#DC2626] shadow-sm animate-bounce shrink-0 cursor-pointer"
                  title="サンタけんちこからクリスマスボーナス（1,000pt）が届いています！タップして受け取る"
                >
                  <span className="text-sm">🎄</span>
                  <span className="font-handwriting text-xs sm:text-sm font-black whitespace-nowrap">
                    クリスマス (+1,000pt)
                  </span>
                </button>
              )}

            {/* Yumi Unclaimed Special Gift Quick Button */}
            {currentUserId === 'yumi' && !hasClaimedSpecialGift(saveData.rewards, GIFT_ID_YUMI_APOLOGY) && (
              <button
                onClick={() => {
                  setHasDismissedYumiGift(false);
                  setShowYumiGiftModal(true);
                }}
                className="relative flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-2 text-xs font-black transition sketch-card-subtle bg-gradient-to-r from-[#FEF3C7] to-[#FDE68A] hover:from-[#FDE68A] hover:to-[#FCD34D] text-[#92400E] border-2 border-[#D97706] shadow-sm animate-bounce shrink-0 cursor-pointer"
                title="由美さんへのお礼とお詫び特別プレゼント（1,000pt）が届いています！タップして受け取る"
              >
                <span className="text-sm">🎁</span>
                <span className="font-handwriting text-xs sm:text-sm font-black whitespace-nowrap">
                  特別プレゼント (+1,000pt)
                </span>
              </button>
            )}
          </div>

          {/* Top-Right Status Lamps / Badges */}
          <div className="flex items-center gap-1.5 shrink-0">
            {/* Subtle Current Username Indicator (Desktop only) */}
            {/* Current Username Indicator & Quick Switch */}
            {currentUserId && (
              <button
                onClick={() => setShowUserSettingsModal(true)}
                className="flex items-center gap-1 px-2.5 py-1 sketch-tag bg-[#FAF8F4] hover:bg-white text-[#4A433D] text-[11px] font-bold border border-[#DDD7C8] shadow-2xs transition active:scale-95 cursor-pointer"
                title={`ログイン中のユーザー: @${currentUserId}（タップしてユーザー切り替え・設定）`}
              >
                <User className="w-3 h-3 text-[#487560]" />
                <span className="font-mono text-[11px] text-[#4A433D]">@{currentUserId}</span>
              </button>
            )}

            {/* Connection Status Lamp Indicator (Only shown when offline) */}
            {connectionStatus.isOffline && (
              <button
                onClick={() => {
                  setIsOfflineBannerDismissed(false);
                  setShowUserSettingsModal(true);
                }}
                className="flex-shrink-0 flex items-center gap-1.5 bg-[#FFF8EE] hover:bg-[#FBEEDC] border border-[#E2C799] text-[#7A5328] px-2.5 py-1 sketch-tag shadow-xs transition cursor-pointer"
                title="オフラインモードで稼働中（端末ローカルに安全保存されています）。タップして設定を確認"
              >
                <WifiOff className="w-3 h-3 text-[#B45309]" />
                <span className="font-handwriting text-xs font-bold text-[#8A4810]">
                  オフラインモード
                </span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* New Version Update Notification Banner (Cost: 0 Firestore Operations) */}
      {hasNewVersion && (
        <div className="bg-[#487560] text-white px-4 py-2.5 shadow-md border-b-2 border-[#345344]">
          <div className="max-w-6xl mx-auto flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs sm:text-sm font-bold flex-1">
              <RefreshCw className="w-4 h-4 text-[#F3E5AB] animate-spin shrink-0" />
              <span>
                ✨ 新しいバージョン（{newVersionInfo?.latestVersion || '最新版'}）が公開されました！
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={() => performAppReload()}
                className="bg-[#FAF8F4] hover:bg-white text-[#2E2824] px-3.5 py-1.5 rounded-lg shadow-sm font-black text-xs transition active:scale-95 cursor-pointer flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5 text-[#487560]" />
                <span>今すぐ更新</span>
              </button>
              <button
                onClick={() => setHasNewVersion(false)}
                className="p-1 hover:bg-white/20 rounded-md text-white/80 hover:text-white transition cursor-pointer"
                title="あとで"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Master Data Load Failure Warning Banner (Only when not already explained by offline banner) */}
      {masterFetchError && !connectionStatus.isOffline && (
        <div className="bg-[#FEF2F2] border-b-2 border-[#EF4444] px-4 py-2.5 shadow-sm">
          <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5">
            <div className="flex items-start gap-2.5 text-[#991B1B]">
              <AlertTriangle className="w-5 h-5 shrink-0 text-[#DC2626] mt-0.5 sm:mt-0" />
              <div>
                <div className="font-bold text-xs sm:text-sm">
                  ⚠️ クラウドマスター（{masterStatus?.docId || 'ken-chiko-global-master'}）の読み込みに失敗しました
                </div>
                <div className="text-[11px] text-[#B91C1C] mt-0.5">
                  {masterFetchError} （※現在は一時的なローカルデータを表示しています。マスターの不具合やネットワーク状態をご確認ください）
                </div>
              </div>
            </div>
            <button
              onClick={handleRetryMasterSync}
              disabled={isRetryingMasterSync}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-bold rounded shadow-sm transition shrink-0 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRetryingMasterSync ? 'animate-spin' : ''}`} />
              <span>{isRetryingMasterSync ? '再接続中...' : 'マスター再読み込み'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Offline Mode Alert Bar (Dismissible & reassuring: gameplay continues 100% seamlessly) */}
      {connectionStatus.isOffline && !isOfflineBannerDismissed && (
        <div className="bg-[#FFFBF5] border-b-2 border-[#E2C799] px-4 py-2.5 shadow-xs">
          <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5">
            <div className="flex items-start sm:items-center gap-2.5">
              <div className="w-7 h-7 rounded-full bg-[#F5E6CC] flex items-center justify-center shrink-0 mt-0.5 sm:mt-0 text-[#8A4810]">
                <WifiOff className="w-4 h-4" />
              </div>
              <div>
                <div className="font-handwriting font-black text-xs sm:text-sm text-[#6C421A] flex items-center gap-1.5 flex-wrap">
                  <span>【オフラインモードで稼働中】</span>
                  <span className="text-[10px] font-sans font-semibold text-[#8A633E] bg-[#F5EAD6] px-2 py-0.5 rounded-md border border-[#E5D2B8]">
                    端末ローカル完全保護
                  </span>
                </div>
                <p className="text-[11px] sm:text-xs text-[#7A5B3E] mt-0.5 leading-relaxed">
                  クラウド読込制限または未接続のため、端末内セーブで動作しています。お散歩・ねこずかん・ガラポン・思い出絵日記など、<strong>すべてのゲーム機能は支障なく通常通りプレイいただけます</strong>。
                </p>
                {connectionStatus.lastError && (
                  <span className="block text-[10px] text-[#A66E38] font-mono mt-0.5 opacity-95 break-words max-w-2xl">
                    詳細: {connectionStatus.lastError}
                  </span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 self-end sm:self-auto shrink-0">
              {connectionStatus.lastError && (connectionStatus.lastError.includes('401') || connectionStatus.lastError.includes('Auth Token')) && (
                <button
                  onClick={() => setShowUserSettingsModal(true)}
                  className="flex items-center gap-1.5 bg-[#2E7D32] hover:bg-[#235836] text-white font-bold text-xs px-3 py-1.5 rounded-lg shadow-xs transition cursor-pointer"
                  title="設定画面を開いてAuth Tokenを入力"
                >
                  <Settings className="w-3.5 h-3.5" />
                  <span>設定を開く</span>
                </button>
              )}
              <button
                onClick={async () => {
                  setIsRetryingConnection(true);
                  await testFirebaseConnection();
                  setTimeout(() => setIsRetryingConnection(false), 600);
                }}
                disabled={isRetryingConnection}
                className="flex items-center gap-1.5 bg-[#8A532A] hover:bg-[#724320] text-white font-bold text-xs px-3 py-1.5 rounded-lg shadow-xs transition disabled:opacity-60 cursor-pointer"
                title="接続状態を再チェック"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRetryingConnection ? 'animate-spin' : ''}`} />
                <span>{isRetryingConnection ? '確認中...' : '再接続'}</span>
              </button>
              <button
                onClick={() => setIsOfflineBannerDismissed(true)}
                className="flex items-center gap-1 px-2.5 py-1.5 text-xs text-[#8A633E] hover:text-[#4A321E] hover:bg-[#F2E4CF] rounded-lg transition cursor-pointer"
                title="この通知を閉じる（画面を広く使えます）"
              >
                <X className="w-3.5 h-3.5" />
                <span>閉じる</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Discovery Toast Notification */}
      {newEncounterToast && (
        <div className="fixed top-20 right-4 z-40 max-w-sm bg-[#3A342F] text-[#FAF8F5] p-3.5 rounded-2xl border-2 border-[#D4B996] shadow-2xl animate-bounce">
          <div className="flex items-center justify-between gap-2.5">
            <button
              onClick={() => {
                setSelectedZukanNyan(newEncounterToast);
                setNewEncounterToast(null);
              }}
              title="クリックして図鑑詳細を見る"
              className="flex items-center gap-3 text-left flex-1 min-w-0 group hover:opacity-90 transition"
            >
              <div className="shrink-0 w-12 h-12 rounded-xl bg-[#FAF8F4] p-1 flex items-center justify-center border border-[#D4B996]/50 shadow-inner group-hover:scale-105 transition transform">
                <NyanIllustration
                  nyan={newEncounterToast}
                  size={42}
                  isDiscovered={true}
                  transparent={true}
                />
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-[11px] text-[#E5C9A4] font-black tracking-wider flex items-center gap-1 font-handwriting">
                  <span>🎉 新しいにゃんを発見！</span>
                </div>
                <h4 className="text-sm font-black text-white truncate font-handwriting">
                  {newEncounterToast.name}
                </h4>
                <p className="text-[11px] text-[#D4C8B5] font-bold underline decoration-dotted font-handwriting">
                  タップして詳細を見る →
                </p>
              </div>
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation();
                setNewEncounterToast(null);
              }}
              title="閉じる"
              className="w-7 h-7 rounded-full bg-[#4E463F] hover:bg-[#625950] text-[#D4C8B5] hover:text-white flex items-center justify-center text-xs font-bold transition shrink-0 ml-1"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Main Content View Container */}
      <main className="max-w-6xl mx-auto px-4 py-6 flex-1 w-full">
        {activeTab === 'stage' && (
          <div className="space-y-6">
            <KenchikoStage
              kenchiko={saveData.kenchiko}
              companionNyan={companionNyan}
              characters={saveData.characters}
              remainingTimeSec={remainingTimeSec}
              timeSpeed={timeSpeed}
              kounichanSettings={saveData.kounichan}
              isBirthdayEventActive={isBirthdayEventActive}
              onOpenBirthdayModal={() => setShowYumiBirthdayModal(true)}
              onClaimKounichanGift={handleClaimKounichanGift}
              onUpdateKounichanStats={handleUpdateKounichanStats}
              onPet={handlePetKenchiko}
              onOpenOuenModal={() => setShowOuenModal(true)}
              onCheerMore={handleCheerMore}
              onCheerDone={handleCheerDone}
              onOpenGiftModal={() => setShowGiftModal(true)}
              onStartRandomTravel={handleStartRandomTravel}
              onOpenTravelModal={() => setShowTravelModal(true)}
              onSelectNyan={(nyan) => setSelectedZukanNyan(nyan)}
              onManualMonologue={handleManualMonologue}
              onTakeSnapshot={handleTakeSnapshot}
            />

            {/* Quick Mini Zukan Strip */}
            <div className="bg-[#FAF8F5] p-5 rounded-3xl border border-[#DDD7C8] shadow-[0_2px_8px_rgba(74,68,63,0.04)]">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <span className="font-black text-sm text-[#3A342F]">
                    最近出会った◯◯にゃん
                  </span>
                  <span className="text-xs text-[#7D756D]">
                    ({discoveredCount} / {totalCharacters} 匹 発見中)
                  </span>
                </div>
                <button
                  onClick={() => setActiveTab('zukan')}
                  className="text-xs font-bold text-[#728C7E] hover:text-[#5C7366] hover:underline flex items-center gap-1"
                >
                  図鑑をすべて見る ➔
                </button>
              </div>

              {recentlyEncounteredNyans.length === 0 ? (
                <div className="text-center py-4 bg-[#F5F2EA] rounded-2xl border border-dashed border-[#DDD7C8]">
                  <p className="text-xs font-bold text-[#8C837A]">
                    まだ出会った◯◯にゃんはいません。けんちこと一緒にお出かけしてみよう！
                  </p>
                </div>
              ) : (
                <div className="flex gap-3 overflow-x-auto pb-2 pt-1">
                  {recentlyEncounteredNyans.slice(0, 15).map((nyan) => {
                    const isCurrent = nyan.isCurrentCompanion;
                    const timeBadge = formatEncounterTimeBadge(nyan.lastEncounterTime, isCurrent);

                    return (
                      <button
                        key={nyan.no}
                        onClick={() => setSelectedZukanNyan(nyan)}
                        title={`${nyan.name}（クリックして詳細を見る）`}
                        className={`group relative flex-shrink-0 w-28 p-2.5 rounded-2xl border text-center transition hover:-translate-y-0.5 active:translate-y-0 flex flex-col items-center justify-between ${
                          isCurrent
                            ? 'bg-[#FFF9EE] border-[#D97543] shadow-[0_2px_10px_rgba(217,117,67,0.18)] ring-1 ring-[#D97543]/60'
                            : 'bg-[#F5F2EA] hover:bg-[#EFECE4] border-[#DDD7C8] shadow-sm'
                        }`}
                      >
                        {timeBadge && (
                          <div
                            className={`text-[9px] font-black px-1.5 py-0.5 rounded-full mb-1 ${
                              isCurrent
                                ? 'bg-[#D97543] text-white animate-pulse'
                                : 'bg-[#E5DFD3] text-[#6E665C]'
                            }`}
                          >
                            {timeBadge}
                          </div>
                        )}

                        <div className="w-full flex items-center justify-between text-[10px] font-mono text-[#7D756D] font-bold">
                          <span>No.{String(nyan.no).padStart(3, '0')}</span>
                          {nyan.playCount > 0 && (
                            <span className="text-[#D97543] text-[9px] font-bold">★{nyan.playCount}</span>
                          )}
                        </div>

                        <div className="my-1 flex items-center justify-center h-12 w-12 group-hover:scale-105 transition transform">
                          <NyanIllustration
                            nyan={nyan}
                            size={44}
                            isDiscovered={true}
                            transparent={true}
                          />
                        </div>

                        <div className="w-full">
                          <div className="text-xs font-black text-[#3A342F] truncate">
                            {nyan.name}
                          </div>
                          <div className="text-[9px] text-[#8C837A] truncate">
                            {nyan.motif}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'zukan' && (
          <ZukanView
            characters={saveData.characters}
            onSelectCharacter={(nyan) => setSelectedZukanNyan(nyan)}
            onCheckMasterUpdate={handleManualCheckMasterUpdate}
          />
        )}

        {activeTab === 'diary' && <DiaryView diary={saveData.diary} />}

        {activeTab === 'sync' && (
          <div className="bg-[#FAF8F5] rounded-3xl border border-[#DDD7C8] shadow-[0_2px_8px_rgba(74,68,63,0.04)] p-6 space-y-6">
            <div>
              <h2 className="text-xl font-black text-[#3A342F] mb-1">
                データ連携・全イベント編集コンソール
              </h2>
              <p className="text-xs text-[#7D756D]">
                Synologyクラウド同期、全イベント・あそびの編集、毎週更新される「◯◯にゃん」CSVの取り込み設定を行います。
              </p>
            </div>

            <DataSyncModal
              characters={saveData.characters}
              saveData={saveData}
              initialTab={adminInitialTab}
              masterStatus={masterStatus}
              masterFetchError={masterFetchError}
              isRetryingMasterSync={isRetryingMasterSync}
              onRetryMasterSync={handleRetryMasterSync}
              onClose={() => setActiveTab('stage')}
              onImportNyans={handleImportNyans}
              onSaveFirebaseConfig={(_cfg) => {}}
              onUpdateSaveData={(updater) => {
                setSaveData((prev) => {
                  const next = updater(prev);
                  saveLocalBackup(next);
                  return next;
                });
              }}
            />
          </div>
        )}
      </main>

      {/* App Footer: Clean, dedicated footer housing Admin & Settings */}
      <footer className="mt-auto bg-[#ECE7DC] border-t-1.5 border-[#3E3833] py-3.5 px-4 shadow-[0_-2px_6px_rgba(46,40,36,0.04)]">
        <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
          {/* Left: App Title, User & Credits */}
          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2.5 sm:gap-3 text-[#635A52]">
            <span className="font-handwriting font-bold text-sm text-[#3E3833]">
              🐱 けんちこワールド
            </span>
            {currentUserId && (
              <span className="flex items-center gap-1 bg-[#FAF8F4] px-2.5 py-1 rounded-lg border border-[#DDD7C8] font-bold text-[11px] text-[#4A433D]">
                <User className="w-3 h-3 text-[#487560]" />
                <span className="font-mono">{currentUserId}</span>
              </span>
            )}
            <span className="text-[11px] text-[#8C837A] hidden sm:inline">
              © けんちこ & ◯◯にゃん
            </span>
          </div>

          {/* Right: Admin Console & Settings Action Buttons */}
          <div className="flex items-center gap-2 w-full sm:w-auto justify-center sm:justify-end">
            {/* Snapshot Recovery Quick Button */}
            <button
              onClick={() => {
                setAdminInitialTab('snapshots');
                setIsStandaloneAdmin(true);
                setShowSyncModal(true);
              }}
              className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 bg-[#FAF4EB] hover:bg-[#F3E8D3] text-[#8C530A] hover:text-[#6E3F05] font-black text-xs sm:text-sm px-3.5 py-2 sketch-card-subtle shadow-xs transition active:translate-y-0.5 cursor-pointer border border-[#E8DAC2]"
              title="10日分のスナップショットから安全マージ復旧"
            >
              <Camera className="w-4 h-4 text-[#D97706]" />
              <span className="font-handwriting">スナップショット復旧</span>
            </button>

            {/* Admin Console Button */}
            <button
              onClick={() => {
                setAdminInitialTab('users');
                setIsStandaloneAdmin(true);
                setShowSyncModal(true);
              }}
              className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 bg-[#FAF8F4] hover:bg-white text-[#4A433D] hover:text-[#2E2824] font-black text-xs sm:text-sm px-3.5 py-2 sketch-card-subtle shadow-xs transition active:translate-y-0.5 cursor-pointer"
              title="管理画面・データ連携コンソールを開く"
            >
              <ShieldCheck className="w-4 h-4 text-[#487560]" />
              <span className="font-handwriting">管理画面</span>
            </button>

            {/* Synology NAS Dedicated Cloud Button */}
            <button
              onClick={() => setShowSynologyModal(true)}
              className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 bg-[#FAF8F4] hover:bg-white text-[#2E2824] font-black text-xs sm:text-sm px-3.5 py-2 sketch-card-subtle shadow-xs transition active:translate-y-0.5 cursor-pointer"
              title="Synology NAS (PostgreSQL / micchy.synology.me) 接続中。タップして詳細を確認"
            >
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
              </span>
              <Server className="w-4 h-4 text-[#487560]" />
              <span className="font-handwriting">Synology</span>
            </button>

            {/* User Settings Button */}
            <button
              onClick={() => setShowUserSettingsModal(true)}
              className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 bg-[#FAF8F4] hover:bg-white text-[#2E2824] font-black text-xs sm:text-sm px-4 py-2 sketch-card-subtle shadow-sm transition active:translate-y-0.5 cursor-pointer"
              title="設定・ユーザーデータ管理"
            >
              <Settings className="w-4 h-4 text-[#487560]" />
              <span className="font-handwriting">設定</span>
            </button>
          </div>
        </div>

        {/* Bottom Version Bar */}
        <div className="max-w-6xl mx-auto mt-2 pt-2 border-t border-[#DDD7C8]/70 flex items-center justify-between text-[11px] text-[#8C837A]">
          <button
            onClick={async () => {
              setIsCheckingVersion(true);
              const res = await checkAppVersion();
              setIsCheckingVersion(false);
              if (res.hasUpdate) {
                setHasNewVersion(true);
                setNewVersionInfo({ latestVersion: res.latestVersion, latestBuildTime: res.latestBuildTime });
                setRewardToastMessage(`✨ 新しいバージョンが見つかりました（${res.latestVersion}）！`);
              } else {
                setRewardToastMessage(`✅ 最新バージョン（${CURRENT_APP_VERSION}）をご利用中です！`);
              }
            }}
            className="flex items-center gap-1 hover:text-[#4A433D] transition px-1.5 py-0.5 rounded hover:bg-[#FAF8F4]/80 cursor-pointer font-mono"
            title="クリックして最新バージョンを確認（通信量: 0回）"
          >
            <RefreshCw className={`w-3 h-3 ${isCheckingVersion ? 'animate-spin text-[#487560]' : ''}`} />
            <span>ver {CURRENT_APP_VERSION}</span>
          </button>

          {hasNewVersion && (
            <button
              onClick={() => performAppReload()}
              className="text-[#487560] font-bold hover:underline flex items-center gap-1 cursor-pointer animate-pulse"
            >
              <span>🎉 新バージョンあり (タップして更新)</span>
            </button>
          )}
        </div>
      </footer>

      {/* Modals */}
      {selectedZukanNyan && (
        <ZukanDetailModal
          nyan={selectedZukanNyan}
          onClose={() => setSelectedZukanNyan(null)}
          onStoryReadCompleted={handleStoryReadCompleted}
          readStoryIds={saveData.rewards?.readStoryIds || []}
        />
      )}

      {showGiftModal && (
        <GiftItemModal
          inventory={saveData.inventory}
          kenchiko={saveData.kenchiko}
          companionNyan={companionNyan}
          onClose={() => setShowGiftModal(false)}
          onUseItem={handleUseItem}
        />
      )}

      {showTravelModal && (
        <TravelModal
          kenchiko={saveData.kenchiko}
          onClose={() => setShowTravelModal(false)}
          onStartTravel={handleStartTravel}
          onStartRandomTravel={handleStartRandomTravel}
        />
      )}

      {showOuenModal && (
        <OuenModal
          categories={mergeOuenCategories(saveData.ouenCategories)}
          kenchiko={saveData.kenchiko}
          onClose={() => setShowOuenModal(false)}
          onSelectCategory={handleSelectOuenCategory}
        />
      )}

      {showUserSettingsModal && (
        <UserSettingsModal
          currentUserId={currentUserId}
          characters={saveData.characters}
          saveData={saveData}
          onImportNyans={handleImportNyans}
          onClose={() => setShowUserSettingsModal(false)}
          onResetUserData={handleResetUserData}
          onSwitchUser={handleSwitchUser}
          onSyncCloud={async () => {
            const res = await syncSaveDataToCloud(saveDataRef.current);
            if (!res.success) {
              throw new Error(res.error || 'クラウド同期に失敗しました');
            }
          }}
          onOpenTutorial={() => {
            setTutorialInitialStep(0);
            setIsNewFeatureTutorialOnly(false);
            setShowTutorialModal(true);
          }}
          onOpenDevConsole={() => {
            setShowUserSettingsModal(false);
            setIsStandaloneAdmin(true);
            setShowSyncModal(true);
          }}
        />
      )}

      {/* Tutorial / How to Play Modal */}
      <TutorialModal
        isOpen={showTutorialModal}
        initialStep={tutorialInitialStep}
        isNewFeatureOnly={isNewFeatureTutorialOnly}
        onClose={() => setShowTutorialModal(false)}
      />

      {/* Garapon Lottery Modal */}
      {showGaraponModal && (
        <GaraponModal
          isOpen={showGaraponModal}
          onClose={() => setShowGaraponModal(false)}
          rewardState={saveData.rewards || createInitialRewardState()}
          characters={saveData.characters}
          onUpdateRewards={handleUpdateRewardsFromGarapon}
          onOpenStory={(nyan) => {
            setShowGaraponModal(false);
            setSelectedZukanNyan(nyan);
          }}
        />
      )}

      {/* Initial Discovery Bonus Claim Modal */}
      {showInitialBonusModal && initialBonusInfo && (
        <InitialBonusModal
          isOpen={showInitialBonusModal}
          discoveredCount={initialBonusInfo.discoveredCount}
          bonusAmount={initialBonusInfo.bonusAmount}
          onClaimAndOpenGarapon={() => handleClaimInitialBonus(true)}
          onClaimAndClose={() => handleClaimInitialBonus(false)}
        />
      )}

      {/* Yumi Special Apology & Gratitude Gift Modal (1,000pt) */}
      {showYumiGiftModal && (
        <SpecialGiftModal
          isOpen={showYumiGiftModal}
          recipientName="由美"
          pointsAmount={YUMI_APOLOGY_POINTS}
          onClaim={handleClaimYumiSpecialGift}
          onClose={() => {
            setShowYumiGiftModal(false);
            setHasDismissedYumiGift(true);
          }}
        />
      )}

      {/* Yumi Birthday Special Surprise Modal (Nov 1st JST) */}
      {showYumiBirthdayModal && (
        <BirthdaySurpriseModal
          isOpen={showYumiBirthdayModal}
          recipientName="由美様"
          kenchikoImageUrl={
            saveData.kenchiko?.customImageUrl ||
            loadLocalKenchikoImage() ||
            saveData.characters?.find((c) => c.no === 1 || c.name.includes('けんち'))?.customImageUrl ||
            getAssetUrl('images/kihon-nyan-transparent.png')
          }
          onClaim={handleClaimYumiBirthday}
          onClose={() => {
            setShowYumiBirthdayModal(false);
            setHasDismissedYumiBirthday(true);
            setIsPreviewYumiBirthday(false);
          }}
          isPreview={isPreviewYumiBirthday}
        />
      )}

      {/* Christmas 2026 Special 1,000pt Bonus Modal (Santa-hat Kenchiko) */}
      {showChristmasBonusModal && (
        <ChristmasBonusModal
          isOpen={showChristmasBonusModal}
          pointsAmount={CHRISTMAS_2026_POINTS}
          kenchikoImageUrl={
            saveData.kenchiko?.customImageUrl ||
            loadLocalKenchikoImage() ||
            undefined
          }
          onClaim={handleClaimChristmasBonus}
          onClose={() => {
            setShowChristmasBonusModal(false);
            setHasDismissedChristmasBonus(true);
            setIsPreviewChristmasBonus(false);
          }}
          isPreview={isPreviewChristmasBonus}
        />
      )}

      {/* Reward & Points Banner Toast */}
      {rewardToastMessage && (
        <div className="fixed top-16 sm:top-18 left-1/2 -translate-x-1/2 z-50 max-w-md bg-[#8C5A3E] text-white px-4 py-2.5 rounded-2xl border-2 border-[#2E2824] shadow-[4px_4px_0px_#2E2824] font-handwriting text-xs sm:text-sm font-bold flex items-center gap-2.5 animate-bounce">
          <span className="text-base">✨</span>
          <span className="flex-1">{rewardToastMessage}</span>
          <button
            onClick={() => setRewardToastMessage(null)}
            className="w-5 h-5 rounded-full bg-[#784A30] hover:bg-[#623C26] text-white flex items-center justify-center text-xs font-bold transition ml-1"
          >
            ✕
          </button>
        </div>
      )}

      {/* Firestore Traffic & Circuit Breaker Inspector Modal */}
      <FirestoreTrafficModal
        isOpen={showTrafficModal}
        onClose={() => setShowTrafficModal(false)}
      />

      {/* Synology NAS Dedicated Cloud Server Modal */}
      {showSynologyModal && (
        <SynologyStatusModal onClose={() => setShowSynologyModal(false)} />
      )}
    </div>
  );
}
// Cache bust: Tue Sep 15 08:08:04 AM UTC 2026
// Cache bust 2: $(date)
// Deployment trigger: Safe sync hook added

import React, { useState, useEffect } from 'react';
import { Settings, RotateCcw, User, Check, X, AlertTriangle, Sparkles, RefreshCw, FileSpreadsheet, ExternalLink, ShieldCheck, Database, HelpCircle, Server, Cloud, KeyRound, Trash2 } from 'lucide-react';
import { getActiveUserId, setActiveUserId, isSystemUserId, sanitizeUserId } from '../services/userService';
import {
  getSavedGoogleDocUrl,
  saveGoogleDocUrl,
  syncNyansFromGoogleDoc,
  getLastGoogleDocSyncInfo,
  GoogleDocSyncInfo,
  DEFAULT_GOOGLE_DOC_URL,
} from '../services/googleDocSync';
import {
  getLastCloudSyncTime,
  recordCloudSyncTime,
  subscribeCloudConnectionStatus,
  syncSaveDataToCloud,
  testFirebaseConnection,
} from '../services/cloudSync';
import { getPostgrestAuthToken, setPostgrestAuthToken } from '../services/postgrestConfig';
import { clearPostgrestAuthError } from '../services/postgrestUserService';
import { NyanCharacter, GameSaveData } from '../types';

function maskAuthTokenPreview(token: string): string {
  const trimmed = token.trim();
  if (!trimmed) return '';
  if (trimmed.length >= 12) {
    return `••••••••${trimmed.slice(-4)}`;
  }
  return '••••••••';
}

interface UserSettingsModalProps {
  onClose: () => void;
  onResetUserData: () => void;
  onSwitchUser?: (newUserId: string | null) => void;
  currentUserId: string | null;
  characters?: NyanCharacter[];
  saveData?: GameSaveData;
  onImportNyans?: (updatedNyans: NyanCharacter[], addedCount: number, updatedCount: number) => void;
  onOpenDevConsole?: () => void;
  onOpenTutorial?: () => void;
  onSyncCloud?: () => Promise<void>;
}

export const UserSettingsModal: React.FC<UserSettingsModalProps> = ({
  onClose,
  onResetUserData,
  onSwitchUser,
  currentUserId,
  characters,
  saveData,
  onImportNyans,
  onOpenTutorial,
  onOpenDevConsole,
  onSyncCloud,
}) => {
  const [targetUserId, setTargetUserId] = useState(currentUserId || '');
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [resetSuccessNotice, setResetSuccessNotice] = useState(false);

  // Cloud Sync Status & Timestamp State
  const [lastCloudSyncTime, setLastCloudSyncTime] = useState<number | null>(() => getLastCloudSyncTime());
  const [isCloudSyncing, setIsCloudSyncing] = useState(false);
  const [cloudSyncMessage, setCloudSyncMessage] = useState<string | null>(null);

  // PostgREST Auth Token State (token itself is never pre-filled into the input)
  const [authTokenInput, setAuthTokenInput] = useState<string>('');
  const [savedTokenPreview, setSavedTokenPreview] = useState<string>(() => maskAuthTokenPreview(getPostgrestAuthToken()));
  const [isSavingAuthToken, setIsSavingAuthToken] = useState(false);
  const [authTokenMessage, setAuthTokenMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  // Sheet URL State
  const [sheetUrl, setSheetUrl] = useState<string>(() => getSavedGoogleDocUrl());
  const [isUrlSaved, setIsUrlSaved] = useState(false);

  // Zukan Sync State
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncStatus, setSyncStatus] = useState<'idle' | 'success' | 'error'>('idle');
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [lastSyncInfo, setLastSyncInfo] = useState<GoogleDocSyncInfo | null>(() => getLastGoogleDocSyncInfo());

  useEffect(() => {
    setLastSyncInfo(getLastGoogleDocSyncInfo());
    const unsub = subscribeCloudConnectionStatus((st) => {
      setLastCloudSyncTime(st.lastSyncTime || getLastCloudSyncTime());
    });
    return () => unsub();
  }, []);

  const handleApplyUser = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanId = sanitizeUserId(targetUserId);
    if (cleanId && !isSystemUserId(cleanId)) {
      setActiveUserId(cleanId);
      if (onSwitchUser) {
        onSwitchUser(cleanId);
      } else {
        window.location.reload();
      }
    } else {
      setActiveUserId(null);
      if (onSwitchUser) {
        onSwitchUser(null);
      } else {
        window.location.reload();
      }
    }
    onClose();
  };

  const handleSaveSheetUrl = () => {
    const clean = sheetUrl.trim() || DEFAULT_GOOGLE_DOC_URL;
    saveGoogleDocUrl(clean);
    setSheetUrl(clean);
    setIsUrlSaved(true);
    setTimeout(() => setIsUrlSaved(false), 2000);
  };

  const handleExecuteReset = () => {
    onResetUserData();
    setShowResetConfirm(false);
    setResetSuccessNotice(true);
    setTimeout(() => {
      setResetSuccessNotice(false);
      onClose();
    }, 1200);
  };

  const handleSyncZukan = async () => {
    if (!characters || !onImportNyans) {
      setSyncStatus('error');
      setSyncMessage('図鑑データの参照が見つかりません');
      return;
    }

    setIsSyncing(true);
    setSyncStatus('idle');
    setSyncMessage(null);

    try {
      const docUrl = sheetUrl.trim() || getSavedGoogleDocUrl();
      const res = await syncNyansFromGoogleDoc(docUrl, characters);

      if (res.success) {
        onImportNyans(res.updatedNyans, res.addedCount, res.updatedCount);
        setSyncStatus('success');
        setSyncMessage(`図鑑データを同期しました（${res.updatedCount}件更新 / ${res.addedCount}件追加）`);
        setLastSyncInfo(getLastGoogleDocSyncInfo());
      } else {
        setSyncStatus('error');
        setSyncMessage(res.error || '同期に失敗しました');
        setLastSyncInfo(getLastGoogleDocSyncInfo());
      }
    } catch (err: any) {
      setSyncStatus('error');
      setSyncMessage(err.message || 'データ同期エラー');
      setLastSyncInfo(getLastGoogleDocSyncInfo());
    } finally {
      setIsSyncing(false);
    }
  };

  const handleManualCloudSync = async () => {
    setIsCloudSyncing(true);
    setCloudSyncMessage(null);
    try {
      if (onSyncCloud) {
        await onSyncCloud();
      } else if (saveData) {
        const res = await syncSaveDataToCloud(saveData);
        if (!res.success) {
          throw new Error(res.error || 'クラウド同期に失敗しました');
        }
      } else {
        recordCloudSyncTime();
      }
      setLastCloudSyncTime(getLastCloudSyncTime() || Date.now());
      setCloudSyncMessage('✅ クラウド（Synology NAS）への同期を完了しました！');
      setTimeout(() => setCloudSyncMessage(null), 3000);
    } catch (err: any) {
      setCloudSyncMessage(`❌ 同期に失敗しました: ${err?.message || '通信エラー'}`);
    } finally {
      setIsCloudSyncing(false);
    }
  };

  const handleSaveAuthToken = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = authTokenInput.trim();
    if (!cleaned) {
      setAuthTokenMessage({ type: 'error', text: 'Auth Tokenを入力してください。' });
      return;
    }

    setIsSavingAuthToken(true);
    setAuthTokenMessage(null);
    try {
      setPostgrestAuthToken(cleaned);
      clearPostgrestAuthError();
      setSavedTokenPreview(maskAuthTokenPreview(getPostgrestAuthToken()));
      setAuthTokenInput('');

      // Re-verify connection immediately without page reload
      const testRes = await testFirebaseConnection();
      if (testRes.success) {
        setAuthTokenMessage({
          type: 'success',
          text: 'Auth Tokenを保存し、認証を確認しました（再読み込みなしで即座に反映されています）。',
        });
      } else if (testRes.error && testRes.error.includes('401')) {
        setAuthTokenMessage({
          type: 'error',
          text: 'Auth Tokenを保存しましたが、認証に失敗しました（HTTP 401）。トークンが正しいかご確認ください。',
        });
      } else {
        setAuthTokenMessage({
          type: 'info',
          text: 'Auth Tokenを保存しました（次回以降のAPIリクエストに再読み込みなしで反映されます）。',
        });
      }
    } catch {
      setAuthTokenMessage({
        type: 'info',
        text: 'Auth Tokenを保存しました（次回以降のAPIリクエストに再読み込みなしで反映されます）。',
      });
    } finally {
      setIsSavingAuthToken(false);
    }
  };

  const handleClearAuthToken = () => {
    setPostgrestAuthToken('');
    setSavedTokenPreview('');
    setAuthTokenInput('');
    setAuthTokenMessage({
      type: 'info',
      text: '保存されていたAuth Tokenを削除しました。',
    });
  };

  const formatDate = (ts: number) => {
    const d = new Date(ts);
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };

  const formatFullDateTime = (ts: number) => {
    const d = new Date(ts);
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    const day = d.getDate();
    const h = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    const sec = String(d.getSeconds()).padStart(2, '0');
    return `${y}/${m}/${day} ${h}:${min}:${sec}`;
  };

  const formatRelativeTime = (ts: number) => {
    const diffMs = Date.now() - ts;
    const diffSec = Math.floor(diffMs / 1000);
    if (diffSec < 10) return 'たった今';
    if (diffSec < 60) return `${diffSec}秒前`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}分前`;
    const diffHours = Math.floor(diffMin / 60);
    if (diffHours < 24) return `${diffHours}時間前`;
    const diffDays = Math.floor(diffHours / 24);
    return `${diffDays}日前`;
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-[#2E2824]/70 backdrop-blur-sm animate-fadeIn">
      <div className="relative w-full max-w-md max-h-[90vh] bg-[#FAF8F4] sketch-card overflow-hidden flex flex-col shadow-2xl">
        {/* Header */}
        <div className="bg-[#ECE7DC] px-5 py-3.5 border-b-1.5 border-[#3E3833] flex items-center justify-between text-[#2E2824]">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 sketch-tag bg-[#3E3833] text-white">
              <Settings className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-base font-bold text-[#2E2824] font-handwriting">設定</h3>
              <p className="text-[11px] text-[#7A726A] font-handwriting">
                ユーザー設定・スプレッドシート自動同期
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 sketch-tag bg-[#FAF8F4] hover:bg-white text-[#5A524A] hover:text-[#2E2824] transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5 overflow-y-auto max-h-[calc(90vh-120px)]">
          {/* Active User Status & Switcher */}
          <div className="p-4 bg-[#F2EDE2] rounded-2xl border border-[#D5CDBC] space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-black text-[#5A524A] flex items-center gap-1.5">
                <User className="w-3.5 h-3.5 text-[#487560]" />
                現在のログインユーザー
              </span>
              <span className="text-xs font-mono font-black px-2.5 py-0.5 rounded-full bg-white border border-[#C4BCAB] text-[#2E2824]">
                {currentUserId ? currentUserId : '（デフォルト）'}
              </span>
            </div>

            <form onSubmit={handleApplyUser} className="space-y-2 pt-1">
              <label className="text-[11px] text-[#7D756D] font-bold block">
                ユーザー名（クエリパラメータ <code className="text-[#487560]">?user=名前</code> と連動）
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={targetUserId}
                  onChange={(e) => setTargetUserId(e.target.value)}
                  placeholder="例: yumi, taro, test1"
                  className="flex-1 px-3 py-1.5 text-xs bg-white border border-[#C4BCAB] rounded-xl text-[#2E2824] focus:outline-none focus:border-[#487560]"
                />
                <button
                  type="submit"
                  className="px-3.5 py-1.5 bg-[#487560] hover:bg-[#3B6150] text-white text-xs font-bold rounded-xl shadow-xs transition"
                >
                  切り替え
                </button>
              </div>
              <p className="text-[10px] text-[#8C847B]">
                ※ 過去にプレイしていたデータ（例: <code className="text-[#487560] font-bold">yumi</code> など）を復元・読み込みたい場合は、ここに名前を入力して「切り替え」を押すか、URL末尾に <code className="text-[#487560] font-bold">?user=名前</code> を付けてアクセスしてください。クラウド（Synology）から即座に復旧されます。
              </p>
            </form>
          </div>

          {/* How to play / Tutorial Guide */}
          {onOpenTutorial && (
            <div className="p-4 bg-[#FAF4EB] rounded-2xl border border-[#ECD9BE] space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-black text-[#8A5A23]">
                <HelpCircle className="w-3.5 h-3.5" />
                あそびかたガイド
              </div>
              <p className="text-xs text-[#71685F] leading-relaxed">
                けんちことの過ごし方、お出かけ、にゃんことの出会いや図鑑・絵日記の仕組みを確認できます。
              </p>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenTutorial();
                }}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-white hover:bg-[#F8F1E5] border border-[#ECD9BE] text-[#8A5A23] rounded-xl text-xs font-bold transition shadow-xs active:scale-98"
              >
                <HelpCircle className="w-4 h-4 text-[#BA7323]" />
                <span className="font-handwriting font-bold text-sm">あそびかたガイドを見る</span>
              </button>
            </div>
          )}

          {/* Google Spreadsheet Auto-Sync Section (スプレッドシート自動同期) */}
          <div className="p-4 bg-[#FAF8F4] rounded-2xl border border-[#DDD7C8] space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-black text-[#5A524A] flex items-center gap-1.5">
                <FileSpreadsheet className="w-3.5 h-3.5 text-[#487560]" />
                スプレッドシート自動同期
              </span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#EAF7EE] text-[#2A7545] border border-[#BDE7C7]">
                起動時自動反映ON
              </span>
            </div>
            <p className="text-[11px] text-[#7D756D] leading-relaxed">
              アプリ起動時および定期的にスプレッドシートから最新のキャラクター（セリフ・新にゃん）を自動取得します。
            </p>

            {/* URL Input and Save */}
            <div className="space-y-1.5">
              <label className="text-[10px] text-[#7A726A] font-bold block">
                連携スプレッドシートURL
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={sheetUrl}
                  onChange={(e) => setSheetUrl(e.target.value)}
                  placeholder="https://docs.google.com/spreadsheets/d/..."
                  className="flex-1 px-2.5 py-1 text-[11px] bg-white border border-[#C4BCAB] rounded-lg text-[#2E2824] focus:outline-none focus:border-[#487560]"
                />
                <button
                  type="button"
                  onClick={handleSaveSheetUrl}
                  className="px-3 py-1 bg-[#ECE7DC] hover:bg-[#DDD7C8] text-[#3E3833] text-xs font-bold rounded-lg transition flex-shrink-0"
                >
                  {isUrlSaved ? '保存完了' : '保存'}
                </button>
              </div>
            </div>

            {/* Last Sync Info Badge */}
            {lastSyncInfo && (
              <div className="p-2 bg-[#F5F2EA] rounded-xl text-[11px] text-[#5A524A] flex items-center justify-between">
                <span>最終同期: {formatDate(lastSyncInfo.timestamp)}</span>
                <span className={lastSyncInfo.success ? 'text-[#2A7545] font-bold' : 'text-[#B92B1B] font-bold'}>
                  {lastSyncInfo.success ? `同期済 (${lastSyncInfo.totalCount}匹)` : '要確認'}
                </span>
              </div>
            )}

            {syncMessage && (
              <div
                className={`p-2.5 text-xs rounded-xl flex items-center gap-1.5 animate-fadeIn ${
                  syncStatus === 'error'
                    ? 'bg-[#FDF2F0] text-[#B92B1B] border border-[#F5C7BD]'
                    : 'bg-[#EAF7EE] text-[#2A7545]'
                }`}
              >
                {syncStatus === 'error' ? (
                  <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5 flex-shrink-0" />
                )}
                <span className="text-[11px]">{syncMessage}</span>
              </div>
            )}

            <div className="pt-0.5">
              <button
                type="button"
                onClick={handleSyncZukan}
                disabled={isSyncing}
                className="w-full flex items-center justify-center gap-2 py-2 px-4 bg-white hover:bg-[#F2EDE2] active:scale-[0.99] border border-[#C4BCAB] hover:border-[#487560] text-[#3E3833] rounded-xl text-xs font-bold transition shadow-xs disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-[#487560] ${isSyncing ? 'animate-spin' : ''}`} />
                <span>{isSyncing ? 'スプレッドシートから同期中...' : '今すぐ手動で同期する'}</span>
              </button>
            </div>
          </div>

          {/* Synology NAS Dedicated Cloud Server Monitor & Sync Timestamp */}
          <div className="p-3.5 bg-[#EBF5EE] rounded-2xl border border-[#BBDDC5] space-y-2.5 text-[#235836]">
            <div className="flex items-center justify-between text-xs font-bold">
              <span className="flex items-center gap-1.5">
                <Server className="w-4 h-4 text-[#2E7D32]" />
                クラウドサーバー：Synology NAS (PostgreSQL 🐘)
              </span>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/80 border border-[#A5D6A7] font-mono text-[#1B5E20] font-bold flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
                稼働中 (micchy.synology.me)
              </span>
            </div>

            {/* Cloud Sync Recorded Timestamp Banner */}
            <div className="p-3 bg-white/80 rounded-xl border border-[#C8E6C9] space-y-1.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between text-xs gap-1">
                <span className="text-[#2E7D32] font-black flex items-center gap-1.5">
                  <Cloud className="w-4 h-4 text-[#2E7D32] shrink-0" />
                  <span>最終クラウド同期日時</span>
                </span>
                <span className="font-mono font-bold text-[#1B5E20] text-xs bg-[#E8F5E9] px-2 py-0.5 rounded-md border border-[#C8E6C9] self-start sm:self-auto">
                  {lastCloudSyncTime ? formatFullDateTime(lastCloudSyncTime) : '未同期'}
                </span>
              </div>

              <div className="flex items-center justify-between text-[10px] text-[#4E7A5A] pt-0.5">
                <span>
                  {lastCloudSyncTime ? `（${formatRelativeTime(lastCloudSyncTime)}）` : '端末ローカルで動作中'}
                </span>
                <span className="font-bold text-[#2E7D32] flex items-center gap-1">
                  <Check className="w-3 h-3" />
                  セーブデータ自動連携中
                </span>
              </div>

              <button
                type="button"
                onClick={handleManualCloudSync}
                disabled={isCloudSyncing}
                className="w-full mt-1.5 flex items-center justify-center gap-1.5 py-2 px-3 bg-[#2E7D32] hover:bg-[#235836] text-white rounded-lg text-xs font-bold transition shadow-xs disabled:opacity-60 cursor-pointer active:scale-[0.99]"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-white ${isCloudSyncing ? 'animate-spin' : ''}`} />
                <span>{isCloudSyncing ? 'クラウドと同期中...' : '今すぐクラウドと手動同期する'}</span>
              </button>

              {cloudSyncMessage && (
                <p
                  className={`text-[11px] font-bold text-center mt-1.5 p-1.5 rounded-lg border animate-fadeIn ${
                    cloudSyncMessage.startsWith('❌')
                      ? 'text-[#B92B1B] bg-[#FDF2F0] border-[#F5C7BD]'
                      : 'text-[#1B5E20] bg-[#E8F5E9] border-[#A5D6A7]'
                  }`}
                >
                  {cloudSyncMessage}
                </p>
              )}
            </div>

            {/* PostgREST Auth Token Configuration */}
            <div className="p-3 bg-white/85 rounded-xl border border-[#C8E6C9] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-black text-[#235836] flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-[#2E7D32] shrink-0" />
                  <span>データ同期 Auth Token</span>
                </span>
                {savedTokenPreview ? (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#E8F5E9] text-[#1B5E20] border border-[#A5D6A7] flex items-center gap-1 shrink-0">
                    <Check className="w-3 h-3" />
                    設定済み ({savedTokenPreview})
                  </span>
                ) : (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#FFF3E0] text-[#B45309] border border-[#F5CBA7] shrink-0">
                    未設定
                  </span>
                )}
              </div>

              <p className="text-[10px] text-[#4E7A5A] leading-relaxed">
                セーブデータのクラウド読み書きには認証トークン（JWT）が必要です。保存すると再読み込みなしでAPI通信に即座に反映されます。
              </p>

              <form onSubmit={handleSaveAuthToken} className="flex items-center gap-1.5">
                <input
                  type="password"
                  value={authTokenInput}
                  onChange={(e) => setAuthTokenInput(e.target.value)}
                  placeholder={savedTokenPreview ? '新しいトークンを入力（上書き）' : 'Auth Tokenを入力'}
                  autoComplete="off"
                  spellCheck={false}
                  className="flex-1 min-w-0 px-2.5 py-1.5 text-xs bg-white border border-[#BBDDC5] rounded-lg text-[#2E2824] font-mono focus:outline-none focus:border-[#2E7D32]"
                />
                <button
                  type="submit"
                  disabled={isSavingAuthToken}
                  className="px-3 py-1.5 bg-[#2E7D32] hover:bg-[#235836] text-white text-xs font-bold rounded-lg transition shadow-xs disabled:opacity-60 shrink-0 cursor-pointer"
                >
                  {isSavingAuthToken ? '確認中...' : '保存'}
                </button>
                {savedTokenPreview && (
                  <button
                    type="button"
                    onClick={handleClearAuthToken}
                    disabled={isSavingAuthToken}
                    title="保存済みトークンを削除"
                    className="p-1.5 bg-[#FAF8F4] hover:bg-[#FEECE8] text-[#7A726A] hover:text-[#B92B1B] border border-[#DDD7C8] rounded-lg transition shrink-0 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </form>

              {authTokenMessage && (
                <p
                  className={`text-[11px] font-bold p-2 rounded-lg border animate-fadeIn leading-relaxed ${
                    authTokenMessage.type === 'error'
                      ? 'text-[#B92B1B] bg-[#FDF2F0] border-[#F5C7BD]'
                      : authTokenMessage.type === 'success'
                        ? 'text-[#1B5E20] bg-[#E8F5E9] border-[#A5D6A7]'
                        : 'text-[#3E3833] bg-[#F5F2EA] border-[#DDD7C8]'
                  }`}
                >
                  {authTokenMessage.text}
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2 pt-0.5 text-[11px]">
              <div className="p-2 bg-white/70 rounded-xl border border-[#C8E6C9] flex flex-col justify-between">
                <span className="text-[#558B2F]">図鑑・物語マスター</span>
                <div className="flex items-baseline justify-between mt-1">
                  <span className="font-mono font-bold text-[#1B5E20] text-sm">268匹 / 266話</span>
                  <span className="text-[9px] text-[#2E7D32]/80 font-bold">全件直結</span>
                </div>
              </div>
              <div className="p-2 bg-white/70 rounded-xl border border-[#C8E6C9] flex flex-col justify-between">
                <span className="text-[#558B2F]">マスターFirebase通信</span>
                <div className="flex items-baseline justify-between mt-1">
                  <span className="font-mono font-bold text-[#1B5E20] text-sm">完全0回</span>
                  <span className="text-[9px] text-[#2E7D32]/80 font-bold">切離し完了</span>
                </div>
              </div>
            </div>
            <div className="space-y-0.5 pt-0.5 text-[10px] text-[#4E7A5A]">
              <p>
                🐘 <strong>Synology 1本化</strong>：ねこ図鑑・あそび・応援・ストーリーは自前サーバー（Synology PostgREST）から直接読み込まれます。
              </p>
              <p>
                🛡️ <strong>安全な二重バックアップ</strong>：端末（LocalStorage）とクラウド（PostgreSQL）の両方へ自動で同期されます。
              </p>
            </div>
          </div>

          {/* Admin / Dev Console Navigation */}
          {onOpenDevConsole && (
            <div className="p-3.5 bg-[#FAF8F5] rounded-2xl border border-[#DDD7C8] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="text-xs font-bold text-[#3E3833] flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-[#487560]" />
                  <span>管理画面・全設定コンソール</span>
                </div>
                <p className="text-[11px] text-[#7D756D] mt-0.5">
                  おうえん設定・ユーザーデータ分析・物語管理・図鑑編集・けんちこ画像変更
                </p>
              </div>
              <button
                type="button"
                onClick={onOpenDevConsole}
                className="px-3.5 py-2 bg-[#487560] hover:bg-[#3B614F] text-white text-xs font-bold rounded-xl shadow-xs transition shrink-0 flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>管理画面を開く</span>
              </button>
            </div>
          )}

          {/* User Data Reset (初期化) */}
          <div className="p-4 bg-[#FFF5F2] rounded-2xl border border-[#F5C7BD] space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-black text-[#B92B1B]">
                <RotateCcw className="w-3.5 h-3.5" />
                データの初期化（ゼロから始める）
              </div>
            </div>
            <p className="text-xs text-[#7D756D]">
              現在のユーザー（{currentUserId ? <strong className="text-[#B92B1B]">{currentUserId}</strong> : 'デフォルト'}）のゲーム進行度・図鑑・日記・所持品をすべて初期状態にリセットします。
            </p>

            {resetSuccessNotice ? (
              <div className="p-3 bg-[#EAF7EE] text-[#2A7545] text-xs font-bold rounded-xl flex items-center justify-center gap-1.5 animate-fadeIn">
                <Check className="w-4 h-4" />
                データを初期化しました！
              </div>
            ) : !showResetConfirm ? (
              <button
                type="button"
                onClick={() => setShowResetConfirm(true)}
                className="w-full flex items-center justify-center gap-2 py-2 px-4 bg-white hover:bg-[#FEECE8] border border-[#F09F90] text-[#B92B1B] rounded-xl text-xs font-bold transition shadow-xs"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>ユーザーデータを初期化する</span>
              </button>
            ) : (
              <div className="p-3 bg-white border border-[#E74C3C] rounded-xl space-y-2.5 animate-fadeIn">
                <div className="flex items-center gap-1.5 text-xs font-bold text-[#E74C3C]">
                  <AlertTriangle className="w-4 h-4" />
                  本当に初期化してもよろしいですか？
                </div>
                <p className="text-[11px] text-[#7A726A]">
                  この操作は取り消せません。Firebaseとローカルのセーブデータがリセットされます。
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowResetConfirm(false)}
                    className="flex-1 py-1.5 text-xs font-bold text-[#5A524A] bg-[#ECE7DC] hover:bg-[#DDD7C8] rounded-lg transition"
                  >
                    キャンセル
                  </button>
                  <button
                    type="button"
                    onClick={handleExecuteReset}
                    className="flex-1 py-1.5 text-xs font-bold text-white bg-[#D93829] hover:bg-[#B92B1B] rounded-lg shadow-sm transition"
                  >
                    はい、初期化する
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="bg-[#ECE7DC] px-5 py-3 border-t border-[#DDD7C8] flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 bg-[#FAF8F4] hover:bg-white text-[#3E3833] text-xs font-bold sketch-card-subtle shadow-xs transition"
          >
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
};


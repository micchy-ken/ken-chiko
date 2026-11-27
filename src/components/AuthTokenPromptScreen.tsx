import React, { useState } from 'react';
import { KeyRound, ShieldCheck, AlertTriangle, ArrowRight, WifiOff } from 'lucide-react';
import {
  getPostgrestBaseUrl,
  getPostgrestHeaders,
  setPostgrestAuthToken,
} from '../services/postgrestConfig';
import { clearPostgrestAuthError } from '../services/postgrestUserService';
import { getAssetUrl } from '../utils/assetPath';

interface AuthTokenPromptScreenProps {
  customImageUrl?: string;
  onAuthenticated: () => void;
  onContinueOffline: () => void;
}

export const AuthTokenPromptScreen: React.FC<AuthTokenPromptScreenProps> = ({
  customImageUrl,
  onAuthenticated,
  onContinueOffline,
}) => {
  const [tokenInput, setTokenInput] = useState('');
  const [isVerifying, setIsVerifying] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = tokenInput.trim();
    if (!cleaned) {
      setErrorMessage('Auth Token を入力してください。');
      return;
    }

    setIsVerifying(true);
    setErrorMessage(null);

    // Save to localStorage (kenchiko_postgrest_token_v1) via existing helper
    setPostgrestAuthToken(cleaned);
    clearPostgrestAuthError();

    try {
      const baseUrl = getPostgrestBaseUrl();
      const res = await fetch(`${baseUrl}/user_saves?limit=1`, {
        method: 'GET',
        headers: getPostgrestHeaders({
          'Accept': 'application/json',
        }),
      });

      if (res.status === 401) {
        // Clear invalid token so the user isn't stuck with a bad token
        setPostgrestAuthToken('');
        setErrorMessage(
          '認証エラー (HTTP 401): 入力された Auth Token が無効です。正しいトークンをご入力ください。'
        );
        setIsVerifying(false);
        return;
      }

      if (!res.ok) {
        setErrorMessage(
          `サーバー応答エラー (HTTP ${res.status}): 時間をおいて再度お試しください。`
        );
        setIsVerifying(false);
        return;
      }

      // Verified! Proceed immediately into the app without page reload
      clearPostgrestAuthError();
      setTokenInput('');
      setIsVerifying(false);
      onAuthenticated();
    } catch {
      // Network unreachable: keep the saved token and allow entering with local fallback
      setTokenInput('');
      setIsVerifying(false);
      onAuthenticated();
    }
  };

  return (
    <div className="min-h-screen bg-[#F4F1EA] text-[#3E3833] flex items-center justify-center p-4 font-['Zen_Maru_Gothic','M_PLUS_Rounded_1c',sans-serif]">
      <div className="w-full max-w-md bg-[#FAF8F4] sketch-card overflow-hidden shadow-xl animate-fadeIn">
        {/* Header */}
        <div className="bg-[#ECE7DC] px-6 py-5 border-b-1.5 border-[#3E3833] flex flex-col items-center text-center gap-3">
          <div className="w-20 h-20 rounded-full bg-white border-2 border-[#3E3833] shadow-sm overflow-hidden flex items-center justify-center p-1.5">
            <img
              src={customImageUrl || getAssetUrl('images/kihon-nyan-transparent.png')}
              alt="けんちこ"
              className="w-full h-full object-contain"
            />
          </div>
          <div>
            <h1 className="text-lg font-black text-[#2E2824] font-handwriting flex items-center justify-center gap-1.5">
              <KeyRound className="w-5 h-5 text-[#487560]" />
              <span>データ同期 Auth Token の設定</span>
            </h1>
            <p className="text-xs text-[#6E655D] mt-1 leading-relaxed">
              セーブデータ（ねこずかん・絵日記・進行度）をクラウドと安全に同期するため、はじめに Auth Token を入力してください。
            </p>
          </div>
        </div>

        {/* Form Body */}
        <div className="p-6 space-y-4">
          <div className="p-3 bg-[#EBF5EE] rounded-xl border border-[#BBDDC5] flex items-start gap-2 text-[11px] text-[#235836] leading-relaxed">
            <ShieldCheck className="w-4 h-4 text-[#2E7D32] shrink-0 mt-0.5" />
            <span>
              入力したトークンはこのブラウザのローカル領域にのみ保存され、保存後は再読み込みなしでそのままゲームを開始できます。
            </span>
          </div>

          <form onSubmit={handleSubmit} className="space-y-3">
            <div className="space-y-1.5">
              <label
                htmlFor="initial-postgrest-auth-token"
                className="text-xs font-bold text-[#4A433D] block"
              >
                Auth Token (JWT)
              </label>
              <input
                id="initial-postgrest-auth-token"
                type="password"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="Auth Token を貼り付けてください"
                autoComplete="off"
                spellCheck={false}
                autoFocus
                className="w-full px-3.5 py-2.5 text-xs bg-white border-1.5 border-[#C4BCAB] rounded-xl text-[#2E2824] font-mono focus:outline-none focus:border-[#487560] shadow-inner"
              />
            </div>

            {errorMessage && (
              <div className="p-3 bg-[#FDF2F0] border border-[#F5C7BD] rounded-xl flex items-start gap-2 text-xs font-bold text-[#B92B1B] animate-fadeIn">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{errorMessage}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={isVerifying}
              className="w-full py-2.5 px-4 bg-[#487560] hover:bg-[#3B6150] text-white rounded-xl text-sm font-black shadow-sm transition active:scale-[0.99] disabled:opacity-60 flex items-center justify-center gap-2 cursor-pointer"
            >
              <span>{isVerifying ? '認証を確認中...' : 'トークンを保存してはじめる'}</span>
              {!isVerifying && <ArrowRight className="w-4 h-4" />}
            </button>
          </form>

          <div className="pt-2 border-t border-[#E5DFD3] text-center">
            <button
              type="button"
              onClick={onContinueOffline}
              disabled={isVerifying}
              className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[#7A726A] hover:text-[#3E3833] transition py-1 px-2 rounded-lg hover:bg-[#ECE7DC]/60 cursor-pointer"
            >
              <WifiOff className="w-3.5 h-3.5" />
              <span>トークンなしでオフラインのまま続ける</span>
            </button>
            <p className="text-[10px] text-[#9A9188] mt-1">
              ※ トークンはゲーム内の「設定」画面からいつでも登録・変更できます。
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};

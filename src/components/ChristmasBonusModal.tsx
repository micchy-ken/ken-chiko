/**
 * ChristmasBonusModal.tsx
 *
 * クリスマス特別ボーナス（1,000ポイント・1回限り）の配布モーダル。
 * 管理画面で登録されたけんちこイラストにサンタ帽をかぶせてお届けする演出。
 */

import React, { useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Gift, Sparkles, Dices, X, Snowflake } from 'lucide-react';
import { GARAPON_COST } from '../types/rewards';
import { loadLocalKenchikoImage } from '../services/imageCompression';
import { getAssetUrl, ASSET_PATHS, handleImageError } from '../utils/assetPath';
import confetti from '../utils/confetti';

interface ChristmasBonusModalProps {
  isOpen: boolean;
  pointsAmount: number;
  kenchikoImageUrl?: string;
  onClaim: (andOpenGarapon: boolean) => void;
  onClose: () => void;
  isPreview?: boolean;
}

/**
 * 手描き風サンタ帽SVG（管理画面登録のけんちこイラストの頭上に自然に乗る設計）
 */
const HandDrawnSantaHat: React.FC<{ className?: string }> = ({ className = '' }) => (
  <svg
    viewBox="0 0 180 120"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    <defs>
      <linearGradient id="santaHatRed" x1="35" y1="10" x2="140" y2="95" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#EF4444" />
        <stop offset="55%" stopColor="#DC2626" />
        <stop offset="100%" stopColor="#991B1B" />
      </linearGradient>
      <linearGradient id="santaFurWhite" x1="15" y1="68" x2="128" y2="108" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#FFFFFF" />
        <stop offset="75%" stopColor="#FAF6F0" />
        <stop offset="100%" stopColor="#E7E0D6" />
      </linearGradient>
    </defs>

    {/* 垂れ下がる赤い三角帽本体 */}
    <path
      d="M28 84 C32 46, 56 14, 96 14 C128 14, 150 38, 156 76 C158 84, 149 87, 144 82 C136 74, 128 58, 114 54 C118 66, 120 76, 119 85 Z"
      fill="url(#santaHatRed)"
      stroke="#2E2824"
      strokeWidth="3.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />

    {/* 帽子のやわらかい立体ハイライトと折り目線 */}
    <path
      d="M46 70 C52 44, 68 27, 94 25"
      stroke="#FCA5A5"
      strokeWidth="4"
      strokeLinecap="round"
      opacity="0.55"
    />
    <path
      d="M104 42 C116 44, 127 52, 134 62"
      stroke="#7F1D1D"
      strokeWidth="2.5"
      strokeLinecap="round"
      opacity="0.45"
    />

    {/* 先端のもこもこ白いポンポン */}
    <path
      d="M148 74 C153 69, 163 70, 167 76 C173 80, 173 90, 167 95 C164 102, 153 103, 147 98 C140 97, 136 89, 139 82 C140 76, 144 73, 148 74 Z"
      fill="url(#santaFurWhite)"
      stroke="#2E2824"
      strokeWidth="3.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <circle cx="151" cy="82" r="3" fill="#FFFFFF" opacity="0.9" />

    {/* 頭に沿うもこもこ白いファーのふち */}
    <path
      d="M18 90 C14 82, 20 73, 30 74 C36 68, 49 67, 56 72 C65 66, 79 66, 87 72 C96 67, 110 69, 115 76 C125 76, 131 85, 127 94 C124 102, 113 105, 105 101 C96 106, 82 106, 74 100 C64 106, 49 105, 42 99 C32 103, 20 99, 18 90 Z"
      fill="url(#santaFurWhite)"
      stroke="#2E2824"
      strokeWidth="3.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />

    {/* ファーのふんわりディテール線 */}
    <path
      d="M34 86 C39 83, 45 83, 49 86 M64 84 C70 81, 77 81, 82 84 M96 86 C102 84, 108 85, 112 88"
      stroke="#D6CEC2"
      strokeWidth="2.2"
      strokeLinecap="round"
    />
  </svg>
);

export const ChristmasBonusModal: React.FC<ChristmasBonusModalProps> = ({
  isOpen,
  pointsAmount,
  kenchikoImageUrl,
  onClaim,
  onClose,
  isPreview = false,
}) => {
  useEffect(() => {
    if (isOpen) {
      try {
        confetti({
          particleCount: 55,
          spread: 80,
          origin: { y: 0.55 },
          colors: ['#DC2626', '#16A34A', '#F59E0B', '#FEF3C7', '#FFFFFF'],
        });
      } catch {
        // ignore confetti error
      }
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const spinsCount = Math.floor(pointsAmount / GARAPON_COST);
  const rawKenchikoImg =
    kenchikoImageUrl ||
    loadLocalKenchikoImage() ||
    ASSET_PATHS.KIHON_NYAN_TRANSPARENT;
  const activeKenchikoImg = getAssetUrl(rawKenchikoImg);

  const handleClaim = (openGarapon: boolean) => {
    try {
      confetti({
        particleCount: 95,
        spread: 110,
        origin: { y: 0.5 },
        colors: ['#DC2626', '#16A34A', '#F59E0B', '#FDE047', '#FFFFFF'],
      });
    } catch {
      // ignore confetti error
    }
    onClaim(openGarapon);
  };

  return (
    <AnimatePresence>
      <div
        className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-[#1E1A18]/80 backdrop-blur-xs overflow-y-auto"
        onClick={onClose}
      >
        <motion.div
          initial={{ opacity: 0, scale: 0.9, y: 24 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.9 }}
          transition={{ type: 'spring', damping: 24, stiffness: 280 }}
          onClick={(e) => e.stopPropagation()}
          className="relative w-full max-w-md bg-[#FFFDF9] border-4 border-[#B91C1C] rounded-3xl p-5 sm:p-6 shadow-[8px_8px_0px_#2E2824] overflow-hidden text-center space-y-4 my-auto"
        >
          {/* Decorative festive top ribbon accent */}
          <div
            className="absolute top-0 left-0 right-0 h-2 bg-gradient-to-r from-[#B91C1C] via-[#15803D] to-[#B91C1C]"
            aria-hidden="true"
          />

          {/* Top-right close button */}
          <button
            type="button"
            onClick={onClose}
            className="absolute top-4 right-4 w-8 h-8 rounded-full bg-[#FAF8F4] hover:bg-[#EAE5D9] text-[#7A726A] hover:text-[#2E2824] border border-[#D5CEBF] flex items-center justify-center transition active:scale-95 cursor-pointer z-20"
            title="閉じる"
          >
            <X className="w-4 h-4" />
          </button>

          {isPreview && (
            <div className="inline-block px-3 py-1 rounded-full bg-[#FEF3C7] border border-[#F59E0B] text-[#92400E] text-[11px] font-black">
              🎄 プレビュー表示中（ポイントは加算されません）
            </div>
          )}

          {/* Header */}
          <div className="space-y-1.5 pt-1">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] text-xs font-black tracking-wide">
              <Snowflake className="w-3.5 h-3.5 text-[#DC2626]" />
              <span>MERRY CHRISTMAS</span>
              <Snowflake className="w-3.5 h-3.5 text-[#15803D]" />
            </div>

            <h2 className="text-2xl sm:text-3xl font-black font-handwriting text-[#2E2824] tracking-wide">
              メリークリスマス！🎄
            </h2>

            <p className="text-xs sm:text-sm font-handwriting text-[#5A524A] leading-relaxed">
              サンタ帽のけんちこから、クリスマスプレゼントが届いたよ🎁
            </p>
          </div>

          {/* Registered Kenchiko Illustration wearing Hand-Drawn Santa Hat */}
          <div className="relative pt-10 pb-3 px-4 rounded-2xl bg-gradient-to-b from-[#FEF2F2]/70 via-[#FFFDF9] to-[#F0FDF4]/70 border-2 border-[#E7DCCB] flex items-center justify-center overflow-visible">
            {/* Subtle decorative snowflakes */}
            <Snowflake className="w-4 h-4 text-[#DC2626]/25 absolute top-3 left-4 pointer-events-none" />
            <Snowflake className="w-5 h-5 text-[#15803D]/25 absolute top-5 right-5 pointer-events-none" />
            <Snowflake className="w-3.5 h-3.5 text-[#D97706]/30 absolute bottom-4 left-7 pointer-events-none" />

            <motion.div
              animate={{ y: [0, -4, 0] }}
              transition={{ repeat: Infinity, duration: 3, ease: 'easeInOut' }}
              className="relative inline-block overflow-visible"
            >
              {/* Tightly wrapped registered Kenchiko image so top=0 aligns directly with the top of Kenchiko's head */}
              <img
                src={activeKenchikoImg}
                alt="サンタ帽をかぶったけんちこ"
                referrerPolicy="no-referrer"
                onError={(e) => handleImageError(e, 'images/kihon-nyan-transparent.png')}
                className="block h-44 sm:h-48 w-auto max-w-[220px] object-contain filter drop-shadow-[0_6px_12px_rgba(46,40,36,0.16)] select-none pointer-events-none"
              />

              {/* Hand-drawn Santa Hat seated naturally on top of Kenchiko's head */}
              <HandDrawnSantaHat className="w-24 sm:w-28 h-auto absolute -top-9 sm:-top-10 left-1/2 -translate-x-[46%] -rotate-6 drop-shadow-[0_3px_4px_rgba(46,40,36,0.22)] pointer-events-none select-none z-10" />

              {/* Small festive present icon next to Kenchiko */}
              <div
                className="absolute -bottom-1 -right-4 w-11 h-11 rounded-2xl bg-[#FFFDF9] border-2 border-[#D97706] shadow-md flex items-center justify-center text-2xl rotate-6 pointer-events-none select-none z-10"
                aria-hidden="true"
              >
                🎁
              </div>
            </motion.div>
          </div>

          {/* Points Highlight Card */}
          <div className="p-4 bg-gradient-to-br from-[#FEF2F2] via-[#FFFDF7] to-[#F0FDF4] rounded-2xl border-2 border-[#D97706]/70 shadow-inner space-y-2">
            <div className="text-[11px] font-bold text-[#991B1B] flex items-center justify-center gap-1">
              <Sparkles className="w-3.5 h-3.5 text-[#D97706]" />
              <span>クリスマス特別ボーナス</span>
            </div>

            <div className="text-3xl sm:text-4xl font-black font-handwriting text-[#B91C1C] tracking-wider">
              +{pointsAmount.toLocaleString()} <span className="text-xl text-[#991B1B]">pt</span>
            </div>

            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/95 border border-[#BBF7D0] text-[11px] font-bold text-[#166534]">
              <Dices className="w-3.5 h-3.5 text-[#15803D]" />
              <span>ガラポン福引がたっぷり {spinsCount}回分 回せます！</span>
            </div>
          </div>

          <p className="text-[11px] text-[#7A726A]">
            ※1回限りお受け取りいただけます。
          </p>

          {/* Action Buttons */}
          <div className="space-y-2.5 pt-0.5">
            <button
              type="button"
              onClick={() => handleClaim(true)}
              className="w-full py-3.5 px-4 rounded-2xl bg-gradient-to-r from-[#DC2626] via-[#B91C1C] to-[#15803D] hover:from-[#B91C1C] hover:to-[#166534] text-white font-black text-sm sm:text-base shadow-[4px_4px_0px_#2E2824] transition active:translate-y-0.5 active:shadow-[1px_1px_0px_#2E2824] flex items-center justify-center gap-2 cursor-pointer"
            >
              <Gift className="w-5 h-5 text-amber-200" />
              <span>受け取ってガラポンを回す！</span>
            </button>

            <button
              type="button"
              onClick={() => handleClaim(false)}
              className="w-full py-2.5 px-4 rounded-xl bg-[#FAF8F4] hover:bg-[#EAE5D9] text-[#5A524A] hover:text-[#2E2824] font-bold text-xs border border-[#D5CEBF] transition cursor-pointer"
            >
              <span>{pointsAmount.toLocaleString()}pt を受け取る（あとで回す）</span>
            </button>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};

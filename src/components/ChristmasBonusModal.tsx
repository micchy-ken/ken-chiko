/**
 * ChristmasBonusModal.tsx
 *
 * クリスマス特別ボーナス（1,000ポイント・1回限り）の配布モーダル。
 * サンタ帽をかぶったけんちこがプレゼントをお届けする演出。
 */

import React, { useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Gift, Sparkles, Dices, X, Snowflake } from 'lucide-react';
import { GARAPON_COST } from '../types/rewards';
import confetti from '../utils/confetti';
import santaKenchikoImg from '../assets/images/santa_kenchiko_gift_1798067175151.jpg';

interface ChristmasBonusModalProps {
  isOpen: boolean;
  pointsAmount: number;
  onClaim: (andOpenGarapon: boolean) => void;
  onClose: () => void;
  isPreview?: boolean;
}

export const ChristmasBonusModal: React.FC<ChristmasBonusModalProps> = ({
  isOpen,
  pointsAmount,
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
              サンタ帽をかぶったけんちこから、クリスマスプレゼントが届いたよ🎁
            </p>
          </div>

          {/* Santa-Hat Kenchiko Illustration */}
          <div className="relative flex items-center justify-center">
            <motion.div
              animate={{ y: [0, -5, 0] }}
              transition={{ repeat: Infinity, duration: 3, ease: 'easeInOut' }}
              className="relative w-48 h-48 sm:w-52 sm:h-52 rounded-3xl overflow-hidden border-3 border-[#E7DCCB] bg-[#FFFDF9] shadow-md"
            >
              <img
                src={santaKenchikoImg}
                alt="サンタ帽をかぶってプレゼントを持つけんちこ"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover select-none pointer-events-none"
              />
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

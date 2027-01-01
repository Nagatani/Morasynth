import { useState } from 'react';
import type { Vowel } from 'morasynth';
import { Lock, Unlock, Volume2 } from 'lucide-react';

interface VowelPadProps {
  activeVowel: Vowel | null;
  onStartVowel: (vowel: Vowel) => void;
  onStopVowel: () => void;
}

const VOWEL_BUTTONS: Array<{ vowel: Vowel; kana: string; romaji: string }> = [
  { vowel: 'a', kana: 'あ', romaji: '/a/' },
  { vowel: 'i', kana: 'い', romaji: '/i/' },
  { vowel: 'u', kana: 'う', romaji: '/u/' },
  { vowel: 'e', kana: 'え', romaji: '/e/' },
  { vowel: 'o', kana: 'お', romaji: '/o/' },
];

export function VowelPad({
  activeVowel,
  onStartVowel,
  onStopVowel,
}: VowelPadProps) {
  const [holdMode, setHoldMode] = useState(false);

  const handlePress = (vowel: Vowel) => {
    if (holdMode && activeVowel === vowel) {
      onStopVowel();
    } else {
      onStartVowel(vowel);
    }
  };

  const handleRelease = () => {
    if (!holdMode) {
      onStopVowel();
    }
  };

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <Volume2 className="w-4 h-4 text-cyan-400" />
          <h2 className="text-sm font-semibold text-slate-200">
            母音テスト発声パッド
          </h2>
          <span className="text-xs text-slate-400 hidden sm:inline">
            押している間（またはホールド中）スライダーでリアルタイム調音
          </span>
        </div>
        <button
          type="button"
          onClick={() => {
            const next = !holdMode;
            setHoldMode(next);
            if (!next && activeVowel) onStopVowel();
          }}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium border transition cursor-pointer ${
            holdMode
              ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200'
              : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-750'
          }`}
        >
          {holdMode ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
          ホールド {holdMode ? 'ON' : 'OFF'}
        </button>
      </div>

      <div className="grid grid-cols-5 gap-2.5">
        {VOWEL_BUTTONS.map(({ vowel, kana, romaji }) => {
          const isPressed = activeVowel === vowel;
          return (
            <button
              key={vowel}
              type="button"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture?.(e.pointerId);
                handlePress(vowel);
              }}
              onPointerUp={handleRelease}
              onPointerCancel={handleRelease}
              onKeyDown={(e) => {
                if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
                  e.preventDefault();
                  handlePress(vowel);
                }
              }}
              onKeyUp={(e) => {
                if (e.key === ' ' || e.key === 'Enter') {
                  e.preventDefault();
                  handleRelease();
                }
              }}
              aria-pressed={isPressed}
              className={`flex flex-col items-center justify-center py-3 rounded-lg border select-none transition cursor-pointer ${
                isPressed
                  ? 'bg-cyan-500/25 border-cyan-400 text-cyan-100 shadow-[0_0_16px_rgba(34,211,238,0.35)] scale-[0.98]'
                  : 'bg-slate-800/80 border-slate-700/80 text-slate-200 hover:border-cyan-500/50 hover:bg-slate-800'
              }`}
            >
              <span className="text-xl font-bold leading-none">{kana}</span>
              <span className="text-[11px] font-mono text-slate-400 mt-1">{romaji}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

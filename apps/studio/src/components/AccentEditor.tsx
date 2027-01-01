import { useState } from 'react';
import type { AccentPhrase, UtterancePlan } from 'morasynth';
import { HelpCircle, Pause, VolumeX, Edit3, Check } from 'lucide-react';

interface AccentEditorProps {
  plan: UtterancePlan | null;
  activeMora: { phraseIndex: number; moraIndex: number } | null;
  onUpdatePlan: (updater: (plan: UtterancePlan) => UtterancePlan) => void;
}

export function AccentEditor({
  plan,
  activeMora,
  onUpdatePlan,
}: AccentEditorProps) {
  const [editingPhraseId, setEditingPhraseId] = useState<string | null>(null);
  const [draftReading, setDraftReading] = useState('');

  if (!plan || plan.accentPhrases.length === 0) {
    return (
      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 text-center text-sm text-slate-400">
        テキストを入力すると、アクセント句とモーラ列がここに表示されます。
      </section>
    );
  }

  const updatePhrase = (phraseIdx: number, updater: (p: AccentPhrase) => AccentPhrase) => {
    onUpdatePlan((prev) => ({
      ...prev,
      accentPhrases: prev.accentPhrases.map((p, idx) => (idx === phraseIdx ? updater(p) : p)),
    }));
  };

  const handleSetAccent = (phraseIdx: number, clickedMoraPos: number, currentAccent: number) => {
    // Clicking the current accent nucleus toggles it to 0 (heiban / flat)
    const nextAccent = currentAccent === clickedMoraPos ? 0 : clickedMoraPos;
    updatePhrase(phraseIdx, (p) => ({ ...p, accent: nextAccent }));
  };

  const handleToggleDevoice = (phraseIdx: number, moraIdx: number) => {
    updatePhrase(phraseIdx, (p) => ({
      ...p,
      moras: p.moras.map((m, i) => (i === moraIdx ? { ...m, devoiced: !m.devoiced } : m)),
    }));
  };

  const handleTogglePause = (phraseIdx: number) => {
    updatePhrase(phraseIdx, (p) => ({ ...p, pauseAfter: !p.pauseAfter }));
  };

  const handleToggleQuestion = () => {
    onUpdatePlan((prev) => {
      const nextQ = !prev.isInterrogative;
      const lastIdx = prev.accentPhrases.length - 1;
      return {
        ...prev,
        isInterrogative: nextQ,
        accentPhrases: prev.accentPhrases.map((p, i) =>
          i === lastIdx ? { ...p, isInterrogative: nextQ } : p
        ),
      };
    });
  };

  const commitReadingEdit = (phraseIdx: number) => {
    const cleaned = draftReading.trim();
    if (cleaned) {
      updatePhrase(phraseIdx, (p) => ({ ...p, reading: cleaned }));
    }
    setEditingPhraseId(null);
  };

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-200">
            読み・アクセントエディタ
          </h2>
          <p className="text-xs text-slate-400">
            H/Lバーをクリックでアクセント核（0型〜N型）を変更・下段アイコンで母音無声化を切替
          </p>
        </div>
        <button
          type="button"
          onClick={handleToggleQuestion}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium border transition cursor-pointer ${
            plan.isInterrogative
              ? 'bg-amber-500/20 border-amber-400/60 text-amber-200'
              : 'bg-slate-800 border-slate-700 text-slate-300 hover:border-slate-600'
          }`}
        >
          <HelpCircle className="w-3.5 h-3.5" />
          疑問調（文末上昇）{plan.isInterrogative ? 'ON' : 'OFF'}
        </button>
      </div>

      {plan.warnings.length > 0 && (
        <div className="mb-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 space-y-0.5">
          {plan.warnings.map((w, idx) => (
            <div key={idx}>⚠ {w.message}</div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-stretch gap-3">
        {plan.accentPhrases.map((phrase, pIdx) => {
          const isEditing = editingPhraseId === phrase.id;
          const isLast = pIdx === plan.accentPhrases.length - 1;

          return (
            <div key={phrase.id} className="flex items-center gap-2">
              <div className="rounded-lg border border-slate-700/80 bg-slate-950/75 p-2.5 flex flex-col gap-2 min-w-[110px]">
                {/* Phrase header: surface + reading edit + accent badge */}
                <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-xs font-semibold text-slate-200 truncate">
                      {phrase.surface}
                    </span>
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-cyan-300">
                      {phrase.accent === 0 ? '平板 0' : `${phrase.accent}型`}
                    </span>
                  </div>

                  {isEditing ? (
                    <div className="flex items-center gap-1">
                      <input
                        type="text"
                        value={draftReading}
                        onChange={(e) => setDraftReading(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitReadingEdit(pIdx);
                          if (e.key === 'Escape') setEditingPhraseId(null);
                        }}
                        className="w-24 px-1.5 py-0.5 text-xs bg-slate-900 border border-cyan-500 rounded text-slate-100 focus:outline-none"
                        aria-label="カタカナ読み編集"
                        autoFocus
                      />
                      <button
                        type="button"
                        onClick={() => commitReadingEdit(pIdx)}
                        className="p-0.5 text-cyan-300 hover:text-cyan-100 cursor-pointer"
                        title="読みを確定"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingPhraseId(phrase.id);
                        setDraftReading(phrase.reading);
                      }}
                      className="p-1 text-slate-400 hover:text-cyan-300 transition cursor-pointer"
                      title={`読みを編集 (${phrase.reading})`}
                    >
                      <Edit3 className="w-3 h-3" />
                    </button>
                  )}
                </div>

                {/* Mora column with H/L pitch step bars */}
                <div className="flex items-end gap-1">
                  {phrase.moras.map((mora, mIdx) => {
                    const pos = mIdx + 1;
                    const isNucleus = phrase.accent === pos;
                    const isSpeaking =
                      activeMora?.phraseIndex === pIdx && activeMora?.moraIndex === mIdx;

                    return (
                      <div
                        key={mIdx}
                        className={`flex flex-col items-center rounded-md px-1 py-1 transition ${
                          isSpeaking
                            ? 'bg-cyan-500/25 ring-1 ring-cyan-400'
                            : 'hover:bg-slate-800/70'
                        }`}
                      >
                        {/* H/L pitch step button */}
                        <button
                          type="button"
                          onClick={() => handleSetAccent(pIdx, pos, phrase.accent)}
                          title={`${mora.text}: クリックでアクセント核を${isNucleus ? '0型（平板）' : `${pos}型`}に変更 (${mora.f0Hz}Hz)`}
                          className="w-8 h-9 flex flex-col justify-between items-center py-0.5 cursor-pointer group"
                        >
                          <span
                            className={`w-full h-1.5 rounded-full transition ${
                              mora.pitchHigh
                                ? isNucleus
                                  ? 'bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.7)]'
                                  : 'bg-cyan-400'
                                : 'bg-transparent'
                            }`}
                          />
                          <span className="text-[9px] font-mono text-slate-500 group-hover:text-slate-300">
                            {isNucleus ? '↘' : mora.pitchHigh ? 'H' : 'L'}
                          </span>
                          <span
                            className={`w-full h-1.5 rounded-full transition ${
                              !mora.pitchHigh
                                ? isNucleus
                                  ? 'bg-rose-400'
                                  : 'bg-slate-500'
                                : 'bg-transparent'
                            }`}
                          />
                        </button>

                        {/* Mora kana label */}
                        <span
                          className={`text-sm font-medium mt-0.5 ${
                            isSpeaking
                              ? 'text-cyan-200 font-bold'
                              : mora.devoiced
                                ? 'text-slate-400 line-through decoration-amber-400/80'
                                : 'text-slate-100'
                          }`}
                        >
                          {mora.text}
                        </span>

                        {/* Devoicing toggle */}
                        <button
                          type="button"
                          onClick={() => handleToggleDevoice(pIdx, mIdx)}
                          title={`母音無声化: ${mora.devoiced ? 'ON（ささやき）' : 'OFF'}`}
                          className={`mt-1 p-0.5 rounded transition cursor-pointer ${
                            mora.devoiced
                              ? 'bg-amber-500/25 text-amber-300'
                              : 'text-slate-600 hover:text-slate-300'
                          }`}
                        >
                          <VolumeX className="w-3 h-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Inter-phrase pause toggle */}
              {!isLast && (
                <button
                  type="button"
                  onClick={() => handleTogglePause(pIdx)}
                  title={phrase.pauseAfter ? '句間ポーズ: ON (クリックでOFF)' : '句間ポーズ: OFF (クリックでON)'}
                  className={`h-8 px-1.5 rounded-md border text-[10px] flex flex-col items-center justify-center transition cursor-pointer ${
                    phrase.pauseAfter
                      ? 'bg-indigo-500/20 border-indigo-400/60 text-indigo-200'
                      : 'bg-slate-900 border-slate-800 text-slate-600 hover:text-slate-400'
                  }`}
                >
                  <Pause className="w-3 h-3" />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

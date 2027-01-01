import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Morasynth,
  VOICE_PRESETS,
  DEFAULT_VOWEL_FORMANTS,
  type DictState,
  type UtterancePlan,
  type VoiceParams,
  type VoicePresetId,
  type Vowel,
  type VowelFormantMap,
} from 'morasynth';
import {
  Play,
  Square,
  Repeat,
  Download,
  AudioWaveform,
  Database,
  Sparkles,
} from 'lucide-react';
import { VisualizerCanvas } from './components/VisualizerCanvas';
import { AccentEditor } from './components/AccentEditor';
import { VoicePanel } from './components/VoicePanel';
import { VowelPad } from './components/VowelPad';

const STORAGE_KEY = 'morasynth-studio-settings-v1';

const SAMPLE_SENTENCES = [
  '本日は晴天なり。',
  '2027年1月1日、あけましておめでとうございます！',
  '橋の端で箸を使う。',
  'これはテストですか？',
  'すもももももももものうち',
];

function loadSavedState(): {
  params: VoiceParams;
  presetId: VoicePresetId | 'custom';
  vowelFormants: VowelFormantMap;
} {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        params: { ...VOICE_PRESETS.female.params, ...(parsed.params ?? {}) },
        presetId: parsed.presetId ?? 'custom',
        vowelFormants: {
          a: { ...DEFAULT_VOWEL_FORMANTS.a, ...(parsed.vowelFormants?.a ?? {}) },
          i: { ...DEFAULT_VOWEL_FORMANTS.i, ...(parsed.vowelFormants?.i ?? {}) },
          u: { ...DEFAULT_VOWEL_FORMANTS.u, ...(parsed.vowelFormants?.u ?? {}) },
          e: { ...DEFAULT_VOWEL_FORMANTS.e, ...(parsed.vowelFormants?.e ?? {}) },
          o: { ...DEFAULT_VOWEL_FORMANTS.o, ...(parsed.vowelFormants?.o ?? {}) },
        },
      };
    }
  } catch {
    // Ignore storage parse failures
  }
  return {
    params: { ...VOICE_PRESETS.female.params },
    presetId: 'female',
    vowelFormants: structuredClone(DEFAULT_VOWEL_FORMANTS),
  };
}

export function App() {
  const initial = useRef(loadSavedState()).current;

  const [text, setText] = useState(SAMPLE_SENTENCES[2]);
  const [params, setParams] = useState<VoiceParams>(initial.params);
  const [activePresetId, setActivePresetId] = useState<VoicePresetId | 'custom'>(initial.presetId);
  const [vowelFormants, setVowelFormants] = useState<VowelFormantMap>(initial.vowelFormants);

  const [dictState, setDictState] = useState<DictState>('loading');
  const [dictProgress, setDictProgress] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [exportingWav, setExportingWav] = useState(false);
  const [plan, setPlan] = useState<UtterancePlan | null>(null);
  const [activeMora, setActiveMora] = useState<{ phraseIndex: number; moraIndex: number } | null>(null);
  const [activePadVowel, setActivePadVowel] = useState<Vowel | null>(null);

  const loopRef = useRef(loopEnabled);
  loopRef.current = loopEnabled;
  const planRef = useRef(plan);
  planRef.current = plan;

  // Create Morasynth instance once using ONLY the public 'morasynth' API
  const ttsRef = useRef<Morasynth | null>(null);
  if (!ttsRef.current) {
    ttsRef.current = new Morasynth({
      dictPath: `${import.meta.env.BASE_URL}dict/`,
      voice: initial.params,
      vowelFormants: initial.vowelFormants,
    });
  }
  const tts = ttsRef.current;

  // Load IPADIC dictionary & subscribe to Morasynth events
  useEffect(() => {
    const offState = tts.on('statechange', (status) => {
      setDictState(status.dictState);
      setIsPlaying(status.playbackState === 'playing');
    });

    const offMora = tts.on('mora', ({ phraseIndex, moraIndex }) => {
      setActiveMora({ phraseIndex, moraIndex });
    });

    const offEnd = tts.on('end', ({ completed }) => {
      setActiveMora(null);
      if (completed && loopRef.current && planRef.current) {
        setTimeout(() => {
          if (loopRef.current && planRef.current) {
            tts.speakPlan(planRef.current);
          }
        }, 180);
      }
    });

    tts
      .ready((pct) => setDictProgress(pct))
      .then(() => {
        setDictState('ready');
        setDictProgress(100);
      })
      .catch(() => {
        setDictState('error');
      });

    return () => {
      offState();
      offMora();
      offEnd();
    };
  }, [tts]);

  // Clean up audio resources on page unload / unmount
  useEffect(() => {
    return () => {
      tts.stop();
      tts.stopContinuousVowel();
    };
  }, [tts]);

  // Persist voice settings to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ params, presetId: activePresetId, vowelFormants })
      );
    } catch {
      // Ignore quota errors
    }
  }, [params, activePresetId, vowelFormants]);

  // Re-analyze when text or dictionary readiness changes
  useEffect(() => {
    if (!text.trim()) {
      setPlan(null);
      return;
    }
    setPlan(tts.analyze(text));
  }, [text, dictState, tts]);

  const handleParamChange = useCallback(
    <K extends keyof VoiceParams>(key: K, value: VoiceParams[K]) => {
      setActivePresetId('custom');
      setParams((prev) => {
        const next = { ...prev, [key]: value };
        tts.updateVoiceParams(next);
        return next;
      });
      setPlan((prev) => (prev ? tts.recomputeProsody(prev, { [key]: value }) : prev));
    },
    [tts]
  );

  const handleSelectPreset = useCallback(
    (id: VoicePresetId) => {
      const preset = VOICE_PRESETS[id];
      setActivePresetId(id);
      setParams({ ...preset.params });
      tts.setVoiceParams(preset);
      setPlan((prev) => (prev ? tts.recomputeProsody(prev, preset.params) : prev));
    },
    [tts]
  );

  const handleChangeVowelFormant = useCallback(
    (vowel: Vowel, key: 'f1' | 'f2' | 'f3', value: number) => {
      setVowelFormants((prev) => {
        const next: VowelFormantMap = {
          ...prev,
          [vowel]: { ...prev[vowel], [key]: value },
        };
        tts.setVowelFormants(vowel, { [key]: value });
        return next;
      });
    },
    [tts]
  );

  const handleResetVowelFormants = useCallback(() => {
    tts.resetVowelFormants();
    setVowelFormants(structuredClone(DEFAULT_VOWEL_FORMANTS));
  }, [tts]);

  const handleImportConfig = useCallback(
    (importedParams: Partial<VoiceParams>, importedVowels?: Partial<VowelFormantMap>) => {
      setActivePresetId('custom');
      tts.setVoiceParams(importedParams);
      setParams(tts.getVoiceParams());
      if (importedVowels) {
        tts.setVowelFormants(importedVowels);
        setVowelFormants(tts.getVowelFormants());
      }
      setPlan((prev) => (prev ? tts.recomputeProsody(prev) : prev));
    },
    [tts]
  );

  const handleUpdatePlan = useCallback(
    (updater: (current: UtterancePlan) => UtterancePlan) => {
      setPlan((prev) => {
        if (!prev) return prev;
        const edited = updater(prev);
        return tts.recomputeProsody(edited);
      });
    },
    [tts]
  );

  const handlePlay = async () => {
    await tts.resume();
    if (plan) {
      tts.speakPlan(plan);
    } else if (text.trim()) {
      tts.speak(text);
    }
  };

  const handleStop = () => {
    setLoopEnabled(false);
    tts.stop();
  };

  const handleDownloadWav = async () => {
    if (!plan && !text.trim()) return;
    setExportingWav(true);
    try {
      const blob = await tts.synthesizeToWav(plan ?? text);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'morasynth-output.wav';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } finally {
      setExportingWav(false);
    }
  };

  const handleStartPadVowel = (vowel: Vowel) => {
    setActivePadVowel(vowel);
    tts.startContinuousVowel(vowel);
  };

  const handleStopPadVowel = () => {
    setActivePadVowel(null);
    tts.stopContinuousVowel();
  };

  // Highlight vowel currently being spoken or pressed on pad for F1-F3 markers
  const speakingVowel: Vowel | null =
    activePadVowel ??
    (activeMora && plan
      ? (() => {
          const v = plan.accentPhrases[activeMora.phraseIndex]?.moras[activeMora.moraIndex]?.vowel;
          return v === 'a' || v === 'i' || v === 'u' || v === 'e' || v === 'o' ? v : null;
        })()
      : null);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Header */}
      <header className="border-b border-slate-800/80 bg-slate-950/90 backdrop-blur sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-cyan-500 to-blue-600 flex items-center justify-center shadow-lg shadow-cyan-500/20">
              <AudioWaveform className="w-5 h-5 text-white" />
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-white leading-tight">
                Morasynth Studio
              </h1>
              <p className="text-[11px] text-slate-400">
                Web Audio API Formant Synthesis Japanese TTS
              </p>
            </div>
          </div>

          {/* Dictionary Load Status Indicator */}
          <div className="flex items-center gap-2.5 px-3 py-1.5 rounded-full border border-slate-800 bg-slate-900/90 text-xs">
            <Database
              className={`w-3.5 h-3.5 ${
                dictState === 'ready'
                  ? 'text-emerald-400'
                  : dictState === 'error'
                    ? 'text-amber-400'
                    : 'text-cyan-400 animate-pulse'
              }`}
            />
            {dictState === 'ready' && (
              <span className="text-emerald-300 font-medium">IPADIC 辞書ロード完了</span>
            )}
            {dictState === 'loading' && (
              <div className="flex items-center gap-2">
                <span className="text-cyan-200">辞書ロード中 {dictProgress}%</span>
                <div className="w-20 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-cyan-400 transition-all duration-150"
                    style={{ width: `${dictProgress}%` }}
                  />
                </div>
              </div>
            )}
            {dictState === 'error' && (
              <span className="text-amber-300">辞書未ロード（かなフォールバック動作可）</span>
            )}
            {dictState === 'idle' && (
              <span className="text-slate-400">かなモード</span>
            )}
          </div>
        </div>
      </header>

      {/* Main Studio Grid */}
      <main className="max-w-7xl w-full mx-auto px-4 py-5 grid grid-cols-1 lg:grid-cols-12 gap-5 flex-1">
        {/* Left / Center Column (8 cols) */}
        <div className="lg:col-span-8 flex flex-col gap-4">
          {/* Real-time Oscilloscope + Spectrum Visualizer */}
          <VisualizerCanvas
            tts={tts}
            activeVowel={speakingVowel}
            formantShift={params.formantShift}
            vowelFormants={vowelFormants}
            isActive={isPlaying || activePadVowel !== null}
          />

          {/* Text Input & Transport Controls */}
          <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="tts-input" className="text-sm font-semibold text-slate-200">
                テキスト入力
              </label>
              <div className="flex items-center gap-1.5 text-xs text-slate-400">
                <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
                <span>サンプル例文:</span>
              </div>
            </div>

            {/* Sample Sentence Pills */}
            <div className="flex flex-wrap gap-1.5">
              {SAMPLE_SENTENCES.map((sample) => (
                <button
                  key={sample}
                  type="button"
                  onClick={() => setText(sample)}
                  className={`px-2.5 py-1 rounded-full text-xs border transition cursor-pointer ${
                    text === sample
                      ? 'bg-cyan-500/20 border-cyan-400/70 text-cyan-100'
                      : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-600'
                  }`}
                >
                  {sample}
                </button>
              ))}
            </div>

            <textarea
              id="tts-input"
              rows={3}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="日本語テキストを入力してください（漢字・数字・英単語・ひらがな対応）"
              className="w-full rounded-lg border border-slate-700/80 bg-slate-950 px-3.5 py-2.5 text-base text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400 resize-y"
            />

            {/* Transport Buttons */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handlePlay}
                  disabled={!text.trim()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-slate-950 font-semibold text-sm shadow-md shadow-cyan-500/20 transition cursor-pointer"
                >
                  <Play className="w-4 h-4 fill-current" />
                  再生
                </button>

                <button
                  type="button"
                  onClick={handleStop}
                  disabled={!isPlaying}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700 text-slate-200 text-sm font-medium transition cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  停止
                </button>

                <button
                  type="button"
                  onClick={() => setLoopEnabled((v) => !v)}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-sm font-medium transition cursor-pointer ${
                    loopEnabled
                      ? 'bg-indigo-500/25 border-indigo-400/70 text-indigo-200'
                      : 'bg-slate-800/80 border-slate-700 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  <Repeat className="w-4 h-4" />
                  ループ
                </button>
              </div>

              <button
                type="button"
                onClick={handleDownloadWav}
                disabled={exportingWav || !text.trim()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-40 border border-emerald-500/50 text-emerald-200 text-sm font-medium transition cursor-pointer"
              >
                <Download className="w-4 h-4" />
                {exportingWav ? 'WAV生成中...' : 'WAVダウンロード'}
              </button>
            </div>
          </section>

          {/* Interactive Reading & Accent Editor */}
          <AccentEditor
            plan={plan}
            activeMora={activeMora}
            onUpdatePlan={handleUpdatePlan}
          />

          {/* Continuous Vowel Test Pad */}
          <VowelPad
            activeVowel={activePadVowel}
            onStartVowel={handleStartPadVowel}
            onStopVowel={handleStopPadVowel}
          />
        </div>

        {/* Right Column: Voice & Formant Controls (4 cols) */}
        <div className="lg:col-span-4">
          <VoicePanel
            params={params}
            activePresetId={activePresetId}
            vowelFormants={vowelFormants}
            onChangeParam={handleParamChange}
            onSelectPreset={handleSelectPreset}
            onChangeVowelFormant={handleChangeVowelFormant}
            onResetVowelFormants={handleResetVowelFormants}
            onImportConfig={handleImportConfig}
          />
        </div>
      </main>
    </div>
  );
}

export default App;

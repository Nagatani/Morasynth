import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Morasynth,
  VOICE_PRESETS,
  DEFAULT_VOWEL_FORMANTS,
  type DictState,
  type SynthesisMode,
  type UtterancePlan,
  type VoiceParams,
  type VoicePresetId,
  type Vowel,
  type VowelFormantMap,
} from 'morasynth';
import {
  Badge,
  Button,
  Card,
  DatabaseIcon,
  DownloadIcon,
  Heading,
  Icon,
  IconButton,
  Link,
  MusicIcon,
  PlayIcon,
  ProgressBar,
  RepeatIcon,
  Select,
  Slider,
  SparklesIcon,
  StopIcon,
  Switch,
  Text,
  Textarea,
  Volume2Icon,
  VolumeXIcon,
  useLetforge,
  useToast,
} from './letforge';
import { VisualizerCanvas } from './components/VisualizerCanvas';
import { AccentEditor } from './components/AccentEditor';
import { VoicePanel } from './components/VoicePanel';
import { VowelPad } from './components/VowelPad';

const STORAGE_KEY = 'morasynth-studio-settings-v1';

const SAMPLE_SENTENCES: Array<{ label: string; text: string }> = [
  { label: '定番・明瞭度', text: '本日は晴天なり。' },
  { label: '同音異義語アクセント', text: '橋の端で箸を使う。' },
  { label: '藤崎F0・複合名詞', text: '東京駅の新幹線ホームで、青い空を見上げました。' },
  { label: '疑問調・無声化', text: 'これはテストですか？昨日は本当に楽しかったですね。' },
  { label: '母音無声化', text: '北風が吹いてきました。明日は少し涼しくなります。' },
  { label: '撥音「ん」調音点同化', text: '散歩の途中で、案内板を見ながら新聞と音楽を楽しみました。' },
  { label: 'は行異音 (はひふへほ)', text: '春の光が降り注ぐ部屋で、ほっと一息つきました。' },
  { label: 'か行・が行バースト差', text: '柿と木苺と栗とケーキと珈琲を、きれいに並べました。' },
  { label: '促音「っ」・摩擦延長', text: 'しっかり走って、さっさと出発しましょう。' },
  { label: 'ら行弾き音・早口', text: 'すもももももももものうち、隣の客はよく柿食う客だ。' },
  { label: '鼻音・母音鼻音化', text: 'みんなでおいしいラーメンとあんぱんを食べました。' },
  { label: '日付・挨拶', text: '2027年1月1日、あけましておめでとうございます！' },
  { label: '数字・時刻・英単語', text: '3時15分に、Web APIとAIで1,500円の注文を100%完了しました。' },
  {
    label: 'ニュース長文・息継ぎ',
    text: 'おはようございます。今日の東京は朝からよく晴れ、最高気温は二十二度の予想です。お出かけ日和になるでしょう。',
  },
];

const SYNTHESIS_MODE_OPTIONS: Array<{
  value: SynthesisMode;
  label: string;
  description: string;
}> = [
  {
    value: 'hnm',
    label: 'HNM: 帯域制限倍音加算＋マルチバンド非周期ノイズ（推奨）',
    description: 'エイリアシングゼロの48倍音加算＋WORLD式BAP＋ステレオ初期反射',
  },
  {
    value: 'allpole',
    label: 'A: 真の全極共振器＋LF声門音源＋3帯域ノイズ',
    description: '2×オーバーサンプリングLF声門波＋5段全極カスケード＋梨状陥凹ノッチ',
  },
  {
    value: 'landmark',
    label: 'B: 母音基底＋音響ランドマーク重畳',
    description: '滑らかな母音背景に鋭い破裂・鼻音急開放・弾き音を重畳',
  },
  {
    value: 'ddsp',
    label: 'C: 軽量ニューラル軌道制御 (DDSP)',
    description: '文脈ゲート付きRNN軌道予測＋全極DSP合成器',
  },
  {
    value: 'template',
    label: 'D: 実測音声学 CV テンプレート',
    description: '東京日本語の5点非線形CV遷移＋帯域非周期性曲線',
  },
  {
    value: 'articulatory',
    label: '調音合成 (Kelly-Lochbaum 声道管)',
    description: 'AudioWorklet 22段口腔＋12段鼻腔の1D物理散乱モデル',
  },
  {
    value: 'formant',
    label: '標準フォルマント合成 (Web Audio Biquad)',
    description: '標準 BiquadFilterNode 構成の並列・直列ハイブリッドフォルマント合成',
  },
];

const VALID_MODES = new Set<SynthesisMode>([
  'hnm',
  'formant',
  'articulatory',
  'allpole',
  'landmark',
  'ddsp',
  'template',
]);

function loadSavedState(): {
  params: VoiceParams;
  presetId: VoicePresetId | 'custom';
  vowelFormants: VowelFormantMap;
  synthesisMode: SynthesisMode;
} {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        params: { ...VOICE_PRESETS.female.params, ...(parsed.params ?? {}) },
        presetId: parsed.presetId ?? 'custom',
        synthesisMode: VALID_MODES.has(parsed.synthesisMode) ? parsed.synthesisMode : 'hnm',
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
    synthesisMode: 'hnm',
    vowelFormants: structuredClone(DEFAULT_VOWEL_FORMANTS),
  };
}

export function App() {
  const initial = useRef(loadSavedState()).current;
  const { mode, update: updateTheme } = useLetforge();
  const { toast } = useToast();

  const [text, setText] = useState(SAMPLE_SENTENCES[2].text);
  const [params, setParams] = useState<VoiceParams>(initial.params);
  const [outputVolume, setOutputVolume] = useState<number>(initial.params.volume);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [activePresetId, setActivePresetId] = useState<VoicePresetId | 'custom'>(initial.presetId);
  const [vowelFormants, setVowelFormants] = useState<VowelFormantMap>(initial.vowelFormants);
  const [synthesisMode, setSynthesisMode] = useState<SynthesisMode>(initial.synthesisMode);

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

  // Create Morasynth instance using ONLY the public 'morasynth' API
  const ttsRef = useRef<Morasynth | null>(null);
  if (!ttsRef.current) {
    ttsRef.current = new Morasynth({
      dictPath: `${import.meta.env.BASE_URL}dict/`,
      voice: initial.params,
      vowelFormants: initial.vowelFormants,
      synthesisMode: initial.synthesisMode,
    });
  }
  const tts = ttsRef.current;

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

  useEffect(() => {
    return () => {
      tts.stop();
      tts.stopContinuousVowel();
    };
  }, [tts]);

  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ params, presetId: activePresetId, vowelFormants, synthesisMode })
      );
    } catch {
      // Ignore quota errors
    }
  }, [params, activePresetId, vowelFormants, synthesisMode]);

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
      const effectiveVol = isMuted ? 0 : outputVolume;
      const nextParams = { ...preset.params, volume: effectiveVol };
      setActivePresetId(id);
      setParams(nextParams);
      tts.setVoiceParams(nextParams);
      setPlan((prev) => (prev ? tts.recomputeProsody(prev, nextParams) : prev));
    },
    [tts, isMuted, outputVolume]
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

  const handleChangeOutputVolume = useCallback(
    (vol: number) => {
      const clamped = Math.max(0, Math.min(1, vol));
      setOutputVolume(clamped);
      if (clamped > 0 && isMuted) setIsMuted(false);
      setParams((prev) => {
        const next = { ...prev, volume: clamped };
        tts.updateVoiceParams({ volume: clamped });
        return next;
      });
    },
    [tts, isMuted]
  );

  const handleToggleMute = useCallback(() => {
    setIsMuted((prevMuted) => {
      const nextMuted = !prevMuted;
      const appliedVol = nextMuted ? 0 : outputVolume;
      setParams((prev) => ({ ...prev, volume: appliedVol }));
      tts.updateVoiceParams({ volume: appliedVol });
      return nextMuted;
    });
  }, [tts, outputVolume]);

  const handleImportConfig = useCallback(
    (importedParams: Partial<VoiceParams>, importedVowels?: Partial<VowelFormantMap>) => {
      const effectiveVol = isMuted ? 0 : outputVolume;
      setActivePresetId('custom');
      tts.setVoiceParams({ ...importedParams, volume: effectiveVol });
      setParams(tts.getVoiceParams());
      if (importedVowels) {
        tts.setVowelFormants(importedVowels);
        setVowelFormants(tts.getVowelFormants());
      }
      setPlan((prev) => (prev ? tts.recomputeProsody(prev) : prev));
    },
    [tts, isMuted, outputVolume]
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

  const handleSelectSynthesisMode = useCallback(
    (next: SynthesisMode) => {
      setSynthesisMode(next);
      tts.setSynthesisMode(next);
      const meta = SYNTHESIS_MODE_OPTIONS.find((o) => o.value === next);
      toast({
        variant: 'info',
        title: `合成エンジンを「${meta?.label ?? next}」に切り替えました`,
      });
    },
    [tts, toast]
  );

  const handlePlay = async () => {
    await tts.resume();
    if (plan) {
      await tts.speakPlan(plan);
    } else if (text.trim()) {
      await tts.speak(text);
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
      toast({ variant: 'success', title: 'WAVファイルを書き出しました' });
    } catch {
      toast({ variant: 'danger', title: 'WAV書き出しに失敗しました' });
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

  const speakingVowel: Vowel | null =
    activePadVowel ??
    (activeMora && plan
      ? (() => {
          const v = plan.accentPhrases[activeMora.phraseIndex]?.moras[activeMora.moraIndex]?.vowel;
          return v === 'a' || v === 'i' || v === 'u' || v === 'e' || v === 'o' ? v : null;
        })()
      : null);

  return (
    <div className="studio-shell">
      <header className="studio-header">
        <div className="studio-header-inner">
          <div className="studio-brand">
            <span className="studio-brand-mark" aria-hidden="true">
              <Icon of={MusicIcon} size={18} />
            </span>
            <div>
              <Heading level={1} size="lg">
                Morasynth Studio
              </Heading>
              <Text size="xs" tone="muted">
                Web Audio API Formant Synthesis Japanese TTS
              </Text>
            </div>
          </div>

          <div className="studio-header-tools">
            {dictState === 'ready' && (
              <Badge variant="success" dot>
                <Icon of={DatabaseIcon} size={13} />
                IPADIC 辞書ロード完了
              </Badge>
            )}
            {dictState === 'loading' && (
              <div className="studio-dict-progress">
                <ProgressBar
                  size="sm"
                  label="IPADIC ロード中"
                  value={dictProgress}
                  showValue
                />
              </div>
            )}
            {dictState === 'error' && (
              <Badge variant="warning" dot>
                辞書未ロード（かなフォールバック）
              </Badge>
            )}
            {dictState === 'idle' && <Badge variant="neutral">かなモード</Badge>}

            <Link href={`${import.meta.env.BASE_URL}guide/`} variant="quiet">
              ライブラリ導入ガイド
            </Link>
            <Link
              href="https://github.com/Nagatani/Morasynth/blob/main/docs/BEGINNERS_GUIDE_TO_SPEECH_SYNTHESIS.md"
              variant="quiet"
              external
            >
              仕組みの図解
            </Link>

            <Switch
              size="sm"
              label="ダーク"
              checked={mode === 'dark'}
              onCheckedChange={(checked) => updateTheme({ mode: checked ? 'dark' : 'light' })}
            />
          </div>
        </div>
      </header>

      <main className="studio-main">
        <div className="studio-column">
          <VisualizerCanvas
            tts={tts}
            activeVowel={speakingVowel}
            formantShift={params.formantShift}
            vowelFormants={vowelFormants}
            isActive={isPlaying || activePadVowel !== null}
          />

          <Card size="sm" variant="outline">
            <div className="studio-volume-bar">
              <IconButton
                size="sm"
                variant="outline"
                pressed={isMuted}
                label={isMuted ? 'ミュート解除' : 'ミュート'}
                icon={<Icon of={isMuted ? VolumeXIcon : Volume2Icon} />}
                onClick={handleToggleMute}
              />
              <div className="studio-volume-slider">
                <Slider
                  size="sm"
                  label="出力音量（プリセット切替時も維持）"
                  value={isMuted ? 0 : outputVolume}
                  min={0}
                  max={1}
                  step={0.01}
                  resetValue={0.85}
                  formatValue={(v) => (isMuted ? 'ミュート' : `${Math.round(v * 100)}%`)}
                  onValueChange={handleChangeOutputVolume}
                />
              </div>
            </div>
          </Card>

          <Card
            title="テキスト入力"
            action={
              <Badge variant={synthesisMode === 'formant' ? 'neutral' : 'info'} size="sm">
                {SYNTHESIS_MODE_OPTIONS.find((o) => o.value === synthesisMode)?.label ?? synthesisMode}
              </Badge>
            }
            headingLevel={2}
          >
            <div className="studio-stack">
              <Select
                label="合成エンジン（7方式の聴き比べ）"
                size="sm"
                options={SYNTHESIS_MODE_OPTIONS}
                value={synthesisMode}
                onValueChange={(v) => handleSelectSynthesisMode(v as SynthesisMode)}
              />

              <div className="studio-row">
                <Icon of={SparklesIcon} size={14} />
                <Text as="span" size="xs" tone="muted">
                  サンプル例文
                </Text>
              </div>
              <div className="studio-sample-list">
                {SAMPLE_SENTENCES.map((sample) => (
                  <Button
                    key={sample.label}
                    size="sm"
                    variant={text === sample.text ? 'secondary' : 'outline'}
                    className="studio-sample-btn"
                    title={sample.text}
                    onClick={() => setText(sample.text)}
                  >
                    {sample.label}
                  </Button>
                ))}
              </div>

              <Textarea
                label="読み上げテキスト"
                minRows={3}
                value={text}
                onValueChange={setText}
                placeholder="日本語テキストを入力してください（漢字・数字・英単語・ひらがな対応）"
              />

              <div className="studio-row-between">
                <div className="studio-row">
                  <Button
                    variant="primary"
                    leadingIcon={<Icon of={PlayIcon} />}
                    disabled={!text.trim()}
                    onClick={handlePlay}
                  >
                    再生
                  </Button>
                  <Button
                    variant="outline"
                    leadingIcon={<Icon of={StopIcon} />}
                    disabled={!isPlaying}
                    onClick={handleStop}
                  >
                    停止
                  </Button>
                  <Button
                    variant="outline"
                    pressed={loopEnabled}
                    leadingIcon={<Icon of={RepeatIcon} />}
                    onClick={() => setLoopEnabled((v) => !v)}
                  >
                    ループ
                  </Button>
                </div>

                <Button
                  variant="outline"
                  loading={exportingWav}
                  leadingIcon={<Icon of={DownloadIcon} />}
                  disabled={!text.trim()}
                  onClick={handleDownloadWav}
                >
                  WAVダウンロード
                </Button>
              </div>
            </div>
          </Card>

          <AccentEditor
            plan={plan}
            activeMora={activeMora}
            onUpdatePlan={handleUpdatePlan}
          />

          <VowelPad
            activeVowel={activePadVowel}
            onStartVowel={handleStartPadVowel}
            onStopVowel={handleStopPadVowel}
          />
        </div>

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
      </main>

      <footer className="studio-footer">
        <div className="studio-footer-inner">
          <Text as="span" size="xs" tone="muted">
            Morasynth Studio — Pure Web Audio API Japanese TTS
          </Text>
          <nav className="studio-footer-links" aria-label="関連ドキュメント・リポジトリ">
            <Link href={`${import.meta.env.BASE_URL}guide/`} variant="quiet">
              ライブラリ導入ガイド・単体サンプル
            </Link>
            <Text as="span" size="xs" tone="muted" aria-hidden="true">
              /
            </Text>
            <Link
              href="https://github.com/Nagatani/Morasynth/blob/main/docs/BEGINNERS_GUIDE_TO_SPEECH_SYNTHESIS.md"
              variant="quiet"
              external
            >
              図解：はじめての音声合成
            </Link>
            <Text as="span" size="xs" tone="muted" aria-hidden="true">
              /
            </Text>
            <Link
              href="https://github.com/Nagatani/Morasynth/blob/main/docs/ARCHITECTURE_AND_DSP.md"
              variant="quiet"
              external
            >
              DSP 技術解説
            </Link>
            <Text as="span" size="xs" tone="muted" aria-hidden="true">
              /
            </Text>
            <Link
              href="https://github.com/Nagatani/Morasynth"
              variant="quiet"
              external
            >
              GitHub: Nagatani/Morasynth
            </Link>
            <Text as="span" size="xs" tone="muted" aria-hidden="true">
              /
            </Text>
            <Link
              href="https://github.com/Nagatani/Letforge"
              variant="quiet"
              external
            >
              UI: Nagatani/Letforge
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}

export default App;

import { useRef, useState } from 'react';
import {
  VOICE_PRESETS,
  DEFAULT_VOWEL_FORMANTS,
  type VoiceParams,
  type VoicePresetId,
  type Vowel,
  type VowelFormantMap,
} from 'morasynth';
import { SynthSlider } from './SynthSlider';
import { Download, Upload, RotateCcw, Sliders } from 'lucide-react';

interface VoicePanelProps {
  params: VoiceParams;
  activePresetId: VoicePresetId | 'custom';
  vowelFormants: VowelFormantMap;
  onChangeParam: <K extends keyof VoiceParams>(key: K, value: VoiceParams[K]) => void;
  onSelectPreset: (id: VoicePresetId) => void;
  onChangeVowelFormant: (vowel: Vowel, key: 'f1' | 'f2' | 'f3', value: number) => void;
  onResetVowelFormants: () => void;
  onImportConfig: (params: Partial<VoiceParams>, vowelFormants?: Partial<VowelFormantMap>) => void;
}

type TabId = 'basic' | 'quality' | 'formants';

const VOWEL_LABELS: Record<Vowel, string> = {
  a: 'あ /a/',
  i: 'い /i/',
  u: 'う /u/',
  e: 'え /e/',
  o: 'お /o/',
};

export function VoicePanel({
  params,
  activePresetId,
  vowelFormants,
  onChangeParam,
  onSelectPreset,
  onChangeVowelFormant,
  onResetVowelFormants,
  onImportConfig,
}: VoicePanelProps) {
  const [tab, setTab] = useState<TabId>('basic');
  const [selectedVowel, setSelectedVowel] = useState<Vowel>('a');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleExportJson = () => {
    const payload = {
      version: 1,
      params,
      vowelFormants,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `morasynth-voice-${activePresetId}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') {
        const importedParams = parsed.params ?? parsed;
        onImportConfig(importedParams, parsed.vowelFormants);
      }
    } catch {
      // Ignore malformed JSON
    }
  };

  return (
    <aside className="rounded-xl border border-slate-800 bg-slate-900/75 p-4 flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Sliders className="w-4 h-4 text-cyan-400" />
          <h2 className="text-sm font-semibold text-slate-200">声質・フォルマント調整</h2>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleExportJson}
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs bg-slate-800 border border-slate-700 text-slate-300 hover:text-cyan-200 cursor-pointer"
            title="現在の設定をJSONエクスポート"
          >
            <Download className="w-3 h-3" />
            JSON
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs bg-slate-800 border border-slate-700 text-slate-300 hover:text-cyan-200 cursor-pointer"
            title="JSON設定をインポート"
          >
            <Upload className="w-3 h-3" />
            読込
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleImportFile(file);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {/* 7 Voice Presets */}
      <div>
        <div className="text-xs text-slate-400 mb-2">プリセット（7種）</div>
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-2 gap-1.5">
          {Object.values(VOICE_PRESETS).map((preset) => {
            const active = activePresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onSelectPreset(preset.id)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-medium text-left border transition cursor-pointer ${
                  active
                    ? 'bg-cyan-500/20 border-cyan-400/70 text-cyan-100'
                    : 'bg-slate-950/60 border-slate-800 text-slate-300 hover:border-slate-700'
                }`}
              >
                {preset.nameJa}
              </button>
            );
          })}
        </div>
      </div>

      {/* Tabs */}
      <div className="grid grid-cols-3 rounded-lg bg-slate-950 p-1 border border-slate-800 text-xs">
        {(
          [
            ['basic', '基本'],
            ['quality', '声質'],
            ['formants', '母音F1-F3'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`py-1.5 rounded-md font-medium transition cursor-pointer ${
              tab === id
                ? 'bg-slate-800 text-cyan-300 shadow'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Tab Content */}
      {tab === 'basic' && (
        <div className="flex flex-col gap-3">
          <SynthSlider
            label="ピッチ (F0)"
            value={params.pitch}
            min={60}
            max={400}
            step={1}
            unit=" Hz"
            defaultValue={VOICE_PRESETS.female.params.pitch}
            onChange={(v) => onChangeParam('pitch', v)}
          />
          <SynthSlider
            label="フォルマントシフト (声道長)"
            value={params.formantShift}
            min={0.6}
            max={1.6}
            step={0.01}
            formatValue={(v) => `${v.toFixed(2)}x`}
            defaultValue={1.0}
            onChange={(v) => onChangeParam('formantShift', v)}
          />
          <SynthSlider
            label="話速"
            value={params.speed}
            min={0.5}
            max={2.0}
            step={0.02}
            formatValue={(v) => `${v.toFixed(2)}x`}
            defaultValue={1.0}
            onChange={(v) => onChangeParam('speed', v)}
          />
          <SynthSlider
            label="抑揚の強さ"
            value={params.intonation}
            min={0}
            max={150}
            step={1}
            unit="%"
            defaultValue={100}
            onChange={(v) => onChangeParam('intonation', v)}
          />
          <SynthSlider
            label="ポーズ長"
            value={params.pauseScale}
            min={0.2}
            max={3.0}
            step={0.05}
            formatValue={(v) => `${v.toFixed(2)}x`}
            defaultValue={1.0}
            onChange={(v) => onChangeParam('pauseScale', v)}
          />
          <SynthSlider
            label="マスター音量"
            value={params.volume}
            min={0}
            max={1}
            step={0.01}
            formatValue={(v) => `${Math.round(v * 100)}%`}
            defaultValue={0.85}
            onChange={(v) => onChangeParam('volume', v)}
          />
        </div>
      )}

      {tab === 'quality' && (
        <div className="flex flex-col gap-3">
          <SynthSlider
            label="声門波の明るさ (Spectral Tilt)"
            value={params.spectralTilt}
            min={0}
            max={1}
            step={0.01}
            formatValue={(v) => `${Math.round(v * 100)}%`}
            defaultValue={0.55}
            onChange={(v) => onChangeParam('spectralTilt', v)}
          />
          <SynthSlider
            label="息漏れ (Breathiness)"
            value={params.breathiness}
            min={0}
            max={1}
            step={0.01}
            formatValue={(v) => `${Math.round(v * 100)}%`}
            defaultValue={0.12}
            onChange={(v) => onChangeParam('breathiness', v)}
          />
          <SynthSlider
            label="ピッチ揺らぎ (Jitter)"
            value={params.jitter}
            min={0}
            max={1}
            step={0.01}
            formatValue={(v) => `${Math.round(v * 100)}%`}
            defaultValue={0.1}
            onChange={(v) => onChangeParam('jitter', v)}
          />
          <SynthSlider
            label="音量揺らぎ (Shimmer)"
            value={params.shimmer}
            min={0}
            max={1}
            step={0.01}
            formatValue={(v) => `${Math.round(v * 100)}%`}
            defaultValue={0.08}
            onChange={(v) => onChangeParam('shimmer', v)}
          />
          <SynthSlider
            label="ビブラート深さ"
            value={params.vibratoDepth}
            min={0}
            max={1}
            step={0.01}
            formatValue={(v) => `${Math.round(v * 100)}%`}
            defaultValue={0.06}
            onChange={(v) => onChangeParam('vibratoDepth', v)}
          />
          <SynthSlider
            label="ビブラート速さ"
            value={params.vibratoRate}
            min={1}
            max={10}
            step={0.1}
            formatValue={(v) => `${v.toFixed(1)} Hz`}
            defaultValue={5.2}
            onChange={(v) => onChangeParam('vibratoRate', v)}
          />
          <SynthSlider
            label="フォルマント鋭さ (Q値)"
            value={params.formantQ}
            min={0.5}
            max={2.5}
            step={0.05}
            formatValue={(v) => `${v.toFixed(2)}x`}
            defaultValue={1.0}
            onChange={(v) => onChangeParam('formantQ', v)}
          />
          <SynthSlider
            label="調音結合の滑らかさ"
            value={params.coarticulation}
            min={0}
            max={1}
            step={0.01}
            formatValue={(v) => `${Math.round(v * 100)}%`}
            defaultValue={0.55}
            onChange={(v) => onChangeParam('coarticulation', v)}
          />
        </div>
      )}

      {tab === 'formants' && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex gap-1">
              {(['a', 'i', 'u', 'e', 'o'] as Vowel[]).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setSelectedVowel(v)}
                  className={`px-2.5 py-1 rounded text-xs font-semibold border cursor-pointer ${
                    selectedVowel === v
                      ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                      : 'bg-slate-950 border-slate-800 text-slate-400'
                  }`}
                >
                  {VOWEL_LABELS[v].split(' ')[0]}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={onResetVowelFormants}
              className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs bg-slate-800 border border-slate-700 text-slate-300 hover:text-amber-200 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              初期化
            </button>
          </div>

          <div className="text-xs text-slate-400">
            母音 <span className="text-cyan-300 font-semibold">{VOWEL_LABELS[selectedVowel]}</span> の基準フォルマント周波数
          </div>

          <SynthSlider
            label="F1（開口度）"
            value={vowelFormants[selectedVowel].f1}
            min={180}
            max={1100}
            step={5}
            unit=" Hz"
            defaultValue={DEFAULT_VOWEL_FORMANTS[selectedVowel].f1}
            onChange={(val) => onChangeVowelFormant(selectedVowel, 'f1', val)}
          />
          <SynthSlider
            label="F2（舌の前後）"
            value={vowelFormants[selectedVowel].f2}
            min={600}
            max={2900}
            step={10}
            unit=" Hz"
            defaultValue={DEFAULT_VOWEL_FORMANTS[selectedVowel].f2}
            onChange={(val) => onChangeVowelFormant(selectedVowel, 'f2', val)}
          />
          <SynthSlider
            label="F3（唇・声色）"
            value={vowelFormants[selectedVowel].f3}
            min={1800}
            max={3600}
            step={10}
            unit=" Hz"
            defaultValue={DEFAULT_VOWEL_FORMANTS[selectedVowel].f3}
            onChange={(val) => onChangeVowelFormant(selectedVowel, 'f3', val)}
          />
        </div>
      )}
    </aside>
  );
}

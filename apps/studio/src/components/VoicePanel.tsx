import { useRef, useState } from 'react';
import {
  VOICE_PRESETS,
  DEFAULT_VOWEL_FORMANTS,
  type VoiceParams,
  type VoicePresetId,
  type Vowel,
  type VowelFormantMap,
} from 'morasynth';
import {
  Button,
  ButtonGroup,
  Card,
  Divider,
  DownloadIcon,
  Icon,
  RotateCcwIcon,
  SegmentedControl,
  Slider,
  SlidersIcon,
  Tabs,
  Text,
  UploadIcon,
  useToast,
} from '../letforge';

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

const VOWEL_OPTIONS: Array<{ value: Vowel; label: string }> = [
  { value: 'a', label: 'あ' },
  { value: 'i', label: 'い' },
  { value: 'u', label: 'う' },
  { value: 'e', label: 'え' },
  { value: 'o', label: 'お' },
];

const VOWEL_NAMES: Record<Vowel, string> = {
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
  const [selectedVowel, setSelectedVowel] = useState<Vowel>('a');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const { toast } = useToast();

  const handleExportJson = () => {
    const payload = { version: 1, params, vowelFormants };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `morasynth-voice-${activePresetId}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast({ variant: 'success', title: '声質設定をJSON出力しました' });
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') {
        const importedParams = parsed.params ?? parsed;
        onImportConfig(importedParams, parsed.vowelFormants);
        toast({ variant: 'success', title: '声質設定を読み込みました' });
      }
    } catch {
      toast({ variant: 'danger', title: 'JSONの読み込みに失敗しました' });
    }
  };

  const basicTab = (
    <div className="studio-stack">
      <Slider
        size="sm"
        label="ピッチ (F0)"
        value={params.pitch}
        min={60}
        max={400}
        step={1}
        resetValue={VOICE_PRESETS.female.params.pitch}
        formatValue={(v) => `${Math.round(v)} Hz`}
        onValueChange={(v) => onChangeParam('pitch', v)}
      />
      <Slider
        size="sm"
        label="フォルマントシフト (声道長)"
        value={params.formantShift}
        min={0.6}
        max={1.6}
        step={0.01}
        resetValue={1.0}
        formatValue={(v) => `${v.toFixed(2)}x`}
        onValueChange={(v) => onChangeParam('formantShift', v)}
      />
      <Slider
        size="sm"
        label="話速"
        value={params.speed}
        min={0.5}
        max={2.0}
        step={0.02}
        resetValue={1.0}
        formatValue={(v) => `${v.toFixed(2)}x`}
        onValueChange={(v) => onChangeParam('speed', v)}
      />
      <Slider
        size="sm"
        label="抑揚の強さ"
        value={params.intonation}
        min={0}
        max={150}
        step={1}
        resetValue={100}
        formatValue={(v) => `${Math.round(v)}%`}
        onValueChange={(v) => onChangeParam('intonation', v)}
      />
      <Slider
        size="sm"
        label="ポーズ長"
        value={params.pauseScale}
        min={0.2}
        max={3.0}
        step={0.05}
        resetValue={1.0}
        formatValue={(v) => `${v.toFixed(2)}x`}
        onValueChange={(v) => onChangeParam('pauseScale', v)}
      />
      <Slider
        size="sm"
        label="マスター音量"
        value={params.volume}
        min={0}
        max={1}
        step={0.01}
        resetValue={0.85}
        formatValue={(v) => `${Math.round(v * 100)}%`}
        onValueChange={(v) => onChangeParam('volume', v)}
      />
    </div>
  );

  const qualityTab = (
    <div className="studio-stack">
      <Slider
        size="sm"
        label="声門波の明るさ (Spectral Tilt)"
        value={params.spectralTilt}
        min={0}
        max={1}
        step={0.01}
        resetValue={0.55}
        formatValue={(v) => `${Math.round(v * 100)}%`}
        onValueChange={(v) => onChangeParam('spectralTilt', v)}
      />
      <Slider
        size="sm"
        label="息漏れ (Breathiness)"
        value={params.breathiness}
        min={0}
        max={1}
        step={0.01}
        resetValue={0.12}
        formatValue={(v) => `${Math.round(v * 100)}%`}
        onValueChange={(v) => onChangeParam('breathiness', v)}
      />
      <Slider
        size="sm"
        label="ピッチ揺らぎ (Jitter)"
        value={params.jitter}
        min={0}
        max={1}
        step={0.01}
        resetValue={0.1}
        formatValue={(v) => `${Math.round(v * 100)}%`}
        onValueChange={(v) => onChangeParam('jitter', v)}
      />
      <Slider
        size="sm"
        label="音量揺らぎ (Shimmer)"
        value={params.shimmer}
        min={0}
        max={1}
        step={0.01}
        resetValue={0.08}
        formatValue={(v) => `${Math.round(v * 100)}%`}
        onValueChange={(v) => onChangeParam('shimmer', v)}
      />
      <Slider
        size="sm"
        label="ビブラート深さ"
        value={params.vibratoDepth}
        min={0}
        max={1}
        step={0.01}
        resetValue={0.06}
        formatValue={(v) => `${Math.round(v * 100)}%`}
        onValueChange={(v) => onChangeParam('vibratoDepth', v)}
      />
      <Slider
        size="sm"
        label="ビブラート速さ"
        value={params.vibratoRate}
        min={1}
        max={10}
        step={0.1}
        resetValue={5.2}
        formatValue={(v) => `${v.toFixed(1)} Hz`}
        onValueChange={(v) => onChangeParam('vibratoRate', v)}
      />
      <Slider
        size="sm"
        label="フォルマント鋭さ (Q値)"
        value={params.formantQ}
        min={0.5}
        max={2.5}
        step={0.05}
        resetValue={1.0}
        formatValue={(v) => `${v.toFixed(2)}x`}
        onValueChange={(v) => onChangeParam('formantQ', v)}
      />
      <Slider
        size="sm"
        label="調音結合の滑らかさ"
        value={params.coarticulation}
        min={0}
        max={1}
        step={0.01}
        resetValue={0.55}
        formatValue={(v) => `${Math.round(v * 100)}%`}
        onValueChange={(v) => onChangeParam('coarticulation', v)}
      />
    </div>
  );

  const formantsTab = (
    <div className="studio-stack">
      <div className="studio-row-between">
        <SegmentedControl
          label="調整する母音"
          size="sm"
          options={VOWEL_OPTIONS}
          value={selectedVowel}
          onValueChange={(v) => setSelectedVowel(v as Vowel)}
        />
        <Button
          size="sm"
          variant="outline"
          leadingIcon={<Icon of={RotateCcwIcon} />}
          onClick={() => {
            onResetVowelFormants();
            toast({ variant: 'info', title: '母音フォルマントを初期化しました' });
          }}
        >
          初期化
        </Button>
      </div>

      <Text size="xs" tone="muted">
        母音 {VOWEL_NAMES[selectedVowel]} の基準フォルマント周波数
      </Text>

      <Slider
        size="sm"
        label="F1（開口度）"
        value={vowelFormants[selectedVowel].f1}
        min={180}
        max={1100}
        step={5}
        resetValue={DEFAULT_VOWEL_FORMANTS[selectedVowel].f1}
        formatValue={(v) => `${Math.round(v)} Hz`}
        onValueChange={(val) => onChangeVowelFormant(selectedVowel, 'f1', val)}
      />
      <Slider
        size="sm"
        label="F2（舌の前後）"
        value={vowelFormants[selectedVowel].f2}
        min={600}
        max={2900}
        step={10}
        resetValue={DEFAULT_VOWEL_FORMANTS[selectedVowel].f2}
        formatValue={(v) => `${Math.round(v)} Hz`}
        onValueChange={(val) => onChangeVowelFormant(selectedVowel, 'f2', val)}
      />
      <Slider
        size="sm"
        label="F3（唇・声色）"
        value={vowelFormants[selectedVowel].f3}
        min={1800}
        max={3600}
        step={10}
        resetValue={DEFAULT_VOWEL_FORMANTS[selectedVowel].f3}
        formatValue={(v) => `${Math.round(v)} Hz`}
        onValueChange={(val) => onChangeVowelFormant(selectedVowel, 'f3', val)}
      />
    </div>
  );

  return (
    <Card
      title={
        <span className="studio-row">
          <Icon of={SlidersIcon} />
          <span>声質・フォルマント調整</span>
        </span>
      }
      action={
        <ButtonGroup label="設定の入出力">
          <Button
            size="sm"
            variant="outline"
            leadingIcon={<Icon of={DownloadIcon} />}
            onClick={handleExportJson}
          >
            JSON
          </Button>
          <Button
            size="sm"
            variant="outline"
            leadingIcon={<Icon of={UploadIcon} />}
            onClick={() => fileInputRef.current?.click()}
          >
            読込
          </Button>
        </ButtonGroup>
      }
      headingLevel={2}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="application/json"
        className="studio-hidden-input"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleImportFile(file);
          e.target.value = '';
        }}
      />

      <div className="studio-stack">
        <div>
          <Text size="xs" tone="muted" style={{ marginBottom: 'var(--tl-space-2)' }}>
            プリセット（7種）
          </Text>
          <div className="studio-preset-grid">
            {Object.values(VOICE_PRESETS).map((preset) => {
              const active = activePresetId === preset.id;
              return (
                <Button
                  key={preset.id}
                  size="sm"
                  variant={active ? 'primary' : 'outline'}
                  fullWidth
                  onClick={() => onSelectPreset(preset.id)}
                >
                  {preset.nameJa}
                </Button>
              );
            })}
          </div>
        </div>

        <Divider />

        <Tabs
          label="声質パラメータカテゴリ"
          size="sm"
          defaultValue="basic"
          items={[
            { value: 'basic', label: '基本', content: basicTab },
            { value: 'quality', label: '声質', content: qualityTab },
            { value: 'formants', label: '母音F1-F3', content: formantsTab },
          ]}
        />
      </div>
    </Card>
  );
}

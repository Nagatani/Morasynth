import { useState } from 'react';
import {
  DEFAULT_FORMANT_ENHANCEMENTS,
  NO_FORMANT_ENHANCEMENTS,
  type FormantEnhancements,
  type Morasynth,
  type SynthesisMode,
} from 'morasynth';
import {
  Badge,
  Button,
  Card,
  Divider,
  Icon,
  PlayIcon,
  SlidersIcon,
  Switch,
  Text,
} from '../letforge';

interface EnhancementLabProps {
  tts: Morasynth;
  enhancements: FormantEnhancements;
  synthesisMode: SynthesisMode;
  onChangeEnhancements: (next: FormantEnhancements) => void;
  onPlaySample: () => void;
}

interface BenchmarkRow {
  id: string;
  label: string;
  rmsDb: number;
  crestDb: number;
  vowelBalanceStdDb: number;
  highBuzzRatioDb: number;
  nasalDipDb: number;
  spectralFlux: number;
  tailEnergyDb: number;
}

const ENHANCEMENT_META: Array<{
  key: keyof FormantEnhancements;
  num: string;
  label: string;
  desc: string;
}> = [
  {
    key: 'cascadeVoiced',
    num: '1',
    label: '直列＋並列ハイブリッド Klatt',
    desc: '母音を F1→F5 直列 Peaking 共振にし、母音間音量ムラと位相干渉を低減',
  },
  {
    key: 'nasalAntiformant',
    num: '2',
    label: '鼻音反フォルマント（零点 Notch）',
    desc: 'm/n/ん 発声時に 950–1350 Hz 帯へ -16 dB の鼻腔吸収谷を付与',
  },
  {
    key: 'locusTransitions',
    num: '3',
    label: 'Locus 理論 CV 動的遷移',
    desc: '破裂音直後 40ms に F2/F3 を Locus 周波数から指数カーブで遷移',
  },
  {
    key: 'microprosody',
    num: '4',
    label: 'マイクロプロソディ ＆ 文脈長',
    desc: '無声/有声子音による F0 微変動と句頭・句末・狭母音の音素長補正',
  },
  {
    key: 'dynamicBreath',
    num: '5',
    label: '動的呼吸・高域テーパー',
    desc: '文末に向けて息漏れを増やしウォームス LPF を緩やかに低下',
  },
  {
    key: 'roomReverb',
    num: '6',
    label: '極小ルーム初期反射（Convolver）',
    desc: '55ms の初期反射インパルス応答を 11% ミックスして無響感を緩和',
  },
];

// Lightweight real DFT band energy helper for objective acoustic analysis
function computeBandPower(samples: Float32Array, sr: number, fLow: number, fHigh: number): number {
  const N = Math.min(2048, samples.length);
  if (N < 64) return 1e-12;
  const start = Math.floor((samples.length - N) / 2);
  const kMin = Math.max(1, Math.floor((fLow * N) / sr));
  const kMax = Math.min(Math.floor(N / 2) - 1, Math.ceil((fHigh * N) / sr));
  let power = 0;
  for (let k = kMin; k <= kMax; k++) {
    let re = 0;
    let im = 0;
    const w = (2 * Math.PI * k) / N;
    for (let n = 0; n < N; n++) {
      const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / (N - 1));
      const x = samples[start + n] * win;
      re += x * Math.cos(w * n);
      im -= x * Math.sin(w * n);
    }
    power += (re * re + im * im) / (N * N);
  }
  return Math.max(1e-12, power / Math.max(1, kMax - kMin + 1));
}

function computeRms(samples: Float32Array, start = 0, end = samples.length): number {
  const len = Math.max(1, end - start);
  let sum = 0;
  for (let i = start; i < end; i++) {
    sum += samples[i] * samples[i];
  }
  return Math.sqrt(sum / len);
}

function computeSpectralFlux(samples: Float32Array, sr: number): number {
  const frameSize = 512;
  const hop = 256;
  const bins = 24;
  let prev = new Float32Array(bins);
  let fluxSum = 0;
  let frames = 0;

  for (let offset = 0; offset + frameSize <= samples.length; offset += hop) {
    const curr = new Float32Array(bins);
    for (let b = 0; b < bins; b++) {
      const freq = 200 + b * 200;
      const w = (2 * Math.PI * freq) / sr;
      let re = 0;
      let im = 0;
      for (let n = 0; n < frameSize; n++) {
        const x = samples[offset + n];
        re += x * Math.cos(w * n);
        im -= x * Math.sin(w * n);
      }
      curr[b] = Math.sqrt(re * re + im * im) / frameSize;
    }
    if (frames > 0) {
      let diff = 0;
      for (let b = 0; b < bins; b++) {
        const d = curr[b] - prev[b];
        diff += d * d;
      }
      fluxSum += Math.sqrt(diff);
    }
    prev = curr;
    frames++;
  }
  return frames > 1 ? fluxSum / (frames - 1) : 0;
}

export function EnhancementLab({
  tts,
  enhancements,
  synthesisMode,
  onChangeEnhancements,
  onPlaySample,
}: EnhancementLabProps) {
  const [running, setRunning] = useState(false);
  const [rows, setRows] = useState<BenchmarkRow[] | null>(null);

  const toggleKey = (key: keyof FormantEnhancements, checked: boolean) => {
    onChangeEnhancements({ ...enhancements, [key]: checked });
  };

  const runAblationBenchmark = async () => {
    setRunning(true);
    const savedMode = tts.getSynthesisMode();
    const savedEnh = tts.getFormantEnhancements();
    try {
      tts.setSynthesisMode('formant');

      const configs: Array<{ id: string; label: string; cfg: FormantEnhancements }> = [
        { id: 'baseline', label: '0. ベースライン（全OFF）', cfg: { ...NO_FORMANT_ENHANCEMENTS } },
        { id: 'cascade', label: '+1. 直列+並列 Klatt', cfg: { ...NO_FORMANT_ENHANCEMENTS, cascadeVoiced: true } },
        { id: 'nasal', label: '+2. 鼻音反フォルマント', cfg: { ...NO_FORMANT_ENHANCEMENTS, nasalAntiformant: true } },
        { id: 'locus', label: '+3. Locus CV遷移', cfg: { ...NO_FORMANT_ENHANCEMENTS, locusTransitions: true } },
        { id: 'micro', label: '+4. マイクロプロソディ', cfg: { ...NO_FORMANT_ENHANCEMENTS, microprosody: true } },
        { id: 'breath', label: '+5. 動的呼吸テーパー', cfg: { ...NO_FORMANT_ENHANCEMENTS, dynamicBreath: true } },
        { id: 'reverb', label: '+6. 初期反射リバーブ', cfg: { ...NO_FORMANT_ENHANCEMENTS, roomReverb: true } },
        { id: 'all', label: 'ALL. 全6改良 ON', cfg: { ...DEFAULT_FORMANT_ENHANCEMENTS } },
      ];

      const results: BenchmarkRow[] = [];

      for (const item of configs) {
        tts.setFormantEnhancements(item.cfg);

        // 1. Sentence benchmark: 橋の端で箸を使う (plosives, fricatives, nasals, prosody)
        const sentBuf = await tts.synthesizeToBuffer('はしのはしではしをつかう');
        const sr = sentBuf.sampleRate;
        const pcm = sentBuf.getChannelData(0);

        const rms = Math.max(1e-7, computeRms(pcm));
        let peak = 1e-7;
        for (let i = 0; i < pcm.length; i++) {
          const a = Math.abs(pcm[i]);
          if (a > peak) peak = a;
        }
        const rmsDb = 20 * Math.log10(rms);
        const crestDb = 20 * Math.log10(peak / rms);

        // High-frequency buzz ratio (>4.5kHz vs 200-3500Hz speech band)
        const speechPwr = computeBandPower(pcm, sr, 200, 3500);
        const buzzPwr = computeBandPower(pcm, sr, 4500, 9000);
        const highBuzzRatioDb = 10 * Math.log10(buzzPwr / speechPwr);

        // Spectral flux (transition smoothness)
        const spectralFlux = computeSpectralFlux(pcm, sr);

        // Tail decay energy (last 50ms vs overall RMS)
        const tailLen = Math.min(pcm.length, Math.floor(sr * 0.05));
        const tailRms = Math.max(1e-7, computeRms(pcm, pcm.length - tailLen, pcm.length));
        const tailEnergyDb = 20 * Math.log10(tailRms / rms);

        // 2. Inter-vowel loudness balance across あ・い・う・え・お
        const vowelDb: number[] = [];
        for (const v of ['あ', 'い', 'う', 'え', 'お']) {
          const vBuf = await tts.synthesizeToBuffer(v);
          const vRms = Math.max(1e-7, computeRms(vBuf.getChannelData(0)));
          vowelDb.push(20 * Math.log10(vRms));
        }
        const meanV = vowelDb.reduce((a, b) => a + b, 0) / vowelDb.length;
        const vowelBalanceStdDb = Math.sqrt(
          vowelDb.reduce((acc, x) => acc + (x - meanV) ** 2, 0) / vowelDb.length
        );

        // 3. Nasal anti-formant dip (900-1450 Hz vs 150-500 Hz on ん)
        const nBuf = await tts.synthesizeToBuffer('ん');
        const nPcm = nBuf.getChannelData(0);
        const nLow = computeBandPower(nPcm, nBuf.sampleRate, 150, 500);
        const nZero = computeBandPower(nPcm, nBuf.sampleRate, 900, 1450);
        const nasalDipDb = 10 * Math.log10(nZero / nLow);

        results.push({
          id: item.id,
          label: item.label,
          rmsDb: Number(rmsDb.toFixed(1)),
          crestDb: Number(crestDb.toFixed(1)),
          vowelBalanceStdDb: Number(vowelBalanceStdDb.toFixed(2)),
          highBuzzRatioDb: Number(highBuzzRatioDb.toFixed(1)),
          nasalDipDb: Number(nasalDipDb.toFixed(1)),
          spectralFlux: Number((spectralFlux * 1000).toFixed(2)),
          tailEnergyDb: Number(tailEnergyDb.toFixed(1)),
        });
      }

      setRows(results);
      // Expose latest results on window for automated inspection
      (window as unknown as { __MORASYNTH_BENCHMARK__?: BenchmarkRow[] }).__MORASYNTH_BENCHMARK__ = results;
    } finally {
      tts.setFormantEnhancements(savedEnh);
      tts.setSynthesisMode(savedMode);
      setRunning(false);
    }
  };

  return (
    <Card
      title={
        <span className="studio-row">
          <Icon of={SlidersIcon} />
          <span>フォルマント改良ラボ（6項目アブレーション検証）</span>
        </span>
      }
      description="AudioWorklet 以外のフォルマント合成改良 6 項目を個別に ON/OFF して聴き比べ・音響指標の定量計測ができます"
      action={
        <Badge variant={synthesisMode === 'formant' ? 'accent' : 'neutral'} size="sm">
          {synthesisMode === 'formant' ? 'フォルマント合成に適用中' : '※調音合成OFFで有効'}
        </Badge>
      }
      headingLevel={2}
    >
      <div className="studio-stack">
        <div className="studio-row-between">
          <div className="studio-row">
            <Button
              size="sm"
              variant="outline"
              onClick={() => onChangeEnhancements({ ...NO_FORMANT_ENHANCEMENTS })}
            >
              全OFF（ベースライン）
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => onChangeEnhancements({ ...DEFAULT_FORMANT_ENHANCEMENTS })}
            >
              全ON（全6改良）
            </Button>
            <Button
              size="sm"
              variant="secondary"
              leadingIcon={<Icon of={PlayIcon} />}
              onClick={onPlaySample}
            >
              この設定で再生
            </Button>
          </div>

          <Button
            size="sm"
            variant="primary"
            loading={running}
            onClick={runAblationBenchmark}
            data-testid="run-ablation-btn"
          >
            8構成ベンチマーク計測
          </Button>
        </div>

        <div className="studio-enh-grid">
          {ENHANCEMENT_META.map((item) => (
            <div key={item.key} className="studio-enh-item">
              <Switch
                size="sm"
                label={`${item.num}. ${item.label}`}
                description={item.desc}
                checked={enhancements[item.key]}
                onCheckedChange={(checked) => toggleKey(item.key, checked)}
              />
            </div>
          ))}
        </div>

        {rows && (
          <>
            <Divider />
            <div className="studio-table-wrap">
              <table className="studio-bench-table" data-testid="ablation-results">
                <thead>
                  <tr>
                    <th>構成</th>
                    <th>RMS (dBFS)</th>
                    <th>母音ムラ (dB↓)</th>
                    <th>高域バズ比 (dB↓)</th>
                    <th>鼻音零点比 (dB↓)</th>
                    <th>Flux (×1e-3)</th>
                    <th>残響尾 (dB)</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} data-highlight={r.id === 'all' || r.id === 'baseline' ? r.id : undefined}>
                      <td>{r.label}</td>
                      <td>{r.rmsDb}</td>
                      <td>{r.vowelBalanceStdDb}</td>
                      <td>{r.highBuzzRatioDb}</td>
                      <td>{r.nasalDipDb}</td>
                      <td>{r.spectralFlux}</td>
                      <td>{r.tailEnergyDb}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Text size="xs" tone="muted">
              ※ 実機の Web Audio `OfflineAudioContext`（44.1 kHz）で各構成をレンダリングし、母音5音（あ〜お）の音量標準偏差・4.5kHz以上高域バズ比・鼻音「ん」の900–1450Hz減衰・スペクトルフラックス・文末50ms残響エネルギーを実測しています。
            </Text>
          </>
        )}
      </div>
    </Card>
  );
}

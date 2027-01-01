/**
 * Quantitative Comparative Verification across all AudioWorklet synthesis paradigms:
 * - Paradigm A: True All-Pole 5-Stage Cascade + Pitch-Synchronous Noise
 * - Paradigm B: Vowel Continuum + Sharp Acoustic Landmarks
 * - Paradigm C: Lightweight Neural DDSP Trajectory Controller
 * - Paradigm D: Empirical Japanese Phonetic CV Trajectory Templates
 * - Articulatory: 22-Section Kelly-Lochbaum Physical Vocal Tract
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  Morasynth,
  DEFAULT_VOICE_PARAMS,
  DEFAULT_VOWEL_FORMANTS,
  AllPoleSynth,
  HnmSynth,
  buildParadigmAFrames,
  buildParadigmBFrames,
  buildParadigmCFrames,
  buildParadigmDFrames,
  KellyLochbaumSynth,
  buildArticulatorySegments,
} from '../packages/core/dist/index.js';

const SR = 44100;
const dictDir = resolve(import.meta.dirname, '../apps/studio/public/dict');
globalThis.fetch = async (url) => {
  const name = String(url).split('/').pop();
  return new Response(readFileSync(resolve(dictDir, name)), { status: 200 });
};

const tts = new Morasynth({ dictPath: '/dict/', voice: DEFAULT_VOICE_PARAMS });
await tts.ready();

function computeRms(s) {
  let sum = 0;
  for (let i = 0; i < s.length; i++) sum += s[i] * s[i];
  return Math.sqrt(sum / Math.max(1, s.length));
}

function measurePeakDb(samples, targetHz) {
  const N = Math.min(4096, samples.length);
  const start = Math.floor((samples.length - N) / 2);
  let maxPwr = 1e-12;
  for (let hz = targetHz - 120; hz <= targetHz + 120; hz += 20) {
    const w = (2 * Math.PI * hz) / SR;
    let re = 0, im = 0;
    for (let n = 0; n < N; n++) {
      const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / (N - 1));
      const x = samples[start + n] * win;
      re += x * Math.cos(w * n);
      im -= x * Math.sin(w * n);
    }
    const p = (re * re + im * im) / (N * N);
    if (p > maxPwr) maxPwr = p;
  }
  return 10 * Math.log10(maxPwr);
}

function computeBandPower(samples, fLow, fHigh) {
  const N = Math.min(2048, samples.length);
  const start = Math.floor((samples.length - N) / 2);
  const kMin = Math.max(1, Math.floor((fLow * N) / SR));
  const kMax = Math.min(Math.floor(N / 2) - 1, Math.ceil((fHigh * N) / SR));
  let power = 0;
  for (let k = kMin; k <= kMax; k++) {
    let re = 0, im = 0;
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

function renderEngine(mode, text) {
  const plan = tts.analyze(text);
  if (mode === 'hnm') {
    const frames = buildParadigmBFrames(plan, DEFAULT_VOICE_PARAMS, DEFAULT_VOWEL_FORMANTS);
    return new HnmSynth(SR).renderFrames(frames, DEFAULT_VOICE_PARAMS);
  }
  if (mode === 'articulatory') {
    const { segments, totalDurationSec } = buildArticulatorySegments(plan, DEFAULT_VOICE_PARAMS.speed);
    return new KellyLochbaumSynth(SR).renderSegments(segments, totalDurationSec, DEFAULT_VOICE_PARAMS);
  }
  const map = {
    allpole: buildParadigmAFrames,
    landmark: buildParadigmBFrames,
    ddsp: buildParadigmCFrames,
    template: buildParadigmDFrames,
  };
  const frames = map[mode](plan, DEFAULT_VOICE_PARAMS, DEFAULT_VOWEL_FORMANTS);
  return new AllPoleSynth(SR).renderFrames(frames, DEFAULT_VOICE_PARAMS);
}

const modes = [
  { id: 'hnm', label: 'HNM: Band-Limited Harmonics + BAP' },
  { id: 'allpole', label: 'A: All-Pole + LF + 3-Band Noise' },
  { id: 'landmark', label: 'B: Vowel Continuum + Landmarks' },
  { id: 'ddsp', label: 'C: Neural DDSP Controller' },
  { id: 'template', label: 'D: Phonetic CV Templates' },
  { id: 'articulatory', label: 'Articulatory (Kelly-Lochbaum)' },
];

const rows = [];
for (const m of modes) {
  const t0 = performance.now();
  const sentPcm = renderEngine(m.id, '橋の端で箸を使う。');
  const genMs = performance.now() - t0;

  const rms = Math.max(1e-7, computeRms(sentPcm));
  let peak = 1e-7;
  for (let i = 0; i < sentPcm.length; i++) peak = Math.max(peak, Math.abs(sentPcm[i]));

  // Vowel F1-F2 valley contrast & loudness balance
  const vDb = [];
  let c12Sum = 0;
  for (const [kana, vKey] of [['あ', 'a'], ['い', 'i'], ['う', 'u'], ['え', 'e'], ['お', 'o']]) {
    const vp = renderEngine(m.id, kana);
    vDb.push(20 * Math.log10(Math.max(1e-7, computeRms(vp))));
    const vf = DEFAULT_VOWEL_FORMANTS[vKey];
    const f1 = vf.f1 * DEFAULT_VOICE_PARAMS.formantShift;
    const f2 = vf.f2 * DEFAULT_VOICE_PARAMS.formantShift;
    const db1 = measurePeakDb(vp, f1);
    const db2 = measurePeakDb(vp, f2);
    const dbMid = measurePeakDb(vp, (f1 + f2) / 2);
    c12Sum += Math.min(db1, db2) - dbMid;
  }
  const vMean = vDb.reduce((a, b) => a + b, 0) / vDb.length;
  const vStd = Math.sqrt(vDb.reduce((a, x) => a + (x - vMean) ** 2, 0) / vDb.length);

  // Nasal anti-formant dip on ん
  const nPcm = renderEngine(m.id, 'ん');
  const nasalDipDb = 10 * Math.log10(computeBandPower(nPcm, 900, 1450) / computeBandPower(nPcm, 150, 500));

  // High-freq buzz ratio
  const buzzDb = 10 * Math.log10(computeBandPower(sentPcm, 4500, 9000) / computeBandPower(sentPcm, 200, 3500));

  rows.push({
    mode: m.label,
    rmsDb: Number((20 * Math.log10(rms)).toFixed(1)),
    vowelF1F2ContrastDb: Number((c12Sum / 5).toFixed(1)),
    vowelStdDb: Number(vStd.toFixed(2)),
    nasalDipDb: Number(nasalDipDb.toFixed(1)),
    buzzRatioDb: Number(buzzDb.toFixed(1)),
    renderMs: Number(genMs.toFixed(1)),
  });
}

console.table(rows);

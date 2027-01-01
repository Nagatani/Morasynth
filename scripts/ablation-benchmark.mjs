/**
 * Reproducible 8-configuration Formant Synthesis Ablation Benchmark.
 * Uses Morasynth's real NLP/prosody planner (with real IPADIC) and exact W3C Web Audio
 * Audio EQ Cookbook BiquadFilterNode (bandpass / peaking / lowpass) + ConvolverNode math
 * at 44,100 Hz to measure the acoustic impact of each of the 6 formant enhancements.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  Morasynth,
  DEFAULT_PHONEME_TABLE,
  DEFAULT_VOICE_PARAMS,
  DEFAULT_FORMANT_ENHANCEMENTS,
  NO_FORMANT_ENHANCEMENTS,
} from '../packages/core/dist/index.js';

const SR = 44100;
const CASCADE_PEAK_DB = [14.5, 12.5, 9.5, 5.5, 3.0];
const FORMANT_POLARITY = [1, -1, 1, -1, 1];
const NASAL_ZERO_FREQ = { m: 950, my: 1050, n: 1350, ny: 1450, N: 1150 };

// Exact W3C Web Audio BiquadFilterNode difference equation (Audio EQ Cookbook)
class Biquad {
  constructor(type = 'bandpass') {
    this.type = type;
    this.b0 = 1; this.b1 = 0; this.b2 = 0;
    this.a1 = 0; this.a2 = 0;
    this.x1 = 0; this.x2 = 0;
    this.y1 = 0; this.y2 = 0;
  }
  setParams(freq, Q, gainDb = 0) {
    const f = Math.max(40, Math.min(SR * 0.44, freq));
    const q = Math.max(0.5, Q);
    const w0 = (2 * Math.PI * f) / SR;
    const cosw0 = Math.cos(w0);
    const sinw0 = Math.sin(w0);
    const alpha = sinw0 / (2 * q);

    let b0, b1, b2, a0, a1, a2;
    if (this.type === 'bandpass') {
      b0 = alpha;
      b1 = 0;
      b2 = -alpha;
      a0 = 1 + alpha;
      a1 = -2 * cosw0;
      a2 = 1 - alpha;
    } else if (this.type === 'peaking') {
      const A = Math.pow(10, gainDb / 40);
      b0 = 1 + alpha * A;
      b1 = -2 * cosw0;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cosw0;
      a2 = 1 - alpha / A;
    } else {
      // lowpass
      b0 = (1 - cosw0) / 2;
      b1 = 1 - cosw0;
      b2 = (1 - cosw0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosw0;
      a2 = 1 - alpha;
    }
    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
  }
  process(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x;
    this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

function createGlottalTable(tilt) {
  const N = 2048;
  const table = new Float32Array(N);
  const rolloffExp = 1.45 - tilt * 0.65;
  const highTaper = 16 + tilt * 16;
  let maxAbs = 0;
  for (let k = 1; k <= 64; k++) {
    const fundBalance = k === 1 ? 0.85 : 1.0;
    const amp = fundBalance * Math.pow(k, -rolloffExp) * Math.exp(-(k - 1) / highTaper);
    const phase = (k * 0.18) % (Math.PI * 2);
    for (let n = 0; n < N; n++) {
      table[n] += amp * Math.cos((2 * Math.PI * k * n) / N + phase);
    }
  }
  for (let n = 0; n < N; n++) maxAbs = Math.max(maxAbs, Math.abs(table[n]));
  if (maxAbs > 0) for (let n = 0; n < N; n++) table[n] /= maxAbs;
  return table;
}

function createRoomIR() {
  const len = Math.floor(SR * 0.055);
  const ir = new Float32Array(len);
  const taps = [[4.2, 0.42], [8.7, -0.34], [13.5, 0.28], [19.1, -0.22], [26.8, 0.16], [35.4, -0.11]];
  for (const [ms, amp] of taps) {
    const idx = Math.floor((ms / 1000) * SR);
    if (idx < len) ir[idx] += amp;
  }
  let state = 0x1a2b3c4d;
  let lp = 0;
  for (let i = 0; i < len; i++) {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    const w = ((state >>> 0) / 0xffffffff) * 2 - 1;
    lp += 0.35 * (w - lp);
    ir[i] += lp * Math.exp(-5.5 * (i / len)) * 0.14;
  }
  return ir;
}

function getPlosiveLocus(prev, vowel) {
  if (prev === 'p' || prev === 'b') return { f2: 740, f3: 2100 };
  if (prev === 't' || prev === 'd') return { f2: 1800, f3: 2650 };
  if (prev === 'k' || prev === 'g') {
    return vowel === 'i' || vowel === 'e' ? { f2: 2350, f3: 2750 } : { f2: 1320, f3: 2350 };
  }
  return null;
}

function renderPlan(plan, params, enh) {
  const speed = params.speed;
  const phonemes = plan.phonemes;
  const tailSec = enh.roomReverb ? 0.065 : 0.018;
  const totalSec = plan.totalDurationMs / 1000 / speed + tailSec + 0.02;
  const totalSamples = Math.ceil(totalSec * SR);
  const out = new Float32Array(totalSamples);

  const glottalTable = createGlottalTable(params.spectralTilt);
  const cascadeMode = enh.cascadeVoiced;
  const filters = Array.from({ length: 5 }, () => new Biquad(cascadeMode ? 'peaking' : 'bandpass'));
  const cascadeTilt = new Biquad('lowpass');
  cascadeTilt.setParams(1100 + params.spectralTilt * 500, 0.65);
  const nasalZero = new Biquad('peaking');
  nasalZero.setParams(1150, 3.2, 0);
  const warmth = new Biquad('lowpass');
  const consFilter = new Biquad('bandpass');
  const roomIR = enh.roomReverb ? createRoomIR() : null;
  const irBuf = roomIR ? new Float32Array(roomIR.length) : null;
  let irPos = 0;

  const voicedMaster = Math.max(0, 1 - Math.max(0, params.breathiness - 0.5) * 1.9);
  const baseBreath = 0.012 + params.breathiness * 0.24;
  const baseWarmth = 4400 + params.spectralTilt * 1000;
  const makeup = cascadeMode ? 2.6 : 4.6;
  const consScale = cascadeMode ? 1.55 : 1.0;

  let phase = 0;
  let rng = 0x5f3759df;
  let curF = [500, 1500, 2500, 3500, 4500];
  let curQ = [5, 5, 5, 5, 5];
  let curG = [1, 1, 1, 1, 1];
  let curNasalDb = 0;
  let curVGain = 0, curBGain = 0, curCGain = 0;
  let pIdx = 0;

  const segStarts = [];
  let c = 0;
  for (const ev of phonemes) {
    const d = Math.max(0.01, (ev.durationMs / 1000) / speed);
    segStarts.push({ start: c, end: c + d, ev });
    c += d;
  }

  for (let n = 0; n < totalSamples; n++) {
    const t = n / SR;
    while (pIdx < segStarts.length - 1 && t >= segStarts[pIdx].end) pIdx++;
    const seg = segStarts[pIdx];
    const ev = seg.ev;
    const prevEv = pIdx > 0 ? segStarts[pIdx - 1].ev : null;
    const spec = DEFAULT_PHONEME_TABLE[ev.symbol] ?? DEFAULT_PHONEME_TABLE.pau;
    const dur = seg.end - seg.start;
    const localT = Math.max(0, t - seg.start);
    const localPos = Math.min(1, localT / dur);
    const progress = segStarts.length > 1 ? pIdx / (segStarts.length - 1) : 0;
    const afterEnd = t >= segStarts[segStarts.length - 1].end;

    const isV = ev.symbol === 'a' || ev.symbol === 'i' || ev.symbol === 'u' || ev.symbol === 'e' || ev.symbol === 'o';
    const locus = enh.locusTransitions && isV && prevEv ? getPlosiveLocus(prevEv.symbol, ev.symbol) : null;

    if (n % 32 === 0) {
      const alpha = 0.22;
      for (let f = 0; f < 5; f++) {
        let tgtF = spec.formants[f] * params.formantShift;
        if (locus && (f === 1 || f === 2)) {
          const locusF = (f === 1 ? locus.f2 : locus.f3) * params.formantShift;
          const k = Math.min(1, localT / Math.min(0.042, dur * 0.55));
          const expK = 1 - Math.exp(-3.5 * k);
          tgtF = locusF + (tgtF - locusF) * expK;
        }
        const bw = Math.max(55, spec.bandwidths[f] * (cascadeMode ? 1.15 : 1.25));
        const tgtQ = Math.max(0.8, Math.min(cascadeMode ? 12 : 11, (tgtF / bw) * params.formantQ));
        curF[f] += alpha * (tgtF - curF[f]);
        curQ[f] += alpha * (tgtQ - curQ[f]);
        if (cascadeMode) {
          const damp = spec.category === 'nasal' || spec.category === 'moraic_nasal' ? (f === 0 ? 1 : 0.35) : 1;
          curG[f] += alpha * (CASCADE_PEAK_DB[f] * damp - curG[f]);
          filters[f].setParams(curF[f], curQ[f], curG[f]);
        } else {
          const boost = f === 0 ? 1.0 : f === 1 ? 1.12 : f === 2 ? 1.0 : 0.75;
          curG[f] += alpha * (spec.amplitudes[f] * boost * FORMANT_POLARITY[f] - curG[f]);
          filters[f].setParams(curF[f], curQ[f]);
        }
      }
      if (enh.nasalAntiformant) {
        const zf = NASAL_ZERO_FREQ[ev.symbol];
        curNasalDb += 0.25 * ((zf ? -16 : 0) - curNasalDb);
        nasalZero.setParams((zf ?? 1150) * params.formantShift, 3.2, curNasalDb);
      } else {
        nasalZero.setParams(1150, 3.2, 0);
      }
      const wHz = enh.dynamicBreath ? baseWarmth + 350 - progress * 950 : baseWarmth;
      warmth.setParams(wHz, 0.65);
      consFilter.setParams((spec.noiseFreq ?? 3500) * Math.pow(params.formantShift, 0.4), spec.noiseQ ?? 2.0);
    }

    let tgtV = 0, tgtB = 0, tgtC = 0;
    const breathArc = enh.dynamicBreath ? 1 + Math.max(0, progress - 0.65) * 1.85 : 1;
    if (!afterEnd && spec.category !== 'pause' && spec.category !== 'sokuon') {
      if (spec.category === 'vowel' && ev.devoiced) {
        tgtB = 0.22;
      } else if (spec.category === 'plosive' || spec.category === 'affricate') {
        const cr = spec.closureRatio ?? 0.5;
        const br = spec.burstRatio ?? 0.25;
        if (localPos < cr) {
          tgtV = spec.voiced ? spec.voiceGain * 0.42 * voicedMaster : 0;
        } else if (localPos < cr + br) {
          tgtC = (spec.noiseGain ?? 0.45) * 0.14 * consScale;
          tgtV = spec.voiced ? spec.voiceGain * voicedMaster : 0;
        } else {
          tgtV = spec.voiced ? spec.voiceGain * voicedMaster : 0;
          tgtB = 0.035;
        }
      } else if (spec.category === 'fricative') {
        tgtC = (spec.noiseGain ?? 0.45) * (spec.symbol === 'h' ? 0.07 : 0.11) * consScale;
        tgtV = spec.voiced ? spec.voiceGain * voicedMaster : 0;
        tgtB = spec.symbol === 'h' ? 0.1 : baseBreath * 0.3;
      } else {
        tgtV = spec.voiceGain * voicedMaster;
        tgtB = baseBreath * breathArc * (spec.category === 'vowel' ? 1 : 0.5);
      }
    }
    curVGain += 0.004 * (tgtV - curVGain);
    curBGain += 0.004 * (tgtB - curBGain);
    curCGain += 0.005 * (tgtC - curCGain);

    const f0 = ev.f0Start + (ev.f0End - ev.f0Start) * localPos;
    phase = (phase + f0 / SR) % 1;
    const gSample = glottalTable[Math.floor(phase * glottalTable.length)];
    rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5;
    const noise = ((rng >>> 0) / 0xffffffff) * 2 - 1;

    const src = gSample * curVGain + noise * curBGain;
    let voicedOut = 0;
    if (cascadeMode) {
      let x = cascadeTilt.process(src);
      for (let f = 0; f < 5; f++) x = filters[f].process(x);
      voicedOut = x * 0.28;
    } else {
      for (let f = 0; f < 5; f++) voicedOut += filters[f].process(src) * curG[f];
    }
    voicedOut = warmth.process(nasalZero.process(voicedOut));
    const consOut = consFilter.process(noise) * curCGain;
    let sig = Math.tanh((voicedOut + consOut) * makeup * 0.8) * params.volume * 1.1;

    if (roomIR && irBuf) {
      irBuf[irPos] = sig;
      let wet = 0;
      // Sparse convolution over taps + decimated tail for speed
      for (let k = 0; k < roomIR.length; k += 4) {
        const idx = (irPos - k + roomIR.length) % roomIR.length;
        wet += irBuf[idx] * roomIR[k];
      }
      irPos = (irPos + 1) % roomIR.length;
      sig = sig * 0.92 + wet * 0.11;
    }

    out[n] = sig;
  }
  return out;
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

function computeRms(samples, s = 0, e = samples.length) {
  let sum = 0;
  for (let i = s; i < e; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / Math.max(1, e - s));
}

function computeSpectralFlux(samples) {
  const frameSize = 512, hop = 256, bins = 24;
  let prev = new Float32Array(bins), flux = 0, frames = 0;
  for (let off = 0; off + frameSize <= samples.length; off += hop) {
    const curr = new Float32Array(bins);
    for (let b = 0; b < bins; b++) {
      const w = (2 * Math.PI * (200 + b * 200)) / SR;
      let re = 0, im = 0;
      for (let n = 0; n < frameSize; n++) {
        re += samples[off + n] * Math.cos(w * n);
        im -= samples[off + n] * Math.sin(w * n);
      }
      curr[b] = Math.sqrt(re * re + im * im) / frameSize;
    }
    if (frames > 0) {
      let d = 0;
      for (let b = 0; b < bins; b++) d += (curr[b] - prev[b]) ** 2;
      flux += Math.sqrt(d);
    }
    prev = curr;
    frames++;
  }
  return frames > 1 ? flux / (frames - 1) : 0;
}

// Load real IPADIC into Morasynth
const dictDir = resolve(import.meta.dirname, '../apps/studio/public/dict');
globalThis.fetch = async (url) => {
  const name = String(url).split('/').pop();
  return new Response(readFileSync(resolve(dictDir, name)), { status: 200 });
};

const tts = new Morasynth({ dictPath: '/dict/', voice: DEFAULT_VOICE_PARAMS });
await tts.ready();

const configs = [
  { id: 'baseline', label: '0. Baseline (All OFF)', cfg: { ...NO_FORMANT_ENHANCEMENTS } },
  { id: 'cascade', label: '+1. Cascade Voiced', cfg: { ...NO_FORMANT_ENHANCEMENTS, cascadeVoiced: true } },
  { id: 'nasal', label: '+2. Nasal Antiformant', cfg: { ...NO_FORMANT_ENHANCEMENTS, nasalAntiformant: true } },
  { id: 'locus', label: '+3. Locus CV Transitions', cfg: { ...NO_FORMANT_ENHANCEMENTS, locusTransitions: true } },
  { id: 'micro', label: '+4. Microprosody + Dur', cfg: { ...NO_FORMANT_ENHANCEMENTS, microprosody: true } },
  { id: 'breath', label: '+5. Dynamic Breath', cfg: { ...NO_FORMANT_ENHANCEMENTS, dynamicBreath: true } },
  { id: 'reverb', label: '+6. Early Room Reverb', cfg: { ...NO_FORMANT_ENHANCEMENTS, roomReverb: true } },
  { id: 'all', label: 'ALL (All 6 ON)', cfg: { ...DEFAULT_FORMANT_ENHANCEMENTS } },
];

const results = [];
for (const c of configs) {
  tts.setFormantEnhancements(c.cfg);
  const plan = tts.recomputeProsody(tts.analyze('橋の端で箸を使う。'));
  const pcm = renderPlan(plan, DEFAULT_VOICE_PARAMS, c.cfg);

  const rms = Math.max(1e-7, computeRms(pcm));
  let peak = 1e-7;
  for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]));

  // Inter-vowel RMS StdDev (あ い う え お)
  const vDb = [];
  for (const v of ['あ', 'い', 'う', 'え', 'お']) {
    const vp = renderPlan(tts.recomputeProsody(tts.analyze(v)), DEFAULT_VOICE_PARAMS, c.cfg);
    vDb.push(20 * Math.log10(Math.max(1e-7, computeRms(vp))));
  }
  const vMean = vDb.reduce((a, b) => a + b, 0) / vDb.length;
  const vStd = Math.sqrt(vDb.reduce((a, x) => a + (x - vMean) ** 2, 0) / vDb.length);

  // Nasal anti-formant dip on ん
  const nPcm = renderPlan(tts.recomputeProsody(tts.analyze('ん')), DEFAULT_VOICE_PARAMS, c.cfg);
  const nasalDipDb = 10 * Math.log10(computeBandPower(nPcm, 900, 1450) / computeBandPower(nPcm, 150, 500));

  // Plosive CV F2 transition contrast on か・た・ぱ
  const plosivePcm = renderPlan(tts.recomputeProsody(tts.analyze('ぱたか')), DEFAULT_VOICE_PARAMS, c.cfg);
  const plosiveFlux = computeSpectralFlux(plosivePcm);

  // F0 microprosodic range & duration variance
  const voicedF0 = plan.phonemes.filter((p) => p.voiced).map((p) => p.f0Start);
  const f0SpanHz = Math.max(...voicedF0) - Math.min(...voicedF0);
  const vowelDurs = plan.phonemes.filter((p) => ['a', 'i', 'u', 'e', 'o'].includes(p.symbol)).map((p) => p.durationMs);
  const dMean = vowelDurs.reduce((a, b) => a + b, 0) / vowelDurs.length;
  const durStdMs = Math.sqrt(vowelDurs.reduce((a, x) => a + (x - dMean) ** 2, 0) / vowelDurs.length);

  const speechPwr = computeBandPower(pcm, 200, 3500);
  const buzzPwr = computeBandPower(pcm, 4500, 9000);
  const tailLen = Math.floor(SR * 0.05);
  const tailDb = 20 * Math.log10(Math.max(1e-7, computeRms(pcm, pcm.length - tailLen, pcm.length)) / rms);

  results.push({
    label: c.label,
    rmsDb: Number((20 * Math.log10(rms)).toFixed(1)),
    crestDb: Number((20 * Math.log10(peak / rms)).toFixed(1)),
    vowelStdDb: Number(vStd.toFixed(2)),
    buzzRatioDb: Number((10 * Math.log10(buzzPwr / speechPwr)).toFixed(1)),
    nasalDipDb: Number(nasalDipDb.toFixed(1)),
    plosiveFlux: Number((plosiveFlux * 1000).toFixed(2)),
    f0SpanHz: Number(f0SpanHz.toFixed(1)),
    durStdMs: Number(durStdMs.toFixed(1)),
    tailDb: Number(tailDb.toFixed(1)),
  });
}

console.table(results);
console.log(JSON.stringify(results, null, 2));

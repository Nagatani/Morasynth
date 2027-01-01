import type { VoiceParams, Vowel, VowelFormantMap } from '../types.js';
import type { ScheduledPlayback } from './formantEngine.js';
import { FRAME_STEP_MS, type AllPoleFrame } from './allPoleEngine.js';
import { getPhonemeSpec } from './phonemeTable.js';

const PROCESSOR_NAME = 'morasynth-hnm-processor';
const MAX_HARMONICS = 48;
const FRAME_STRIDE = 20;

/** C-infinity transparent soft-limiter: virtually linear for |x| <= 0.65, smoothly bounded in (-1, 1) */
function softClip(x: number): number {
  const x2 = x * x;
  return x / Math.pow(1 + x2 * x2 * x2, 1 / 6);
}

// Precomputed natural glottal/vocal-tract phase dispersion table (avoids zero-phase impulse buzz)
const DISP_COS = new Float64Array(MAX_HARMONICS);
const DISP_SIN = new Float64Array(MAX_HARMONICS);
for (let k = 0; k < MAX_HARMONICS; k++) {
  const h = k + 1;
  const phi = -0.38 * h - 0.048 * h * h;
  DISP_COS[k] = Math.cos(phi);
  DISP_SIN[k] = Math.sin(phi);
}

/**
 * Packs AllPoleFrame[] into a flat Transferable Float32Array for zero-copy
 * AudioWorklet postMessage transfer.
 */
export function packFramesToFloat32(frames: AllPoleFrame[]): Float32Array {
  const buf = new Float32Array(frames.length * FRAME_STRIDE);
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const o = i * FRAME_STRIDE;
    buf[o] = f.f0;
    buf[o + 1] = f.f[0];
    buf[o + 2] = f.f[1];
    buf[o + 3] = f.f[2];
    buf[o + 4] = f.f[3];
    buf[o + 5] = f.f[4];
    buf[o + 6] = f.bw[0];
    buf[o + 7] = f.bw[1];
    buf[o + 8] = f.bw[2];
    buf[o + 9] = f.bw[3];
    buf[o + 10] = f.bw[4];
    buf[o + 11] = f.voicing;
    buf[o + 12] = f.openQuotient;
    buf[o + 13] = f.aperiodicity;
    buf[o + 14] = f.aspiration;
    buf[o + 15] = f.nasalZeroHz;
    buf[o + 16] = f.nasalZeroDepth;
    buf[o + 17] = f.fricGain;
    buf[o + 18] = f.fricFreq;
    buf[o + 19] = f.fricQ;
  }
  return buf;
}

/**
 * Evaluates the exact continuous-time vocal tract + LF spectral envelope + BAP
 * harmonicity at every harmonic f_k = k * f0 below Nyquist (zero aliasing!).
 */
function computeHarmonicAmplitudes(
  f0: number,
  f: number[],
  bw: number[],
  oq: number,
  aperiodicity: number,
  nasalZeroHz: number,
  nasalZeroDepth: number,
  piriformHz: number,
  sr: number,
  outAmps: Float64Array
): number {
  const nyqLimit = sr * 0.45;
  const maxK = Math.min(MAX_HARMONICS, Math.floor(nyqLimit / Math.max(50, f0)));
  outAmps.fill(0);
  if (maxK <= 0) return 0;

  // LF spectral tilt corner frequency from openQuotient -> Rd -> Ta
  const te = Math.max(0.32, Math.min(0.78, oq));
  const rd = 0.35 + ((te - 0.32) / 0.46) * 1.95;
  const taSec = Math.max(0.012, -0.008 + 0.046 * rd) / Math.max(60, f0);
  const fcReturn = 1 / (2 * Math.PI * taSec);

  // Energy normalization across F0 (so child 305 Hz and male 125 Hz match loudness)
  const f0Norm = Math.sqrt(Math.max(60, f0) / 185);
  let sumSq = 0;

  for (let k = 0; k < maxK; k++) {
    const freq = (k + 1) * f0;

    // 1. Radiated LF glottal source spectrum: +6 dB/oct radiation * -12 dB/oct glottal + return corner
    const glottalTilt = (1 / Math.pow(1 + (freq / 220) * (freq / 220), 0.32)) /
      Math.sqrt(1 + (freq / fcReturn) * (freq / fcReturn));

    // 2. 5-Formant Continuous-Time All-Pole Magnitude
    let tractMag = 1.0;
    for (let m = 0; m < 5; m++) {
      const fm = f[m];
      const bwm = Math.max(25, bw[m]);
      const df = fm * fm - freq * freq;
      const denom = Math.sqrt(df * df + (freq * bwm) * (freq * bwm));
      tractMag *= (fm * fm) / Math.max(1e-3, denom);
    }
    // Cap extreme pole superposition so narrow F1+F2 vowels never clip
    if (tractMag > 36) tractMag = 36 + Math.log1p(tractMag - 36) * 6;

    // 3. Nasal anti-formant zero
    if (nasalZeroHz > 100 && nasalZeroDepth > 0.01) {
      const fz = nasalZeroHz;
      const dfz = fz * fz - freq * freq;
      const num = Math.sqrt(dfz * dfz + (freq * 0.14 * fz) * (freq * 0.14 * fz));
      const den = Math.sqrt(dfz * dfz + (freq * 0.55 * fz) * (freq * 0.55 * fz));
      const notch = Math.min(1, num / Math.max(1, den));
      tractMag *= 1 - nasalZeroDepth + nasalZeroDepth * notch;
    }

    // 4. Piriform fossa anti-resonance notch (~4.4 kHz * formantShift)
    {
      const dfp = piriformHz * piriformHz - freq * freq;
      const numP = Math.sqrt(dfp * dfp + (freq * 0.16 * piriformHz) * (freq * 0.16 * piriformHz));
      const denP = Math.sqrt(dfp * dfp + (freq * 0.42 * piriformHz) * (freq * 0.42 * piriformHz));
      const pNotch = Math.min(1, numP / Math.max(1, denP));
      tractMag *= 0.35 + 0.65 * pNotch;
    }

    // 5. Higher-Pole Correction (HPC): gentle high-frequency lift above 3.1 kHz
    const hpc = 1 + 0.28 / (1 + Math.exp(-(freq - 3100) / 700));

    // 6. WORLD-style frequency-dependent Band Aperiodicity (BAP)
    const bapSigmoid = 1 / (1 + Math.exp(-(freq - 2800) / 850));
    const bap = Math.min(0.92, aperiodicity * (0.06 + 0.94 * bapSigmoid));
    const harmonicWeight = Math.sqrt(Math.max(0.05, 1 - bap * bap));

    // Smooth anti-Nyquist taper in top 15% of Nyquist
    const nyqTaper = freq > nyqLimit * 0.85 ? Math.max(0, (nyqLimit - freq) / (nyqLimit * 0.15)) : 1;

    const amp = glottalTilt * tractMag * hpc * harmonicWeight * nyqTaper * f0Norm;
    outAmps[k] = amp;
    sumSq += amp * amp;
  }

  // Gentle soft RMS normalization across vowels (preserves natural ~1.8 dB open-vs-close contrast)
  const rms = Math.sqrt(sumSq);
  if (rms > 1e-5) {
    const scale = Math.pow(rms, 0.32) / rms;
    for (let k = 0; k < maxK; k++) {
      outAmps[k] *= scale * 0.28;
    }
  }

  return maxK;
}

/**
 * Pure TypeScript HNM (Harmonic + Noise Model) offline synthesizer.
 * Zero-aliasing band-limited harmonic summation + 3-band pitch-synchronous vocal noise
 * + 2-pole-1-zero consonant frication shaper.
 */
export class HnmSynth {
  private readonly sr: number;
  private curAmps = new Float64Array(MAX_HARMONICS);
  private dAmps = new Float64Array(MAX_HARMONICS);
  private tgtAmps = new Float64Array(MAX_HARMONICS);

  // Noise resonator (for breathy/aspiration vocal-tract shaping) & frication 2p1z
  private nLoState = 0;
  private nMidState = 0;
  private nHiLp1 = 0;
  private nHiLp2 = 0;
  private prevFricWhite = 0;
  private fb0 = 0;
  private fb2 = 0;
  private fa1 = 0;
  private fa2 = 0;
  private fx1 = 0;
  private fx2 = 0;
  private fy1 = 0;
  private fy2 = 0;

  // Breath noise F2 vocal tract resonator (per-sample interpolated coefficients)
  private bb0 = 0;
  private bb2 = 0;
  private ba1 = 0;
  private ba2 = 0;
  private bx1 = 0;
  private bx2 = 0;
  private by1 = 0;
  private by2 = 0;

  // Output 2nd-order Butterworth anti-hiss LPF (~9.5 kHz)
  private lx1 = 0;
  private lx2 = 0;
  private ly1 = 0;
  private ly2 = 0;

  private phase = 0;
  private vibPhase = 0;
  private dcState = 0;
  private rng = 0x5f3759df;
  private jitterPink = 0;
  private shimmerPink = 0;
  private targetJitter = 1.0;
  private targetShimmer = 1.0;
  private cycleJitter = 1.0;
  private cycleShimmer = 1.0;

  constructor(sampleRate: number) {
    this.sr = sampleRate;
  }

  private nextNoise(): number {
    let s = this.rng;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.rng = s;
    return ((s >>> 0) / 0xffffffff) * 2 - 1;
  }

  private calcBandpass(freq: number, q: number): [number, number, number, number] {
    const fc = Math.max(250, Math.min(this.sr * 0.44, freq));
    const w0 = (2 * Math.PI * fc) / this.sr;
    const alpha = Math.sin(w0) / (2 * Math.max(0.6, q));
    const a0 = 1 + alpha;
    return [alpha / a0, -alpha / a0, (-2 * Math.cos(w0)) / a0, (1 - alpha) / a0];
  }

  public renderFrames(frames: AllPoleFrame[], params: VoiceParams): Float32Array {
    if (frames.length === 0) return new Float32Array(0);
    const samplesPerFrame = Math.max(1, Math.round((FRAME_STEP_MS / 1000) * this.sr));
    const totalSamples = frames.length * samplesPerFrame;
    const out = new Float32Array(totalSamples);

    const vol = params.volume * 0.92;
    const vibRate = params.vibratoRate;
    const vibDepth = params.vibratoDepth;
    const jitAmount = 0.001 + params.jitter * 0.008;
    const shimAmount = 0.004 + params.shimmer * 0.09;
    const piriformHz = Math.max(
      2800,
      Math.min(this.sr * 0.42, 4400 * Math.max(0.6, Math.min(1.6, params.formantShift)))
    );
    const nLoCut = 1 - Math.exp((-2 * Math.PI * 1600) / this.sr);
    const nMidCut = 1 - Math.exp((-2 * Math.PI * 3400) / this.sr);
    const nHiCut = 1 - Math.exp((-2 * Math.PI * 6200) / this.sr);
    const modSmooth = 1 - Math.exp(-1 / (this.sr * 0.0025));
    const dcAlpha = 1 - Math.exp((-2 * Math.PI * 28) / this.sr);
    const onsetSamples = Math.max(1, Math.floor(this.sr * 0.012));

    // 2nd-order Butterworth LPF at 9.5 kHz (preserves crisp /s/ at 6.2 kHz while killing ultrasonic hiss)
    const lpFc = Math.min(9500, this.sr * 0.43);
    const lpW0 = (2 * Math.PI * lpFc) / this.sr;
    const lpCos = Math.cos(lpW0);
    const lpAlpha = Math.sin(lpW0) / Math.SQRT2;
    const lpA0 = 1 + lpAlpha;
    const lb0 = ((1 - lpCos) * 0.5) / lpA0;
    const lb1 = (1 - lpCos) / lpA0;
    const lb2 = lb0;
    const la1 = (-2 * lpCos) / lpA0;
    const la2 = (1 - lpAlpha) / lpA0;

    let curF0 = frames[0].f0;
    let curVoicing = frames[0].voicing;
    let curOq = frames[0].openQuotient;
    let curAp = frames[0].aperiodicity;
    let curAsp = frames[0].aspiration;
    let curFric = frames[0].fricGain;
    let curF2 = frames[0].f[1];

    let activeK = computeHarmonicAmplitudes(
      frames[0].f0,
      frames[0].f,
      frames[0].bw,
      frames[0].openQuotient,
      frames[0].aperiodicity,
      frames[0].nasalZeroHz,
      frames[0].nasalZeroDepth,
      piriformHz,
      this.sr,
      this.curAmps
    );
    [this.fb0, this.fb2, this.fa1, this.fa2] = this.calcBandpass(
      frames[0].fricFreq,
      frames[0].fricQ
    );
    [this.bb0, this.bb2, this.ba1, this.ba2] = this.calcBandpass(
      Math.max(700, curF2),
      2.4
    );

    let writeIdx = 0;
    const invSpf = 1 / samplesPerFrame;

    for (let fIdx = 0; fIdx < frames.length; fIdx++) {
      const nextF = frames[Math.min(frames.length - 1, fIdx + 1)];
      const nextK = computeHarmonicAmplitudes(
        nextF.f0,
        nextF.f,
        nextF.bw,
        nextF.openQuotient,
        nextF.aperiodicity,
        nextF.nasalZeroHz,
        nextF.nasalZeroDepth,
        piriformHz,
        this.sr,
        this.tgtAmps
      );
      const maxK = Math.max(activeK, nextK);
      for (let k = 0; k < maxK; k++) {
        this.dAmps[k] = (this.tgtAmps[k] - this.curAmps[k]) * invSpf;
      }

      const [tFb0, tFb2, tFa1, tFa2] = this.calcBandpass(nextF.fricFreq, nextF.fricQ);
      const dFb0 = (tFb0 - this.fb0) * invSpf;
      const dFb2 = (tFb2 - this.fb2) * invSpf;
      const dFa1 = (tFa1 - this.fa1) * invSpf;
      const dFa2 = (tFa2 - this.fa2) * invSpf;

      const [tBb0, tBb2, tBa1, tBa2] = this.calcBandpass(Math.max(700, nextF.f[1]), 2.4);
      const dBb0 = (tBb0 - this.bb0) * invSpf;
      const dBb2 = (tBb2 - this.bb2) * invSpf;
      const dBa1 = (tBa1 - this.ba1) * invSpf;
      const dBa2 = (tBa2 - this.ba2) * invSpf;

      const dF0 = (nextF.f0 - curF0) * invSpf;
      const dVoicing = (nextF.voicing - curVoicing) * invSpf;
      const dOq = (nextF.openQuotient - curOq) * invSpf;
      const dAp = (nextF.aperiodicity - curAp) * invSpf;
      const dAsp = (nextF.aspiration - curAsp) * invSpf;
      const dFric = (nextF.fricGain - curFric) * invSpf;
      const dF2 = (nextF.f[1] - curF2) * invSpf;

      for (let s = 0; s < samplesPerFrame && writeIdx < totalSamples; s++) {
        curF0 += dF0;
        curVoicing += dVoicing;
        curOq += dOq;
        curAp += dAp;
        curAsp += dAsp;
        curFric += dFric;
        curF2 += dF2;
        this.fb0 += dFb0;
        this.fb2 += dFb2;
        this.fa1 += dFa1;
        this.fa2 += dFa2;
        this.bb0 += dBb0;
        this.bb2 += dBb2;
        this.ba1 += dBa1;
        this.ba2 += dBa2;

        this.vibPhase += (2 * Math.PI * vibRate) / this.sr;
        const vib = Math.sin(this.vibPhase) * curF0 * 0.06 * vibDepth;
        this.cycleJitter += modSmooth * (this.targetJitter - this.cycleJitter);
        this.cycleShimmer += modSmooth * (this.targetShimmer - this.cycleShimmer);
        const f0 = Math.max(50, (curF0 + vib) * this.cycleJitter);

        this.phase += f0 / this.sr;
        if (this.phase >= 1) {
          this.phase -= 1;
          this.jitterPink = 0.65 * this.jitterPink + 0.35 * this.nextNoise();
          this.shimmerPink = 0.65 * this.shimmerPink + 0.35 * this.nextNoise();
          this.targetJitter = 1 + this.jitterPink * jitAmount * 1.35;
          this.targetShimmer = Math.max(0.75, 1 + this.shimmerPink * shimAmount);
        }

        // Fast complex phasor recurrence: zero Math.cos calls inside the harmonic loop!
        const theta = 2 * Math.PI * this.phase;
        const c1 = Math.cos(theta);
        const s1 = Math.sin(theta);
        let ck = c1;
        let sk = s1;
        let harmSum = 0;

        for (let k = 0; k < maxK; k++) {
          const amp = (this.curAmps[k] += this.dAmps[k]);
          if (amp > 1e-5) {
            harmSum += amp * (ck * DISP_COS[k] - sk * DISP_SIN[k]);
          }
          const nextC = ck * c1 - sk * s1;
          sk = sk * c1 + ck * s1;
          ck = nextC;
        }

        // Band-limited 3-band pitch-synchronous vocal noise (no raw ultrasonic hiss!)
        const white = this.nextNoise();
        this.nLoState += nLoCut * (white - this.nLoState);
        this.nMidState += nMidCut * (white - this.nMidState);
        const nMid = this.nMidState - this.nLoState;
        const nHiRaw = white - this.nMidState;
        this.nHiLp1 += nHiCut * (nHiRaw - this.nHiLp1);
        this.nHiLp2 += nHiCut * (this.nHiLp1 - this.nHiLp2);
        const nHiBand = this.nHiLp2;

        // C1-continuous raised-cosine glottal open-phase envelope (zero slope discontinuity)
        const oq = Math.max(0.32, Math.min(0.78, curOq));
        const openEnv = this.phase < oq ? 0.5 * (1 - Math.cos(2 * Math.PI * (this.phase / oq))) : 0;

        const breathIn = nMid * 0.52 + nHiBand * 0.85;
        const breathRes =
          this.bb0 * breathIn + this.bb2 * this.bx2 - this.ba1 * this.by1 - this.ba2 * this.by2;
        this.bx2 = this.bx1;
        this.bx1 = breathIn;
        this.by2 = this.by1;
        this.by1 = breathRes;

        const psNoise =
          (breathRes * 0.82 + nHiBand * 0.18) * curAp * (0.45 + 0.55 * openEnv) * curVoicing * 0.18;
        const aspNoise = (breathRes * 0.86 + nHiBand * 0.14) * curAsp * 0.34;

        // 2-pole + 1-zero consonant frication
        const fricIn = white - 0.55 * this.prevFricWhite;
        this.prevFricWhite = white;
        const fy =
          this.fb0 * fricIn + this.fb2 * this.fx2 - this.fa1 * this.fy1 - this.fa2 * this.fy2;
        this.fx2 = this.fx1;
        this.fx1 = fricIn;
        this.fy2 = this.fy1;
        this.fy1 = fy;
        const fric = fy * curFric * 0.62;

        const mixed = harmSum * curVoicing * this.cycleShimmer + psNoise + aspNoise + fric;
        // 2nd-order Butterworth anti-hiss LPF (9.5 kHz) + DC blocker (28 Hz)
        const lpOut =
          lb0 * mixed + lb1 * this.lx1 + lb2 * this.lx2 - la1 * this.ly1 - la2 * this.ly2;
        this.lx2 = this.lx1;
        this.lx1 = mixed;
        this.ly2 = this.ly1;
        this.ly1 = lpOut;

        const dcBlocked = lpOut - this.dcState;
        this.dcState += dcAlpha * dcBlocked;

        const onset = writeIdx < onsetSamples ? writeIdx / onsetSamples : 1.0;
        out[writeIdx++] = softClip(dcBlocked * 0.96) * vol * onset;
      }

      activeK = nextK;
    }

    return out;
  }
}

const HNM_WORKLET_SOURCE = `
const MAX_H = ${MAX_HARMONICS};
const STRIDE = ${FRAME_STRIDE};
const DISP_C = new Float64Array(MAX_H);
const DISP_S = new Float64Array(MAX_H);
for (let k = 0; k < MAX_H; k++) {
  const h = k + 1;
  const phi = -0.38 * h - 0.048 * h * h;
  DISP_C[k] = Math.cos(phi);
  DISP_S[k] = Math.sin(phi);
}

class MorasynthHnmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.curAmps = new Float64Array(MAX_H);
    this.dAmps = new Float64Array(MAX_H);
    this.tgtAmps = new Float64Array(MAX_H);
    this.activeK = 0;
    this.maxK = 0;

    this.curF0 = 200; this.curVoicing = 0; this.curOq = 0.54;
    this.curAp = 0.08; this.curAsp = 0; this.curFric = 0; this.curF2 = 1500;
    this.dF0 = 0; this.dVoicing = 0; this.dOq = 0;
    this.dAp = 0; this.dAsp = 0; this.dFric = 0; this.dF2 = 0;
    this.tF0 = 200; this.tVoicing = 0; this.tOq = 0.54;
    this.tAp = 0.08; this.tAsp = 0; this.tFric = 0; this.tF2 = 1500;

    this.fb0 = 0; this.fb2 = 0; this.fa1 = 0; this.fa2 = 0;
    this.dFb0 = 0; this.dFb2 = 0; this.dFa1 = 0; this.dFa2 = 0;
    this.fx1 = 0; this.fx2 = 0; this.fy1 = 0; this.fy2 = 0;
    this.bb0 = 0; this.bb2 = 0; this.ba1 = 0; this.ba2 = 0;
    this.tBb0 = 0; this.tBb2 = 0; this.tBa1 = 0; this.tBa2 = 0;
    this.dBb0 = 0; this.dBb2 = 0; this.dBa1 = 0; this.dBa2 = 0;
    this.bx1 = 0; this.bx2 = 0; this.by1 = 0; this.by2 = 0;
    this.nLoState = 0; this.nMidState = 0; this.nHiLp1 = 0; this.nHiLp2 = 0; this.prevFricWhite = 0;
    this.lx1 = 0; this.lx2 = 0; this.ly1 = 0; this.ly2 = 0;

    this.phase = 0;
    this.vibPhase = 0;
    this.dcState = 0;
    this.rng = 0x5f3759df;
    this.jitterPink = 0;
    this.shimmerPink = 0;
    this.targetJitter = 1.0;
    this.targetShimmer = 1.0;
    this.cycleJitter = 1.0;
    this.cycleShimmer = 1.0;

    this.nLoCut = 1 - Math.exp((-2 * Math.PI * 1600) / sampleRate);
    this.nMidCut = 1 - Math.exp((-2 * Math.PI * 3400) / sampleRate);
    this.nHiCut = 1 - Math.exp((-2 * Math.PI * 6200) / sampleRate);
    this.modSmooth = 1 - Math.exp(-1 / (sampleRate * 0.0025));
    this.dcAlpha = 1 - Math.exp((-2 * Math.PI * 28) / sampleRate);
    this.sAlpha = 1 - Math.exp(-1 / (sampleRate * 0.008));

    const lpFc = Math.min(9500, sampleRate * 0.43);
    const lpW0 = (2 * Math.PI * lpFc) / sampleRate;
    const lpCos = Math.cos(lpW0);
    const lpAlpha = Math.sin(lpW0) / Math.SQRT2;
    const lpA0 = 1 + lpAlpha;
    this.lb0 = ((1 - lpCos) * 0.5) / lpA0;
    this.lb1 = (1 - lpCos) / lpA0;
    this.lb2 = this.lb0;
    this.la1 = (-2 * lpCos) / lpA0;
    this.la2 = (1 - lpAlpha) / lpA0;

    this.mode = 'idle';
    this.buf = null;
    this.frameCount = 0;
    this.frameIdx = 0;
    this.sampleInFrame = 0;
    this.samplesPerFrame = Math.max(1, Math.round((${FRAME_STEP_MS} / 1000) * sampleRate));
    this.elapsedSamples = 0;
    this.onsetSamples = Math.max(1, Math.floor(sampleRate * 0.012));
    this.stopping = false;
    this.fadeGain = 1.0;
    this.params = { vibratoRate: 5.2, vibratoDepth: 0.06, jitter: 0.1, shimmer: 0.1, formantShift: 1.0, volume: 0.85 };

    this.port.onmessage = (ev) => {
      const msg = ev.data;
      if (!msg) return;
      if (msg.type === 'frames') {
        this.mode = 'frames';
        this.buf = msg.buffer;
        this.frameCount = msg.frameCount || 0;
        this.frameIdx = 0;
        this.sampleInFrame = 0;
        this.elapsedSamples = 0;
        if (msg.params) this.params = { ...this.params, ...msg.params };
        this.stopping = false;
        this.fadeGain = 1.0;
        if (this.frameCount > 0 && this.buf) {
          this.snapFromBuf(0);
          this.prepareRampFromBuf(Math.min(1, this.frameCount - 1));
        }
      } else if (msg.type === 'continuous') {
        this.mode = 'continuous';
        this.elapsedSamples = 0;
        if (msg.params) this.params = { ...this.params, ...msg.params };
        this.stopping = false;
        this.fadeGain = 1.0;
        if (msg.frame) {
          this.applyContinuousFrame(msg.frame, true);
        }
      } else if (msg.type === 'update') {
        if (msg.params) this.params = { ...this.params, ...msg.params };
        if (msg.frame) {
          this.applyContinuousFrame(msg.frame, false);
        }
      } else if (msg.type === 'stop') {
        this.stopping = true;
      }
    };
  }

  nextNoise() {
    let s = this.rng;
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    this.rng = s;
    return ((s >>> 0) / 0xffffffff) * 2 - 1;
  }

  calcBP(freq, q) {
    const fc = Math.max(250, Math.min(sampleRate * 0.44, freq));
    const w0 = (2 * Math.PI * fc) / sampleRate;
    const alpha = Math.sin(w0) / (2 * Math.max(0.6, q));
    const a0 = 1 + alpha;
    return [alpha / a0, -alpha / a0, (-2 * Math.cos(w0)) / a0, (1 - alpha) / a0];
  }

  evalAmps(f0, f0_4, bw0_4, oq, ap, nHz, nDepth, outAmps) {
    const nyqLimit = sampleRate * 0.45;
    const maxK = Math.min(MAX_H, Math.floor(nyqLimit / Math.max(50, f0)));
    outAmps.fill(0);
    if (maxK <= 0) return 0;

    const shift = Math.max(0.6, Math.min(1.6, this.params.formantShift ?? 1.0));
    const piriformHz = Math.max(2800, Math.min(sampleRate * 0.42, 4400 * shift));
    const te = Math.max(0.32, Math.min(0.78, oq));
    const rd = 0.35 + ((te - 0.32) / 0.46) * 1.95;
    const taSec = Math.max(0.012, -0.008 + 0.046 * rd) / Math.max(60, f0);
    const fcReturn = 1 / (2 * Math.PI * taSec);
    const f0Norm = Math.sqrt(Math.max(60, f0) / 185);
    let sumSq = 0;

    for (let k = 0; k < maxK; k++) {
      const freq = (k + 1) * f0;
      const glottalTilt = (1 / Math.pow(1 + (freq / 220) * (freq / 220), 0.32)) /
        Math.sqrt(1 + (freq / fcReturn) * (freq / fcReturn));

      let tractMag = 1.0;
      for (let m = 0; m < 5; m++) {
        const fm = f0_4[m];
        const bwm = Math.max(25, bw0_4[m]);
        const df = fm * fm - freq * freq;
        const denom = Math.sqrt(df * df + (freq * bwm) * (freq * bwm));
        tractMag *= (fm * fm) / Math.max(1e-3, denom);
      }
      if (tractMag > 36) tractMag = 36 + Math.log1p(tractMag - 36) * 6;

      if (nHz > 100 && nDepth > 0.01) {
        const dfz = nHz * nHz - freq * freq;
        const num = Math.sqrt(dfz * dfz + (freq * 0.14 * nHz) * (freq * 0.14 * nHz));
        const den = Math.sqrt(dfz * dfz + (freq * 0.55 * nHz) * (freq * 0.55 * nHz));
        const notch = Math.min(1, num / Math.max(1, den));
        tractMag *= 1 - nDepth + nDepth * notch;
      }

      const dfp = piriformHz * piriformHz - freq * freq;
      const numP = Math.sqrt(dfp * dfp + (freq * 0.16 * piriformHz) * (freq * 0.16 * piriformHz));
      const denP = Math.sqrt(dfp * dfp + (freq * 0.42 * piriformHz) * (freq * 0.42 * piriformHz));
      tractMag *= 0.35 + 0.65 * Math.min(1, numP / Math.max(1, denP));

      const hpc = 1 + 0.28 / (1 + Math.exp(-(freq - 3100) / 700));
      const bapSig = 1 / (1 + Math.exp(-(freq - 2800) / 850));
      const bap = Math.min(0.92, ap * (0.06 + 0.94 * bapSig));
      const hw = Math.sqrt(Math.max(0.05, 1 - bap * bap));
      const nyqTaper = freq > nyqLimit * 0.85 ? Math.max(0, (nyqLimit - freq) / (nyqLimit * 0.15)) : 1;

      const amp = glottalTilt * tractMag * hpc * hw * nyqTaper * f0Norm;
      outAmps[k] = amp;
      sumSq += amp * amp;
    }

    const rms = Math.sqrt(sumSq);
    if (rms > 1e-5) {
      const scale = Math.pow(rms, 0.32) / rms;
      for (let k = 0; k < maxK; k++) outAmps[k] *= scale * 0.28;
    }
    return maxK;
  }

  snapFromBuf(idx) {
    const b = this.buf;
    const o = idx * STRIDE;
    this.curF0 = b[o];
    const f = [b[o + 1], b[o + 2], b[o + 3], b[o + 4], b[o + 5]];
    const bw = [b[o + 6], b[o + 7], b[o + 8], b[o + 9], b[o + 10]];
    this.curVoicing = b[o + 11];
    this.curOq = b[o + 12];
    this.curAp = b[o + 13];
    this.curAsp = b[o + 14];
    this.curFric = b[o + 17];
    this.curF2 = f[1];
    this.activeK = this.evalAmps(this.curF0, f, bw, this.curOq, this.curAp, b[o + 15], b[o + 16], this.curAmps);
    this.maxK = this.activeK;
    [this.fb0, this.fb2, this.fa1, this.fa2] = this.calcBP(b[o + 18], b[o + 19] || 2.2);
    [this.bb0, this.bb2, this.ba1, this.ba2] = this.calcBP(Math.max(700, this.curF2), 2.4);
  }

  prepareRampFromBuf(idx) {
    const b = this.buf;
    const o = idx * STRIDE;
    const inv = 1 / this.samplesPerFrame;
    const f = [b[o + 1], b[o + 2], b[o + 3], b[o + 4], b[o + 5]];
    const bw = [b[o + 6], b[o + 7], b[o + 8], b[o + 9], b[o + 10]];
    const nextK = this.evalAmps(b[o], f, bw, b[o + 12], b[o + 13], b[o + 15], b[o + 16], this.tgtAmps);
    this.maxK = Math.max(this.activeK, nextK);
    for (let k = 0; k < this.maxK; k++) {
      this.dAmps[k] = (this.tgtAmps[k] - this.curAmps[k]) * inv;
    }
    this.activeK = nextK;
    this.dF0 = (b[o] - this.curF0) * inv;
    this.dVoicing = (b[o + 11] - this.curVoicing) * inv;
    this.dOq = (b[o + 12] - this.curOq) * inv;
    this.dAp = (b[o + 13] - this.curAp) * inv;
    this.dAsp = (b[o + 14] - this.curAsp) * inv;
    this.dFric = (b[o + 17] - this.curFric) * inv;
    this.dF2 = (f[1] - this.curF2) * inv;
    const [tFb0, tFb2, tFa1, tFa2] = this.calcBP(b[o + 18], b[o + 19] || 2.2);
    this.dFb0 = (tFb0 - this.fb0) * inv;
    this.dFb2 = (tFb2 - this.fb2) * inv;
    this.dFa1 = (tFa1 - this.fa1) * inv;
    this.dFa2 = (tFa2 - this.fa2) * inv;
    const [tBb0, tBb2, tBa1, tBa2] = this.calcBP(Math.max(700, f[1]), 2.4);
    this.dBb0 = (tBb0 - this.bb0) * inv;
    this.dBb2 = (tBb2 - this.bb2) * inv;
    this.dBa1 = (tBa1 - this.ba1) * inv;
    this.dBa2 = (tBa2 - this.ba2) * inv;
  }

  applyContinuousFrame(frame, snap) {
    const nextK = this.evalAmps(frame.f0, frame.f, frame.bw, frame.openQuotient, frame.aperiodicity, 0, 0, this.tgtAmps);
    this.maxK = Math.max(this.maxK, nextK);
    this.tF0 = frame.f0;
    this.tVoicing = frame.voicing;
    this.tOq = frame.openQuotient;
    this.tAp = frame.aperiodicity;
    this.tAsp = frame.aspiration;
    this.tFric = frame.fricGain;
    this.tF2 = frame.f[1];
    [this.tBb0, this.tBb2, this.tBa1, this.tBa2] = this.calcBP(Math.max(700, frame.f[1]), 2.4);
    if (snap) {
      this.curAmps.set(this.tgtAmps);
      this.maxK = nextK;
      this.curF0 = this.tF0; this.curVoicing = this.tVoicing;
      this.curOq = this.tOq; this.curAp = this.tAp;
      this.curAsp = this.tAsp; this.curFric = this.tFric; this.curF2 = this.tF2;
      this.bb0 = this.tBb0; this.bb2 = this.tBb2;
      this.ba1 = this.tBa1; this.ba2 = this.tBa2;
    }
  }

  process(_inputs, outputs) {
    const out = outputs[0]?.[0];
    if (!out) return false;
    if (this.mode === 'idle') {
      out.fill(0);
      return true;
    }

    const p = this.params;
    const vol = (p.volume ?? 0.85) * 0.92;
    const jitAmount = 0.001 + (p.jitter ?? 0.1) * 0.008;
    const shimAmount = 0.004 + (p.shimmer ?? 0.1) * 0.09;

    for (let k = 0; k < out.length; k++) {
      if (this.stopping) {
        this.fadeGain = Math.max(0, this.fadeGain - 1 / (sampleRate * 0.015));
        if (this.fadeGain <= 0.0001) {
          out.fill(0, k);
          this.mode = 'idle';
          return false;
        }
      }

      if (this.mode === 'frames') {
        if (this.frameIdx >= this.frameCount) {
          out.fill(0, k);
          this.mode = 'idle';
          return false;
        }
        this.curF0 += this.dF0;
        this.curVoicing += this.dVoicing;
        this.curOq += this.dOq;
        this.curAp += this.dAp;
        this.curAsp += this.dAsp;
        this.curFric += this.dFric;
        this.curF2 += this.dF2;
        this.fb0 += this.dFb0; this.fb2 += this.dFb2;
        this.fa1 += this.dFa1; this.fa2 += this.dFa2;
        this.bb0 += this.dBb0; this.bb2 += this.dBb2;
        this.ba1 += this.dBa1; this.ba2 += this.dBa2;
      } else {
        const sA = this.sAlpha;
        for (let m = 0; m < this.maxK; m++) {
          this.curAmps[m] += sA * (this.tgtAmps[m] - this.curAmps[m]);
        }
        this.curF0 += sA * (this.tF0 - this.curF0);
        this.curVoicing += sA * (this.tVoicing - this.curVoicing);
        this.curOq += sA * (this.tOq - this.curOq);
        this.curAp += sA * (this.tAp - this.curAp);
        this.curAsp += sA * (this.tAsp - this.curAsp);
        this.curFric += sA * (this.tFric - this.curFric);
        this.bb0 += sA * (this.tBb0 - this.bb0);
        this.bb2 += sA * (this.tBb2 - this.bb2);
        this.ba1 += sA * (this.tBa1 - this.ba1);
        this.ba2 += sA * (this.tBa2 - this.ba2);
      }

      this.vibPhase += (2 * Math.PI * (p.vibratoRate ?? 5.2)) / sampleRate;
      const vib = Math.sin(this.vibPhase) * this.curF0 * 0.06 * (p.vibratoDepth ?? 0.06);
      this.cycleJitter += this.modSmooth * (this.targetJitter - this.cycleJitter);
      this.cycleShimmer += this.modSmooth * (this.targetShimmer - this.cycleShimmer);
      const f0 = Math.max(50, (this.curF0 + vib) * this.cycleJitter);

      this.phase += f0 / sampleRate;
      if (this.phase >= 1) {
        this.phase -= 1;
        this.jitterPink = 0.65 * this.jitterPink + 0.35 * this.nextNoise();
        this.shimmerPink = 0.65 * this.shimmerPink + 0.35 * this.nextNoise();
        this.targetJitter = 1 + this.jitterPink * jitAmount * 1.35;
        this.targetShimmer = Math.max(0.75, 1 + this.shimmerPink * shimAmount);
      }

      const theta = 2 * Math.PI * this.phase;
      const c1 = Math.cos(theta);
      const s1 = Math.sin(theta);
      let ck = c1;
      let sk = s1;
      let harmSum = 0;

      if (this.mode === 'frames') {
        for (let m = 0; m < this.maxK; m++) {
          const amp = (this.curAmps[m] += this.dAmps[m]);
          if (amp > 1e-5) harmSum += amp * (ck * DISP_C[m] - sk * DISP_S[m]);
          const nc = ck * c1 - sk * s1;
          sk = sk * c1 + ck * s1;
          ck = nc;
        }
        this.sampleInFrame++;
        if (this.sampleInFrame >= this.samplesPerFrame) {
          this.sampleInFrame = 0;
          this.frameIdx++;
          if (this.frameIdx < this.frameCount) {
            this.prepareRampFromBuf(Math.min(this.frameCount - 1, this.frameIdx + 1));
          }
        }
      } else {
        for (let m = 0; m < this.maxK; m++) {
          const amp = this.curAmps[m];
          if (amp > 1e-5) harmSum += amp * (ck * DISP_C[m] - sk * DISP_S[m]);
          const nc = ck * c1 - sk * s1;
          sk = sk * c1 + ck * s1;
          ck = nc;
        }
      }

      const white = this.nextNoise();
      this.nLoState += this.nLoCut * (white - this.nLoState);
      this.nMidState += this.nMidCut * (white - this.nMidState);
      const nMid = this.nMidState - this.nLoState;
      const nHiRaw = white - this.nMidState;
      this.nHiLp1 += this.nHiCut * (nHiRaw - this.nHiLp1);
      this.nHiLp2 += this.nHiCut * (this.nHiLp1 - this.nHiLp2);
      const nHiBand = this.nHiLp2;

      const oq = Math.max(0.32, Math.min(0.78, this.curOq));
      const openEnv = this.phase < oq ? 0.5 * (1 - Math.cos(2 * Math.PI * (this.phase / oq))) : 0;

      const breathIn = nMid * 0.52 + nHiBand * 0.85;
      const breathRes = this.bb0 * breathIn + this.bb2 * this.bx2 - this.ba1 * this.by1 - this.ba2 * this.by2;
      this.bx2 = this.bx1; this.bx1 = breathIn; this.by2 = this.by1; this.by1 = breathRes;

      const psNoise = (breathRes * 0.82 + nHiBand * 0.18) * this.curAp * (0.45 + 0.55 * openEnv) * this.curVoicing * 0.18;
      const aspNoise = (breathRes * 0.86 + nHiBand * 0.14) * this.curAsp * 0.34;

      const fricIn = white - 0.55 * this.prevFricWhite;
      this.prevFricWhite = white;
      const fy = this.fb0 * fricIn + this.fb2 * this.fx2 - this.fa1 * this.fy1 - this.fa2 * this.fy2;
      this.fx2 = this.fx1; this.fx1 = fricIn; this.fy2 = this.fy1; this.fy1 = fy;
      const fric = fy * this.curFric * 0.62;

      const mixed = harmSum * this.curVoicing * this.cycleShimmer + psNoise + aspNoise + fric;
      const lpOut = this.lb0 * mixed + this.lb1 * this.lx1 + this.lb2 * this.lx2 - this.la1 * this.ly1 - this.la2 * this.ly2;
      this.lx2 = this.lx1; this.lx1 = mixed; this.ly2 = this.ly1; this.ly1 = lpOut;

      const dcBlocked = lpOut - this.dcState;
      this.dcState += this.dcAlpha * dcBlocked;

      const onset = this.elapsedSamples < this.onsetSamples ? this.elapsedSamples / this.onsetSamples : 1.0;
      this.elapsedSamples++;
      const sIn = dcBlocked * 0.96;
      const s2 = sIn * sIn;
      const clipped = sIn / Math.pow(1 + s2 * s2 * s2, 1 / 6);
      out[k] = clipped * vol * this.fadeGain * onset;
    }

    return true;
  }
}

registerProcessor('${PROCESSOR_NAME}', MorasynthHnmProcessor);
`;

const registeredHnmContexts = new WeakMap<BaseAudioContext, Promise<void>>();

export async function ensureHnmWorklet(ctx: BaseAudioContext): Promise<void> {
  const existing = registeredHnmContexts.get(ctx);
  if (existing) return existing;

  const promise = (async () => {
    const blob = new Blob([HNM_WORKLET_SOURCE], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    try {
      await ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  })();

  registeredHnmContexts.set(ctx, promise);
  try {
    await promise;
  } catch (err) {
    registeredHnmContexts.delete(ctx);
    throw err;
  }
}

export async function scheduleHnmFrames(
  ctx: AudioContext,
  destination: AudioNode,
  frames: AllPoleFrame[],
  params: VoiceParams
): Promise<ScheduledPlayback> {
  await ensureHnmWorklet(ctx);

  const durationSec = (frames.length * FRAME_STEP_MS) / 1000;
  const startTime = ctx.currentTime;
  const endTime = startTime + durationSec;

  const node = new AudioWorkletNode(ctx, PROCESSOR_NAME, {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [1],
  });
  node.connect(destination);

  const packed = packFramesToFloat32(frames);
  node.port.postMessage(
    {
      type: 'frames',
      buffer: packed,
      frameCount: frames.length,
      params,
    },
    [packed.buffer]
  );

  let stopped = false;
  const cleanupTimer = setTimeout(() => {
    if (stopped) return;
    stopped = true;
    try {
      node.disconnect();
    } catch {
      // Ignore
    }
  }, Math.ceil(durationSec * 1000) + 120);

  return {
    startTime,
    endTime,
    durationSec,
    stop: () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(cleanupTimer);
      try {
        node.port.postMessage({ type: 'stop' });
      } catch {
        // Ignore
      }
      setTimeout(() => {
        try {
          node.disconnect();
        } catch {
          // Ignore
        }
      }, 30);
    },
  };
}

function makeContinuousHnmFrame(
  vowel: Vowel,
  params: VoiceParams,
  vowelFormants: VowelFormantMap
): AllPoleFrame {
  const spec = getPhonemeSpec(vowel, vowelFormants);
  const shift = Math.max(0.6, Math.min(1.6, params.formantShift));
  const qScale = Math.max(0.5, Math.min(2.5, params.formantQ));
  const voicedMaster = Math.max(0, 1 - Math.max(0, params.breathiness - 0.5) * 1.9);
  return {
    f0: params.pitch,
    f: [
      spec.formants[0] * shift,
      spec.formants[1] * shift,
      spec.formants[2] * shift,
      spec.formants[3] * shift,
      spec.formants[4] * shift,
    ],
    bw: [
      spec.bandwidths[0] / qScale,
      spec.bandwidths[1] / qScale,
      spec.bandwidths[2] / qScale,
      spec.bandwidths[3] / qScale,
      spec.bandwidths[4] / qScale,
    ],
    voicing: spec.voiceGain * voicedMaster,
    openQuotient: 0.60 - params.spectralTilt * 0.18,
    aperiodicity: 0.025 + params.breathiness * 0.28,
    aspiration: 0.003 + params.breathiness * 0.24,
    nasalZeroHz: 0,
    nasalZeroDepth: 0,
    fricGain: 0,
    fricFreq: 3500,
    fricQ: 2.0,
  };
}

export class ContinuousHnmVoice {
  private node: AudioWorkletNode | null = null;
  private stopped = false;
  private currentVowel: Vowel;
  private currentParams: VoiceParams;
  private currentVowels: VowelFormantMap;

  constructor(
    ctx: AudioContext,
    destination: AudioNode,
    vowel: Vowel,
    params: VoiceParams,
    vowelFormants: VowelFormantMap
  ) {
    this.currentVowel = vowel;
    this.currentParams = { ...params };
    this.currentVowels = vowelFormants;
    void this.init(ctx, destination);
  }

  private async init(ctx: AudioContext, destination: AudioNode): Promise<void> {
    try {
      await ensureHnmWorklet(ctx);
      if (this.stopped) return;
      const node = new AudioWorkletNode(ctx, PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });
      node.connect(destination);
      this.node = node;
      node.port.postMessage({
        type: 'continuous',
        frame: makeContinuousHnmFrame(this.currentVowel, this.currentParams, this.currentVowels),
        params: this.currentParams,
      });
    } catch {
      // Worklet failed
    }
  }

  public setVowel(vowel: Vowel): void {
    if (this.stopped) return;
    this.currentVowel = vowel;
    this.node?.port.postMessage({
      type: 'update',
      frame: makeContinuousHnmFrame(this.currentVowel, this.currentParams, this.currentVowels),
    });
  }

  public updateParams(params: VoiceParams, vowelFormants?: VowelFormantMap): void {
    if (this.stopped) return;
    this.currentParams = { ...params };
    if (vowelFormants) this.currentVowels = vowelFormants;
    this.node?.port.postMessage({
      type: 'update',
      frame: makeContinuousHnmFrame(this.currentVowel, this.currentParams, this.currentVowels),
      params: this.currentParams,
    });
  }

  public stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    const node = this.node;
    this.node = null;
    if (!node) return;
    try {
      node.port.postMessage({ type: 'stop' });
    } catch {
      // Ignore
    }
    setTimeout(() => {
      try {
        node.disconnect();
      } catch {
        // Ignore
      }
    }, 30);
  }
}

import type {
  PhonemeEvent,
  PhonemeSymbol,
  UtterancePlan,
  VoiceParams,
  Vowel,
  VowelFormantMap,
} from '../types.js';
import type { ScheduledPlayback } from './formantEngine.js';
import { getPhonemeSpec } from './phonemeTable.js';

export const FRAME_STEP_MS = 5;
const PROCESSOR_NAME = 'morasynth-allpole-processor';

function softClip(x: number): number {
  const x2 = x * x;
  return x / Math.pow(1 + x2 * x2 * x2, 1 / 6);
}

export interface AllPoleFrame {
  f0: number;
  f: [number, number, number, number, number];
  bw: [number, number, number, number, number];
  voicing: number;
  openQuotient: number;
  aperiodicity: number;
  aspiration: number;
  nasalZeroHz: number;
  nasalZeroDepth: number;
  fricGain: number;
  fricFreq: number;
  fricQ: number;
}

const NASAL_ZERO_MAP: Partial<Record<PhonemeSymbol, number>> = {
  m: 950,
  my: 1050,
  n: 1350,
  ny: 1450,
  N: 1150,
};

function isNasalPhoneme(sym: PhonemeSymbol | undefined): boolean {
  return sym === 'm' || sym === 'my' || sym === 'n' || sym === 'ny' || sym === 'N';
}

function getAssimilatedNasalZero(sym: PhonemeSymbol, nextSym: PhonemeSymbol | undefined): number {
  if (sym !== 'N') return NASAL_ZERO_MAP[sym] ?? 0;
  // Moraic nasal /N/ place assimilation to following consonant
  if (!nextSym || nextSym === 'pau' || nextSym === 'sil') return 1100; // uvular [ɴ]
  if (nextSym === 'p' || nextSym === 'b' || nextSym === 'm' || nextSym === 'py' || nextSym === 'by' || nextSym === 'my') {
    return 950; // bilabial [m]
  }
  if (nextSym === 'k' || nextSym === 'g' || nextSym === 'ky' || nextSym === 'gy') {
    return 1650; // velar [ŋ]
  }
  if (
    nextSym === 't' || nextSym === 'd' || nextSym === 'n' || nextSym === 'ny' ||
    nextSym === 's' || nextSym === 'z' || nextSym === 'r' || nextSym === 'ry' ||
    nextSym === 'ts' || nextSym === 'ch' || nextSym === 'j'
  ) {
    return 1350; // alveolar [n]
  }
  return 1120;
}

function getVelarBurstFreq(sym: PhonemeSymbol, nextSym: PhonemeSymbol | undefined, baseFreq: number): number {
  if (sym === 'h' || sym === 'hy') {
    // Japanese /h/ allophones: [ç] before i, [ɸ] before u, glottal [h] elsewhere
    if (sym === 'hy' || nextSym === 'i') return 3200;
    if (nextSym === 'u') return 1650;
    return 2200;
  }
  if (sym !== 'k' && sym !== 'g' && sym !== 'ky' && sym !== 'gy') return baseFreq;
  if (sym === 'ky' || sym === 'gy' || nextSym === 'i' || nextSym === 'e') return 2850;
  if (nextSym === 'o' || nextSym === 'u') return 1550;
  return 1850;
}

/**
 * True Liljencrants-Fant (LF) glottal flow derivative (Fant 1995 Rd parameterization)
 * with smooth exponential return phase Ta. Continuous at 0, te, and 1.
 */
function evalLFDerivative(p: number, oq: number): number {
  const phase = p - Math.floor(p);
  const te = Math.max(0.32, Math.min(0.78, oq));
  const rd = 0.35 + ((te - 0.32) / 0.46) * 1.95;
  const ta = Math.max(0.012, Math.min(0.18, -0.008 + 0.046 * rd));
  const tp = te * (0.70 + 0.06 * Math.min(1, rd / 2));

  if (phase < te) {
    const omega = Math.PI / tp;
    const sinTe = Math.sin(omega * te);
    const alpha = (2.1 - 0.55 * Math.min(2.2, rd)) / te;
    const denom = Math.exp(alpha * te) * sinTe;
    const scale = Math.abs(denom) > 1e-4 ? -1.0 / denom : 1.0;
    return scale * Math.exp(alpha * phase) * Math.sin(omega * phase);
  }
  const rem = Math.max(0.02, 1.0 - te);
  const expEnd = Math.exp(-rem / ta);
  return -(Math.exp(-(phase - te) / ta) - expEnd) / Math.max(1e-5, 1.0 - expEnd);
}

/**
 * Paradigm A: Builds 5ms All-Pole + Pitch-Synchronous Noise control frames directly from UtterancePlan.
 */
export function buildParadigmAFrames(
  plan: UtterancePlan,
  params: VoiceParams,
  vowelFormants: VowelFormantMap
): AllPoleFrame[] {
  const speed = Math.max(0.5, Math.min(2.0, params.speed));
  const shift = Math.max(0.6, Math.min(1.6, params.formantShift));
  const qScale = Math.max(0.5, Math.min(2.5, params.formantQ));
  const baseOq = 0.62 - params.spectralTilt * 0.18;
  const voicedMaster = Math.max(0, 1 - Math.max(0, params.breathiness - 0.5) * 1.9);
  const baseAperiodicity = 0.025 + params.breathiness * 0.28;
  const baseAsp = 0.003 + params.breathiness * 0.24;

  const frames: AllPoleFrame[] = [];
  const phonemes = plan.phonemes;
  if (phonemes.length === 0) return frames;

  let accMs = 0;
  let emittedFrames = 0;
  for (let i = 0; i < phonemes.length; i++) {
    const ev: PhonemeEvent = phonemes[i];
    const spec = getPhonemeSpec(ev.symbol, vowelFormants);
    const durMs = Math.max(10, ev.durationMs / speed);
    accMs += durMs;
    const targetEnd = Math.max(emittedFrames + 1, Math.round(accMs / FRAME_STEP_MS));
    const numFrames = targetEnd - emittedFrames;
    emittedFrames = targetEnd;
    const nextSymForN = i < phonemes.length - 1 ? phonemes[i + 1].symbol : undefined;
    const nasalHz = getAssimilatedNasalZero(ev.symbol, nextSymForN);

    for (let k = 0; k < numFrames; k++) {
      const pos = numFrames > 1 ? k / (numFrames - 1) : 0;
      const f0 = Math.max(55, Math.min(580, ev.f0Start + (ev.f0End - ev.f0Start) * pos));

      let voicing = spec.voiceGain * voicedMaster;
      let aspiration = spec.category === 'vowel' ? baseAsp : baseAsp * 0.4;
      let aperiodicity = baseAperiodicity;
      let fricGain = 0;

      if (spec.category === 'pause' || spec.category === 'sokuon') {
        voicing = 0;
        aspiration = 0;
        aperiodicity = 0;
      } else if (spec.category === 'vowel' && ev.devoiced) {
        voicing = 0;
        aspiration = 0.32;
        aperiodicity = 0.0;
      } else if (spec.category === 'plosive' || spec.category === 'affricate') {
        const cr = spec.closureRatio ?? 0.5;
        const br = spec.burstRatio ?? 0.25;
        if (pos < cr) {
          voicing = spec.voiced ? spec.voiceGain * 0.38 * voicedMaster : 0;
          aspiration = 0;
          aperiodicity = 0.04;
        } else if (pos < cr + br) {
          voicing = spec.voiced ? spec.voiceGain * voicedMaster : 0;
          fricGain = (spec.noiseGain ?? 0.45) * 0.38;
          aspiration = 0.08;
        } else {
          voicing = spec.voiced ? spec.voiceGain * voicedMaster : 0;
          aspiration = 0.06;
        }
      } else if (spec.category === 'fricative') {
        voicing = spec.voiced ? spec.voiceGain * voicedMaster : 0;
        fricGain = (spec.noiseGain ?? 0.45) * (spec.symbol === 'h' || spec.symbol === 'hy' ? 0.16 : 0.28);
        aspiration = spec.symbol === 'h' || spec.symbol === 'hy' ? 0.22 : 0.04;
      }

      // Coarticulated nasal bleed on vowel edges adjacent to nasals
      const prevSym = i > 0 ? phonemes[i - 1].symbol : undefined;
      const nextSym = i < phonemes.length - 1 ? phonemes[i + 1].symbol : undefined;
      let frameNasalHz = nasalHz > 0 ? nasalHz * shift : 0;
      let frameNasalDepth = nasalHz > 0 ? 0.88 : 0;
      if (spec.category === 'vowel' && !ev.devoiced) {
        const bleedPrev = isNasalPhoneme(prevSym) ? Math.max(0, 1 - pos * 2.2) : 0;
        const bleedNext = isNasalPhoneme(nextSym) ? Math.max(0, (pos - 0.55) / 0.45) : 0;
        const bleed = Math.max(bleedPrev, bleedNext);
        if (bleed > 0.05) {
          frameNasalHz = 1150 * shift;
          frameNasalDepth = bleed * 0.28;
        }
      }
      const burstFreq = getVelarBurstFreq(ev.symbol, nextSym, spec.noiseFreq ?? 3600);

      frames.push({
        f0,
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
        voicing,
        openQuotient: baseOq,
        aperiodicity,
        aspiration,
        nasalZeroHz: frameNasalHz,
        nasalZeroDepth: frameNasalDepth,
        fricGain,
        fricFreq: burstFreq * Math.pow(shift, 0.4),
        fricQ: spec.noiseQ ?? 2.2,
      });
    }
  }

  const smoothCoeff = Math.max(0.12, 0.45 - params.coarticulation * 0.28);
  for (let i = 1; i < frames.length; i++) {
    const prev = frames[i - 1];
    const curr = frames[i];
    for (let m = 0; m < 5; m++) {
      curr.f[m] = prev.f[m] + smoothCoeff * (curr.f[m] - prev.f[m]);
      curr.bw[m] = prev.bw[m] + smoothCoeff * (curr.bw[m] - prev.bw[m]);
    }
    curr.voicing = prev.voicing + 0.55 * (curr.voicing - prev.voicing);
  }

  for (let t = 0; t < 4; t++) {
    const last = frames[frames.length - 1];
    const fade = (3 - t) / 4;
    frames.push({
      ...last,
      f: [...last.f] as AllPoleFrame['f'],
      bw: [...last.bw] as AllPoleFrame['bw'],
      voicing: last.voicing * fade,
      aspiration: last.aspiration * fade,
      fricGain: last.fricGain * fade,
    });
  }

  return frames;
}

interface FilterTargets {
  a1: Float64Array;
  a2: Float64Array;
  g: Float64Array;
  nb1: number;
  nb2: number;
  ng: number;
  nMix: number;
  fb0: number;
  fb2: number;
  fa1: number;
  fa2: number;
  f0: number;
  oq: number;
  voicing: number;
  aperiodicity: number;
  aspiration: number;
  fricGain: number;
}

function computeFilterTargets(frame: AllPoleFrame, sr: number): FilterTargets {
  const a1 = new Float64Array(5);
  const a2 = new Float64Array(5);
  const g = new Float64Array(5);

  for (let i = 0; i < 5; i++) {
    const f = Math.max(50, Math.min(sr * 0.44, frame.f[i]));
    const bw = Math.max(40, Math.min(600, frame.bw[i]));
    const r = Math.exp((-Math.PI * bw) / sr);
    const w = (2 * Math.PI * f) / sr;
    a1[i] = -2 * r * Math.cos(w);
    a2[i] = r * r;
    g[i] = 1 + a1[i] + a2[i];
  }

  const nMix = Math.max(0, Math.min(1, frame.nasalZeroDepth));
  const zHz = frame.nasalZeroHz > 100 ? frame.nasalZeroHz : 1150;
  const rz = 0.78 + 0.14 * nMix;
  const wz = (2 * Math.PI * Math.min(sr * 0.44, zHz)) / sr;
  const nb1 = -2 * rz * Math.cos(wz);
  const nb2 = rz * rz;
  const dc = 1 + nb1 + nb2;
  const ng = dc > 0.08 ? 1 / dc : 1;

  const ff = Math.max(300, Math.min(sr * 0.44, frame.fricFreq));
  const fq = Math.max(0.7, frame.fricQ);
  const w0 = (2 * Math.PI * ff) / sr;
  const alpha = Math.sin(w0) / (2 * fq);
  const a0 = 1 + alpha;

  return {
    a1,
    a2,
    g,
    nb1,
    nb2,
    ng,
    nMix,
    fb0: alpha / a0,
    fb2: -alpha / a0,
    fa1: (-2 * Math.cos(w0)) / a0,
    fa2: (1 - alpha) / a0,
    f0: Math.max(50, Math.min(580, frame.f0)),
    oq: Math.max(0.32, Math.min(0.78, frame.openQuotient)),
    voicing: frame.voicing,
    aperiodicity: frame.aperiodicity,
    aspiration: frame.aspiration,
    fricGain: frame.fricGain,
  };
}

/**
 * Pure-JS True 5-Stage All-Pole Cascade + Pitch-Synchronous Noise DSP synthesizer
 * with full per-sample coefficient & parameter interpolation (zero 5ms boundary clicks/pops).
 */
export class AllPoleSynth {
  private readonly sr: number;
  private readonly a1 = new Float64Array(5);
  private readonly a2 = new Float64Array(5);
  private readonly g = new Float64Array(5);
  private readonly y1 = new Float64Array(5);
  private readonly y2 = new Float64Array(5);

  private nx1 = 0;
  private nx2 = 0;
  private nb1 = 0;
  private nb2 = 0;
  private ng = 1;
  private nMix = 0;

  private fb0 = 0;
  private fb2 = 0;
  private fa1 = 0;
  private fa2 = 0;
  private fx1 = 0;
  private fx2 = 0;
  private fy1 = 0;
  private fy2 = 0;

  private curF0 = 200;
  private curOq = 0.54;
  private curVoicing = 0;
  private curAperiodicity = 0.08;
  private curAspiration = 0;
  private curFricGain = 0;

  private phase = 0;
  private vibPhase = 0;
  private dcState = 0;
  private lpOut1 = 0;
  private lpOut2 = 0;
  // 3-band noise splitter states for multi-band pitch-synchronous aperiodicity
  private nLoState = 0;
  private nMidState = 0;
  private nHiLp1 = 0;
  private nHiLp2 = 0;
  // 2-pole + 1-zero frication zero state
  private prevFricWhite = 0;
  // Piriform fossa anti-resonance notch (~4.4 kHz) state
  private px1 = 0;
  private px2 = 0;
  private py1 = 0;
  private py2 = 0;
  // Higher-Pole Correction (HPC) gentle high-shelf (~3.1 kHz) state
  private hpcY1 = 0;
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

  private snapToTarget(t: FilterTargets): void {
    for (let i = 0; i < 5; i++) {
      this.a1[i] = t.a1[i];
      this.a2[i] = t.a2[i];
      this.g[i] = t.g[i];
    }
    this.nb1 = t.nb1;
    this.nb2 = t.nb2;
    this.ng = t.ng;
    this.nMix = t.nMix;
    this.fb0 = t.fb0;
    this.fb2 = t.fb2;
    this.fa1 = t.fa1;
    this.fa2 = t.fa2;
    this.curF0 = t.f0;
    this.curOq = t.oq;
    this.curVoicing = t.voicing;
    this.curAperiodicity = t.aperiodicity;
    this.curAspiration = t.aspiration;
    this.curFricGain = t.fricGain;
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
    const lpAlpha = 1 - Math.exp((-2 * Math.PI * 9000) / this.sr);
    const dcAlpha = 1 - Math.exp((-2 * Math.PI * 28) / this.sr);
    const modSmooth = 1 - Math.exp(-1 / (this.sr * 0.0025));
    const onsetSamples = Math.max(1, Math.floor(this.sr * 0.012));

    // Piriform fossa anti-resonance notch (~4.4 kHz * formantShift, Q=3.6, -10 dB)
    const pFreq = Math.max(2800, Math.min(this.sr * 0.42, 4400 * Math.max(0.6, Math.min(1.6, params.formantShift))));
    const pW0 = (2 * Math.PI * pFreq) / this.sr;
    const pAlpha = Math.sin(pW0) / (2 * 3.6);
    const pA0 = 1 + pAlpha;
    const pb0 = 1 / pA0;
    const pb1 = (-2 * Math.cos(pW0)) / pA0;
    const pb2 = 1 / pA0;
    const pa1 = pb1;
    const pa2 = (1 - pAlpha) / pA0;

    // Higher-Pole Correction (HPC): gentle +2.2 dB emphasis above ~3.1 kHz
    const hpcCut = 1 - Math.exp((-2 * Math.PI * 3100) / this.sr);
    // 3-band noise crossover cutoffs (1.6 kHz / 3.4 kHz) + 6.2 kHz upper LPF
    const nLoCut = 1 - Math.exp((-2 * Math.PI * 1600) / this.sr);
    const nMidCut = 1 - Math.exp((-2 * Math.PI * 3400) / this.sr);
    const nHiCut = 1 - Math.exp((-2 * Math.PI * 6200) / this.sr);

    this.snapToTarget(computeFilterTargets(frames[0], this.sr));

    const dA1 = new Float64Array(5);
    const dA2 = new Float64Array(5);
    const dG = new Float64Array(5);

    let writeIdx = 0;
    for (let fIdx = 0; fIdx < frames.length; fIdx++) {
      const nextFrame = frames[Math.min(frames.length - 1, fIdx + 1)];
      const tgt = computeFilterTargets(nextFrame, this.sr);
      const invSpf = 1 / samplesPerFrame;

      for (let m = 0; m < 5; m++) {
        dA1[m] = (tgt.a1[m] - this.a1[m]) * invSpf;
        dA2[m] = (tgt.a2[m] - this.a2[m]) * invSpf;
        dG[m] = (tgt.g[m] - this.g[m]) * invSpf;
      }
      const dNb1 = (tgt.nb1 - this.nb1) * invSpf;
      const dNb2 = (tgt.nb2 - this.nb2) * invSpf;
      const dNg = (tgt.ng - this.ng) * invSpf;
      const dNMix = (tgt.nMix - this.nMix) * invSpf;
      const dFb0 = (tgt.fb0 - this.fb0) * invSpf;
      const dFb2 = (tgt.fb2 - this.fb2) * invSpf;
      const dFa1 = (tgt.fa1 - this.fa1) * invSpf;
      const dFa2 = (tgt.fa2 - this.fa2) * invSpf;
      const dF0 = (tgt.f0 - this.curF0) * invSpf;
      const dOq = (tgt.oq - this.curOq) * invSpf;
      const dVoicing = (tgt.voicing - this.curVoicing) * invSpf;
      const dAp = (tgt.aperiodicity - this.curAperiodicity) * invSpf;
      const dAsp = (tgt.aspiration - this.curAspiration) * invSpf;
      const dFric = (tgt.fricGain - this.curFricGain) * invSpf;

      for (let s = 0; s < samplesPerFrame && writeIdx < totalSamples; s++) {
        // Per-sample smooth interpolation (eliminates all 5ms boundary pop clicks!)
        for (let m = 0; m < 5; m++) {
          this.a1[m] += dA1[m];
          this.a2[m] += dA2[m];
          this.g[m] += dG[m];
        }
        this.nb1 += dNb1;
        this.nb2 += dNb2;
        this.ng += dNg;
        this.nMix += dNMix;
        this.fb0 += dFb0;
        this.fb2 += dFb2;
        this.fa1 += dFa1;
        this.fa2 += dFa2;
        this.curF0 += dF0;
        this.curOq += dOq;
        this.curVoicing += dVoicing;
        this.curAperiodicity += dAp;
        this.curAspiration += dAsp;
        this.curFricGain += dFric;

        this.vibPhase += (2 * Math.PI * vibRate) / this.sr;
        const vib = Math.sin(this.vibPhase) * this.curF0 * 0.06 * vibDepth;
        this.cycleJitter += modSmooth * (this.targetJitter - this.cycleJitter);
        this.cycleShimmer += modSmooth * (this.targetShimmer - this.cycleShimmer);
        const f0 = Math.max(50, (this.curF0 + vib) * this.cycleJitter);

        const dPhase = f0 / this.sr;
        this.phase += dPhase;
        if (this.phase >= 1) {
          this.phase -= 1;
          // 1/f (pink) filtered organic cycle jitter + smoothed cycle shimmer
          this.jitterPink = 0.65 * this.jitterPink + 0.35 * this.nextNoise();
          this.shimmerPink = 0.65 * this.shimmerPink + 0.35 * this.nextNoise();
          this.targetJitter = 1 + this.jitterPink * jitAmount * 1.35;
          this.targetShimmer = Math.max(0.75, 1 + this.shimmerPink * shimAmount);
        }

        const oq = Math.max(0.32, Math.min(0.78, this.curOq));
        // 2x-oversampled true LF glottal flow derivative (includes return phase Ta & lip radiation)
        const lf1 = evalLFDerivative(this.phase - 0.5 * dPhase + 1, oq);
        const lf2 = evalLFDerivative(this.phase, oq);
        const gDeriv = 0.5 * (lf1 + lf2) * this.cycleShimmer;

        // C1-continuous raised-cosine glottal open-phase envelope
        const openEnv = this.phase < oq ? 0.5 * (1 - Math.cos(2 * Math.PI * (this.phase / oq))) : 0;

        // Band-limited 3-band pitch-synchronous aperiodicity (no ultrasonic hiss!)
        const white = this.nextNoise();
        this.nLoState += nLoCut * (white - this.nLoState);
        this.nMidState += nMidCut * (white - this.nMidState);
        const nMid = this.nMidState - this.nLoState;
        const nHiRaw = white - this.nMidState;
        this.nHiLp1 += nHiCut * (nHiRaw - this.nHiLp1);
        this.nHiLp2 += nHiCut * (this.nHiLp1 - this.nHiLp2);
        const nHiBand = this.nHiLp2;
        const shapedNoise = this.nLoState * 0.04 + nMid * 0.38 + nHiBand * 0.85;
        const psNoise = shapedNoise * this.curAperiodicity * (0.45 + 0.55 * openEnv) * 0.22;
        const steadyAsp = (nMid * 0.48 + nHiBand * 0.78) * this.curAspiration * 0.24;

        let x = gDeriv * this.curVoicing * 0.42 + psNoise * this.curVoicing * 1.05 + steadyAsp * 1.15;
        // Stage 0 (F1): subtle glottal-open-phase bandwidth widening (subglottal coupling)
        const f1Damp = 1 - openEnv * 0.022;
        const y0 = this.g[0] * x - (this.a1[0] * f1Damp) * this.y1[0] - (this.a2[0] * f1Damp * f1Damp) * this.y2[0];
        this.y2[0] = this.y1[0];
        this.y1[0] = Math.max(-8, Math.min(8, y0));
        x = this.y1[0];

        for (let m = 1; m < 5; m++) {
          const y = this.g[m] * x - this.a1[m] * this.y1[m] - this.a2[m] * this.y2[m];
          this.y2[m] = this.y1[m];
          this.y1[m] = Math.max(-8, Math.min(8, y));
          x = this.y1[m];
        }

        // Smooth crossfaded Nasal Anti-Formant (zero pop on nasal <-> oral transitions!)
        const nasalFiltered = (x + this.nb1 * this.nx1 + this.nb2 * this.nx2) * this.ng;
        this.nx2 = this.nx1;
        this.nx1 = x;
        x = x * (1 - this.nMix) + nasalFiltered * this.nMix;

        // Piriform fossa anti-resonance notch (~4.4 kHz, 68% depth for natural warmth)
        const py = pb0 * x + pb1 * this.px1 + pb2 * this.px2 - pa1 * this.py1 - pa2 * this.py2;
        this.px2 = this.px1;
        this.px1 = x;
        this.py2 = this.py1;
        this.py1 = py;
        x = x * 0.32 + py * 0.68;

        // Higher-Pole Correction (HPC): gentle high-frequency compensation for poles above F5
        this.hpcY1 += hpcCut * (x - this.hpcY1);
        const hpcHigh = x - this.hpcY1;
        x = x + hpcHigh * 0.24;

        // 2-pole + 1-zero consonant frication shaper (high-pass zero sharpens /s, sh/ & bursts)
        const fricIn = white - 0.55 * this.prevFricWhite;
        this.prevFricWhite = white;
        const fy =
          this.fb0 * fricIn +
          this.fb2 * this.fx2 -
          this.fa1 * this.fy1 -
          this.fa2 * this.fy2;
        this.fx2 = this.fx1;
        this.fx1 = fricIn;
        this.fy2 = this.fy1;
        this.fy1 = fy;
        const fric = fy * this.curFricGain * 0.62;

        const mixed = x * 1.15 + fric;
        // 2-stage LPF (~9 kHz) + DC blocker (~28 Hz)
        this.lpOut1 += lpAlpha * (mixed - this.lpOut1);
        this.lpOut2 += lpAlpha * (this.lpOut1 - this.lpOut2);
        const dcBlocked = this.lpOut2 - this.dcState;
        this.dcState += dcAlpha * dcBlocked;

        const onset = writeIdx < onsetSamples ? writeIdx / onsetSamples : 1.0;
        out[writeIdx++] = softClip(dcBlocked * 0.96) * vol * onset;
      }
    }

    return out;
  }
}

const WORKLET_SOURCE = `
class MorasynthAllPoleProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.a1 = new Float64Array(5);
    this.a2 = new Float64Array(5);
    this.g = new Float64Array(5);
    this.dA1 = new Float64Array(5);
    this.dA2 = new Float64Array(5);
    this.dG = new Float64Array(5);
    this.tA1 = new Float64Array(5);
    this.tA2 = new Float64Array(5);
    this.tG = new Float64Array(5);
    this.y1 = new Float64Array(5);
    this.y2 = new Float64Array(5);

    this.nx1 = 0; this.nx2 = 0;
    this.nb1 = 0; this.nb2 = 0; this.ng = 1; this.nMix = 0;
    this.dNb1 = 0; this.dNb2 = 0; this.dNg = 0; this.dNMix = 0;
    this.fb0 = 0; this.fb2 = 0; this.fa1 = 0; this.fa2 = 0;
    this.dFb0 = 0; this.dFb2 = 0; this.dFa1 = 0; this.dFa2 = 0;
    this.fx1 = 0; this.fx2 = 0; this.fy1 = 0; this.fy2 = 0;

    this.curF0 = 200; this.curOq = 0.54; this.curVoicing = 0;
    this.curAp = 0.08; this.curAsp = 0; this.curFric = 0;
    this.dF0 = 0; this.dOq = 0; this.dVoicing = 0;
    this.dAp = 0; this.dAsp = 0; this.dFric = 0;

    this.tF0 = 200; this.tOq = 0.54; this.tVoicing = 0;
    this.tAp = 0.08; this.tAsp = 0; this.tFric = 0;

    this.phase = 0;
    this.vibPhase = 0;
    this.dcState = 0;
    this.lpOut1 = 0;
    this.lpOut2 = 0;
    this.nLoState = 0;
    this.nMidState = 0;
    this.nHiLp1 = 0;
    this.nHiLp2 = 0;
    this.prevFricWhite = 0;
    this.px1 = 0; this.px2 = 0; this.py1 = 0; this.py2 = 0;
    this.hpcY1 = 0;
    this.rng = 0x5f3759df;
    this.jitterPink = 0;
    this.shimmerPink = 0;
    this.targetJitter = 1.0;
    this.targetShimmer = 1.0;
    this.cycleJitter = 1.0;
    this.cycleShimmer = 1.0;
    this.lpAlpha = 1 - Math.exp((-2 * Math.PI * 9000) / sampleRate);
    this.dcAlpha = 1 - Math.exp((-2 * Math.PI * 28) / sampleRate);
    this.hpcCut = 1 - Math.exp((-2 * Math.PI * 3100) / sampleRate);
    this.nLoCut = 1 - Math.exp((-2 * Math.PI * 1600) / sampleRate);
    this.nMidCut = 1 - Math.exp((-2 * Math.PI * 3400) / sampleRate);
    this.nHiCut = 1 - Math.exp((-2 * Math.PI * 6200) / sampleRate);
    this.modSmooth = 1 - Math.exp(-1 / (sampleRate * 0.0025));
    this.sAlpha = 1 - Math.exp(-1 / (sampleRate * 0.006));

    this.mode = 'idle';
    this.frames = [];
    this.frameIdx = 0;
    this.sampleInFrame = 0;
    this.samplesPerFrame = Math.max(1, Math.round((${FRAME_STEP_MS} / 1000) * sampleRate));
    this.elapsedSamples = 0;
    this.onsetSamples = Math.max(1, Math.floor(sampleRate * 0.012));
    this.stopping = false;
    this.fadeGain = 1.0;
    this.params = { vibratoRate: 5.2, vibratoDepth: 0.06, jitter: 0.1, shimmer: 0.1, volume: 0.85 };

    this.port.onmessage = (ev) => {
      const msg = ev.data;
      if (!msg) return;
      if (msg.type === 'frames') {
        this.mode = 'frames';
        this.frames = msg.frames || [];
        this.frameIdx = 0;
        this.sampleInFrame = 0;
        this.elapsedSamples = 0;
        this.params = { ...this.params, ...msg.params };
        this.stopping = false;
        this.fadeGain = 1.0;
        if (this.frames.length > 0) {
          this.snapTarget(this.calcTarget(this.frames[0]));
          this.prepareRamp(this.frames[Math.min(1, this.frames.length - 1)]);
        }
      } else if (msg.type === 'continuous') {
        this.mode = 'continuous';
        this.elapsedSamples = 0;
        if (msg.params) this.params = { ...this.params, ...msg.params };
        this.stopping = false;
        this.fadeGain = 1.0;
        if (msg.frame) {
          const t = this.calcTarget(msg.frame);
          this.snapTarget(t);
          this.setContinuousTarget(t);
        }
      } else if (msg.type === 'update') {
        if (msg.params) this.params = { ...this.params, ...msg.params };
        if (msg.frame) {
          this.setContinuousTarget(this.calcTarget(msg.frame));
        }
      } else if (msg.type === 'stop') {
        this.stopping = true;
      }
    };
  }

  evalLF(p, oq) {
    const phase = p - Math.floor(p);
    const te = Math.max(0.32, Math.min(0.78, oq));
    const rd = 0.35 + ((te - 0.32) / 0.46) * 1.95;
    const ta = Math.max(0.012, Math.min(0.18, -0.008 + 0.046 * rd));
    const tp = te * (0.70 + 0.06 * Math.min(1, rd / 2));
    if (phase < te) {
      const omega = Math.PI / tp;
      const sinTe = Math.sin(omega * te);
      const alpha = (2.1 - 0.55 * Math.min(2.2, rd)) / te;
      const denom = Math.exp(alpha * te) * sinTe;
      const scale = Math.abs(denom) > 1e-4 ? -1.0 / denom : 1.0;
      return scale * Math.exp(alpha * phase) * Math.sin(omega * phase);
    }
    const rem = Math.max(0.02, 1.0 - te);
    const expEnd = Math.exp(-rem / ta);
    return -(Math.exp(-(phase - te) / ta) - expEnd) / Math.max(1e-5, 1.0 - expEnd);
  }

  nextNoise() {
    let s = this.rng;
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    this.rng = s;
    return ((s >>> 0) / 0xffffffff) * 2 - 1;
  }

  calcTarget(frame) {
    const a1 = new Float64Array(5);
    const a2 = new Float64Array(5);
    const g = new Float64Array(5);
    for (let i = 0; i < 5; i++) {
      const f = Math.max(50, Math.min(sampleRate * 0.44, frame.f[i]));
      const bw = Math.max(40, Math.min(600, frame.bw[i]));
      const r = Math.exp((-Math.PI * bw) / sampleRate);
      const w = (2 * Math.PI * f) / sampleRate;
      a1[i] = -2 * r * Math.cos(w);
      a2[i] = r * r;
      g[i] = 1 + a1[i] + a2[i];
    }
    const nMix = Math.max(0, Math.min(1, frame.nasalZeroDepth || 0));
    const zHz = frame.nasalZeroHz > 100 ? frame.nasalZeroHz : 1150;
    const rz = 0.78 + 0.14 * nMix;
    const wz = (2 * Math.PI * Math.min(sampleRate * 0.44, zHz)) / sampleRate;
    const nb1 = -2 * rz * Math.cos(wz);
    const nb2 = rz * rz;
    const dc = 1 + nb1 + nb2;
    const ng = dc > 0.08 ? 1 / dc : 1;

    const ff = Math.max(300, Math.min(sampleRate * 0.44, frame.fricFreq || 3500));
    const fq = Math.max(0.7, frame.fricQ || 2.0);
    const w0 = (2 * Math.PI * ff) / sampleRate;
    const alpha = Math.sin(w0) / (2 * fq);
    const a0 = 1 + alpha;
    return {
      a1, a2, g, nb1, nb2, ng, nMix,
      fb0: alpha / a0, fb2: -alpha / a0, fa1: (-2 * Math.cos(w0)) / a0, fa2: (1 - alpha) / a0,
      f0: Math.max(50, Math.min(580, frame.f0)),
      oq: Math.max(0.32, Math.min(0.78, frame.openQuotient)),
      voicing: frame.voicing,
      ap: frame.aperiodicity,
      asp: frame.aspiration,
      fric: frame.fricGain,
    };
  }

  snapTarget(t) {
    for (let i = 0; i < 5; i++) {
      this.a1[i] = t.a1[i]; this.a2[i] = t.a2[i]; this.g[i] = t.g[i];
    }
    this.nb1 = t.nb1; this.nb2 = t.nb2; this.ng = t.ng; this.nMix = t.nMix;
    this.fb0 = t.fb0; this.fb2 = t.fb2; this.fa1 = t.fa1; this.fa2 = t.fa2;
    this.curF0 = t.f0; this.curOq = t.oq; this.curVoicing = t.voicing;
    this.curAp = t.ap; this.curAsp = t.asp; this.curFric = t.fric;
  }

  setContinuousTarget(t) {
    for (let i = 0; i < 5; i++) {
      this.tA1[i] = t.a1[i]; this.tA2[i] = t.a2[i]; this.tG[i] = t.g[i];
    }
    this.tF0 = t.f0; this.tOq = t.oq; this.tVoicing = t.voicing;
    this.tAp = t.ap; this.tAsp = t.asp; this.tFric = t.fric;
  }

  prepareRamp(nextFrame) {
    const t = this.calcTarget(nextFrame);
    const inv = 1 / this.samplesPerFrame;
    for (let m = 0; m < 5; m++) {
      this.dA1[m] = (t.a1[m] - this.a1[m]) * inv;
      this.dA2[m] = (t.a2[m] - this.a2[m]) * inv;
      this.dG[m] = (t.g[m] - this.g[m]) * inv;
    }
    this.dNb1 = (t.nb1 - this.nb1) * inv;
    this.dNb2 = (t.nb2 - this.nb2) * inv;
    this.dNg = (t.ng - this.ng) * inv;
    this.dNMix = (t.nMix - this.nMix) * inv;
    this.dFb0 = (t.fb0 - this.fb0) * inv;
    this.dFb2 = (t.fb2 - this.fb2) * inv;
    this.dFa1 = (t.fa1 - this.fa1) * inv;
    this.dFa2 = (t.fa2 - this.fa2) * inv;
    this.dF0 = (t.f0 - this.curF0) * inv;
    this.dOq = (t.oq - this.curOq) * inv;
    this.dVoicing = (t.voicing - this.curVoicing) * inv;
    this.dAp = (t.ap - this.curAp) * inv;
    this.dAsp = (t.asp - this.curAsp) * inv;
    this.dFric = (t.fric - this.curFric) * inv;
  }

  process(_inputs, outputs) {
    const out = outputs[0]?.[0];
    if (!out) return false;
    if (this.mode === 'idle') {
      out.fill(0);
      return true;
    }

    const p = this.params;
    const vol = p.volume * 0.92;
    const jitAmount = 0.001 + (p.jitter ?? 0.1) * 0.008;
    const shimAmount = 0.004 + (p.shimmer ?? 0.1) * 0.09;
    const pFreq = Math.max(2800, Math.min(sampleRate * 0.42, 4400 * Math.max(0.6, Math.min(1.6, p.formantShift ?? 1.0))));
    const pW0 = (2 * Math.PI * pFreq) / sampleRate;
    const pAlpha = Math.sin(pW0) / (2 * 3.6);
    const pA0 = 1 + pAlpha;
    const pb0 = 1 / pA0;
    const pb1 = (-2 * Math.cos(pW0)) / pA0;
    const pb2 = 1 / pA0;
    const pa1 = pb1;
    const pa2 = (1 - pAlpha) / pA0;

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
        if (this.frameIdx >= this.frames.length) {
          out.fill(0, k);
          this.mode = 'idle';
          return false;
        }
        for (let m = 0; m < 5; m++) {
          this.a1[m] += this.dA1[m];
          this.a2[m] += this.dA2[m];
          this.g[m] += this.dG[m];
        }
        this.nb1 += this.dNb1; this.nb2 += this.dNb2;
        this.ng += this.dNg; this.nMix += this.dNMix;
        this.fb0 += this.dFb0; this.fb2 += this.dFb2;
        this.fa1 += this.dFa1; this.fa2 += this.dFa2;
        this.curF0 += this.dF0; this.curOq += this.dOq;
        this.curVoicing += this.dVoicing; this.curAp += this.dAp;
        this.curAsp += this.dAsp; this.curFric += this.dFric;

        this.sampleInFrame++;
        if (this.sampleInFrame >= this.samplesPerFrame) {
          this.sampleInFrame = 0;
          this.frameIdx++;
          if (this.frameIdx < this.frames.length) {
            const nextF = this.frames[Math.min(this.frames.length - 1, this.frameIdx + 1)];
            this.prepareRamp(nextF);
          }
        }
      } else {
        const sAlpha = this.sAlpha;
        for (let m = 0; m < 5; m++) {
          this.a1[m] += sAlpha * (this.tA1[m] - this.a1[m]);
          this.a2[m] += sAlpha * (this.tA2[m] - this.a2[m]);
          this.g[m] += sAlpha * (this.tG[m] - this.g[m]);
        }
        this.curF0 += sAlpha * (this.tF0 - this.curF0);
        this.curOq += sAlpha * (this.tOq - this.curOq);
        this.curVoicing += sAlpha * (this.tVoicing - this.curVoicing);
        this.curAp += sAlpha * (this.tAp - this.curAp);
        this.curAsp += sAlpha * (this.tAsp - this.curAsp);
        this.curFric += sAlpha * (this.tFric - this.curFric);
      }

      const oq = Math.max(0.32, Math.min(0.78, this.curOq));
      this.vibPhase += (2 * Math.PI * p.vibratoRate) / sampleRate;
      const vib = Math.sin(this.vibPhase) * this.curF0 * 0.06 * p.vibratoDepth;
      this.cycleJitter += this.modSmooth * (this.targetJitter - this.cycleJitter);
      this.cycleShimmer += this.modSmooth * (this.targetShimmer - this.cycleShimmer);
      const f0 = Math.max(50, (this.curF0 + vib) * this.cycleJitter);

      const dPhase = f0 / sampleRate;
      this.phase += dPhase;
      if (this.phase >= 1) {
        this.phase -= 1;
        this.jitterPink = 0.65 * this.jitterPink + 0.35 * this.nextNoise();
        this.shimmerPink = 0.65 * this.shimmerPink + 0.35 * this.nextNoise();
        this.targetJitter = 1 + this.jitterPink * jitAmount * 1.35;
        this.targetShimmer = Math.max(0.75, 1 + this.shimmerPink * shimAmount);
      }

      const lf1 = this.evalLF(this.phase - 0.5 * dPhase + 1, oq);
      const lf2 = this.evalLF(this.phase, oq);
      const gDeriv = 0.5 * (lf1 + lf2) * this.cycleShimmer;

      const openEnv = this.phase < oq ? 0.5 * (1 - Math.cos(2 * Math.PI * (this.phase / oq))) : 0;

      const white = this.nextNoise();
      this.nLoState += this.nLoCut * (white - this.nLoState);
      this.nMidState += this.nMidCut * (white - this.nMidState);
      const nMid = this.nMidState - this.nLoState;
      const nHiRaw = white - this.nMidState;
      this.nHiLp1 += this.nHiCut * (nHiRaw - this.nHiLp1);
      this.nHiLp2 += this.nHiCut * (this.nHiLp1 - this.nHiLp2);
      const nHiBand = this.nHiLp2;
      const shapedNoise = this.nLoState * 0.04 + nMid * 0.38 + nHiBand * 0.85;
      const psNoise = shapedNoise * this.curAp * (0.45 + 0.55 * openEnv) * 0.22;
      const steadyAsp = (nMid * 0.48 + nHiBand * 0.78) * this.curAsp * 0.24;

      let x = gDeriv * this.curVoicing * 0.42 + psNoise * this.curVoicing * 1.05 + steadyAsp * 1.15;
      const f1Damp = 1 - openEnv * 0.022;
      const y0 = this.g[0] * x - (this.a1[0] * f1Damp) * this.y1[0] - (this.a2[0] * f1Damp * f1Damp) * this.y2[0];
      this.y2[0] = this.y1[0];
      this.y1[0] = Math.max(-8, Math.min(8, y0));
      x = this.y1[0];

      for (let m = 1; m < 5; m++) {
        const y = this.g[m] * x - this.a1[m] * this.y1[m] - this.a2[m] * this.y2[m];
        this.y2[m] = this.y1[m];
        this.y1[m] = Math.max(-8, Math.min(8, y));
        x = this.y1[m];
      }

      const nasalFiltered = (x + this.nb1 * this.nx1 + this.nb2 * this.nx2) * this.ng;
      this.nx2 = this.nx1;
      this.nx1 = x;
      x = x * (1 - this.nMix) + nasalFiltered * this.nMix;

      const py = pb0 * x + pb1 * this.px1 + pb2 * this.px2 - pa1 * this.py1 - pa2 * this.py2;
      this.px2 = this.px1; this.px1 = x; this.py2 = this.py1; this.py1 = py;
      x = x * 0.32 + py * 0.68;

      this.hpcY1 += this.hpcCut * (x - this.hpcY1);
      x = x + (x - this.hpcY1) * 0.24;

      const fricIn = white - 0.55 * this.prevFricWhite;
      this.prevFricWhite = white;
      const fy = this.fb0 * fricIn + this.fb2 * this.fx2 - this.fa1 * this.fy1 - this.fa2 * this.fy2;
      this.fx2 = this.fx1; this.fx1 = fricIn; this.fy2 = this.fy1; this.fy1 = fy;
      const fric = fy * this.curFric * 0.62;

      const mixed = x * 1.15 + fric;
      this.lpOut1 += this.lpAlpha * (mixed - this.lpOut1);
      this.lpOut2 += this.lpAlpha * (this.lpOut1 - this.lpOut2);
      const dcBlocked = this.lpOut2 - this.dcState;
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

registerProcessor('${PROCESSOR_NAME}', MorasynthAllPoleProcessor);
`;

const registeredAllPoleContexts = new WeakMap<BaseAudioContext, Promise<void>>();

export async function ensureAllPoleWorklet(ctx: BaseAudioContext): Promise<void> {
  const existing = registeredAllPoleContexts.get(ctx);
  if (existing) return existing;

  const promise = (async () => {
    const blob = new Blob([WORKLET_SOURCE], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    try {
      await ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  })();

  registeredAllPoleContexts.set(ctx, promise);
  try {
    await promise;
  } catch (err) {
    registeredAllPoleContexts.delete(ctx);
    throw err;
  }
}

export async function scheduleAllPoleFrames(
  ctx: AudioContext,
  destination: AudioNode,
  frames: AllPoleFrame[],
  params: VoiceParams
): Promise<ScheduledPlayback> {
  await ensureAllPoleWorklet(ctx);

  const durationSec = (frames.length * FRAME_STEP_MS) / 1000;
  const startTime = ctx.currentTime;
  const endTime = startTime + durationSec;

  const node = new AudioWorkletNode(ctx, PROCESSOR_NAME, {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [1],
  });
  node.connect(destination);

  node.port.postMessage({
    type: 'frames',
    frames,
    params,
  });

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

function makeContinuousVowelFrame(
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
    openQuotient: 0.62 - params.spectralTilt * 0.18,
    aperiodicity: 0.025 + params.breathiness * 0.28,
    aspiration: 0.003 + params.breathiness * 0.24,
    nasalZeroHz: 0,
    nasalZeroDepth: 0,
    fricGain: 0,
    fricFreq: 3500,
    fricQ: 2.0,
  };
}

export class ContinuousAllPoleVoice {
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
      await ensureAllPoleWorklet(ctx);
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
        frame: makeContinuousVowelFrame(this.currentVowel, this.currentParams, this.currentVowels),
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
      frame: makeContinuousVowelFrame(this.currentVowel, this.currentParams, this.currentVowels),
    });
  }

  public updateParams(params: VoiceParams, vowelFormants?: VowelFormantMap): void {
    if (this.stopped) return;
    this.currentParams = { ...params };
    if (vowelFormants) this.currentVowels = vowelFormants;
    this.node?.port.postMessage({
      type: 'update',
      frame: makeContinuousVowelFrame(this.currentVowel, this.currentParams, this.currentVowels),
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

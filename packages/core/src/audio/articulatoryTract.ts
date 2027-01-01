import type {
  PhonemeEvent,
  PhonemeSymbol,
  UtterancePlan,
  VoiceParams,
  Vowel,
} from '../types.js';

export const TRACT_SECTIONS = 22;
export const NASAL_SECTIONS = 12;
export const VELUM_INDEX = 10;

function softClip(x: number): number {
  const x2 = x * x;
  return x / Math.pow(1 + x2 * x2 * x2, 1 / 6);
}

export interface ArticulatoryTarget {
  /** 22-section vocal tract diameter profile (glottis=0 .. lips=21), values ~ 0.0 .. 3.5 */
  diameters: number[];
  /** Velum opening (0 = oral, 0.4..0.7 = nasal) */
  velum: number;
  /** Glottal voicing target (0..1) */
  voicing: number;
  /** Glottal aspiration / breathiness addition (0..1) */
  aspiration: number;
  /** Localized frication noise amplitude injected at constrictionIndex (0..1) */
  frication: number;
  /** Section index (0..21) where frication turbulence is injected */
  constrictionIndex: number;
  /** Optional frication bandpass center frequency (Hz) for crisp sibilants */
  fricationFreq: number;
  /** Plosive closure ratio (0..1) */
  closureRatio: number;
  /** Plosive burst ratio (0..1) */
  burstRatio: number;
  /** True for silence/pause/sokuon */
  isSilent: boolean;
}

/**
 * Helper to expand an 8-point anatomical vocal tract control profile
 * (glottis -> pharynx -> uvula -> velum -> palate -> alveolar -> teeth -> lips)
 * into a smooth 22-section Kelly-Lochbaum diameter array.
 */
function expandProfile(ctrl: [number, number, number, number, number, number, number, number]): number[] {
  const out = new Array<number>(TRACT_SECTIONS);
  const last = ctrl.length - 1;
  for (let i = 0; i < TRACT_SECTIONS; i++) {
    const pos = (i / (TRACT_SECTIONS - 1)) * last;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = ctrl[idx];
    const b = ctrl[Math.min(last, idx + 1)];
    // Smoothstep interpolation for organic vocal tract shape
    const s = frac * frac * (3 - 2 * frac);
    out[i] = a + (b - a) * s;
  }
  return out;
}

/**
 * Japanese 5-vowel anatomical diameter profiles (glottis -> lips).
 */
export const VOWEL_TRACT_PROFILES: Record<Vowel, number[]> = {
  // /a/: narrow pharynx, wide oral cavity & open lips
  a: expandProfile([1.2, 0.85, 0.78, 1.15, 2.0, 2.65, 2.95, 2.75]),
  // /i/: wide pharynx, tight palatal constriction, spread lips
  i: expandProfile([1.7, 2.45, 2.55, 1.75, 0.62, 0.68, 1.45, 1.85]),
  // /u/ (Japanese /ɯ/): moderate pharynx, velar constriction, moderately narrow lips
  u: expandProfile([1.5, 1.95, 1.65, 0.72, 0.88, 1.45, 1.25, 0.92]),
  // /e/: wide lower pharynx, mid-front palatal narrowing, open lips
  e: expandProfile([1.5, 1.9, 1.85, 1.35, 1.05, 1.25, 1.95, 2.2]),
  // /o/: narrow upper pharynx, wide front cavity, rounded lips
  o: expandProfile([1.3, 1.05, 0.82, 0.95, 1.85, 2.25, 1.55, 0.85]),
};

const NEUTRAL_TRACT = expandProfile([1.5, 1.6, 1.6, 1.6, 1.6, 1.6, 1.6, 1.6]);

function applyConstriction(
  base: number[],
  centerIdx: number,
  minDiameter: number,
  width = 2.2
): number[] {
  const out = base.slice();
  for (let i = 0; i < TRACT_SECTIONS; i++) {
    const dist = Math.abs(i - centerIdx);
    if (dist < width * 1.8) {
      const weight = Math.exp(-0.5 * Math.pow(dist / (width * 0.65), 2));
      out[i] = out[i] * (1 - weight) + minDiameter * weight;
    }
  }
  return out;
}

export function getArticulatoryTarget(
  symbol: PhonemeSymbol,
  devoiced = false,
  nextVowel: Vowel = 'a'
): ArticulatoryTarget {
  const coartBase = VOWEL_TRACT_PROFILES[nextVowel] ?? VOWEL_TRACT_PROFILES.a;

  switch (symbol) {
    case 'a':
    case 'i':
    case 'u':
    case 'e':
    case 'o':
      return {
        diameters: VOWEL_TRACT_PROFILES[symbol].slice(),
        velum: 0.01,
        voicing: devoiced ? 0.0 : 1.0,
        aspiration: devoiced ? 0.48 : 0.0,
        frication: 0,
        constrictionIndex: 14,
        fricationFreq: 2500,
        closureRatio: 0,
        burstRatio: 0,
        isSilent: false,
      };

    // --- Voiceless Plosives ---
    case 'p':
    case 'py':
      return {
        diameters: applyConstriction(coartBase, 20, 0.02, 2.0),
        velum: 0.01,
        voicing: 0,
        aspiration: 0.14,
        frication: 0.42,
        constrictionIndex: 20,
        fricationFreq: 1400,
        closureRatio: 0.56,
        burstRatio: 0.28,
        isSilent: false,
      };
    case 't':
      return {
        diameters: applyConstriction(coartBase, 17, 0.02, 2.0),
        velum: 0.01,
        voicing: 0,
        aspiration: 0.14,
        frication: 0.48,
        constrictionIndex: 17,
        fricationFreq: 3600,
        closureRatio: 0.54,
        burstRatio: 0.28,
        isSilent: false,
      };
    case 'k':
    case 'ky':
      return {
        diameters: applyConstriction(coartBase, symbol === 'ky' ? 13 : 11, 0.02, 2.4),
        velum: 0.01,
        voicing: 0,
        aspiration: 0.14,
        frication: 0.45,
        constrictionIndex: symbol === 'ky' ? 13 : 11,
        fricationFreq: symbol === 'ky' ? 2800 : 2300,
        closureRatio: 0.52,
        burstRatio: 0.28,
        isSilent: false,
      };

    // --- Voiced Plosives ---
    case 'b':
    case 'by':
      return {
        diameters: applyConstriction(coartBase, 20, 0.04, 2.0),
        velum: 0.01,
        voicing: 0.45,
        aspiration: 0.04,
        frication: 0.2,
        constrictionIndex: 20,
        fricationFreq: 1200,
        closureRatio: 0.5,
        burstRatio: 0.26,
        isSilent: false,
      };
    case 'd':
      return {
        diameters: applyConstriction(coartBase, 17, 0.04, 2.0),
        velum: 0.01,
        voicing: 0.48,
        aspiration: 0.04,
        frication: 0.22,
        constrictionIndex: 17,
        fricationFreq: 3100,
        closureRatio: 0.48,
        burstRatio: 0.26,
        isSilent: false,
      };
    case 'g':
    case 'gy':
      return {
        diameters: applyConstriction(coartBase, symbol === 'gy' ? 13 : 11, 0.04, 2.4),
        velum: 0.01,
        voicing: 0.48,
        aspiration: 0.04,
        frication: 0.2,
        constrictionIndex: symbol === 'gy' ? 13 : 11,
        fricationFreq: 2100,
        closureRatio: 0.46,
        burstRatio: 0.26,
        isSilent: false,
      };

    // --- Fricatives ---
    case 's':
      return {
        diameters: applyConstriction(coartBase, 18, 0.22, 1.8),
        velum: 0.01,
        voicing: 0,
        aspiration: 0.05,
        frication: 0.42,
        constrictionIndex: 18,
        fricationFreq: 5600,
        closureRatio: 0,
        burstRatio: 0,
        isSilent: false,
      };
    case 'sh':
      return {
        diameters: applyConstriction(coartBase, 15, 0.24, 2.2),
        velum: 0.01,
        voicing: 0,
        aspiration: 0.05,
        frication: 0.44,
        constrictionIndex: 15,
        fricationFreq: 3200,
        closureRatio: 0,
        burstRatio: 0,
        isSilent: false,
      };
    case 'z':
      return {
        diameters: applyConstriction(coartBase, 18, 0.26, 1.8),
        velum: 0.01,
        voicing: 0.62,
        aspiration: 0.04,
        frication: 0.28,
        constrictionIndex: 18,
        fricationFreq: 4800,
        closureRatio: 0,
        burstRatio: 0,
        isSilent: false,
      };
    case 'f':
      return {
        diameters: applyConstriction(coartBase, 20, 0.24, 1.8),
        velum: 0.01,
        voicing: 0,
        aspiration: 0.12,
        frication: 0.3,
        constrictionIndex: 20,
        fricationFreq: 1900,
        closureRatio: 0,
        burstRatio: 0,
        isSilent: false,
      };
    case 'v':
      return {
        diameters: applyConstriction(coartBase, 20, 0.28, 1.8),
        velum: 0.01,
        voicing: 0.65,
        aspiration: 0.05,
        frication: 0.18,
        constrictionIndex: 20,
        fricationFreq: 1800,
        closureRatio: 0,
        burstRatio: 0,
        isSilent: false,
      };
    case 'h':
    case 'hy':
      return {
        diameters: symbol === 'hy' ? applyConstriction(coartBase, 14, 0.55, 2.5) : coartBase.slice(),
        velum: 0.01,
        voicing: 0,
        aspiration: 0.34,
        frication: 0.14,
        constrictionIndex: symbol === 'hy' ? 14 : 3,
        fricationFreq: symbol === 'hy' ? 2900 : 2100,
        closureRatio: 0,
        burstRatio: 0,
        isSilent: false,
      };

    // --- Affricates ---
    case 'ch':
      return {
        diameters: applyConstriction(coartBase, 15, 0.05, 2.1),
        velum: 0.01,
        voicing: 0,
        aspiration: 0.06,
        frication: 0.44,
        constrictionIndex: 15,
        fricationFreq: 3400,
        closureRatio: 0.34,
        burstRatio: 0.66,
        isSilent: false,
      };
    case 'ts':
      return {
        diameters: applyConstriction(coartBase, 18, 0.05, 1.8),
        velum: 0.01,
        voicing: 0,
        aspiration: 0.06,
        frication: 0.42,
        constrictionIndex: 18,
        fricationFreq: 5200,
        closureRatio: 0.34,
        burstRatio: 0.66,
        isSilent: false,
      };
    case 'j':
      return {
        diameters: applyConstriction(coartBase, 15, 0.1, 2.1),
        velum: 0.01,
        voicing: 0.6,
        aspiration: 0.04,
        frication: 0.28,
        constrictionIndex: 15,
        fricationFreq: 3100,
        closureRatio: 0.28,
        burstRatio: 0.72,
        isSilent: false,
      };

    // --- Nasals ---
    case 'm':
    case 'my':
      return {
        diameters: applyConstriction(coartBase, 20, 0.03, 2.0),
        velum: 0.58,
        voicing: 0.85,
        aspiration: 0.02,
        frication: 0,
        constrictionIndex: 20,
        fricationFreq: 1200,
        closureRatio: 0,
        burstRatio: 0,
        isSilent: false,
      };
    case 'n':
    case 'ny':
      return {
        diameters: applyConstriction(coartBase, symbol === 'ny' ? 14 : 17, 0.03, 2.0),
        velum: 0.6,
        voicing: 0.85,
        aspiration: 0.02,
        frication: 0,
        constrictionIndex: symbol === 'ny' ? 14 : 17,
        fricationFreq: 1600,
        closureRatio: 0,
        burstRatio: 0,
        isSilent: false,
      };
    case 'N':
      return {
        diameters: applyConstriction(NEUTRAL_TRACT, 11, 0.08, 2.6),
        velum: 0.68,
        voicing: 0.86,
        aspiration: 0.02,
        frication: 0,
        constrictionIndex: 11,
        fricationFreq: 1400,
        closureRatio: 0,
        burstRatio: 0,
        isSilent: false,
      };

    // --- Approximants & Flap ---
    case 'y':
      return {
        diameters: applyConstriction(VOWEL_TRACT_PROFILES.i, 14, 0.5, 2.4),
        velum: 0.01,
        voicing: 0.92,
        aspiration: 0.02,
        frication: 0,
        constrictionIndex: 14,
        fricationFreq: 2500,
        closureRatio: 0,
        burstRatio: 0,
        isSilent: false,
      };
    case 'w':
      return {
        diameters: applyConstriction(VOWEL_TRACT_PROFILES.u, 20, 0.52, 2.2),
        velum: 0.01,
        voicing: 0.92,
        aspiration: 0.02,
        frication: 0,
        constrictionIndex: 20,
        fricationFreq: 1200,
        closureRatio: 0,
        burstRatio: 0,
        isSilent: false,
      };
    case 'r':
    case 'ry':
      return {
        diameters: applyConstriction(coartBase, 16, 0.32, 1.6),
        velum: 0.01,
        voicing: 0.78,
        aspiration: 0.03,
        frication: 0.06,
        constrictionIndex: 16,
        fricationFreq: 2200,
        closureRatio: 0,
        burstRatio: 0,
        isSilent: false,
      };

    // --- Sokuon / Pause / Silence ---
    case 'q':
    case 'pau':
    case 'sil':
    default:
      return {
        diameters: NEUTRAL_TRACT.slice(),
        velum: 0.01,
        voicing: 0,
        aspiration: 0,
        frication: 0,
        constrictionIndex: 14,
        fricationFreq: 2500,
        closureRatio: 0,
        burstRatio: 0,
        isSilent: true,
      };
  }
}

export interface ArticulatorySegment {
  startSec: number;
  endSec: number;
  f0Start: number;
  f0End: number;
  target: ArticulatoryTarget;
}

/**
 * Converts an UtterancePlan into time-aligned Kelly-Lochbaum articulatory segments
 * with lookahead coarticulation so consonants shape themselves toward the following vowel.
 */
export function buildArticulatorySegments(
  plan: UtterancePlan,
  speed: number
): { segments: ArticulatorySegment[]; totalDurationSec: number } {
  const safeSpeed = Math.max(0.5, Math.min(2.0, speed));
  const phonemes = plan.phonemes;
  const segments: ArticulatorySegment[] = [];
  let cursorSec = 0;

  const findNextVowel = (idx: number): Vowel => {
    for (let j = idx + 1; j < Math.min(phonemes.length, idx + 4); j++) {
      const sym = phonemes[j].symbol;
      if (sym === 'a' || sym === 'i' || sym === 'u' || sym === 'e' || sym === 'o') {
        return sym;
      }
    }
    return 'a';
  };

  for (let i = 0; i < phonemes.length; i++) {
    const ev: PhonemeEvent = phonemes[i];
    const durSec = Math.max(0.012, (ev.durationMs / 1000) / safeSpeed);
    const nextVowel = findNextVowel(i);
    segments.push({
      startSec: cursorSec,
      endSec: cursorSec + durSec,
      f0Start: Math.max(55, Math.min(580, ev.f0Start)),
      f0End: Math.max(55, Math.min(580, ev.f0End)),
      target: getArticulatoryTarget(ev.symbol, Boolean(ev.devoiced), nextVowel),
    });
    cursorSec += durSec;
  }

  return { segments, totalDurationSec: cursorSec + 0.03 };
}

/**
 * Pure-JS Kelly-Lochbaum 1D vocal tract + coupled nasal tract synthesizer.
 * Used directly for offline WAV rendering and unit testing (identical DSP math to the AudioWorkletProcessor).
 */
export class KellyLochbaumSynth {
  private readonly sampleRate: number;
  private readonly R = new Float32Array(TRACT_SECTIONS);
  private readonly L = new Float32Array(TRACT_SECTIONS);
  private readonly newR = new Float32Array(TRACT_SECTIONS);
  private readonly newL = new Float32Array(TRACT_SECTIONS);
  private readonly diam = new Float32Array(TRACT_SECTIONS);
  private readonly noseR = new Float32Array(NASAL_SECTIONS);
  private readonly noseL = new Float32Array(NASAL_SECTIONS);
  private readonly newNoseR = new Float32Array(NASAL_SECTIONS);
  private readonly newNoseL = new Float32Array(NASAL_SECTIONS);
  private readonly noseDiam = new Float32Array(NASAL_SECTIONS);

  private velum = 0.01;
  private voicing = 0;
  private aspiration = 0;
  private frication = 0;
  private fricIdx = 14;
  private glottalPhase = 0;
  private vibPhase = 0;
  private tractPhase = 0;
  private prevTractOut = 0;
  private currTractOut = 0;
  private prevLip = 0;
  private lx1 = 0;
  private lx2 = 0;
  private ly1 = 0;
  private ly2 = 0;
  private hpState = 0;
  private aspLp = 0;
  private fricLp = 0;
  private prevRawNoise = 0;
  private rng = 0x5f3759df;
  private jitterPink = 0;
  private shimmerPink = 0;
  private targetJitter = 1.0;
  private targetShimmer = 1.0;
  private cycleJitter = 1.0;
  private cycleShimmer = 1.0;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    for (let i = 0; i < TRACT_SECTIONS; i++) this.diam[i] = 1.6;
    for (let i = 0; i < NASAL_SECTIONS; i++) {
      const t = i / (NASAL_SECTIONS - 1);
      this.noseDiam[i] = 0.6 + 1.15 * Math.sin(t * Math.PI);
    }
  }

  private nextNoise(): number {
    let s = this.rng;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.rng = s;
    return ((s >>> 0) / 0xffffffff) * 2 - 1;
  }

  private stepLattice(glottalSample: number, fricSample: number): number {
    const N = TRACT_SECTIONS;
    const M = NASAL_SECTIONS;

    // 1. Glottal boundary reflection
    this.newR[0] = this.L[0] * 0.82 + glottalSample;

    // 2. Main vocal tract junctions (volume-velocity Kelly-Lochbaum scattering)
    for (let i = 1; i < N; i++) {
      const a0 = this.diam[i - 1] * this.diam[i - 1] + 0.002;
      const a1 = this.diam[i] * this.diam[i] + 0.002;
      const r = (a0 - a1) / (a0 + a1);
      const w = r * (this.R[i - 1] + this.L[i]);
      this.newR[i] = (this.R[i - 1] - w) * 0.9985;
      this.newL[i - 1] = (this.L[i] + w) * 0.9985;
    }

    // 3. Velar 3-way volume-velocity junction coupling oral tract to nasal tract
    const vIdx = VELUM_INDEX;
    const aOralLeft = this.diam[vIdx - 1] * this.diam[vIdx - 1] + 0.002;
    const aOralRight = this.diam[vIdx] * this.diam[vIdx] + 0.002;
    const aVelum = this.velum * this.velum;
    const aSum = aOralLeft + aOralRight + aVelum;
    if (aVelum > 0.001) {
      const uJ = (2 * (this.R[vIdx - 1] + this.L[vIdx] + this.noseL[0])) / aSum;
      this.newL[vIdx - 1] = (aOralLeft * uJ - this.R[vIdx - 1]) * 0.996;
      this.newR[vIdx] = (aOralRight * uJ - this.L[vIdx]) * 0.996;
      this.newNoseR[0] = (aVelum * uJ - this.noseL[0]) * 0.995;
    } else {
      this.newNoseR[0] = this.noseL[0] * 0.6;
    }

    // 4. Nasal tract propagation
    for (let i = 1; i < M; i++) {
      const a0 = this.noseDiam[i - 1] * this.noseDiam[i - 1] + 0.002;
      const a1 = this.noseDiam[i] * this.noseDiam[i] + 0.002;
      const r = (a0 - a1) / (a0 + a1);
      const w = r * (this.noseR[i - 1] + this.noseL[i]);
      this.newNoseR[i] = (this.noseR[i - 1] - w) * 0.9965;
      this.newNoseL[i - 1] = (this.noseL[i] + w) * 0.9965;
    }
    this.newNoseL[M - 1] = this.noseR[M - 1] * -0.86;

    // 5. Lip boundary reflection
    this.newL[N - 1] = this.R[N - 1] * -0.89;

    // 6. Localized frication turbulence injection at consonant constriction
    if (fricSample !== 0 && this.fricIdx >= 1 && this.fricIdx < N - 1) {
      this.newR[this.fricIdx] += fricSample * 0.5;
      this.newL[this.fricIdx] += fricSample * 0.5;
    }

    // Commit wave buffers
    for (let i = 0; i < N; i++) {
      this.R[i] = Math.max(-4, Math.min(4, this.newR[i]));
      this.L[i] = Math.max(-4, Math.min(4, this.newL[i]));
    }
    for (let i = 0; i < M; i++) {
      this.noseR[i] = Math.max(-4, Math.min(4, this.newNoseR[i]));
      this.noseL[i] = Math.max(-4, Math.min(4, this.newNoseL[i]));
    }

    // Lip + nostril acoustic radiation (gentle high-pass differentiation)
    const rawOut = this.R[N - 1] * 0.85 + this.noseR[M - 1] * 0.45;
    const radiated = rawOut - 0.65 * this.prevLip;
    this.prevLip = rawOut;
    return radiated;
  }

  public renderSegments(
    segments: ArticulatorySegment[],
    totalDurationSec: number,
    params: VoiceParams
  ): Float32Array {
    const totalSamples = Math.max(1, Math.ceil(totalDurationSec * this.sampleRate));
    const output = new Float32Array(totalSamples);
    if (segments.length === 0) return output;

    const shift = Math.max(0.6, Math.min(1.6, params.formantShift));
    const tractStep = shift * (44100 / this.sampleRate);
    const tilt = Math.max(0, Math.min(1, params.spectralTilt));
    const openQuotient = 0.64 - tilt * 0.16;
    const voicedMaster = Math.max(0, 1 - Math.max(0, params.breathiness - 0.5) * 1.9);
    const baseBreath = 0.003 + params.breathiness * 0.22;
    const srScale = 44100 / this.sampleRate;
    const smoothAlpha = Math.max(0.0012, 0.0065 - params.coarticulation * 0.0042) * srScale;
    const gainAlpha = 0.008 * srScale;
    const aspAlpha = 1 - Math.exp((-2 * Math.PI * 3200) / this.sampleRate);
    const fricAlpha = 1 - Math.exp((-2 * Math.PI * 7500) / this.sampleRate);
    const modSmooth = 1 - Math.exp(-1 / (this.sampleRate * 0.0025));
    const dcAlpha = 1 - Math.exp((-2 * Math.PI * 28) / this.sampleRate);
    const jitAmount = 0.001 + params.jitter * 0.008;
    const shimAmount = 0.004 + params.shimmer * 0.09;
    const vol = params.volume * 0.85;

    // 2nd-order Butterworth anti-aliasing LPF at 5.2 kHz (matches vocal tract bandwidth, crushes waveguide aliasing)
    const lpFc = Math.min(5200, this.sampleRate * 0.42);
    const lpW0 = (2 * Math.PI * lpFc) / this.sampleRate;
    const lpCos = Math.cos(lpW0);
    const lpAlpha = Math.sin(lpW0) / Math.SQRT2;
    const lpA0 = 1 + lpAlpha;
    const lb0 = ((1 - lpCos) * 0.5) / lpA0;
    const lb1 = (1 - lpCos) / lpA0;
    const lb2 = lb0;
    const la1 = (-2 * lpCos) / lpA0;
    const la2 = (1 - lpAlpha) / lpA0;

    let segIdx = 0;

    for (let n = 0; n < totalSamples; n++) {
      const t = n / this.sampleRate;
      while (segIdx < segments.length - 1 && t >= segments[segIdx].endSec) {
        segIdx++;
      }
      const seg = segments[segIdx];
      const segDur = Math.max(0.001, seg.endSec - seg.startSec);
      const segPos = Math.max(0, Math.min(1, (t - seg.startSec) / segDur));
      const target = seg.target;

      // Smoothly interpolate vocal tract diameters & velum at audio rate
      for (let i = 0; i < TRACT_SECTIONS; i++) {
        this.diam[i] += smoothAlpha * (target.diameters[i] - this.diam[i]);
      }
      this.velum += smoothAlpha * (target.velum - this.velum);
      this.fricIdx = target.constrictionIndex;

      // Compute plosive closure / burst modulation
      let tgtVoicing = target.voicing * voicedMaster;
      let tgtAsp = target.aspiration + (target.isSilent ? 0 : baseBreath * target.voicing);
      let tgtFric = target.frication;

      if (target.closureRatio > 0) {
        if (segPos < target.closureRatio) {
          tgtFric = 0;
          tgtAsp = 0;
          tgtVoicing = target.voicing * 0.4 * voicedMaster;
        } else if (segPos < target.closureRatio + target.burstRatio) {
          tgtFric = target.frication * 1.15;
        } else {
          tgtFric = target.frication * 0.15;
        }
      }
      if (t >= segments[segments.length - 1].endSec) {
        tgtVoicing = 0;
        tgtAsp = 0;
        tgtFric = 0;
      }

      this.voicing += gainAlpha * (tgtVoicing - this.voicing);
      this.aspiration += gainAlpha * (tgtAsp - this.aspiration);
      this.frication += gainAlpha * (tgtFric - this.frication);

      // F0 with vibrato and smoothed pink micro-jitter/shimmer
      const baseF0 = seg.f0Start + (seg.f0End - seg.f0Start) * segPos;
      this.vibPhase += (2 * Math.PI * params.vibratoRate) / this.sampleRate;
      const vib = Math.sin(this.vibPhase) * baseF0 * 0.06 * params.vibratoDepth;
      this.cycleJitter += modSmooth * (this.targetJitter - this.cycleJitter);
      this.cycleShimmer += modSmooth * (this.targetShimmer - this.cycleShimmer);
      const f0 = Math.max(50, (baseF0 + vib) * this.cycleJitter);

      // Rosenberg-B glottal pulse generator with smoothed pink jitter & shimmer
      this.glottalPhase += f0 / this.sampleRate;
      if (this.glottalPhase >= 1) {
        this.glottalPhase -= 1;
        this.jitterPink = 0.65 * this.jitterPink + 0.35 * this.nextNoise();
        this.shimmerPink = 0.65 * this.shimmerPink + 0.35 * this.nextNoise();
        this.targetJitter = 1 + this.jitterPink * jitAmount * 1.35;
        this.targetShimmer = Math.max(0.75, 1 + this.shimmerPink * shimAmount);
      }

      let glottal = 0;
      if (this.glottalPhase < openQuotient) {
        const x = this.glottalPhase / openQuotient;
        // Smooth asymmetric glottal pulse (soft opening, crisp closing)
        glottal = Math.sin(Math.PI * Math.pow(x, 0.85)) * (1 - 0.35 * x);
      }
      const rawNoise = this.nextNoise();
      this.aspLp += aspAlpha * (rawNoise - this.aspLp);
      const hpNoise = rawNoise - 0.6 * this.prevRawNoise;
      this.prevRawNoise = rawNoise;
      this.fricLp += fricAlpha * (hpNoise - this.fricLp);

      const glottalExc =
        glottal * this.voicing * this.cycleShimmer * 0.85 + this.aspLp * this.aspiration * 0.22;
      const fricExc = this.fricLp * this.frication * 0.28;

      // Sample-rate-invariant vocal tract length scaling via fractional lattice stepping
      this.tractPhase += tractStep;
      while (this.tractPhase >= 1.0) {
        this.prevTractOut = this.currTractOut;
        this.currTractOut = this.stepLattice(glottalExc, fricExc);
        this.tractPhase -= 1.0;
      }
      const interp = this.prevTractOut + (this.currTractOut - this.prevTractOut) * this.tractPhase;

      // 2nd-order Butterworth anti-aliasing LPF + DC blocker + transparent soft-limiter
      const lpOut =
        lb0 * interp + lb1 * this.lx1 + lb2 * this.lx2 - la1 * this.ly1 - la2 * this.ly2;
      this.lx2 = this.lx1;
      this.lx1 = interp;
      this.ly2 = this.ly1;
      this.ly1 = lpOut;

      const dcBlocked = lpOut - this.hpState;
      this.hpState += dcAlpha * dcBlocked;

      output[n] = softClip(dcBlocked * 1.15) * vol;
    }

    return output;
  }
}

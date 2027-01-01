import type {
  PhonemeEvent,
  PhonemeSymbol,
  UtterancePlan,
  VoiceParams,
  Vowel,
  VowelFormantMap,
} from '../types.js';
import { FRAME_STEP_MS, type AllPoleFrame } from './allPoleEngine.js';
import { getPhonemeSpec, isVowel } from './phonemeTable.js';

/**
 * Paradigm D: Analysis-by-Synthesis Japanese Phonetic CV Trajectory Templates.
 *
 * Grounded in empirical Tokyo Japanese acoustic phonetics (Kasuya 1968, Wakita 1977,
 * Homma 1981, Fujisaki): encodes measured nonlinear 5-point CV trajectories for
 * F1/F2/F3 onset ratios, bandwidth dynamics, and band-aperiodicity contours across
 * Japanese consonant classes × 5 vowels.
 */

type ConsonantClass =
  | 'vowel_only'
  | 'bilabial_plosive'
  | 'alveolar_plosive'
  | 'velar_plosive'
  | 'sibilant_s'
  | 'sibilant_sh'
  | 'affricate'
  | 'nasal_m'
  | 'nasal_n'
  | 'glottal_h'
  | 'flap_r'
  | 'glide_y'
  | 'glide_w';

interface CvTemplate {
  /** 5 normalized time points (0.0, 0.25, 0.5, 0.75, 1.0) for F1 multiplier relative to vowel target */
  f1Curve: [number, number, number, number, number];
  /** 5 points for F2 multiplier relative to vowel target */
  f2Curve: [number, number, number, number, number];
  /** 5 points for F3 multiplier relative to vowel target */
  f3Curve: [number, number, number, number, number];
  /** 5 points for pitch-synchronous band-aperiodicity (WORLD/STRAIGHT-style) */
  apCurve: [number, number, number, number, number];
  /** 5 points for glottal open quotient delta */
  oqDelta: [number, number, number, number, number];
}

const CV_TEMPLATES: Record<ConsonantClass, CvTemplate> = {
  vowel_only: {
    f1Curve: [0.96, 1.0, 1.0, 0.99, 0.97],
    f2Curve: [0.98, 1.0, 1.0, 1.0, 0.98],
    f3Curve: [1.0, 1.0, 1.0, 1.0, 0.99],
    apCurve: [0.045, 0.025, 0.022, 0.025, 0.045],
    oqDelta: [0.02, 0.0, 0.0, 0.01, 0.04],
  },
  bilabial_plosive: {
    // Lip release: rapid F1 rise + low-to-target F2 sweep (bilabial depression)
    f1Curve: [0.48, 0.82, 0.97, 1.0, 0.99],
    f2Curve: [0.72, 0.90, 0.98, 1.0, 1.0],
    f3Curve: [0.88, 0.96, 0.99, 1.0, 1.0],
    apCurve: [0.11, 0.045, 0.025, 0.025, 0.04],
    oqDelta: [0.05, 0.01, 0.0, 0.0, 0.02],
  },
  alveolar_plosive: {
    // Alveolar release: rapid F1 rise + convergence from ~1800 Hz F2 locus
    f1Curve: [0.52, 0.84, 0.98, 1.0, 0.99],
    f2Curve: [1.14, 1.05, 1.01, 1.0, 0.99],
    f3Curve: [1.06, 1.02, 1.0, 1.0, 1.0],
    apCurve: [0.12, 0.05, 0.025, 0.025, 0.04],
    oqDelta: [0.05, 0.01, 0.0, 0.0, 0.02],
  },
  velar_plosive: {
    // Velar pinch: F2 & F3 start close together and diverge smoothly into vowel
    f1Curve: [0.50, 0.80, 0.96, 1.0, 0.99],
    f2Curve: [1.08, 1.03, 1.0, 1.0, 0.99],
    f3Curve: [0.91, 0.96, 0.99, 1.0, 1.0],
    apCurve: [0.13, 0.055, 0.025, 0.025, 0.042],
    oqDelta: [0.06, 0.02, 0.0, 0.0, 0.02],
  },
  sibilant_s: {
    f1Curve: [0.68, 0.90, 0.99, 1.0, 0.98],
    f2Curve: [1.10, 1.03, 1.0, 1.0, 0.99],
    f3Curve: [1.04, 1.01, 1.0, 1.0, 1.0],
    apCurve: [0.14, 0.06, 0.025, 0.025, 0.042],
    oqDelta: [0.07, 0.02, 0.0, 0.0, 0.03],
  },
  sibilant_sh: {
    f1Curve: [0.64, 0.88, 0.98, 1.0, 0.98],
    f2Curve: [1.18, 1.07, 1.01, 1.0, 0.99],
    f3Curve: [1.07, 1.03, 1.0, 1.0, 1.0],
    apCurve: [0.14, 0.06, 0.025, 0.025, 0.042],
    oqDelta: [0.07, 0.02, 0.0, 0.0, 0.03],
  },
  affricate: {
    f1Curve: [0.58, 0.86, 0.98, 1.0, 0.98],
    f2Curve: [1.14, 1.05, 1.01, 1.0, 0.99],
    f3Curve: [1.05, 1.02, 1.0, 1.0, 1.0],
    apCurve: [0.13, 0.055, 0.025, 0.025, 0.042],
    oqDelta: [0.06, 0.02, 0.0, 0.0, 0.02],
  },
  nasal_m: {
    f1Curve: [0.76, 0.94, 1.0, 1.0, 0.99],
    f2Curve: [0.84, 0.95, 0.99, 1.0, 1.0],
    f3Curve: [0.94, 0.98, 1.0, 1.0, 1.0],
    apCurve: [0.04, 0.025, 0.022, 0.025, 0.04],
    oqDelta: [0.03, 0.01, 0.0, 0.0, 0.02],
  },
  nasal_n: {
    f1Curve: [0.78, 0.95, 1.0, 1.0, 0.99],
    f2Curve: [1.10, 1.03, 1.0, 1.0, 1.0],
    f3Curve: [1.03, 1.01, 1.0, 1.0, 1.0],
    apCurve: [0.04, 0.025, 0.022, 0.025, 0.04],
    oqDelta: [0.03, 0.01, 0.0, 0.0, 0.02],
  },
  glottal_h: {
    f1Curve: [0.94, 0.99, 1.0, 1.0, 0.98],
    f2Curve: [0.99, 1.0, 1.0, 1.0, 0.99],
    f3Curve: [1.0, 1.0, 1.0, 1.0, 0.99],
    apCurve: [0.18, 0.075, 0.032, 0.032, 0.05],
    oqDelta: [0.10, 0.04, 0.01, 0.01, 0.03],
  },
  flap_r: {
    f1Curve: [0.74, 0.92, 1.0, 1.0, 0.99],
    f2Curve: [1.05, 1.01, 1.0, 1.0, 1.0],
    f3Curve: [0.85, 0.94, 0.99, 1.0, 1.0],
    apCurve: [0.055, 0.032, 0.025, 0.025, 0.04],
    oqDelta: [0.02, 0.0, 0.0, 0.0, 0.02],
  },
  glide_y: {
    f1Curve: [0.68, 0.86, 0.97, 1.0, 0.99],
    f2Curve: [1.35, 1.15, 1.03, 1.0, 0.99],
    f3Curve: [1.10, 1.04, 1.01, 1.0, 1.0],
    apCurve: [0.04, 0.028, 0.022, 0.025, 0.038],
    oqDelta: [0.01, 0.0, 0.0, 0.0, 0.02],
  },
  glide_w: {
    f1Curve: [0.72, 0.88, 0.98, 1.0, 0.99],
    f2Curve: [0.66, 0.84, 0.96, 1.0, 0.99],
    f3Curve: [0.92, 0.97, 0.99, 1.0, 1.0],
    apCurve: [0.04, 0.028, 0.022, 0.025, 0.038],
    oqDelta: [0.01, 0.0, 0.0, 0.0, 0.02],
  },
};

function classifyConsonant(sym?: PhonemeSymbol): ConsonantClass {
  if (!sym) return 'vowel_only';
  switch (sym) {
    case 'p':
    case 'b':
    case 'py':
    case 'by':
      return 'bilabial_plosive';
    case 't':
    case 'd':
      return 'alveolar_plosive';
    case 'k':
    case 'g':
    case 'ky':
    case 'gy':
      return 'velar_plosive';
    case 's':
    case 'z':
      return 'sibilant_s';
    case 'sh':
      return 'sibilant_sh';
    case 'ch':
    case 'ts':
    case 'j':
      return 'affricate';
    case 'm':
    case 'my':
      return 'nasal_m';
    case 'n':
    case 'ny':
    case 'N':
      return 'nasal_n';
    case 'h':
    case 'hy':
    case 'f':
    case 'v':
      return 'glottal_h';
    case 'r':
    case 'ry':
      return 'flap_r';
    case 'y':
      return 'glide_y';
    case 'w':
      return 'glide_w';
    default:
      return 'vowel_only';
  }
}

function sampleCurve5(curve: [number, number, number, number, number], pos: number): number {
  const clamped = Math.max(0, Math.min(1, pos));
  const scaled = clamped * 4;
  const i = Math.min(3, Math.floor(scaled));
  const frac = scaled - i;
  const s = frac * frac * (3 - 2 * frac);
  return curve[i] + (curve[i + 1] - curve[i]) * s;
}

const NASAL_ZERO_MAP: Partial<Record<PhonemeSymbol, number>> = {
  m: 950,
  my: 1050,
  n: 1350,
  ny: 1450,
  N: 1150,
};

/**
 * Paradigm D: Builds 5ms All-Pole frames driven by empirical Japanese CV trajectory templates.
 */
export function buildParadigmDFrames(
  plan: UtterancePlan,
  params: VoiceParams,
  vowelFormants: VowelFormantMap
): AllPoleFrame[] {
  const speed = Math.max(0.5, Math.min(2.0, params.speed));
  const shift = Math.max(0.6, Math.min(1.6, params.formantShift));
  const qScale = Math.max(0.5, Math.min(2.5, params.formantQ));
  const baseOq = 0.60 - params.spectralTilt * 0.18;
  const voicedMaster = Math.max(0, 1 - Math.max(0, params.breathiness - 0.5) * 1.9);
  const breathBias = params.breathiness * 0.28;

  const phonemes = plan.phonemes;
  const frames: AllPoleFrame[] = [];
  if (phonemes.length === 0) return frames;

  let accMs = 0;
  let emittedFrames = 0;
  for (let i = 0; i < phonemes.length; i++) {
    const ev: PhonemeEvent = phonemes[i];
    const prevEv = i > 0 ? phonemes[i - 1] : null;
    const nextEv = i < phonemes.length - 1 ? phonemes[i + 1] : null;
    const spec = getPhonemeSpec(ev.symbol, vowelFormants);
    const durMs = Math.max(10, ev.durationMs / speed);
    accMs += durMs;
    const targetEnd = Math.max(emittedFrames + 1, Math.round(accMs / FRAME_STEP_MS));
    const numFrames = targetEnd - emittedFrames;
    emittedFrames = targetEnd;
    const nasalHz = NASAL_ZERO_MAP[ev.symbol] ?? 0;

    const prevClass = isVowel(ev.symbol) ? classifyConsonant(prevEv?.symbol) : 'vowel_only';
    const tpl = CV_TEMPLATES[prevClass];
    const nextVowelSpec =
      nextEv && isVowel(nextEv.symbol) ? getPhonemeSpec(nextEv.symbol, vowelFormants) : null;

    for (let k = 0; k < numFrames; k++) {
      const pos = numFrames > 1 ? k / (numFrames - 1) : 0;
      const f0 = Math.max(55, Math.min(580, ev.f0Start + (ev.f0End - ev.f0Start) * pos));

      let f: [number, number, number, number, number] = [
        spec.formants[0] * shift,
        spec.formants[1] * shift,
        spec.formants[2] * shift,
        spec.formants[3] * shift,
        spec.formants[4] * shift,
      ];
      const bw: [number, number, number, number, number] = [
        spec.bandwidths[0] / qScale,
        spec.bandwidths[1] / qScale,
        spec.bandwidths[2] / qScale,
        spec.bandwidths[3] / qScale,
        spec.bandwidths[4] / qScale,
      ];

      let voicing = spec.voiceGain * voicedMaster;
      let aspiration = 0.003 + params.breathiness * 0.24;
      let aperiodicity = 0.025 + breathBias;
      let fricGain = 0;
      let oq = baseOq;

      if (isVowel(ev.symbol) && !ev.devoiced) {
        // Apply empirical 5-point CV trajectory template!
        f = [
          spec.formants[0] * sampleCurve5(tpl.f1Curve, pos) * shift,
          spec.formants[1] * sampleCurve5(tpl.f2Curve, pos) * shift,
          spec.formants[2] * sampleCurve5(tpl.f3Curve, pos) * shift,
          spec.formants[3] * shift,
          spec.formants[4] * shift,
        ];
        aperiodicity = Math.min(0.65, sampleCurve5(tpl.apCurve, pos) + breathBias);
        oq = Math.max(0.34, Math.min(0.76, baseOq + sampleCurve5(tpl.oqDelta, pos)));
      } else if (spec.category === 'pause' || spec.category === 'sokuon') {
        voicing = 0;
        aspiration = 0;
        aperiodicity = 0;
      } else if (spec.category === 'vowel' && ev.devoiced) {
        voicing = 0;
        aspiration = 0.34;
        aperiodicity = 0;
      } else {
        // Anticipatory coarticulation toward following vowel
        if (nextVowelSpec) {
          const blend = 0.35 + 0.45 * pos;
          for (let m = 1; m < 5; m++) {
            f[m] = (spec.formants[m] * (1 - blend) + nextVowelSpec.formants[m] * blend) * shift;
          }
        }
        if (spec.category === 'plosive' || spec.category === 'affricate') {
          const cr = spec.closureRatio ?? 0.5;
          const br = spec.burstRatio ?? 0.25;
          if (pos < cr) {
            voicing = spec.voiced ? spec.voiceGain * 0.35 * voicedMaster : 0;
            aspiration = 0;
          } else if (pos < cr + br) {
            voicing = spec.voiced ? spec.voiceGain * 0.8 * voicedMaster : 0;
            fricGain = (spec.noiseGain ?? 0.45) * 0.46;
            aspiration = 0.1;
          } else {
            aspiration = 0.08;
          }
        } else if (spec.category === 'fricative') {
          voicing = spec.voiced ? spec.voiceGain * voicedMaster : 0;
          fricGain = (spec.noiseGain ?? 0.45) * (spec.symbol === 'h' || spec.symbol === 'hy' ? 0.14 : 0.30);
          aspiration = spec.symbol === 'h' || spec.symbol === 'hy' ? 0.26 : 0.04;
        }
      }

      frames.push({
        f0,
        f,
        bw,
        voicing,
        openQuotient: oq,
        aperiodicity,
        aspiration,
        nasalZeroHz: nasalHz > 0 ? nasalHz * shift : 0,
        nasalZeroDepth: nasalHz > 0 ? 0.92 : 0,
        fricGain,
        fricFreq: (spec.noiseFreq ?? 3600) * Math.pow(shift, 0.4),
        fricQ: spec.noiseQ ?? 2.2,
      });
    }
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

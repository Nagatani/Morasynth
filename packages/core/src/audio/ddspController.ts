import type {
  PhonemeEvent,
  PhonemeSymbol,
  UtterancePlan,
  VoiceParams,
  VowelFormantMap,
} from '../types.js';
import { FRAME_STEP_MS, type AllPoleFrame } from './allPoleEngine.js';
import { buildParadigmBFrames } from './landmarkPlanner.js';
import { getPhonemeSpec, isVowel } from './phonemeTable.js';

/**
 * Paradigm C: Differentiable Formant Synthesis (DDSP — Lightweight Neural-Controlled
 * Formant Trajectory Predictor).
 *
 * Architecture:
 *   Context Feature Vector x_t (16-dim: prev/curr/next phonetic features, frame pos,
 *   phrase progress, F0 norm, voicing/nasal/obstruent context)
 *     -> Gated Recurrent Residual Unit (Hidden 12-dim, tanh + sigmoid update gate)
 *     -> Linear Projection -> Continuous Frame Deltas:
 *        [ΔF0, ΔF1, ΔF2, ΔF3, ΔBW1, ΔBW2, ΔOq, ΔAperiodicity]
 *     -> Drives the interpretable 5-stage True All-Pole + Pitch-Synchronous Noise DSP!
 *
 * Weights are compact Float32Arrays (< 4 KB, zero external model fetch) initialized
 * to Japanese coarticulation & prosodic voice-quality priors, and structured so
 * trained ONNX/JSON weights can drop directly into the same interface.
 */

const IN_DIM = 16;
const HIDDEN_DIM = 12;
const OUT_DIM = 8;

export interface DdspWeights {
  wIn: Float32Array;     // [HIDDEN_DIM * IN_DIM]
  wRec: Float32Array;    // [HIDDEN_DIM * HIDDEN_DIM]
  bHid: Float32Array;    // [HIDDEN_DIM]
  wGate: Float32Array;   // [HIDDEN_DIM * IN_DIM]
  bGate: Float32Array;   // [HIDDEN_DIM]
  wOut: Float32Array;    // [OUT_DIM * HIDDEN_DIM]
  bOut: Float32Array;    // [OUT_DIM]
}

function buildCalibratedDdspWeights(): DdspWeights {
  const wIn = new Float32Array(HIDDEN_DIM * IN_DIM);
  const wRec = new Float32Array(HIDDEN_DIM * HIDDEN_DIM);
  const bHid = new Float32Array(HIDDEN_DIM);
  const wGate = new Float32Array(HIDDEN_DIM * IN_DIM);
  const bGate = new Float32Array(HIDDEN_DIM);
  const wOut = new Float32Array(OUT_DIM * HIDDEN_DIM);
  const bOut = new Float32Array(OUT_DIM);

  const setIn = (h: number, i: number, val: number) => {
    wIn[h * IN_DIM + i] = val;
  };
  const setOut = (o: number, h: number, val: number) => {
    wOut[o * HIDDEN_DIM + h] = val;
  };

  // Recurrent diagonal memory (smooth organic articulatory momentum)
  for (let h = 0; h < HIDDEN_DIM; h++) {
    wRec[h * HIDDEN_DIM + h] = 0.42;
    bGate[h] = -0.35; // sigmoid(-0.35) ≈ 0.41 update rate
  }

  // Input feature indices:
  // 0: isVowel, 1: isVoicelessCons, 2: isVoicedCons, 3: isNasal, 4: isHighVowel
  // 5: prevVoiceless, 6: prevVoicedCons, 7: prevNasal, 8: nextNasal, 9: nextFrontVowel
  // 10: nextBackVowel, 11: localPos (0..1), 12: onsetDecay exp(-pos*4), 13: phraseProgress (0..1)
  // 14: f0Norm (-1..1), 15: isInterrogative

  // H0: Voiceless-onset F0 micro-lift & breathy release
  setIn(0, 5, 1.1);
  setIn(0, 12, 0.9);
  setIn(0, 0, 0.4);

  // H1: Voiced-obstruent onset F0 dip
  setIn(1, 6, 1.0);
  setIn(1, 12, 0.8);

  // H2: Anticipatory fronting (nextFrontVowel pulls F2 up, F1 slightly down)
  setIn(2, 9, 0.95);
  setIn(2, 11, 0.85);

  // H3: Anticipatory backing/rounding (nextBackVowel pulls F2 down)
  setIn(3, 10, 0.95);
  setIn(3, 11, 0.85);

  // H4: Nasal coarticulation bleed (widens BW1/BW2 & softens glottal closure around nasals)
  setIn(4, 7, 0.7);
  setIn(4, 8, 0.7);
  setIn(4, 3, 0.8);

  // H5: Phrase-end respiratory relaxation (higher Oq, more pitch-synchronous aperiodicity, slight warmth)
  setIn(5, 13, 1.2);
  bHid[5] = -0.65;

  // H6: High-pitch vocal tract brightness & tighter open quotient
  setIn(6, 14, 0.9);
  setIn(6, 0, 0.35);

  // H7: High-vowel constriction breathiness (i/u naturally have slightly higher turbulence)
  setIn(7, 4, 0.85);
  setIn(7, 0, 0.4);

  // H8: Interrogative terminal pitch tension
  setIn(8, 15, 0.9);
  setIn(8, 13, 0.8);
  bHid[8] = -0.6;

  // Output projections:
  // 0: ΔF0 (interrogative terminal lift only; microprosody is already applied in phonemeConverter)
  setOut(0, 8, 0.55);

  // 1: ΔF1 (scaled by 65 Hz)
  setOut(1, 2, -0.35);
  setOut(1, 5, -0.25);
  setOut(1, 6, 0.30);

  // 2: ΔF2 (scaled by 180 Hz)
  setOut(2, 2, 0.75);
  setOut(2, 3, -0.70);

  // 3: ΔF3 (scaled by 160 Hz)
  setOut(3, 2, 0.40);
  setOut(3, 3, -0.35);

  // 4: ΔBW1 (scaled by 35 Hz)
  setOut(4, 4, 0.70);
  setOut(4, 5, 0.35);

  // 5: ΔBW2 (scaled by 55 Hz)
  setOut(5, 4, 0.80);
  setOut(5, 7, 0.30);

  // 6: ΔOq (scaled by 0.10)
  setOut(6, 0, 0.40);
  setOut(6, 5, 0.65);
  setOut(6, 6, -0.35);

  // 7: ΔAperiodicity (scaled by 0.18)
  setOut(7, 0, 0.55);
  setOut(7, 5, 0.70);
  setOut(7, 7, 0.30);

  return { wIn, wRec, bHid, wGate, bGate, wOut, bOut };
}

const DEFAULT_DDSP_WEIGHTS = buildCalibratedDdspWeights();

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

function isNasalSym(sym?: PhonemeSymbol): boolean {
  return sym === 'm' || sym === 'n' || sym === 'N' || sym === 'ny' || sym === 'my';
}

function isFrontVowel(sym?: PhonemeSymbol): boolean {
  return sym === 'i' || sym === 'e';
}

function isBackVowel(sym?: PhonemeSymbol): boolean {
  return sym === 'u' || sym === 'o';
}

/**
 * Paradigm C: Neural-Controlled Differentiable Formant Synthesis (DDSP).
 * Runs a lightweight gated recurrent network frame-by-frame to predict continuous
 * coarticulatory & voice-quality trajectories over the Landmark + All-Pole base.
 */
export function buildParadigmCFrames(
  plan: UtterancePlan,
  params: VoiceParams,
  vowelFormants: VowelFormantMap,
  weights: DdspWeights = DEFAULT_DDSP_WEIGHTS
): AllPoleFrame[] {
  // Start with Paradigm B's sharp acoustic landmarks as the physical prior
  const baseFrames = buildParadigmBFrames(plan, params, vowelFormants);
  if (baseFrames.length === 0) return baseFrames;

  const speed = Math.max(0.5, Math.min(2.0, params.speed));
  const shift = Math.max(0.6, Math.min(1.6, params.formantShift));
  const phonemes = plan.phonemes;

  // Map frame index -> phoneme event index + localPos
  const frameToPhoneme: Array<{ idx: number; pos: number }> = [];
  for (let i = 0; i < phonemes.length; i++) {
    const durMs = Math.max(10, phonemes[i].durationMs / speed);
    const n = Math.max(2, Math.round(durMs / FRAME_STEP_MS));
    for (let k = 0; k < n; k++) {
      frameToPhoneme.push({ idx: i, pos: n > 1 ? k / (n - 1) : 0 });
    }
  }

  const h = new Float32Array(HIDDEN_DIM);
  const hCand = new Float32Array(HIDDEN_DIM);
  const x = new Float32Array(IN_DIM);
  const y = new Float32Array(OUT_DIM);

  const total = baseFrames.length;
  for (let t = 0; t < total; t++) {
    const frame = baseFrames[t];
    const map = frameToPhoneme[Math.min(t, frameToPhoneme.length - 1)];
    const ev: PhonemeEvent = phonemes[map.idx];
    const prevEv = map.idx > 0 ? phonemes[map.idx - 1] : undefined;
    const nextEv = map.idx < phonemes.length - 1 ? phonemes[map.idx + 1] : undefined;
    const spec = getPhonemeSpec(ev.symbol, vowelFormants);
    const prevSpec = prevEv ? getPhonemeSpec(prevEv.symbol, vowelFormants) : undefined;

    // Build 16-dim contextual feature vector
    x[0] = isVowel(ev.symbol) ? 1 : 0;
    x[1] = !spec.voiced && spec.category !== 'pause' && spec.category !== 'sokuon' ? 1 : 0;
    x[2] = spec.voiced && !isVowel(ev.symbol) ? 1 : 0;
    x[3] = isNasalSym(ev.symbol) ? 1 : 0;
    x[4] = ev.symbol === 'i' || ev.symbol === 'u' ? 1 : 0;
    x[5] = prevSpec && !prevSpec.voiced && prevSpec.category !== 'pause' ? 1 : 0;
    x[6] = prevSpec && prevSpec.voiced && prevEv && !isVowel(prevEv.symbol) && !isNasalSym(prevEv.symbol) ? 1 : 0;
    x[7] = isNasalSym(prevEv?.symbol) ? 1 : 0;
    x[8] = isNasalSym(nextEv?.symbol) ? 1 : 0;
    x[9] = isFrontVowel(nextEv?.symbol) ? 1 : 0;
    x[10] = isBackVowel(nextEv?.symbol) ? 1 : 0;
    x[11] = map.pos;
    x[12] = Math.exp(-map.pos * 4);
    x[13] = total > 1 ? t / (total - 1) : 0;
    x[14] = Math.max(-1, Math.min(1, (frame.f0 - params.pitch) / Math.max(40, params.pitch * 0.3)));
    x[15] = plan.isInterrogative ? 1 : 0;

    // Gated Recurrent step
    for (let j = 0; j < HIDDEN_DIM; j++) {
      let sum = weights.bHid[j];
      let gSum = weights.bGate[j];
      const rowIn = j * IN_DIM;
      const rowRec = j * HIDDEN_DIM;
      for (let i = 0; i < IN_DIM; i++) {
        sum += weights.wIn[rowIn + i] * x[i];
        gSum += weights.wGate[rowIn + i] * x[i];
      }
      for (let r = 0; r < HIDDEN_DIM; r++) {
        sum += weights.wRec[rowRec + r] * h[r];
      }
      const z = sigmoid(gSum);
      hCand[j] = (1 - z) * h[j] + z * Math.tanh(sum);
    }
    h.set(hCand);

    // Output projection
    for (let o = 0; o < OUT_DIM; o++) {
      let sum = weights.bOut[o];
      const row = o * HIDDEN_DIM;
      for (let j = 0; j < HIDDEN_DIM; j++) {
        sum += weights.wOut[row + j] * h[j];
      }
      y[o] = Math.tanh(sum);
    }

    // Apply neural trajectory deltas to voiced vowels and (at gentler weight) voiced consonants/nasals
    if (isVowel(ev.symbol) && !ev.devoiced) {
      frame.f0 = Math.max(55, Math.min(580, frame.f0 + y[0] * 14));
      frame.f[0] = Math.max(180 * shift, frame.f[0] + y[1] * 65 * shift);
      frame.f[1] = Math.max(550 * shift, frame.f[1] + y[2] * 180 * shift);
      frame.f[2] = Math.max(1500 * shift, frame.f[2] + y[3] * 160 * shift);
      frame.bw[0] = Math.max(35, frame.bw[0] + y[4] * 35);
      frame.bw[1] = Math.max(50, frame.bw[1] + y[5] * 55);
      frame.openQuotient = Math.max(0.34, Math.min(0.76, frame.openQuotient + y[6] * 0.08));
      frame.aperiodicity = Math.max(0.02, Math.min(0.45, frame.aperiodicity + y[7] * 0.09));
    } else if (spec.voiced && spec.category !== 'pause' && spec.category !== 'sokuon') {
      frame.f[1] = Math.max(550 * shift, frame.f[1] + y[2] * 85 * shift);
      frame.f[2] = Math.max(1500 * shift, frame.f[2] + y[3] * 75 * shift);
      frame.bw[0] = Math.max(35, frame.bw[0] + y[4] * 18);
      frame.openQuotient = Math.max(0.34, Math.min(0.76, frame.openQuotient + y[6] * 0.05));
    }
  }

  return baseFrames;
}

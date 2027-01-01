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

const NASAL_ZERO_MAP: Partial<Record<PhonemeSymbol, number>> = {
  m: 950,
  my: 1050,
  n: 1350,
  ny: 1450,
  N: 1150,
};

function getLocus(sym: PhonemeSymbol, nextVowel: Vowel): { f1?: number; f2: number; f3: number; tauMs?: number } | null {
  switch (sym) {
    case 'p':
    case 'b':
      return { f2: 740, f3: 2100 };
    case 'py':
    case 'by':
      return { f2: 1950, f3: 2700 };
    case 't':
    case 'd':
      return { f2: 1800, f3: 2650 };
    case 'k':
    case 'g':
      return nextVowel === 'i' || nextVowel === 'e'
        ? { f2: 2350, f3: 2750 }
        : { f2: 1320, f3: 2350 };
    case 'ky':
    case 'gy':
      return { f2: 2350, f3: 2850 };
    case 'y':
      return { f1: 290, f2: 2250, f3: 3000, tauMs: 22 };
    case 'w':
      return { f1: 320, f2: 740, f3: 2280, tauMs: 22 };
    case 'z':
    case 's':
    case 'ts':
      return { f1: 280, f2: 1750, f3: 2650, tauMs: 14 };
    case 'j':
    case 'sh':
    case 'ch':
      return { f1: 280, f2: 2100, f3: 2850, tauMs: 16 };
    case 'ny':
    case 'my':
    case 'hy':
    case 'ry':
      return { f2: 2180, f3: 2880, tauMs: 18 };
    default:
      return null;
  }
}

/**
 * Paradigm B: Event-Driven Acoustic Landmark Synthesis
 * (Öhman Vocalic Continuum + Stevens Consonantal Landmarks).
 *
 * Layer 1: Smooth underlying vowel-to-vowel formant continuum across the entire utterance.
 * Layer 2: Crisp, non-uniform consonantal landmarks (10ms plosive burst + 22ms F1 cutback,
 *          5ms abrupt nasal release, 18ms alveolar tap amplitude/F3 dip, overlapping frication).
 */
export function buildParadigmBFrames(
  plan: UtterancePlan,
  params: VoiceParams,
  vowelFormants: VowelFormantMap
): AllPoleFrame[] {
  const speed = Math.max(0.5, Math.min(2.0, params.speed));
  const shift = Math.max(0.6, Math.min(1.6, params.formantShift));
  const qScale = Math.max(0.5, Math.min(2.5, params.formantQ));
  const baseOq = 0.60 - params.spectralTilt * 0.18;
  const voicedMaster = Math.max(0, 1 - Math.max(0, params.breathiness - 0.5) * 1.9);
  const baseAperiodicity = 0.025 + params.breathiness * 0.28;
  const baseAsp = 0.003 + params.breathiness * 0.24;

  const phonemes = plan.phonemes;
  if (phonemes.length === 0) return [];

  // Map each phoneme to its frame range
  const spans: Array<{
    ev: PhonemeEvent;
    startFrame: number;
    endFrame: number;
  }> = [];
  let totalFrames = 0;
  let accMs = 0;
  for (const ev of phonemes) {
    const durMs = Math.max(10, ev.durationMs / speed);
    accMs += durMs;
    const targetEnd = Math.max(totalFrames + 1, Math.round(accMs / FRAME_STEP_MS));
    spans.push({ ev, startFrame: totalFrames, endFrame: targetEnd });
    totalFrames = targetEnd;
  }

  // --- Layer 1: Compute continuous underlying Vowel Continuum (anchors at vowel centers) ---
  const vowelAnchors: Array<{ frame: number; vowel: Vowel; f: number[]; bw: number[] }> = [];
  for (const sp of spans) {
    if (isVowel(sp.ev.symbol)) {
      const spec = getPhonemeSpec(sp.ev.symbol, vowelFormants);
      vowelAnchors.push({
        frame: Math.floor((sp.startFrame + sp.endFrame) / 2),
        vowel: sp.ev.symbol,
        f: spec.formants.map((v) => v * shift),
        bw: spec.bandwidths.map((v) => v / qScale),
      });
    }
  }
  if (vowelAnchors.length === 0) {
    const spec = getPhonemeSpec('a', vowelFormants);
    vowelAnchors.push({
      frame: 0,
      vowel: 'a',
      f: spec.formants.map((v) => v * shift),
      bw: spec.bandwidths.map((v) => v / qScale),
    });
  }

  const continuumF: Array<[number, number, number, number, number]> = new Array(totalFrames);
  const continuumBw: Array<[number, number, number, number, number]> = new Array(totalFrames);

  for (let t = 0; t < totalFrames; t++) {
    let left = vowelAnchors[0];
    let right = vowelAnchors[vowelAnchors.length - 1];
    for (let a = 0; a < vowelAnchors.length - 1; a++) {
      if (t >= vowelAnchors[a].frame && t <= vowelAnchors[a + 1].frame) {
        left = vowelAnchors[a];
        right = vowelAnchors[a + 1];
        break;
      }
    }
    if (t <= left.frame) {
      continuumF[t] = [...left.f] as [number, number, number, number, number];
      continuumBw[t] = [...left.bw] as [number, number, number, number, number];
    } else if (t >= right.frame || left.frame === right.frame) {
      continuumF[t] = [...right.f] as [number, number, number, number, number];
      continuumBw[t] = [...right.bw] as [number, number, number, number, number];
    } else {
      const rawU = (t - left.frame) / (right.frame - left.frame);
      // Smoothstep cosine interpolation for natural tongue inertia
      const u = 0.5 - 0.5 * Math.cos(Math.PI * rawU);
      continuumF[t] = [0, 1, 2, 3, 4].map((m) => left.f[m] + (right.f[m] - left.f[m]) * u) as [
        number,
        number,
        number,
        number,
        number,
      ];
      continuumBw[t] = [0, 1, 2, 3, 4].map((m) => left.bw[m] + (right.bw[m] - left.bw[m]) * u) as [
        number,
        number,
        number,
        number,
        number,
      ];
    }
  }

  // --- Layer 2: Superimpose Sharp Consonantal Acoustic Landmarks ---
  const frames: AllPoleFrame[] = new Array(totalFrames);

  for (let sIdx = 0; sIdx < spans.length; sIdx++) {
    const sp = spans[sIdx];
    const ev = sp.ev;
    const prevEv = sIdx > 0 ? spans[sIdx - 1].ev : null;
    const nextEv = sIdx < spans.length - 1 ? spans[sIdx + 1].ev : null;
    const spec = getPhonemeSpec(ev.symbol, vowelFormants);
    const numFrames = sp.endFrame - sp.startFrame;
    const nextVowel: Vowel = nextEv && isVowel(nextEv.symbol) ? nextEv.symbol : 'a';
    const nasalHz = NASAL_ZERO_MAP[ev.symbol] ?? 0;

    for (let k = 0; k < numFrames; k++) {
      const gIdx = sp.startFrame + k;
      const pos = numFrames > 1 ? k / (numFrames - 1) : 0;
      const f0 = Math.max(55, Math.min(580, ev.f0Start + (ev.f0End - ev.f0Start) * pos));

      // Start from the smooth Vowel Continuum
      const f: [number, number, number, number, number] = [...continuumF[gIdx]];
      const bw: [number, number, number, number, number] = [...continuumBw[gIdx]];

      let voicing = spec.voiceGain * voicedMaster;
      let aspiration = spec.category === 'vowel' ? baseAsp : baseAsp * 0.35;
      let aperiodicity = baseAperiodicity;
      let fricGain = 0;
      let nasalZeroHz = 0;
      let nasalZeroDepth = 0;
      let oq = baseOq;

      if (spec.category === 'pause') {
        voicing = 0;
        aspiration = 0;
        aperiodicity = 0;
      } else if (spec.category === 'sokuon') {
        // Geminate /q/: before fricatives (s/sh/f/h), smoothly pre-extend frication on second half
        voicing = 0;
        aspiration = 0;
        aperiodicity = 0;
        const nextEvForQ = sIdx < spans.length - 1 ? spans[sIdx + 1].ev : null;
        if (
          nextEvForQ &&
          (nextEvForQ.symbol === 's' || nextEvForQ.symbol === 'sh' || nextEvForQ.symbol === 'f' || nextEvForQ.symbol === 'h') &&
          pos > 0.45
        ) {
          fricGain = 0.14 * ((pos - 0.45) / 0.55);
        }
      } else if (spec.category === 'vowel' && ev.devoiced) {
        voicing = 0;
        aspiration = 0.34;
        aperiodicity = 0;
      } else if (spec.category === 'vowel') {
        // Post-consonant Landmark: F1 cutback + exponential Locus/Glide F2/F3 transition!
        if (prevEv) {
          const locus = getLocus(prevEv.symbol, ev.symbol as Vowel);
          const msFromOnset = k * FRAME_STEP_MS;
          const isGlide = prevEv.symbol === 'y' || prevEv.symbol === 'w';
          const windowMs = isGlide ? 60 : 45;
          if (locus && msFromOnset < windowMs) {
            const tau = locus.tauMs ?? 14;
            const decay = Math.exp(-msFromOnset / tau);
            const f1Target = locus.f1 ?? 220;
            const f1Blend = isGlide ? 0.65 * decay : 0.55 * decay;
            f[0] = f[0] * (1 - f1Blend) + f1Target * shift * f1Blend;
            f[1] = f[1] * (1 - decay) + locus.f2 * shift * decay;
            f[2] = f[2] * (1 - 0.72 * decay) + locus.f3 * shift * (0.72 * decay);
            if (!isGlide && !prevEv.voiced) {
              aperiodicity = Math.min(0.32, baseAperiodicity + 0.07 * decay);
            }
          }
        }
        // Coarticulated nasal bleed on vowel edges adjacent to nasals
        const prevIsNasal = prevEv && (prevEv.symbol === 'm' || prevEv.symbol === 'my' || prevEv.symbol === 'n' || prevEv.symbol === 'ny' || prevEv.symbol === 'N');
        const nextEv = sIdx < spans.length - 1 ? spans[sIdx + 1].ev : null;
        const nextIsNasal = nextEv && (nextEv.symbol === 'm' || nextEv.symbol === 'my' || nextEv.symbol === 'n' || nextEv.symbol === 'ny' || nextEv.symbol === 'N');
        const bleedPrev = prevIsNasal ? Math.max(0, 1 - pos * 2.2) : 0;
        const bleedNext = nextIsNasal ? Math.max(0, (pos - 0.55) / 0.45) : 0;
        const nasalBleed = Math.max(bleedPrev, bleedNext);
        if (nasalBleed > 0.05) {
          nasalZeroHz = 1150 * shift;
          nasalZeroDepth = nasalBleed * 0.28;
        }
        // Phrase-end breathing taper (gentle, natural relaxation without harsh rasp)
        const globalPos = gIdx / Math.max(1, totalFrames - 1);
        if (globalPos > 0.78) {
          const endAmt = (globalPos - 0.78) / 0.22;
          aperiodicity += 0.045 * endAmt;
          oq += 0.06 * endAmt;
        }
      } else if (spec.category === 'plosive' || spec.category === 'affricate') {
        // Sharp Plosive Landmark: crisp closure -> 10ms release burst -> rapid VOT
        const cr = spec.closureRatio ?? 0.52;
        const br = spec.burstRatio ?? 0.24;
        if (pos < cr) {
          voicing = spec.voiced ? spec.voiceGain * 0.32 * voicedMaster : 0;
          aspiration = 0;
          aperiodicity = 0.02;
          f[0] = 220 * shift;
        } else if (pos < cr + br) {
          const burstEnv = Math.sin(Math.PI * ((pos - cr) / Math.max(0.05, br)));
          voicing = spec.voiced ? spec.voiceGain * 0.52 * voicedMaster : 0;
          const burstScale = spec.category === 'affricate' ? (spec.voiced ? 0.95 : 0.68) : 0.55;
          fricGain = (spec.noiseGain ?? 0.45) * burstScale * (0.45 + 0.55 * burstEnv);
          aspiration = 0.12;
          f[0] = spec.formants[0] * shift;
          const locus = getLocus(ev.symbol, nextVowel);
          if (locus) {
            f[1] = locus.f2 * shift;
            f[2] = locus.f3 * shift;
          }
        } else {
          voicing = spec.voiced ? spec.voiceGain * voicedMaster : 0;
          aspiration = 0.10;
        }
      } else if (spec.category === 'nasal' || spec.category === 'moraic_nasal') {
        // Sharp Nasal Landmark with /N/ place assimilation ([m]/[n]/[ŋ]/[ɴ]) -> abrupt 5ms oral release
        const nextEvN = sIdx < spans.length - 1 ? spans[sIdx + 1].ev : null;
        let nZero = nasalHz;
        if (ev.symbol === 'N') {
          const ns = nextEvN?.symbol;
          if (ns === 'p' || ns === 'b' || ns === 'm' || ns === 'py' || ns === 'by' || ns === 'my') nZero = 950;
          else if (ns === 'k' || ns === 'g' || ns === 'ky' || ns === 'gy') nZero = 1650;
          else if (ns === 't' || ns === 'd' || ns === 'n' || ns === 's' || ns === 'z' || ns === 'r' || ns === 'ts' || ns === 'ch' || ns === 'j') nZero = 1350;
          else nZero = 1100;
        }
        f[0] = 265 * shift;
        bw[0] = 75 / qScale;
        bw[1] = 220 / qScale;
        bw[2] = 260 / qScale;
        nasalZeroHz = nZero * shift;
        nasalZeroDepth = k === numFrames - 1 ? 0.25 : 0.94; // Abrupt release on final 5ms frame!
        voicing = 0.78 * voicedMaster;
        aperiodicity = 0.04;
      } else if (spec.category === 'approximant') {
        // Semivowel / Glide Landmark (/y/ high-F2 palatal, /w/ low-F2 labial):
        // Strongly pull F1/F2/F3 to glide target (peaking mid-glide) then release smoothly into next vowel!
        const glideBell = Math.sin(Math.PI * Math.pow(pos, 0.72));
        const blend = 0.45 + 0.55 * glideBell;
        f[0] = f[0] * (1 - blend) + spec.formants[0] * shift * blend;
        f[1] = f[1] * (1 - blend) + spec.formants[1] * shift * blend;
        f[2] = f[2] * (1 - blend * 0.85) + spec.formants[2] * shift * (blend * 0.85);
        voicing = (0.94 - 0.14 * glideBell) * voicedMaster;
        aperiodicity = baseAperiodicity + 0.04 * glideBell;
      } else if (spec.category === 'flap') {
        // Japanese Alveolar Tap /ɾ/ Landmark: crisp 15-20ms amplitude & F3 dip over vowel continuum!
        const tapBell = Math.sin(Math.PI * pos);
        voicing = (0.95 - 0.62 * tapBell) * voicedMaster;
        f[0] = f[0] * (1 - 0.35 * tapBell) + 260 * shift * (0.35 * tapBell);
        f[2] = Math.max(1500 * shift, f[2] - 460 * shift * tapBell);
        aperiodicity = baseAperiodicity + 0.08 * tapBell;
      } else if (spec.category === 'fricative') {
        // Fricative Landmark: narrow vocal tract constriction + clear front-cavity frication!
        const env = Math.sin(Math.PI * Math.min(1, pos * 1.05));
        const isGlottalH = spec.symbol === 'h' || spec.symbol === 'hy';
        if (!isGlottalH) {
          // Pull formants to constriction target (critical for voiced /z, v/ so F1 drops to ~260 Hz!)
          const constrict = 0.40 + 0.55 * env;
          f[0] = f[0] * (1 - constrict) + spec.formants[0] * shift * constrict;
          f[1] = f[1] * (1 - constrict * 0.85) + spec.formants[1] * shift * (constrict * 0.85);
          f[2] = f[2] * (1 - constrict * 0.65) + spec.formants[2] * shift * (constrict * 0.65);
        }
        if (spec.voiced) {
          // Voiced fricative (/z, v/): moderated voice bar + crisp voiced sibilant turbulence
          voicing = spec.voiceGain * (0.68 - 0.24 * env) * voicedMaster;
          fricGain = (spec.noiseGain ?? 0.34) * 1.15 * (0.45 + 0.55 * env);
          aperiodicity = Math.min(0.35, baseAperiodicity + 0.12 * env);
          aspiration = 0.03;
        } else {
          voicing = 0;
          fricGain =
            (spec.noiseGain ?? 0.45) *
            (isGlottalH ? 0.20 : 0.56) *
            (0.52 + 0.48 * env);
          aspiration = isGlottalH ? 0.32 : 0.04;
        }
      }

      let burstFreq = spec.noiseFreq ?? 3600;
      if (ev.symbol === 'h' || ev.symbol === 'hy') {
        if (ev.symbol === 'hy' || nextVowel === 'i') burstFreq = 3200;
        else if (nextVowel === 'u') burstFreq = 1650;
        else burstFreq = 2200;
      } else if (ev.symbol === 'k' || ev.symbol === 'g' || ev.symbol === 'ky' || ev.symbol === 'gy') {
        if (ev.symbol === 'ky' || ev.symbol === 'gy' || nextVowel === 'i' || nextVowel === 'e') {
          burstFreq = 2850;
        } else if (nextVowel === 'o' || nextVowel === 'u') {
          burstFreq = 1550;
        } else {
          burstFreq = 1850;
        }
      }

      frames[gIdx] = {
        f0,
        f,
        bw,
        voicing,
        openQuotient: oq,
        aperiodicity,
        aspiration,
        nasalZeroHz,
        nasalZeroDepth,
        fricGain,
        fricFreq: burstFreq * Math.pow(shift, 0.4),
        fricQ: spec.noiseQ ?? 2.2,
      };
    }
  }

  // 4-frame fade-out tail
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

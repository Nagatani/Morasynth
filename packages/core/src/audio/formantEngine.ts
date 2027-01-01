import type {
  FormantEnhancements,
  PhonemeEvent,
  PhonemeSymbol,
  UtterancePlan,
  VoiceParams,
  Vowel,
  VowelFormantMap,
} from '../types.js';
import { createGlottalWave, getNoiseBuffer, getRoomImpulseBuffer } from './glottalSource.js';
import { getPhonemeSpec, isVowel } from './phonemeTable.js';

const NUM_FORMANTS = 5;
const MIN_FREQ = 40;
const MAX_FREQ_RATIO = 0.44;

export const DEFAULT_FORMANT_ENHANCEMENTS: FormantEnhancements = {
  cascadeVoiced: true,
  nasalAntiformant: true,
  locusTransitions: true,
  microprosody: true,
  dynamicBreath: true,
  roomReverb: true,
};

export const NO_FORMANT_ENHANCEMENTS: FormantEnhancements = {
  cascadeVoiced: false,
  nasalAntiformant: false,
  locusTransitions: false,
  microprosody: false,
  dynamicBreath: false,
  roomReverb: false,
};

function clampFreq(freq: number, sampleRate: number): number {
  return Math.max(MIN_FREQ, Math.min(sampleRate * MAX_FREQ_RATIO, freq));
}

function computeQ(freq: number, bandwidth: number, qScale: number, cascade: boolean): number {
  const bw = Math.max(55, bandwidth * (cascade ? 1.15 : 1.25));
  return Math.max(0.8, Math.min(cascade ? 12 : 11, (freq / bw) * qScale));
}

// Klatt parallel-formant alternating polarity (+F1, -F2, +F3, -F4, +F5)
const FORMANT_POLARITY = [1, -1, 1, -1, 1] as const;

// Cascade peaking resonator peak gains in dB (F1..F5)
const CASCADE_PEAK_DB = [14.5, 12.5, 9.5, 5.5, 3.0] as const;

// Enhancement #2: Nasal anti-formant (zero) target frequencies (Hz)
const NASAL_ZERO_FREQ: Partial<Record<PhonemeSymbol, number>> = {
  m: 950,
  my: 1050,
  n: 1350,
  ny: 1450,
  N: 1150,
};

// Enhancement #3: Delattre-Liberman-Cooper Locus frequencies (F2, F3 in Hz) for plosives
function getPlosiveLocus(
  prevConsonant: PhonemeSymbol,
  vowel: Vowel
): { f2: number; f3: number } | null {
  switch (prevConsonant) {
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
      // Velar locus coarticulates strongly with front vs back vowels
      return vowel === 'i' || vowel === 'e'
        ? { f2: 2350, f3: 2750 }
        : { f2: 1320, f3: 2350 };
    case 'ky':
    case 'gy':
      return { f2: 2350, f3: 2850 };
    default:
      return null;
  }
}

export interface ScheduledPlayback {
  readonly startTime: number;
  readonly endTime: number;
  readonly durationSec: number;
  stop: () => void;
}

interface SynthGraphNodes {
  glottalOsc: OscillatorNode;
  voicedGain: GainNode;
  breathNoise: AudioBufferSourceNode;
  breathGain: GainNode;
  consonantNoise: AudioBufferSourceNode;
  consonantFilter: BiquadFilterNode;
  consonantGain: GainNode;
  vibratoOsc: OscillatorNode;
  vibratoGain: GainNode;
  jitterOsc: OscillatorNode;
  jitterGain: GainNode;
  shimmerOsc: OscillatorNode;
  shimmerGain: GainNode;
  cascadeTiltFilter: BiquadFilterNode | null;
  formantFilters: BiquadFilterNode[];
  formantGains: GainNode[];
  nasalZeroFilter: BiquadFilterNode;
  voicedBus: GainNode;
  voicedWarmthFilter: BiquadFilterNode;
  sumBus: GainNode;
  makeupGain: GainNode;
  compressor: DynamicsCompressorNode;
  outputGain: GainNode;
  cascadeMode: boolean;
  allNodes: AudioNode[];
  stopAndDisconnect: (atTime?: number) => void;
}

function buildSynthGraph(
  ctx: BaseAudioContext,
  destination: AudioNode,
  params: VoiceParams,
  enhancements: FormantEnhancements
): SynthGraphNodes {
  const allNodes: AudioNode[] = [];
  const cascadeMode = enhancements.cascadeVoiced;

  // 1. Glottal voiced source
  const glottalOsc = ctx.createOscillator();
  glottalOsc.setPeriodicWave(createGlottalWave(ctx, params.spectralTilt));
  glottalOsc.frequency.value = params.pitch;

  const voicedGain = ctx.createGain();
  voicedGain.gain.value = 0;

  // 2. Breathiness / aspiration source
  const breathNoise = ctx.createBufferSource();
  breathNoise.buffer = getNoiseBuffer(ctx);
  breathNoise.loop = true;

  const breathGain = ctx.createGain();
  breathGain.gain.value = 0;

  // 3. Consonant frication / plosive burst source (parallel branch)
  const consonantNoise = ctx.createBufferSource();
  consonantNoise.buffer = getNoiseBuffer(ctx);
  consonantNoise.loop = true;

  const consonantFilter = ctx.createBiquadFilter();
  consonantFilter.type = 'bandpass';
  consonantFilter.frequency.value = 3500;
  consonantFilter.Q.value = 2.0;

  const consonantGain = ctx.createGain();
  consonantGain.gain.value = 0;

  // 4. Modulators: Vibrato, Jitter, Shimmer
  const vibratoOsc = ctx.createOscillator();
  vibratoOsc.type = 'sine';
  vibratoOsc.frequency.value = params.vibratoRate;

  const vibratoGain = ctx.createGain();
  vibratoGain.gain.value = params.pitch * 0.085 * params.vibratoDepth;

  const jitterOsc = ctx.createOscillator();
  jitterOsc.type = 'triangle';
  jitterOsc.frequency.value = 27.3;

  const jitterGain = ctx.createGain();
  jitterGain.gain.value = params.pitch * 0.014 * params.jitter;

  const shimmerOsc = ctx.createOscillator();
  shimmerOsc.type = 'sine';
  shimmerOsc.frequency.value = 19.7;

  const shimmerGain = ctx.createGain();
  shimmerGain.gain.value = 0.06 * params.shimmer;

  // 5. Formant Vocal Tract Filter Bank (Enhancement #1: Cascade Peaking vs Parallel Bandpass)
  const formantFilters: BiquadFilterNode[] = [];
  const formantGains: GainNode[] = [];
  const voicedBus = ctx.createGain();
  voicedBus.gain.value = 1.0;

  let cascadeTiltFilter: BiquadFilterNode | null = null;

  if (cascadeMode) {
    // Cascade Klatt 80 voiced branch: gentle spectral-tilt LPF -> F1 -> F2 -> F3 -> F4 -> F5 peaking resonators
    cascadeTiltFilter = ctx.createBiquadFilter();
    cascadeTiltFilter.type = 'lowpass';
    cascadeTiltFilter.frequency.value = clampFreq(1100 + params.spectralTilt * 500, ctx.sampleRate);
    cascadeTiltFilter.Q.value = 0.65;

    voicedGain.connect(cascadeTiltFilter);
    breathGain.connect(cascadeTiltFilter);
    allNodes.push(cascadeTiltFilter);

    let prevNode: AudioNode = cascadeTiltFilter;
    for (let i = 0; i < NUM_FORMANTS; i++) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'peaking';
      filter.frequency.value = clampFreq(500 * (i + 1), ctx.sampleRate);
      filter.Q.value = 5;
      filter.gain.value = CASCADE_PEAK_DB[i];

      prevNode.connect(filter);
      prevNode = filter;
      formantFilters.push(filter);
      allNodes.push(filter);
    }
    const cascadeScale = ctx.createGain();
    cascadeScale.gain.value = 0.28;
    prevNode.connect(cascadeScale);
    cascadeScale.connect(voicedBus);
    allNodes.push(cascadeScale);
  } else {
    // Classic parallel 5-bandpass Klatt alternating-polarity bank
    for (let i = 0; i < NUM_FORMANTS; i++) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = clampFreq(500 * (i + 1), ctx.sampleRate);
      filter.Q.value = 5;

      const gain = ctx.createGain();
      gain.gain.value = 0.5 * FORMANT_POLARITY[i];

      voicedGain.connect(filter);
      breathGain.connect(filter);
      filter.connect(gain);
      gain.connect(voicedBus);

      formantFilters.push(filter);
      formantGains.push(gain);
      allNodes.push(filter, gain);
    }
  }

  // Enhancement #2: Nasal Anti-Formant (zero / notch) peaking filter (0 dB transparent on oral sounds)
  const nasalZeroFilter = ctx.createBiquadFilter();
  nasalZeroFilter.type = 'peaking';
  nasalZeroFilter.frequency.value = 1150;
  nasalZeroFilter.Q.value = 3.2;
  nasalZeroFilter.gain.value = 0;

  const voicedWarmthFilter = ctx.createBiquadFilter();
  voicedWarmthFilter.type = 'lowpass';
  voicedWarmthFilter.frequency.value = clampFreq(4400 + params.spectralTilt * 1000, ctx.sampleRate);
  voicedWarmthFilter.Q.value = 0.65;

  const sumBus = ctx.createGain();
  sumBus.gain.value = 1.0;

  voicedBus.connect(nasalZeroFilter);
  nasalZeroFilter.connect(voicedWarmthFilter);
  voicedWarmthFilter.connect(sumBus);

  // 6. Makeup gain & smooth master limiter
  const makeupGain = ctx.createGain();
  makeupGain.gain.value = cascadeMode ? 2.6 : 4.6;

  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -12;
  compressor.knee.value = 16;
  compressor.ratio.value = 5;
  compressor.attack.value = 0.005;
  compressor.release.value = 0.12;

  const outputGain = ctx.createGain();
  outputGain.gain.value = params.volume * 1.15;

  // Connect sources & modulators
  glottalOsc.connect(voicedGain);
  breathNoise.connect(breathGain);

  consonantNoise.connect(consonantFilter);
  consonantFilter.connect(consonantGain);
  consonantGain.connect(sumBus);

  vibratoOsc.connect(vibratoGain);
  vibratoGain.connect(glottalOsc.frequency);

  jitterOsc.connect(jitterGain);
  jitterGain.connect(glottalOsc.frequency);

  shimmerOsc.connect(shimmerGain);
  shimmerGain.connect(sumBus.gain);

  sumBus.connect(makeupGain);
  makeupGain.connect(compressor);

  // Enhancement #6: Subtle early-reflection studio reverb (ConvolverNode)
  if (enhancements.roomReverb && typeof ctx.createConvolver === 'function') {
    const dryGain = ctx.createGain();
    dryGain.gain.value = 0.92;

    const convolver = ctx.createConvolver();
    convolver.buffer = getRoomImpulseBuffer(ctx);

    const wetGain = ctx.createGain();
    wetGain.gain.value = 0.11;

    compressor.connect(dryGain);
    dryGain.connect(outputGain);
    compressor.connect(convolver);
    convolver.connect(wetGain);
    wetGain.connect(outputGain);
    allNodes.push(dryGain, convolver, wetGain);
  } else {
    compressor.connect(outputGain);
  }

  outputGain.connect(destination);

  allNodes.push(
    glottalOsc,
    voicedGain,
    breathNoise,
    breathGain,
    consonantNoise,
    consonantFilter,
    consonantGain,
    vibratoOsc,
    vibratoGain,
    jitterOsc,
    jitterGain,
    shimmerOsc,
    shimmerGain,
    voicedBus,
    nasalZeroFilter,
    voicedWarmthFilter,
    sumBus,
    makeupGain,
    compressor,
    outputGain
  );

  let disposed = false;
  const stopAndDisconnect = (atTime?: number) => {
    if (disposed) return;
    disposed = true;
    const stopTime = atTime ?? ctx.currentTime;
    const stoppables = [glottalOsc, breathNoise, consonantNoise, vibratoOsc, jitterOsc, shimmerOsc];
    for (const node of stoppables) {
      try {
        node.stop(stopTime);
      } catch {
        // Already stopped
      }
    }
    const disconnectAll = () => {
      for (const node of allNodes) {
        try {
          node.disconnect();
        } catch {
          // Ignore
        }
      }
    };
    if (atTime === undefined || atTime <= ctx.currentTime) {
      disconnectAll();
    } else {
      const delayMs = Math.max(0, (atTime - ctx.currentTime) * 1000 + 30);
      setTimeout(disconnectAll, delayMs);
    }
  };

  return {
    glottalOsc,
    voicedGain,
    breathNoise,
    breathGain,
    consonantNoise,
    consonantFilter,
    consonantGain,
    vibratoOsc,
    vibratoGain,
    jitterOsc,
    jitterGain,
    shimmerOsc,
    shimmerGain,
    cascadeTiltFilter,
    formantFilters,
    formantGains,
    nasalZeroFilter,
    voicedBus,
    voicedWarmthFilter,
    sumBus,
    makeupGain,
    compressor,
    outputGain,
    cascadeMode,
    allNodes,
    stopAndDisconnect,
  };
}

/**
 * Schedules a complete UtterancePlan onto any BaseAudioContext with configurable enhancements.
 */
export function scheduleUtterance(
  ctx: BaseAudioContext,
  destination: AudioNode,
  plan: UtterancePlan,
  params: VoiceParams,
  vowelFormants: VowelFormantMap,
  startTime: number = ctx.currentTime + 0.015,
  enhancements: FormantEnhancements = DEFAULT_FORMANT_ENHANCEMENTS
): ScheduledPlayback {
  const graph = buildSynthGraph(ctx, destination, params, enhancements);
  const sr = ctx.sampleRate;
  const speed = Math.max(0.5, Math.min(2.0, params.speed));

  const phonemes = plan.phonemes;
  if (phonemes.length === 0) {
    graph.stopAndDisconnect(startTime);
    return {
      startTime,
      endTime: startTime,
      durationSec: 0,
      stop: () => graph.stopAndDisconnect(),
    };
  }

  graph.glottalOsc.start(startTime);
  graph.breathNoise.start(startTime);
  graph.consonantNoise.start(startTime);
  graph.vibratoOsc.start(startTime);
  graph.jitterOsc.start(startTime);
  graph.shimmerOsc.start(startTime);

  graph.voicedGain.gain.setValueAtTime(0, startTime);
  graph.breathGain.gain.setValueAtTime(0, startTime);
  graph.consonantGain.gain.setValueAtTime(0, startTime);

  const voicedMaster = Math.max(0, 1 - Math.max(0, params.breathiness - 0.5) * 1.9);
  const baseBreathGain = 0.012 + params.breathiness * 0.24;
  const baseWarmthHz = 4400 + params.spectralTilt * 1000;

  let cursor = startTime;
  const baseCoartSec = 0.016 + params.coarticulation * 0.036;
  const consonantScale = graph.cascadeMode ? 1.55 : 1.0;

  for (let i = 0; i < phonemes.length; i++) {
    const ev: PhonemeEvent = phonemes[i];
    const prevEv: PhonemeEvent | undefined = i > 0 ? phonemes[i - 1] : undefined;
    const spec = getPhonemeSpec(ev.symbol, vowelFormants);
    const durSec = Math.max(0.01, (ev.durationMs / 1000) / speed);
    const segStart = cursor;
    const segEnd = segStart + durSec;
    const transitionSec = Math.min(baseCoartSec, durSec * 0.55);
    const rampTime = segStart + transitionSec;
    const progress = phonemes.length > 1 ? i / (phonemes.length - 1) : 0;

    // Enhancement #3: Check if this vowel follows a plosive for Locus CV transition
    const locus =
      enhancements.locusTransitions && isVowel(ev.symbol) && prevEv
        ? getPlosiveLocus(prevEv.symbol, ev.symbol)
        : null;

    // 1. Formant targets (F1-F5)
    for (let f = 0; f < NUM_FORMANTS; f++) {
      const targetFreq = clampFreq(spec.formants[f] * params.formantShift, sr);
      const targetQ = computeQ(targetFreq, spec.bandwidths[f], params.formantQ, graph.cascadeMode);

      if (i === 0) {
        graph.formantFilters[f].frequency.setValueAtTime(targetFreq, segStart);
        graph.formantFilters[f].Q.setValueAtTime(targetQ, segStart);
      } else if (locus && (f === 1 || f === 2)) {
        const locusFreq = clampFreq((f === 1 ? locus.f2 : locus.f3) * params.formantShift, sr);
        const locusArrive = Math.min(segEnd, segStart + Math.min(0.042, durSec * 0.55));
        graph.formantFilters[f].frequency.linearRampToValueAtTime(locusFreq, segStart + 0.004);
        graph.formantFilters[f].frequency.exponentialRampToValueAtTime(targetFreq, locusArrive);
        graph.formantFilters[f].Q.linearRampToValueAtTime(targetQ, rampTime);
      } else {
        graph.formantFilters[f].frequency.linearRampToValueAtTime(targetFreq, rampTime);
        graph.formantFilters[f].Q.linearRampToValueAtTime(targetQ, rampTime);
      }

      if (graph.cascadeMode) {
        // Scale peaking gain gently for nasals (attenuate F2-F4 naturally)
        const nasalDamp = spec.category === 'nasal' || spec.category === 'moraic_nasal'
          ? (f === 0 ? 1.0 : 0.35)
          : 1.0;
        const peakDb = CASCADE_PEAK_DB[f] * nasalDamp;
        if (i === 0) {
          graph.formantFilters[f].gain.setValueAtTime(peakDb, segStart);
        } else {
          graph.formantFilters[f].gain.linearRampToValueAtTime(peakDb, rampTime);
        }
      } else {
        const formantBoost = f === 0 ? 1.0 : f === 1 ? 1.12 : f === 2 ? 1.0 : 0.75;
        const targetAmp = spec.amplitudes[f] * formantBoost * FORMANT_POLARITY[f];
        if (i === 0) {
          graph.formantGains[f].gain.setValueAtTime(targetAmp, segStart);
        } else {
          graph.formantGains[f].gain.linearRampToValueAtTime(targetAmp, rampTime);
        }
      }
    }

    // Enhancement #2: Nasal anti-formant (zero / notch)
    if (enhancements.nasalAntiformant) {
      const zeroHz = NASAL_ZERO_FREQ[ev.symbol];
      if (zeroHz) {
        const scaledZero = clampFreq(zeroHz * params.formantShift, sr);
        graph.nasalZeroFilter.frequency.linearRampToValueAtTime(scaledZero, rampTime);
        graph.nasalZeroFilter.gain.linearRampToValueAtTime(-16, rampTime);
      } else {
        graph.nasalZeroFilter.gain.linearRampToValueAtTime(0, rampTime);
      }
    }

    // Enhancement #5: Dynamic phrase-level glottal breathiness & warmth taper
    const breathArcMult = enhancements.dynamicBreath
      ? 1.0 + Math.max(0, progress - 0.65) * 1.85
      : 1.0;
    if (enhancements.dynamicBreath) {
      const warmthHz = clampFreq(baseWarmthHz + 350 - progress * 950, sr);
      graph.voicedWarmthFilter.frequency.linearRampToValueAtTime(warmthHz, segEnd);
    }

    // 2. Smooth continuous F0 pitch contour
    const f0Start = Math.max(50, Math.min(600, ev.f0Start));
    const f0End = Math.max(50, Math.min(600, ev.f0End));
    if (i === 0) {
      graph.glottalOsc.frequency.setValueAtTime(f0Start, segStart);
    } else {
      graph.glottalOsc.frequency.linearRampToValueAtTime(f0Start, segStart + Math.min(0.018, durSec * 0.35));
    }
    graph.glottalOsc.frequency.linearRampToValueAtTime(f0End, segEnd);

    // 3. Smooth click-free source envelopes
    if (spec.category === 'pause' || spec.category === 'sokuon') {
      const fade = Math.min(0.012, durSec * 0.35);
      graph.voicedGain.gain.linearRampToValueAtTime(0, segStart + fade);
      graph.breathGain.gain.linearRampToValueAtTime(0, segStart + fade);
      graph.consonantGain.gain.linearRampToValueAtTime(0, segStart + fade);
      graph.voicedGain.gain.linearRampToValueAtTime(0, segEnd);
      graph.breathGain.gain.linearRampToValueAtTime(0, segEnd);
      graph.consonantGain.gain.linearRampToValueAtTime(0, segEnd);
    } else if (spec.category === 'vowel' && ev.devoiced) {
      const attack = Math.min(0.014, durSec * 0.3);
      const release = Math.min(0.014, durSec * 0.3);
      graph.voicedGain.gain.linearRampToValueAtTime(0.0, segStart + attack);
      graph.consonantGain.gain.linearRampToValueAtTime(0.0, segStart + attack);
      graph.breathGain.gain.linearRampToValueAtTime(0.24, segStart + attack);
      graph.breathGain.gain.linearRampToValueAtTime(0.20, Math.max(segStart + attack, segEnd - release));
    } else if (spec.category === 'plosive' || spec.category === 'affricate') {
      const closureRatio = spec.closureRatio ?? 0.5;
      const burstRatio = spec.burstRatio ?? 0.25;
      const closureEnd = segStart + durSec * closureRatio;
      const burstEnd = Math.min(segEnd, closureEnd + durSec * burstRatio);

      const noiseFreq = clampFreq((spec.noiseFreq ?? 2500) * Math.pow(params.formantShift, 0.45), sr);
      graph.consonantFilter.frequency.linearRampToValueAtTime(noiseFreq, segStart + Math.min(0.01, durSec * 0.25));
      graph.consonantFilter.Q.linearRampToValueAtTime(Math.max(1.2, (spec.noiseQ ?? 2.0) * 0.9), segStart + Math.min(0.01, durSec * 0.25));

      const closureFade = Math.min(0.01, (closureEnd - segStart) * 0.5);
      const preVoice = spec.voiced ? spec.voiceGain * 0.42 * voicedMaster : 0;
      graph.voicedGain.gain.linearRampToValueAtTime(preVoice, segStart + closureFade);
      graph.breathGain.gain.linearRampToValueAtTime(0, segStart + closureFade);
      graph.consonantGain.gain.linearRampToValueAtTime(0, segStart + closureFade);
      graph.consonantGain.gain.linearRampToValueAtTime(0, closureEnd);

      const burstGain = (spec.noiseGain ?? 0.45) * 0.14 * consonantScale;
      const burstPeakTime = Math.min(burstEnd, closureEnd + 0.008);
      graph.consonantGain.gain.linearRampToValueAtTime(burstGain, burstPeakTime);
      graph.consonantGain.gain.linearRampToValueAtTime(burstGain * 0.25, burstEnd);
      graph.consonantGain.gain.linearRampToValueAtTime(0, segEnd);

      graph.voicedGain.gain.linearRampToValueAtTime(preVoice, closureEnd);
      if (spec.voiced) {
        graph.voicedGain.gain.linearRampToValueAtTime(spec.voiceGain * voicedMaster, segEnd);
      } else {
        graph.voicedGain.gain.linearRampToValueAtTime(0, burstEnd);
      }
      graph.breathGain.gain.linearRampToValueAtTime(
        spec.voiced ? baseBreathGain * 0.5 : 0.035,
        segEnd
      );
    } else if (spec.category === 'fricative') {
      const attack = Math.min(0.018, durSec * 0.35);
      const release = Math.min(0.016, durSec * 0.3);
      const noiseFreq = clampFreq((spec.noiseFreq ?? 3800) * Math.pow(params.formantShift, 0.4), sr);
      graph.consonantFilter.frequency.linearRampToValueAtTime(noiseFreq, segStart + attack);
      graph.consonantFilter.Q.linearRampToValueAtTime(Math.max(1.2, (spec.noiseQ ?? 2.0) * 0.85), segStart + attack);

      const fGain =
        (spec.noiseGain ?? 0.45) *
        (spec.symbol === 'h' || spec.symbol === 'hy' ? 0.07 : 0.11) *
        consonantScale;
      graph.consonantGain.gain.linearRampToValueAtTime(fGain, segStart + attack);
      graph.consonantGain.gain.linearRampToValueAtTime(fGain * 0.85, Math.max(segStart + attack, segEnd - release));
      graph.consonantGain.gain.linearRampToValueAtTime(0.015, segEnd);

      const vGain = spec.voiced ? spec.voiceGain * voicedMaster : 0;
      graph.voicedGain.gain.linearRampToValueAtTime(vGain, segStart + attack);
      graph.breathGain.gain.linearRampToValueAtTime(
        spec.symbol === 'h' || spec.symbol === 'hy' ? 0.10 : baseBreathGain * 0.3,
        segStart + attack
      );
    } else {
      const attack = Math.min(0.018, durSec * 0.35);
      const vGain = spec.voiceGain * voicedMaster;
      const bGain = baseBreathGain * breathArcMult * (spec.category === 'vowel' ? 1.0 : 0.5);

      graph.voicedGain.gain.linearRampToValueAtTime(vGain, segStart + attack);
      graph.breathGain.gain.linearRampToValueAtTime(bGain, segStart + attack);
      graph.consonantGain.gain.linearRampToValueAtTime(0, segStart + Math.min(0.014, durSec * 0.3));
    }

    cursor = segEnd;
  }

  // Smooth release tail (+ room reverb ring-out if enabled)
  const releaseTailSec = enhancements.roomReverb ? 0.065 : 0.018;
  const endTime = cursor + releaseTailSec;
  graph.voicedGain.gain.linearRampToValueAtTime(0, cursor + 0.018);
  graph.breathGain.gain.linearRampToValueAtTime(0, cursor + 0.018);
  graph.consonantGain.gain.linearRampToValueAtTime(0, cursor + 0.018);

  graph.stopAndDisconnect(endTime + 0.01);

  return {
    startTime,
    endTime,
    durationSec: endTime - startTime,
    stop: () => {
      const now = ctx.currentTime;
      try {
        graph.outputGain.gain.cancelScheduledValues(now);
        graph.outputGain.gain.setValueAtTime(graph.outputGain.gain.value, now);
        graph.outputGain.gain.linearRampToValueAtTime(0, now + 0.01);
      } catch {
        // Ignore on OfflineAudioContext
      }
      graph.stopAndDisconnect(now + 0.015);
    },
  };
}

/**
 * Live sustained vowel synthesizer for real-time voice tuning pads.
 */
export class ContinuousVowelVoice {
  private readonly ctx: AudioContext;
  private readonly graph: SynthGraphNodes;
  private currentVowel: Vowel;
  private currentParams: VoiceParams;
  private currentVowels: VowelFormantMap;
  private lastTilt: number;
  private stopped = false;

  constructor(
    ctx: AudioContext,
    destination: AudioNode,
    vowel: Vowel,
    params: VoiceParams,
    vowelFormants: VowelFormantMap,
    enhancements: FormantEnhancements = DEFAULT_FORMANT_ENHANCEMENTS
  ) {
    this.ctx = ctx;
    this.currentVowel = vowel;
    this.currentParams = { ...params };
    this.currentVowels = vowelFormants;
    this.lastTilt = params.spectralTilt;
    this.graph = buildSynthGraph(ctx, destination, params, enhancements);

    const now = ctx.currentTime;
    this.graph.glottalOsc.start(now);
    this.graph.breathNoise.start(now);
    this.graph.consonantNoise.start(now);
    this.graph.vibratoOsc.start(now);
    this.graph.jitterOsc.start(now);
    this.graph.shimmerOsc.start(now);

    this.graph.outputGain.gain.setValueAtTime(0, now);
    this.applyState(true);
    this.graph.outputGain.gain.linearRampToValueAtTime(params.volume * 1.15, now + 0.015);
  }

  public setVowel(vowel: Vowel): void {
    if (this.stopped) return;
    this.currentVowel = vowel;
    this.applyState(false);
  }

  public updateParams(params: VoiceParams, vowelFormants?: VowelFormantMap): void {
    if (this.stopped) return;
    this.currentParams = { ...params };
    if (vowelFormants) {
      this.currentVowels = vowelFormants;
    }
    this.applyState(false);
  }

  private applyState(immediate: boolean): void {
    const now = this.ctx.currentTime;
    const tc = 0.018;
    const p = this.currentParams;
    const spec = getPhonemeSpec(this.currentVowel, this.currentVowels);
    const sr = this.ctx.sampleRate;

    if (Math.abs(p.spectralTilt - this.lastTilt) >= 0.02) {
      this.graph.glottalOsc.setPeriodicWave(createGlottalWave(this.ctx, p.spectralTilt));
      this.lastTilt = p.spectralTilt;
    }

    const setParam = (param: AudioParam, value: number) => {
      if (immediate) {
        param.setValueAtTime(value, now);
      } else {
        param.setTargetAtTime(value, now, tc);
      }
    };

    setParam(this.graph.glottalOsc.frequency, p.pitch);
    setParam(this.graph.vibratoOsc.frequency, p.vibratoRate);
    setParam(this.graph.vibratoGain.gain, p.pitch * 0.085 * p.vibratoDepth);
    setParam(this.graph.jitterGain.gain, p.pitch * 0.014 * p.jitter);
    setParam(this.graph.shimmerGain.gain, 0.06 * p.shimmer);

    const voicedMaster = Math.max(0, 1 - Math.max(0, p.breathiness - 0.5) * 1.9);
    const breathLevel = 0.012 + p.breathiness * 0.24;
    setParam(this.graph.voicedGain.gain, spec.voiceGain * voicedMaster);
    setParam(this.graph.breathGain.gain, breathLevel);
    setParam(this.graph.consonantGain.gain, 0);
    setParam(
      this.graph.voicedWarmthFilter.frequency,
      clampFreq(4400 + p.spectralTilt * 1000, sr)
    );
    if (this.graph.cascadeTiltFilter) {
      setParam(
        this.graph.cascadeTiltFilter.frequency,
        clampFreq(1100 + p.spectralTilt * 500, sr)
      );
    }

    if (!immediate) {
      setParam(this.graph.outputGain.gain, p.volume * 1.15);
    }

    for (let f = 0; f < NUM_FORMANTS; f++) {
      const targetFreq = clampFreq(spec.formants[f] * p.formantShift, sr);
      const targetQ = computeQ(targetFreq, spec.bandwidths[f], p.formantQ, this.graph.cascadeMode);
      setParam(this.graph.formantFilters[f].frequency, targetFreq);
      setParam(this.graph.formantFilters[f].Q, targetQ);
      if (this.graph.cascadeMode) {
        setParam(this.graph.formantFilters[f].gain, CASCADE_PEAK_DB[f]);
      } else {
        const formantBoost = f === 0 ? 1.0 : f === 1 ? 1.12 : f === 2 ? 1.0 : 0.75;
        const targetAmp = spec.amplitudes[f] * formantBoost * FORMANT_POLARITY[f];
        setParam(this.graph.formantGains[f].gain, targetAmp);
      }
    }
  }

  public stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    const now = this.ctx.currentTime;
    try {
      this.graph.outputGain.gain.cancelScheduledValues(now);
      this.graph.outputGain.gain.setValueAtTime(this.graph.outputGain.gain.value, now);
      this.graph.outputGain.gain.linearRampToValueAtTime(0, now + 0.015);
    } catch {
      // Ignore
    }
    this.graph.stopAndDisconnect(now + 0.02);
  }
}

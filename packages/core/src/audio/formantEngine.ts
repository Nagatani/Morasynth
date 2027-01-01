import type {
  PhonemeEvent,
  UtterancePlan,
  VoiceParams,
  Vowel,
  VowelFormantMap,
} from '../types.js';
import { createGlottalWave, getNoiseBuffer } from './glottalSource.js';
import { getPhonemeSpec } from './phonemeTable.js';

const NUM_FORMANTS = 5;
const MIN_FREQ = 40;
const MAX_FREQ_RATIO = 0.44; // Keep well below Nyquist for BiquadFilter stability

function clampFreq(freq: number, sampleRate: number): number {
  return Math.max(MIN_FREQ, Math.min(sampleRate * MAX_FREQ_RATIO, freq));
}

function computeQ(freq: number, bandwidth: number, qScale: number): number {
  const bw = Math.max(55, bandwidth * 1.25);
  // Cap Q at 11 to prevent metallic ringing during rapid formant transitions
  return Math.max(0.8, Math.min(11, (freq / bw) * qScale));
}

// Classic Klatt parallel-formant alternating polarity (+F1, -F2, +F3, -F4, +F5)
// prevents phase-cancellation notches and harshness between adjacent bandpass filters
const FORMANT_POLARITY = [1, -1, 1, -1, 1] as const;

export interface ScheduledPlayback {
  readonly startTime: number;
  readonly endTime: number;
  readonly durationSec: number;
  stop: () => void;
}

/**
 * Shared formant synthesizer graph constructed on any BaseAudioContext
 * (AudioContext for real-time or OfflineAudioContext for WAV export).
 */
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
  formantFilters: BiquadFilterNode[];
  formantGains: GainNode[];
  voicedBus: GainNode;
  voicedWarmthFilter: BiquadFilterNode;
  sumBus: GainNode;
  makeupGain: GainNode;
  compressor: DynamicsCompressorNode;
  outputGain: GainNode;
  allNodes: AudioNode[];
  stopAndDisconnect: (atTime?: number) => void;
}

function buildSynthGraph(
  ctx: BaseAudioContext,
  destination: AudioNode,
  params: VoiceParams
): SynthGraphNodes {
  const allNodes: AudioNode[] = [];

  // 1. Glottal voiced source
  const glottalOsc = ctx.createOscillator();
  glottalOsc.setPeriodicWave(createGlottalWave(ctx, params.spectralTilt));
  glottalOsc.frequency.value = params.pitch;

  const voicedGain = ctx.createGain();
  voicedGain.gain.value = 0;

  // 2. Breathiness / aspiration source (fed into formant filters)
  const breathNoise = ctx.createBufferSource();
  breathNoise.buffer = getNoiseBuffer(ctx);
  breathNoise.loop = true;

  const breathGain = ctx.createGain();
  breathGain.gain.value = 0;

  // 3. Consonant frication / plosive burst source
  const consonantNoise = ctx.createBufferSource();
  consonantNoise.buffer = getNoiseBuffer(ctx);
  consonantNoise.loop = true;

  const consonantFilter = ctx.createBiquadFilter();
  consonantFilter.type = 'bandpass';
  consonantFilter.frequency.value = 3500;
  consonantFilter.Q.value = 2.0;

  const consonantGain = ctx.createGain();
  consonantGain.gain.value = 0;

  // 4. Modulators: Vibrato, Jitter (micro-pitch), Shimmer (micro-amplitude)
  const vibratoOsc = ctx.createOscillator();
  vibratoOsc.type = 'sine';
  vibratoOsc.frequency.value = params.vibratoRate;

  const vibratoGain = ctx.createGain();
  // vibratoDepth 0..1 -> up to ~1.5 semitones (~9% of F0)
  vibratoGain.gain.value = params.pitch * 0.085 * params.vibratoDepth;

  const jitterOsc = ctx.createOscillator();
  jitterOsc.type = 'triangle';
  jitterOsc.frequency.value = 27.3; // Inharmonic micro-perturbation rate

  const jitterGain = ctx.createGain();
  jitterGain.gain.value = params.pitch * 0.014 * params.jitter;

  const shimmerOsc = ctx.createOscillator();
  shimmerOsc.type = 'sine';
  shimmerOsc.frequency.value = 19.7;

  const shimmerGain = ctx.createGain();
  shimmerGain.gain.value = 0.06 * params.shimmer;

  // 5. Parallel 5-formant vocal tract filter bank -> warmth lowpass -> sumBus
  const formantFilters: BiquadFilterNode[] = [];
  const formantGains: GainNode[] = [];
  const voicedBus = ctx.createGain();
  voicedBus.gain.value = 1.0;

  const voicedWarmthFilter = ctx.createBiquadFilter();
  voicedWarmthFilter.type = 'lowpass';
  voicedWarmthFilter.frequency.value = clampFreq(4400 + params.spectralTilt * 1000, ctx.sampleRate);
  voicedWarmthFilter.Q.value = 0.65;

  const sumBus = ctx.createGain();
  sumBus.gain.value = 1.0;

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

  voicedBus.connect(voicedWarmthFilter);
  voicedWarmthFilter.connect(sumBus);

  // 6. Makeup gain & smooth master limiter (DynamicsCompressorNode prevents clipping)
  const makeupGain = ctx.createGain();
  makeupGain.gain.value = 4.6;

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
  compressor.connect(outputGain);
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
        // Already stopped or not started
      }
    }
    const disconnectAll = () => {
      for (const node of allNodes) {
        try {
          node.disconnect();
        } catch {
          // Ignore already disconnected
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
    formantFilters,
    formantGains,
    voicedBus,
    voicedWarmthFilter,
    sumBus,
    makeupGain,
    compressor,
    outputGain,
    allNodes,
    stopAndDisconnect,
  };
}

/**
 * Schedules a complete UtterancePlan onto any BaseAudioContext.
 * Used identically by both real-time AudioContext and OfflineAudioContext WAV export.
 */
export function scheduleUtterance(
  ctx: BaseAudioContext,
  destination: AudioNode,
  plan: UtterancePlan,
  params: VoiceParams,
  vowelFormants: VowelFormantMap,
  startTime: number = ctx.currentTime + 0.015
): ScheduledPlayback {
  const graph = buildSynthGraph(ctx, destination, params);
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

  // Start all continuous oscillators and noise sources
  graph.glottalOsc.start(startTime);
  graph.breathNoise.start(startTime);
  graph.consonantNoise.start(startTime);
  graph.vibratoOsc.start(startTime);
  graph.jitterOsc.start(startTime);
  graph.shimmerOsc.start(startTime);

  // Initialize gains at 0 to avoid any onset click
  graph.voicedGain.gain.setValueAtTime(0, startTime);
  graph.breathGain.gain.setValueAtTime(0, startTime);
  graph.consonantGain.gain.setValueAtTime(0, startTime);

  // Whisper factor: when breathiness is very high (e.g. whisper preset), reduce glottal energy
  const voicedMaster = Math.max(0, 1 - Math.max(0, params.breathiness - 0.5) * 1.9);
  const baseBreathGain = 0.012 + params.breathiness * 0.24;

  let cursor = startTime;
  const baseCoartSec = 0.016 + params.coarticulation * 0.036;

  // Schedule phoneme-by-phoneme formant, source, and F0 trajectories
  for (let i = 0; i < phonemes.length; i++) {
    const ev: PhonemeEvent = phonemes[i];
    const spec = getPhonemeSpec(ev.symbol, vowelFormants);
    const durSec = Math.max(0.01, (ev.durationMs / 1000) / speed);
    const segStart = cursor;
    const segEnd = segStart + durSec;
    const transitionSec = Math.min(baseCoartSec, durSec * 0.55);
    const rampTime = segStart + transitionSec;

    // 1. Formant targets (F1-F5) with Klatt alternating polarity & smooth coarticulation
    for (let f = 0; f < NUM_FORMANTS; f++) {
      const targetFreq = clampFreq(spec.formants[f] * params.formantShift, sr);
      const targetQ = computeQ(targetFreq, spec.bandwidths[f], params.formantQ);
      const formantBoost = f === 0 ? 1.0 : f === 1 ? 1.12 : f === 2 ? 1.0 : 0.75;
      const targetAmp = spec.amplitudes[f] * formantBoost * FORMANT_POLARITY[f];

      if (i === 0) {
        graph.formantFilters[f].frequency.setValueAtTime(targetFreq, segStart);
        graph.formantFilters[f].Q.setValueAtTime(targetQ, segStart);
        graph.formantGains[f].gain.setValueAtTime(targetAmp, segStart);
      } else {
        graph.formantFilters[f].frequency.linearRampToValueAtTime(targetFreq, rampTime);
        graph.formantFilters[f].Q.linearRampToValueAtTime(targetQ, rampTime);
        graph.formantGains[f].gain.linearRampToValueAtTime(targetAmp, rampTime);
      }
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

    // 3. Smooth click-free source envelopes by phoneme category & devoicing
    if (spec.category === 'pause' || spec.category === 'sokuon') {
      const fade = Math.min(0.012, durSec * 0.35);
      graph.voicedGain.gain.linearRampToValueAtTime(0, segStart + fade);
      graph.breathGain.gain.linearRampToValueAtTime(0, segStart + fade);
      graph.consonantGain.gain.linearRampToValueAtTime(0, segStart + fade);
      graph.voicedGain.gain.linearRampToValueAtTime(0, segEnd);
      graph.breathGain.gain.linearRampToValueAtTime(0, segEnd);
      graph.consonantGain.gain.linearRampToValueAtTime(0, segEnd);
    } else if (spec.category === 'vowel' && ev.devoiced) {
      // Devoiced vowel: soft whispered breath shaped by vowel formants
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

      // Closure phase: smooth ramp down to silence (or gentle voice bar for voiced plosives)
      const closureFade = Math.min(0.01, (closureEnd - segStart) * 0.5);
      const preVoice = spec.voiced ? spec.voiceGain * 0.42 * voicedMaster : 0;
      graph.voicedGain.gain.linearRampToValueAtTime(preVoice, segStart + closureFade);
      graph.breathGain.gain.linearRampToValueAtTime(0, segStart + closureFade);
      graph.consonantGain.gain.linearRampToValueAtTime(0, segStart + closureFade);
      graph.consonantGain.gain.linearRampToValueAtTime(0, closureEnd);

      // Gentle burst release (8ms attack avoids sharp click)
      const burstGain = (spec.noiseGain ?? 0.45) * 0.14;
      const burstPeakTime = Math.min(burstEnd, closureEnd + 0.008);
      graph.consonantGain.gain.linearRampToValueAtTime(burstGain, burstPeakTime);
      graph.consonantGain.gain.linearRampToValueAtTime(burstGain * 0.25, burstEnd);
      graph.consonantGain.gain.linearRampToValueAtTime(0, segEnd);

      // Smooth voicing onset after burst (VOT)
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

      // Soft, natural frication level (avoids harsh "ジャキジャキ" sibilance on sh/s/h)
      const fGain = (spec.noiseGain ?? 0.45) * (spec.symbol === 'h' || spec.symbol === 'hy' ? 0.07 : 0.11);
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
      // Vowel, nasal, moraic nasal, approximant, flap
      const attack = Math.min(0.018, durSec * 0.35);
      const vGain = spec.voiceGain * voicedMaster;
      const bGain = baseBreathGain * (spec.category === 'vowel' ? 1.0 : 0.5);

      graph.voicedGain.gain.linearRampToValueAtTime(vGain, segStart + attack);
      graph.breathGain.gain.linearRampToValueAtTime(bGain, segStart + attack);
      graph.consonantGain.gain.linearRampToValueAtTime(0, segStart + Math.min(0.014, durSec * 0.3));
    }

    cursor = segEnd;
  }

  // Smooth click-free release tail
  const releaseTailSec = 0.018;
  const endTime = cursor + releaseTailSec;
  graph.voicedGain.gain.linearRampToValueAtTime(0, endTime);
  graph.breathGain.gain.linearRampToValueAtTime(0, endTime);
  graph.consonantGain.gain.linearRampToValueAtTime(0, endTime);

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
 * All parameter changes use smooth exponential/target ramping with zero click noise.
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
    vowelFormants: VowelFormantMap
  ) {
    this.ctx = ctx;
    this.currentVowel = vowel;
    this.currentParams = { ...params };
    this.currentVowels = vowelFormants;
    this.lastTilt = params.spectralTilt;
    this.graph = buildSynthGraph(ctx, destination, params);

    const now = ctx.currentTime;
    this.graph.glottalOsc.start(now);
    this.graph.breathNoise.start(now);
    this.graph.consonantNoise.start(now);
    this.graph.vibratoOsc.start(now);
    this.graph.jitterOsc.start(now);
    this.graph.shimmerOsc.start(now);

    // Click-free onset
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
    const tc = 0.018; // 18ms smooth time constant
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

    if (!immediate) {
      setParam(this.graph.outputGain.gain, p.volume * 1.15);
    }

    for (let f = 0; f < NUM_FORMANTS; f++) {
      const targetFreq = clampFreq(spec.formants[f] * p.formantShift, sr);
      const targetQ = computeQ(targetFreq, spec.bandwidths[f], p.formantQ);
      const formantBoost = f === 0 ? 1.0 : f === 1 ? 1.12 : f === 2 ? 1.0 : 0.75;
      const targetAmp = spec.amplitudes[f] * formantBoost * FORMANT_POLARITY[f];
      setParam(this.graph.formantFilters[f].frequency, targetFreq);
      setParam(this.graph.formantFilters[f].Q, targetQ);
      setParam(this.graph.formantGains[f].gain, targetAmp);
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

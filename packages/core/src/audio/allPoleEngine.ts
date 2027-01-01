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
  const baseAperiodicity = 0.08 + params.breathiness * 0.35;
  const baseAsp = 0.015 + params.breathiness * 0.25;

  const frames: AllPoleFrame[] = [];
  const phonemes = plan.phonemes;
  if (phonemes.length === 0) return frames;

  for (let i = 0; i < phonemes.length; i++) {
    const ev: PhonemeEvent = phonemes[i];
    const spec = getPhonemeSpec(ev.symbol, vowelFormants);
    const durMs = Math.max(10, ev.durationMs / speed);
    const numFrames = Math.max(2, Math.round(durMs / FRAME_STEP_MS));
    const nasalHz = NASAL_ZERO_MAP[ev.symbol] ?? 0;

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
        nasalZeroHz: nasalHz > 0 ? nasalHz * shift : 0,
        nasalZeroDepth: nasalHz > 0 ? 0.88 : 0,
        fricGain,
        fricFreq: (spec.noiseFreq ?? 3600) * Math.pow(shift, 0.4),
        fricQ: spec.noiseQ ?? 2.2,
      });
    }
  }

  // Smooth coarticulation pass across adjacent frames (except silence/closure edges)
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

/**
 * Pure-JS True 5-Stage All-Pole Cascade + Pitch-Synchronous Noise DSP synthesizer.
 * Used identically for offline WAV export and unit verification.
 */
export class AllPoleSynth {
  private readonly sr: number;
  private readonly a1 = new Float64Array(5);
  private readonly a2 = new Float64Array(5);
  private readonly g = new Float64Array(5);
  private readonly y1 = new Float64Array(5);
  private readonly y2 = new Float64Array(5);

  // Nasal zero FIR state
  private nx1 = 0;
  private nx2 = 0;
  private nb1 = 0;
  private nb2 = 0;
  private ng = 1;

  // Frication bandpass biquad state
  private fb0 = 0;
  private fb2 = 0;
  private fa1 = 0;
  private fa2 = 0;
  private fx1 = 0;
  private fx2 = 0;
  private fy1 = 0;
  private fy2 = 0;

  private phase = 0;
  private vibPhase = 0;
  private prevGlottal = 0;
  private prevRad = 0;
  private dcState = 0;
  private rng = 0x5f3759df;
  private cycleJitter = 1.0;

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

  private updateFilters(frame: AllPoleFrame): void {
    const sr = this.sr;
    for (let i = 0; i < 5; i++) {
      const f = Math.max(50, Math.min(sr * 0.44, frame.f[i]));
      const bw = Math.max(35, Math.min(600, frame.bw[i]));
      const r = Math.exp((-Math.PI * bw) / sr);
      const w = (2 * Math.PI * f) / sr;
      this.a1[i] = -2 * r * Math.cos(w);
      this.a2[i] = r * r;
      this.g[i] = 1 + this.a1[i] + this.a2[i];
    }

    if (frame.nasalZeroDepth > 0.01 && frame.nasalZeroHz > 100) {
      const rz = 0.72 + 0.22 * frame.nasalZeroDepth;
      const wz = (2 * Math.PI * Math.min(sr * 0.44, frame.nasalZeroHz)) / sr;
      this.nb1 = -2 * rz * Math.cos(wz);
      this.nb2 = rz * rz;
      const dc = 1 + this.nb1 + this.nb2;
      this.ng = dc > 0.05 ? 1 / dc : 1;
    } else {
      this.nb1 = 0;
      this.nb2 = 0;
      this.ng = 1;
    }

    const ff = Math.max(300, Math.min(sr * 0.44, frame.fricFreq));
    const fq = Math.max(0.7, frame.fricQ);
    const w0 = (2 * Math.PI * ff) / sr;
    const alpha = Math.sin(w0) / (2 * fq);
    const a0 = 1 + alpha;
    this.fb0 = alpha / a0;
    this.fb2 = -alpha / a0;
    this.fa1 = (-2 * Math.cos(w0)) / a0;
    this.fa2 = (1 - alpha) / a0;
  }

  public renderFrames(frames: AllPoleFrame[], params: VoiceParams): Float32Array {
    if (frames.length === 0) return new Float32Array(0);
    const samplesPerFrame = Math.max(1, Math.round((FRAME_STEP_MS / 1000) * this.sr));
    const totalSamples = frames.length * samplesPerFrame;
    const out = new Float32Array(totalSamples);
    const vol = params.volume * 0.92;
    const vibRate = params.vibratoRate;
    const vibDepth = params.vibratoDepth;
    const jitAmount = 0.004 + params.jitter * 0.012;

    let writeIdx = 0;
    for (let fIdx = 0; fIdx < frames.length; fIdx++) {
      const frame = frames[fIdx];
      this.updateFilters(frame);
      const oq = Math.max(0.32, Math.min(0.78, frame.openQuotient));

      for (let s = 0; s < samplesPerFrame && writeIdx < totalSamples; s++) {
        this.vibPhase += (2 * Math.PI * vibRate) / this.sr;
        const vib = Math.sin(this.vibPhase) * frame.f0 * 0.06 * vibDepth;
        const f0 = Math.max(50, (frame.f0 + vib) * this.cycleJitter);

        this.phase += f0 / this.sr;
        if (this.phase >= 1) {
          this.phase -= 1;
          // True stochastic cycle-to-cycle period jitter (breaks robotic exact periodicity!)
          this.cycleJitter = 1 + this.nextNoise() * jitAmount;
        }

        // LF-inspired glottal flow pulse + derivative
        let glottal = 0;
        if (this.phase < oq) {
          const x = this.phase / oq;
          glottal = Math.sin(Math.PI * Math.pow(x, 0.85)) * (1 - 0.35 * x);
        }
        const gDeriv = glottal - this.prevGlottal;
        this.prevGlottal = glottal;

        const white = this.nextNoise();
        // Pitch-Synchronous Glottal-Modulated Noise: turbulence pulses with glottal opening!
        const psNoise = white * frame.aperiodicity * (0.15 + 0.85 * Math.max(0, glottal)) * 0.22;
        const steadyAsp = white * frame.aspiration * 0.16;

        // Voiced excitation through 5-stage True All-Pole Cascade
        let x = gDeriv * frame.voicing * 14.0 + psNoise * frame.voicing * 2.2 + steadyAsp * 2.0;
        for (let m = 0; m < 5; m++) {
          const y = this.g[m] * x - this.a1[m] * this.y1[m] - this.a2[m] * this.y2[m];
          this.y2[m] = this.y1[m];
          this.y1[m] = Math.max(-8, Math.min(8, y));
          x = this.y1[m];
        }

        // Nasal anti-formant (FIR zero)
        if (this.nb1 !== 0 || this.nb2 !== 0) {
          const ny = (x + this.nb1 * this.nx1 + this.nb2 * this.nx2) * this.ng;
          this.nx2 = this.nx1;
          this.nx1 = x;
          x = ny;
        } else {
          this.nx2 = this.nx1;
          this.nx1 = x;
        }

        // Lip radiation (+6 dB/oct)
        const rad = x - 0.82 * this.prevRad;
        this.prevRad = x;

        // Parallel front-cavity frication bandpass
        const fy =
          this.fb0 * white +
          this.fb2 * this.fx2 -
          this.fa1 * this.fy1 -
          this.fa2 * this.fy2;
        this.fx2 = this.fx1;
        this.fx1 = white;
        this.fy2 = this.fy1;
        this.fy1 = fy;
        const fric = fy * frame.fricGain * 0.65;

        const mixed = rad * 1.15 + fric;
        const dcBlocked = mixed - this.dcState;
        this.dcState += 0.004 * dcBlocked;

        out[writeIdx++] = Math.tanh(dcBlocked * 1.35) * vol;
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
    this.y1 = new Float64Array(5);
    this.y2 = new Float64Array(5);
    this.nx1 = 0; this.nx2 = 0; this.nb1 = 0; this.nb2 = 0; this.ng = 1;
    this.fb0 = 0; this.fb2 = 0; this.fa1 = 0; this.fa2 = 0;
    this.fx1 = 0; this.fx2 = 0; this.fy1 = 0; this.fy2 = 0;

    this.phase = 0;
    this.vibPhase = 0;
    this.prevGlottal = 0;
    this.prevRad = 0;
    this.dcState = 0;
    this.rng = 0x5f3759df;
    this.cycleJitter = 1.0;

    this.mode = 'idle';
    this.frames = [];
    this.frameIdx = 0;
    this.sampleInFrame = 0;
    this.samplesPerFrame = Math.max(1, Math.round((${FRAME_STEP_MS} / 1000) * sampleRate));
    this.continuousFrame = null;
    this.stopping = false;
    this.fadeGain = 1.0;
    this.params = { vibratoRate: 5.2, vibratoDepth: 0.06, jitter: 0.1, volume: 0.85 };

    this.port.onmessage = (ev) => {
      const msg = ev.data;
      if (!msg) return;
      if (msg.type === 'frames') {
        this.mode = 'frames';
        this.frames = msg.frames || [];
        this.frameIdx = 0;
        this.sampleInFrame = 0;
        this.params = { ...this.params, ...msg.params };
        this.stopping = false;
        this.fadeGain = 1.0;
        if (this.frames.length > 0) this.updateFilters(this.frames[0]);
      } else if (msg.type === 'continuous') {
        this.mode = 'continuous';
        this.continuousFrame = msg.frame;
        if (msg.params) this.params = { ...this.params, ...msg.params };
        this.stopping = false;
        this.fadeGain = 1.0;
        if (this.continuousFrame) this.updateFilters(this.continuousFrame);
      } else if (msg.type === 'update') {
        if (msg.params) this.params = { ...this.params, ...msg.params };
        if (msg.frame) {
          this.continuousFrame = msg.frame;
          this.updateFilters(this.continuousFrame);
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

  updateFilters(frame) {
    for (let i = 0; i < 5; i++) {
      const f = Math.max(50, Math.min(sampleRate * 0.44, frame.f[i]));
      const bw = Math.max(35, Math.min(600, frame.bw[i]));
      const r = Math.exp((-Math.PI * bw) / sampleRate);
      const w = (2 * Math.PI * f) / sampleRate;
      this.a1[i] = -2 * r * Math.cos(w);
      this.a2[i] = r * r;
      this.g[i] = 1 + this.a1[i] + this.a2[i];
    }
    if (frame.nasalZeroDepth > 0.01 && frame.nasalZeroHz > 100) {
      const rz = 0.72 + 0.22 * frame.nasalZeroDepth;
      const wz = (2 * Math.PI * Math.min(sampleRate * 0.44, frame.nasalZeroHz)) / sampleRate;
      this.nb1 = -2 * rz * Math.cos(wz);
      this.nb2 = rz * rz;
      const dc = 1 + this.nb1 + this.nb2;
      this.ng = dc > 0.05 ? 1 / dc : 1;
    } else {
      this.nb1 = 0; this.nb2 = 0; this.ng = 1;
    }
    const ff = Math.max(300, Math.min(sampleRate * 0.44, frame.fricFreq));
    const fq = Math.max(0.7, frame.fricQ);
    const w0 = (2 * Math.PI * ff) / sampleRate;
    const alpha = Math.sin(w0) / (2 * fq);
    const a0 = 1 + alpha;
    this.fb0 = alpha / a0;
    this.fb2 = -alpha / a0;
    this.fa1 = (-2 * Math.cos(w0)) / a0;
    this.fa2 = (1 - alpha) / a0;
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
    const jitAmount = 0.004 + p.jitter * 0.012;

    for (let k = 0; k < out.length; k++) {
      if (this.stopping) {
        this.fadeGain = Math.max(0, this.fadeGain - 1 / (sampleRate * 0.015));
        if (this.fadeGain <= 0.0001) {
          out.fill(0, k);
          this.mode = 'idle';
          return false;
        }
      }

      let frame;
      if (this.mode === 'frames') {
        if (this.frameIdx >= this.frames.length) {
          out.fill(0, k);
          this.mode = 'idle';
          return false;
        }
        frame = this.frames[this.frameIdx];
        if (this.sampleInFrame === 0) this.updateFilters(frame);
        this.sampleInFrame++;
        if (this.sampleInFrame >= this.samplesPerFrame) {
          this.sampleInFrame = 0;
          this.frameIdx++;
        }
      } else {
        frame = this.continuousFrame;
        if (!frame) {
          out[k] = 0;
          continue;
        }
      }

      const oq = Math.max(0.32, Math.min(0.78, frame.openQuotient));
      this.vibPhase += (2 * Math.PI * p.vibratoRate) / sampleRate;
      const vib = Math.sin(this.vibPhase) * frame.f0 * 0.06 * p.vibratoDepth;
      const f0 = Math.max(50, (frame.f0 + vib) * this.cycleJitter);

      this.phase += f0 / sampleRate;
      if (this.phase >= 1) {
        this.phase -= 1;
        this.cycleJitter = 1 + this.nextNoise() * jitAmount;
      }

      let glottal = 0;
      if (this.phase < oq) {
        const x = this.phase / oq;
        glottal = Math.sin(Math.PI * Math.pow(x, 0.85)) * (1 - 0.35 * x);
      }
      const gDeriv = glottal - this.prevGlottal;
      this.prevGlottal = glottal;

      const white = this.nextNoise();
      const psNoise = white * frame.aperiodicity * (0.15 + 0.85 * Math.max(0, glottal)) * 0.22;
      const steadyAsp = white * frame.aspiration * 0.16;

      let x = gDeriv * frame.voicing * 14.0 + psNoise * frame.voicing * 2.2 + steadyAsp * 2.0;
      for (let m = 0; m < 5; m++) {
        const y = this.g[m] * x - this.a1[m] * this.y1[m] - this.a2[m] * this.y2[m];
        this.y2[m] = this.y1[m];
        this.y1[m] = Math.max(-8, Math.min(8, y));
        x = this.y1[m];
      }

      if (this.nb1 !== 0 || this.nb2 !== 0) {
        const ny = (x + this.nb1 * this.nx1 + this.nb2 * this.nx2) * this.ng;
        this.nx2 = this.nx1; this.nx1 = x; x = ny;
      } else {
        this.nx2 = this.nx1; this.nx1 = x;
      }

      const rad = x - 0.82 * this.prevRad;
      this.prevRad = x;

      const fy = this.fb0 * white + this.fb2 * this.fx2 - this.fa1 * this.fy1 - this.fa2 * this.fy2;
      this.fx2 = this.fx1; this.fx1 = white; this.fy2 = this.fy1; this.fy1 = fy;
      const fric = fy * frame.fricGain * 0.65;

      const mixed = rad * 1.15 + fric;
      const dcBlocked = mixed - this.dcState;
      this.dcState += 0.004 * dcBlocked;

      out[k] = Math.tanh(dcBlocked * 1.35) * vol * this.fadeGain;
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
    aperiodicity: 0.08 + params.breathiness * 0.35,
    aspiration: 0.015 + params.breathiness * 0.25,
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

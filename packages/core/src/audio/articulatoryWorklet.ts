import type { UtterancePlan, VoiceParams, Vowel } from '../types.js';
import type { ScheduledPlayback } from './formantEngine.js';
import {
  buildArticulatorySegments,
  getArticulatoryTarget,
  NASAL_SECTIONS,
  TRACT_SECTIONS,
  VELUM_INDEX,
  VOWEL_TRACT_PROFILES,
} from './articulatoryTract.js';

const PROCESSOR_NAME = 'morasynth-articulatory-processor';

/**
 * Self-contained AudioWorkletProcessor implementing the 22-section Kelly-Lochbaum
 * vocal tract + 12-section coupled nasal tract physical model.
 * Loaded via Blob URL so ESM, UMD, and bundler consumers need zero extra worker files.
 */
const WORKLET_SOURCE = `
class MorasynthArticulatoryProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    const N = ${TRACT_SECTIONS};
    const M = ${NASAL_SECTIONS};
    this.N = N;
    this.M = M;
    this.velumIdx = ${VELUM_INDEX};

    this.R = new Float32Array(N);
    this.L = new Float32Array(N);
    this.newR = new Float32Array(N);
    this.newL = new Float32Array(N);
    this.diam = new Float32Array(N);
    this.targetDiam = new Float32Array(N);

    this.noseR = new Float32Array(M);
    this.noseL = new Float32Array(M);
    this.newNoseR = new Float32Array(M);
    this.newNoseL = new Float32Array(M);
    this.noseDiam = new Float32Array(M);

    for (let i = 0; i < N; i++) {
      this.diam[i] = 1.6;
      this.targetDiam[i] = 1.6;
    }
    for (let i = 0; i < M; i++) {
      const t = i / (M - 1);
      this.noseDiam[i] = 0.6 + 1.15 * Math.sin(t * Math.PI);
    }

    this.velum = 0.01;
    this.targetVelum = 0.01;
    this.voicing = 0;
    this.aspiration = 0;
    this.frication = 0;
    this.fricIdx = 14;

    this.glottalPhase = 0;
    this.vibPhase = 0;
    this.tractPhase = 0;
    this.prevTractOut = 0;
    this.currTractOut = 0;
    this.prevLip = 0;
    this.lx1 = 0;
    this.lx2 = 0;
    this.ly1 = 0;
    this.ly2 = 0;
    this.hpState = 0;
    this.aspLp = 0;
    this.fricLp = 0;
    this.prevRawNoise = 0;
    this.rng = 0x5f3759df;
    this.jitterPink = 0;
    this.shimmerPink = 0;
    this.targetJitter = 1.0;
    this.targetShimmer = 1.0;
    this.cycleJitter = 1.0;
    this.cycleShimmer = 1.0;

    const lpFc = Math.min(5200, sampleRate * 0.42);
    const lpW0 = (2 * Math.PI * lpFc) / sampleRate;
    const lpCos = Math.cos(lpW0);
    const lpAlpha = Math.sin(lpW0) / Math.SQRT2;
    const lpA0 = 1 + lpAlpha;
    this.lb0 = ((1 - lpCos) * 0.5) / lpA0;
    this.lb1 = (1 - lpCos) / lpA0;
    this.lb2 = this.lb0;
    this.la1 = (-2 * lpCos) / lpA0;
    this.la2 = (1 - lpAlpha) / lpA0;

    this.mode = 'idle'; // 'utterance' | 'continuous' | 'idle'
    this.segments = [];
    this.segIdx = 0;
    this.elapsedSamples = 0;
    this.totalSamples = 0;
    this.stopping = false;
    this.fadeGain = 1.0;

    this.params = {
      pitch: 220,
      formantShift: 1.0,
      spectralTilt: 0.52,
      breathiness: 0.1,
      jitter: 0.1,
      vibratoDepth: 0.06,
      vibratoRate: 5.2,
      coarticulation: 0.55,
      volume: 0.85,
    };

    this.port.onmessage = (ev) => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'utterance') {
        this.mode = 'utterance';
        this.segments = msg.segments || [];
        this.segIdx = 0;
        this.elapsedSamples = 0;
        this.totalSamples = Math.max(1, Math.ceil((msg.totalDurationSec || 0.1) * sampleRate));
        this.params = { ...this.params, ...msg.params };
        this.stopping = false;
        this.fadeGain = 1.0;
      } else if (msg.type === 'continuous') {
        this.mode = 'continuous';
        this.stopping = false;
        this.fadeGain = 1.0;
        if (msg.params) this.params = { ...this.params, ...msg.params };
        if (msg.diameters) {
          for (let i = 0; i < this.N; i++) this.targetDiam[i] = msg.diameters[i];
        }
        this.targetVelum = msg.velum ?? 0.01;
      } else if (msg.type === 'update') {
        if (msg.params) this.params = { ...this.params, ...msg.params };
        if (msg.diameters) {
          for (let i = 0; i < this.N; i++) this.targetDiam[i] = msg.diameters[i];
        }
      } else if (msg.type === 'stop') {
        this.stopping = true;
      }
    };
  }

  nextNoise() {
    let s = this.rng;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.rng = s;
    return ((s >>> 0) / 0xffffffff) * 2 - 1;
  }

  stepLattice(glottalSample, fricSample) {
    const N = this.N;
    const M = this.M;

    this.newR[0] = this.L[0] * 0.82 + glottalSample;

    for (let i = 1; i < N; i++) {
      const a0 = this.diam[i - 1] * this.diam[i - 1] + 0.002;
      const a1 = this.diam[i] * this.diam[i] + 0.002;
      const r = (a0 - a1) / (a0 + a1);
      const w = r * (this.R[i - 1] + this.L[i]);
      this.newR[i] = (this.R[i - 1] - w) * 0.9985;
      this.newL[i - 1] = (this.L[i] + w) * 0.9985;
    }

    const vIdx = this.velumIdx;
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

    for (let i = 1; i < M; i++) {
      const a0 = this.noseDiam[i - 1] * this.noseDiam[i - 1] + 0.002;
      const a1 = this.noseDiam[i] * this.noseDiam[i] + 0.002;
      const r = (a0 - a1) / (a0 + a1);
      const w = r * (this.noseR[i - 1] + this.noseL[i]);
      this.newNoseR[i] = (this.noseR[i - 1] - w) * 0.9965;
      this.newNoseL[i - 1] = (this.noseL[i] + w) * 0.9965;
    }
    this.newNoseL[M - 1] = this.noseR[M - 1] * -0.86;
    this.newL[N - 1] = this.R[N - 1] * -0.89;

    if (fricSample !== 0 && this.fricIdx >= 1 && this.fricIdx < N - 1) {
      this.newR[this.fricIdx] += fricSample * 0.5;
      this.newL[this.fricIdx] += fricSample * 0.5;
    }

    for (let i = 0; i < N; i++) {
      this.R[i] = Math.max(-4, Math.min(4, this.newR[i]));
      this.L[i] = Math.max(-4, Math.min(4, this.newL[i]));
    }
    for (let i = 0; i < M; i++) {
      this.noseR[i] = Math.max(-4, Math.min(4, this.newNoseR[i]));
      this.noseL[i] = Math.max(-4, Math.min(4, this.newNoseL[i]));
    }

    const rawOut = this.R[N - 1] * 0.85 + this.noseR[M - 1] * 0.45;
    const radiated = rawOut - 0.65 * this.prevLip;
    this.prevLip = rawOut;
    return radiated;
  }

  process(_inputs, outputs) {
    const out = outputs[0]?.[0];
    if (!out) return false;
    if (this.mode === 'idle') {
      out.fill(0);
      return true;
    }

    const p = this.params;
    const shift = Math.max(0.6, Math.min(1.6, p.formantShift));
    const tilt = Math.max(0, Math.min(1, p.spectralTilt));
    const openQuotient = 0.64 - tilt * 0.16;
    const voicedMaster = Math.max(0, 1 - Math.max(0, p.breathiness - 0.5) * 1.9);
    const baseBreath = 0.003 + p.breathiness * 0.22;
    const srScale = 44100 / sampleRate;
    const smoothAlpha = Math.max(0.0012, 0.0065 - p.coarticulation * 0.0042) * srScale;
    const gainAlpha = 0.008 * srScale;
    const aspAlpha = 1 - Math.exp((-2 * Math.PI * 3200) / sampleRate);
    const fricAlpha = 1 - Math.exp((-2 * Math.PI * 7500) / sampleRate);
    const modSmooth = 1 - Math.exp(-1 / (sampleRate * 0.0025));
    const dcAlpha = 1 - Math.exp((-2 * Math.PI * 28) / sampleRate);
    const jitAmount = 0.001 + (p.jitter ?? 0.1) * 0.008;
    const shimAmount = 0.004 + (p.shimmer ?? 0.1) * 0.09;
    const vol = p.volume * 0.85;

    for (let k = 0; k < out.length; k++) {
      if (this.stopping) {
        this.fadeGain = Math.max(0, this.fadeGain - 1 / (sampleRate * 0.015));
        if (this.fadeGain <= 0.0001) {
          out.fill(0, k);
          this.mode = 'idle';
          return false;
        }
      }

      let baseF0 = p.pitch;
      let tgtVoicing = voicedMaster;
      let tgtAsp = baseBreath;
      let tgtFric = 0;

      if (this.mode === 'utterance') {
        const t = this.elapsedSamples / sampleRate;
        this.elapsedSamples++;
        if (this.segments.length === 0 || this.elapsedSamples > this.totalSamples) {
          out.fill(0, k);
          this.mode = 'idle';
          return false;
        }

        while (
          this.segIdx < this.segments.length - 1 &&
          t >= this.segments[this.segIdx].endSec
        ) {
          this.segIdx++;
        }
        const seg = this.segments[this.segIdx];
        const segDur = Math.max(0.001, seg.endSec - seg.startSec);
        const segPos = Math.max(0, Math.min(1, (t - seg.startSec) / segDur));
        const tgt = seg.target;

        for (let i = 0; i < this.N; i++) {
          this.diam[i] += smoothAlpha * (tgt.diameters[i] - this.diam[i]);
        }
        this.velum += smoothAlpha * (tgt.velum - this.velum);
        this.fricIdx = tgt.constrictionIndex;

        baseF0 = seg.f0Start + (seg.f0End - seg.f0Start) * segPos;
        tgtVoicing = tgt.voicing * voicedMaster;
        tgtAsp = tgt.aspiration + (tgt.isSilent ? 0 : baseBreath * tgt.voicing);
        tgtFric = tgt.frication;

        if (tgt.closureRatio > 0) {
          if (segPos < tgt.closureRatio) {
            tgtFric = 0;
            tgtAsp = 0;
            tgtVoicing = tgt.voicing * 0.4 * voicedMaster;
          } else if (segPos < tgt.closureRatio + tgt.burstRatio) {
            tgtFric = tgt.frication * 1.15;
          } else {
            tgtFric = tgt.frication * 0.15;
          }
        }
        if (t >= this.segments[this.segments.length - 1].endSec) {
          tgtVoicing = 0;
          tgtAsp = 0;
          tgtFric = 0;
        }
      } else {
        // Continuous vowel pad
        for (let i = 0; i < this.N; i++) {
          this.diam[i] += smoothAlpha * (this.targetDiam[i] - this.diam[i]);
        }
        this.velum += smoothAlpha * (this.targetVelum - this.velum);
      }

      this.voicing += gainAlpha * (tgtVoicing - this.voicing);
      this.aspiration += gainAlpha * (tgtAsp - this.aspiration);
      this.frication += gainAlpha * (tgtFric - this.frication);

      this.vibPhase += (2 * Math.PI * p.vibratoRate) / sampleRate;
      const vib = Math.sin(this.vibPhase) * baseF0 * 0.06 * p.vibratoDepth;
      this.cycleJitter += modSmooth * (this.targetJitter - this.cycleJitter);
      this.cycleShimmer += modSmooth * (this.targetShimmer - this.cycleShimmer);
      const f0 = Math.max(50, (baseF0 + vib) * this.cycleJitter);

      this.glottalPhase += f0 / sampleRate;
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

      this.tractPhase += shift * (44100 / sampleRate);
      while (this.tractPhase >= 1.0) {
        this.prevTractOut = this.currTractOut;
        this.currTractOut = this.stepLattice(glottalExc, fricExc);
        this.tractPhase -= 1.0;
      }
      const interp = this.prevTractOut + (this.currTractOut - this.prevTractOut) * this.tractPhase;

      const lpOut =
        this.lb0 * interp + this.lb1 * this.lx1 + this.lb2 * this.lx2 - this.la1 * this.ly1 - this.la2 * this.ly2;
      this.lx2 = this.lx1;
      this.lx1 = interp;
      this.ly2 = this.ly1;
      this.ly1 = lpOut;

      const dcBlocked = lpOut - this.hpState;
      this.hpState += dcAlpha * dcBlocked;

      const sIn = dcBlocked * 1.15;
      const s2 = sIn * sIn;
      const clipped = sIn / Math.pow(1 + s2 * s2 * s2, 1 / 6);
      out[k] = clipped * vol * this.fadeGain;
    }

    return true;
  }
}

registerProcessor('${PROCESSOR_NAME}', MorasynthArticulatoryProcessor);
`;

const registeredContexts = new WeakMap<BaseAudioContext, Promise<void>>();

export function isAudioWorkletSupported(ctx: BaseAudioContext): boolean {
  return (
    typeof AudioWorkletNode !== 'undefined' &&
    typeof Blob !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function' &&
    Boolean(ctx.audioWorklet)
  );
}

export async function ensureArticulatoryWorklet(ctx: BaseAudioContext): Promise<void> {
  const existing = registeredContexts.get(ctx);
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

  registeredContexts.set(ctx, promise);
  try {
    await promise;
  } catch (err) {
    registeredContexts.delete(ctx);
    throw err;
  }
}

export async function scheduleArticulatoryUtterance(
  ctx: AudioContext,
  destination: AudioNode,
  plan: UtterancePlan,
  params: VoiceParams
): Promise<ScheduledPlayback> {
  await ensureArticulatoryWorklet(ctx);

  const { segments, totalDurationSec } = buildArticulatorySegments(plan, params.speed);
  const startTime = ctx.currentTime;
  const endTime = startTime + totalDurationSec;

  const node = new AudioWorkletNode(ctx, PROCESSOR_NAME, {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [1],
  });
  node.connect(destination);

  node.port.postMessage({
    type: 'utterance',
    segments,
    totalDurationSec,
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
  }, Math.ceil(totalDurationSec * 1000) + 120);

  return {
    startTime,
    endTime,
    durationSec: totalDurationSec,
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

export class ContinuousArticulatoryVoice {
  private node: AudioWorkletNode | null = null;
  private stopped = false;
  private currentVowel: Vowel;
  private currentParams: VoiceParams;

  constructor(
    ctx: AudioContext,
    destination: AudioNode,
    vowel: Vowel,
    params: VoiceParams
  ) {
    this.currentVowel = vowel;
    this.currentParams = { ...params };
    void this.init(ctx, destination);
  }

  private async init(ctx: AudioContext, destination: AudioNode): Promise<void> {
    try {
      await ensureArticulatoryWorklet(ctx);
      if (this.stopped) return;

      const node = new AudioWorkletNode(ctx, PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });
      node.connect(destination);
      this.node = node;

      const target = getArticulatoryTarget(this.currentVowel, false, this.currentVowel);
      node.port.postMessage({
        type: 'continuous',
        diameters: target.diameters,
        velum: target.velum,
        params: this.currentParams,
      });
    } catch {
      // Worklet failed to initialize
    }
  }

  public setVowel(vowel: Vowel): void {
    if (this.stopped) return;
    this.currentVowel = vowel;
    this.node?.port.postMessage({
      type: 'update',
      diameters: VOWEL_TRACT_PROFILES[vowel],
    });
  }

  public updateParams(params: VoiceParams): void {
    if (this.stopped) return;
    this.currentParams = { ...params };
    this.node?.port.postMessage({
      type: 'update',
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

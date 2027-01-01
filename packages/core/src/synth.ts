import type {
  DictState,
  FormantEnhancements,
  FormantTarget,
  MorasynthEventListener,
  MorasynthEventMap,
  MorasynthEventName,
  MorasynthStatus,
  MorasynthSynthOptions,
  PlaybackHandle,
  PlaybackState,
  SynthesisMode,
  UtterancePlan,
  VoiceParams,
  VoicePreset,
  Vowel,
  VowelFormantMap,
} from './types.js';
import {
  DEFAULT_PHONEME_TABLE,
  DEFAULT_VOWEL_FORMANTS,
  cloneVowelFormants,
} from './audio/phonemeTable.js';
import {
  VOICE_PRESETS,
  DEFAULT_VOICE_PARAMS,
  clampVoiceParams,
} from './audio/presets.js';
import {
  ContinuousVowelVoice,
  DEFAULT_FORMANT_ENHANCEMENTS,
  NO_FORMANT_ENHANCEMENTS,
  scheduleUtterance,
  type ScheduledPlayback,
} from './audio/formantEngine.js';
import {
  buildArticulatorySegments,
  KellyLochbaumSynth,
  VOWEL_TRACT_PROFILES,
} from './audio/articulatoryTract.js';
import {
  ContinuousArticulatoryVoice,
  isAudioWorkletSupported,
  scheduleArticulatoryUtterance,
} from './audio/articulatoryWorklet.js';
import {
  AllPoleSynth,
  buildParadigmAFrames,
  ContinuousAllPoleVoice,
  scheduleAllPoleFrames,
  type AllPoleFrame,
} from './audio/allPoleEngine.js';
import {
  ContinuousHnmVoice,
  HnmSynth,
  packFramesToFloat32,
  scheduleHnmFrames,
} from './audio/hnmEngine.js';
import { buildParadigmBFrames } from './audio/landmarkPlanner.js';
import { buildParadigmCFrames } from './audio/ddspController.js';
import { buildParadigmDFrames } from './audio/cvTemplates.js';
import {
  encodeAudioBufferToWavBlob,
  encodeAudioBufferToWavBuffer,
  encodePcmToWav,
} from './audio/wavEncoder.js';
import {
  createVocalPostChain,
  renderPcmThroughPostChain,
  type VocalPostChain,
} from './audio/postChain.js';
import {
  buildPlanFromKana,
  recomputeProsody as recomputeProsodyPure,
} from './nlp/phonemeConverter.js';

export * from './types.js';
export {
  VOICE_PRESETS,
  DEFAULT_VOICE_PARAMS,
  DEFAULT_PHONEME_TABLE,
  DEFAULT_VOWEL_FORMANTS,
  DEFAULT_FORMANT_ENHANCEMENTS,
  NO_FORMANT_ENHANCEMENTS,
  VOWEL_TRACT_PROFILES,
  KellyLochbaumSynth,
  buildArticulatorySegments,
  AllPoleSynth,
  HnmSynth,
  packFramesToFloat32,
  buildParadigmAFrames,
  buildParadigmBFrames,
  buildParadigmCFrames,
  buildParadigmDFrames,
  clampVoiceParams,
  buildPlanFromKana,
  encodeAudioBufferToWavBlob,
  encodeAudioBufferToWavBuffer,
  encodePcmToWav,
};

function isVoicePreset(value: Partial<VoiceParams> | VoicePreset): value is VoicePreset {
  return (
    typeof value === 'object' &&
    value !== null &&
    'params' in value &&
    typeof (value as VoicePreset).params === 'object'
  );
}

function unwrapVoiceParams(value?: Partial<VoiceParams> | VoicePreset): Partial<VoiceParams> | undefined {
  if (!value) return undefined;
  return isVoicePreset(value) ? value.params : value;
}

/**
 * Lightweight Morasynth synthesizer without morphological dictionary dependencies.
 * Accepts Hiragana/Katakana text or a pre-built UtterancePlan directly.
 */
export class MorasynthSynth {
  private audioCtx: AudioContext | null = null;
  private ownsAudioContext = false;
  private masterGain: GainNode | null = null;
  private postChain: VocalPostChain | null = null;
  private analyser: AnalyserNode | null = null;
  private externalDestination: AudioNode | null = null;

  protected voiceParams: VoiceParams;
  protected vowelFormants: VowelFormantMap;
  protected synthesisMode: SynthesisMode = 'formant';
  protected enhancements: FormantEnhancements;
  protected dictState: DictState = 'idle';
  protected playbackState: PlaybackState = 'idle';

  private activePlayback: ScheduledPlayback | null = null;
  private activeTimers: ReturnType<typeof setTimeout>[] = [];
  private activeResolve: (() => void) | null = null;
  private continuousVoice:
    | ContinuousVowelVoice
    | ContinuousArticulatoryVoice
    | ContinuousAllPoleVoice
    | ContinuousHnmVoice
    | null = null;
  private activeContinuousVowel: Vowel | null = null;
  private disposed = false;

  private readonly listeners: {
    [K in MorasynthEventName]: Set<MorasynthEventListener<K>>;
  } = {
    mora: new Set(),
    phoneme: new Set(),
    statechange: new Set(),
    end: new Set(),
    error: new Set(),
  };

  constructor(options: MorasynthSynthOptions = {}) {
    this.voiceParams = clampVoiceParams(DEFAULT_VOICE_PARAMS, unwrapVoiceParams(options.voice));
    this.synthesisMode = options.synthesisMode ?? 'formant';
    this.enhancements = { ...DEFAULT_FORMANT_ENHANCEMENTS, ...(options.enhancements ?? {}) };
    this.vowelFormants = cloneVowelFormants(DEFAULT_VOWEL_FORMANTS);
    if (options.vowelFormants) {
      for (const [k, v] of Object.entries(options.vowelFormants)) {
        if (v && k in this.vowelFormants) {
          this.vowelFormants[k as Vowel] = { ...this.vowelFormants[k as Vowel], ...v };
        }
      }
    }
    if (options.audioContext) {
      this.audioCtx = options.audioContext;
      this.ownsAudioContext = false;
      this.initAudioNodes(this.audioCtx);
    }
  }

  private ensureAudioContext(): AudioContext {
    if (this.disposed) {
      throw new Error('Morasynth instance has been disposed');
    }
    if (!this.audioCtx) {
      const Ctor =
        typeof AudioContext !== 'undefined'
          ? AudioContext
          : (globalThis as unknown as { webkitAudioContext?: typeof AudioContext })
              .webkitAudioContext;
      if (!Ctor) {
        throw new Error('Web Audio API AudioContext is not supported in this environment');
      }
      this.audioCtx = new Ctor();
      this.ownsAudioContext = true;
      this.initAudioNodes(this.audioCtx);
    }
    return this.audioCtx;
  }

  private initAudioNodes(ctx: AudioContext): void {
    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = 1.0;

    this.postChain = createVocalPostChain(ctx);

    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.78;

    this.masterGain.connect(this.postChain.input);
    this.postChain.output.connect(this.analyser);
    this.analyser.connect(this.externalDestination ?? ctx.destination);
  }

  // --- Lifecycle ---

  public async resume(): Promise<void> {
    const ctx = this.ensureAudioContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
  }

  public getStatus(): MorasynthStatus {
    return {
      dictState: this.dictState,
      playbackState: this.playbackState,
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.stop();
    this.stopContinuousVowel();
    this.disposed = true;

    try {
      this.masterGain?.disconnect();
      this.postChain?.disconnect();
      this.analyser?.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    if (this.ownsAudioContext && this.audioCtx && this.audioCtx.state !== 'closed') {
      void this.audioCtx.close().catch(() => {});
    }
    this.audioCtx = null;
    this.masterGain = null;
    this.postChain = null;
    this.analyser = null;

    for (const set of Object.values(this.listeners)) {
      set.clear();
    }
  }

  // --- Events ---

  public on<K extends MorasynthEventName>(
    event: K,
    listener: MorasynthEventListener<K>
  ): () => void {
    this.listeners[event].add(listener);
    return () => this.off(event, listener);
  }

  public off<K extends MorasynthEventName>(
    event: K,
    listener: MorasynthEventListener<K>
  ): void {
    this.listeners[event].delete(listener);
  }

  protected emit<K extends MorasynthEventName>(
    event: K,
    payload: MorasynthEventMap[K]
  ): void {
    for (const listener of this.listeners[event]) {
      try {
        listener(payload);
      } catch {
        // Isolate user listener errors
      }
    }
  }

  protected setPlaybackState(next: PlaybackState): void {
    if (this.playbackState === next) return;
    this.playbackState = next;
    this.emit('statechange', this.getStatus());
  }

  protected setDictState(next: DictState): void {
    if (this.dictState === next) return;
    this.dictState = next;
    this.emit('statechange', this.getStatus());
  }

  // --- Prosody & Configuration ---

  public recomputeProsody(
    plan: UtterancePlan,
    overrides?: Partial<VoiceParams>
  ): UtterancePlan {
    const params = clampVoiceParams(this.voiceParams, overrides);
    return recomputeProsodyPure(plan, params, { microprosody: this.enhancements.microprosody });
  }

  public planFromKana(
    kanaText: string,
    overrides?: Partial<VoiceParams>
  ): UtterancePlan {
    const params = clampVoiceParams(this.voiceParams, overrides);
    return buildPlanFromKana(kanaText, params);
  }

  public setVoiceParams(params: Partial<VoiceParams> | VoicePreset): void {
    this.voiceParams = clampVoiceParams(this.voiceParams, unwrapVoiceParams(params));
    if (this.continuousVoice) {
      if (
        this.continuousVoice instanceof ContinuousVowelVoice ||
        this.continuousVoice instanceof ContinuousAllPoleVoice ||
        this.continuousVoice instanceof ContinuousHnmVoice
      ) {
        this.continuousVoice.updateParams(this.voiceParams, this.vowelFormants);
      } else {
        this.continuousVoice.updateParams(this.voiceParams);
      }
    }
  }

  public updateVoiceParams(params: Partial<VoiceParams>): void {
    this.setVoiceParams(params);
  }

  public getVoiceParams(): VoiceParams {
    return { ...this.voiceParams };
  }

  public setSynthesisMode(mode: SynthesisMode): void {
    if (this.synthesisMode === mode) return;
    this.synthesisMode = mode;
    if (this.continuousVoice && this.activeContinuousVowel) {
      const vowel = this.activeContinuousVowel;
      this.stopContinuousVowel();
      this.startContinuousVowel(vowel);
    }
  }

  public getSynthesisMode(): SynthesisMode {
    return this.synthesisMode;
  }

  public setFormantEnhancements(partial: Partial<FormantEnhancements>): void {
    this.enhancements = { ...this.enhancements, ...partial };
    if (this.continuousVoice instanceof ContinuousVowelVoice && this.activeContinuousVowel) {
      const vowel = this.activeContinuousVowel;
      this.stopContinuousVowel();
      this.startContinuousVowel(vowel);
    }
  }

  public getFormantEnhancements(): FormantEnhancements {
    return { ...this.enhancements };
  }

  public setVowelFormants(
    vowelOrMap: Vowel | Partial<VowelFormantMap>,
    target?: Partial<FormantTarget>
  ): void {
    if (typeof vowelOrMap === 'string') {
      if (target && vowelOrMap in this.vowelFormants) {
        this.vowelFormants[vowelOrMap] = {
          ...this.vowelFormants[vowelOrMap],
          ...target,
        };
      }
    } else {
      for (const [k, v] of Object.entries(vowelOrMap)) {
        if (v && k in this.vowelFormants) {
          this.vowelFormants[k as Vowel] = {
            ...this.vowelFormants[k as Vowel],
            ...v,
          };
        }
      }
    }
    if (
      this.continuousVoice instanceof ContinuousVowelVoice ||
      this.continuousVoice instanceof ContinuousAllPoleVoice ||
      this.continuousVoice instanceof ContinuousHnmVoice
    ) {
      this.continuousVoice.updateParams(this.voiceParams, this.vowelFormants);
    }
  }

  public getVowelFormants(): VowelFormantMap {
    return cloneVowelFormants(this.vowelFormants);
  }

  public resetVowelFormants(): void {
    this.vowelFormants = cloneVowelFormants(DEFAULT_VOWEL_FORMANTS);
    if (
      this.continuousVoice instanceof ContinuousVowelVoice ||
      this.continuousVoice instanceof ContinuousAllPoleVoice ||
      this.continuousVoice instanceof ContinuousHnmVoice
    ) {
      this.continuousVoice.updateParams(this.voiceParams, this.vowelFormants);
    }
  }

  // --- Audio Routing & Visualization ---

  public getAnalyserNode(): AnalyserNode {
    this.ensureAudioContext();
    return this.analyser!;
  }

  public connect(destination: AudioNode): void {
    this.externalDestination = destination;
    if (this.analyser) {
      try {
        this.analyser.disconnect();
      } catch {
        // Ignore
      }
      this.analyser.connect(destination);
    }
  }

  // --- Playback ---

  protected resolveInputToPlan(
    input: string | UtterancePlan,
    params: VoiceParams
  ): UtterancePlan {
    if (typeof input === 'string') {
      return buildPlanFromKana(input, params);
    }
    return recomputeProsodyPure(input, params, { microprosody: this.enhancements.microprosody });
  }

  public speak(text: string, overrides?: Partial<VoiceParams>): PlaybackHandle {
    const params = clampVoiceParams(this.voiceParams, overrides);
    const plan = this.resolveInputToPlan(text, params);
    return this.speakPlan(plan, overrides);
  }

  private buildAllPoleModeFrames(plan: UtterancePlan, params: VoiceParams): AllPoleFrame[] {
    switch (this.synthesisMode) {
      case 'landmark':
        return buildParadigmBFrames(plan, params, this.vowelFormants);
      case 'ddsp':
        return buildParadigmCFrames(plan, params, this.vowelFormants);
      case 'template':
        return buildParadigmDFrames(plan, params, this.vowelFormants);
      case 'allpole':
      default:
        return buildParadigmAFrames(plan, params, this.vowelFormants);
    }
  }

  private isAllPoleMode(): boolean {
    return (
      this.synthesisMode === 'allpole' ||
      this.synthesisMode === 'landmark' ||
      this.synthesisMode === 'ddsp' ||
      this.synthesisMode === 'template'
    );
  }

  public speakPlan(
    inputPlan: UtterancePlan,
    overrides?: Partial<VoiceParams>
  ): PlaybackHandle {
    this.stop();

    const params = clampVoiceParams(this.voiceParams, overrides);
    const plan = recomputeProsodyPure(inputPlan, params, { microprosody: this.enhancements.microprosody });
    const speed = Math.max(0.5, Math.min(2.0, params.speed));

    let resolveFinished!: () => void;
    const finished = new Promise<void>((resolve) => {
      resolveFinished = resolve;
    });
    this.activeResolve = resolveFinished;

    const startPlayback = async () => {
      try {
        const ctx = this.ensureAudioContext();
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }
        if (this.activeResolve !== resolveFinished) {
          // Stopped before resume finished
          return;
        }

        let scheduled: ScheduledPlayback;
        let startTime = ctx.currentTime + 0.02;

        if (this.synthesisMode === 'hnm' && isAudioWorkletSupported(ctx)) {
          const frames = buildParadigmBFrames(plan, params, this.vowelFormants);
          scheduled = await scheduleHnmFrames(
            ctx,
            this.masterGain!,
            frames,
            params
          );
          if (this.activeResolve !== resolveFinished) {
            scheduled.stop();
            return;
          }
          startTime = scheduled.startTime;
        } else if (this.synthesisMode === 'articulatory' && isAudioWorkletSupported(ctx)) {
          scheduled = await scheduleArticulatoryUtterance(
            ctx,
            this.masterGain!,
            plan,
            params
          );
          if (this.activeResolve !== resolveFinished) {
            scheduled.stop();
            return;
          }
          startTime = scheduled.startTime;
        } else if (this.isAllPoleMode() && isAudioWorkletSupported(ctx)) {
          const frames = this.buildAllPoleModeFrames(plan, params);
          scheduled = await scheduleAllPoleFrames(
            ctx,
            this.masterGain!,
            frames,
            params
          );
          if (this.activeResolve !== resolveFinished) {
            scheduled.stop();
            return;
          }
          startTime = scheduled.startTime;
        } else {
          scheduled = scheduleUtterance(
            ctx,
            this.masterGain!,
            plan,
            params,
            this.vowelFormants,
            startTime,
            this.enhancements
          );
        }
        this.activePlayback = scheduled;
        this.setPlaybackState('playing');

        // Schedule real-time mora & phoneme callbacks
        const offsetMs = Math.max(0, (startTime - ctx.currentTime) * 1000);

        for (let pIdx = 0; pIdx < plan.accentPhrases.length; pIdx++) {
          const phrase = plan.accentPhrases[pIdx];
          for (let mIdx = 0; mIdx < phrase.moras.length; mIdx++) {
            const mora = phrase.moras[mIdx];
            const delayMs = offsetMs + mora.startTimeMs / speed;
            const timer = setTimeout(() => {
              if (this.activePlayback !== scheduled) return;
              this.emit('mora', {
                phraseIndex: pIdx,
                moraIndex: mIdx,
                mora,
                timeMs: mora.startTimeMs / speed,
              });
            }, delayMs);
            this.activeTimers.push(timer);
          }
        }

        for (const phoneme of plan.phonemes) {
          const delayMs = offsetMs + phoneme.startTimeMs / speed;
          const timer = setTimeout(() => {
            if (this.activePlayback !== scheduled) return;
            this.emit('phoneme', {
              phoneme,
              timeMs: phoneme.startTimeMs / speed,
            });
          }, delayMs);
          this.activeTimers.push(timer);
        }

        // Schedule natural completion
        const endDelayMs = offsetMs + scheduled.durationSec * 1000 + 25;
        const endTimer = setTimeout(() => {
          if (this.activePlayback !== scheduled) return;
          this.clearTimers();
          this.activePlayback = null;
          this.activeResolve = null;
          this.setPlaybackState('idle');
          this.emit('end', { completed: true });
          resolveFinished();
        }, endDelayMs);
        this.activeTimers.push(endTimer);
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        this.clearTimers();
        this.activePlayback = null;
        this.activeResolve = null;
        this.setPlaybackState('idle');
        this.emit('error', { error, context: 'speakPlan' });
        resolveFinished();
      }
    };

    void startPlayback();

    const handle: PlaybackHandle = {
      plan,
      finished,
      stop: () => {
        if (this.activeResolve === resolveFinished) {
          this.stop();
        }
      },
      then: (onfulfilled, onrejected) => finished.then(onfulfilled, onrejected),
    };

    return handle;
  }

  public stop(): void {
    this.clearTimers();
    if (this.activePlayback) {
      this.activePlayback.stop();
      this.activePlayback = null;
    }
    if (this.activeResolve) {
      const resolve = this.activeResolve;
      this.activeResolve = null;
      this.setPlaybackState('idle');
      this.emit('end', { completed: false });
      resolve();
    } else if (this.playbackState !== 'idle') {
      this.setPlaybackState('idle');
    }
  }

  private clearTimers(): void {
    for (const timer of this.activeTimers) {
      clearTimeout(timer);
    }
    this.activeTimers = [];
  }

  // --- Continuous Vowel Pad ---

  public startContinuousVowel(
    vowel: Vowel,
    overrides?: Partial<VoiceParams>
  ): void {
    const ctx = this.ensureAudioContext();
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
    const params = clampVoiceParams(this.voiceParams, overrides);
    this.activeContinuousVowel = vowel;

    if (this.continuousVoice) {
      if (
        this.continuousVoice instanceof ContinuousVowelVoice ||
        this.continuousVoice instanceof ContinuousAllPoleVoice ||
        this.continuousVoice instanceof ContinuousHnmVoice
      ) {
        this.continuousVoice.updateParams(params, this.vowelFormants);
      } else {
        this.continuousVoice.updateParams(params);
      }
      this.continuousVoice.setVowel(vowel);
      return;
    }

    if (this.synthesisMode === 'hnm' && isAudioWorkletSupported(ctx)) {
      this.continuousVoice = new ContinuousHnmVoice(
        ctx,
        this.masterGain!,
        vowel,
        params,
        this.vowelFormants
      );
    } else if (this.synthesisMode === 'articulatory' && isAudioWorkletSupported(ctx)) {
      this.continuousVoice = new ContinuousArticulatoryVoice(
        ctx,
        this.masterGain!,
        vowel,
        params
      );
    } else if (this.isAllPoleMode() && isAudioWorkletSupported(ctx)) {
      this.continuousVoice = new ContinuousAllPoleVoice(
        ctx,
        this.masterGain!,
        vowel,
        params,
        this.vowelFormants
      );
    } else {
      this.continuousVoice = new ContinuousVowelVoice(
        ctx,
        this.masterGain!,
        vowel,
        params,
        this.vowelFormants,
        this.enhancements
      );
    }
  }

  public stopContinuousVowel(): void {
    this.activeContinuousVowel = null;
    if (this.continuousVoice) {
      this.continuousVoice.stop();
      this.continuousVoice = null;
    }
  }

  // --- Offline Rendering & WAV Export ---

  public async synthesizeToBuffer(
    input: string | UtterancePlan,
    overrides?: Partial<VoiceParams>
  ): Promise<AudioBuffer> {
    if (typeof OfflineAudioContext === 'undefined') {
      throw new Error('OfflineAudioContext is not supported in this environment');
    }
    const params = clampVoiceParams(this.voiceParams, overrides);
    const plan = this.resolveInputToPlan(input, params);
    const speed = Math.max(0.5, Math.min(2.0, params.speed));
    const sampleRate = this.audioCtx?.sampleRate ?? 44100;

    if (this.synthesisMode === 'hnm') {
      const frames = buildParadigmBFrames(plan, params, this.vowelFormants);
      const synth = new HnmSynth(sampleRate);
      const pcm = synth.renderFrames(frames, params);
      return renderPcmThroughPostChain(pcm, sampleRate);
    }

    if (this.synthesisMode === 'articulatory') {
      const { segments, totalDurationSec } = buildArticulatorySegments(plan, speed);
      const synth = new KellyLochbaumSynth(sampleRate);
      const pcm = synth.renderSegments(segments, totalDurationSec, params);
      return renderPcmThroughPostChain(pcm, sampleRate);
    }

    if (this.isAllPoleMode()) {
      const frames = this.buildAllPoleModeFrames(plan, params);
      const synth = new AllPoleSynth(sampleRate);
      const pcm = synth.renderFrames(frames, params);
      return renderPcmThroughPostChain(pcm, sampleRate);
    }

    const totalSec = Math.max(0.1, plan.totalDurationMs / 1000 / speed + (this.enhancements.roomReverb ? 0.14 : 0.08));
    const frameCount = Math.ceil(totalSec * sampleRate);

    const offlineCtx = new OfflineAudioContext(1, frameCount, sampleRate);
    scheduleUtterance(
      offlineCtx,
      offlineCtx.destination,
      plan,
      params,
      this.vowelFormants,
      0.01,
      this.enhancements
    );

    return offlineCtx.startRendering();
  }

  public async synthesizeToWav(
    input: string | UtterancePlan,
    overrides?: Partial<VoiceParams>
  ): Promise<Blob> {
    const buffer = await this.synthesizeToBuffer(input, overrides);
    return encodeAudioBufferToWavBlob(buffer);
  }
}

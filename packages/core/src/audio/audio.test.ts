import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PHONEME_TABLE,
  DEFAULT_VOWEL_FORMANTS,
  cloneVowelFormants,
  getPhonemeSpec,
} from './phonemeTable.js';
import { VOICE_PRESETS, DEFAULT_VOICE_PARAMS, clampVoiceParams } from './presets.js';
import { encodePcmToWav } from './wavEncoder.js';
import { scheduleUtterance, ContinuousVowelVoice } from './formantEngine.js';
import { buildArticulatorySegments, KellyLochbaumSynth } from './articulatoryTract.js';
import { AllPoleSynth, buildParadigmAFrames } from './allPoleEngine.js';
import { HnmSynth, packFramesToFloat32 } from './hnmEngine.js';
import { buildParadigmBFrames } from './landmarkPlanner.js';
import { buildParadigmCFrames } from './ddspController.js';
import { buildParadigmDFrames } from './cvTemplates.js';
import { buildPlanFromKana } from '../nlp/phonemeConverter.js';
import type { UtterancePlan } from '../types.js';

function createMockAudioParam(initial = 0) {
  return {
    value: initial,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
  };
}

function createMockAudioContext() {
  const createdNodes: Array<{
    type: string;
    connected: boolean;
    disconnected: boolean;
    stopped?: boolean;
  }> = [];

  const makeNode = (type: string, extra: Record<string, unknown> = {}) => {
    const tracker = { type, connected: false, disconnected: false, stopped: false };
    createdNodes.push(tracker);
    return {
      ...extra,
      connect: vi.fn(() => {
        tracker.connected = true;
      }),
      disconnect: vi.fn(() => {
        tracker.disconnected = true;
      }),
      start: vi.fn(),
      stop: vi.fn(() => {
        tracker.stopped = true;
      }),
    };
  };

  const destination = makeNode('destination');

  const ctx = {
    sampleRate: 44100,
    currentTime: 0,
    state: 'running',
    destination,
    createPeriodicWave: vi.fn(() => ({})),
    createBuffer: vi.fn((_ch: number, len: number, sr: number) => {
      const data = new Float32Array(len);
      return {
        numberOfChannels: 1,
        length: len,
        sampleRate: sr,
        getChannelData: () => data,
      };
    }),
    createOscillator: vi.fn(() =>
      makeNode('oscillator', {
        type: 'sine',
        frequency: createMockAudioParam(220),
        setPeriodicWave: vi.fn(),
      })
    ),
    createBufferSource: vi.fn(() =>
      makeNode('bufferSource', {
        buffer: null,
        loop: false,
      })
    ),
    createGain: vi.fn(() =>
      makeNode('gain', {
        gain: createMockAudioParam(1),
      })
    ),
    createBiquadFilter: vi.fn(() =>
      makeNode('biquadFilter', {
        type: 'bandpass',
        frequency: createMockAudioParam(1000),
        Q: createMockAudioParam(5),
        gain: createMockAudioParam(0),
      })
    ),
    createConvolver: vi.fn(() =>
      makeNode('convolver', {
        buffer: null,
      })
    ),
    createDynamicsCompressor: vi.fn(() =>
      makeNode('compressor', {
        threshold: createMockAudioParam(-14),
        knee: createMockAudioParam(12),
        ratio: createMockAudioParam(6),
        attack: createMockAudioParam(0.003),
        release: createMockAudioParam(0.12),
      })
    ),
  };

  return { ctx: ctx as unknown as AudioContext, createdNodes, destination: destination as unknown as AudioNode };
}

describe('Audio core modules', () => {
  it('exports 7 voice presets within valid bounds', () => {
    const keys = Object.keys(VOICE_PRESETS);
    expect(keys.length).toBeGreaterThanOrEqual(7);
    for (const preset of Object.values(VOICE_PRESETS)) {
      const clamped = clampVoiceParams(preset.params);
      expect(clamped).toEqual(preset.params);
    }
  });

  it('merges custom vowel formants cleanly in getPhonemeSpec', () => {
    const custom = cloneVowelFormants(DEFAULT_VOWEL_FORMANTS);
    custom.a.f1 = 810;
    custom.a.f2 = 1310;
    const spec = getPhonemeSpec('a', custom);
    expect(spec.formants[0]).toBe(810);
    expect(spec.formants[1]).toBe(1310);
    expect(DEFAULT_PHONEME_TABLE.a.formants[0]).toBe(750);
  });

  it('encodes 16-bit PCM WAV with valid RIFF/WAVE header', () => {
    const sr = 22050;
    const samples = new Float32Array(sr / 10);
    for (let i = 0; i < samples.length; i++) {
      samples[i] = Math.sin((2 * Math.PI * 440 * i) / sr);
    }
    const wav = encodePcmToWav([samples], sr);
    expect(wav.byteLength).toBe(44 + samples.length * 2);

    const view = new DataView(wav);
    const riff = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
    const wave = String.fromCharCode(view.getUint8(8), view.getUint8(9), view.getUint8(10), view.getUint8(11));
    expect(riff).toBe('RIFF');
    expect(wave).toBe('WAVE');
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(sr);
    expect(view.getUint16(34, true)).toBe(16); // 16-bit
  });

  it('schedules utterance and cleans up all nodes on stop()', () => {
    const { ctx, createdNodes, destination } = createMockAudioContext();
    const plan: UtterancePlan = {
      text: 'きた',
      normalizedText: 'きた',
      accentPhrases: [],
      phonemes: [
        { symbol: 'k', durationMs: 70, startTimeMs: 0, endTimeMs: 70, voiced: false, f0Start: 200, f0End: 200, phraseIndex: 0, moraIndex: 0 },
        { symbol: 'i', durationMs: 100, startTimeMs: 70, endTimeMs: 170, voiced: false, devoiced: true, f0Start: 200, f0End: 220, phraseIndex: 0, moraIndex: 0 },
        { symbol: 't', durationMs: 65, startTimeMs: 170, endTimeMs: 235, voiced: false, f0Start: 220, f0End: 220, phraseIndex: 0, moraIndex: 1 },
        { symbol: 'a', durationMs: 115, startTimeMs: 235, endTimeMs: 350, voiced: true, f0Start: 220, f0End: 185, phraseIndex: 0, moraIndex: 1 },
      ],
      f0Curve: [],
      totalDurationMs: 350,
      warnings: [],
      isInterrogative: false,
    };

    const playback = scheduleUtterance(ctx, destination, plan, DEFAULT_VOICE_PARAMS, DEFAULT_VOWEL_FORMANTS, 0);
    expect(playback.durationSec).toBeGreaterThan(0.3);
    expect(createdNodes.length).toBeGreaterThan(10);

    playback.stop();
    // All oscillators/sources should be stopped
    const sources = createdNodes.filter((n) => n.type === 'oscillator' || n.type === 'bufferSource');
    expect(sources.length).toBe(6);
    expect(sources.every((s) => s.stopped)).toBe(true);
  });

  it('supports click-free ContinuousVowelVoice parameter updates and stop()', () => {
    const { ctx, destination } = createMockAudioContext();
    const voice = new ContinuousVowelVoice(
      ctx,
      destination,
      'a',
      DEFAULT_VOICE_PARAMS,
      DEFAULT_VOWEL_FORMANTS
    );
    voice.updateParams({ ...DEFAULT_VOICE_PARAMS, pitch: 260, spectralTilt: 0.75 });
    voice.setVowel('i');
    voice.stop();
    // Second stop is a safe no-op
    voice.stop();
    expect(ctx.createPeriodicWave).toHaveBeenCalledTimes(2);
  });

  it('synthesizes stable, bounded, audible PCM with Kelly-Lochbaum articulatory model', () => {
    const plan: UtterancePlan = {
      text: 'はしの',
      normalizedText: 'はしの',
      accentPhrases: [],
      phonemes: [
        { symbol: 'h', durationMs: 65, startTimeMs: 0, endTimeMs: 65, voiced: false, f0Start: 200, f0End: 200, phraseIndex: 0, moraIndex: 0 },
        { symbol: 'a', durationMs: 115, startTimeMs: 65, endTimeMs: 180, voiced: true, f0Start: 200, f0End: 210, phraseIndex: 0, moraIndex: 0 },
        { symbol: 'sh', durationMs: 80, startTimeMs: 180, endTimeMs: 260, voiced: false, f0Start: 230, f0End: 230, phraseIndex: 0, moraIndex: 1 },
        { symbol: 'i', durationMs: 105, startTimeMs: 260, endTimeMs: 365, voiced: true, f0Start: 235, f0End: 220, phraseIndex: 0, moraIndex: 1 },
        { symbol: 'n', durationMs: 62, startTimeMs: 365, endTimeMs: 427, voiced: true, f0Start: 195, f0End: 190, phraseIndex: 0, moraIndex: 2 },
        { symbol: 'o', durationMs: 115, startTimeMs: 427, endTimeMs: 542, voiced: true, f0Start: 190, f0End: 175, phraseIndex: 0, moraIndex: 2 },
      ],
      f0Curve: [],
      totalDurationMs: 542,
      warnings: [],
      isInterrogative: false,
    };

    const { segments, totalDurationSec } = buildArticulatorySegments(plan, 1.0);
    const synth = new KellyLochbaumSynth(44100);
    const pcm = synth.renderSegments(segments, totalDurationSec, DEFAULT_VOICE_PARAMS);

    expect(pcm.length).toBeGreaterThan(20000);
    let maxAbs = 0;
    let sumSq = 0;
    for (let i = 0; i < pcm.length; i++) {
      expect(Number.isFinite(pcm[i])).toBe(true);
      const a = Math.abs(pcm[i]);
      if (a > maxAbs) maxAbs = a;
      sumSq += pcm[i] * pcm[i];
    }
    const rms = Math.sqrt(sumSq / pcm.length);
    expect(maxAbs).toBeLessThanOrEqual(1.0);
    expect(rms).toBeGreaterThan(0.02);
  });

  it('synthesizes stable, bounded, audible PCM across all 4 new paradigms (A/B/C/D)', () => {
    const plan: UtterancePlan = {
      text: 'はしのはし',
      normalizedText: 'はしのはし',
      accentPhrases: [],
      phonemes: [
        { symbol: 'h', durationMs: 65, startTimeMs: 0, endTimeMs: 65, voiced: false, f0Start: 200, f0End: 200, phraseIndex: 0, moraIndex: 0 },
        { symbol: 'a', durationMs: 115, startTimeMs: 65, endTimeMs: 180, voiced: true, f0Start: 200, f0End: 215, phraseIndex: 0, moraIndex: 0 },
        { symbol: 'sh', durationMs: 80, startTimeMs: 180, endTimeMs: 260, voiced: false, f0Start: 235, f0End: 235, phraseIndex: 0, moraIndex: 1 },
        { symbol: 'i', durationMs: 105, startTimeMs: 260, endTimeMs: 365, voiced: true, f0Start: 235, f0End: 220, phraseIndex: 0, moraIndex: 1 },
        { symbol: 'n', durationMs: 62, startTimeMs: 365, endTimeMs: 427, voiced: true, f0Start: 195, f0End: 190, phraseIndex: 0, moraIndex: 2 },
        { symbol: 'o', durationMs: 115, startTimeMs: 427, endTimeMs: 542, voiced: true, f0Start: 190, f0End: 180, phraseIndex: 0, moraIndex: 2 },
        { symbol: 'k', durationMs: 70, startTimeMs: 542, endTimeMs: 612, voiced: false, f0Start: 190, f0End: 190, phraseIndex: 1, moraIndex: 0 },
        { symbol: 'a', durationMs: 115, startTimeMs: 612, endTimeMs: 727, voiced: true, f0Start: 215, f0End: 190, phraseIndex: 1, moraIndex: 0 },
      ],
      f0Curve: [],
      totalDurationMs: 727,
      warnings: [],
      isInterrogative: false,
    };

    const builders = [
      buildParadigmAFrames,
      buildParadigmBFrames,
      buildParadigmCFrames,
      buildParadigmDFrames,
    ];

    for (const build of builders) {
      const frames = build(plan, DEFAULT_VOICE_PARAMS, DEFAULT_VOWEL_FORMANTS);
      expect(frames.length).toBeGreaterThan(50);
      const synth = new AllPoleSynth(44100);
      const pcm = synth.renderFrames(frames, DEFAULT_VOICE_PARAMS);
      expect(pcm.length).toBeGreaterThan(20000);
      let maxAbs = 0;
      let sumSq = 0;
      for (let i = 0; i < pcm.length; i++) {
        expect(Number.isFinite(pcm[i])).toBe(true);
        const a = Math.abs(pcm[i]);
        if (a > maxAbs) maxAbs = a;
        sumSq += pcm[i] * pcm[i];
      }
      expect(maxAbs).toBeLessThanOrEqual(1.0);
      expect(Math.sqrt(sumSq / pcm.length)).toBeGreaterThan(0.03);
    }

    // Verify Phase 4 HNM zero-aliasing harmonic + noise vocoder at both 44.1 kHz and 48 kHz
    const hnmFrames = buildParadigmBFrames(plan, DEFAULT_VOICE_PARAMS, DEFAULT_VOWEL_FORMANTS);
    for (const sr of [44100, 48000]) {
      const hnm = new HnmSynth(sr);
      const pcm = hnm.renderFrames(hnmFrames, DEFAULT_VOICE_PARAMS);
      expect(pcm.length).toBeGreaterThan(20000);
      let maxAbs = 0;
      let sumSq = 0;
      for (let i = 0; i < pcm.length; i++) {
        expect(Number.isFinite(pcm[i])).toBe(true);
        const a = Math.abs(pcm[i]);
        if (a > maxAbs) maxAbs = a;
        sumSq += pcm[i] * pcm[i];
      }
      expect(maxAbs).toBeLessThanOrEqual(1.0);
      expect(Math.sqrt(sumSq / pcm.length)).toBeGreaterThan(0.03);
    }
  });

  it('keeps voiced vowels free of ultrasonic broadband hiss while preserving whisper & sibilants', () => {
    const sr = 44100;
    const computeBandDb = (pcm: Float32Array, start: number, len: number, loHz: number, hiHz: number) => {
      const N = Math.min(len, pcm.length - start);
      let eBand = 0;
      let eTotal = 0;
      // Sparse DFT bins (step 2) is fast and accurate for broadband energy ratios
      for (let k = 1; k < N / 2; k += 2) {
        const freq = (k * sr) / N;
        let re = 0;
        let im = 0;
        for (let n = 0; n < N; n++) {
          const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / N);
          const s = pcm[start + n] * w;
          const ang = (2 * Math.PI * k * n) / N;
          re += s * Math.cos(ang);
          im -= s * Math.sin(ang);
        }
        const p = re * re + im * im;
        eTotal += p;
        if (freq >= loHz && freq < hiHz) eBand += p;
      }
      return 10 * Math.log10((eBand + 1e-12) / (eTotal + 1e-12));
    };

    // 1. Voiced vowels (/a/, /i/, /u/) must have very low >10 kHz noise floor in both HNM and AllPole
    for (const kana of ['ああああ', 'いいいい', 'うううう']) {
      const plan = buildPlanFromKana(kana, DEFAULT_VOICE_PARAMS);
      const frames = buildParadigmBFrames(plan, DEFAULT_VOICE_PARAMS, DEFAULT_VOWEL_FORMANTS);
      const hnmPcm = new HnmSynth(sr).renderFrames(frames, DEFAULT_VOICE_PARAMS);
      const apPcm = new AllPoleSynth(sr).renderFrames(frames, DEFAULT_VOICE_PARAMS);
      const start = Math.floor(hnmPcm.length * 0.3);

      expect(computeBandDb(hnmPcm, start, 2048, 10000, sr / 2)).toBeLessThan(-55);
      expect(computeBandDb(apPcm, start, 2048, 10000, sr / 2)).toBeLessThan(-55);
    }

    // 2. Whisper preset remains audible while suppressing >10 kHz TV-static hiss
    const whisperParams = VOICE_PRESETS.whisper.params;
    const whisperPlan = buildPlanFromKana('ああああ', whisperParams);
    const whisperFrames = buildParadigmBFrames(whisperPlan, whisperParams, DEFAULT_VOWEL_FORMANTS);
    const whisperPcm = new HnmSynth(sr).renderFrames(whisperFrames, whisperParams);
    let wSumSq = 0;
    for (let i = 0; i < whisperPcm.length; i++) wSumSq += whisperPcm[i] * whisperPcm[i];
    expect(Math.sqrt(wSumSq / whisperPcm.length)).toBeGreaterThan(0.02);
    expect(computeBandDb(whisperPcm, Math.floor(whisperPcm.length * 0.3), 2048, 10000, sr / 2)).toBeLessThan(-35);

    // 3. Unvoiced sibilant /s/ preserves crisp 4-8 kHz frication energy
    const sibPlan = buildPlanFromKana('ささ', DEFAULT_VOICE_PARAMS);
    const sibFrames = buildParadigmBFrames(sibPlan, DEFAULT_VOICE_PARAMS, DEFAULT_VOWEL_FORMANTS);
    const sibPcm = new HnmSynth(sr).renderFrames(sibFrames, DEFAULT_VOICE_PARAMS);
    // First ~80ms is /s/
    const sBandDb = computeBandDb(sibPcm, Math.floor(sr * 0.015), 2048, 4000, 8000);
    expect(sBandDb).toBeGreaterThan(-12);

    // 4. Articulatory & Template (Paradigm D) modes also suppress >10 kHz hiss on voiced vowels
    const aPlan = buildPlanFromKana('ああああ', DEFAULT_VOICE_PARAMS);
    const tplFrames = buildParadigmDFrames(aPlan, DEFAULT_VOICE_PARAMS, DEFAULT_VOWEL_FORMANTS);
    const tplPcm = new AllPoleSynth(sr).renderFrames(tplFrames, DEFAULT_VOICE_PARAMS);
    expect(computeBandDb(tplPcm, Math.floor(tplPcm.length * 0.3), 2048, 10000, sr / 2)).toBeLessThan(-55);

    const { segments, totalDurationSec } = buildArticulatorySegments(aPlan, DEFAULT_VOICE_PARAMS.speed);
    const artPcm = new KellyLochbaumSynth(sr).renderSegments(segments, totalDurationSec, DEFAULT_VOICE_PARAMS);
    expect(computeBandDb(artPcm, Math.floor(artPcm.length * 0.3), 2048, 10000, sr / 2)).toBeLessThan(-45);
  });

  it('executes inline AudioWorklet sources with offline/live parity and click-free continuous mode', () => {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const loadWorkletClass = (fileName: string, constName: string, processorName: string) => {
      const src = fs.readFileSync(path.join(dir, fileName), 'utf8');
      const m = src.match(new RegExp(`const ${constName} = \`([\\s\\S]*?)\`;`));
      expect(m).not.toBeNull();
      const js = m![1]
        .replaceAll('${MAX_HARMONICS}', '48')
        .replaceAll('${FRAME_STRIDE}', '20')
        .replaceAll('${FRAME_STEP_MS}', '5')
        .replaceAll('${TRACT_SECTIONS}', '22')
        .replaceAll('${NASAL_SECTIONS}', '12')
        .replaceAll('${VELUM_INDEX}', '10')
        .replaceAll('${PROCESSOR_NAME}', processorName);

      const processors: Record<string, new () => { port: { onmessage: ((ev: { data: unknown }) => void) | null }; process: (i: unknown[], o: Float32Array[][]) => boolean }> = {};
      class MockAudioWorkletProcessor {
        port = { onmessage: null as ((ev: { data: unknown }) => void) | null, postMessage: () => {} };
      }
      vm.runInNewContext(js, {
        AudioWorkletProcessor: MockAudioWorkletProcessor,
        sampleRate: 44100,
        registerProcessor: (name: string, cls: (typeof processors)[string]) => {
          processors[name] = cls;
        },
        Float64Array,
        Float32Array,
        Math,
        Number,
        Array,
        Object,
      });
      expect(processors[processorName]).toBeDefined();
      return processors[processorName];
    };

    const renderWorklet = (
      proc: { process: (i: unknown[], o: Float32Array[][]) => boolean },
      targetLen: number
    ) => {
      const out = new Float32Array(targetLen);
      let pos = 0;
      while (pos < targetLen) {
        const block = new Float32Array(128);
        const keepGoing = proc.process([], [[block]]);
        const n = Math.min(block.length, targetLen - pos);
        out.set(block.subarray(0, n), pos);
        pos += n;
        if (!keepGoing) break;
      }
      return out;
    };

    const plan = buildPlanFromKana('こんにちは', DEFAULT_VOICE_PARAMS);
    const frames = buildParadigmBFrames(plan, DEFAULT_VOICE_PARAMS, DEFAULT_VOWEL_FORMANTS);

    // 1. HNM Worklet vs HnmSynth offline parity
    const HnmProc = loadWorkletClass('hnmEngine.ts', 'HNM_WORKLET_SOURCE', 'morasynth-hnm-processor');
    const hnmOffline = new HnmSynth(44100).renderFrames(frames, DEFAULT_VOICE_PARAMS);
    const hnmProc = new HnmProc();
    hnmProc.port.onmessage!({
      data: { type: 'frames', buffer: packFramesToFloat32(frames), frameCount: frames.length, params: DEFAULT_VOICE_PARAMS },
    });
    const hnmLive = renderWorklet(hnmProc, hnmOffline.length);
    let hnmMaxDiff = 0;
    for (let i = 0; i < hnmOffline.length; i++) {
      expect(Number.isFinite(hnmLive[i])).toBe(true);
      hnmMaxDiff = Math.max(hnmMaxDiff, Math.abs(hnmOffline[i] - hnmLive[i]));
    }
    expect(hnmMaxDiff).toBeLessThan(1e-4);

    // HNM Continuous mode vowel-switch smoothness (breathRes biquad smoothed)
    const cProc = new HnmProc();
    cProc.port.onmessage!({ data: { type: 'continuous', frame: frames[10], params: { ...DEFAULT_VOICE_PARAMS, breathiness: 0.7 } } });
    let prev = 0;
    let maxStep = 0;
    for (let b = 0; b < 30; b++) {
      if (b === 12) {
        cProc.port.onmessage!({
          data: {
            type: 'update',
            frame: { ...frames[10], f: [280, 2300, 3000, 3600, 4400], aperiodicity: 0.25, aspiration: 0.22 },
            params: { ...DEFAULT_VOICE_PARAMS, breathiness: 0.7 },
          },
        });
      }
      const blk = new Float32Array(128);
      cProc.process([], [[blk]]);
      for (let i = 0; i < blk.length; i++) {
        expect(Number.isFinite(blk[i])).toBe(true);
        maxStep = Math.max(maxStep, Math.abs(blk[i] - prev));
        prev = blk[i];
      }
    }
    expect(maxStep).toBeLessThan(0.15);

    // 2. AllPole Worklet vs AllPoleSynth offline parity
    const ApProc = loadWorkletClass('allPoleEngine.ts', 'WORKLET_SOURCE', 'morasynth-allpole-processor');
    const apOffline = new AllPoleSynth(44100).renderFrames(frames, DEFAULT_VOICE_PARAMS);
    const apProc = new ApProc();
    apProc.port.onmessage!({ data: { type: 'frames', frames, params: DEFAULT_VOICE_PARAMS } });
    const apLive = renderWorklet(apProc, apOffline.length);
    let apMaxDiff = 0;
    for (let i = 0; i < apOffline.length; i++) {
      apMaxDiff = Math.max(apMaxDiff, Math.abs(apOffline[i] - apLive[i]));
    }
    expect(apMaxDiff).toBeLessThan(1e-5);

    // 3. Articulatory Worklet vs KellyLochbaumSynth offline parity
    const ArtProc = loadWorkletClass('articulatoryWorklet.ts', 'WORKLET_SOURCE', 'morasynth-articulatory-processor');
    const { segments, totalDurationSec } = buildArticulatorySegments(plan, DEFAULT_VOICE_PARAMS.speed);
    const artOffline = new KellyLochbaumSynth(44100).renderSegments(segments, totalDurationSec, DEFAULT_VOICE_PARAMS);
    const artProc = new ArtProc();
    artProc.port.onmessage!({ data: { type: 'utterance', segments, totalDurationSec, params: DEFAULT_VOICE_PARAMS } });
    const artLive = renderWorklet(artProc, artOffline.length);
    let artMaxDiff = 0;
    for (let i = 0; i < artOffline.length; i++) {
      expect(Number.isFinite(artLive[i])).toBe(true);
      artMaxDiff = Math.max(artMaxDiff, Math.abs(artOffline[i] - artLive[i]));
    }
    expect(artMaxDiff).toBeLessThan(1e-5);
  });

  it('packs HNM frames with fricQ (stride 20) and handles empty/extreme inputs safely', () => {
    expect(packFramesToFloat32([]).length).toBe(0);
    expect(new HnmSynth(44100).renderFrames([], DEFAULT_VOICE_PARAMS).length).toBe(0);
    expect(new AllPoleSynth(44100).renderFrames([], DEFAULT_VOICE_PARAMS).length).toBe(0);

    const plan = buildPlanFromKana('すし', DEFAULT_VOICE_PARAMS);
    const frames = buildParadigmBFrames(plan, DEFAULT_VOICE_PARAMS, DEFAULT_VOWEL_FORMANTS);
    const packed = packFramesToFloat32(frames);
    expect(packed.length).toBe(frames.length * 20);
    // Verify fricQ is preserved at offset +19 for every frame
    for (let i = 0; i < frames.length; i++) {
      expect(packed[i * 20 + 19]).toBeCloseTo(frames[i].fricQ, 5);
    }

    // Extreme voice params (max jitter, shimmer, breathiness, high formantQ) stay finite & bounded
    const extreme = clampVoiceParams(DEFAULT_VOICE_PARAMS, {
      pitch: 400,
      formantShift: 1.6,
      formantQ: 2.5,
      breathiness: 1.0,
      jitter: 1.0,
      shimmer: 1.0,
      volume: 1.0,
    });
    const exFrames = buildParadigmBFrames(plan, extreme, DEFAULT_VOWEL_FORMANTS);
    for (const pcm of [
      new HnmSynth(48000).renderFrames(exFrames, extreme),
      new AllPoleSynth(48000).renderFrames(exFrames, extreme),
    ]) {
      for (let i = 0; i < pcm.length; i++) {
        expect(Number.isFinite(pcm[i])).toBe(true);
        expect(Math.abs(pcm[i])).toBeLessThanOrEqual(1.0);
      }
    }
  });
});

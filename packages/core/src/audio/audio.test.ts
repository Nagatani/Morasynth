import { describe, it, expect, vi } from 'vitest';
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
import { HnmSynth } from './hnmEngine.js';
import { buildParadigmBFrames } from './landmarkPlanner.js';
import { buildParadigmCFrames } from './ddspController.js';
import { buildParadigmDFrames } from './cvTemplates.js';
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
});

/**
 * Shared Web Audio API vocal post-processing chain used identically in both
 * live playback (AudioContext) and offline WAV rendering (OfflineAudioContext):
 *   1. Gentle sibilance de-esser (6.8 kHz peaking cut)
 *   2. Asymmetric stereo early-reflection ConvolverNode (~52ms natural room air)
 *   3. Soft-knee DynamicsCompressorNode (natural loudness leveling & clip protection)
 */

export interface VocalPostChain {
  input: AudioNode;
  output: AudioNode;
  disconnect: () => void;
}

const earlyReflectionCache = new WeakMap<BaseAudioContext, AudioBuffer>();

/**
 * Generates a deterministic 52ms stereo asymmetric early-reflection impulse response.
 * No external audio files are used; the IR is synthesized mathematically at runtime.
 */
export function createStereoEarlyReflectionsIR(ctx: BaseAudioContext): AudioBuffer {
  const cached = earlyReflectionCache.get(ctx);
  if (cached) return cached;

  const sr = ctx.sampleRate;
  const durationSec = 0.052;
  const length = Math.max(64, Math.floor(sr * durationSec));
  const buffer = ctx.createBuffer(2, length, sr);

  // Asymmetric L/R early reflection taps (ms, amplitude)
  const tapsL: Array<[number, number]> = [
    [2.9, 0.42],
    [6.7, -0.31],
    [11.8, 0.25],
    [17.9, -0.19],
    [25.6, 0.14],
    [34.2, -0.09],
    [43.8, 0.05],
  ];
  const tapsR: Array<[number, number]> = [
    [3.6, 0.39],
    [7.9, -0.29],
    [13.1, 0.24],
    [19.4, -0.18],
    [27.3, 0.13],
    [36.5, -0.08],
    [45.1, 0.05],
  ];

  let rng = 0x2f6e2b1;
  const nextNoise = (): number => {
    rng ^= rng << 13;
    rng ^= rng >>> 17;
    rng ^= rng << 5;
    return ((rng >>> 0) / 0xffffffff) * 2 - 1;
  };

  const airAlpha = 1 - Math.exp((-2 * Math.PI * 3600) / sr);

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    const taps = ch === 0 ? tapsL : tapsR;

    for (const [ms, amp] of taps) {
      const idx = Math.floor((ms / 1000) * sr);
      if (idx >= 0 && idx < length) {
        data[idx] += amp;
      }
    }

    // Subtle diffuse tail starting after 6ms with exponential decay
    const tailStart = Math.floor(0.006 * sr);
    for (let i = tailStart; i < length; i++) {
      const t = i / length;
      const env = Math.exp(-5.6 * t);
      data[i] += nextNoise() * 0.016 * env;
    }

    // High-frequency air absorption (2-pole cascade LPF for smooth, grain-free room air)
    let lp1 = 0;
    let lp2 = 0;
    for (let i = 0; i < length; i++) {
      lp1 += airAlpha * (data[i] - lp1);
      lp2 += airAlpha * (lp1 - lp2);
      data[i] = lp2;
    }

    // Normalize channel energy to prevent gain boost
    let sumSq = 0;
    for (let i = 0; i < length; i++) sumSq += data[i] * data[i];
    const norm = Math.sqrt(sumSq);
    if (norm > 1e-6) {
      const scale = 0.65 / norm;
      for (let i = 0; i < length; i++) data[i] *= scale;
    }
  }

  earlyReflectionCache.set(ctx, buffer);
  return buffer;
}

/**
 * Builds the shared vocal post-processing chain on any BaseAudioContext
 * (AudioContext for live playback, OfflineAudioContext for WAV rendering).
 */
export function createVocalPostChain(
  ctx: BaseAudioContext,
  options?: { wetMix?: number; dryMix?: number }
): VocalPostChain {
  const wetMix = options?.wetMix ?? 0.09;
  const dryMix = options?.dryMix ?? 0.95;

  const inputGain = ctx.createGain();
  inputGain.gain.value = 1.0;

  // 1. Gentle sibilance de-esser (tames harsh 6.8 kHz resonance while preserving crisp /s/)
  const deEsser = ctx.createBiquadFilter();
  deEsser.type = 'peaking';
  deEsser.frequency.value = Math.min(6800, ctx.sampleRate * 0.42);
  deEsser.Q.value = 1.8;
  deEsser.gain.value = -2.2;

  // 2. Dry + Stereo Early Reflections parallel mix
  const dryGain = ctx.createGain();
  dryGain.gain.value = dryMix;

  const wetGain = ctx.createGain();
  wetGain.gain.value = wetMix;

  let convolver: ConvolverNode | null = null;
  if (typeof ctx.createConvolver === 'function') {
    convolver = ctx.createConvolver();
    convolver.normalize = false;
    convolver.buffer = createStereoEarlyReflectionsIR(ctx);
  }

  // 3. Soft-knee mastering compressor (higher threshold avoids lifting quiet breath/noise floor)
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -13;
  compressor.knee.value = 18;
  compressor.ratio.value = 2.5;
  compressor.attack.value = 0.005;
  compressor.release.value = 0.11;

  inputGain.connect(deEsser);
  deEsser.connect(dryGain);
  dryGain.connect(compressor);

  if (convolver) {
    deEsser.connect(convolver);
    convolver.connect(wetGain);
    wetGain.connect(compressor);
  }

  return {
    input: inputGain,
    output: compressor,
    disconnect: () => {
      try {
        inputGain.disconnect();
        deEsser.disconnect();
        dryGain.disconnect();
        wetGain.disconnect();
        convolver?.disconnect();
        compressor.disconnect();
      } catch {
        // Ignore already-disconnected nodes
      }
    },
  };
}

/**
 * Renders mono PCM through the exact same Web Audio stereo post-chain via OfflineAudioContext,
 * ensuring 100% sonic parity between live playback and exported WAV files.
 */
export async function renderPcmThroughPostChain(
  pcm: Float32Array,
  sampleRate: number
): Promise<AudioBuffer> {
  const tailSamples = Math.ceil(sampleRate * 0.065);
  const totalSamples = Math.max(1, pcm.length + tailSamples);
  const offlineCtx = new OfflineAudioContext(2, totalSamples, sampleRate);

  const srcBuffer = offlineCtx.createBuffer(1, Math.max(1, pcm.length), sampleRate);
  if (pcm.length > 0) {
    srcBuffer.getChannelData(0).set(pcm);
  }

  const src = offlineCtx.createBufferSource();
  src.buffer = srcBuffer;

  const post = createVocalPostChain(offlineCtx);
  src.connect(post.input);
  post.output.connect(offlineCtx.destination);
  src.start(0);

  return offlineCtx.startRendering();
}

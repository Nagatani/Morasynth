/**
 * Glottal pulse PeriodicWave generator and shared white-noise buffer cache.
 * Approximates a natural Rosenberg/LF glottal volume-velocity derivative spectrum.
 */

const noiseBufferCache = new WeakMap<BaseAudioContext, AudioBuffer>();

/**
 * Creates a PeriodicWave whose harmonic rolloff matches a natural glottal source.
 * `spectralTilt`: 0 = soft/dark (-14 dB/oct), 1 = bright/buzzy (-6 dB/oct).
 */
export function createGlottalWave(
  ctx: BaseAudioContext,
  spectralTilt: number
): PeriodicWave {
  const harmonics = 64;
  const real = new Float32Array(harmonics + 1);
  const imag = new Float32Array(harmonics + 1);

  const tilt = Math.max(0, Math.min(1, spectralTilt));
  // Combined glottal flow (-12 dB/oct) + lip radiation (+6 dB/oct) yields ~ -6 dB/oct
  // Exponent ranges from 1.35 (warm/dark) to 0.65 (bright/clear), preserving strong F1-F3 energy
  const rolloffExp = 1.35 - tilt * 0.7;

  for (let k = 1; k <= harmonics; k++) {
    // Rosenberg/LF-inspired spectral envelope with slight fundamental balancing
    const fundBalance = k === 1 ? 0.78 : 1.0;
    const amp = fundBalance * Math.pow(k, -rolloffExp) * (1 + 0.12 * Math.sin((k * Math.PI) / 5));
    // Slight phase dispersion reduces peak crest factor without altering timbre
    const phase = (k * 0.28) % (Math.PI * 2);
    real[k] = amp * Math.cos(phase);
    imag[k] = -amp * Math.sin(phase);
  }

  return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
}

/**
 * Returns a cached 2-second white-noise AudioBuffer bound to the given BaseAudioContext.
 */
export function getNoiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  const cached = noiseBufferCache.get(ctx);
  if (cached) return cached;

  const length = Math.max(1, Math.floor(ctx.sampleRate * 2));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);

  // Deterministic xorshift32 PRNG so offline & realtime renders are reproducible
  let state = 0x5f3759df;
  for (let i = 0; i < length; i++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    data[i] = ((state >>> 0) / 0xffffffff) * 2 - 1;
  }

  noiseBufferCache.set(ctx, buffer);
  return buffer;
}

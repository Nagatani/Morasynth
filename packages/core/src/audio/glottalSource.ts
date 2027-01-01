/**
 * Glottal pulse PeriodicWave generator and shared white-noise buffer cache.
 * Approximates a natural Rosenberg/LF glottal volume-velocity derivative spectrum.
 */

const noiseBufferCache = new WeakMap<BaseAudioContext, AudioBuffer>();
const roomIrCache = new WeakMap<BaseAudioContext, AudioBuffer>();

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
  // Smooth Rosenberg/LF glottal derivative + lip radiation:
  // Gentle power-law rolloff plus exponential high-harmonic taper eliminates sawtooth buzz
  const rolloffExp = 1.45 - tilt * 0.65;
  const highTaper = 16 + tilt * 16;

  for (let k = 1; k <= harmonics; k++) {
    const fundBalance = k === 1 ? 0.85 : 1.0;
    const amp =
      fundBalance *
      Math.pow(k, -rolloffExp) *
      Math.exp(-(k - 1) / highTaper);
    // Smooth linear phase progression keeps waveform natural and low-crest
    const phase = (k * 0.18) % (Math.PI * 2);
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

/**
 * Generates a deterministic 55ms small-studio early-reflection impulse response
 * for subtle spatial realism without muddying articulation.
 */
export function getRoomImpulseBuffer(ctx: BaseAudioContext): AudioBuffer {
  const cached = roomIrCache.get(ctx);
  if (cached) return cached;

  const sr = ctx.sampleRate;
  const durationSec = 0.055;
  const length = Math.max(1, Math.floor(sr * durationSec));
  const buffer = ctx.createBuffer(1, length, sr);
  const data = buffer.getChannelData(0);

  // Early discrete reflections (in ms) + amplitudes
  const taps: Array<[number, number]> = [
    [4.2, 0.42],
    [8.7, -0.34],
    [13.5, 0.28],
    [19.1, -0.22],
    [26.8, 0.16],
    [35.4, -0.11],
  ];
  for (const [ms, amp] of taps) {
    const idx = Math.floor((ms / 1000) * sr);
    if (idx >= 0 && idx < length) data[idx] += amp;
  }

  // Soft exponential diffuse tail (xorshift32 deterministic)
  let state = 0x1a2b3c4d;
  let lp = 0;
  for (let i = 0; i < length; i++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    const white = ((state >>> 0) / 0xffffffff) * 2 - 1;
    // Gentle low-pass on reflections (walls absorb highs)
    lp += 0.35 * (white - lp);
    const decay = Math.exp(-5.5 * (i / length));
    data[i] += lp * decay * 0.14;
  }

  roomIrCache.set(ctx, buffer);
  return buffer;
}

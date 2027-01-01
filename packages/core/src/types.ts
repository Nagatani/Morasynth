export type Vowel = 'a' | 'i' | 'u' | 'e' | 'o';

export type SynthesisMode =
  | 'hnm'
  | 'formant'
  | 'articulatory'
  | 'allpole'
  | 'landmark'
  | 'ddsp'
  | 'template';

export interface FormantEnhancements {
  /** 1. Cascade (series F1->F5 peaking) voiced branch + parallel frication branch (Klatt 80 hybrid) */
  cascadeVoiced: boolean;
  /** 2. Nasal anti-formant (zero/notch attenuation at 900-1400 Hz) for m, n, N, ny, my */
  nasalAntiformant: boolean;
  /** 3. Locus-theory dynamic CV formant transitions (exponential F2/F3 trajectories after plosives) */
  locusTransitions: boolean;
  /** 4. Microprosody (consonant-induced F0 perturbation) + contextual phoneme duration modeling */
  microprosody: boolean;
  /** 5. Dynamic phrase-level glottal breathiness and warmth taper */
  dynamicBreath: boolean;
  /** 6. Subtle early-reflection room reverb (~55ms synthetic IR via ConvolverNode) */
  roomReverb: boolean;
}

export type ConsonantSymbol =
  | 'k'
  | 'g'
  | 's'
  | 'sh'
  | 'z'
  | 'j'
  | 't'
  | 'ch'
  | 'ts'
  | 'd'
  | 'n'
  | 'h'
  | 'f'
  | 'b'
  | 'p'
  | 'm'
  | 'y'
  | 'r'
  | 'w'
  | 'ky'
  | 'gy'
  | 'ny'
  | 'hy'
  | 'by'
  | 'py'
  | 'my'
  | 'ry'
  | 'v';

export type SpecialPhoneme = 'N' | 'q' | 'pau' | 'sil';

export type PhonemeSymbol = Vowel | ConsonantSymbol | SpecialPhoneme;

export type PhonemeCategory =
  | 'vowel'
  | 'plosive'
  | 'fricative'
  | 'affricate'
  | 'nasal'
  | 'approximant'
  | 'flap'
  | 'sokuon'
  | 'moraic_nasal'
  | 'pause';

export interface FormantTarget {
  f1: number;
  f2: number;
  f3: number;
  f4?: number;
  f5?: number;
  bw1?: number;
  bw2?: number;
  bw3?: number;
  bw4?: number;
  bw5?: number;
}

export type VowelFormantMap = Record<Vowel, FormantTarget>;

export interface PhonemeSpec {
  symbol: PhonemeSymbol;
  category: PhonemeCategory;
  voiced: boolean;
  /** Default duration in milliseconds at speed = 1.0 */
  durationMs: number;
  /** Formant frequencies in Hz (F1-F5) */
  formants: [number, number, number, number, number];
  /** Formant bandwidths in Hz (BW1-BW5) */
  bandwidths: [number, number, number, number, number];
  /** Relative linear amplitudes for F1-F5 */
  amplitudes: [number, number, number, number, number];
  /** Center frequency (Hz) for frication / burst noise filter */
  noiseFreq?: number;
  /** Q factor for noise bandpass filter */
  noiseQ?: number;
  /** Relative noise gain (0-1) */
  noiseGain?: number;
  /** Voicing source gain (0-1) */
  voiceGain: number;
  /** For plosives/affricates: silent closure portion (0-1 of duration) */
  closureRatio?: number;
  /** For plosives/affricates: burst portion (0-1 of duration) */
  burstRatio?: number;
}

export interface VoiceParams {
  /** Base fundamental frequency F0 in Hz (60 - 400) */
  pitch: number;
  /** Vocal tract length scale / formant shift multiplier (0.6 - 1.6) */
  formantShift: number;
  /** Speaking rate multiplier (0.5 - 2.0) */
  speed: number;
  /** Pitch intonation depth percentage (0 - 150, 100 = natural) */
  intonation: number;
  /** Pause duration multiplier (0.2 - 3.0) */
  pauseScale: number;
  /** Glottal wave brightness / spectral tilt (0 = dark/soft, 1 = bright/rich harmonics) */
  spectralTilt: number;
  /** Aspiration / breathiness noise level (0 - 1) */
  breathiness: number;
  /** Pitch micro-perturbation amount (0 - 1) */
  jitter: number;
  /** Amplitude micro-perturbation amount (0 - 1) */
  shimmer: number;
  /** Vibrato depth (0 - 1, maps up to ~1.5 semitones) */
  vibratoDepth: number;
  /** Vibrato frequency in Hz (1 - 10) */
  vibratoRate: number;
  /** Formant resonance sharpness multiplier (0.5 - 2.5) */
  formantQ: number;
  /** Coarticulation transition smoothness (0 = crisp, 1 = very smooth) */
  coarticulation: number;
  /** Master output volume (0 - 1) */
  volume: number;
}

export type VoicePresetId =
  | 'male'
  | 'female'
  | 'child'
  | 'whisper'
  | 'robot'
  | 'deep'
  | 'announcer';

export interface VoicePreset {
  id: VoicePresetId;
  name: string;
  nameJa: string;
  description: string;
  params: VoiceParams;
}

export interface PhonemeEvent {
  symbol: PhonemeSymbol;
  durationMs: number;
  startTimeMs: number;
  endTimeMs: number;
  voiced: boolean;
  devoiced?: boolean;
  f0Start: number;
  f0End: number;
  phraseIndex: number;
  moraIndex: number;
}

export interface Mora {
  /** Katakana representation of this mora (e.g. 'カ', 'キャ', 'ッ', 'ン', 'ー') */
  text: string;
  consonant?: ConsonantSymbol;
  vowel?: Vowel | 'N' | 'q';
  devoiced: boolean;
  pitchHigh: boolean;
  durationMs: number;
  startTimeMs: number;
  endTimeMs: number;
  f0Hz: number;
  phonemes: PhonemeEvent[];
}

export interface AccentPhrase {
  id: string;
  surface: string;
  /** Katakana reading of this accent phrase */
  reading: string;
  /** Accent nucleus position (0 = heiban/flat, 1..N = downstep after N-th mora) */
  accent: number;
  moras: Mora[];
  pauseAfter: boolean;
  pauseDurationMs: number;
  isInterrogative: boolean;
}

export interface PlanWarning {
  type: 'unknown_word' | 'dict_unavailable' | 'fallback_reading';
  surface: string;
  message: string;
}

export interface F0Point {
  timeMs: number;
  f0Hz: number;
}

export interface UtterancePlan {
  text: string;
  normalizedText: string;
  accentPhrases: AccentPhrase[];
  phonemes: PhonemeEvent[];
  f0Curve: F0Point[];
  totalDurationMs: number;
  warnings: PlanWarning[];
  isInterrogative: boolean;
}

export type DictState = 'idle' | 'loading' | 'ready' | 'error';
export type PlaybackState = 'idle' | 'playing' | 'paused';

export interface MorasynthStatus {
  dictState: DictState;
  playbackState: PlaybackState;
}

export interface MorasynthSynthOptions {
  voice?: Partial<VoiceParams> | VoicePreset;
  audioContext?: AudioContext;
  vowelFormants?: Partial<VowelFormantMap>;
  /** Synthesis engine mode: 'formant' (default) or 'articulatory' (AudioWorklet Kelly-Lochbaum vocal tract) */
  synthesisMode?: SynthesisMode;
  /** Individual toggles for the 6 formant synthesis enhancements (default: all enabled) */
  enhancements?: Partial<FormantEnhancements>;
}

export interface MorasynthOptions extends MorasynthSynthOptions {
  /** URL base path where IPADIC .dat.gz files are hosted (e.g. '/dict/') */
  dictPath?: string;
}

export interface MoraEventPayload {
  phraseIndex: number;
  moraIndex: number;
  mora: Mora;
  timeMs: number;
}

export interface PhonemeEventPayload {
  phoneme: PhonemeEvent;
  timeMs: number;
}

export interface EndEventPayload {
  completed: boolean;
}

export interface ErrorEventPayload {
  error: Error;
  context?: string;
}

export interface MorasynthEventMap {
  mora: MoraEventPayload;
  phoneme: PhonemeEventPayload;
  statechange: MorasynthStatus;
  end: EndEventPayload;
  error: ErrorEventPayload;
}

export type MorasynthEventName = keyof MorasynthEventMap;
export type MorasynthEventListener<K extends MorasynthEventName> = (
  payload: MorasynthEventMap[K]
) => void;

export interface PlaybackHandle extends PromiseLike<void> {
  readonly plan: UtterancePlan;
  readonly finished: Promise<void>;
  stop(): void;
}

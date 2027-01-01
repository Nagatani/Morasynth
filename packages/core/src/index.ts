import type {
  MorasynthOptions,
  UtterancePlan,
  VoiceParams,
} from './types.js';
import { MorasynthSynth } from './synth.js';
import { normalizeJapaneseText } from './nlp/normalizer.js';
import { JapaneseTokenizer } from './nlp/tokenizer.js';
import { buildUtterancePlanFromTokens } from './nlp/accentEstimator.js';

export * from './synth.js';
export { normalizeJapaneseText } from './nlp/normalizer.js';

/**
 * Full Morasynth Japanese TTS engine with browser-native morphological analysis (IPADIC),
 * number/English normalization, accent estimation, vowel devoicing, and Web Audio formant synthesis.
 */
export class Morasynth extends MorasynthSynth {
  private readonly tokenizer: JapaneseTokenizer;

  constructor(options: MorasynthOptions = {}) {
    super(options);
    this.tokenizer = new JapaneseTokenizer(options.dictPath);
  }

  /**
   * Asynchronously loads the IPADIC morphological dictionary from `dictPath`.
   * If `dictPath` was omitted, resolves immediately in kana fallback mode.
   */
  public async ready(onProgress?: (percent: number) => void): Promise<void> {
    this.setDictState('loading');
    try {
      await this.tokenizer.load(onProgress);
      this.setDictState(this.tokenizer.isReady() ? 'ready' : 'idle');
    } catch (err) {
      this.setDictState('error');
      const error = err instanceof Error ? err : new Error(String(err));
      this.emit('error', { error, context: 'ready' });
      throw error;
    }
  }

  /**
   * Analyzes Japanese text (kanji, kana, numbers, English) into a JSON-serializable UtterancePlan.
   * Never crashes even before dictionary load: gracefully falls back to kana mode with warnings.
   */
  public analyze(text: string): UtterancePlan {
    const normalized = normalizeJapaneseText(text);
    const { tokens, warnings } = this.tokenizer.tokenize(normalized);
    return buildUtterancePlanFromTokens(
      text,
      normalized,
      tokens,
      warnings,
      this.voiceParams
    );
  }

  protected override resolveInputToPlan(
    input: string | UtterancePlan,
    params: VoiceParams
  ): UtterancePlan {
    if (typeof input === 'string') {
      const normalized = normalizeJapaneseText(input);
      const { tokens, warnings } = this.tokenizer.tokenize(normalized);
      return buildUtterancePlanFromTokens(
        input,
        normalized,
        tokens,
        warnings,
        params
      );
    }
    return this.recomputeProsody(input, params);
  }
}

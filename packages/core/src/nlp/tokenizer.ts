import { TokenizerBuilder, type IpadicFeatures } from '@patdx/kuromoji';
import type { DictState, PlanWarning } from '../types.js';
import type { MorphToken } from './accentEstimator.js';
import { hiraganaToKatakana } from './phonemeConverter.js';

const IPADIC_FILE_COUNT = 12;

const KANJI_REGEX = /[\u4E00-\u9FFF\u3400-\u4DBF]/;

/**
 * Standard Tokyo reading overrides for known IPADIC quirks (e.g. 端 -> ハジ in IPADIC).
 */
const READING_OVERRIDES: Record<string, string> = {
  端: 'ハシ',
};

/**
 * Checks if an ArrayBuffer starts with the gzip magic header (0x1f 0x8b).
 */
function isGzipBuffer(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 2) return false;
  const bytes = new Uint8Array(buf, 0, 2);
  return bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/**
 * Decompresses a gzipped ArrayBuffer using the browser/Node standard DecompressionStream API.
 */
async function gunzipArrayBuffer(buf: ArrayBuffer): Promise<ArrayBuffer> {
  if (!isGzipBuffer(buf)) {
    return buf;
  }
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream API is not available in this environment');
  }
  const ds = new DecompressionStream('gzip');
  const stream = new Blob([buf]).stream().pipeThrough(ds);
  return new Response(stream).arrayBuffer();
}

interface KuromojiTokenizerLike {
  tokenize(text: string): IpadicFeatures[];
}

/**
 * Browser-native Japanese morphological tokenizer using @patdx/kuromoji + IPADIC,
 * with a zero-crash kana fallback when the dictionary is not loaded.
 */
export class JapaneseTokenizer {
  private readonly dictPath?: string;
  private tokenizer: KuromojiTokenizerLike | null = null;
  private state: DictState = 'idle';
  private loadPromise: Promise<void> | null = null;

  constructor(dictPath?: string) {
    this.dictPath = dictPath;
  }

  public getState(): DictState {
    return this.state;
  }

  public isReady(): boolean {
    return this.state === 'ready' && this.tokenizer !== null;
  }

  public async load(onProgress?: (percent: number) => void): Promise<void> {
    if (this.state === 'ready' && this.tokenizer) {
      onProgress?.(100);
      return;
    }
    if (!this.dictPath) {
      // No dictPath provided: stay in idle/fallback mode without erroring
      onProgress?.(100);
      return;
    }
    if (this.loadPromise) {
      return this.loadPromise;
    }

    this.state = 'loading';
    onProgress?.(0);

    const baseUrl = this.dictPath.replace(/\/+$/, '');
    let loadedFiles = 0;

    this.loadPromise = (async () => {
      try {
        const builder = new TokenizerBuilder({
          loader: {
            loadArrayBuffer: async (filename: string) => {
              const url = `${baseUrl}/${filename}`;
              const res = await fetch(url);
              if (!res.ok) {
                throw new Error(`Failed to fetch dictionary file "${url}" (HTTP ${res.status})`);
              }
              const raw = await res.arrayBuffer();
              const decompressed = await gunzipArrayBuffer(raw);
              loadedFiles++;
              const pct = Math.min(99, Math.round((loadedFiles / IPADIC_FILE_COUNT) * 100));
              onProgress?.(pct);
              return decompressed;
            },
          },
        });

        this.tokenizer = await builder.build();
        this.state = 'ready';
        onProgress?.(100);
      } catch (err) {
        this.state = 'error';
        this.loadPromise = null;
        throw err;
      }
    })();

    return this.loadPromise;
  }

  /**
   * Tokenizes normalized Japanese text.
   * Falls back cleanly to kana-only parsing if IPADIC is not yet loaded or failed to load.
   */
  public tokenize(normalizedText: string): {
    tokens: MorphToken[];
    warnings: PlanWarning[];
  } {
    const warnings: PlanWarning[] = [];

    if (!this.tokenizer) {
      return this.fallbackTokenize(normalizedText, warnings);
    }

    const rawTokens = this.tokenizer.tokenize(normalizedText);
    const tokens: MorphToken[] = [];

    for (const raw of rawTokens) {
      let reading = READING_OVERRIDES[raw.surface_form] || raw.pronunciation || raw.reading || '';

      // Handle particle pronunciation (は -> ワ, へ -> エ, を -> オ)
      if (raw.pos === '助詞') {
        if (raw.surface_form === 'は') reading = 'ワ';
        else if (raw.surface_form === 'へ') reading = 'エ';
        else if (raw.surface_form === 'を') reading = 'オ';
      }

      if (!reading || reading === '*') {
        // If surface is already kana, convert directly
        const kataSurface = hiraganaToKatakana(raw.surface_form);
        if (/^[ァ-ヴーッン]+$/.test(kataSurface)) {
          reading = kataSurface;
        } else if (KANJI_REGEX.test(raw.surface_form)) {
          warnings.push({
            type: 'unknown_word',
            surface: raw.surface_form,
            message: `辞書に読みが登録されていない未知語です: "${raw.surface_form}"`,
          });
          reading = '';
        } else {
          reading = raw.surface_form;
        }
      }

      tokens.push({
        surface: raw.surface_form,
        pos: raw.pos,
        posDetail1: raw.pos_detail_1,
        conjugatedForm: raw.conjugated_form,
        basicForm: raw.basic_form,
        reading,
        isKnown: raw.word_type === 'KNOWN',
      });
    }

    return { tokens, warnings };
  }

  private fallbackTokenize(
    text: string,
    warnings: PlanWarning[]
  ): { tokens: MorphToken[]; warnings: PlanWarning[] } {
    if (KANJI_REGEX.test(text)) {
      warnings.push({
        type: 'dict_unavailable',
        surface: text,
        message: '形態素解析辞書が未ロードのため、かなフォールバックモードで解析しました（漢字はスキップされます）。',
      });
    }

    const parts = text.split(/([、。！？,!?\s]+)/).filter((s) => s.length > 0);
    const tokens: MorphToken[] = [];

    for (const part of parts) {
      if (/^[、。！？,!?\s]+$/.test(part)) {
        tokens.push({
          surface: part,
          pos: '記号',
          posDetail1: '読点',
          conjugatedForm: '*',
          basicForm: part,
          reading: '',
          isKnown: true,
        });
        continue;
      }

      const kata = hiraganaToKatakana(part).replace(/[^ァ-ヴーッン]/g, '');
      if (!kata) continue;

      tokens.push({
        surface: part,
        pos: '名詞',
        posDetail1: '一般',
        conjugatedForm: '*',
        basicForm: part,
        reading: kata,
        isKnown: false,
      });
    }

    return { tokens, warnings };
  }
}

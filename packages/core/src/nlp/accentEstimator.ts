import type { AccentPhrase, PlanWarning, UtterancePlan, VoiceParams } from '../types.js';
import accentDictData from './accentDict.json';
import {
  applyDevoicingRules,
  hiraganaToKatakana,
  readingToMoras,
  recomputeProsody,
} from './phonemeConverter.js';

export interface MorphToken {
  surface: string;
  pos: string;
  posDetail1: string;
  conjugatedForm: string;
  basicForm: string;
  reading: string;
  isKnown: boolean;
}

const WORD_ACCENTS: Record<string, number> = accentDictData.words;

function isPunctuationToken(token: MorphToken): boolean {
  return (
    token.pos === '記号' ||
    /^[、。！？,!?\s「」『』（）()・]+$/.test(token.surface)
  );
}

function isAttachedToken(token: MorphToken): boolean {
  return (
    token.pos === '助詞' ||
    token.pos === '助動詞' ||
    token.posDetail1 === '接尾' ||
    token.posDetail1 === '非自立'
  );
}

function lookupAccent(surface: string, readingHira: string, pos: string, moraCount: number): number {
  // 1. Direct dictionary lookup by surface form (distinguishes 橋=2 vs 端=0 vs 箸=1)
  if (surface in WORD_ACCENTS) {
    return WORD_ACCENTS[surface];
  }
  // 2. Lookup by reading (hiragana or katakana)
  if (readingHira in WORD_ACCENTS) {
    return WORD_ACCENTS[readingHira];
  }
  const readingKata = hiraganaToKatakana(readingHira);
  if (readingKata in WORD_ACCENTS) {
    return WORD_ACCENTS[readingKata];
  }

  // 3. Tokyo dialect heuristic rules for unregistered words
  if (moraCount <= 1) return 0;

  if (pos === '動詞') {
    // Verbs: typically -2 mora nucleus (nakadaka) or heiban
    return Math.max(1, moraCount - 1);
  }
  if (pos === '形容詞') {
    // i-adjectives: almost always -2 mora nucleus
    return Math.max(1, moraCount - 1);
  }
  if (pos === '副詞' || pos === '接続詞') {
    return 1;
  }
  // Nouns: short nouns often heiban (0), 4+ mora nouns default to -3 mora rule
  if (moraCount >= 4) {
    return Math.max(1, moraCount - 2);
  }
  return 0;
}

function katakanaToHiragana(str: string): string {
  return str.replace(/[\u30A1-\u30F6]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0x60)
  );
}

/**
 * Groups morphological tokens into AccentPhrases, estimates accent nuclei,
 * applies devoicing, and computes the full UtterancePlan.
 */
export function buildUtterancePlanFromTokens(
  originalText: string,
  normalizedText: string,
  tokens: MorphToken[],
  warnings: PlanWarning[],
  params: VoiceParams
): UtterancePlan {
  const isInterrogative = /[？?]\s*$/.test(originalText.trim());
  const phrases: AccentPhrase[] = [];

  let currentTokens: MorphToken[] = [];

  const flushPhrase = (pauseAfter: boolean, pauseDurationMs: number, questionMark: boolean) => {
    if (currentTokens.length === 0) {
      if (phrases.length > 0 && pauseAfter) {
        const prev = phrases[phrases.length - 1];
        prev.pauseAfter = true;
        prev.pauseDurationMs = Math.max(prev.pauseDurationMs, pauseDurationMs);
        if (questionMark) prev.isInterrogative = true;
      }
      return;
    }

    const surface = currentTokens.map((t) => t.surface).join('');
    const readingKata = currentTokens
      .map((t) => hiraganaToKatakana(t.reading))
      .join('')
      .replace(/[^ァ-ヴーッン]/g, '');

    if (!readingKata) {
      currentTokens = [];
      return;
    }

    const moras = readingToMoras(readingKata);
    if (moras.length === 0) {
      currentTokens = [];
      return;
    }

    // Estimate accent from the head content word (or full phrase if in dict)
    const fullHira = katakanaToHiragana(readingKata);
    let accent: number;
    if (surface in WORD_ACCENTS) {
      accent = WORD_ACCENTS[surface];
    } else if (fullHira in WORD_ACCENTS) {
      accent = WORD_ACCENTS[fullHira];
    } else {
      const head = currentTokens[0];
      const headReadingKata = hiraganaToKatakana(head.reading).replace(/[^ァ-ヴーッン]/g, '');
      const headMoras = readingToMoras(headReadingKata);
      const headHira = katakanaToHiragana(headReadingKata);
      accent = lookupAccent(head.surface, headHira, head.pos, headMoras.length);

      // Special case: if head is heiban (0) and followed by です/ます, place accent before す
      if (accent === 0 && currentTokens.length > 1) {
        const aux = currentTokens.find((t) => t.surface === 'です' || t.surface === 'ます');
        if (aux && moras.length >= 2) {
          // Keep heiban or gentle drop at aux depending on phrase length
          const auxIdx = currentTokens.indexOf(aux);
          const morasBeforeAux = readingToMoras(
            currentTokens
              .slice(0, auxIdx)
              .map((t) => hiraganaToKatakana(t.reading))
              .join('')
          ).length;
          if (aux.surface === 'ます') {
            accent = morasBeforeAux + 1;
          }
        }
      }
    }

    phrases.push({
      id: `phrase-${phrases.length}`,
      surface,
      reading: readingKata,
      accent: Math.min(accent, moras.length),
      moras,
      pauseAfter,
      pauseDurationMs,
      isInterrogative: questionMark,
    });

    currentTokens = [];
  };

  for (const token of tokens) {
    if (isPunctuationToken(token)) {
      const isSentenceEnd = /[。！？!?\n]/.test(token.surface);
      const isComma = /[、,]/.test(token.surface);
      const isQuestion = /[？?]/.test(token.surface);
      if (isSentenceEnd || isComma) {
        flushPhrase(true, isSentenceEnd ? 300 : 170, isQuestion);
      }
      continue;
    }

    // Start a new accent phrase when encountering a new content word after an existing phrase
    if (currentTokens.length > 0 && !isAttachedToken(token)) {
      // Merge consecutive nouns/prefixes only if the previous token was a prefix (接頭詞)
      const prev = currentTokens[currentTokens.length - 1];
      if (prev.pos !== '接頭詞') {
        flushPhrase(false, 120, false);
      }
    }

    currentTokens.push(token);
  }

  flushPhrase(false, 160, false);

  // Apply devoicing rules to all phrases
  for (let i = 0; i < phrases.length; i++) {
    applyDevoicingRules(phrases[i].moras, phrases[i].accent, i === phrases.length - 1);
  }

  if (phrases.length > 0 && isInterrogative) {
    phrases[phrases.length - 1].isInterrogative = true;
  }

  const basePlan: UtterancePlan = {
    text: originalText,
    normalizedText,
    accentPhrases: phrases,
    phonemes: [],
    f0Curve: [],
    totalDurationMs: 0,
    warnings,
    isInterrogative,
  };

  return recomputeProsody(basePlan, params);
}

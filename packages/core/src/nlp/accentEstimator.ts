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

const DEACCENTING_SUFFIXES = new Set(['的', '性', '化', '風', '語', '系', '型', '式', '用', '製', '産']);

function isCompoundNounMergeable(prev: MorphToken, next: MorphToken, currentTokens: MorphToken[]): boolean {
  if (prev.pos !== '名詞' || next.pos !== '名詞') return false;
  if (prev.posDetail1 === '代名詞' || next.posDetail1 === '代名詞') return false;
  if (prev.posDetail1 === '数' || next.posDetail1 === '数') return false;
  if (prev.posDetail1 === '非自立' || next.posDetail1 === '非自立') return false;
  // Do not merge if either token is an explicit homophone entry in accentDict (e.g. 橋/端/箸)
  if (prev.surface in WORD_ACCENTS && next.surface in WORD_ACCENTS) return false;
  const curMoras = readingToMoras(
    currentTokens.map((t) => hiraganaToKatakana(t.reading)).join('')
  ).length;
  const nextMoras = readingToMoras(hiraganaToKatakana(next.reading)).length;
  return curMoras + nextMoras <= 7;
}

function estimateCompoundNounAccent(tokens: MorphToken[]): number | null {
  const nouns = tokens.filter((t) => t.pos === '名詞' && t.posDetail1 !== '接尾');
  if (nouns.length < 2) return null;

  // Kubozono / McCawley Tokyo Japanese compound noun accent rule
  const lastNoun = nouns[nouns.length - 1];
  const n2Kata = hiraganaToKatakana(lastNoun.reading).replace(/[^ァ-ヴーッン]/g, '');
  const n2Moras = readingToMoras(n2Kata).length;
  const n2Hira = katakanaToHiragana(n2Kata);

  let n1Moras = 0;
  for (let i = 0; i < nouns.length - 1; i++) {
    n1Moras += readingToMoras(
      hiraganaToKatakana(nouns[i].reading).replace(/[^ァ-ヴーッン]/g, '')
    ).length;
  }
  if (n1Moras === 0 || n2Moras === 0) return null;

  if (DEACCENTING_SUFFIXES.has(lastNoun.surface)) {
    return 0;
  }
  if (n2Moras <= 2) {
    // Short N2 (1-2 moras): accent falls on final mora of N1
    return n1Moras;
  }
  // Long N2 (3+ moras): preserve N2 non-final accent, else place on first mora of N2
  const n2Acc = lookupAccent(lastNoun.surface, n2Hira, lastNoun.pos, n2Moras);
  if (n2Acc > 0 && n2Acc < n2Moras) {
    return n1Moras + n2Acc;
  }
  return n1Moras + 1;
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
      const compoundAcc = estimateCompoundNounAccent(currentTokens);
      if (compoundAcc !== null) {
        accent = compoundAcc;
      } else {
        const head = currentTokens[0];
        const headReadingKata = hiraganaToKatakana(head.reading).replace(/[^ァ-ヴーッン]/g, '');
        const headMoras = readingToMoras(headReadingKata);
        const headHira = katakanaToHiragana(headReadingKata);
        accent = lookupAccent(head.surface, headHira, head.pos, headMoras.length);
      }

      // Auxiliary & particle accent binding rules (ます/ました/ません/から/まで)
      if (accent === 0 && currentTokens.length > 1) {
        const auxIdx = currentTokens.findIndex(
          (t) =>
            t.surface === 'ます' ||
            t.surface === 'まし' ||
            t.surface === 'ませ' ||
            t.surface === 'から' ||
            t.surface === 'まで'
        );
        if (auxIdx > 0 && moras.length >= 2) {
          const morasBeforeAux = readingToMoras(
            currentTokens
              .slice(0, auxIdx)
              .map((t) => hiraganaToKatakana(t.reading))
              .join('')
          ).length;
          const auxSurf = currentTokens[auxIdx].surface;
          if (auxSurf === 'ます' || auxSurf === 'まし' || auxSurf === 'ませ') {
            accent = morasBeforeAux + 1;
          } else if (auxSurf === 'から' || auxSurf === 'まで') {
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
      // Merge prefixes (接頭詞) and compound nouns (複合名詞) into a single accent phrase
      const prev = currentTokens[currentTokens.length - 1];
      if (prev.pos !== '接頭詞' && !isCompoundNounMergeable(prev, token, currentTokens)) {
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

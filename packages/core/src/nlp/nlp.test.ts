import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { normalizeJapaneseText } from './normalizer.js';
import {
  readingToMoras,
  applyDevoicingRules,
  recomputeProsody,
  buildPlanFromKana,
} from './phonemeConverter.js';
import { buildUtterancePlanFromTokens } from './accentEstimator.js';
import { JapaneseTokenizer } from './tokenizer.js';
import { DEFAULT_VOICE_PARAMS } from '../audio/presets.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Japanese text normalizer', () => {
  it('expands numbers and Japanese counters accurately', () => {
    expect(normalizeJapaneseText('2027年')).toBe('にせんにじゅうななねん');
    expect(normalizeJapaneseText('1,500円')).toBe('せんごひゃくえん');
    expect(normalizeJapaneseText('3時15分')).toBe('さんじじゅうごふん');
    expect(normalizeJapaneseText('100%')).toBe('ひゃくぱーせんと');
    expect(normalizeJapaneseText('2027年1月1日')).toBe('にせんにじゅうななねんいちがつついたち');
  });

  it('normalizes full-width ASCII and English words / abbreviations', () => {
    expect(normalizeJapaneseText('Web AI API Morasynth')).toBe(
      'ウェブ エーアイ エーピーアイ モーラシンセ'
    );
    expect(normalizeJapaneseText('１００％')).toBe('ひゃくぱーせんと');
    expect(normalizeJapaneseText('XYZ')).toBe('エックスワイゼット');
  });
});

describe('Phoneme converter & devoicing rules', () => {
  it('handles yoon, sokuon, hatsuon, and long vowels', () => {
    const moras = readingToMoras('キャシュチョッンー');
    expect(moras.map((m) => m.text)).toEqual(['キャ', 'シュ', 'チョ', 'ッ', 'ン', 'ー']);
    expect(moras[0]).toMatchObject({ consonant: 'ky', vowel: 'a' });
    expect(moras[1]).toMatchObject({ consonant: 'sh', vowel: 'u' });
    expect(moras[2]).toMatchObject({ consonant: 'ch', vowel: 'o' });
    expect(moras[3]).toMatchObject({ vowel: 'q' });
    expect(moras[4]).toMatchObject({ vowel: 'N' });
    // ー extends previous vowel (from チョ -> o, since ッ and ン aren't vowels)
    expect(moras[5]).toMatchObject({ vowel: 'o' });
  });

  it('applies vowel devoicing to きた, です, ます and avoids consecutive devoicing', () => {
    const kita = readingToMoras('キタ');
    applyDevoicingRules(kita, 2, true);
    expect(kita[0].devoiced).toBe(true); // キ before タ
    expect(kita[1].devoiced).toBe(false);

    const desu = readingToMoras('デス');
    applyDevoicingRules(desu, 1, true);
    expect(desu[1].devoiced).toBe(true); // utterance-final ス in デス

    const masu = readingToMoras('マス');
    applyDevoicingRules(masu, 1, true);
    expect(masu[1].devoiced).toBe(true); // utterance-final ス in マス

    // Consecutive close vowels between voiceless consonants: avoid double devoicing
    const fukutsu = readingToMoras('フクツ');
    applyDevoicingRules(fukutsu, 0, true);
    expect(fukutsu[0].devoiced).toBe(true);
    expect(fukutsu[1].devoiced).toBe(false); // prevented consecutive devoicing
  });

  it('generates rising terminal F0 for interrogative utterances', () => {
    const plan = buildPlanFromKana('これはてすとですか？', DEFAULT_VOICE_PARAMS);
    expect(plan.isInterrogative).toBe(true);
    const vowelEvents = plan.phonemes.filter((p) => p.symbol !== 'sil' && p.symbol !== 'pau');
    const lastPhoneme = vowelEvents[vowelEvents.length - 1];
    expect(lastPhoneme.f0End).toBeGreaterThan(lastPhoneme.f0Start);
  });

  it('updates pitch pattern and F0 curve when accent nucleus is edited via recomputeProsody', () => {
    const plan = buildPlanFromKana('はし', DEFAULT_VOICE_PARAMS);
    plan.accentPhrases[0].accent = 1; // 箸 (H L)
    const p1 = recomputeProsody(plan, DEFAULT_VOICE_PARAMS);
    expect(p1.accentPhrases[0].moras.map((m) => m.pitchHigh)).toEqual([true, false]);
    expect(p1.accentPhrases[0].moras[0].f0Hz).toBeGreaterThan(p1.accentPhrases[0].moras[1].f0Hz);

    p1.accentPhrases[0].accent = 2; // 橋 (L H)
    const p2 = recomputeProsody(p1, DEFAULT_VOICE_PARAMS);
    expect(p2.accentPhrases[0].moras.map((m) => m.pitchHigh)).toEqual([false, true]);
    expect(p2.accentPhrases[0].moras[1].f0Hz).toBeGreaterThan(p2.accentPhrases[0].moras[0].f0Hz);
  });
});

describe('Tokenizer & real IPADIC end-to-end', () => {
  it('works in kana fallback mode when dictionary is not loaded', () => {
    const tokenizer = new JapaneseTokenizer();
    expect(tokenizer.getState()).toBe('idle');

    const { tokens, warnings } = tokenizer.tokenize('すもももももももものうち');
    expect(warnings.length).toBe(0);
    const plan = buildUtterancePlanFromTokens(
      'すもももももももものうち',
      'すもももももももものうち',
      tokens,
      warnings,
      DEFAULT_VOICE_PARAMS
    );
    expect(plan.accentPhrases.length).toBeGreaterThan(0);
    expect(plan.phonemes.length).toBeGreaterThan(10);

    // Kanji in fallback mode should warn without crashing
    const kanjiResult = tokenizer.tokenize('本日は晴天なり');
    expect(kanjiResult.warnings.some((w) => w.type === 'dict_unavailable')).toBe(true);
  });

  it('loads real IPADIC .dat.gz files and analyzes kanji + numbers + homophones', async () => {
    const dictDir = resolve(import.meta.dirname, '../../../../apps/studio/public/dict');

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const filename = url.split('/').pop()!;
        const buf = readFileSync(resolve(dictDir, filename));
        return new Response(buf, { status: 200 });
      })
    );

    const progressValues: number[] = [];
    const tokenizer = new JapaneseTokenizer('/dict/');
    await tokenizer.load((pct) => progressValues.push(pct));

    expect(tokenizer.getState()).toBe('ready');
    expect(progressValues[0]).toBe(0);
    expect(progressValues[progressValues.length - 1]).toBe(100);

    // 1. 本日は晴天なり。
    const norm1 = normalizeJapaneseText('本日は晴天なり。');
    const tok1 = tokenizer.tokenize(norm1);
    const plan1 = buildUtterancePlanFromTokens(
      '本日は晴天なり。',
      norm1,
      tok1.tokens,
      tok1.warnings,
      DEFAULT_VOICE_PARAMS
    );
    const fullReading1 = plan1.accentPhrases.map((p) => p.reading).join('');
    expect(fullReading1).toContain('ホンジツワ');
    expect(fullReading1).toContain('セイテン');

    // 2. 橋の端で箸を使う。 (homophone accent differentiation!)
    const norm2 = normalizeJapaneseText('橋の端で箸を使う。');
    const tok2 = tokenizer.tokenize(norm2);
    const plan2 = buildUtterancePlanFromTokens(
      '橋の端で箸を使う。',
      norm2,
      tok2.tokens,
      tok2.warnings,
      DEFAULT_VOICE_PARAMS
    );
    const hashiPhrases = plan2.accentPhrases.filter((p) => p.reading.startsWith('ハシ'));
    expect(hashiPhrases.length).toBe(3);
    expect(hashiPhrases[0].accent).toBe(2); // 橋
    expect(hashiPhrases[1].accent).toBe(0); // 端
    expect(hashiPhrases[2].accent).toBe(1); // 箸

    // 3. これはテストですか？ (interrogative + devoiced ス)
    const norm3 = normalizeJapaneseText('これはテストですか？');
    const tok3 = tokenizer.tokenize(norm3);
    const plan3 = buildUtterancePlanFromTokens(
      'これはテストですか？',
      norm3,
      tok3.tokens,
      tok3.warnings,
      DEFAULT_VOICE_PARAMS
    );
    expect(plan3.isInterrogative).toBe(true);
    const suMora = plan3.accentPhrases.flatMap((p) => p.moras).find((m) => m.text === 'ス' && m.devoiced);
    expect(suMora).toBeDefined();
  });
});

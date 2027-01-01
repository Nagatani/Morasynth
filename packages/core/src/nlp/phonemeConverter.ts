import type {
  AccentPhrase,
  ConsonantSymbol,
  F0Point,
  Mora,
  PhonemeEvent,
  PhonemeSymbol,
  UtterancePlan,
  VoiceParams,
  Vowel,
} from '../types.js';
import { DEFAULT_PHONEME_TABLE, isVowel } from '../audio/phonemeTable.js';

const VOICELESS_CONSONANTS = new Set<ConsonantSymbol>([
  'k',
  's',
  'sh',
  't',
  'ch',
  'ts',
  'h',
  'f',
  'p',
  'ky',
  'hy',
  'py',
]);

interface MoraMapping {
  consonant?: ConsonantSymbol;
  vowel: Vowel | 'N' | 'q';
}

const DIGRAPH_MAP: Record<string, MoraMapping> = {
  キャ: { consonant: 'ky', vowel: 'a' },
  キュ: { consonant: 'ky', vowel: 'u' },
  キョ: { consonant: 'ky', vowel: 'o' },
  シャ: { consonant: 'sh', vowel: 'a' },
  シュ: { consonant: 'sh', vowel: 'u' },
  シェ: { consonant: 'sh', vowel: 'e' },
  ショ: { consonant: 'sh', vowel: 'o' },
  チャ: { consonant: 'ch', vowel: 'a' },
  チュ: { consonant: 'ch', vowel: 'u' },
  チェ: { consonant: 'ch', vowel: 'e' },
  チョ: { consonant: 'ch', vowel: 'o' },
  ニャ: { consonant: 'ny', vowel: 'a' },
  ニュ: { consonant: 'ny', vowel: 'u' },
  ニョ: { consonant: 'ny', vowel: 'o' },
  ヒャ: { consonant: 'hy', vowel: 'a' },
  ヒュ: { consonant: 'hy', vowel: 'u' },
  ヒョ: { consonant: 'hy', vowel: 'o' },
  ミャ: { consonant: 'my', vowel: 'a' },
  ミュ: { consonant: 'my', vowel: 'u' },
  ミョ: { consonant: 'my', vowel: 'o' },
  リャ: { consonant: 'ry', vowel: 'a' },
  リュ: { consonant: 'ry', vowel: 'u' },
  リョ: { consonant: 'ry', vowel: 'o' },
  ギャ: { consonant: 'gy', vowel: 'a' },
  ギュ: { consonant: 'gy', vowel: 'u' },
  ギョ: { consonant: 'gy', vowel: 'o' },
  ジャ: { consonant: 'j', vowel: 'a' },
  ジュ: { consonant: 'j', vowel: 'u' },
  ジェ: { consonant: 'j', vowel: 'e' },
  ジョ: { consonant: 'j', vowel: 'o' },
  ヂャ: { consonant: 'j', vowel: 'a' },
  ヂュ: { consonant: 'j', vowel: 'u' },
  ヂョ: { consonant: 'j', vowel: 'o' },
  ビャ: { consonant: 'by', vowel: 'a' },
  ビュ: { consonant: 'by', vowel: 'u' },
  ビョ: { consonant: 'by', vowel: 'o' },
  ピャ: { consonant: 'py', vowel: 'a' },
  ピュ: { consonant: 'py', vowel: 'u' },
  ピョ: { consonant: 'py', vowel: 'o' },
  ファ: { consonant: 'f', vowel: 'a' },
  フィ: { consonant: 'f', vowel: 'i' },
  フェ: { consonant: 'f', vowel: 'e' },
  フォ: { consonant: 'f', vowel: 'o' },
  ティ: { consonant: 't', vowel: 'i' },
  ディ: { consonant: 'd', vowel: 'i' },
  トゥ: { consonant: 't', vowel: 'u' },
  ドゥ: { consonant: 'd', vowel: 'u' },
  ウィ: { consonant: 'w', vowel: 'i' },
  ウェ: { consonant: 'w', vowel: 'e' },
  ウォ: { consonant: 'w', vowel: 'o' },
  ヴァ: { consonant: 'v', vowel: 'a' },
  ヴィ: { consonant: 'v', vowel: 'i' },
  ヴェ: { consonant: 'v', vowel: 'e' },
  ヴォ: { consonant: 'v', vowel: 'o' },
  ツァ: { consonant: 'ts', vowel: 'a' },
  ツィ: { consonant: 'ts', vowel: 'i' },
  ツェ: { consonant: 'ts', vowel: 'e' },
  ツォ: { consonant: 'ts', vowel: 'o' },
};

const MONOGRAPH_MAP: Record<string, MoraMapping> = {
  ア: { vowel: 'a' },
  イ: { vowel: 'i' },
  ウ: { vowel: 'u' },
  エ: { vowel: 'e' },
  オ: { vowel: 'o' },
  ァ: { vowel: 'a' },
  ィ: { vowel: 'i' },
  ゥ: { vowel: 'u' },
  ェ: { vowel: 'e' },
  ォ: { vowel: 'o' },
  カ: { consonant: 'k', vowel: 'a' },
  キ: { consonant: 'k', vowel: 'i' },
  ク: { consonant: 'k', vowel: 'u' },
  ケ: { consonant: 'k', vowel: 'e' },
  コ: { consonant: 'k', vowel: 'o' },
  サ: { consonant: 's', vowel: 'a' },
  シ: { consonant: 'sh', vowel: 'i' },
  ス: { consonant: 's', vowel: 'u' },
  セ: { consonant: 's', vowel: 'e' },
  ソ: { consonant: 's', vowel: 'o' },
  タ: { consonant: 't', vowel: 'a' },
  チ: { consonant: 'ch', vowel: 'i' },
  ツ: { consonant: 'ts', vowel: 'u' },
  テ: { consonant: 't', vowel: 'e' },
  ト: { consonant: 't', vowel: 'o' },
  ナ: { consonant: 'n', vowel: 'a' },
  ニ: { consonant: 'n', vowel: 'i' },
  ヌ: { consonant: 'n', vowel: 'u' },
  ネ: { consonant: 'n', vowel: 'e' },
  ノ: { consonant: 'n', vowel: 'o' },
  ハ: { consonant: 'h', vowel: 'a' },
  ヒ: { consonant: 'h', vowel: 'i' },
  フ: { consonant: 'f', vowel: 'u' },
  ヘ: { consonant: 'h', vowel: 'e' },
  ホ: { consonant: 'h', vowel: 'o' },
  マ: { consonant: 'm', vowel: 'a' },
  ミ: { consonant: 'm', vowel: 'i' },
  ム: { consonant: 'm', vowel: 'u' },
  メ: { consonant: 'm', vowel: 'e' },
  モ: { consonant: 'm', vowel: 'o' },
  ヤ: { consonant: 'y', vowel: 'a' },
  ユ: { consonant: 'y', vowel: 'u' },
  ヨ: { consonant: 'y', vowel: 'o' },
  ャ: { consonant: 'y', vowel: 'a' },
  ュ: { consonant: 'y', vowel: 'u' },
  ョ: { consonant: 'y', vowel: 'o' },
  ラ: { consonant: 'r', vowel: 'a' },
  リ: { consonant: 'r', vowel: 'i' },
  ル: { consonant: 'r', vowel: 'u' },
  レ: { consonant: 'r', vowel: 'e' },
  ロ: { consonant: 'r', vowel: 'o' },
  ワ: { consonant: 'w', vowel: 'a' },
  ヰ: { vowel: 'i' },
  ヱ: { vowel: 'e' },
  ヲ: { vowel: 'o' },
  ン: { vowel: 'N' },
  ッ: { vowel: 'q' },
  ガ: { consonant: 'g', vowel: 'a' },
  ギ: { consonant: 'g', vowel: 'i' },
  グ: { consonant: 'g', vowel: 'u' },
  ゲ: { consonant: 'g', vowel: 'e' },
  ゴ: { consonant: 'g', vowel: 'o' },
  ザ: { consonant: 'z', vowel: 'a' },
  ジ: { consonant: 'j', vowel: 'i' },
  ズ: { consonant: 'z', vowel: 'u' },
  ゼ: { consonant: 'z', vowel: 'e' },
  ゾ: { consonant: 'z', vowel: 'o' },
  ダ: { consonant: 'd', vowel: 'a' },
  ヂ: { consonant: 'j', vowel: 'i' },
  ヅ: { consonant: 'z', vowel: 'u' },
  デ: { consonant: 'd', vowel: 'e' },
  ド: { consonant: 'd', vowel: 'o' },
  バ: { consonant: 'b', vowel: 'a' },
  ビ: { consonant: 'b', vowel: 'i' },
  ブ: { consonant: 'b', vowel: 'u' },
  ベ: { consonant: 'b', vowel: 'e' },
  ボ: { consonant: 'b', vowel: 'o' },
  パ: { consonant: 'p', vowel: 'a' },
  ピ: { consonant: 'p', vowel: 'i' },
  プ: { consonant: 'p', vowel: 'u' },
  ペ: { consonant: 'p', vowel: 'e' },
  ポ: { consonant: 'p', vowel: 'o' },
  ヴ: { consonant: 'v', vowel: 'u' },
};

/**
 * Converts Hiragana characters to Katakana.
 */
export function hiraganaToKatakana(text: string): string {
  return text.replace(/[\u3041-\u3096]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) + 0x60)
  );
}

/**
 * Splits a Katakana (or Hiragana) reading string into Mora structures (without timing/F0 yet).
 */
export function readingToMoras(reading: string): Mora[] {
  const kata = hiraganaToKatakana(reading);
  const moras: Mora[] = [];
  let prevVowel: Vowel = 'a';

  for (let i = 0; i < kata.length; i++) {
    const ch = kata[i];
    const next = kata[i + 1];

    // Check 2-character digraph (yoon, foreign kana)
    if (next && DIGRAPH_MAP[ch + next]) {
      const pair = ch + next;
      const map = DIGRAPH_MAP[pair];
      moras.push({
        text: pair,
        consonant: map.consonant,
        vowel: map.vowel,
        devoiced: false,
        pitchHigh: false,
        durationMs: 0,
        startTimeMs: 0,
        endTimeMs: 0,
        f0Hz: 0,
        phonemes: [],
      });
      if (isVowel(map.vowel)) prevVowel = map.vowel;
      i++;
      continue;
    }

    // Long vowel mark ー extends previous vowel
    if (ch === 'ー') {
      moras.push({
        text: 'ー',
        vowel: prevVowel,
        devoiced: false,
        pitchHigh: false,
        durationMs: 0,
        startTimeMs: 0,
        endTimeMs: 0,
        f0Hz: 0,
        phonemes: [],
      });
      continue;
    }

    const mono = MONOGRAPH_MAP[ch];
    if (mono) {
      moras.push({
        text: ch,
        consonant: mono.consonant,
        vowel: mono.vowel,
        devoiced: false,
        pitchHigh: false,
        durationMs: 0,
        startTimeMs: 0,
        endTimeMs: 0,
        f0Hz: 0,
        phonemes: [],
      });
      if (isVowel(mono.vowel)) prevVowel = mono.vowel;
    }
  }

  return moras;
}

/**
 * Applies standard Tokyo Japanese vowel devoicing rules (無声化) to an AccentPhrase's moras.
 */
export function applyDevoicingRules(
  moras: Mora[],
  accent: number,
  isLastPhrase: boolean
): void {
  let prevDevoiced = false;

  for (let i = 0; i < moras.length; i++) {
    const mora = moras[i];
    const moraPos = i + 1; // 1-indexed
    const isCloseVowel = mora.vowel === 'i' || mora.vowel === 'u';
    const hasVoicelessOnset = Boolean(mora.consonant && VOICELESS_CONSONANTS.has(mora.consonant));

    let shouldDevoice = false;

    if (isCloseVowel && hasVoicelessOnset && !prevDevoiced) {
      const next = moras[i + 1];
      const nextIsVoiceless = Boolean(next?.consonant && VOICELESS_CONSONANTS.has(next.consonant));

      // Rule 1: Close vowel (i/u) between two voiceless consonants (avoiding accented nucleus)
      if (nextIsVoiceless && moraPos !== accent) {
        shouldDevoice = true;
      }

      // Rule 2: Phrase-final / utterance-final です / ます (or ですか / ますか)
      if (
        mora.text === 'ス' &&
        i > 0 &&
        (moras[i - 1].text === 'デ' || moras[i - 1].text === 'マ') &&
        (i === moras.length - 1 || nextIsVoiceless)
      ) {
        shouldDevoice = true;
      }

      // Rule 3: Utterance-final close vowel after voiceless consonant when unaccented
      if (
        !shouldDevoice &&
        isLastPhrase &&
        i === moras.length - 1 &&
        moraPos !== accent &&
        (mora.text === 'ス' || mora.text === 'シ' || mora.text === 'ク')
      ) {
        shouldDevoice = true;
      }
    }

    mora.devoiced = shouldDevoice;
    prevDevoiced = shouldDevoice;
  }
}

/**
 * Determines whether each mora in an accent phrase is High (true) or Low (false)
 * according to Tokyo Japanese accent patterns (0 = heiban, 1 = atamadaka, k = nakadaka/odaka).
 */
export function computeMoraPitchPattern(moraCount: number, accent: number): boolean[] {
  const pattern: boolean[] = [];
  const clampedAccent = Math.max(0, Math.min(moraCount, Math.round(accent)));

  for (let i = 0; i < moraCount; i++) {
    const pos = i + 1;
    if (clampedAccent === 0) {
      // Heiban (flat): L H H H ...
      pattern.push(pos >= 2 || moraCount === 1);
    } else if (clampedAccent === 1) {
      // Atamadaka: H L L L ...
      pattern.push(pos === 1);
    } else {
      // Nakadaka / Odaka: L H ... H(k) L ...
      pattern.push(pos >= 2 && pos <= clampedAccent);
    }
  }
  return pattern;
}

const VOICED_OBSTRUENTS = new Set<ConsonantSymbol>([
  'b',
  'd',
  'g',
  'z',
  'j',
  'v',
  'gy',
  'by',
]);

export interface ProsodyOptions {
  /** Enable consonant-induced F0 microprosody & contextual duration modeling */
  microprosody?: boolean;
}

/**
 * Pure prosody & phoneme timeline recomputation helper.
 * Call after editing accent nucleus, reading, devoicing, pause, or interrogative flags.
 */
export function recomputeProsody(
  inputPlan: UtterancePlan,
  params: VoiceParams,
  options: ProsodyOptions = {}
): UtterancePlan {
  const enableMicroprosody = options.microprosody ?? true;
  const baseF0 = Math.max(60, Math.min(400, params.pitch));
  const intonationScale = Math.max(0, Math.min(1.5, params.intonation / 100));
  const pauseScale = Math.max(0.2, Math.min(3.0, params.pauseScale));

  const accentPhrases: AccentPhrase[] = inputPlan.accentPhrases.map((phrase, phraseIdx) => {
    const isLastPhrase = phraseIdx === inputPlan.accentPhrases.length - 1;
    const normalizedReading = hiraganaToKatakana(phrase.reading);
    const freshMoras = readingToMoras(normalizedReading);

    // Preserve user-edited devoicing flags when reading mora texts match
    const existingMatches =
      phrase.moras.length === freshMoras.length &&
      phrase.moras.every((m, idx) => m.text === freshMoras[idx].text);

    if (existingMatches) {
      for (let i = 0; i < freshMoras.length; i++) {
        freshMoras[i].devoiced = phrase.moras[i].devoiced;
      }
    } else {
      applyDevoicingRules(freshMoras, phrase.accent, isLastPhrase);
    }

    const clampedAccent = Math.max(0, Math.min(freshMoras.length, Math.round(phrase.accent)));
    const pitchPattern = computeMoraPitchPattern(freshMoras.length, clampedAccent);

    for (let i = 0; i < freshMoras.length; i++) {
      freshMoras[i].pitchHigh = pitchPattern[i];
    }

    return {
      ...phrase,
      reading: normalizedReading,
      accent: clampedAccent,
      moras: freshMoras,
    };
  });

  // Compute total mora count for phrase downdrift calculation
  const totalMoras = Math.max(
    1,
    accentPhrases.reduce((sum, p) => sum + p.moras.length, 0)
  );

  const allPhonemes: PhonemeEvent[] = [];
  const f0Curve: F0Point[] = [];
  let cursorMs = 0;
  let globalMoraIdx = 0;

  // Short leading silence
  const leadSil: PhonemeEvent = {
    symbol: 'sil',
    durationMs: 25,
    startTimeMs: 0,
    endTimeMs: 25,
    voiced: false,
    f0Start: baseF0,
    f0End: baseF0,
    phraseIndex: 0,
    moraIndex: -1,
  };
  allPhonemes.push(leadSil);
  cursorMs = 25;

  for (let pIdx = 0; pIdx < accentPhrases.length; pIdx++) {
    const phrase = accentPhrases[pIdx];
    const isLastPhrase = pIdx === accentPhrases.length - 1;
    const phraseIsQuestion = phrase.isInterrogative || (isLastPhrase && inputPlan.isInterrogative);

    // Slight phrase-level declination across multiple accent phrases
    const phraseBoost = pIdx === 0 ? 1.03 : Math.max(0.88, 1.0 - pIdx * 0.04);

    for (let mIdx = 0; mIdx < phrase.moras.length; mIdx++) {
      const mora = phrase.moras[mIdx];
      const progress = globalMoraIdx / Math.max(1, totalMoras - 1);
      // Gentle utterance downdrift (-12% from start to end, scaled by intonation)
      const downdrift = 1 - progress * 0.12 * intonationScale;

      // Accent H/L ratio: High = +14%, Low = -9%, post-nucleus drop = -15%
      const isAfterNucleus = phrase.accent > 0 && mIdx + 1 > phrase.accent;
      let accentMult = 1.0;
      if (mora.pitchHigh) {
        accentMult = 1.0 + 0.15 * intonationScale;
      } else if (isAfterNucleus) {
        accentMult = 1.0 - 0.16 * intonationScale;
      } else {
        accentMult = 1.0 - 0.08 * intonationScale;
      }

      const moraF0 = Math.max(55, Math.min(580, baseF0 * phraseBoost * downdrift * accentMult));
      const isUtteranceFinalMora = isLastPhrase && mIdx === phrase.moras.length - 1;

      let moraF0End = moraF0;
      if (isUtteranceFinalMora) {
        if (phraseIsQuestion) {
          // Interrogative rising intonation (+28% rise)
          moraF0End = Math.min(600, moraF0 * (1 + 0.30 * Math.max(0.4, intonationScale)));
        } else {
          // Declarative gentle terminal fall (-10%)
          moraF0End = Math.max(55, moraF0 * (1 - 0.10 * intonationScale));
        }
      } else if (phrase.accent > 0 && mIdx + 1 === phrase.accent) {
        // Begin downstep fall slightly at end of accented nucleus mora
        moraF0End = Math.max(55, moraF0 * (1 - 0.08 * intonationScale));
      }

      const moraStartMs = cursorMs;
      const moraPhonemes: PhonemeEvent[] = [];

      // Consonant phoneme (if present)
      if (mora.consonant) {
        const cSpec = DEFAULT_PHONEME_TABLE[mora.consonant];
        const cDur = cSpec.durationMs;
        const cEv: PhonemeEvent = {
          symbol: mora.consonant,
          durationMs: cDur,
          startTimeMs: cursorMs,
          endTimeMs: cursorMs + cDur,
          voiced: cSpec.voiced,
          f0Start: moraF0,
          f0End: moraF0,
          phraseIndex: pIdx,
          moraIndex: mIdx,
        };
        moraPhonemes.push(cEv);
        allPhonemes.push(cEv);
        cursorMs += cDur;
      }

      // Vowel / N / q phoneme
      if (mora.vowel) {
        const vSym: PhonemeSymbol = mora.vowel;
        const vSpec = DEFAULT_PHONEME_TABLE[vSym];
        let vDur = vSpec.durationMs;
        if (mora.devoiced) {
          vDur = Math.round(vDur * 0.65);
        } else if (mora.text === 'ー') {
          vDur = Math.round(vDur * 1.05);
        } else if (isUtteranceFinalMora) {
          vDur = Math.round(vDur * 1.25);
        }

        // Enhancement #4: Microprosody (consonant F0 perturbation + contextual duration)
        let vowelF0Start = moraF0;
        if (enableMicroprosody && !mora.devoiced) {
          if (mora.consonant && VOICELESS_CONSONANTS.has(mora.consonant)) {
            vowelF0Start = Math.min(600, moraF0 * (1 + 0.06 * Math.max(0.3, intonationScale)));
          } else if (mora.consonant && VOICED_OBSTRUENTS.has(mora.consonant)) {
            vowelF0Start = Math.max(55, moraF0 * (1 - 0.035 * Math.max(0.3, intonationScale)));
          }

          // Contextual duration modeling: intrinsic vowel length + phrase position + mora isochrony
          let durMult = 1.0;
          if (mIdx === 0 && phrase.moras.length > 2) durMult *= 0.93;
          if (!isUtteranceFinalMora && mIdx === phrase.moras.length - 1) durMult *= 1.12;
          if (vSym === 'i' || vSym === 'u') durMult *= 0.92;
          else if (vSym === 'a') durMult *= 1.06;
          // Mora isochrony compensatory shortening: longer consonant -> slightly shorter vowel
          if (!mora.consonant) {
            durMult *= 1.06;
          } else {
            const cDur = DEFAULT_PHONEME_TABLE[mora.consonant].durationMs;
            if (cDur >= 65) durMult *= 0.90;
            else if (cDur >= 48) durMult *= 0.95;
          }
          const nextMora = phrase.moras[mIdx + 1];
          if (nextMora && (nextMora.vowel === 'N' || (nextMora.consonant && VOICED_OBSTRUENTS.has(nextMora.consonant)))) {
            durMult *= 1.05;
          }
          vDur = Math.max(35, Math.round(vDur * durMult));
        }

        const vEv: PhonemeEvent = {
          symbol: vSym,
          durationMs: vDur,
          startTimeMs: cursorMs,
          endTimeMs: cursorMs + vDur,
          voiced: mora.devoiced ? false : vSpec.voiced,
          devoiced: mora.devoiced,
          f0Start: vowelF0Start,
          f0End: moraF0End,
          phraseIndex: pIdx,
          moraIndex: mIdx,
        };
        moraPhonemes.push(vEv);
        allPhonemes.push(vEv);
        cursorMs += vDur;
      }

      mora.startTimeMs = moraStartMs;
      mora.endTimeMs = cursorMs;
      mora.durationMs = cursorMs - moraStartMs;
      mora.f0Hz = Math.round(moraF0 * 10) / 10;
      mora.phonemes = moraPhonemes;

      f0Curve.push({ timeMs: moraStartMs, f0Hz: mora.f0Hz });
      f0Curve.push({ timeMs: cursorMs, f0Hz: Math.round(moraF0End * 10) / 10 });
      globalMoraIdx++;
    }

    // Inter-phrase pause if enabled
    if (phrase.pauseAfter && !isLastPhrase) {
      const pauseDur = Math.max(40, Math.round((phrase.pauseDurationMs || 180) * pauseScale));
      const pauseEv: PhonemeEvent = {
        symbol: 'pau',
        durationMs: pauseDur,
        startTimeMs: cursorMs,
        endTimeMs: cursorMs + pauseDur,
        voiced: false,
        f0Start: baseF0,
        f0End: baseF0,
        phraseIndex: pIdx,
        moraIndex: -1,
      };
      allPhonemes.push(pauseEv);
      cursorMs += pauseDur;
    }
  }

  // --- Continuous-Time Fujisaki F0 Model + Catathesis (Downstep) ---
  // ln F0(t) = ln Fb + sum Ap_i * Gp(t - T0_i) + sum Aa_j * [Ga(t - T1_j) - Ga(t - T2_j)]
  if (intonationScale > 0.01 && accentPhrases.length > 0) {
    const ALPHA = 2.6; // Phrase command natural angular frequency (s^-1)
    const BETA = 20.0; // Accent command natural angular frequency (s^-1)
    const GAMMA = 0.92;
    const lnFb = Math.log(Math.max(55, baseF0 * (1 - 0.14 * intonationScale)));

    const phraseCmds: Array<{ t0: number; ap: number }> = [];
    const accentCmds: Array<{ t1: number; t2: number; aa: number }> = [];
    const questionBoosts: Array<{ startSec: number; endSec: number; amp: number }> = [];

    let catathesisGain = 1.0;
    for (let pIdx = 0; pIdx < accentPhrases.length; pIdx++) {
      const phrase = accentPhrases[pIdx];
      if (phrase.moras.length === 0) continue;

      const pStartSec = phrase.moras[0].startTimeMs / 1000;
      const pEndSec = phrase.moras[phrase.moras.length - 1].endTimeMs / 1000;
      const prevPaused = pIdx === 0 || accentPhrases[pIdx - 1].pauseAfter;

      if (prevPaused) {
        catathesisGain = 1.0;
        const ap = (pIdx === 0 ? 0.30 : 0.24) * intonationScale;
        phraseCmds.push({ t0: Math.max(0, pStartSec - 0.12), ap });
      } else {
        // Minor phrase reset within breath group
        phraseCmds.push({ t0: Math.max(0, pStartSec - 0.08), ap: 0.11 * intonationScale * catathesisGain });
      }

      // Find contiguous high-pitch span [firstHigh .. lastHigh]
      let firstHigh = -1;
      let lastHigh = -1;
      for (let m = 0; m < phrase.moras.length; m++) {
        if (phrase.moras[m].pitchHigh) {
          if (firstHigh === -1) firstHigh = m;
          lastHigh = m;
        }
      }

      if (firstHigh !== -1 && lastHigh !== -1) {
        const t1 = Math.max(0, phrase.moras[firstHigh].startTimeMs / 1000 - 0.035);
        // For accented phrases, release accent command slightly before the end of nucleus mora
        const isAccented = phrase.accent > 0 && phrase.accent <= phrase.moras.length;
        const t2 = isAccented
          ? Math.max(t1 + 0.03, phrase.moras[lastHigh].endTimeMs / 1000 - 0.025)
          : pEndSec;
        const aa = (isAccented ? 0.27 : 0.20) * intonationScale * catathesisGain;
        accentCmds.push({ t1, t2, aa });
      }

      // Catathesis (Japanese downstep): accented phrase lowers pitch range of following phrases
      if (phrase.accent > 0) {
        catathesisGain = Math.max(0.54, catathesisGain * 0.74);
      }

      const isLastPhrase = pIdx === accentPhrases.length - 1;
      const isQ = phrase.isInterrogative || (isLastPhrase && inputPlan.isInterrogative);
      if (isQ) {
        const lastMora = phrase.moras[phrase.moras.length - 1];
        questionBoosts.push({
          startSec: lastMora.startTimeMs / 1000,
          endSec: Math.max(lastMora.startTimeMs / 1000 + 0.04, lastMora.endTimeMs / 1000),
          amp: 0.30 * Math.max(0.45, intonationScale),
        });
      }
    }

    const gp = (tau: number): number => (tau <= 0 ? 0 : ALPHA * ALPHA * tau * Math.exp(-ALPHA * tau));
    const ga = (tau: number): number =>
      tau <= 0 ? 0 : Math.min(GAMMA, 1 - (1 + BETA * tau) * Math.exp(-BETA * tau));

    const evalFujisakiHz = (timeMs: number): number => {
      const t = timeMs / 1000;
      let lnF0 = lnFb;
      for (const cmd of phraseCmds) {
        lnF0 += cmd.ap * gp(t - cmd.t0);
      }
      for (const cmd of accentCmds) {
        lnF0 += cmd.aa * (ga(t - cmd.t1) - ga(t - cmd.t2));
      }
      for (const qb of questionBoosts) {
        if (t > qb.startSec) {
          const u = Math.min(1, (t - qb.startSec) / (qb.endSec - qb.startSec));
          lnF0 += qb.amp * u * u;
        }
      }
      return Math.max(55, Math.min(580, Math.exp(lnF0)));
    };

    // Apply smooth Fujisaki F0 to every phoneme event (preserving vowel microprosody)
    for (const ev of allPhonemes) {
      if (ev.symbol === 'sil' || ev.symbol === 'pau') continue;
      let fStart = evalFujisakiHz(ev.startTimeMs);
      const fEnd = evalFujisakiHz(ev.endTimeMs);

      if (enableMicroprosody && !ev.devoiced && ev.moraIndex >= 0) {
        const mora = accentPhrases[ev.phraseIndex]?.moras[ev.moraIndex];
        if (mora && mora.vowel === ev.symbol && mora.consonant) {
          if (VOICELESS_CONSONANTS.has(mora.consonant)) {
            fStart = Math.min(600, fStart * (1 + 0.055 * Math.max(0.3, intonationScale)));
          } else if (VOICED_OBSTRUENTS.has(mora.consonant)) {
            fStart = Math.max(55, fStart * (1 - 0.032 * Math.max(0.3, intonationScale)));
          }
        }
      }

      ev.f0Start = Math.round(fStart * 10) / 10;
      ev.f0End = Math.round(fEnd * 10) / 10;
    }

    // Update mora center F0 and build smooth 20ms-sampled f0Curve
    for (const phrase of accentPhrases) {
      for (const mora of phrase.moras) {
        const midMs = (mora.startTimeMs + mora.endTimeMs) * 0.5;
        mora.f0Hz = Math.round(evalFujisakiHz(midMs) * 10) / 10;
      }
    }

    f0Curve.length = 0;
    const totalMs = Math.max(20, cursorMs);
    for (let tMs = 25; tMs <= totalMs; tMs += 20) {
      f0Curve.push({ timeMs: tMs, f0Hz: Math.round(evalFujisakiHz(tMs) * 10) / 10 });
    }
  }

  // Trailing short silence
  const trailSil: PhonemeEvent = {
    symbol: 'sil',
    durationMs: 35,
    startTimeMs: cursorMs,
    endTimeMs: cursorMs + 35,
    voiced: false,
    f0Start: baseF0,
    f0End: baseF0,
    phraseIndex: Math.max(0, accentPhrases.length - 1),
    moraIndex: -1,
  };
  allPhonemes.push(trailSil);
  cursorMs += 35;

  return {
    ...inputPlan,
    accentPhrases,
    phonemes: allPhonemes,
    f0Curve,
    totalDurationMs: cursorMs,
  };
}

/**
 * Lightweight kana-only UtterancePlan builder (zero kuromoji/NLP dictionary dependency).
 * Used by `morasynth/synth` and as fallback when IPADIC is unavailable.
 */
export function buildPlanFromKana(
  text: string,
  params: VoiceParams
): UtterancePlan {
  const trimmed = text.trim();
  const isInterrogative = /[？?]\s*$/.test(trimmed);

  // Split by punctuation or whitespace into simple phrases
  const rawChunks = trimmed.split(/([、。！？,!?\n]+)/).filter((s) => s.length > 0);
  const accentPhrases: AccentPhrase[] = [];

  for (let i = 0; i < rawChunks.length; i++) {
    const chunk = rawChunks[i];
    if (/^[、。！？,!?\n]+$/.test(chunk)) {
      if (accentPhrases.length > 0) {
        const last = accentPhrases[accentPhrases.length - 1];
        last.pauseAfter = true;
        last.pauseDurationMs = /[。！？!?\n]/.test(chunk) ? 280 : 160;
        if (/[？?]/.test(chunk)) last.isInterrogative = true;
      }
      continue;
    }

    const kata = hiraganaToKatakana(chunk).replace(/[^ァ-ヴーッン]/g, '');
    if (!kata) continue;

    const moras = readingToMoras(kata);
    if (moras.length === 0) continue;

    // Simple default accent: 0 (heiban) for short, -3 for longer
    const defaultAccent = moras.length >= 4 ? Math.max(1, moras.length - 3) : 0;
    accentPhrases.push({
      id: `phrase-${accentPhrases.length}`,
      surface: chunk.trim(),
      reading: kata,
      accent: defaultAccent,
      moras,
      pauseAfter: false,
      pauseDurationMs: 160,
      isInterrogative: false,
    });
  }

  if (accentPhrases.length > 0 && isInterrogative) {
    accentPhrases[accentPhrases.length - 1].isInterrogative = true;
  }

  const basePlan: UtterancePlan = {
    text,
    normalizedText: trimmed,
    accentPhrases,
    phonemes: [],
    f0Curve: [],
    totalDurationMs: 0,
    warnings: [],
    isInterrogative,
  };

  return recomputeProsody(basePlan, params);
}

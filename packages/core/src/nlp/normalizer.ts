/**
 * Japanese text normalizer:
 * - Full-width / half-width unification
 * - Number & counter reading expansion (年, 月, 日, 時, 分, 秒, 円, 人, 個, 本, 回, %, etc.)
 * - Common English word / abbreviation dictionary + alphabet fallback
 */

const ENGLISH_DICT: Record<string, string> = {
  morasynth: 'モーラシンセ',
  web: 'ウェブ',
  audio: 'オーディオ',
  api: 'エーピーアイ',
  ai: 'エーアイ',
  tts: 'ティーティーエス',
  wav: 'ワブ',
  studio: 'スタジオ',
  typescript: 'タイプスクリプト',
  javascript: 'ジャバスクリプト',
  js: 'ジェイエス',
  ts: 'ティーエス',
  html: 'エイチティーエムエル',
  css: 'シーエスエス',
  url: 'ユーアールエル',
  http: 'エイチティーティーピー',
  https: 'エイチティーティーピーエス',
  json: 'ジェイソン',
  ui: 'ユーアイ',
  ux: 'ユーエックス',
  os: 'オーエス',
  pc: 'ピーシー',
  cpu: 'シーピーユー',
  gpu: 'ジーピーユー',
  ram: 'ラム',
  usb: 'ユーエスビー',
  ok: 'オーケー',
  ng: 'エヌジー',
  wifi: 'ワイファイ',
  'wi-fi': 'ワイファイ',
  bluetooth: 'ブルートゥース',
  hello: 'ハロー',
  world: 'ワールド',
  test: 'テスト',
  voice: 'ボイス',
  synth: 'シンセ',
  formant: 'フォルマント',
  pitch: 'ピッチ',
  react: 'リアクト',
  vite: 'ヴィート',
  npm: 'エヌピーエム',
  github: 'ギットハブ',
  browser: 'ブラウザ',
  sound: 'サウンド',
  music: 'ミュージック',
  hz: 'ヘルツ',
  khz: 'キロヘルツ',
  db: 'デシベル',
  ms: 'ミリビョウ',
};

const ALPHABET_READING: Record<string, string> = {
  a: 'エー',
  b: 'ビー',
  c: 'シー',
  d: 'ディー',
  e: 'イー',
  f: 'エフ',
  g: 'ジー',
  h: 'エイチ',
  i: 'アイ',
  j: 'ジェー',
  k: 'ケー',
  l: 'エル',
  m: 'エム',
  n: 'エヌ',
  o: 'オー',
  p: 'ピー',
  q: 'キュー',
  r: 'アール',
  s: 'エス',
  t: 'ティー',
  u: 'ユー',
  v: 'ブイ',
  w: 'ダブリュー',
  x: 'エックス',
  y: 'ワイ',
  z: 'ゼット',
};

const DIGIT_READINGS = ['ぜろ', 'いち', 'に', 'さん', 'よん', 'ご', 'ろく', 'なな', 'はち', 'きゅう'];

const DAY_READINGS: Record<number, string> = {
  1: 'ついたち',
  2: 'ふつか',
  3: 'みっか',
  4: 'よっか',
  5: 'いつか',
  6: 'むいか',
  7: 'なのか',
  8: 'ようか',
  9: 'ここのか',
  10: 'とおか',
  14: 'じゅうよっか',
  20: 'はつか',
  24: 'にじゅうよっか',
};

const PERSON_READINGS: Record<number, string> = {
  1: 'ひとり',
  2: 'ふたり',
  4: 'よにん',
};

function intToJapanese(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '';
  const num = Math.floor(n);
  if (num === 0) return 'ぜろ';

  const readUnder10000 = (v: number): string => {
    let out = '';
    const th = Math.floor(v / 1000);
    const hu = Math.floor((v % 1000) / 100);
    const te = Math.floor((v % 100) / 10);
    const on = v % 10;

    if (th > 0) {
      if (th === 1) out += 'せん';
      else if (th === 3) out += 'さんぜん';
      else if (th === 8) out += 'はっせん';
      else out += DIGIT_READINGS[th] + 'せん';
    }
    if (hu > 0) {
      if (hu === 1) out += 'ひゃく';
      else if (hu === 3) out += 'さんびゃく';
      else if (hu === 6) out += 'ろっぴゃく';
      else if (hu === 8) out += 'はっぴゃく';
      else out += DIGIT_READINGS[hu] + 'ひゃく';
    }
    if (te > 0) {
      if (te === 1) out += 'じゅう';
      else out += DIGIT_READINGS[te] + 'じゅう';
    }
    if (on > 0) {
      out += DIGIT_READINGS[on];
    }
    return out;
  };

  let remaining = num;
  let result = '';
  const oku = Math.floor(remaining / 100_000_000);
  if (oku > 0) {
    result += readUnder10000(oku) + 'おく';
    remaining %= 100_000_000;
  }
  const man = Math.floor(remaining / 10_000);
  if (man > 0) {
    result += readUnder10000(man) + 'まん';
    remaining %= 10_000;
  }
  if (remaining > 0) {
    result += readUnder10000(remaining);
  }
  return result;
}

function readDecimal(numStr: string): string {
  const cleaned = numStr.replace(/,/g, '');
  if (cleaned.includes('.')) {
    const [intPart, decPart] = cleaned.split('.');
    const intVal = Number(intPart || '0');
    const decReading = decPart
      .split('')
      .map((d) => DIGIT_READINGS[Number(d)] ?? '')
      .join('');
    return `${intToJapanese(intVal)}てん${decReading}`;
  }
  return intToJapanese(Number(cleaned));
}

function readNumberWithCounter(numStr: string, counter: string): string {
  const cleaned = numStr.replace(/,/g, '');
  if (cleaned.includes('.')) {
    const base = readDecimal(cleaned);
    return base + readCounterSuffix(counter);
  }
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return numStr + counter;
  const lastDigit = n % 10;
  const prefix = n >= 10 ? intToJapanese(n - lastDigit) : '';

  switch (counter) {
    case '年':
      if (n === 4) return 'よねん';
      return intToJapanese(n) + 'ねん';
    case '月':
      if (n === 4) return 'しがつ';
      if (n === 7) return 'しちがつ';
      if (n === 9) return 'くがつ';
      return intToJapanese(n) + 'がつ';
    case '日':
      if (DAY_READINGS[n]) return DAY_READINGS[n];
      return intToJapanese(n) + 'にち';
    case '時':
      if (n === 4) return 'よじ';
      if (n === 7) return 'しちじ';
      if (n === 9) return 'くじ';
      if (n === 14) return 'じゅうよじ';
      if (n === 24) return 'にじゅうよじ';
      return intToJapanese(n) + 'じ';
    case '分': {
      if (lastDigit === 1) return prefix + 'いっぷん';
      if (lastDigit === 3) return prefix + 'さんぷん';
      if (lastDigit === 4) return prefix + 'よんぷん';
      if (lastDigit === 6) return prefix + 'ろっぷん';
      if (lastDigit === 8) return prefix + 'はっぷん';
      if (lastDigit === 0 && n > 0 && n % 100 !== 0) {
        return intToJapanese(n).replace(/じゅう$/, 'じゅっぷん');
      }
      return intToJapanese(n) + 'ふん';
    }
    case '秒':
      return intToJapanese(n) + 'びょう';
    case '円':
      return intToJapanese(n) + 'えん';
    case '人':
      if (PERSON_READINGS[n]) return PERSON_READINGS[n];
      return intToJapanese(n) + 'にん';
    case '個':
      if (lastDigit === 1) return prefix + 'いっこ';
      if (lastDigit === 6) return prefix + 'ろっこ';
      if (lastDigit === 8) return prefix + 'はっこ';
      if (n === 10) return 'じゅっこ';
      return intToJapanese(n) + 'こ';
    case '本':
      if (lastDigit === 1) return prefix + 'いっぽん';
      if (lastDigit === 3) return prefix + 'さんぼん';
      if (lastDigit === 6) return prefix + 'ろっぽん';
      if (lastDigit === 8) return prefix + 'はっぽん';
      if (n === 10) return 'じゅっぽん';
      return intToJapanese(n) + 'ほん';
    case '回':
      if (lastDigit === 1) return prefix + 'いっかい';
      if (lastDigit === 6) return prefix + 'ろっかい';
      if (lastDigit === 8) return prefix + 'はっかい';
      if (n === 10) return 'じゅっかい';
      return intToJapanese(n) + 'かい';
    case '階':
      if (lastDigit === 1) return prefix + 'いっかい';
      if (lastDigit === 3) return prefix + 'さんがい';
      if (lastDigit === 6) return prefix + 'ろっかい';
      if (lastDigit === 8) return prefix + 'はっかい';
      return intToJapanese(n) + 'かい';
    case '歳':
    case '才':
      if (n === 20) return 'はたち';
      if (lastDigit === 1) return prefix + 'いっさい';
      if (lastDigit === 8) return prefix + 'はっさい';
      if (n === 10) return 'じゅっさい';
      return intToJapanese(n) + 'さい';
    case '枚':
      return intToJapanese(n) + 'まい';
    case '台':
      return intToJapanese(n) + 'だい';
    case '件':
      if (lastDigit === 1) return prefix + 'いっけん';
      if (lastDigit === 6) return prefix + 'ろっけん';
      if (lastDigit === 8) return prefix + 'はっけん';
      return intToJapanese(n) + 'けん';
    case '度':
      return intToJapanese(n) + 'ど';
    case '番':
      return intToJapanese(n) + 'ばん';
    case '%':
    case '％':
      return intToJapanese(n) + 'ぱーせんと';
    case 'Hz':
      return intToJapanese(n) + 'へるつ';
    case 'ms':
      return intToJapanese(n) + 'みりびょう';
    default:
      return intToJapanese(n) + readCounterSuffix(counter);
  }
}

function readCounterSuffix(counter: string): string {
  const map: Record<string, string> = {
    年: 'ねん',
    月: 'がつ',
    日: 'にち',
    時: 'じ',
    分: 'ふん',
    秒: 'びょう',
    円: 'えん',
    人: 'にん',
    個: 'こ',
    本: 'ほん',
    回: 'かい',
    階: 'かい',
    歳: 'さい',
    才: 'さい',
    枚: 'まい',
    台: 'だい',
    件: 'けん',
    度: 'ど',
    番: 'ばん',
    '%': 'ぱーせんと',
    '％': 'ぱーせんと',
    Hz: 'へるつ',
    ms: 'みりびょう',
  };
  return map[counter] ?? counter;
}

/**
 * Converts full-width ASCII alphanumerics and selected symbols to half-width.
 */
function toHalfWidthAscii(text: string): string {
  return text.replace(/[！-～]/g, (ch) => {
    const code = ch.charCodeAt(0);
    // Keep Japanese punctuation like ！ ？ as-is for prosody detection
    if (ch === '！' || ch === '？') return ch;
    return String.fromCharCode(code - 0xfee0);
  });
}

function expandEnglishToken(token: string): string {
  const lower = token.toLowerCase();
  if (ENGLISH_DICT[lower]) {
    return ENGLISH_DICT[lower];
  }
  // Spell out unknown alphabetic sequences letter-by-letter
  return lower
    .split('')
    .map((ch) => ALPHABET_READING[ch] ?? '')
    .join('');
}

/**
 * Normalizes Japanese text for morphological analysis and speech synthesis.
 */
export function normalizeJapaneseText(input: string): string {
  if (!input) return '';

  let text = toHalfWidthAscii(input)
    .replace(/\r\n/g, '\n')
    .replace(/[　\t]+/g, ' ')
    .replace(/…+/g, '、')
    .replace(/\.{3,}/g, '、')
    .trim();

  // Expand negative numbers before counters or standalone
  text = text.replace(/(^|[\s、。([（])-(?=\d)/g, '$1まいなす');

  // Expand numbers + Japanese counters / units
  text = text.replace(
    /(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(年|月|日|時|分|秒|円|人|個|本|回|階|歳|才|枚|台|件|度|番|%|％|Hz|ms)/g,
    (_m, num: string, counter: string) => readNumberWithCounter(num, counter)
  );

  // Expand remaining standalone numbers
  text = text.replace(/\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?/g, (num) => readDecimal(num));

  // Expand English words and abbreviations (longest match / hyphenated tokens first)
  text = text.replace(/[A-Za-z]+(?:-[A-Za-z]+)*/g, (word) => expandEnglishToken(word));

  return text;
}

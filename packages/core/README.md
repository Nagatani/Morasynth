# morasynth

React や DOM に一切依存しない、**Web Audio API フォルマント合成**によるブラウザ完結型 日本語TTSライブラリです。

- **ESM:** `morasynth`（フル版）, `morasynth/synth`（NLP辞書なしの軽量版）
- **ブラウザ単体バンドル (UMD):** `dist/morasynth.umd.js`（グローバル名 `window.Morasynth`）
- **TypeScript 型定義:** `dist/index.d.ts`, `dist/synth.d.ts`

---

## インストール

```bash
npm install morasynth
```

---

## クイックスタート（フル版：漢字・数字対応）

```ts
import { Morasynth, VOICE_PRESETS } from 'morasynth';

const tts = new Morasynth({
  dictPath: '/dict/',           // IPADIC 辞書の配置URL（省略時はかなフォールバック）
  voice: VOICE_PRESETS.female,  // 初期声質プリセットまたは Partial<VoiceParams>
});

await tts.ready((progress) => {
  console.log(`Loading dict: ${progress}%`);
});

await tts.speak('本日は晴天なり。');
```

### 解析結果（`UtterancePlan`）の編集 ＆ WAV書き出し

```ts
const plan = tts.analyze('橋の端で箸を使う。');
plan.accentPhrases[0].accent = 2; // アクセント核を変更
const updated = tts.recomputeProsody(plan);

await tts.speakPlan(updated);
const wavBlob = await tts.synthesizeToWav(updated);
```

---

## 軽量版（`morasynth/synth`：形態素解析依存なし）

ひらがな・カタカナ文字列や外部で生成した `UtterancePlan` を直接合成する場合は、形態素解析コードを含まない `morasynth/synth` を利用できます。

```ts
import { MorasynthSynth, VOICE_PRESETS } from 'morasynth/synth';

const synth = new MorasynthSynth({ voice: VOICE_PRESETS.announcer });
await synth.speak('すもももももももものうち');
const wavBlob = await synth.synthesizeToWav('こんにちは');
```

---

## ブラウザ単体 `<script>` 読み込み（UMD）

```html
<script src="./dist/morasynth.umd.js"></script>
<script>
  const { Morasynth, VOICE_PRESETS } = window.Morasynth;
  const tts = new Morasynth({ dictPath: '/dict/', voice: VOICE_PRESETS.male });
  tts.ready().then(() => tts.speak('2027年1月1日、あけましておめでとうございます！'));
</script>
```

---

## 形態素解析辞書（IPADIC）の配置ガイド

漢字かな混じり文を解析するには、kuromoji 互換の IPADIC 辞書ファイル（12個の `.dat.gz` ファイル）を静的ファイルとして配信し、`new Morasynth({ dictPath: '/dict/' })` でURLを指定します。

1. `kuromoji` パッケージの `dict/*.dat.gz`（`base.dat.gz`, `check.dat.gz`, `tid.dat.gz`, `tid_pos.dat.gz`, `tid_map.dat.gz`, `cc.dat.gz`, `unk.dat.gz`, `unk_pos.dat.gz`, `unk_map.dat.gz`, `unk_char.dat.gz`, `unk_compat.dat.gz`, `unk_invoke.dat.gz`）を `public/dict/` などに配置します。
2. サーバーが `.dat.gz` をそのまま配信しても、`Content-Encoding: gzip` で透過展開して配信しても、`Morasynth` 側で自動判別してロードします。
3. 辞書ロード前・ロード失敗時でも、ひらがな・カタカナ入力はフォールバックパーサーでクラッシュせずに発声できます。

---

## 主要APIリファレンス

### ライフサイクル
- `ready(onProgress?: (percent: number) => void): Promise<void>`
- `resume(): Promise<void>`
- `dispose(): void`
- `getStatus(): { dictState: 'idle' | 'loading' | 'ready' | 'error'; playbackState: 'idle' | 'playing' | 'paused' }`

### 解析・プロソディ
- `analyze(text: string): UtterancePlan`
- `recomputeProsody(plan: UtterancePlan, overrides?: Partial<VoiceParams>): UtterancePlan`

### 再生・イベント
- `speak(text: string, overrides?: Partial<VoiceParams>): PlaybackHandle`
- `speakPlan(plan: UtterancePlan, overrides?: Partial<VoiceParams>): PlaybackHandle`
- `stop(): void`
- `on(event, listener)` / `off(event, listener)` — `'mora' | 'phoneme' | 'statechange' | 'end' | 'error'`

### リアルタイム母音テスト発声
- `startContinuousVowel(vowel: 'a' | 'i' | 'u' | 'e' | 'o', overrides?: Partial<VoiceParams>): void`
- `updateVoiceParams(params: Partial<VoiceParams>): void`
- `stopContinuousVowel(): void`

### オフラインレンダリング・ルーティング
- `synthesizeToBuffer(input: string | UtterancePlan, overrides?: Partial<VoiceParams>): Promise<AudioBuffer>`
- `synthesizeToWav(input: string | UtterancePlan, overrides?: Partial<VoiceParams>): Promise<Blob>`
- `getAnalyserNode(): AnalyserNode`
- `connect(destination: AudioNode): void`

### 声質・フォルマント・合成モード設定
- `VOICE_PRESETS`（`male`, `female`, `child`, `whisper`, `robot`, `deep`, `announcer`）
- `DEFAULT_PHONEME_TABLE`, `DEFAULT_VOWEL_FORMANTS`
- `setVoiceParams()`, `getVoiceParams()`, `setVowelFormants()`, `getVowelFormants()`, `resetVowelFormants()`
- `setSynthesisMode('formant' | 'articulatory')`, `getSynthesisMode()` — 標準の並列フォルマント合成と、`AudioWorklet` による Kelly-Lochbaum 声道物理モデル調音合成を動的に切り替え可能

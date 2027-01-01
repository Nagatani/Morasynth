# Morasynth

ブラウザ上で完結する、**Web Audio API フォルマント合成（ソース・フィルターモデル）**のみを用いた日本語テキスト読み上げ（TTS）ライブラリおよびスタジオWebアプリです。
外部TTS API、サーバーサイド処理、録音音声ファイル、Web Speech API（`speechSynthesis`）は一切使用しません。

## オンラインデモ（GitHub Pages）

- **Morasynth Studio:** https://nagatani.github.io/Morasynth/
  （`main` ブランチへの push 時に `.github/workflows/deploy-pages.yml` で IPADIC 辞書・UMD ライブラリ込みで自動ビルド・デプロイされます）
- **ライブラリ導入ガイド ＆ 単体動作サンプル:** https://nagatani.github.io/Morasynth/guide/
- **図解：はじめての音声合成（初心者向け理論ガイド）:** [docs/BEGINNERS_GUIDE_TO_SPEECH_SYNTHESIS.md](docs/BEGINNERS_GUIDE_TO_SPEECH_SYNTHESIS.md)
- **技術解説・DSP理論ドキュメント:** [docs/ARCHITECTURE_AND_DSP.md](docs/ARCHITECTURE_AND_DSP.md)
- **フォルマント合成 6項目アブレーション検証レポート:** [docs/FORMANT_ABLATION_STUDY.md](docs/FORMANT_ABLATION_STUDY.md)
- **フォルマント合成の根本問題と新パラダイム分析:** [docs/FORMANT_LIMITATIONS_AND_NEW_PARADIGMS.md](docs/FORMANT_LIMITATIONS_AND_NEW_PARADIGMS.md)

## リポジトリ構成

```text
morasynth/
├── package.json                 # npm workspaces ルート設定
├── scripts/
│   └── copy-dict.mjs            # IPADIC 辞書を apps/studio/public/dict/ へコピー
├── packages/
│   └── core/                    # 配布用JSライブラリ ("morasynth")
│       ├── dist/                # ESM (index.js, synth.js), UMD (morasynth.umd.js), 型定義 (.d.ts)
│       ├── README.md            # ライブラリAPIリファレンス・辞書配置ガイド
│       └── src/
│           ├── index.ts         # フル版エントリーポイント (NLP + 音声合成)
│           ├── synth.ts         # 軽量版エントリーポイント (NLPなし)
│           ├── types.ts         # 公開型定義
│           ├── nlp/             # 正規化・形態素解析・アクセント推定・音素化・無声化
│           └── audio/           # 5フォルマント合成エンジン・プリセット・WAVエンコーダ
├── apps/
│   └── studio/                  # Morasynth Studio (React + TypeScript + Vite + Letforge Minimal)
│       └── public/dict/         # ブラウザ配信用 IPADIC (.dat.gz)
└── examples/
    └── vanilla.html             # ビルド済み UMD 単体JSを素のHTML/JSで動かすサンプル
```

## セットアップ ＆ 起動手順

```bash
# 1. 依存パッケージをインストール
npm install

# 2. 形態素解析辞書（IPADIC）を apps/studio/public/dict/ に配置
npm run copy:dict

# 3. ライブラリ (morasynth) をビルド
npm run build:core

# 4. ユニットテストを実行
npm test

# 5. Morasynth Studio 開発サーバーを起動
npm run dev
```

### 素の HTML / JS サンプル（`examples/vanilla.html`）の動作確認

`npm run build:core` と `npm run copy:dict` を実行した状態で、リポジトリルートから任意の静的HTTPサーバーを起動して開きます：

```bash
npx serve .
# ブラウザで http://localhost:3000/examples/vanilla.html を開く
```

## 主な特徴

- **純粋な Web Audio API フォルマント合成:** 声門波 `PeriodicWave` + ホワイトノイズ音源を 5 バンド並列フォルマントフィルター（F1〜F5）＋子音摩擦／破裂モデル＋ `DynamicsCompressorNode` で合成。リアルタイム再生と `OfflineAudioContext` WAV 書き出しで完全に同一の音声を生成。
- **ブラウザ完結の日本語NLP:** 数字・助数詞展開（`2027年1月1日`, `1,500円`, `3時15分`, `100%` 等）、英単語カタカナ化、`@patdx/kuromoji` + `DecompressionStream` による IPADIC 形態素解析、アクセント核推定、母音無声化ルール（`です`, `ます`, `きた` 等）、辞書未ロード時のかなフォールバックを搭載。
- **Morasynth Studio:** `morasynth` の公開APIのみを用いて構築。アクセント核クリック編集、読み上書き、無声化トグル、7種プリセット、母音 F1〜F3 微調整、連続発声テストパッド、リアルタイム波形＆スペクトラムビジュアライザー、WAVダウンロードに対応。

## ライセンス

MIT

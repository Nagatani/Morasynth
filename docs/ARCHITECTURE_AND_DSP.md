# Morasynth 技術アーキテクチャ ＆ 音声合成アルゴリズム解説

本ドキュメントでは、**Morasynth** がブラウザ単体（外部 API・サーバー処理・録音音声ファイル・`speechSynthesis` 一切不使用）で日本語テキストから自然な音声波形を生成するための全パイプライン、採用している音声学・信号処理（DSP）の理論、7 つの合成エンジンの詳細、および Web Audio API 単体での到達限界を解説します。

---

## 1. 全体パイプライン

Morasynth は **日本語 NLP / プロソディ生成** と **Web Audio API 音響合成（7 エンジン＋共通ステレオポストチェーン）** の 2 段パイプラインで構成され、中間表現として JSON シリアライズ可能な `UtterancePlan` を採用しています。

```text
日本語テキスト（漢字・数字・英単語混じり）
  │
  ├─ 1. テキスト正規化 (normalizer.ts)
  │     全半角統一・数字＋助数詞の音便展開・英単語/略語カタカナ化
  │
  ├─ 2. 形態素解析 (tokenizer.ts)
  │     @patdx/kuromoji (IPADIC Double-Array Trie + Viterbi 探索)
  │     ※辞書未ロード時はかなフォールバックパーサーで無停止動作
  │
  ├─ 3. アクセント句生成・アクセント核推定 (accentEstimator.ts, accentDict.json)
  │     複合名詞結合（Kubozono/McCawley 則）・助動詞/助詞結合・東京方言アクセント規則・疑問文判定
  │
  ├─ 4. モーラ分解・音素化・無声化・連続時間 F0 生成 (phonemeConverter.ts)
  │     母音無声化 + モーラ等時性補償短縮 + 連続時間・藤崎 F0 モデル + Catathesis（ダウンステップ）
  │     → UtterancePlan
  │
  └─ 5. Web Audio API 音響合成エンジン（7 方式切替）
        ├─ [HNM（推奨）] 帯域制限 48 倍音加算＋WORLD 式 BAP 非周期ノイズ (hnmEngine.ts / Worklet)
        ├─ [Mode A] 真の 5 段全極カスケード＋LF 声門音源(2×OS)＋3 帯域ノイズ (allPoleEngine.ts / Worklet)
        ├─ [Mode B] Öhman 母音基底＋Stevens 音響ランドマーク重畳 (landmarkPlanner.ts → All-Pole)
        ├─ [Mode C] 軽量ゲート付き RNN 軌道制御 (ddspController.ts → All-Pole)
        ├─ [Mode D] 実測音声学 5 点非線形 CV テンプレート (cvTemplates.ts → All-Pole)
        ├─ [Articulatory] 22 段口腔＋12 段鼻腔 Kelly-Lochbaum 物理声道管 (articulatoryWorklet.ts)
        └─ [Formant] 標準 Web Audio BiquadFilterNode ハイブリッド Klatt 構成 (formantEngine.ts)
              │
              ▼
        6. 共通ステレオポストチェーン (postChain.ts)
           歯擦音ディエッサー (6.8 kHz) → 非対称ステレオ初期反射 Convolver (52ms) → ソフトニーコンプ
              │
              ├─ リアルタイム再生 (AudioContext → AnalyserNode → Destination)
              └─ オフライン WAV 書き出し (OfflineAudioContext で完全同一のポストチェーン適用)
```

---

## 2. 日本語 NLP ＆ プロソディ理論

### 2.1 形態素解析（ブラウザ完結 IPADIC）
- [tokenizer.ts](file:///d:/github/Morasynth/packages/core/src/nlp/tokenizer.ts) では `@patdx/kuromoji` を用い、`dictPath` から 12 個の IPADIC バイナリ（`.dat.gz`）を `fetch()` で取得します。
- 先頭 2 バイトが gzip マジックナンバー（`0x1f 0x8b`）の場合のみブラウザ標準の `DecompressionStream('gzip')` で展開するため、配信サーバーの `Content-Encoding` 設定に依存せず、Node.js ポリフィルも不要です。

### 2.2 アクセント句結合・複合名詞規則・アクセント核推定
[accentEstimator.ts](file:///d:/github/Morasynth/packages/core/src/nlp/accentEstimator.ts) では東京方言の規則に基づき、以下の 3 段階でアクセント句と核位置 $a \in \{0, 1, \dots, N\}$ を決定します：

1. **複合名詞結合 ＆ Kubozono / McCawley 規則:**
   - 連続する名詞（合計 7 モーラ以内）を 1 つのアクセント句に結合し、不自然なブツ切れを解消します。
   - 後部要素 $N_2$ が 1〜2 モーラの場合は前部要素 $N_1$ の最終拍に核を配置（例：`東京駅`）。ただし `的/性/化/風/語` 等の平板化接尾辞は平板（0 型）。
   - $N_2$ が 3 モーラ以上の場合は $N_2$ の非尾高核を保存し、平板・尾高なら $N_2$ の第 1 拍に核を置きます。
2. **助詞・助動詞のアクセント結合:**
   - 平板型語幹に `ます / まし / ませ / から / まで` が続く場合は、接続境界に応じた自然なアクセント核位置を自動設定します。
3. **モーラ高低パターン:**
   - 平板型（$a=0$）: `L H H H ...`、頭高型（$a=1$）: `H L L L ...`、中高・尾高型（$a \ge 2$）: `L H ... H(a) L ...`

### 2.3 連続時間・藤崎（Fujisaki）F0 モデル ＆ Catathesis（ダウンステップ）
[phonemeConverter.ts](file:///d:/github/Morasynth/packages/core/src/nlp/phonemeConverter.ts) では、折れ線近似ではなく **連続時間・藤崎モデル** により対数基本周波数 $\ln F_0(t)$ を生成します：

$$\ln F_0(t) = \ln F_b + \sum_i A_{p,i}\, G_p(t - T_{0,i}) + \sum_j A_{a,j}\,\Big[G_a(t - T_{1,j}) - G_a(t - T_{2,j})\Big]$$

- **フレーズ成分（2 次臨界減衰インパルス応答）:** $G_p(\tau) = \alpha^2 \tau e^{-\alpha \tau}\ (\alpha = 2.6\text{ s}^{-1})$。呼気段落の冒頭で自然に立ち上がり、文末へ指数関数的に緩やかに下降します。
- **アクセント成分（2 次臨界減衰ステップ応答）:** $G_a(\tau) = \min\big(0.92,\ 1 - (1 + \beta \tau)e^{-\beta \tau}\big)\ (\beta = 20\text{ s}^{-1})$。高拍区間の開始 $T_1$ から滑らかに上昇し、核直前 $T_2$ から滑らかに下降します。
- **Catathesis（ダウンステップ）:** 同一呼気段落内で起伏型（$a > 0$）のアクセント句が出現するたびに、後続アクセント句の指令振幅 $A_a$ に `0.74` を乗算（累積下降）し、ポーズでリセットします。
- **疑問文の文末上昇:** 疑問文フラグが立つ最終モーラに 2 次曲線の上昇成分を加算します。
- **マイクロプロソディ:** 無声子音直後の母音立ち上がりを $+5.5\%$、有声阻害音直後を $-3.2\%$ 摂動させます。

### 2.4 母音無声化・モーラ等時性・日本語異音規則
- **母音無声化（Vowel Devoicing）:** 無声子音に挟まれた狭母音（`i, u`）および文末・句末の「です」「ます」の `す` を自動無声化（核拍・連続無声化は回避）。
- **モーラ等時性の補償短縮:** 長い子音（`s, sh, ch, ts, k, t` 等）の後続母音を $-5\sim -10\%$ 短縮し、単独母音モーラを $+6\%$ 伸長することで、日本語特有の自然なリズムを再現します。
- **撥音 `N`（「ん」）の後続調音点同化:** 後続音素に応じて鼻腔零点周波数を自動切替します（両唇音前 `[m]` 950 Hz、歯茎音前 `[n]` 1350 Hz、軟口蓋音前 `[ŋ]` 1650 Hz、語末/母音前 `[ɴ]` 1100 Hz）。
- **`h` 行異音と `k/g` 母音依存バースト:** `ひ` → 硬口蓋摩擦音 `[ç]`（3200 Hz）、`ふ` → 両唇摩擦音 `[ɸ]`（1650 Hz）、`き/け` 系の破裂バースト（2850 Hz） vs `こ/く` 系（1550 Hz）を動的に切り替えます。
- **促音 `q`（「っ」）の摩擦音前延長:** 後続が摩擦音（`s, sh, f, h`）の場合は完全無音ではなく後半に弱い先行摩擦ノイズを滑らかに立ち上げます。

---

## 3. 最上位エンジン：HNM（帯域制限倍音加算＋WORLD 式 BAP 非周期ノイズ）

[hnmEngine.ts](file:///d:/github/Morasynth/packages/core/src/audio/hnmEngine.ts) は、Web Audio API 単体で到達しうる最高峰の明瞭度・滑らかさ・ゼロエイリアシングを実現する **HNM（Harmonic + Noise Model / WORLD ボコーダ合成部相当）** の `AudioWorklet` 実装です。

### 3.1 厳密な連続時間スペクトル包絡の倍音評価
ナイキスト未満の全倍音 $f_k = k f_0\ (k = 1 \dots 48)$ に対し、以下の 6 要素の積として倍音振幅 $A_k$ を直接評価します：

$$|H(f_k)| = |S_{\text{LF}}(f_k; R_d)| \cdot \left(\prod_{m=1}^{5} \frac{f_m^2}{\sqrt{(f_m^2 - f_k^2)^2 + (f_k \cdot \text{BW}_m)^2}}\right) \cdot |Z_{\text{nasal}}(f_k)| \cdot |Z_{\text{piriform}}(f_k)| \cdot |C_{\text{HPC}}(f_k)| \cdot \sqrt{1 - \text{BAP}(f_k)^2}$$

1. **LF 声門傾斜（$R_d \to T_a$ コーナー周波数）:** 声帯閉鎖の鋭さに連動した高域ロールオフ。
2. **5 フォルマント連続時間全極共振器:** IIR フィルターの双一次変換歪みや係数補間ノイズが原理的にゼロ。
3. **鼻音反フォルマント零点（950–1650 Hz）＋ 梨状陥凹ノッチ（~4.4 kHz × `formantShift`）:** 鼻腔吸収谷と喉頭梨状陥凹の反共振を再現し、金属臭を除去。
4. **高次極補正（HPC）:** F5 より上の切り捨て極を補う +2.5 dB 程度の自然な高域リフト。
5. **WORLD 式 Band Aperiodicity（BAP）:** 低域（< 1.8 kHz）は純粋倍音（高周期性）、高域（> 3.4 kHz）になるほど声門開大相に同期した息ノイズ比率を上げるシグモイド配分。

### 3.2 高速複素フェーザ漸化式・自然位相分散・ゼロコピー転送
- オーディオループ内で `Math.cos` を 48 回呼ぶ代わりに、基本波 $(\cos\theta, \sin\theta)$ のみ 1 回計算し、**複素フェーザ漸化式**（1 倍音あたり乗算 2 回＋加算 2 回）で全倍音を生成します。
- ゼロ位相加算特有のパルス列的な「ジリジリ感」を避けるため、事前計算した 2 次分散位相 $\phi_k = -0.38 k - 0.048 k^2$ を適用しています。
- 5ms フレーム列はフラットな **`Transferable Float32Array`**（19 float/frame）にパックして `postMessage` でゼロコピー転送します。

---

## 4. 真の全極カスケード ＋ 4 つの制御パラダイム（Mode A / B / C / D）

[allPoleEngine.ts](file:///d:/github/Morasynth/packages/core/src/audio/allPoleEngine.ts) を共通の 5 段全極 DSP バックエンドとし、制御軌道生成の異なる 4 方式を比較できます。

### 4.1 共通 DSP バックエンドの主要技術
- **真の Liljencrants–Fant（LF）声門波微分モデル（2× オーバーサンプリング）:** Fant (1995) の $R_d$ パラメータから指数リターン相時定数 $T_a$ を算出し、開大相〜閉鎖負ピーク〜指数回復相を $C^0$ 連続で生成。2× オーバーサンプリングにより高 F0（女性・子供）の折り返し雑音を排除し、従来の二重微分バグと F0 依存ゲイン差も完全解消しています。
- **3 帯域ピッチ同期非周期性:** 白色雑音を 1.6 kHz / 3.4 kHz で 3 分割し、低域は 6%・中域は 34%・高域は 100%（声門開大エンベロープで変調）として混合。
- **声門開大相 F1 帯域幅変調（声門下腔結合）:** 声門が開いている位相区間だけ F1 極半径をわずかに減衰させ、プラスチック管的な響きを和らげます。
- **梨状陥凹ノッチ（~4.4 kHz）＋ 高次極補正（HPC）＋ 1/f ピンク Jitter ＋ 周期同期 Shimmer ＋ 2 極 1 零子音シェイパー:** すべてのフィルター係数を **毎サンプル線形補間** することで 5ms フレーム境界のプチプチ音（ポップノイズ）を完全除去しています。

### 4.2 4 つの軌道制御パラダイム
- **Mode A (`allpole`):** 音素ターゲットの滑らかな全極カスケード遷移＋母音鼻音化ブリード。
- **Mode B (`landmark`, [landmarkPlanner.ts](file:///d:/github/Morasynth/packages/core/src/audio/landmarkPlanner.ts)):** Öhman の母音基底連続体（Vowel Continuum）の上に、Stevens の鋭い子音ランドマーク（10ms 破裂バースト＋22ms F1 カットバック、5ms 鼻音急開放、18ms ら行弾き音ディップ）を重畳。HNM の制御フロントエンドとしても使用。
- **Mode C (`ddsp`, [ddspController.ts](file:///d:/github/Morasynth/packages/core/src/audio/ddspController.ts)):** 16 次元文脈特徴を入力とする軽量ゲート付き RNN が、母音・有声子音の F1/F2/F3・BW・Oq・非周期性の調音結合デルタを連続予測。
- **Mode D (`template`, [cvTemplates.ts](file:///d:/github/Morasynth/packages/core/src/audio/cvTemplates.ts)):** 東京日本語の実測音声学に基づく 5 点非線形 CV 遷移テンプレートで F1/F2/F3 と非周期性曲線を駆動。

---

## 5. 物理調音合成（Kelly-Lochbaum）＆ 標準 Biquad フォルマント合成

- **Kelly-Lochbaum 調音合成（`articulatory`, [articulatoryTract.ts](file:///d:/github/Morasynth/packages/core/src/audio/articulatoryTract.ts), [articulatoryWorklet.ts](file:///d:/github/Morasynth/packages/core/src/audio/articulatoryWorklet.ts)）:**
  - 22 セクション口腔管＋12 セクション鼻腔管の 1 次元体積速度散乱モデル。
  - 軟口蓋 3 方向分岐を体積速度保存式（$u_J = \frac{2(R_{v-1} + L_v + L_{\text{nose},0})}{A_1 + A_2 + A_v}$）へ統一し、48 kHz 等の任意サンプルレートでも声道長が変化しないよう `tractStep = shift * (44100 / sampleRate)` で正規化しています。
- **標準 Biquad フォルマント合成（`formant`, [formantEngine.ts](file:///d:/github/Morasynth/packages/core/src/audio/formantEngine.ts)）:**
  - `AudioWorklet` を使わない純粋な Web Audio API ノードグラフ（直列＋並列ハイブリッド Klatt 80 構成）。Worklet 非対応環境での自動フォールバック先としても機能します。

---

## 6. 共通ステレオポストチェーン ＆ ライブ／WAV 完全一致

[postChain.ts](file:///d:/github/Morasynth/packages/core/src/audio/postChain.ts) により、全エンジン共通で以下の出力段を通過します：

1. **歯擦音ディエッサー:** 6.8 kHz（Q=1.8, -2.4 dB）の穏やかなピーキング減衰で `/s/` の耳障りな刺さりを緩和。
2. **非対称ステレオ初期反射（`ConvolverNode`）:** 録音ファイルを使わず数学的に生成した 52ms の左右非対称初期反射インパルス応答（空気吸収 LPF 付き）を Wet 12% でブレンドし、無響室的なドライ感を解消。
3. **ソフトニー・マスタリングコンプレッサー（`DynamicsCompressorNode`）:** Threshold -16 dB / Knee 18 dB / Ratio 3:1 で音量を整えクリップを防止。

リアルタイム再生（`AudioContext`）と WAV 書き出し（`OfflineAudioContext`）の双方で完全に同じ `createVocalPostChain()` を通るため、**ブラウザで聴こえる音とダウンロードした WAV ファイルの音質が 100% 一致**します。

---

## 7. 定量ベンチマーク比較（`node scripts/paradigm-comparison.mjs`）

標準テスト文「橋の端で箸を使う。」および 5 母音・鼻音におけるオフライン実測値（44.1 kHz）：

| 合成エンジン | RMS (dB) | F1-F2 コントラスト (dB) | 母音音量ムラ (dB) | 鼻音ノッチ谷 (dB) | 高域ノイズ比 (dB) | 生成時間 (ms) |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| **HNM: 帯域制限倍音加算＋BAP（推奨）** | **-14.1** | **8.4** | **1.03** | **-35.7** | **-43.3** | 78.7 |
| A: All-Pole + LF + 3-Band Noise | -11.4 | 5.2 | 1.80 | -31.4 | -54.0 | 79.3 |
| B: Vowel Continuum + Landmarks | -11.2 | 5.4 | 2.13 | -30.9 | -54.1 | 56.8 |
| C: Neural DDSP Controller | -11.3 | 6.5 | 2.09 | -30.3 | -48.2 | 38.8 |
| D: Phonetic CV Templates | -11.4 | 5.1 | 2.01 | -31.2 | -51.9 | 56.3 |
| Articulatory (Kelly-Lochbaum) | -19.8 | 4.4 | 1.72 | -25.4 | -27.9 | 110.4 |

---

## 8. Web Audio API 単体合成の到達限界と強み

Web Audio API（`AudioWorklet`）自体の DSP 計算能力は WORLD 級のボコーダ（HNM）をリアルタイム実行できるほど高く、**真の天井は Web Audio API の音生成能力ではなく、20〜30 次元の制御パラメータ時系列（調音結合・感情・話者性の微細な揺れ）をルールベースで記述する際の次元爆発**にあります。

- **純粋ルール／物理ベース（学習重み 0 KB）の到達点:** HNM ＋ LF 傾斜 ＋ BAP ＋ 連続時間藤崎 F0 ＋ Catathesis ＋ 複合語アクセント ＋ ステレオ初期反射の組み合わせにより、従来のフォルマント合成の「ブザー感・金属臭・プチプチノイズ・棒読み感」をほぼ一掃した実用的な合成音声に到達しています。
- **Morasynth ならではの強み:** 録音音声・外部 API・巨大モデル（数十〜数百 MB）を一切使わず、**バンドルわずか約 47 KB（gzip）** で動作し、ピッチ・声道長・フォルマント・無声化・アクセント核をミリ秒単位でリアルタイムに編集・可視化できる点に、ニューラル TTS にはない唯一無二の価値があります。

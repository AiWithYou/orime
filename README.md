# Orime — ComfyUI Canvas

Rustで動くローカル制作WebUI。ComfyUIを生成エンジンとして接続し、画像の生成・編集、作曲、日本語の読み上げとノード編集ができます。

## できること

- プロンプト、6種類の縦横比プリセット、シード、サンプラーを設定して生成。複数LoRAと出力拡大を新しいレシピに追加できます。
- 画像のドロップ・貼り付け、選択ブラシ、消しゴム、マスクの取り消し・やり直し、拡大しての移動、元画像の確認。
- ボタンひとつで実際のComfyUIノード画面へ切替。同じグラフを保持するため、追加したノードを簡易テンプレートで上書きしません。
- ノードの標準入力を簡易画面に取り出して操作。別ノードから制御される入力は個別にロックします。
- 生成結果の再編集、画像保存、workflow JSONの読込・書出し、レシピ変更前の下書き保存。
- 生成ステップのリアルタイム表示、ComfyUIの履歴と照合する生成履歴、指定した生成だけの停止。
- Unlimited-SVGでキャンバス画像をSVGに変換できます。履歴の画像からは「SVGに変換」で入力を引き継ぎ、生成後は背景を切り替えて確認し、SVGソースの表示・コピーやファイル保存ができます。
- 設定の「画像ツールのテンプレート」から、現在の画像で切り抜き・2倍超解像、SDXLの輪郭指定を開始できます。
- [ACE Music](https://acemusic.ai) V1 Flash で作曲、Irodori-TTS-v5-Small で日本語の読み上げができます。[入力例と試聴・保存の方法](#音楽と読み上げ)

## キャンバスの使い方

1. モデルを選び、プロンプトを入力します。画像サイズを変えると、中央の枠で生成時の縦横比を確認できます。`Ctrl+Enter` で生成します。
2. 画像を使わずに生成すると、結果が中央に表示されます。続けて生成しても、この画像は入力に使われません。「編集に使う」を押すと画像編集に移ります。手元の画像は「画像を開く」、ドロップ、`Ctrl+V` で読み込めます。
3. 編集中は結果が履歴に追加され、キャンバスの元画像とマスクはそのまま残ります。履歴の画像を開き、`←` / `→` で前後の結果を確認できます。`Esc` で閉じます。作業領域を広げたいときは履歴を折りたためます。

画像を開けなかった場合は、編集中の画像とマスクを保持します。標準のテキスト生成から画像を開いた場合は、生成に使ったグラフを下書きに保存して編集に移ります。

| 操作 | キー・マウス |
| --- | --- |
| 選択ブラシ・消しゴム | `B` / `E`。太さは `[` / `]` または画像下のバーで調整 |
| マスクを元に戻す・やり直す | `Ctrl+Z` / `Ctrl+Shift+Z` または `Ctrl+Y`。全消去も取り消せます |
| ポインター位置を中心に拡大・縮小 | `Ctrl+ホイール` |
| 拡大した画像を移動 | `H` で手のひらツールに切り替えてドラッグ、またはマウスの中ボタンでドラッグ |
| 画像全体を表示・等倍表示 | `F` でフィット、画像下の倍率をクリックすると100% |
| ワークフロー・下書きを保存 | `Ctrl+S`。生成画像の保存は履歴または結果のプレビューから |

文字入力中は文字のショートカットとマスクの取り消し・やり直しを無効にしています。設定・画像ツールは `Esc` または背景クリックで閉じられます。

画像ツールの必要ファイル：超解像は [RealESRGAN_x2plus.pth](https://github.com/xinntao/Real-ESRGAN/releases/tag/v0.2.1) を `models/upscale_models`、輪郭指定は [control-lora-canny-rank128.safetensors](https://huggingface.co/stabilityai/control-lora) を `models/controlnet` に置き、SDXL Baseを選びます。ノード画面で画像、切り抜き位置、強度、使用モデルを調整できます。MiniMax H3 Funの動画用ControlNetとP-H3の画像用VAEは互換ではありません。

ControlNet、プリプロセッサー、IPAdapter、領域指定などは、対応ノードを接続先のComfyUIに導入してノード画面から利用します。すべてのカスタムノードを同梱・動作保証するものではありません。専用画面を持つ拡張には個別の互換性確認が必要です。

「画像ツール」ではControlNet AuxとKJNodesの画像処理を簡易操作できます。既存のFaceDetailer・IPAdapter・Ultimate SD Upscaleなどは用途別に主要設定をまとめて表示できます。[対応範囲と導入方法](docs/custom-nodes.md)

## 起動

必要なもの: Rustのstable環境、対象モデルに対応したComfyUI、モデル本体。画面のビルド済みファイルは同梱しています。画面を変更する場合はNode.js 22.12以降とnpmも必要です。

1. ComfyUIを `127.0.0.1:8188` で起動します。画像生成の動作基準はComfyUI 0.48.0です。音声用の追加要件は[音楽と読み上げ](#音楽と読み上げ)を参照してください。
2. Windowsでは `start-orime.bat` を実行します。初回はRustのビルドを行います。PowerShellからは `./start-orime.ps1`、ブラウザーを開かず起動する場合は `./start-orime.ps1 -NoBrowser` を使えます。
3. `http://127.0.0.1:8199` を開き、「設定」でモデルファイルを選びます。

ComfyUIも同時に起動する場合は `settings.example.json` を `settings.local.json` にコピーし、`python` と `comfyDirectory` を設定してください。既存のComfyUIが応答する場合は重複起動しません。

手動起動:

```powershell
cargo run --release
```

接続先は `COMFY_URL`、画面のポートは `CANVAS_PORT` で変更できます。どちらもローカルPC専用です。Rustは画面配信と接続を担当し、画像生成はComfyUI/Pythonが担当します。Rust化によってモデルの必要VRAMが減るわけではありません。

### 生成速度・起動・メモリの設定

「設定」→「パフォーマンス」で変更できます。

**生成を高速化（EasyCache）** は、Anima Base v1とMOSS Imageの新規レシピで使えます。初期値はオフです。オンにすると、生成途中で変化の小さいステップの計算結果を再利用します。同じシードでも輪郭や質感が変わるため、構図を試すときに向いています。ComfyUIにEasyCacheノードが必要です。

この選択はレシピと一緒に保存されます。生成後に切り替えるには「新規レシピ」を選んでください。既存のワークフローには自動でノードを追加しません。

次の設定はこのインストールの `data/performance.json` に保存されます。

| 項目 | 初期値 | 使い分け |
|---|---|---|
| ComfyUIを先に起動 | オン | オフにすると、次回はローカルの画像を開いてマスクを塗るところまでComfyUIを起動せずに進められます。生成・ノード操作・画像入りの下書き保存・履歴画像の表示などで起動します。|
| ノード画面を先に読み込む | オン | オフにすると、次に画面を開いたときから最初の生成やノード操作まで読み込みを待ちます。編集中のグラフは閉じません。|
| モデル・ノード一覧の自動更新 | オン | オフでも接続時には一覧を取得します。ファイル追加後は「一覧を更新」で読み直せます。|
| 生成後にモデルを解放 | オフ | キャンバスの生成完了時にキューが空なら、モデルと処理結果のキャッシュを解放します。次の生成で読み込み直すため、続けて生成する場合はオフが適しています。|
| マスク履歴のメモリ上限 | 64 MiB | 取り消しとやり直しで共有します。上限を下げると古い操作から消えます。|

ComfyUIの起動とモデル解放は、Windowsのランチャーで専用のComfyUIを起動する場合に使えます。別に起動したComfyUIのモデルは自動解放しません。

起動を待っている間は「待機をやめる」または Esc で操作を取り消せます。ComfyUIの起動は続きますが、取り消した生成は実行されません。

## 音楽と読み上げ

「モデル」で選び、入力後に「生成する」または `Ctrl+Enter` を押します。画像から切り替えると、編集中の画像とマスクは下書きに保存されます。設定の「保存した下書き」から戻せます。

- **ACE Music V1 Flash** は「曲のイメージ」に `Soft piano, upright bass, quiet jazz trio, 90 BPM` のように曲調や楽器を書きます。歌詞は空欄でインスト曲になります。歌ものは `[Verse]` や `[Chorus]` に続けて歌詞を入力します。長さは上限で、曲が早く終わることがあります。「楽譜を生成」は初期値でオンです。オフにすると楽譜の生成時間を省けます。同じシードでも曲は変わります。
- **Irodori-TTS-v5-Small** は「読み上げる文章」に日本語を入力します。「声質」と「話し方」は任意です。例えば「明るく澄んだ女性の声」「少しゆっくり、楽しそうに」と分けて指定できます。長さは 0 秒で自動、指定時は最大 60 秒です。

生成した音声は中央のプレーヤーで試聴できます。履歴の「試聴」は画像の編集中でも使えます。保存アイコンで FLAC をダウンロードできます。ファイルは ComfyUI の出力フォルダーの `audio/` に残ります。生成に失敗した場合は履歴の「失敗の詳細」を開いてください。

ACE Music V1 Flash のモデルには[コミュニティライセンス](https://huggingface.co/ACE-Music/ACE-Music-V1-Flash/blob/main/LICENSE)が適用されます。第3条により、外部に提供するアプリでは作曲・再生画面と主な配布ページに [ACE Music](https://acemusic.ai) へのリンクが必要です。生成した曲ごとにリンクを付ける必要はありません。

### 必要なノードとファイル

- **ACE Music** は [ACE Music Flash 対応の ComfyUI](https://github.com/Comfy-Org/ComfyUI/blob/6fe8a34635f29664a0e2b12cc135c4426fe24dda/comfy_extras/nodes_ace.py) が必要です。v0.48.0 リリース時点の標準ノードには含まれません。ComfyUI 本体と依存パッケージを更新し、[Comfy-Org 配布のチェックポイント](https://huggingface.co/Comfy-Org/ACE-Music-V1-Flash/tree/main/checkpoints) `ace_music_v1_flash_int8_convrot.safetensors`（約 6.9 GB）を `models/checkpoints/` に置きます。
- **Irodori** は [ComfyUI-IrodoriTTS](https://github.com/hybskgks28275/ComfyUI-IrodoriTTS) の v5 対応版とその依存パッケージが必要です。ComfyUI が使う Python 環境で導入してください。「不足ファイルを取得」をオンにして生成すると、拡張が [v5-Small 本体とトークナイザー](https://huggingface.co/Aratako/Irodori-TTS-v5-Small) と [音声コーデック](https://huggingface.co/Aratako/Semantic-DACVAE-Japanese-32dim)（計約 5.2 GB）を取得します。手動配置では `models/irodori_tts/Irodori-TTS-v5-Small/` に `model.safetensors` と `tokenizer/`、`models/irodori_tts/Semantic-DACVAE-Japanese-32dim/` に `weights.pth` を置きます。

導入後は ComfyUI を再起動して Orime を再読み込みしてください。モデルは同梱していません。Irodori の標準レシピは生成後に音声モデルを解放します。拡張に任意の SilentCipher を導入している場合、透かし用の重みは「不足ファイルを取得」とは別に初回取得されます。

## 画像モデルと編集方式

| モデル | 生成 | 画像を使う編集 | 塗った範囲だけの編集 |
| --- | --- | --- | --- |
| SDXL | 対応 | img2img | ノイズマスク＋元画像への合成 |
| Ideogram 4.6 | 対応（Magic Promptは任意） | 指示と複数参照画像で編集 | Snapbackと指定範囲の合成 |
| Anima Base v1 | 対応 | マスク編集 | LLLite用パッチが必要 |
| Anima Preview | 対応 | 非対応 | 非対応 |
| MiniMax H3 Image | 対応 | 指示による画像編集 | 全体生成後に指定範囲だけ合成 |
| MOSS Image | 対応 | 専用編集LoRAが必要 | 全体生成後に指定範囲だけ合成 |
| Unlimited-SVG | 画像必須 | 画像全体をSVGに変換 | 非対応 |

ComfyUI-UnlimitedSVGのNynxz版またはjtydhr88版を導入し、対応する重みを `models/text_encoders` に配置します。[導入方法](docs/custom-nodes.md#unlimited-svg)

Unlimited-SVGは、ロゴやアイコン、構成図のように輪郭や文字が明確な画像では `温度 0` で安定したSVGを生成できます（図解のテキストは編集可能な `<text>` 要素として出力される場合があります）。正方形以外の画像を入力する場合は、「詳細設定」の「元比率にトリミング」を有効にすると元の縦横比に合わせた枠（`viewBox`）で出力できます。一方、写真や余白の多い繊細な線画では、`温度 0` で反復ループに入ってトークン上限に達したり（自動クローズで途中まで保存）、高めの温度（`0.6` など）で有効なSVGを抽出できずにエラーになったりする場合があります。画像に応じて `温度`（例: `0.2〜0.3`）や `最大トークン数` を調整してください。

Ideogram 4.6/H3/MOSSの範囲指定は、モデルへのネイティブなマスク入力ではありません。元画像と生成結果を合成し、範囲外の画素を保持します。マスクを使う場合、最終出力は元画像と同じ寸法です。

モデルファイルはComfyUI対応形式が必要です。同じモデル名でも別アプリ専用の量子化ファイルは読み込めない場合があります。詳細は [モデル別仕様](docs/model-adapters.md) を参照してください。モデルは同梱せず、個別の配布元の利用条件が適用されます。

### Ideogram 4.6 の必要ファイルと VRAM 16GB / 24GB の目安

| 配置先（ComfyUIの `models/` 以下） | 24GB の構成例 | 16GB の構成例 |
| --- | --- | --- |
| `diffusion_models/` | `ideogram_4.6_int8_convrot.safetensors` | 同左 |
| `text_encoders/` | `qwen3vl_8b_int8_convrot.safetensors` | `qwen3vl_8b_w4a8.safetensors`。設定で配置を `cpu` にするとVRAMを節約できます |
| `vae/` | `flux2-vae.safetensors`（標準版） | 同左 |
| `loras/`（任意） | `qwen3vl_8b_ideogram_4.6_magic_prompt_lora_bf16.safetensors` | 同左 |

モデルの自動選択は24GB向けの `int8_convrot` を優先します。16GB環境で両方導入している場合は、「設定」でテキストエンコーダーに `qwen3vl_8b_w4a8.safetensors` を選び、必要に応じて配置を `cpu` に切り替えてください。

Hugging Faceでモデルの利用条件に同意してからダウンロードしてください。Ideogram 4.6の重みは非商用利用と、関連会社を含む年間売上が100万米ドル未満などの条件を満たす商用利用に対応します。商用API・ホスティングには別契約が必要です。[Ideogram本体・LoRA](https://huggingface.co/ideogram-ai/Ideogram-4.6-dev-Comfy) · [利用条件](https://huggingface.co/ideogram-ai/Ideogram-4.6-dev) · [Qwen3-VL](https://huggingface.co/Comfy-Org/Qwen3-VL) · [FLUX.2 VAE](https://huggingface.co/Comfy-Org/flux2-dev)

Magic Promptは入力文を自動で展開します。編集元をキャンバスに置き、「参照画像を追加」で構図や素材の見本を渡せます。自動サイズは編集元に追従し、手動サイズでは1MP・2MPの比率プリセットを選べます。Snapbackは元画像で変化の小さい画素を復元します。画像全体の微妙な色調変更を残したいときはオフにしてください。標準のテキスト生成結果で「編集に使う」を押すと、元のグラフを下書きに保存して編集へ進みます。

### INT8・量子化モデル

生成モデル・テキストエンコーダー・VAEは別々に選択できます。分離型モデルの読み込み精度はComfyUIの `default` を使い、UIからFP16へ強制変換しません。ComfyUI対応のINT8、W4A8、FP8などは、重みの形式と接続先の対応状況に従って読み込みます。量子化名だけで互換性を判定しません。

GGUFなど専用ローダーが必要な形式は、対応カスタムノードを導入し、ノード画面でそのローダーを使用してください。標準レシピのUNETLoaderをGGUFローダーへ自動置換する機能はありません。MiniMax H3欄では互換のP-H3量子化構成も選択できます。フル精度・最大サイズのモデルを使う必要はありません。

Anima 3.8B派生版は標準Animaと異なる構成です。専用ノード・追加エンコーダーが必要なため、通常のAnima欄ではなく、配布元のワークフローをノード画面で使ってください。[3.8B配布元の説明](https://huggingface.co/lylogummy/Anima-3.8B)

## 保存と制限

`data/` に下書きと生成ジョブの参照を保存します。生成画像と入力画像は接続先ComfyUIの保存先に置かれます。workflow JSONだけでは画像・モデル本体は移動しません。

保存は未生成のプロンプト・画像・マスクも含みます。生成用グラフがある場合は標準workflow JSON、まだ作成していない場合や新しいマスク処理が必要な場合はCanvas下書きJSONとして書き出します。どちらも「設定」から開けます。既存ノードに新しい画像・マスク処理を追加する場合は「新規レシピ」を選びます。PreviewImageの一時出力は表示できますが、残す画像はダウンロードしてください。

開発初期版です。任意のノード構成を自動的に簡易設定へ逆変換する機能、画像レイヤー管理、テキスト描画、キャンバス上のドラッグによる切り抜き、複数人利用は未実装です。切り抜きはノードのImageCropから利用できます。キャンバス編集画像は21MPまでです。マスク履歴は筆が通った範囲を区画ごとに記録し、最大12操作まで戻せます。1操作だけでメモリ上限を超えるときも直近の1操作を残します。

## 終了

`stop-orime.bat` をダブルクリックするか、`./stop-orime.ps1` を実行すると、このフォルダーの起動スクリプトが起動したOrimeとComfyUIを終了します。生成中の処理も停止するため、必要な結果は先に保存してください。ブラウザーのタブは自動で閉じません。

画面右上の「終了」は、その画面のOrimeと、その起動時に立ち上げた専用ComfyUIを停止します。同じフォルダーで別ポートのOrimeを使っている場合も、画面ごとに終了できます。手動起動したOrimeは自分自身だけを終了します。終了後はタブを閉じてください。停止に失敗した場合は画面から再試行できます。

ランチャーは起動ごとにPID・開始時刻・実行ファイルを `.run/` に記録し、終了時に照合します。既存のComfyUIを借りた場合は、そのComfyUIを引き続き使えます。起動途中でエラーになった場合は、その起動で作成したプロセスを片付けます。日本語を含むフォルダー名にも対応しています。

## 開発と確認

```powershell
npm ci
npm test
powershell.exe -NoProfile -File tests/process-lifecycle.ps1
npm run build
cargo fmt --check
cargo test
cargo clippy --all-targets -- -D warnings
```

ノード連携と保存の仕様は [Runtime contract](docs/runtime.md) に記載しています。

## ライセンス

Orimeは[MITライセンス](LICENSE)で公開しています。同梱フロントエンドの依存ライブラリの表記は[Third-party notices](THIRD_PARTY_NOTICES.md)を参照してください。ComfyUI・カスタムノード・モデルには、それぞれの配布元のライセンスが適用されます。

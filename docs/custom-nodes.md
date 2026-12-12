# カスタムノードの簡易操作

ノード画面で拡張が読み込む相対URLのリソースも、接続先ComfyUIから取得します。

カスタムグラフでは標準レシピのモデル選択を隠し、そのグラフの設定だけを表示します。標準レシピへ戻るには「新規レシピ」を使います。

履歴の画像をクリックすると、現在の画像やマスクを変えずに拡大表示します。矢印ボタンか左右キーで履歴の順に画像を切り替え、Escで閉じます。「編集に使う」で表示中の画像を編集元にします。「SVGに変換」では現在の作業を下書きに保存し、選んだ結果を新しいレシピの入力にします。ツールバーの「マスクを隠す」は表示だけの切り替えで、描き始めるとマスク表示に戻ります。

ヘッダーの「画像ツール」から、現在の画像を使って輪郭・線画・深度・ポーズ抽出、画像サイズ変更、余白追加を行えます。処理条件を指定して「キャンバスで開く」を押し、「生成する」で実行します。現在の作業は下書きに残ります。生成モデルの種類に依存しない画像処理なので、量子化モデルで作った画像にも使えます。

接続先のComfyUIが公開する入力仕様から設定欄を作ります。未導入のノードは実行できず、配布元へのリンクを表示します。「接続を更新」で導入後の一覧を取得できます。モデルを使用するプリプロセッサーは、初回実行時に拡張自身が追加モデルをダウンロードする場合があります。深度抽出は小型のViT-Sを初期選択します。

処理の準備中は条件を固定します。接続先の入力・出力仕様が変わり、そのまま接続できない場合は元の作業を切り替えずエラーを表示します。マスク処理の出力は白黒のマスク画像です。

| 拡張 | 簡易画面で扱う用途 | 配布元 |
| --- | --- | --- |
| ControlNet Auxiliary Preprocessors | Canny輪郭、線画、Depth Anything V2、DWPose | [公式](https://github.com/Fannovel16/comfyui_controlnet_aux) |
| KJNodes | リサイズ、余白追加、マスクの拡張・ぼかし | [公式](https://github.com/kijai/ComfyUI-KJNodes) |
| Impact Pack | ワークフロー内のFaceDetailerの主要設定 | [公式](https://github.com/ltdrdata/ComfyUI-Impact-Pack) |
| IPAdapter Plus | ワークフロー内の参照強度と適用区間 | [公式](https://github.com/cubiq/ComfyUI_IPAdapter_plus) |
| Ultimate SD Upscale | ワークフロー内の倍率、タイル、再描画強度 | [公式](https://github.com/ssitu/ComfyUI_UltimateSDUpscale) |
| rgthree | ワークフロー内の標準ウィジェット、ノード画面でのグラフ補助 | [公式](https://github.com/rgthree/rgthree-comfy) |

既存ワークフローは「ノード入力を簡易画面に追加」の用途別ボタンから主要設定をまとめて取り出せます。「Ideogram 4.6」は標準ノードのスケジューラ、Magic Prompt、Snapback、複数参照の入力をまとめて表示します。検索でノード名・入力名を絞り込み、個別に追加・解除することもできます。リンクで制御中の入力はロックされ、グラフの接続は変えません。専用の複合ウィジェットは標準入力として取り出せない場合があるためノード画面で編集してください。

画像ツールは単独の処理グラフを作ります。深度・ポーズ画像を抽出しただけでは生成へのControlNet適用は行いません。適用には生成モデルと互換性のあるControlNetと接続が必要です。FaceDetailer/IPAdapter/Ultimate SD Upscaleは、モデルや検出器を含む配布元のワークフローを先に読み込んでください。任意のモデルへの自動接続や変換は行いません。

各拡張はComfyUIの`custom_nodes`へ導入し、配布元の手順で依存関係を準備してComfyUIを再起動してください。拡張コード・モデルは同梱せず、それぞれの利用条件が適用されます。IPAdapter Plusは配布元で保守のみと告知されています。

追加のPythonパッケージを既存環境と分けて置く場合は、`settings.local.json`の`pythonPath`にそのフォルダーを指定できます。同時起動するComfyUIのPython検索パスに追加されます。

## Unlimited-SVG

ComfyUIの `custom_nodes` に [Nynxz版](https://github.com/Nynxz/ComfyUI-UnlimitedSVG) または [jtydhr88版](https://github.com/jtydhr88/ComfyUI-UnlimitedSVG) を導入します。各配布元の手順に従い、変換済みモデル（順に `unlimited_svg_bf16.safetensors`、`unlimited_svg.safetensors`）を `models/text_encoders` に置き、ComfyUIを再起動してください。標準のSaveSVGNodeが必要です。

モデルでUnlimited-SVGを選ぶと導入済みのノードを検出します。未導入の案内が残る場合は「接続を更新」を押してください。両方ある場合はNynxz版を使います。「ノード入力を簡易画面に追加」の「SVG変換」で温度や最大トークン数をまとめて選べます。

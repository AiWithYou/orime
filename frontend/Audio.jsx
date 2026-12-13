import React, { useState } from "react";
import { Download, Mic, Music, X } from "lucide-react";
import { imageURL } from "./api.mjs";
import { inputChoices } from "./graph.mjs";

export function AudioControls({
  music,
  settings,
  blocked,
  update,
  info,
  seed,
}) {
  const duration = music ? "duration" : "seconds";
  const toggle = music ? "useAbc" : "allowDownload";
  const textField = (key, label, placeholder) => (
    <label className="prompt-field">
      {label}
      <textarea
        disabled={!!blocked[key]}
        value={settings[key]}
        onChange={(e) => update(key, e.target.value)}
        placeholder={placeholder}
      />
    </label>
  );
  return (
    <fieldset>
      {info &&
        music &&
        (!info.TextEncodeAceMusicFlash ||
          !info.EmptyAceMusicFlashLatentAudio) && (
          <p className="binding-note">
            ComfyUI を ACE Music Flash 対応版に更新してください。
          </p>
        )}
      {info && music && !settings.checkpoint && (
        <p className="binding-note">
          <a
            href="https://huggingface.co/Comfy-Org/ACE-Music-V1-Flash/tree/main/checkpoints"
            target="_blank"
            rel="noreferrer"
          >
            ACE Music の重み
          </a>
          を models/checkpoints に置き、設定で一覧を更新してください。
        </p>
      )}
      {info &&
        !music &&
        !inputChoices(info, "IrodoriTTSGenerate", "model_name").includes(
          "Irodori-TTS-v5-Small",
        ) && (
          <p className="binding-note">
            <a
              href="https://github.com/hybskgks28275/ComfyUI-IrodoriTTS"
              target="_blank"
              rel="noreferrer"
            >
              ComfyUI-IrodoriTTS
            </a>
            の v5 対応版を導入してください。
          </p>
        )}
      {music ? (
        textField(
          "prompt",
          "曲のイメージ",
          "Soft piano, upright bass, quiet jazz trio, 90 BPM",
        )
      ) : (
        <>
          {textField("voice", "声質", "明るく澄んだ女性の声")}
          {textField("style", "話し方", "少しゆっくり、楽しそうに")}
        </>
      )}
      <label className="field-row audio-duration">
        {music ? "上限（秒）" : "秒数（0で自動）"}
        <input
          type="number"
          min={music ? 1 : 0}
          max={music ? 600 : 60}
          step={music ? 1 : 0.1}
          disabled={!!blocked[duration]}
          value={settings[duration]}
          onChange={(e) => update(duration, +e.target.value)}
        />
      </label>
      <label className="field-row">
        ステップ数
        <input
          type="number"
          min={1}
          max={200}
          disabled={!!blocked.steps}
          value={settings.steps}
          onChange={(e) => update("steps", +e.target.value)}
        />
      </label>
      {seed}
      <label className="toggle-row">
        <input
          type="checkbox"
          checked={settings[toggle]}
          disabled={!!blocked[toggle]}
          onChange={(e) => update(toggle, e.target.checked)}
        />
        {music ? "楽譜を生成" : "不足ファイルを取得（最大約 5.2 GB）"}
      </label>
    </fieldset>
  );
}

export function AudioEditor({ music, settings, blocked, update, children }) {
  const field = music ? "lyrics" : "prompt";
  const label = music ? "歌詞" : "読み上げる文章";
  return (
    <section className="canvas-space audio-editor">
      <label htmlFor="audio-text">
        {music ? <Music size={18} /> : <Mic size={18} />}
        {label}
        {music && <small>空欄でインスト曲</small>}
      </label>
      <textarea
        id="audio-text"
        aria-label={label}
        disabled={!!blocked[field]}
        value={settings[field]}
        onChange={(e) => update(field, e.target.value)}
        placeholder={
          music
            ? "[Verse]\n\n[Chorus]"
            : "ここに日本語の文章を入力してください。"
        }
      />
      {children}
    </section>
  );
}

export function AudioPlayer({ file, onClose }) {
  const [failed, setFailed] = useState(false);
  const url = imageURL(file);
  return (
    <section className="audio-player" aria-label="音声プレーヤー">
      <span title={file.filename}>{file.filename}</span>
      <a href={url} download={file.filename} title="音声を保存">
        <Download size={15} /> 保存
      </a>
      <button title="プレーヤーを閉じる" onClick={onClose}>
        <X size={16} />
      </button>
      {failed ? (
        <p role="alert">
          再生できません。ComfyUI の出力ファイルを確認してください。
        </p>
      ) : (
        <audio
          controls
          preload="metadata"
          aria-label={file.filename}
          src={url}
          onError={() => setFailed(true)}
        />
      )}
    </section>
  );
}

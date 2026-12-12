import React from "react";

export default function PerformanceSettings({
  runtime,
  pending,
  onChange,
  children,
}) {
  if (!runtime) return null;
  const { managed } = runtime;
  const preferences = pending || runtime.preferences;
  function toggle(key, title, help, dedicated = false) {
    return (
      <label className="performance-toggle">
        <input
          type="checkbox"
          checked={preferences[key]}
          disabled={dedicated && !managed}
          onChange={(e) => onChange(key, e.target.checked)}
        />
        <span>
          {title}
          <small>{help}</small>
        </span>
      </label>
    );
  }
  return (
    <details>
      <summary>パフォーマンス</summary>
      <fieldset className="performance-options" disabled={!!pending}>
        {children}
        {toggle(
          "preloadComfy",
          "ComfyUIを先に起動",
          "オフにすると次回から、生成や履歴画像の表示などで必要になったときに起動します。",
          true,
        )}
        {toggle(
          "preloadNodes",
          "ノード画面を先に読み込む",
          "オフにすると次回から、生成やノード操作を始めるまでメモリ使用量を抑えます。",
        )}
        {toggle(
          "autoRefresh",
          "モデル・ノード一覧の自動更新",
          "オフでも接続時と手動更新時に取得します。",
        )}
        {toggle(
          "unloadModels",
          "生成後にモデルを解放",
          "VRAMを空けます。次の生成ではモデルを読み込み直します。",
          true,
        )}
        <label className="field-row">
          マスク履歴
          <select
            value={preferences.maskHistoryMiB}
            onChange={(e) => onChange("maskHistoryMiB", Number(e.target.value))}
          >
            {[16, 64, 128, 256].map((mib) => (
              <option key={mib} value={mib}>
                {mib} MiB
              </option>
            ))}
          </select>
        </label>
        <small>上限を下げると古い操作から消えます。</small>
        {!managed && (
          <small>
            ComfyUIの起動とモデル解放は、Orimeが起動する専用のComfyUIで使えます。
          </small>
        )}
      </fieldset>
    </details>
  );
}

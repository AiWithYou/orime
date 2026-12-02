import React, { useEffect, useRef, useState } from "react";
import { imageURL, isSvgImage } from "./api.mjs";

export default function ResultPreview({
  image,
  onClose,
  onAdopt,
  onConvertToSvg,
}) {
  const dialog = useRef();
  const svg = isSvgImage(image);
  const url = imageURL(image);
  const [background, setBackground] = useState("white");
  const [showCode, setShowCode] = useState(false);
  const [code, setCode] = useState(null);
  const [copied, setCopied] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    setShowCode(false);
    setCode(null);
    setCopied(false);
    setError("");
  }, [url]);
  useEffect(() => {
    if (!showCode || code !== null) return;
    const controller = new AbortController();
    async function readCode() {
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw Error("SVGソースを取得できませんでした。");
        const text = await response.text();
        if (!controller.signal.aborted) setCode(text);
      } catch (e) {
        if (!controller.signal.aborted) setError(e.message);
      }
    }
    readCode();
    return () => controller.abort();
  }, [showCode, url, code]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(timer);
  }, [copied]);
  async function useResult(action) {
    setPending(true);
    setError("");
    try {
      await action(image);
      dialog.current?.close();
    } catch (e) {
      setError(e.message);
    } finally {
      setPending(false);
    }
  }
  const picture = (
    <img
      src={url}
      alt="生成結果"
      onError={() =>
        setError("画像を読み込めません。保存先を確認してください。")
      }
    />
  );
  return (
    <dialog
      ref={dialog}
      className="result-preview"
      aria-label="生成結果"
      onClose={onClose}
    >
      <div className="dialog-heading">
        <h2>生成結果</h2>
        <button autoFocus onClick={() => dialog.current.close()}>
          閉じる
        </button>
      </div>
      {svg ? (
        <>
          <div className="svg-toolbar">
            {!showCode && (
              <label>
                背景{" "}
                <select
                  value={background}
                  onChange={(e) => setBackground(e.target.value)}
                >
                  <option value="white">白</option>
                  <option value="checker">チェック柄</option>
                  <option value="black">黒</option>
                </select>
              </label>
            )}
            <button
              onClick={() => {
                setError("");
                setShowCode(!showCode);
              }}
            >
              {showCode ? "画像表示" : "コード表示"}
            </button>
            {showCode && (
              <button
                disabled={code === null}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(code);
                    setCopied(true);
                  } catch {
                    setError(
                      "コピーできませんでした。表示中のコードを選択してコピーしてください。",
                    );
                  }
                }}
              >
                {copied ? "✓ コピーしました" : "SVGをコピー"}
              </button>
            )}
          </div>
          {showCode ? (
            <pre className="svg-code">
              <code>{code ?? (error ? "" : "読み込み中…")}</code>
            </pre>
          ) : (
            <div className={`svg-preview-frame bg-${background}`}>
              {picture}
            </div>
          )}
        </>
      ) : (
        picture
      )}
      {error && <p role="alert">{error}</p>}
      <div className="preview-actions">
        <a href={url} download={image.filename}>
          {svg ? "SVGを保存" : "画像を保存"}
        </a>
        {!svg && onConvertToSvg && (
          <button disabled={pending} onClick={() => useResult(onConvertToSvg)}>
            SVGに変換
          </button>
        )}
        <button
          className="primary"
          disabled={pending}
          onClick={() => useResult(onAdopt)}
        >
          {pending ? "読み込み中…" : "編集に使う"}
        </button>
      </div>
    </dialog>
  );
}

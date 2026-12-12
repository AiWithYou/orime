import React, { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, X, Download } from "lucide-react";
import { imageURL, isSvgImage } from "./api.mjs";

export default function ResultPreview({
  image,
  index = 0,
  count = 1,
  onNavigate,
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
  const previous = !pending && index > 0;
  const next = !pending && index + 1 < count;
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
      key={url}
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
      onKeyDown={(e) => {
        if (
          e.target.tagName === "SELECT" ||
          e.ctrlKey ||
          e.metaKey ||
          e.altKey ||
          e.shiftKey ||
          showCode
        )
          return;
        if (
          (e.key === "ArrowLeft" && previous) ||
          (e.key === "ArrowRight" && next)
        ) {
          e.preventDefault();
          onNavigate(e.key === "ArrowLeft" ? -1 : 1);
        }
      }}
    >
      <div className="dialog-heading">
        <h2>生成結果</h2>
        {count > 1 && (
          <div className="preview-nav">
            <button
              aria-label="前の画像"
              title="前の画像 (←)"
              disabled={!previous}
              onClick={() => onNavigate(-1)}
            >
              <ChevronLeft size={18} />
            </button>
            <span aria-live="polite">
              {index + 1} / {count}
            </span>
            <button
              aria-label="次の画像"
              title="次の画像 (→)"
              disabled={!next}
              onClick={() => onNavigate(1)}
            >
              <ChevronRight size={18} />
            </button>
          </div>
        )}
        <button
          autoFocus
          aria-label="閉じる"
          title="閉じる (Esc)"
          onClick={() => dialog.current.close()}
        >
          <X size={18} />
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
          <Download size={15} />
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

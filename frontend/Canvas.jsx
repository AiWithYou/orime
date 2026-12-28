import React, {
  useRef,
  useEffect,
  useLayoutEffect,
  useImperativeHandle,
  forwardRef,
  useState,
} from "react";
import {
  Download,
  Plus,
  Minus,
  ImagePlus,
  Undo2,
  Trash2,
  Eraser,
  Brush,
  Hand,
  Redo2,
  Expand,
  Pencil,
  Maximize,
  X,
  Eye,
  EyeOff,
} from "lucide-react";
import { maskAlpha } from "./graph.mjs";
import { drawMaskInput } from "./canvas-inputs.mjs";
import { MaskHistory } from "./mask-history.mjs";
import { clampZoom, fitScale, zoomOffset } from "./editor-controls.mjs";

const Canvas = forwardRef(function Canvas(
  {
    source,
    frameSize,
    result,
    onDismissResult,
    onPreview,
    onAdopt,
    pasteActive,
    maskEnabled = true,
    maskHistoryMiB = 64,
    maskSource,
    onDimensions,
    onSource,
    onOpenFile,
    onRemove,
    onError,
    tool,
    setTool,
    brush,
    setBrush,
    compare,
    setCompare,
  },
  ref,
) {
  const base = useRef(),
    mask = useRef(),
    box = useRef(),
    file = useRef(),
    history = useRef(),
    sourceKey = useRef(),
    maskKey = useRef(),
    drawing = useRef(null),
    pan = useRef(null),
    scrollTarget = useRef(null),
    cursor = useRef(),
    last = useRef(),
    loaded = useRef(false),
    dragDepth = useRef(0);
  const [size, setSize] = useState([1024, 1024]),
    [zoom, setZoom] = useState(null),
    [viewport, setViewport] = useState([0, 0]),
    [canUndo, setCanUndo] = useState(false),
    [canRedo, setCanRedo] = useState(false),
    [painted, setPainted] = useState(false),
    [dragging, setDragging] = useState(false),
    [panning, setPanning] = useState(false);
  const fit = fitScale(size, viewport);
  const scale = zoom ?? fit;
  const hand = tool === "hand" || !maskEnabled;

  function maskContext() {
    return mask.current.getContext("2d", { willReadFrequently: true });
  }
  function updateHistory() {
    setCanUndo(history.current.canUndo);
    setCanRedo(history.current.canRedo);
  }
  function resetMask() {
    maskKey.current = {};
    history.current = new MaskHistory(maskHistoryMiB * 1024 ** 2);
    updateHistory();
    drawing.current = null;
    setPainted(false);
    setCompare(false);
  }
  useEffect(() => {
    loaded.current = false;
    sourceKey.current = {};
    resetMask();
    setZoom(null);
    pan.current = null;
    setPanning(false);
    hideCursor();
    if (!source) {
      for (const c of [base.current, mask.current]) {
        c.width = 0;
        c.height = 0;
      }
      return;
    }
    let active = true;
    // New files are already decoded. A saved draft points to a ComfyUI URL.
    const restored = typeof source === "string";
    const image = restored ? new Image() : source;
    function draw() {
      if (!active) return;
      if (image.width < 1 || image.height < 1) {
        onSource(null);
        onError(Error("画像の幅と高さは1ピクセル以上にしてください。"));
        return;
      }
      if (image.width * image.height > 21_000_000) {
        onSource(null);
        onError(Error("編集画像は21MP以下にしてください。"));
        return;
      }
      setSize([image.width, image.height]);
      onDimensions([image.width, image.height]);
      for (const c of [base.current, mask.current]) {
        c.width = image.width;
        c.height = image.height;
      }
      base.current.getContext("2d").drawImage(image, 0, 0);
      if (maskSource) {
        const saved = new Image();
        saved.onload = () => {
          if (!active) return;
          const context = maskContext();
          context.drawImage(saved, 0, 0, image.width, image.height);
          const pixels = context.getImageData(0, 0, image.width, image.height);
          for (let i = 0; i < pixels.data.length; i += 4) {
            const alpha = maskAlpha(pixels.data[i + 3]);
            pixels.data[i] = 168;
            pixels.data[i + 1] = 230;
            pixels.data[i + 2] = 207;
            pixels.data[i + 3] = alpha;
          }
          context.putImageData(pixels, 0, 0);
          setPainted(history.current.load(pixels));
          loaded.current = true;
        };
        saved.onerror = () => {
          if (active)
            onError(
              Error(
                "保存したマスク画像が見つかりません。ComfyUIの入力フォルダーを確認してください。",
              ),
            );
        };
        saved.src = maskSource;
      } else loaded.current = true;
    }
    if (restored) {
      image.onload = draw;
      image.onerror = () => {
        if (active) {
          onSource(null);
          onError(
            Error(
              "保存した画像が見つかりません。ComfyUIの入力フォルダーを確認してください。",
            ),
          );
        }
      };
      image.src = source;
    } else draw();
    return () => {
      active = false;
    };
  }, [source, maskSource]);
  useEffect(() => {
    history.current.setLimit(maskHistoryMiB * 1024 ** 2);
    updateHistory();
  }, [maskHistoryMiB]);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width && height) setViewport([width, height]);
    });
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);

  function zoomTo(value, x, y) {
    if (!loaded.current || drawing.current !== null || pan.current) return;
    const next = clampZoom(value, fit);
    if (next === scale) return;
    const view = box.current;
    const { clientWidth: w, clientHeight: h } = view;
    scrollTarget.current = [
      zoomOffset(
        w,
        size[0] * scale,
        size[0] * next,
        view.scrollLeft,
        x ?? w / 2,
      ),
      zoomOffset(
        h,
        size[1] * scale,
        size[1] * next,
        view.scrollTop,
        y ?? h / 2,
      ),
    ];
    hideCursor();
    setZoom(next);
  }
  useLayoutEffect(() => {
    if (scrollTarget.current) {
      box.current.scrollTo(...scrollTarget.current);
      scrollTarget.current = null;
    }
  }, [zoom]);
  useEffect(() => {
    if (!source) return;
    const view = box.current;
    function wheel(e) {
      if (!(e.ctrlKey || e.metaKey) || !e.deltaY) return;
      e.preventDefault();
      const rect = view.getBoundingClientRect();
      zoomTo(
        scale * (e.deltaY < 0 ? 1.2 : 1 / 1.2),
        e.clientX - rect.left,
        e.clientY - rect.top,
      );
    }
    view.addEventListener("wheel", wheel, { passive: false });
    return () => view.removeEventListener("wheel", wheel);
  }, [source, size, scale, fit]);

  function startPan(e) {
    if (
      !source ||
      pan.current ||
      drawing.current !== null ||
      !(e.button === 1 || (hand && e.button === 0))
    )
      return;
    e.preventDefault();
    const view = box.current;
    view.setPointerCapture(e.pointerId);
    pan.current = {
      id: e.pointerId,
      x: e.clientX + view.scrollLeft,
      y: e.clientY + view.scrollTop,
    };
    hideCursor();
    setPanning(true);
  }
  function movePan(e) {
    if (pan.current?.id !== e.pointerId) return;
    box.current.scrollTo(pan.current.x - e.clientX, pan.current.y - e.clientY);
  }
  function endPan(e) {
    if (pan.current?.id !== e.pointerId) return;
    pan.current = null;
    setPanning(false);
  }

  useEffect(() => {
    if (!pasteActive) return;
    function paste(event) {
      const target = event.target;
      if (
        target?.isContentEditable ||
        ["INPUT", "TEXTAREA", "SELECT"].includes(target?.tagName)
      )
        return;
      const file =
        Array.from(event.clipboardData?.files ?? []).find((f) =>
          f.type.startsWith("image/"),
        ) ??
        Array.from(event.clipboardData?.items ?? [])
          .find(
            (item) => item.kind === "file" && item.type.startsWith("image/"),
          )
          ?.getAsFile();
      if (file) {
        event.preventDefault();
        onOpenFile(file);
      }
    }
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  }, [pasteActive, onOpenFile]);

  function point(e) {
    const r = mask.current.getBoundingClientRect();
    return [
      ((e.clientX - r.left) * size[0]) / r.width,
      ((e.clientY - r.top) * size[1]) / r.height,
    ];
  }
  function stroke(e) {
    if (drawing.current?.id !== e.pointerId) return;
    const p = point(e),
      c = maskContext();
    history.current.capture(c, last.current, p, brush / 2);
    c.globalCompositeOperation = drawing.current.erase
      ? "destination-out"
      : "source-over";
    c.strokeStyle = "#a8e6cf";
    c.lineWidth = brush;
    c.lineCap = "round";
    c.lineJoin = "round";
    c.beginPath();
    c.moveTo(...last.current);
    c.lineTo(...p);
    c.stroke();
    last.current = p;
  }
  function start(e) {
    if (
      hand ||
      !loaded.current ||
      e.button !== 0 ||
      drawing.current ||
      pan.current
    )
      return;
    if (tool === "erase" && !painted) return;
    setCompare(false);
    mask.current.setPointerCapture(e.pointerId);
    history.current.begin();
    maskKey.current = {};
    drawing.current = { id: e.pointerId, erase: tool === "erase" };
    last.current = point(e);
    const c = maskContext();
    history.current.capture(c, last.current, last.current, brush / 2);
    c.globalCompositeOperation =
      tool === "erase" ? "destination-out" : "source-over";
    c.fillStyle = "#a8e6cf";
    c.beginPath();
    c.arc(...last.current, brush / 2, 0, Math.PI * 2);
    c.fill();
    if (tool === "brush") setPainted(true);
  }
  function restoreMask(direction) {
    if (
      !loaded.current ||
      drawing.current ||
      !(direction === "undo" ? canUndo : canRedo)
    )
      return;
    setPainted(history.current[direction](maskContext()));
    maskKey.current = {};
    updateHistory();
    setCompare(false);
  }
  function finishStroke(e) {
    if (drawing.current?.id !== e.pointerId) return;
    setPainted(history.current.commit(maskContext(), drawing.current.erase));
    updateHistory();
    drawing.current = null;
  }
  function clearMaskWithUndo() {
    if (!painted || drawing.current) return;
    history.current.clear(maskContext());
    maskKey.current = {};
    updateHistory();
    setCompare(false);
    setPainted(false);
  }
  function hideCursor() {
    if (cursor.current) cursor.current.hidden = true;
  }
  function updateCursor(e) {
    if (!cursor.current || pan.current || e.pointerType === "touch") return;
    const r = mask.current.getBoundingClientRect();
    const ring = cursor.current;
    ring.hidden = false;
    ring.style.left = e.clientX - r.left + "px";
    ring.style.top = e.clientY - r.top + "px";
  }
  useImperativeHandle(ref, () => ({
    undo: () => restoreMask("undo"),
    redo: () => restoreMask("redo"),
    fit: () => setZoom(null),
    hasMask: () => painted,
    inputKey(withMask) {
      if (!loaded.current || drawing.current)
        throw Error("画像の読み込みと描画が終わってから実行してください。");
      return withMask ? maskKey.current : sourceKey.current;
    },
    async imageBlob(withMask = false, fullMask = false) {
      if (!source) return null;
      if (!loaded.current)
        throw Error(
          "編集画像を読み込み中です。読み込み完了後に操作してください。",
        );
      let out = base.current;
      if (withMask) {
        out = document.createElement("canvas");
        out.width = size[0];
        out.height = size[1];
        if (!fullMask) drawMaskInput(out.getContext("2d"), mask.current);
      }
      return new Promise((resolve, reject) =>
        out.toBlob(
          (blob) =>
            blob ? resolve(blob) : reject(Error("PNGに変換できませんでした。")),
          "image/png",
        ),
      );
    },
    clearMask() {
      maskContext().clearRect(0, 0, ...size);
      resetMask();
    },
    size,
  }));
  const open = () => file.current.click();
  const brushSize = Math.max(4, brush * scale);
  return (
    <section
      className={"canvas-space" + (dragging ? " dragging" : "")}
      aria-label="キャンバス"
      onDragEnter={(e) => {
        e.preventDefault();
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        onOpenFile(e.dataTransfer.files[0]);
      }}
    >
      {dragging && (
        <div className="drop-overlay" aria-hidden="true">
          <span>画像をドロップして読み込む</span>
        </div>
      )}
      <input
        type="file"
        accept="image/*"
        hidden
        ref={file}
        onChange={(e) => {
          onOpenFile(e.target.files[0]);
          e.target.value = "";
        }}
      />

      {source && (
        <nav className="tools" aria-label="編集ツール">
          <button title="画像を開く" aria-label="画像を開く" onClick={open}>
            <ImagePlus />
          </button>
          <button
            title="画像を外して新しいレシピへ"
            aria-label="画像を外す"
            onClick={onRemove}
          >
            <X />
          </button>
          <hr />
          {maskEnabled && (
            <>
              <button
                title="選択ブラシ (B)"
                aria-label="選択ブラシ"
                aria-pressed={tool === "brush"}
                onClick={() => setTool("brush")}
              >
                <Brush />
              </button>
              <button
                title="消しゴム (E)"
                aria-label="消しゴム"
                aria-pressed={tool === "erase"}
                onClick={() => setTool("erase")}
              >
                <Eraser />
              </button>
            </>
          )}
          <button
            title="手のひら (H)"
            aria-label="手のひら"
            aria-pressed={hand}
            onClick={() => setTool("hand")}
          >
            <Hand />
          </button>
          {maskEnabled && (
            <>
              <button
                title={compare ? "マスクを表示" : "マスクを隠す"}
                aria-label="マスクを隠す"
                aria-pressed={compare}
                disabled={!painted}
                onClick={() => setCompare(!compare)}
              >
                {compare ? <EyeOff /> : <Eye />}
              </button>
              <hr />
              <button
                title="マスクを元に戻す (Ctrl+Z)"
                aria-label="マスクを元に戻す"
                disabled={!canUndo}
                onClick={() => restoreMask("undo")}
              >
                <Undo2 />
              </button>
              <button
                title="マスクをやり直す (Ctrl+Shift+Z)"
                aria-label="マスクをやり直す"
                disabled={!canRedo}
                onClick={() => restoreMask("redo")}
              >
                <Redo2 />
              </button>
              <button
                title="マスクを全消去"
                aria-label="マスクを全消去"
                disabled={!painted}
                onClick={clearMaskWithUndo}
              >
                <Trash2 />
              </button>
            </>
          )}
        </nav>
      )}
      <div
        className={`viewport${source && hand ? " hand" : ""}${panning ? " panning" : ""}`}
        ref={box}
        onPointerDown={startPan}
        onPointerMove={movePan}
        onPointerUp={endPan}
        onPointerCancel={endPan}
        onLostPointerCapture={endPan}
        onScroll={hideCursor}
      >
        {!source &&
          (result ? (
            <button
              className="stage-result"
              onClick={onPreview}
              title="生成結果を拡大"
            >
              <img
                className={result.svg ? "vector" : ""}
                src={result.url}
                alt="生成結果"
              />
              <Expand size={18} />
            </button>
          ) : (
            <EmptyStage frameSize={frameSize} onOpen={open} />
          ))}
        <div
          className="image-stage"
          hidden={!source}
          style={{ width: size[0] * scale, height: size[1] * scale }}
        >
          <canvas ref={base} />
          <canvas
            className="mask"
            style={{ opacity: compare || !maskEnabled ? 0 : 0.55 }}
            ref={mask}
            onPointerDown={(e) => {
              updateCursor(e);
              start(e);
            }}
            onPointerMove={(e) => {
              updateCursor(e);
              stroke(e);
            }}
            onPointerUp={finishStroke}
            onPointerCancel={finishStroke}
            onLostPointerCapture={finishStroke}
            onPointerLeave={hideCursor}
          />
          {!hand && source && (
            <div
              ref={cursor}
              className={"brush-cursor " + tool}
              hidden
              aria-hidden="true"
              style={{ width: brushSize, height: brushSize }}
            />
          )}
        </div>
      </div>
      {source && (
        <div className="zoom">
          <span className="resolution" title="画像解像度">
            {size[0]} × {size[1]}
          </span>
          {maskEnabled && !hand && (
            <div className="brush-controls">
              <span>{tool === "erase" ? "消しゴム" : "ブラシ"}</span>
              <input
                aria-label="ブラシの太さ"
                type="range"
                min="4"
                max="180"
                value={brush}
                onChange={(e) => setBrush(+e.target.value)}
              />
              <input
                aria-label="ブラシの太さを数値で指定"
                type="number"
                min="4"
                max="180"
                value={brush}
                onChange={(e) =>
                  setBrush(Math.max(4, Math.min(180, +e.target.value)))
                }
              />
            </div>
          )}
          <button
            title="縮小"
            disabled={scale <= Math.min(0.25, fit)}
            onClick={() => zoomTo(scale / 1.25)}
          >
            <Minus size={16} />
          </button>
          <button
            className="scale"
            title="等倍で表示 (100%)"
            onClick={() => zoomTo(1)}
          >
            {scale < 0.1
              ? +(scale * 100).toPrecision(2)
              : Math.round(scale * 100)}
            %
          </button>
          <button
            title="拡大"
            disabled={scale >= 4}
            onClick={() => zoomTo(scale * 1.25)}
          >
            <Plus size={16} />
          </button>
          <button title="フィット (F)" onClick={() => setZoom(null)}>
            <Maximize size={14} />
            フィット
          </button>
        </div>
      )}
      {result && (
        <div className="stage-actions">
          <button onClick={onDismissResult} title="結果を閉じる">
            <X size={16} />
            閉じる
          </button>
          <a href={result.url} download={result.image.filename}>
            <Download size={16} />
            {result.svg ? "SVGを保存" : "画像を保存"}
          </a>
          <button className="primary" onClick={onAdopt}>
            <Pencil size={15} />
            編集に使う
          </button>
        </div>
      )}
    </section>
  );
});

export default React.memo(Canvas);

function EmptyStage({ frameSize, onOpen }) {
  const [w, h] = frameSize ?? [];
  const valid = w > 0 && h > 0;
  return (
    <div className="empty-stage">
      <div
        className="frame"
        aria-hidden="true"
        style={{ "--ratio": valid ? w / h : 1 }}
      >
        <i />
        <i />
        <i />
        <i />
      </div>
      {valid && (
        <span className="frame-size">
          {w} × {h} px
        </span>
      )}
      <button className="dropzone" onClick={onOpen} aria-label="画像を開く">
        <ImagePlus size={34} strokeWidth={1.5} />
        <strong>画像を開く</strong>
        <span>
          ドロップ または <kbd>Ctrl</kbd> + <kbd>V</kbd>
        </span>
      </button>
    </div>
  );
}

import React, {
  useState,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { createRoot } from "react-dom/client";
import {
  Save,
  Settings,
  Sparkles,
  Dices,
  X,
  Download,
  Upload,
  Square,
  RotateCcw,
  Pencil,
  PanelRight,
  PanelsTopLeft,
  Workflow,
  History,
  Layers,
  SlidersHorizontal,
  Headphones,
} from "lucide-react";
import Canvas from "./Canvas.jsx";
import { AudioControls, AudioEditor, AudioPlayer } from "./Audio.jsx";
import {
  api,
  post,
  download,
  downloadURL,
  imageURL,
  isSvgImage,
  normalizeImageBlob,
  matchComboValue,
  upload,
  inputExists,
  createBridge,
} from "./api.mjs";
import {
  validatePrompt,
  inspectBindings,
  recipeBindings,
  missingSvgBindings,
  inputChoices,
} from "./graph.mjs";
import {
  augmentRecipe,
  compositeMasked,
  supportsEasyCache,
  usesEasyCache,
} from "./recipe-options.mjs";
import {
  generationProgress,
  reconcileJob,
  mergePolledJobs,
  pendingJob,
  shouldPollJob,
  cancelJob,
  mergeRecoveredJobs,
} from "./jobs.mjs";
import {
  canvasInputs,
  createInputCache,
  editableImageBindings,
  recipeImageBindings,
} from "./canvas-inputs.mjs";
import {
  detectIdeogram46Support,
  detectUnlimitedSvgBackend,
  suggestModelFiles,
} from "./model-files.mjs";
import {
  imageEditSettings,
  shortcutAction,
  sizePresetsFor,
} from "./editor-controls.mjs";
import { templateWithImage } from "./node-templates.mjs";
import {
  buildImageTool,
  imageTools,
  controlGroups,
  matchingControls,
  labels,
} from "./custom-tools.mjs";
import ImageTools from "./ImageTools.jsx";
import ResultPreview from "./ResultPreview.jsx";
import ShutdownButton from "./ShutdownButton.jsx";
import PerformanceSettings from "./PerformanceSettings.jsx";
import { monitorComfy } from "./performance.mjs";
import "./style.css";

const families = [
  ["sdxl", "SDXL"],
  ["ideogram-4.6", "Ideogram 4.6"],
  ["anima", "Anima Base v1"],
  ["anima-preview", "Anima Preview"],
  ["minimax-h3", "MiniMax H3 / P-H3"],
  ["unlimited-svg", "Unlimited-SVG (SVG変換)"],
  ["moss", "MOSS Image"],
  ["ace-music-v1-flash", "ACE Music V1 Flash"],
  ["irodori-tts-v5-small", "Irodori-TTS-v5-Small"],
];
const isAudioFamily = (id) =>
  id === "ace-music-v1-flash" || id === "irodori-tts-v5-small";
const initial = {
  temperature: 0,
  maxTokens: 30000,
  imageSize: 2048,
  autoCloseSvg: true,
  cropToAspect: false,
  prompt: "",
  negative: "",
  width: 1024,
  height: 1024,
  steps: 25,
  cfg: 7,
  seed: 42,
  checkpoint: "",
  unet: "",
  clip: "",
  vae: "",
  denoise: 0.75,
};
const statusTone = (status) =>
  status === "完了"
    ? "done"
    : ["生成中", "待機中", "停止要求中"].includes(status)
      ? "running"
      : status === "失敗"
        ? "failed"
        : "muted";
function Field({
  name,
  label,
  value,
  onChange,
  className = "field-row",
  ...props
}) {
  return (
    <label className={className}>
      {label}
      <input
        name={name}
        aria-label={label}
        value={value}
        onChange={(e) =>
          onChange(
            e.target.type === "number"
              ? Number(e.target.value)
              : e.target.value,
          )
        }
        {...props}
      />
    </label>
  );
}
function ReferenceThumbnail({ reference, number, locked, onRemove }) {
  const [localUrl, setLocalUrl] = useState("");
  useEffect(() => {
    if (typeof reference === "string") return;
    const url = URL.createObjectURL(reference);
    setLocalUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [reference]);
  let src = localUrl;
  if (typeof reference === "string") {
    const parts = reference.split("/");
    src = imageURL({
      filename: parts.pop(),
      subfolder: parts.join("/"),
      type: "input",
    });
  }
  return (
    <li>
      {src && <img src={src} alt="" />}
      <span>image {number}</span>
      <button
        aria-label={`image ${number} を削除`}
        disabled={locked}
        onClick={onRemove}
      >
        <X size={14} />
      </button>
    </li>
  );
}

// The poller preserves unchanged job objects, including their output URLs.
const historyEntries = new WeakMap();
function historyEntry(job) {
  if (!historyEntries.has(job)) {
    historyEntries.set(job, {
      ...job,
      label:
        families.find(([id]) => id === job.family)?.[1].split(" (")[0] ??
        job.family,
      images: (job.images || []).map((image, i) => ({
        image,
        key: job.id + ":" + i,
        url: imageURL(image),
        svg: isSvgImage(image),
      })),
    });
  }
  return historyEntries.get(job);
}

const HistoryItem = React.memo(function HistoryItem({
  job,
  audioUrl,
  resultKey,
  connected,
  request,
  cancel,
}) {
  return (
    <article>
      <span className="job-meta">
        <span>{job.label}</span>
        <em className={"status-badge " + statusTone(job.status)}>
          {job.status}
        </em>
      </span>
      {["生成中", "待機中"].includes(job.status) && (
        <button onClick={() => cancel(job.id)}>
          <Square size={13} />
          停止
        </button>
      )}
      {job.audio?.map((file, i) => (
        <div className="result-actions" key={i}>
          <button
            title={file.filename}
            onClick={() => request("listen", file, "engine")}
            aria-current={audioUrl === imageURL(file) ? "true" : undefined}
          >
            <Headphones size={14} />
            試聴{job.audio.length > 1 ? ` ${i + 1}` : ""}
          </button>
          <a
            title="音声を保存"
            href={imageURL(file)}
            download={file.filename}
            onClick={(e) => {
              if (connected) return;
              e.preventDefault();
              request("download", file, "engine");
            }}
          >
            <Download size={15} />
          </a>
        </div>
      ))}
      {job.images.map(({ image, key, url, svg }) => (
        <div key={key}>
          <button
            className={svg ? "thumb thumb-svg" : "thumb"}
            title="生成結果を拡大"
            onClick={() => request("preview", key, "engine")}
            aria-current={resultKey === key ? "true" : undefined}
          >
            {connected ? (
              <img loading="lazy" src={url} alt={job.prompt || "生成結果"} />
            ) : (
              "画像を表示"
            )}
          </button>
          <div className="result-actions">
            <button
              title="編集に使う"
              onClick={() => request("adopt", image, "engine")}
            >
              <Pencil size={13} />
              編集に使う
            </button>
            <a
              title={svg ? "SVGを保存" : "画像を保存"}
              href={url}
              download={image.filename}
              onClick={(e) => {
                if (connected) return;
                e.preventDefault();
                request("download", image, "engine");
              }}
            >
              <Download size={15} />
            </a>
          </div>
        </div>
      ))}
      {job.prompt && <p title={job.prompt}>{job.prompt}</p>}
      {job.error && (
        <details className="job-error">
          <summary>失敗の詳細</summary>
          <span>{job.error}</span>
        </details>
      )}
      {(job.hasGraph || job.workflow?.nodes || job.api) && (
        <button
          className="reopen"
          title="このワークフローを開く"
          onClick={() => request("reopen", job)}
        >
          <RotateCcw size={14} />
          ノードで開く
        </button>
      )}
    </article>
  );
});

function useLatest(value) {
  const latest = useRef(value);
  useLayoutEffect(() => {
    latest.current = value;
  });
  return latest;
}

// Keep event props stable while reading the most recently committed state.
function useStableEvent(callback) {
  const latest = useLatest(callback);
  return useMemo(
    () =>
      (...args) =>
        latest.current(...args),
    [latest],
  );
}

function App({ onShutdown } = {}) {
  const [preview, setPreview] = useState(null);
  const [resultJob, setResultJob] = useState(null);
  const [audioFile, setAudioFile] = useState(null);
  const [historyHidden, setHistoryHidden] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [controlSearch, setControlSearch] = useState("");
  const [maskSource, setMaskSource] = useState(null);
  const [sourceSize, setSourceSize] = useState(null);
  const [showHistory, setShowHistory] = useState(false);
  const [runtime, setRuntime] = useState(null);
  const [pendingPreferences, setPendingPreferences] = useState(null);
  const [loadNodes, setLoadNodes] = useState(false);
  const [catalogReady, setCatalogReady] = useState(false);
  const [waiting, setWaiting] = useState(null);
  const monitor = useRef(),
    autoRefresh = useRef(true);
  const [family, setFamily] = useState("sdxl"),
    [settings, setSettings] = useState(initial),
    [mode, setMode] = useState("canvas"),
    [connected, setConnected] = useState(false),
    [ready, setReady] = useState(false),
    [info, setInfo] = useState({}),
    [message, setMessage] = useState("ComfyUIを確認中…"),
    [error, setError] = useState(""),
    [dialog, setDialog] = useState(false),
    [source, setSource] = useState(null),
    [tool, setTool] = useState("brush"),
    [brush, setBrush] = useState(36),
    [jobs, setJobs] = useState([]),
    [busy, setBusy] = useState(false),
    [activeJob, setActiveJob] = useState(null),
    [custom, setCustom] = useState(false),
    [compare, setCompare] = useState(false);
  const iframe = useRef(),
    bridge = useRef(),
    canvas = useRef(),
    workflow = useRef(null),
    bindings = useRef([]),
    dirty = useRef(true),
    file = useRef(),
    changed = useRef(new Set()),
    imageBindings = useRef([]);
  const [blocked, setBlocked] = useState({}),
    [caps, setCaps] = useState(null),
    [extras, setExtras] = useState({ loras: [], scale: 1, upscaler: "" });
  const [controls, setControls] = useState([]),
    [pins, setPins] = useState([]),
    [drafts, setDrafts] = useState([]);
  const [references, setReferences] = useState([]);
  const referencePicker = useRef(null);
  const [inputFile] = useState(() => createInputCache(upload, inputExists));
  const [scaleMp, setScaleMp] = useState(1);
  const [clientId] = useState(() => crypto.randomUUID());
  const progressPrompt = useRef(null);
  const completedPrompt = useRef(null),
    pollNow = useRef(null);
  const [progress, setProgress] = useState("");
  const busyRef = useLatest(busy);
  const latestJobs = useLatest(jobs);
  const pendingIdsKey = useMemo(
    () =>
      jobs
        .filter(shouldPollJob)
        .map((job) => job.id)
        .sort()
        .join(","),
    [jobs],
  );
  const ideogram = family === "ideogram-4.6" && !custom;
  const ideogramSupport = detectIdeogram46Support(info);
  const topologyLocked = !!workflow.current && !dirty.current;
  const autoSize = ideogram && !!source && settings.autoSize !== false;
  const fixedSize = autoSize || (!!source && family === "sdxl");
  const svgRecipe = family === "unlimited-svg" && !custom;
  const frameSize = useMemo(
    () => (custom || svgRecipe ? null : [settings.width, settings.height]),
    [custom, svgRecipe, settings.width, settings.height],
  );
  const audioRecipe = isAudioFamily(family) && !custom;
  const music = audioRecipe && family === "ace-music-v1-flash";
  const cacheOption = !custom && supportsEasyCache(family);
  const compiledPrompt = topologyLocked ? workflow.current.prompt : null;
  const cacheEnabled = useMemo(
    () =>
      cacheOption &&
      (compiledPrompt ? usesEasyCache(compiledPrompt) : !!extras.easyCache),
    [cacheOption, compiledPrompt, extras.easyCache],
  );
  const cacheUnavailable = connected && !info.EasyCache;
  const svgBackend = detectUnlimitedSvgBackend(info);
  const preferences = runtime?.preferences;
  const canRun =
    !busy &&
    !waiting &&
    ((connected &&
      catalogReady &&
      (ready || preferences?.preloadNodes === false)) ||
      (!connected && runtime?.deferred === true));
  const archiveNeeds = workflow.current
    ? "nodes"
    : source || references.length
      ? "engine"
      : "local";
  const restoreNeeds = (d) =>
    d.workflow?.nodes || workflow.current
      ? "nodes"
      : d.canvasImage || d.canvasMask || d.canvasReferences?.length
        ? "engine"
        : archiveNeeds;
  const history = useMemo(() => jobs.map(historyEntry), [jobs]);
  const outputs = useMemo(
    () => history.flatMap((job) => job.images),
    [history],
  );
  const previewIndex = preview
    ? outputs.findIndex((item) => item.key === preview)
    : -1;
  const results =
    !source && resultJob
      ? history.find((job) => job.id === resultJob && job.status === "完了")
          ?.images
      : null;
  const result =
    results?.find(({ image }) => image.type === "output") ??
    results?.[0] ??
    null;
  const update = (key, value) => {
    if (key === "width" || key === "height") setResultJob(null);
    changed.current.add(key);
    if (key === "voice") {
      changed.current.add("speechMode");
      setSettings((s) => ({
        ...s,
        voice: value,
        speechMode: value.trim() ? "text_caption" : "text",
      }));
      return;
    }
    setSettings((s) => ({ ...s, [key]: value }));
  };
  useEffect(() => {
    setCatalogReady(Object.keys(info).length > 0);
    if (workflow.current) return;
    const picks = suggestModelFiles(family, info);
    if (!Object.keys(picks).length) return;
    setSettings((s) =>
      s.checkpoint || s.unet || s.clip || s.vae ? s : { ...s, ...picks },
    );
  }, [info, family]);
  useEffect(() => {
    if (!connected || typeof WebSocket !== "function") return;
    let socket;
    try {
      const url = new URL("/ws", window.location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("clientId", clientId);
      socket = new WebSocket(url);
    } catch {
      return;
    }
    socket.onmessage = ({ data }) => {
      const label = generationProgress(data, progressPrompt.current, (id) => {
        // A cached graph may finish before POST /prompt returns its ID.
        completedPrompt.current = id;
        if (id === progressPrompt.current) pollNow.current?.();
      });
      if (label) setProgress(label);
    };
    socket.onclose = () => setProgress("");
    return () => {
      socket.onmessage = socket.onclose = null;
      socket.close();
    };
  }, [connected, clientId]);

  const fail = useStableEvent((e) => {
    setError(e.message || String(e));
    setBusy(false);
  });
  useEffect(() => {
    bridge.current = createBridge(iframe, () => setReady(true));
    return () => bridge.current.dispose();
  }, []);
  useEffect(() => {
    const url = "/canvas-api/recipes.mjs";
    import(/* @vite-ignore */ url)
      .then((m) => setCaps(m.recipeCapabilities[family]))
      .catch(() => {});
  }, [family]);
  useEffect(() => {
    let disposed = false;
    async function connect() {
      const state = await api("/canvas-api/performance").catch(() => null);
      if (disposed) return;
      setRuntime(state);
      autoRefresh.current = state?.preferences?.autoRefresh ?? true;
      setLoadNodes(state?.preferences?.preloadNodes ?? true);
      monitor.current = monitorComfy({
        api,
        deferred: state?.deferred,
        shouldAutoRefresh: () => autoRefresh.current,
        shouldPause: () => document.hidden || busyRef.current,
        onConnection(online) {
          setConnected(online);
          if (!online) setCatalogReady(false);
          setMessage(
            online
              ? "ComfyUI 接続済み"
              : state?.deferred
                ? "必要なときにComfyUIを起動します"
                : "ComfyUI 未接続",
          );
        },
        onInfo: setInfo,
        onError: () => setMessage("モデル・ノード一覧を取得できません"),
      });
    }
    const resume = () => {
      if (!document.hidden) monitor.current?.resume();
    };
    document.addEventListener("visibilitychange", resume);
    connect();
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", resume);
      monitor.current?.dispose();
    };
  }, []);
  async function changePreference(key, value) {
    const next = { ...preferences, [key]: value };
    setPendingPreferences(next);
    try {
      const prefs = await post("/canvas-api/performance", next);
      autoRefresh.current = prefs.autoRefresh;
      if (prefs.preloadNodes) setLoadNodes(true);
      setRuntime((previous) => ({ ...previous, preferences: prefs }));
    } catch (e) {
      setError(e.message);
    } finally {
      setPendingPreferences(null);
    }
  }

  // Resolve the command against the latest render. The model choices and
  // node definitions may have arrived while the first action was waiting.
  async function runWaiting({ name, value }) {
    const commands = {
      generate,
      save,
      adopt,
      preview: setPreview,
      listen(file) {
        setShowHistory(false);
        setAudioFile(file);
      },
      download: (image) => downloadURL(image.filename, imageURL(image)),
      nodes: () => switchMode("nodes"),
      tools: () => setToolsOpen(true),
      template: openNodeTemplate,
      family: selectFamily,
      recipe: newRecipe,
      async remove() {
        await archive();
        workflow.current = null;
        clearBindings();
        dirty.current = true;
        setCustom(false);
        newSource(null);
      },
      restore: restoreDraft,
      async import(data) {
        await loadForeign(data);
        setDialog(false);
      },
      async reopen(job) {
        const record =
          job.workflow?.nodes || job.api
            ? job
            : await api("/canvas-api/jobs/" + encodeURIComponent(job.id));
        const graph = record.workflow?.nodes ? record.workflow : record.api;
        if (!graph) throw Error("この履歴にワークフローがありません。");
        await loadForeign(graph);
        setMode("nodes");
        setShowHistory(false);
      },
    };
    if (name === "refresh") return;
    try {
      await commands[name](value);
    } catch (e) {
      fail(e);
    }
  }
  function available(needs) {
    return (
      needs === "local" ||
      (connected && (needs === "engine" || (ready && catalogReady)))
    );
  }
  function request(name, value, needs = "nodes") {
    if (waiting) return;
    const task = { name, value, needs };
    if (available(needs)) return runWaiting(task);
    if (!connected && !runtime?.managed)
      return setError("ComfyUIを起動して接続を確認してください。");
    if (needs === "nodes") setLoadNodes(true);
    setWaiting(task);
  }
  useEffect(() => {
    if (!waiting) return;
    let cancelled = false;
    function abort(error) {
      if (cancelled) return;
      setWaiting(null);
      setError(error.message);
    }
    if (!connected) {
      post("/canvas-api/comfy/start", {})
        .then(() => monitor.current?.refresh())
        .catch(abort);
    } else if (!catalogReady) monitor.current?.refresh();
    const timer = setTimeout(
      () =>
        abort(
          Error(
            "ComfyUIの準備が完了しません。接続と起動ログを確認してください。",
          ),
        ),
      120000,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [waiting]);
  useEffect(() => {
    if (!waiting || !available(waiting.needs)) return;
    setWaiting(null);
    runWaiting(waiting);
  }, [waiting, connected, catalogReady, ready]);
  useEffect(() => {
    let disposed = false;
    async function recover() {
      try {
        const records = await api("/canvas-api/jobs");
        if (disposed) return;
        setJobs((current) => mergeRecoveredJobs(current, records));
      } catch {}
    }
    recover();
    return () => {
      disposed = true;
    };
  }, []);
  useEffect(() => {
    if (connected)
      setJobs((current) =>
        current.map((job) =>
          job.missingChecks || (job.cancelRequested && job.receiptChecked)
            ? { ...job, missingChecks: 0, receiptChecked: false }
            : job,
        ),
      );
  }, [connected]);
  useEffect(() => {
    if (dialog)
      api("/canvas-api/drafts")
        .then(setDrafts)
        .catch(() => {});
  }, [dialog]);
  useEffect(() => {
    if (!connected || !pendingIdsKey) return;
    let stopped = false;
    let inFlight = false;
    const poll = async () => {
      if (inFlight || stopped) return;
      inFlight = true;
      try {
        // The IDs can stay the same while missingChecks or cancellation changes.
        const pending = latestJobs.current.filter(shouldPollJob);
        completedPrompt.current = null;
        const histories = await Promise.all(
          pending.map((job) => api("/history/" + encodeURIComponent(job.id))),
        );
        if (stopped) return;
        const queue = pending.some((job, i) => !histories[i][job.id])
          ? await api("/queue")
          : {};
        if (stopped) return;
        const updates = new Map(
          pending.map((job, i) => [
            job,
            reconcileJob(job, histories[i], queue),
          ]),
        );
        const active = updates.get(
          latestJobs.current.find((job) => job.id === activeJob),
        );
        setJobs((current) => mergePolledJobs(current, updates));
        if (active && (!pendingJob(active) || !shouldPollJob(active))) {
          progressPrompt.current = null;
          completedPrompt.current = null;
          setActiveJob(null);
          setBusy(false);
          if (active.status === "完了" && active.audio?.length)
            setAudioFile(
              active.audio.find((f) => f.type === "output") ?? active.audio[0],
            );
          if (
            active.status === "完了" &&
            runtime?.managed &&
            preferences.unloadModels
          )
            post("/canvas-api/comfy/release", {}).catch(() =>
              setError("生成は完了しましたが、モデルの解放に失敗しました。"),
            );
          setMessage(
            active.status === "完了"
              ? "生成が完了しました"
              : active.status === "未確認"
                ? "生成状態を確認できません。ノード画面の履歴を確認してください。"
                : `生成: ${active.status}`,
          );
        }
      } catch {
        if (!stopped) setMessage("接続を再確認しています…");
      } finally {
        inFlight = false;
      }
    };
    pollNow.current = poll;
    if (activeJob && completedPrompt.current === activeJob) poll();
    const timer = setInterval(poll, 2000);
    return () => {
      stopped = true;
      pollNow.current = null;
      clearInterval(timer);
    };
  }, [connected, activeJob, pendingIdsKey, runtime]);
  async function cancel(id) {
    try {
      const result = await cancelJob(api, post, id);
      setJobs((current) =>
        current.map((j) =>
          j.id === id && pendingJob(j) ? { ...j, ...result } : j,
        ),
      );
      if (activeJob === id && !pendingJob(result)) {
        setActiveJob(null);
        setBusy(false);
      }
      setMessage(
        result.cancelRequested
          ? "停止を要求しました"
          : `生成の状態: ${result.status}`,
      );
    } catch (e) {
      fail(e);
    }
  }
  function clearBindings() {
    setResultJob(null);
    setAudioFile(null);
    bindings.current = [];
    imageBindings.current = [];
    changed.current.clear();
    setBlocked({});
    setControls([]);
    setPins([]);
  }
  async function loadForeign(data) {
    await archive();
    clearBindings();
    newSource(null);
    setReferences([]);
    workflow.current = await bridge.current.call(
      data.nodes ? "load-workflow" : "load-api",
      data.nodes ? { workflow: data } : { prompt: data },
    );
    dirty.current = false;
    setCustom(true);
    setControls(workflow.current.controls || []);
  }
  async function openNodeTemplate(name) {
    try {
      if (!ready)
        throw Error(
          "ComfyUIのノード画面を読み込み中です。しばらくお待ちください。",
        );
      if (!source) throw Error("先にキャンバスへ画像を読み込んでください。");
      const image = await canvasFile();
      const prompt = templateWithImage(name, image);
      validatePrompt(prompt, info);
      await loadForeign(prompt);
      setDialog(false);
      setMode("nodes");
    } catch (e) {
      fail(e);
    }
  }
  async function refreshInfo(force = true) {
    if (monitor.current) return monitor.current.loadInfo(force);
    const fresh = await api("/object_info");
    setInfo(fresh);
    return fresh;
  }
  async function openImageTool(name, values) {
    if (!ready || !source)
      throw Error("ComfyUIの接続と入力画像を確認してください");
    const tool = imageTools.find((t) => t.id === name);
    const fresh =
      info[tool.type] && monitor.current?.isFresh(info)
        ? info
        : await refreshInfo(false);
    const image = await canvasFile();
    const mask =
      tool.mask && canvas.current.hasMask()
        ? await canvasFile(true)
        : undefined;
    const prompt = buildImageTool(name, fresh, image, values, mask);
    validatePrompt(prompt, fresh);
    const original = source;
    await loadForeign(prompt);
    // Keep the source preview bound to this exact tool graph, never guessed nodes.
    imageBindings.current = recipeImageBindings(prompt, image, mask);
    setSource(original);
    setMaskSource(mask ? imageURL({ filename: mask, type: "input" }) : null);
    setPins(
      (workflow.current.controls || [])
        .filter((c) => String(c.nodeId) === "2")
        .map((c) => c.key),
    );
    setToolsOpen(false);
    setMode("canvas");
    setMessage(tool.label + "の設定を開きました。「生成する」で実行できます");
  }
  async function canvasFile(mask = false) {
    const c = canvas.current;
    const key = c.inputKey(mask);
    const filename = await inputFile(
      key,
      () => c.imageBlob(mask, mask && !c.hasMask()),
      (mask ? "mask-" : "canvas-") + crypto.randomUUID() + ".png",
    );
    if (canvas.current?.inputKey(mask) !== key)
      throw Error("編集中の画像が変わりました。もう一度実行してください。");
    return filename;
  }
  async function uploadedReferences() {
    const names = [];
    for (const ref of references)
      names.push(
        typeof ref === "string"
          ? ref
          : await inputFile(
              ref,
              () => ref,
              `ref-${crypto.randomUUID()}-${ref.name}`,
            ),
      );
    return names;
  }

  async function validateSvgPatch(values) {
    if (!("repetitionPenalty" in values || "noRepeatNgramSize" in values))
      return;
    const url = "/canvas-api/recipes.mjs";
    const { readSvgRepetitionControls } = await import(/* @vite-ignore */ url);
    readSvgRepetitionControls(values);
  }
  async function archive() {
    let snap = null;
    let sameGraph = true;
    if (workflow.current) {
      snap = await bridge.current.call("snapshot");
      if (workflow.current?.graphId !== snap.graphId) {
        sameGraph = false;
        setReferences([]);
        clearBindings();
        newSource(null);
        setCustom(true);
      }
      if (!custom && changed.current.size) {
        const checked = inspectBindings(snap.prompt, bindings.current);
        const values = Object.fromEntries(
          [...changed.current]
            .filter((k) => !checked.blocked[k])
            .map((k) => [k, settings[k]]),
        );
        if (svgRecipe) await validateSvgPatch(values);
        snap = await bridge.current.call("patch", {
          bindings: bindings.current,
          values,
          graphId: workflow.current?.graphId,
        });
        changed.current.clear();
      }
      workflow.current = snap;
    }
    let canvasImage = null,
      canvasMask = null;
    if (source && sameGraph) {
      canvasImage = await canvasFile();
      if (!svgRecipe && canvas.current.hasMask())
        canvasMask = await canvasFile(true);
    }
    const editable = snap
      ? editableImageBindings(snap, imageBindings.current)
      : [];
    const canWriteMask = editable.some((b) => b.key === "mask");
    const needsCanvasCompile =
      !!canvasImage &&
      (!editable.some((b) => b.key === "image") ||
        (!!canvasMask && !canWriteMask));
    if (snap && canvasImage && !needsCanvasCompile) {
      const values = {
        image: canvasImage,
        imageWidth: canvas.current.size[0],
        imageHeight: canvas.current.size[1],
      };
      if (canWriteMask) values.mask = canvasMask || (await canvasFile(true));
      snap = await bridge.current.call("patch", {
        graphId: snap.graphId,
        bindings: editable,
        values,
      });
      workflow.current = snap;
    }
    return await post("/canvas-api/drafts", {
      aikimiDraft: true,
      workflow: snap?.workflow,
      family,
      settings,
      pins,
      bindings: bindings.current,
      imageBindings: imageBindings.current,
      builtWithMask: imageBindings.current.some((b) => b.key === "mask"),
      extras,
      custom: custom || (!!snap && !bindings.current.length),
      needsCanvasCompile,
      canvasImage,
      canvasMask,
      canvasReferences: ideogram && sameGraph ? await uploadedReferences() : [],
    });
  }
  async function restoreDraft(d) {
    await archive();
    clearBindings();
    workflow.current = d.workflow?.nodes
      ? await bridge.current.call("load-workflow", { workflow: d.workflow })
      : null;
    bindings.current = d.bindings || [];
    let restoredSettings = d.settings || initial;
    if (d.family === "unlimited-svg" && !d.custom && workflow.current) {
      const added = missingSvgBindings(bindings.current);
      if (added.length) {
        const { values } = inspectBindings(workflow.current.prompt, added);
        restoredSettings = { ...values, ...restoredSettings };
        bindings.current = [...bindings.current, ...added];
      }
    }
    imageBindings.current = d.imageBindings || [];
    const inputs = canvasInputs(
      workflow.current?.prompt || {},
      imageBindings.current,
    );
    const sourceFile = "canvasImage" in d ? d.canvasImage : inputs.image;
    const maskFile = "canvasMask" in d ? d.canvasMask : inputs.mask;
    setSource(
      sourceFile ? imageURL({ filename: sourceFile, type: "input" }) : null,
    );
    setMaskSource(
      maskFile ? imageURL({ filename: maskFile, type: "input" }) : null,
    );
    setReferences(d.canvasReferences || []);
    setScaleMp(
      d.family === "ideogram-4.6" &&
        d.settings?.width * d.settings?.height > 1.5 * 1024 ** 2
        ? 2
        : 1,
    );
    setSettings(restoredSettings);
    setFamily(d.family || "sdxl");
    setPins(d.pins || []);
    setExtras(d.extras || { loras: [], scale: 1, upscaler: "" });
    setControls(workflow.current?.controls || []);
    setCustom(!!workflow.current && (d.custom ?? !bindings.current.length));
    dirty.current = !workflow.current;
    if (workflow.current && d.needsCanvasCompile)
      setMessage(
        "画像・マスクを復元しました。現在のノード構成を保護するため、「新規レシピ」から編集用レシピを作成してください。",
      );
    setBlocked(
      workflow.current
        ? inspectBindings(workflow.current.prompt, bindings.current).blocked
        : {},
    );
    setDialog(false);
    setMode("canvas");
  }
  async function openDraft(id) {
    try {
      const draft = await api("/canvas-api/drafts/" + encodeURIComponent(id));
      return request("restore", draft, restoreNeeds(draft));
    } catch (e) {
      setError(e.message);
    }
  }
  async function newRecipe() {
    try {
      await archive();
      dirty.current = true;
      workflow.current = null;
      clearBindings();
      setCustom(false);
    } catch (e) {
      fail(e);
    }
  }
  async function selectFamily(value) {
    try {
      await archive();
      const url = "/canvas-api/recipes.mjs";
      const m = await import(/* @vite-ignore */ url);
      setFamily(value);
      setReferences([]);
      setScaleMp(1);
      if (isAudioFamily(value)) newSource(null);
      if (value === "unlimited-svg") {
        setMaskSource(null);
        canvas.current?.clearMask?.();
      }
      dirty.current = true;
      setCustom(false);
      clearBindings();
      workflow.current = null;
      const c = m.recipeCapabilities[value];
      setCaps(c);
      const picks = suggestModelFiles(value, info);
      setSettings((s) => {
        const next = {
          ...initial,
          prompt:
            value === "unlimited-svg" || isAudioFamily(value) || audioRecipe
              ? ""
              : s.prompt,
          negative: c.supportsNegativePrompt ? s.negative : "",
          ...c.defaults,
          checkpoint: "",
          unet: "",
          clip: "",
          vae: "",
          modelPatch: "",
          lora: "",
          denoise: 0.7,
          ...(value === "ideogram-4.6" && {
            autoSize: true,
            magicPrompt: !!picks.magicPromptLora,
            magicPromptLora: "",
          }),
          ...picks,
        };
        return source && !isAudioFamily(value)
          ? imageEditSettings(next, c.defaults)
          : next;
      });
      setExtras({ loras: [], scale: 1, upscaler: "" });
      return true;
    } catch (e) {
      fail(e);
    }
  }
  async function sync() {
    if (!ready)
      throw Error(
        "ComfyUIのノード画面を読み込み中です。しばらくお待ちください。",
      );
    if (svgRecipe && !source)
      throw Error("SVGに変換する画像を読み込んでください。");
    if (dirty.current && svgRecipe && !svgBackend)
      throw Error("ComfyUI-UnlimitedSVGの変換ノードとSaveSVGNodeが必要です。");
    if (audioRecipe && !dirty.current) {
      const url = "/canvas-api/recipes.mjs";
      const { readAudioControls } = await import(/* @vite-ignore */ url);
      readAudioControls(family, settings);
    }
    if (dirty.current && cacheOption && extras.easyCache && cacheUnavailable)
      throw Error(
        "ComfyUIにEasyCacheがありません。設定で「生成を高速化」をオフにしてください。",
      );
    if (ideogram) {
      const url = "/canvas-api/recipes.mjs";
      const { readIdeogramControls } = await import(/* @vite-ignore */ url);
      if (!dirty.current) {
        readIdeogramControls(
          autoSize
            ? { ...settings, width: undefined, height: undefined }
            : settings,
        );
      }
      if (autoSize && source) {
        const dims = sourceSize || canvas.current?.size;
        if (dims?.[0] > 0 && dims?.[1] > 0) {
          const alignedW = Math.max(Math.floor(dims[0] / 32) * 32, 32);
          const alignedH = Math.max(Math.floor(dims[1] / 32) * 32, 32);
          try {
            readIdeogramControls({ width: alignedW, height: alignedH });
          } catch {
            throw Error(
              `元画像のサイズ（${dims[0]}×${dims[1]}、調整後 ${alignedW}×${alignedH}）は自動サイズでは Ideogram 4.6 の対応範囲外です。手動サイズに切り替えてください。`,
            );
          }
        }
      }
    }
    let current;
    const imageValues = {};
    let editable = [];
    if (source && !dirty.current) {
      current = await bridge.current.call("snapshot");
      if (current.graphId !== workflow.current?.graphId)
        throw Error(
          "別のワークフローに切り替わりました。ノード画面から戻ってください。",
        );
      editable = editableImageBindings(current, imageBindings.current);
      const canWriteMask = editable.some((b) => b.key === "mask");
      if (!editable.some((b) => b.key === "image"))
        throw Error(
          "このグラフの画像入力は未指定です。画像を使う新しいレシピを作成するか、ノード画面で指定してください。",
        );
      if (!svgRecipe && canvas.current.hasMask() && !canWriteMask)
        throw Error(
          "このレシピにはマスク処理がありません。「新規レシピ」で現在のグラフを保存すると、マスクを組み込めます。",
        );
      const values = {
        image: await canvasFile(),
        imageWidth: canvas.current.size[0],
        imageHeight: canvas.current.size[1],
      };
      if (canWriteMask) values.mask = await canvasFile(true);
      for (const b of editable)
        if (current.prompt[b.nodeId].inputs[b.input] !== values[b.key])
          imageValues[b.key] = values[b.key];
    }
    if (dirty.current) {
      const s = {
        ...settings,
        denoise: source && family === "sdxl" ? settings.denoise : 1,
      };
      if (ideogram) {
        delete s.checkpoint;
        delete s.modelPatch;
        delete s.lora;
        if (autoSize) {
          delete s.width;
          delete s.height;
        }
        if (s.magicPrompt && !s.magicPromptLora)
          throw Error("設定でMagic Prompt LoRAを選択してください。");
        if (s.magicPrompt && !ideogramSupport.magicPrompt)
          throw Error("Magic Promptに必要なノードがありません。");
        if (references.length + Number(!!source) > 50)
          throw Error("編集元と参照画像は合計50枚までです。");
        s.references = await uploadedReferences();
      }
      let maskFile;
      if (source) {
        s.image = await canvasFile();
        if (!svgRecipe && canvas.current.hasMask()) {
          maskFile = await canvasFile(true);
          s.mask = caps?.supportsMask ? maskFile : false;
        }
      }
      const recipeURL = "/canvas-api/recipes.mjs";
      const { buildRecipe } = await import(/* @vite-ignore */ recipeURL);
      const basePrompt = buildRecipe(
        family,
        svgRecipe ? { ...s, backend: svgBackend } : s,
      );
      let prompt =
        svgRecipe || audioRecipe
          ? basePrompt
          : augmentRecipe(basePrompt, extras, family);
      if (maskFile)
        prompt = compositeMasked(prompt, {
          image: s.image,
          mask: maskFile,
          width: canvas.current.size[0],
          height: canvas.current.size[1],
        });
      validatePrompt(prompt, info);
      imageBindings.current = recipeImageBindings(prompt, s.image, maskFile);
      bindings.current = recipeBindings(basePrompt);
      workflow.current = await bridge.current.call("load-api", { prompt });
      dirty.current = false;
    } else {
      const values = custom
        ? {}
        : Object.fromEntries(
            [...changed.current]
              .filter((k) => !blocked[k])
              .map((k) => [k, settings[k]]),
          );
      Object.assign(values, imageValues);
      if (svgRecipe) await validateSvgPatch(values);
      const snap = Object.keys(values).length
        ? await bridge.current.call("patch", {
            graphId: workflow.current?.graphId,
            bindings: [...bindings.current, ...editable],
            values,
          })
        : current || (await bridge.current.call("snapshot"));
      if (snap.graphId !== workflow.current?.graphId)
        throw Error(
          "別のワークフローに切り替わりました。ノード画面から戻ってください。",
        );
      workflow.current = snap;
    }
    changed.current.clear();
    return workflow.current;
  }
  async function switchMode(next) {
    if (next === mode) return;
    setShowHistory(false);
    setError("");
    try {
      if (next === "nodes") {
        const hasDraft =
          source ||
          settings.prompt ||
          settings.negative ||
          settings.checkpoint ||
          settings.unet ||
          settings.clip ||
          settings.vae ||
          changed.current.size;
        if ((!svgRecipe || source) && (workflow.current || hasDraft))
          await sync();
        setMode("nodes");
      } else {
        if (!ready) {
          setMode("canvas");
          return;
        }
        const snap = await bridge.current.call("snapshot");
        const oldInputs = canvasInputs(
          workflow.current?.prompt || {},
          imageBindings.current,
        );
        const newInputs = canvasInputs(snap.prompt, imageBindings.current);
        if (
          workflow.current?.graphId === snap.graphId &&
          JSON.stringify(oldInputs) !== JSON.stringify(newInputs)
        ) {
          setSource(
            newInputs.image
              ? imageURL({ filename: newInputs.image, type: "input" })
              : null,
          );
          setMaskSource(
            newInputs.mask
              ? imageURL({ filename: newInputs.mask, type: "input" })
              : null,
          );
        }
        if (workflow.current?.graphId !== snap.graphId) {
          clearBindings();
          setReferences([]);
          newSource(null);
        }
        workflow.current = snap;
        setControls(workflow.current.controls || []);
        const checked = inspectBindings(
          workflow.current.prompt,
          bindings.current,
        );
        setSettings((s) => ({ ...s, ...checked.values }));
        setBlocked(checked.blocked);
        setCustom(!bindings.current.length);
        dirty.current = false;
        changed.current.clear();
        setMode("canvas");
      }
    } catch (e) {
      fail(e);
    }
  }
  async function generate() {
    setBusy(true);
    setError("");
    try {
      const snap = await sync();
      validatePrompt(snap.prompt, info);
      progressPrompt.current = null;
      completedPrompt.current = null;
      setProgress("");
      const result = await post("/prompt", {
        prompt: snap.prompt,
        client_id: clientId,
        extra_data: {
          extra_pnginfo: { workflow: snap.workflow },
          aikimi: {
            family: custom ? "カスタム" : family,
            prompt: custom ? "" : settings.prompt,
          },
        },
      });
      if (!result.prompt_id) throw Error(JSON.stringify(result));
      setResultJob(source ? null : result.prompt_id);
      setJobs((j) => [
        {
          id: result.prompt_id,
          status: "生成中",
          family: custom ? "カスタム" : family,
          prompt: custom ? "" : settings.prompt,
          ...(result.orime_saved === true
            ? { hasGraph: true }
            : { workflow: snap.workflow, api: snap.prompt }),
          images: [],
          created: Date.now(),
        },
        ...j,
      ]);
      progressPrompt.current = result.prompt_id;
      setActiveJob(result.prompt_id);
      setMessage("生成中…");
    } catch (e) {
      fail(e);
    }
  }
  async function save() {
    try {
      const d = await archive();
      let out = d;
      if (d.workflow && !d.needsCanvasCompile) {
        out = structuredClone(d.workflow);
        out.extra ??= {};
        const { workflow: _, id, created, ...metadata } = d;
        out.extra.aikimi = metadata;
      }
      download(out.nodes ? "orime-workflow.json" : "orime-draft.json", out);
      setMessage("編集内容を保存しました");
    } catch (e) {
      fail(e);
    }
  }
  async function importWorkflow(f) {
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (data.nodes && data.extra?.aikimi)
        return request("restore", { ...data.extra.aikimi, workflow: data });
      if (data.aikimiDraft) return request("restore", data, restoreNeeds(data));
      return request("import", data);
    } catch (e) {
      fail(e);
    }
  }
  async function editControl(c, value) {
    try {
      const snap = await bridge.current.call("patch", {
        graphId: workflow.current?.graphId,
        bindings: [c],
        values: { [c.key]: value },
      });
      const keys = bindings.current
        .filter(
          (b) =>
            String(b.nodeId) === String(c.nodeId) &&
            b.type === c.type &&
            b.input === c.input,
        )
        .map((b) => b.key);
      for (const key of keys) changed.current.delete(key);
      if (keys.length)
        setSettings((current) => ({
          ...current,
          ...Object.fromEntries(keys.map((key) => [key, value])),
        }));
      workflow.current = snap;
      setControls(snap.controls || []);
    } catch (e) {
      fail(e);
    }
  }
  function newSource(value, applyEditDefaults = true) {
    setResultJob(null);
    setCompare(false);
    setMaskSource(null);
    if (value !== source) setSourceSize(null);
    setSource(value);
    if (!workflow.current) {
      if (applyEditDefaults && value && !source)
        setSettings((s) => imageEditSettings(s, caps?.defaults));
      dirty.current = true;
      setCustom(false);
    }
  }
  async function fetchImageData(image) {
    const response = await fetch(imageURL(image));
    if (!response.ok)
      throw Error("画像を読み込めません。保存先を確認してください。");
    return decodeImage(normalizeImageBlob(image, await response.blob()));
  }
  async function decodeImage(blob) {
    const image = new Image();
    const url = URL.createObjectURL(blob);
    try {
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = () =>
          reject(
            Error(
              "画像を読み込めませんでした。PNG・JPEGなどの画像を選んでください。",
            ),
          );
        image.src = url;
      });
      if (image.width < 1 || image.height < 1)
        throw Error("画像の幅と高さは1ピクセル以上にしてください。");
      if (image.width * image.height > 21_000_000)
        throw Error("編集画像は21MP以下にしてください。");
      return image;
    } finally {
      image.onload = image.onerror = null;
      URL.revokeObjectURL(url);
    }
  }
  async function openFile(file) {
    if (!file?.type.startsWith("image/")) return;
    try {
      if (file.size > 64 * 1024 * 1024)
        throw Error("画像は64MB以下にしてください。");
      await startEdit(await decodeImage(file));
    } catch (error) {
      setError(error.message);
    }
  }
  async function adopt(image) {
    const data = await fetchImageData(image);
    if (audioRecipe && !(await selectFamily("sdxl"))) return;
    await startEdit(data);
  }
  async function startEdit(data) {
    if (
      !custom &&
      workflow.current &&
      !imageBindings.current.some((b) => b.key === "image")
    ) {
      const draft = await archive();
      if (!draft.custom) {
        workflow.current = null;
        clearBindings();
        dirty.current = true;
      }
    }
    setError("");
    newSource(data);
    setShowHistory(false);
  }
  async function convertToSvg(image) {
    const data = await fetchImageData(image);
    if (!(await selectFamily("unlimited-svg")))
      throw Error("SVG変換レシピに切り替えられませんでした。");
    newSource(data, false);
    setShowHistory(false);
    setMode("canvas");
  }
  const modelOptions = (type, input) => inputChoices(info, type, input);
  const samplerOptions = modelOptions("KSampler", "sampler_name");
  const samplers = samplerOptions.length
    ? samplerOptions
    : modelOptions("KSamplerSelect", "sampler_name");
  const deviceField = ideogram && (
    <label className="field-row">
      テキストエンコーダー配置
      <select
        value={settings.clipDevice ?? "default"}
        disabled={!!blocked.clipDevice}
        onChange={(e) => update("clipDevice", e.target.value)}
      >
        <option value="default">default</option>
        <option value="cpu">cpu</option>
      </select>
    </label>
  );
  const presets = sizePresetsFor(caps, ideogram ? scaleMp : 1);
  function applyPreset([, width, height]) {
    update("width", width);
    update("height", height);
  }
  function selectMegapixels(mp) {
    const ratio = settings.width / settings.height || 1;
    const distance = ([label]) => {
      const [w, h] = label.split(":").map(Number);
      return Math.abs(Math.log(w / h / ratio));
    };
    const closest = sizePresetsFor(caps, mp).reduce((a, b) =>
      distance(a) <= distance(b) ? a : b,
    );
    setScaleMp(mp);
    applyPreset(closest);
  }
  const seedControl = (
    <label className="field-row">
      シード値
      <div className="seed">
        <input
          aria-label="シード値"
          disabled={!!blocked.seed}
          type="number"
          min="0"
          value={settings.seed}
          onChange={(e) => update("seed", +e.target.value)}
        />
        <button
          disabled={!!blocked.seed}
          title="シードをランダムにする"
          onClick={() => update("seed", Math.floor(Math.random() * 2 ** 32))}
        >
          <Dices size={19} />
        </button>
      </div>
    </label>
  );
  const player = audioFile && mode === "canvas" && (
    <AudioPlayer
      key={imageURL(audioFile)}
      file={audioFile}
      onClose={() => setAudioFile(null)}
    />
  );
  const selections = [
    ["checkpoint", "チェックポイント", "CheckpointLoaderSimple", "ckpt_name"],
    ["unet", "生成モデル", "UNETLoader", "unet_name"],
    svgRecipe && svgBackend === "jtydhr88"
      ? ["clip", "SVG変換モデル", "UnlimitedSVGLoader", "model_name"]
      : ["clip", "テキストエンコーダー", "CLIPLoader", "clip_name"],
    ["vae", "VAE", "VAELoader", "vae_name"],
    ["magicPromptLora", "Magic Prompt LoRA（任意）", "LoraLoader", "lora_name"],
    ["modelPatch", "Anima マスク編集用パッチ", "ModelPatchLoader", "name"],
    ["lora", "MOSS 画像編集用LoRA", "LoraLoaderModelOnly", "lora_name"],
  ];
  useEffect(() => {
    const mobile = window.matchMedia("(max-width: 760px)");
    const closeHistory = () => setShowHistory(false);
    mobile.addEventListener("change", closeHistory);
    return () => mobile.removeEventListener("change", closeHistory);
  }, []);
  const keyDown = useLatest((event) => {
    if (waiting) {
      if (event.key === "Escape") setWaiting(null);
      return;
    }
    if (event.key === "Escape") {
      if (dialog) {
        setDialog(false);
        return;
      }
      if (toolsOpen) {
        setToolsOpen(false);
        return;
      }
      if (showHistory && !preview) {
        setShowHistory(false);
        return;
      }
    }
    if (mode !== "canvas" || dialog || toolsOpen || preview || showHistory)
      return;
    const action = shortcutAction(event);
    if (!action) return;
    event.preventDefault();
    if (action === "generate" && canRun) request("generate");
    if (action === "save" && !busy) request("save", null, archiveNeeds);
    if (!source) return;
    if (
      svgRecipe &&
      ["brush", "erase", "undo", "redo", "smaller", "larger"].includes(action)
    )
      return;
    if (["brush", "erase", "hand"].includes(action)) setTool(action);
    if (action === "undo") canvas.current?.undo();
    if (action === "redo") canvas.current?.redo();
    if (action === "fit") canvas.current?.fit();
    if (action === "smaller") setBrush((v) => Math.max(4, v - 4));
    if (action === "larger") setBrush((v) => Math.min(180, v + 4));
  });
  useEffect(() => {
    const handler = (event) => keyDown.current(event);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);
  const onPreview = useStableEvent(() => setPreview(result.key));
  const onAdopt = useStableEvent(() => adopt(result.image).catch(fail));
  const onDismissResult = useStableEvent(() => setResultJob(null));
  const onSource = useStableEvent(newSource);
  const onOpenFile = useStableEvent(openFile);
  const onRemove = useStableEvent(() => request("remove", null, archiveNeeds));
  const requestFromHistory = useStableEvent(request);
  const cancelFromHistory = useStableEvent(cancel);
  const audioUrl = audioFile && imageURL(audioFile);
  return (
    <main>
      <header inert={!!waiting}>
        <h1 title="Orime — ComfyUI Canvas">
          <svg
            width="26"
            height="26"
            viewBox="0 0 28 28"
            fill="none"
            aria-hidden="true"
          >
            <path d="M2 9 14 2l12 7-12 7z" fill="currentColor" />
            <path
              d="m2 13 12 7 12-7v4l-12 7-12-7z"
              fill="currentColor"
              opacity=".55"
            />
          </svg>
          Orime <small className="brand-description">ComfyUI Canvas</small>
        </h1>
        <div className="mode-switch">
          <button
            className={mode === "canvas" ? "active" : ""}
            aria-pressed={mode === "canvas"}
            onClick={() => switchMode("canvas")}
          >
            <PanelsTopLeft size={16} />
            キャンバス
          </button>
          <button
            className={mode === "nodes" ? "active" : ""}
            aria-pressed={mode === "nodes"}
            onClick={() => request("nodes")}
          >
            <Workflow size={16} />
            ノード
          </button>
        </div>
        <div className="header-actions">
          {!audioRecipe && (
            <button
              aria-label="画像ツール"
              title="画像ツール"
              disabled={!canRun || mode !== "canvas"}
              onClick={() => request("tools")}
            >
              <SlidersHorizontal size={18} />
              画像ツール
            </button>
          )}
          <button
            disabled={busy}
            onClick={() => request("save", null, archiveNeeds)}
            title="ワークフロー・下書きを保存 (Ctrl+S)"
          >
            <Save size={18} />
            保存
          </button>
          <button onClick={() => setDialog(true)} title="設定">
            <Settings size={18} />
            設定
          </button>
          {mode === "canvas" && (
            <button
              className="history-toggle"
              aria-controls="history"
              aria-expanded={!historyHidden}
              title={historyHidden ? "履歴を表示" : "履歴を折りたたむ"}
              onClick={() => setHistoryHidden((value) => !value)}
            >
              <PanelRight size={18} />
            </button>
          )}
          <ShutdownButton onStopped={onShutdown} />
        </div>
      </header>
      <div
        inert={!!waiting}
        className={`workspace${mode === "nodes" ? " node-mode" : ""}${historyHidden ? " history-hidden" : ""}`}
      >
        <aside className="inspector">
          <div className="inspector-fields">
            {!custom && (
              <>
                <label className="field-row family-row">
                  モデル
                  <select
                    value={family}
                    onChange={(e) =>
                      request("family", e.target.value, archiveNeeds)
                    }
                  >
                    {families.map(([id, name]) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                {(!audioRecipe || music) && (
                  <button
                    className="model-summary"
                    onClick={() => setDialog(true)}
                    title={
                      settings.checkpoint ||
                      settings.unet ||
                      settings.clip ||
                      "モデルファイルを選択"
                    }
                  >
                    <Layers size={15} />
                    <span>
                      {settings.checkpoint ||
                        settings.unet ||
                        settings.clip ||
                        "モデルファイルを選択"}
                    </span>
                    <Settings size={14} />
                  </button>
                )}
              </>
            )}
            {workflow.current && (
              <div className="custom-note">
                {custom ? "カスタムグラフ" : "ノード連携中"}
                <button
                  title="現在のグラフを保存して新しいレシピへ"
                  onClick={() => request("recipe", null, archiveNeeds)}
                >
                  新規レシピ
                </button>
              </div>
            )}
            {ideogram && connected && !ideogramSupport.supported && (
              <div className="binding-note">
                Ideogram 4.6 には ComfyUI v0.48.0 以降が必要です。
                <button onClick={() => refreshInfo().catch(fail)}>
                  接続を更新
                </button>
              </div>
            )}
            {svgRecipe && (
              <fieldset>
                {!source && <p>SVGに変換する画像を読み込んでください。</p>}
                {connected && !svgBackend && (
                  <div className="binding-note">
                    ComfyUI-UnlimitedSVGとSaveSVGNodeを導入してください。
                    <div className="svg-links">
                      <a
                        href="https://github.com/Nynxz/ComfyUI-UnlimitedSVG"
                        target="_blank"
                        rel="noreferrer"
                      >
                        Nynxz版 ↗
                      </a>
                      <a
                        href="https://github.com/jtydhr88/ComfyUI-UnlimitedSVG"
                        target="_blank"
                        rel="noreferrer"
                      >
                        jtydhr88版 ↗
                      </a>
                      <button onClick={() => refreshInfo().catch(fail)}>
                        接続を更新
                      </button>
                    </div>
                  </div>
                )}
                <div className="svg-presets">
                  {[
                    ["図表・CAD (0)", 0],
                    ["写真・自然画 (0.6)", 0.6],
                  ].map(([name, value]) => (
                    <button
                      key={value}
                      disabled={!!blocked.temperature}
                      onClick={() => update("temperature", value)}
                    >
                      {name}
                    </button>
                  ))}
                </div>
                <Field
                  label="温度"
                  type="number"
                  min="0"
                  max="2"
                  step=".05"
                  value={settings.temperature}
                  disabled={!!blocked.temperature}
                  onChange={(v) => update("temperature", v)}
                />
                <Field
                  label="最大トークン数"
                  type="number"
                  min={svgBackend === "jtydhr88" ? 1 : 64}
                  max="32768"
                  value={settings.maxTokens}
                  disabled={!!blocked.maxTokens}
                  onChange={(v) => update("maxTokens", v)}
                />
                <Field
                  label="シード値"
                  type="number"
                  min="0"
                  value={settings.seed}
                  disabled={!!blocked.seed}
                  onChange={(v) => update("seed", v)}
                />
                {svgBackend === "nynxz" && (
                  <details>
                    <summary>詳細設定</summary>
                    <Field
                      name="repetitionPenalty"
                      label="反復ペナルティ"
                      title="1で無効。1より大きくすると繰り返しを抑えます。"
                      type="number"
                      min={0.5}
                      max={2}
                      step={0.01}
                      value={settings.repetitionPenalty ?? 1}
                      disabled={!!blocked.repetitionPenalty}
                      onChange={(v) => update("repetitionPenalty", v)}
                    />
                    <Field
                      name="noRepeatNgramSize"
                      label="反復禁止長"
                      title="繰り返しを禁止するトークン列の長さ。0で無効。"
                      type="number"
                      min={0}
                      max={64}
                      step={1}
                      value={settings.noRepeatNgramSize ?? 0}
                      disabled={!!blocked.noRepeatNgramSize}
                      onChange={(v) => update("noRepeatNgramSize", v)}
                    />
                    <label className="field-row">
                      処理解像度
                      <select
                        disabled={!!blocked.imageSize}
                        value={settings.imageSize}
                        onChange={(e) =>
                          update("imageSize", Number(e.target.value))
                        }
                      >
                        {[2048, 1280, 1024].map((size) => (
                          <option key={size}>{size}</option>
                        ))}
                      </select>
                    </label>
                    {[
                      ["cropToAspect", "元比率にトリミング"],
                      ["autoCloseSvg", "未完了SVG自動クローズ"],
                    ].map(([key, label]) => (
                      <label key={key} className="field-row">
                        {label}
                        <input
                          type="checkbox"
                          checked={settings[key]}
                          disabled={!!blocked[key]}
                          onChange={(e) => update(key, e.target.checked)}
                        />
                      </label>
                    ))}
                  </details>
                )}
              </fieldset>
            )}
            {audioRecipe && (
              <AudioControls
                music={music}
                settings={settings}
                blocked={blocked}
                update={update}
                info={connected && catalogReady ? info : null}
                seed={seedControl}
              />
            )}
            {!custom && !svgRecipe && !audioRecipe && (
              <fieldset>
                <label className="prompt-field">
                  プロンプト
                  <textarea
                    disabled={!!blocked.prompt}
                    value={settings.prompt}
                    placeholder="生成したい画像の内容を入力…"
                    onChange={(e) => update("prompt", e.target.value)}
                  />
                </label>
                {caps?.supportsNegativePrompt !== false && (
                  <details>
                    <summary>ネガティブプロンプト</summary>
                    <textarea
                      disabled={!!blocked.negative}
                      aria-label="ネガティブプロンプト"
                      value={settings.negative}
                      onChange={(e) => update("negative", e.target.value)}
                    />
                  </details>
                )}
                {ideogram && source && (
                  <label className="toggle-row">
                    <input
                      type="checkbox"
                      checked={autoSize}
                      disabled={topologyLocked}
                      onChange={(e) => update("autoSize", e.target.checked)}
                    />
                    元画像サイズに合わせる
                  </label>
                )}
                <div className="field-row size-row">
                  画像サイズ
                  <div className="two-inputs">
                    <input
                      aria-label="幅"
                      disabled={!!blocked.width || fixedSize}
                      type="number"
                      min={
                        caps?.defaults.minDimension ?? caps?.defaults.step ?? 8
                      }
                      max={caps?.defaults.maxDimension ?? 8192}
                      step={caps?.defaults.step ?? 8}
                      value={
                        fixedSize && sourceSize ? sourceSize[0] : settings.width
                      }
                      onChange={(e) => update("width", +e.target.value)}
                    />
                    <span>×</span>
                    <input
                      aria-label="高さ"
                      disabled={!!blocked.height || fixedSize}
                      type="number"
                      min={
                        caps?.defaults.minDimension ?? caps?.defaults.step ?? 8
                      }
                      max={caps?.defaults.maxDimension ?? 8192}
                      step={caps?.defaults.step ?? 8}
                      value={
                        fixedSize && sourceSize
                          ? sourceSize[1]
                          : settings.height
                      }
                      onChange={(e) => update("height", +e.target.value)}
                    />
                  </div>
                </div>
                {!fixedSize && (
                  <div className="size-presets">
                    {ideogram && (
                      <div className="preset-buttons" aria-label="目標画素数">
                        {[1, 2].map((mp) => (
                          <button
                            key={mp}
                            aria-pressed={scaleMp === mp}
                            disabled={!!blocked.width || !!blocked.height}
                            onClick={() => selectMegapixels(mp)}
                          >
                            {mp}MP
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="preset-buttons" aria-label="画像の縦横比">
                      {presets.map((preset) => {
                        const [label, w, h] = preset;
                        return (
                          <button
                            key={label}
                            title={`${w} × ${h}`}
                            disabled={!!blocked.width || !!blocked.height}
                            aria-pressed={
                              settings.width === w && settings.height === h
                            }
                            onClick={() => applyPreset(preset)}
                          >
                            <i
                              aria-hidden="true"
                              style={{
                                width: (18 * w) / Math.max(w, h),
                                height: (18 * h) / Math.max(w, h),
                              }}
                            />
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                <div
                  className={
                    caps?.supportsCfg === false ? "" : "parameter-pair"
                  }
                >
                  <Field
                    disabled={!!blocked.steps || custom}
                    label="ステップ数"
                    type="number"
                    min="1"
                    max={ideogram ? 200 : 150}
                    value={settings.steps}
                    onChange={(v) => update("steps", v)}
                  />
                  {caps?.supportsCfg !== false && (
                    <Field
                      label="CFG"
                      type="number"
                      min="0"
                      max="30"
                      step=".1"
                      disabled={!!blocked.cfg || custom}
                      value={settings.cfg}
                      onChange={(v) => update("cfg", v)}
                    />
                  )}
                </div>
                {seedControl}
                {source && family === "sdxl" && (
                  <Field
                    disabled={!!blocked.denoise || custom}
                    label="変更の強さ"
                    type="number"
                    min="0"
                    max="1"
                    step=".05"
                    value={settings.denoise}
                    onChange={(v) => update("denoise", v)}
                  />
                )}
                <details className="sampling-options">
                  <summary>
                    サンプリング{" "}
                    <small>
                      {settings.sampler_name || caps?.defaults?.sampler_name}
                    </small>
                  </summary>
                  {[
                    ["sampler_name", "サンプラー"],
                    ["scheduler", "スケジュール"],
                  ]
                    .filter(
                      ([key]) =>
                        key !== "scheduler" || caps?.supportsCfg !== false,
                    )
                    .map(([key, label]) => (
                      <label className="field-row" key={key}>
                        {label}
                        <select
                          disabled={!!blocked[key]}
                          value={settings[key] || caps?.defaults?.[key] || ""}
                          onChange={(e) => update(key, e.target.value)}
                        >
                          {(key === "sampler_name"
                            ? samplers
                            : modelOptions("KSampler", key)
                          ).map((v) => (
                            <option key={v}>{v}</option>
                          ))}
                        </select>
                      </label>
                    ))}
                </details>
                {ideogram && (
                  <>
                    <label className="toggle-row">
                      <input
                        type="checkbox"
                        checked={!!settings.magicPrompt}
                        disabled={topologyLocked}
                        onChange={(e) =>
                          update("magicPrompt", e.target.checked)
                        }
                      />
                      Magic Prompt（自動拡張）
                    </label>
                    {settings.magicPrompt && !settings.magicPromptLora && (
                      <button onClick={() => setDialog(true)}>
                        設定でMagic Prompt LoRAを選択
                      </button>
                    )}
                    {source && (
                      <label className="toggle-row">
                        <input
                          type="checkbox"
                          checked={settings.snapback !== false}
                          disabled={topologyLocked}
                          onChange={(e) => update("snapback", e.target.checked)}
                        />
                        Snapback（未変更ピクセル復元）
                      </label>
                    )}
                    <details>
                      <summary>詳細設定</summary>
                      {[
                        ["mu", "平均 (mu)", -10, 10, 0.05],
                        ["std", "標準偏差 (std)", 0.1, 5, 0.05],
                        ["alpha", "解像度補正 (alpha)", 0, 2, 0.05],
                        ...(source && settings.snapback
                          ? [
                              ["snapbackThreshold", "しきい値", 0, 255, 0.5],
                              ["snapbackBlur", "ぼかし", 0, 64, 0.5],
                              ["snapbackFeather", "フェザー", 0, 512, 1],
                            ]
                          : []),
                      ].map(([key, label, min, max, step]) => (
                        <Field
                          key={key}
                          label={label}
                          type="number"
                          min={min}
                          max={max}
                          step={step}
                          value={settings[key]}
                          disabled={!!blocked[key]}
                          onChange={(v) => update(key, v)}
                        />
                      ))}
                      {source && settings.snapback && (
                        <label className="toggle-row">
                          <input
                            type="checkbox"
                            checked={settings.snapbackShadeMatch}
                            disabled={!!blocked.snapbackShadeMatch}
                            onChange={(e) =>
                              update("snapbackShadeMatch", e.target.checked)
                            }
                          />
                          色味合わせ
                        </label>
                      )}
                      {deviceField}
                    </details>
                    <input
                      hidden
                      type="file"
                      accept="image/*"
                      multiple
                      ref={referencePicker}
                      onChange={(e) => {
                        const files = Array.from(e.target.files);
                        e.target.value = "";
                        if (
                          references.length + files.length + Number(!!source) >
                          50
                        )
                          return setError(
                            "編集元と参照画像は合計50枚までです。",
                          );
                        setReferences([...references, ...files]);
                      }}
                    />
                    <button
                      disabled={topologyLocked || busy}
                      onClick={() => referencePicker.current.click()}
                    >
                      参照画像を追加
                    </button>
                    {references.length > 0 && (
                      <ol className="reference-list">
                        {references.map((reference, i) => (
                          <ReferenceThumbnail
                            key={i}
                            reference={reference}
                            number={i + (source ? 2 : 1)}
                            locked={topologyLocked || busy}
                            onRemove={() =>
                              setReferences((refs) =>
                                refs.filter((_, index) => index !== i),
                              )
                            }
                          />
                        ))}
                      </ol>
                    )}
                    {topologyLocked && (
                      <small className="binding-note">
                        自動サイズ・参照画像・機能の切替は新規レシピで変更できます。
                      </small>
                    )}
                  </>
                )}
                <button
                  className="extras-summary"
                  onClick={() => setDialog(true)}
                >
                  LoRA・拡大{" "}
                  <small>
                    {cacheEnabled && "高速 · "}
                    {extras.loras.filter((l) => l.name).length}件 ·{" "}
                    {extras.scale}×{extras.upscaler ? " + 超解像" : ""}
                  </small>
                </button>
              </fieldset>
            )}
            {source &&
              !svgRecipe &&
              !custom &&
              caps?.supportsMask === false && (
                <p className="binding-note">
                  塗った範囲は生成後に合成します。範囲外は元画像を保持します。
                </p>
              )}
            {Object.keys(blocked).length > 0 && (
              <p className="binding-note">
                {Object.entries(blocked)
                  .map(([k, v]) => `${k}: ${v}`)
                  .join(" / ")}
              </p>
            )}
            {controls.length > 0 && (
              <section className="pinned-controls">
                {controls
                  .filter((c) => pins.includes(c.key))
                  .map((c) => (
                    <label className="field-row" key={c.key} title={c.label}>
                      <span className="control-label">
                        {labels[c.input] || c.label}
                      </span>
                      {c.linked ? (
                        <small>ノードから制御中</small>
                      ) : c.choices ? (
                        <select
                          value={c.value}
                          onChange={(e) =>
                            editControl(
                              c,
                              matchComboValue(c.choices, e.target.value),
                            )
                          }
                        >
                          {c.choices.map((v) => (
                            <option key={v} value={v}>
                              {v}
                            </option>
                          ))}
                        </select>
                      ) : typeof c.value === "boolean" ? (
                        <input
                          type="checkbox"
                          checked={c.value}
                          onChange={(e) => editControl(c, e.target.checked)}
                        />
                      ) : typeof c.value === "number" ? (
                        <input
                          type="number"
                          value={c.value}
                          min={c.min}
                          max={c.max}
                          step="any"
                          onChange={(e) => editControl(c, +e.target.value)}
                        />
                      ) : (
                        <textarea
                          value={c.value}
                          onChange={(e) => editControl(c, e.target.value)}
                        />
                      )}
                    </label>
                  ))}
                <details>
                  <summary>ノード入力を簡易画面に追加</summary>
                  <div className="control-groups">
                    {controlGroups(controls).map((g) => (
                      <button
                        key={g.id}
                        onClick={() =>
                          setPins((p) => [...new Set([...p, ...g.keys])])
                        }
                      >
                        {g.label}
                      </button>
                    ))}
                  </div>
                  <input
                    aria-label="ノード入力を検索"
                    placeholder="ノード名・設定名で検索"
                    value={controlSearch}
                    onChange={(e) => setControlSearch(e.target.value)}
                  />
                  {matchingControls(controls, controlSearch).map((c) => (
                    <label className="pin-choice" key={c.key}>
                      <input
                        type="checkbox"
                        checked={pins.includes(c.key)}
                        onChange={(e) =>
                          setPins((p) =>
                            e.target.checked
                              ? [...p, c.key]
                              : p.filter((k) => k !== c.key),
                          )
                        }
                      />
                      {c.label}
                    </label>
                  ))}
                </details>
              </section>
            )}
          </div>
          <div className="inspector-actions">
            <button
              className="primary generate"
              title="生成する (Ctrl+Enter)"
              disabled={!canRun}
              onClick={() => request("generate")}
            >
              <Sparkles size={21} />
              {busy ? (activeJob && progress) || "生成中…" : "生成する"}
              {!busy && <kbd aria-hidden="true">Ctrl ↵</kbd>}
            </button>
            {activeJob && (
              <button onClick={() => cancel(activeJob)}>
                <Square size={15} />
                停止
              </button>
            )}
          </div>
        </aside>
        {audioRecipe ? (
          <AudioEditor
            music={music}
            settings={settings}
            blocked={blocked}
            update={update}
          >
            {player}
          </AudioEditor>
        ) : (
          <Canvas
            ref={canvas}
            frameSize={frameSize}
            result={result}
            onPreview={onPreview}
            onAdopt={onAdopt}
            onDismissResult={onDismissResult}
            maskEnabled={!svgRecipe}
            maskHistoryMiB={preferences?.maskHistoryMiB}
            pasteActive={
              mode === "canvas" &&
              !waiting &&
              !dialog &&
              !toolsOpen &&
              !preview &&
              !showHistory
            }
            source={source}
            maskSource={maskSource}
            onDimensions={setSourceSize}
            onSource={onSource}
            onOpenFile={onOpenFile}
            onRemove={onRemove}
            onError={fail}
            tool={tool}
            setTool={setTool}
            brush={brush}
            setBrush={setBrush}
            compare={compare}
            setCompare={setCompare}
          />
        )}
        {!audioRecipe && player}
        <aside
          id="history"
          className={"history " + (showHistory ? "mobile-open" : "")}
        >
          <h2>
            <History size={16} />
            履歴
            {!!jobs.length && <small>{jobs.length}</small>}
            <button
              className="mobile-only"
              onClick={() => setShowHistory(false)}
              title="履歴を閉じる"
            >
              <X size={16} />
            </button>
          </h2>
          {jobs.length === 0 && (
            <p className="history-empty">まだ履歴はありません</p>
          )}
          {history.map((job) => (
            <HistoryItem
              key={job.id}
              job={job}
              audioUrl={audioUrl}
              resultKey={result?.key}
              connected={connected}
              request={requestFromHistory}
              cancel={cancelFromHistory}
            />
          ))}
        </aside>
        {loadNodes && (connected || ready) && (
          <iframe
            ref={iframe}
            className={"node-frame " + (mode === "nodes" ? "visible" : "")}
            src="/nodes"
            title="ComfyUI ノードエディター"
            inert={mode !== "nodes"}
            tabIndex={mode === "nodes" ? 0 : -1}
          />
        )}
      </div>
      {error && (
        <div role="alert" className="error" inert={!!waiting}>
          <span>{error}</span>
          <button title="閉じる" onClick={() => setError("")}>
            <X size={18} />
          </button>
        </div>
      )}
      <footer inert={!!waiting}>
        <span className={"status-dot " + (connected ? "online" : "")} />
        <span className="status-message" role="status">
          {(busy && activeJob && progress) || message}
        </span>
        {mode === "canvas" && (
          <button
            className="mobile-only"
            aria-controls="history"
            aria-expanded={showHistory}
            onClick={() => setShowHistory((v) => !v)}
          >
            <History size={15} />
            履歴
          </button>
        )}
        <span className="footer-right">
          {ready ? "ノード連携準備完了" : ""}
        </span>
      </footer>
      {previewIndex !== -1 && (
        <ResultPreview
          image={outputs[previewIndex].image}
          index={previewIndex}
          count={outputs.length}
          onNavigate={(step) => setPreview(outputs[previewIndex + step].key)}
          onClose={() => setPreview(null)}
          onAdopt={adopt}
          onConvertToSvg={convertToSvg}
        />
      )}
      {dialog && (
        <div
          className="dialog-backdrop"
          inert={!!waiting}
          onClick={(e) => {
            if (e.target === e.currentTarget) setDialog(false);
          }}
        >
          <section className="dialog" role="dialog" aria-label="設定">
            <div className="dialog-heading">
              <h2>設定</h2>
              <button title="閉じる" onClick={() => setDialog(false)}>
                <X />
              </button>
            </div>
            <div className="catalog-actions">
              <span>{connected ? "ComfyUI 接続済み" : "ComfyUI 未接続"}</span>
              <button
                onClick={() =>
                  connected || !runtime?.managed
                    ? monitor.current?.refresh()
                    : request("refresh", null, "engine")
                }
                disabled={busy}
              >
                {connected
                  ? "一覧を更新"
                  : runtime?.managed
                    ? "ComfyUIを起動"
                    : "接続を確認"}
              </button>
            </div>
            <fieldset disabled={!!workflow.current && !dirty.current}>
              {selections
                .filter(([key]) =>
                  audioRecipe
                    ? music && key === "checkpoint"
                    : key === "magicPromptLora"
                      ? ideogram
                      : svgRecipe
                        ? key === "clip"
                        : key === "modelPatch"
                          ? family === "anima"
                          : key === "lora"
                            ? family === "moss"
                            : family === "sdxl"
                              ? key === "checkpoint"
                              : key !== "checkpoint",
                )
                .map(([key, label, type, input]) => (
                  <label key={key}>
                    {label}
                    <select
                      value={settings[key] || ""}
                      onChange={(e) => {
                        update(key, e.target.value);
                        dirty.current = true;
                      }}
                    >
                      <option value="">ファイルを選択</option>
                      {modelOptions(type, input).map((v) => (
                        <option key={v}>{v}</option>
                      ))}
                    </select>
                  </label>
                ))}
              {deviceField}
              {ideogram && (
                <p>
                  24GB目安：生成モデル・エンコーダーともに int8_convrot。
                  <br />
                  16GB目安：エンコーダーは w4a8。cpu 配置でVRAMを節約できます。
                </p>
              )}
            </fieldset>
            {!svgRecipe && !audioRecipe && (
              <details>
                <summary>追加LoRA・拡大</summary>
                <p>
                  新しいレシピに適用します。編集済みのグラフではノード入力から調整してください。
                </p>
                <fieldset disabled={!!workflow.current && !dirty.current}>
                  {extras.loras.map((l, i) => (
                    <div className="lora-row" key={i}>
                      <select
                        aria-label={`LoRA ${i + 1}`}
                        value={l.name}
                        onChange={(e) => {
                          setExtras((x) => ({
                            ...x,
                            loras: x.loras.map((v, j) =>
                              i === j ? { ...v, name: e.target.value } : v,
                            ),
                          }));
                          dirty.current = true;
                        }}
                      >
                        <option value="">LoRAを選択</option>
                        {modelOptions("LoraLoader", "lora_name").map((v) => (
                          <option key={v}>{v}</option>
                        ))}
                      </select>
                      <input
                        aria-label={`LoRA ${i + 1} 強度`}
                        type="number"
                        step=".1"
                        min="-10"
                        max="10"
                        value={l.strength}
                        onChange={(e) => {
                          setExtras((x) => ({
                            ...x,
                            loras: x.loras.map((v, j) =>
                              i === j ? { ...v, strength: +e.target.value } : v,
                            ),
                          }));
                          dirty.current = true;
                        }}
                      />
                      <button
                        title="LoRAを外す"
                        onClick={() => {
                          setExtras((x) => ({
                            ...x,
                            loras: x.loras.filter((_, j) => j !== i),
                          }));
                          dirty.current = true;
                        }}
                      >
                        <X size={15} />
                      </button>
                    </div>
                  ))}
                  <button
                    onClick={() =>
                      setExtras((x) => ({
                        ...x,
                        loras: [...x.loras, { name: "", strength: 1 }],
                      }))
                    }
                  >
                    LoRAを追加
                  </button>
                  <Field
                    label={
                      extras.upscaler ? "超解像後の追加倍率" : "出力の拡大倍率"
                    }
                    type="number"
                    min="1"
                    max="4"
                    step=".5"
                    value={extras.scale}
                    onChange={(v) => {
                      setExtras((x) => ({ ...x, scale: v }));
                      dirty.current = true;
                    }}
                  />
                  <label>
                    超解像モデル
                    <select
                      value={extras.upscaler}
                      onChange={(e) => {
                        setExtras((x) => ({ ...x, upscaler: e.target.value }));
                        dirty.current = true;
                      }}
                    >
                      <option value="">使用しない</option>
                      {modelOptions("UpscaleModelLoader", "model_name").map(
                        (v) => (
                          <option key={v}>{v}</option>
                        ),
                      )}
                    </select>
                  </label>
                </fieldset>
              </details>
            )}
            <PerformanceSettings
              runtime={runtime}
              pending={pendingPreferences}
              onChange={changePreference}
            >
              {cacheOption && (
                <label className="performance-toggle">
                  <input
                    type="checkbox"
                    name="easyCache"
                    checked={cacheEnabled}
                    disabled={
                      topologyLocked || (cacheUnavailable && !extras.easyCache)
                    }
                    onChange={(e) =>
                      setExtras({ ...extras, easyCache: e.target.checked })
                    }
                  />
                  <span>
                    生成を高速化（EasyCache）
                    <small>
                      {topologyLocked
                        ? "切り替えるには「新規レシピ」を選びます。"
                        : cacheUnavailable
                          ? "接続中のComfyUIにEasyCacheがありません。"
                          : "このレシピの途中計算を再利用します。同じシードでも細部が変わります。"}
                    </small>
                  </span>
                </label>
              )}
            </PerformanceSettings>
            {!audioRecipe && (
              <details>
                <summary>画像ツールのテンプレート</summary>
                <p>
                  現在の画像から作成し、ノード画面で調整できます。元の作業は下書きに保存します。
                </p>
                <div className="dialog-actions">
                  <button
                    disabled={!source || !canRun}
                    onClick={() => request("template", "tools")}
                  >
                    切り抜き・2倍超解像
                  </button>
                  <button
                    disabled={!source || !canRun}
                    onClick={() => request("template", "canny")}
                  >
                    SDXL・輪郭指定
                  </button>
                </div>
                {!source && <p>先にキャンバスへ画像を読み込んでください。</p>}
              </details>
            )}
            {drafts.length > 0 && (
              <details>
                <summary>保存した下書き</summary>
                {drafts.map((d) => (
                  <button
                    className="draft-row"
                    key={d.id}
                    onClick={() => openDraft(d.id)}
                  >
                    {new Date(d.created).toLocaleString()} · {d.family}
                  </button>
                ))}
              </details>
            )}
            <div className="dialog-actions">
              <button onClick={() => file.current.click()}>
                <Upload size={16} />
                ワークフローを開く
              </button>
              <button onClick={() => request("save", null, archiveNeeds)}>
                <Download size={16} />
                書き出す
              </button>
            </div>
            <input
              ref={file}
              hidden
              type="file"
              accept=".json"
              onChange={(e) => {
                const selected = e.target.files[0];
                e.target.value = "";
                return importWorkflow(selected);
              }}
            />
            <button className="primary" onClick={() => setDialog(false)}>
              完了
            </button>
          </section>
        </div>
      )}
      {waiting && (
        <div className="dialog-backdrop startup-wait">
          <section
            className="dialog"
            role="dialog"
            aria-label="起動待ち"
            aria-modal={true}
          >
            <span role="status">
              {!connected
                ? "ComfyUIを起動しています…"
                : !catalogReady
                  ? "モデル一覧を取得しています…"
                  : "ノード画面を準備しています…"}
            </span>
            <button onClick={() => setWaiting(null)} autoFocus>
              待機をやめる
            </button>
          </section>
        </div>
      )}
      {toolsOpen && (
        <ImageTools
          info={info}
          source={source}
          hasMask={!!canvas.current?.hasMask()}
          onClose={() => setToolsOpen(false)}
          onOpen={openImageTool}
          onRefresh={refreshInfo}
        />
      )}
    </main>
  );
}
function Root() {
  const [stopped, setStopped] = useState(false);
  return stopped ? (
    <main className="shutdown-screen">
      <h1>Orime</h1>
      <p>終了を受け付けました。このタブを閉じてください。</p>
      <p>再起動は start-orime.bat から行えます。</p>
    </main>
  ) : (
    <App onShutdown={() => setStopped(true)} />
  );
}
createRoot(document.getElementById("root")).render(<Root />);

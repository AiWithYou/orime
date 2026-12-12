export function imageEditSettings(settings, defaults = {}) {
  const next = { ...settings };
  for (const [key, editKey] of Object.entries({
    steps: "editSteps",
    cfg: "editCfg",
    sampler_name: defaults.editSamplerName
      ? "editSamplerName"
      : "inpaintSamplerName",
    scheduler: "editScheduler",
  })) {
    if (
      defaults[editKey] !== undefined &&
      (settings[key] === undefined || settings[key] === defaults[key])
    )
      next[key] = defaults[editKey];
  }
  return next;
}
export function fitScale([width, height], [availableWidth, availableHeight]) {
  return Math.min(
    1,
    Math.max(1, availableWidth - 32) / width,
    Math.max(1, availableHeight - 32) / height,
  );
}
export function clampZoom(value, fit = 1) {
  if (!Number.isFinite(value)) return 1;
  const rounded =
    value < 0.1 ? Number(value.toPrecision(3)) : Math.round(value * 100) / 100;
  return Math.max(Math.min(0.25, fit), Math.min(4, rounded));
}
export function zoomOffset(view, before, after, scroll, pointer) {
  const margin = Math.max(0, (view - before) / 2);
  const fraction = (scroll + pointer - margin) / before;
  return Math.max(0, Math.min(after - view, fraction * after - pointer));
}

export class MaskHistory {
  #past = [];
  #future = [];

  get canUndo() {
    return this.#past.length > 0;
  }
  get canRedo() {
    return this.#future.length > 0;
  }

  push(frame) {
    this.#future.length = 0;
    const limit = Math.max(
      1,
      Math.min(12, Math.floor((64 * 1024 ** 2) / frame.data.byteLength)),
    );
    this.#past.push(frame);
    if (this.#past.length > limit) this.#past.shift();
  }
  undo(current) {
    if (!this.canUndo) return;
    this.#future.push(current);
    return this.#past.pop();
  }
  redo(current) {
    if (!this.canRedo) return;
    this.#past.push(current);
    return this.#future.pop();
  }
}
export function shortcutAction(event) {
  if (event.repeat || event.isComposing || event.altKey) return null;
  const key = event.key?.toLowerCase();
  const modifier = event.ctrlKey || event.metaKey;
  if (modifier && key === "enter") return "generate";
  if (modifier && key === "s") return "save";
  const target = event.target;
  if (
    target?.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(target?.tagName)
  )
    return null;
  if (modifier) {
    if (key === "z") return event.shiftKey ? "redo" : "undo";
    return key === "y" ? "redo" : null;
  }
  return (
    {
      b: "brush",
      e: "erase",
      h: "hand",
      f: "fit",
      "[": "smaller",
      "]": "larger",
    }[key] || null
  );
}

export function sizePresetsFor(caps, scaleMp = 1) {
  const {
    step = 8,
    minDimension = step,
    maxDimension = 8192,
    maxPixels = Infinity,
    width = 1024,
    height = 1024,
  } = caps?.defaults ?? {};
  const pixels = Math.min(width * height * scaleMp, maxPixels);
  return [
    [1, 1],
    [2, 3],
    [3, 2],
    [4, 5],
    [16, 9],
    [9, 16],
  ].map(([x, y]) => {
    const unit = Math.min(
      Math.sqrt(pixels / (x * y)),
      maxDimension / Math.max(x, y),
    );
    const align = (n) =>
      Math.max(
        Math.ceil(minDimension / step),
        Math.min(Math.floor(maxDimension / step), Math.round(n / step)),
      ) * step;
    let w = align(unit * x),
      h = align(unit * y);
    if (w * h > maxPixels) {
      if (w >= h) w = Math.floor(maxPixels / h / step) * step;
      else h = Math.floor(maxPixels / w / step) * step;
    }
    return [`${x}:${y}`, w, h];
  });
}

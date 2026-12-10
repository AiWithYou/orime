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
export function clampZoom(value) {
  if (!Number.isFinite(value)) return 1;
  return Math.max(0.25, Math.min(4, Math.round(value * 100) / 100));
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
  if (modifier) return key === "z" && !event.shiftKey ? "undo" : null;
  return (
    { b: "brush", e: "erase", f: "fit", "[": "smaller", "]": "larger" }[key] ||
    null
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

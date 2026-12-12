export function canvasInputs(prompt, bindings) {
  const result = {};
  for (const b of bindings) {
    if (!["image", "mask"].includes(b.key)) continue;
    const node = prompt[b.nodeId];
    if (
      node?.class_type === "LoadImage" &&
      node.class_type === b.type &&
      typeof node.inputs?.[b.input] === "string"
    )
      result[b.key] = node.inputs[b.input];
  }
  return result;
}
export function editableImageBindings(snapshot, bindings) {
  return bindings.filter((b) => {
    const node = snapshot.prompt[b.nodeId];
    const value = node?.inputs?.[b.input];
    return (
      node?.class_type === b.type &&
      (typeof value === "string" || typeof value === "number") &&
      !snapshot.controls?.some(
        (c) =>
          String(c.nodeId) === String(b.nodeId) &&
          c.input === b.input &&
          c.linked,
      )
    );
  });
}
export function recipeImageBindings(prompt, image, mask) {
  const bindings = Object.entries(prompt)
    .filter(([, n]) => n.class_type === "LoadImage")
    .map(([id, n]) => ({
      key:
        n.inputs.image === image
          ? "image"
          : n.inputs.image === mask
            ? "mask"
            : "",
      nodeId: id,
      type: n.class_type,
      input: "image",
    }))
    .filter((b) => b.key);
  const scales = new Set(
    Object.values(prompt)
      .filter((n) => n.class_type === "ImageCompositeMasked")
      .map((n) => String(n.inputs.source?.[0])),
  );
  for (const id of scales)
    if (prompt[id]?.class_type === "ImageScale")
      for (const [key, input] of [
        ["imageWidth", "width"],
        ["imageHeight", "height"],
      ])
        bindings.push({ key, nodeId: id, type: "ImageScale", input });
  return bindings;
}
// ComfyUI reads 1 - alpha. A flat background keeps mask PNGs small without
// copying the source image or reading full-resolution pixels into JS.
export function drawMaskInput(ctx, mask) {
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, mask.width, mask.height);
  ctx.globalCompositeOperation = "destination-out";
  ctx.drawImage(mask, 0, 0);
}

// Keep filenames, not blobs. Replacing a canvas revision also drops the
// cache key. A deleted input or a failed upload must never poison a retry.
export function createInputCache(upload, exists) {
  const names = new WeakMap(),
    sending = new WeakMap();
  return async function inputFile(key, encode, name) {
    if (sending.has(key)) return sending.get(key);
    const task = (async () => {
      const previous = names.get(key);
      if (previous && (await exists(previous))) return previous;
      const filename = await upload(await encode(), name);
      names.set(key, filename);
      return filename;
    })();
    sending.set(key, task);
    try {
      return await task;
    } finally {
      sending.delete(key);
    }
  };
}

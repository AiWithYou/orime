import test from "node:test";
import assert from "node:assert/strict";
import {
  canvasInputs,
  recipeImageBindings,
} from "../frontend/canvas-inputs.mjs";
test("draft images resolve only to matching declared image nodes", () => {
  const prompt = {
    1: { class_type: "LoadImage", inputs: { image: "folder/base.png" } },
    2: { class_type: "LoadImage", inputs: { image: "mask.png" } },
  };
  const bindings = recipeImageBindings(prompt, "folder/base.png", "mask.png");
  assert.deepEqual(canvasInputs(prompt, bindings), {
    image: "folder/base.png",
    mask: "mask.png",
  });
  prompt[1].class_type = "Other";
  assert.deepEqual(canvasInputs(prompt, bindings), { mask: "mask.png" });
});
test("source dimensions bind only to the final compositor scale", () => {
  const prompt = {
    1: { class_type: "ImageScale", inputs: { width: 64, height: 64 } },
    2: { class_type: "ImageCompositeMasked", inputs: { source: ["1", 0] } },
    3: { class_type: "ImageScale", inputs: { width: 512, height: 512 } },
  };
  const bindings = recipeImageBindings(prompt, "a.png", "b.png");
  assert.deepEqual(
    bindings.map((b) => [b.key, b.nodeId]),
    [
      ["imageWidth", "1"],
      ["imageHeight", "1"],
    ],
  );
});
test("simultaneous requests share encoding and upload, retries after a failure do not reuse a broken entry", async () => {
  const { createInputCache } = await import("../frontend/canvas-inputs.mjs");
  let uploads = 0,
    encodes = 0;
  const key = {};
  const cached = createInputCache(
    async () => {
      if (++uploads === 1) throw Error("offline");
      return "input.png";
    },
    async () => true,
  );
  const send = () => cached(key, async () => ++encodes, "input.png");
  await assert.rejects(send(), /offline/);
  assert.deepEqual(await Promise.all([send(), send()]), [
    "input.png",
    "input.png",
  ]);
  assert.equal(await send(), "input.png");
  assert.equal(encodes, 2);
  assert.equal(uploads, 2);
});
test("mask export uses only painted alpha without reading either full canvas", async () => {
  const { drawMaskInput } = await import("../frontend/canvas-inputs.mjs");
  const mask = { width: 31, height: 19 };
  const calls = [];
  const ctx = {
    fillRect(...args) {
      calls.push([this.fillStyle, ...args]);
    },
    drawImage(...args) {
      calls.push([this.globalCompositeOperation, ...args]);
    },
  };
  drawMaskInput(ctx, mask);
  assert.deepEqual(calls, [
    ["#000", 0, 0, 31, 19],
    ["destination-out", mask, 0, 0],
  ]);
});

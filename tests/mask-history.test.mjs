import test from "node:test";
import assert from "node:assert/strict";
import { MaskHistory } from "../frontend/mask-history.mjs";

function surface(width, height) {
  const alpha = new Map();
  const reads = [];
  return {
    canvas: { width, height },
    reads,
    dot(x, y, value = 255) {
      alpha.set(y * width + x, value);
    },
    at(x, y) {
      return alpha.get(y * width + x) || 0;
    },
    clearRect() {
      alpha.clear();
    },
    getImageData(x, y, w, h) {
      assert.ok(x >= 0 && y >= 0 && x + w <= width && y + h <= height);
      reads.push([x, y, w, h]);
      const data = new Uint8ClampedArray(w * h * 4);
      for (let j = 0; j < h; j++)
        for (let i = 0; i < w; i++)
          data[4 * (j * w + i) + 3] = this.at(x + i, y + j);
      return { width: w, height: h, data };
    },
    putImageData(image, x, y) {
      for (let j = 0; j < image.height; j++)
        for (let i = 0; i < image.width; i++)
          this.dot(x + i, y + j, image.data[4 * (j * image.width + i) + 3]);
    },
  };
}

function paint(history, ctx, x, y, value = 255) {
  history.begin();
  history.capture(ctx, [x, y], [x, y], 4);
  ctx.dot(x, y, value);
  return history.commit(ctx, !value);
}

test("12 local strokes on a 4096px square preserve 12 undo/redo steps under 1 MiB", () => {
  const ctx = surface(4096, 4096),
    h = new MaskHistory();
  for (let i = 0; i < 12; i++) paint(h, ctx, 32 + i * 64, 32);
  assert.equal(ctx.reads.length, 12);
  assert.ok(ctx.reads.every(([, , w, h]) => w <= 64 && h <= 64));
  for (let i = 11; i >= 0; i--) {
    assert.ok(h.canUndo);
    assert.equal(h.undo(ctx), i !== 0);
    assert.equal(ctx.at(32 + i * 64, 32), 0);
  }
  assert.ok(!h.canUndo);
  for (let i = 0; i < 12; i++) {
    assert.equal(h.redo(ctx), true);
    assert.equal(ctx.at(32 + i * 64, 32), 255);
  }
  assert.ok(!h.canRedo);
  paint(h, ctx, 32, 128);
  for (let i = 0; i < 12; i++) h.undo(ctx);
  assert.ok(!h.canUndo);
  assert.equal(ctx.at(32, 32), 255);
});

test("segments cover both edges and store the first version of each tile once", () => {
  const ctx = surface(3077, 3077),
    h = new MaskHistory();
  h.begin();
  h.capture(ctx, [-2, -1], [3085, 3085], 5);
  for (let i = 0; i < 3077; i++) ctx.dot(i, i);
  h.capture(ctx, [3076, 3076], [0, 0], 5);
  assert.ok(
    ctx.reads.length < 350,
    "thin diagonal must not copy the bounding square",
  );
  assert.equal(ctx.reads.length, new Set(ctx.reads.map(String)).size);
  h.commit(ctx, false);
  assert.equal(h.undo(ctx), false);
  for (let i = 0; i < 3077; i++) assert.equal(ctx.at(i, i), 0);
  assert.equal(h.redo(ctx), true);
  for (let i = 0; i < 3077; i++) assert.equal(ctx.at(i, i), 255);
});

test("erasing, clearing and branching preserve partial alpha and restored mask content", () => {
  const ctx = surface(135, 71),
    h = new MaskHistory();
  ctx.dot(132, 69, 68);
  assert.equal(h.load(ctx.getImageData(0, 0, 135, 71)), true);
  paint(h, ctx, 20, 20);
  assert.equal(paint(h, ctx, 20, 20, 0), true);
  assert.equal(paint(h, ctx, 132, 69, 0), false);
  assert.equal(h.undo(ctx), true);
  assert.equal(ctx.at(132, 69), 68);
  h.clear(ctx);
  assert.equal(h.canRedo, false);
  assert.equal(ctx.at(132, 69), 0);
  assert.equal(h.undo(ctx), true);
  assert.equal(ctx.at(132, 69), 68);
  assert.equal(h.redo(ctx), false);
  assert.equal(h.undo(ctx), true);
  paint(h, ctx, 5, 5);
  assert.equal(h.canRedo, false);
});

test("a shared byte budget prunes variable-size history and always keeps the latest stroke", () => {
  const ctx = surface(256, 64),
    h = new MaskHistory();
  paint(h, ctx, 10, 10);
  paint(h, ctx, 90, 10);
  paint(h, ctx, 160, 10);
  h.undo(ctx);
  h.setLimit(2 * 64 * 64 * 4);
  h.undo(ctx);
  assert.equal(h.canUndo, false);
  assert.equal(ctx.at(10, 10), 255);
  h.redo(ctx);
  h.redo(ctx);
  h.clear(ctx);
  assert.ok(h.canUndo);
  assert.equal(h.undo(ctx), true);
  assert.equal(h.canUndo, false);
  assert.equal(ctx.at(160, 10), 255);
  assert.equal(ctx.at(10, 10), 255);
});

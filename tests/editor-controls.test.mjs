import test from "node:test";
import assert from "node:assert/strict";
import {
  clampZoom,
  imageEditSettings,
  shortcutAction,
} from "../frontend/editor-controls.mjs";
test("image editing changes only untouched generation defaults", () => {
  const defaults = {
    steps: 25,
    cfg: 2.5,
    sampler_name: "er_sde",
    scheduler: "simple",
    editSteps: 30,
    editCfg: 4,
    editSamplerName: "euler",
    editScheduler: "normal",
  };
  assert.deepEqual(
    imageEditSettings(
      { steps: 25, cfg: 6, sampler_name: "er_sde", scheduler: "simple" },
      defaults,
    ),
    { steps: 30, cfg: 6, sampler_name: "euler", scheduler: "normal" },
  );
  assert.equal(
    imageEditSettings(
      { sampler_name: "er_sde" },
      { sampler_name: "er_sde", inpaintSamplerName: "euler" },
    ).sampler_name,
    "euler",
  );
});
test("shortcuts respect typing, composition, modifiers and repeated keys", () => {
  assert.equal(
    shortcutAction({ key: "b", target: { tagName: "TEXTAREA" } }),
    null,
  );
  assert.equal(
    shortcutAction({ key: "b", target: { isContentEditable: true } }),
    null,
  );
  assert.equal(shortcutAction({ key: "b", isComposing: true }), null);
  assert.equal(
    shortcutAction({ key: "Enter", ctrlKey: true, repeat: true }),
    null,
  );
  assert.equal(shortcutAction({ key: "b", altKey: true }), null);
  assert.equal(shortcutAction({ key: "b" }), "brush");
  assert.equal(
    shortcutAction({
      key: "Enter",
      ctrlKey: true,
      target: { tagName: "TEXTAREA" },
    }),
    "generate",
  );
  assert.equal(shortcutAction({ key: "s", ctrlKey: true }), "save");
});

test("clampZoom bounds canvas zoom between 25% and 400%", () => {
  assert.equal(clampZoom(0.1), 0.25);
  assert.equal(clampZoom(1.234), 1.23);
  assert.equal(clampZoom(5), 4);
  assert.equal(clampZoom(Number.NaN), 1);
});

test("hand and redo shortcuts never override native text edits", () => {
  for (const [event, action] of [
    [{ key: "h" }, "hand"],
    [{ key: "z", ctrlKey: true }, "undo"],
    [{ key: "Z", shiftKey: true, ctrlKey: true }, "redo"],
    [{ key: "z", shiftKey: true, metaKey: true }, "redo"],
    [{ key: "y", ctrlKey: true }, "redo"],
  ]) {
    assert.equal(shortcutAction(event), action);
    for (const tagName of ["INPUT", "TEXTAREA", "SELECT"])
      assert.equal(shortcutAction({ ...event, target: { tagName } }), null);
  }
  assert.equal(shortcutAction({ key: "y" }), null);
});

test("zoom keeps the same image point under the pointer, bounded by the image edges", async () => {
  const { zoomOffset, fitScale } = await import("../frontend/editor-controls.mjs");
  assert.equal(fitScale([1600, 1200], [832, 800]), 0.5);
  assert.equal(fitScale([16, 16], [832, 800]), 1);
  assert.ok(fitScale([8000, 2500], [320, 600]) < 0.04);
  // A 400px-wide image centered in 600px starts at x=100.
  assert.equal(zoomOffset(600, 400, 1200, 0, 250), 200);
  assert.equal(zoomOffset(600, 1200, 2400, 200, 250), 650);
  assert.equal(zoomOffset(600, 1200, 400, 200, 250), 0);
  assert.equal(zoomOffset(600, 400, 1200, 0, 70), 0);
  assert.equal(zoomOffset(600, 400, 1200, 0, 540), 600);
  assert.equal(clampZoom(0.06, 0.03), 0.06);
  assert.ok(clampZoom(0.0125, 0.01) > 0.01);
});

test("undo and redo share a bounded mask history and repainting discards redo", async () => {
  const { MaskHistory } = await import("../frontend/editor-controls.mjs");
  const history = new MaskHistory();
  const frame = (id) => ({ id, data: { byteLength: 32 * 1024 * 1024 } });
  assert.equal(history.canUndo, false);
  assert.equal(history.canRedo, false);
  for (let i = 0; i < 3; i++) history.push(frame(i));
  assert.equal(history.undo(frame(3)).id, 2);
  assert.equal(history.undo(frame(2)).id, 1);
  assert.equal(history.canUndo, false);
  assert.equal(history.canRedo, true);
  assert.equal(history.redo(frame(1)).id, 2);
  history.push(frame(2));
  assert.equal(history.canRedo, false);
  assert.equal(history.undo(frame(4)).id, 2);
  assert.equal(history.undo(frame(2)).id, 1);
});

test("SVG downloads regain their image MIME and numeric COMBOs retain their type", async () => {
  const {isSvgImage, normalizeImageBlob, matchComboValue} = await import("../frontend/api.mjs");
  const image = {filename: "art.SVG"};
  assert.equal(isSvgImage(image), true);
  assert.equal(isSvgImage({filename: "art.svg.png"}), false);
  const bytes = new Blob(["<svg/>"], {type: "application/octet-stream"});
  assert.equal(normalizeImageBlob(image, bytes).type, "image/svg+xml");
  const png = new Blob([], {type: "image/png"});
  assert.equal(normalizeImageBlob({filename: "pic.png"}, png), png);
  assert.equal(matchComboValue([2048, 1280, 1024], "1280"), 1280);
});

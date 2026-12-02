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

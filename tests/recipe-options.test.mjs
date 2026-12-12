import test from "node:test";
import assert from "node:assert/strict";
import { augmentRecipe, usesEasyCache } from "../frontend/recipe-options.mjs";
import { buildRecipe } from "../adapters/recipes.mjs";

test("the speed indicator follows model links and terminates on cycles", () => {
  const prompt = {
    1: { class_type: "EasyCache", inputs: {} },
    2: { class_type: "LoraLoader", inputs: { model: ["1", 0] } },
    3: { class_type: "KSampler", inputs: { model: ["2", 0] } },
  };
  assert.equal(usesEasyCache(prompt), true);
  prompt[2].inputs.model = ["2", 0];
  assert.equal(usesEasyCache(prompt), false);
  delete prompt[2];
  assert.equal(usesEasyCache(prompt), false);
});

const graph = {
  1: { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "a" } },
  2: { class_type: "CLIPTextEncode", inputs: { clip: ["1", 1], text: "p" } },
  3: {
    class_type: "KSampler",
    inputs: { model: ["1", 0], positive: ["2", 0] },
  },
  4: {
    class_type: "SaveImage",
    inputs: { images: ["5", 0], filename_prefix: "out" },
  },
  5: { class_type: "VAEDecode", inputs: {} },
};
test("LoRA chain changes declared recipe inputs without mutating source", () => {
  const out = augmentRecipe(
    graph,
    {
      loras: [
        { name: "a.safetensors", strength: 0.8 },
        { name: "b.safetensors", strength: 0.4 },
      ],
    },
    "sdxl",
  );
  const nodes = Object.entries(out).filter(
    ([, n]) => n.class_type === "LoraLoader",
  );
  assert.equal(nodes.length, 2);
  assert.deepEqual(out["3"].inputs.model, [nodes[1][0], 0]);
  assert.deepEqual(out["2"].inputs.clip, [nodes[1][0], 1]);
  assert.deepEqual(graph["3"].inputs.model, ["1", 0]);
});
test("no options preserve graph; upscale routes final output", () => {
  assert.deepEqual(augmentRecipe(graph, {}, "sdxl"), graph);
  const out = augmentRecipe(graph, { scale: 2 }, "sdxl");
  const [id, n] = Object.entries(out).find(
    ([, n]) => n.class_type === "ImageScaleBy",
  );
  assert.equal(n.inputs.scale_by, 2);
  assert.deepEqual(out["4"].inputs.images, [id, 0]);
});
test("opt-in EasyCache wraps the final model after LoRAs and edit patches without changing sampler controls", () => {
  for (const family of ["moss", "anima"]) {
    for (const edit of [false, true]) {
      const original = buildRecipe(family, {
        prompt: "ceramic bowl",
        seed: 45,
        ...(edit && {
          image: "input.png",
          ...(family === "anima" && { mask: "mask.png" }),
        }),
      });
      assert.deepEqual(
        augmentRecipe(original, { easyCache: false }, family),
        original,
      );
      const options = {
        loras: [{ name: "demo.safetensors", strength: 0.5 }],
        scale: 2,
      };
      const plain = augmentRecipe(original, options, family);
      const fast = augmentRecipe(
        original,
        { ...options, easyCache: true },
        family,
      );
      const sampler = Object.keys(original).find(
        (id) => original[id].class_type === "KSampler",
      );
      const [id, slot] = fast[sampler].inputs.model;
      assert.equal(fast[id].class_type, "EasyCache");
      assert.equal(slot, 0);
      assert.deepEqual(fast[id].inputs.model, plain[sampler].inputs.model);
      assert.deepEqual(fast[sampler].inputs, {
        ...plain[sampler].inputs,
        model: [id, 0],
      });
      assert.equal(fast[id].inputs.verbose, false);
      assert.ok(
        fast[id].inputs.reuse_threshold > 0 &&
          fast[id].inputs.reuse_threshold <= 0.2,
      );
      assert.equal(
        Object.values(fast).filter((n) => n.class_type === "EasyCache").length,
        1,
      );
      assert.equal(
        Object.values(original).some((n) => n.class_type === "EasyCache"),
        false,
      );
    }
  }
});
test("unsupported recipes ignore cache flags and malformed insertion points are rejected", () => {
  for (const family of [
    "unlimited-svg",
    "minimax-h3",
    "anima-preview",
    "unknown",
  ])
    assert.deepEqual(augmentRecipe(graph, { easyCache: true }, family), graph);
  assert.throws(
    () => augmentRecipe({}, { easyCache: true }, "moss"),
    /EasyCache/,
  );
});
test("invalid strength and unknown insertion point fail", () => {
  assert.throws(() =>
    augmentRecipe(graph, { loras: [{ name: "a", strength: NaN }] }, "sdxl"),
  );
  assert.throws(() =>
    augmentRecipe({}, { loras: [{ name: "a", strength: 1 }] }, "sdxl"),
  );
});

test("masked output keeps source and mask separate and composites every saved image", async () => {
  const { compositeMasked } = await import("../frontend/recipe-options.mjs");
  const out = compositeMasked(graph, {
    image: "source.png",
    mask: "mask.png",
    width: 320,
    height: 256,
  });
  const composite = Object.entries(out).find(
    ([, n]) => n.class_type === "ImageCompositeMasked",
  );
  assert.ok(composite);
  const source = out[composite[1].inputs.destination[0]];
  assert.equal(source.inputs.image, "source.png");
  const mask = out[composite[1].inputs.mask[0]];
  assert.equal(mask.inputs.image, "mask.png");
  assert.equal(composite[1].inputs.mask[1], 1);
  assert.deepEqual(out["4"].inputs.images, [composite[0], 0]);
  assert.deepEqual(graph["4"].inputs.images, ["5", 0]);
});

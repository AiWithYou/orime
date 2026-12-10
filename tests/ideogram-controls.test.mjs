import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRecipe,
  recipeCapabilities,
  requiredNodes,
} from "../adapters/recipes.mjs";
import * as models from "../frontend/model-files.mjs";
import * as editor from "../frontend/editor-controls.mjs";
import {
  recipeBindings,
  inspectBindings,
  inputChoices,
  validatePrompt,
} from "../frontend/graph.mjs";
import { compositeMasked } from "../frontend/recipe-options.mjs";
import { controlGroups } from "../frontend/custom-tools.mjs";

const family = "ideogram-4.6";
test("V3 dynamic combo reports keys and rejects absent resize mode", () => {
  const info = {
    ResizeImageMaskNode: {
      input: {
        required: {
          resize_type: [
            "COMFY_DYNAMICCOMBO_V3",
            { options: [{ key: "stretch to multiple" }] },
          ],
        },
      },
    },
  };
  assert.deepEqual(inputChoices(info, "ResizeImageMaskNode", "resize_type"), [
    "stretch to multiple",
  ]);
  assert.throws(() =>
    validatePrompt(
      {
        1: {
          class_type: "ResizeImageMaskNode",
          inputs: { resize_type: "invalid" },
        },
      },
      info,
    ),
  );
});

test("detects editing, optional expansion and compatible installed files independently", () => {
  const info = Object.fromEntries(requiredNodes[family].map((n) => [n, {}]));
  info.PrimitiveInt = {};
  assert.deepEqual(models.detectIdeogram46Support(info), {
    supported: true,
    t2i: true,
    edit: true,
    magicPrompt: true,
    missing: [],
  });
  const withoutPrim = { ...info };
  delete withoutPrim.PrimitiveInt;
  assert.equal(models.detectIdeogram46Support(withoutPrim).supported, true);
  assert.equal(models.detectIdeogram46Support(withoutPrim).magicPrompt, false);
  delete info.Ideogram46MagicPrompt;
  assert.equal(models.detectIdeogram46Support(info).supported, true);
  assert.equal(models.detectIdeogram46Support(info).magicPrompt, false);
  info.CLIPLoader = {
    input: {
      required: {
        type: [["other"]],
        clip_name: [["qwen3vl_8b_w4a8.safetensors"]],
      },
    },
  };
  info.VAELoader = {
    input: { required: { vae_name: [["flux2-vae_small.safetensors"]] } },
  };
  assert.equal(models.detectIdeogram46Support(info).t2i, false);
  assert.deepEqual(models.suggestModelFiles(family, info), {
    clip: "qwen3vl_8b_w4a8.safetensors",
  });
});

test("advanced prompt binding follows each conditioning hop and checks output slots", () => {
  const graph = buildRecipe(family, { image: "a.png", magicPrompt: true });
  const bindings = recipeBindings(graph);
  const prompt = bindings.find((b) => b.key === "prompt");
  assert.equal(prompt.type, "Ideogram46MagicPrompt");
  assert.equal(prompt.roles.length, 4);
  for (const role of prompt.roles) {
    const changed = structuredClone(graph);
    changed[role.nodeId].inputs[role.input][1] = 4;
    assert.equal(
      inspectBindings(changed, bindings).blocked.prompt,
      "接続先が変わりました",
    );
  }
  assert.equal(bindings.filter((b) => b.key === "seed").length, 2);
  for (const key of [
    "steps",
    "mu",
    "std",
    "alpha",
    "sampler_name",
    "clipDevice",
    "magicPromptLora",
    "snapbackThreshold",
    "snapbackBlur",
    "snapbackFeather",
    "snapbackShadeMatch",
    "magicPromptMaxLength",
    "magicPromptTemperature",
    "magicPromptTopK",
    "magicPromptTopP",
  ])
    assert.ok(
      bindings.some((b) => b.key === key),
      key,
    );
  assert.equal(
    recipeBindings(buildRecipe(family)).find((b) => b.key === "prompt").type,
    "CLIPTextEncode",
  );
  assert.ok(
    controlGroups([
      { key: "1.mu", type: "Ideogram4Scheduler", input: "mu" },
    ]).some((g) => g.id === "ideogram"),
  );
});

test("painted pixels use the same mask in Snapback and the final composite", () => {
  const base = buildRecipe(family, { image: "src.png" });
  const composite = (g) =>
    compositeMasked(g, {
      image: "src.png",
      mask: "mask.png",
      width: 321,
      height: 456,
    });
  const result = composite(base);
  const snap = Object.values(result).find(
    (n) => n.class_type === "Ideogram46Snapback",
  );
  assert.deepEqual(
    snap.inputs.mask,
    Object.values(result).find((n) => n.class_type === "ImageCompositeMasked")
      .inputs.mask,
  );
  const original = Object.values(base).find(
    (n) => n.class_type === "Ideogram46Snapback",
  );
  assert.equal(original.inputs.mask, undefined);
  original.inputs.mask = ["77", 1];
  assert.deepEqual(
    Object.values(composite(base)).find(
      (n) => n.class_type === "Ideogram46Snapback",
    ).inputs.mask,
    ["77", 1],
  );
});

test("six size presets follow model alignment, base resolution and pixel budget", () => {
  for (const [id, scale] of [
    [family, 1],
    [family, 2],
    ["minimax-h3", 1],
    ["sdxl", 1],
  ]) {
    const caps = recipeCapabilities[id];
    const presets = editor.sizePresetsFor(caps, scale);
    assert.deepEqual(
      presets.map((p) => p[0]),
      ["1:1", "2:3", "3:2", "4:5", "16:9", "9:16"],
    );
    for (const [label, w, h] of presets) {
      assert.equal(w % caps.defaults.step, 0);
      assert.equal(h % caps.defaults.step, 0);
      assert.doesNotThrow(() => buildRecipe(id, { width: w, height: h }));
      assert.ok(
        Math.abs((w * h) / (caps.defaults.width ** 2 * scale) - 1) < 0.05,
        label,
      );
    }
  }
});

test("installed filenames keep ComfyUI subfolders and the documented precision order", () => {
  const choices = (names) => [names];
  const info = {
    UNETLoader: {
      input: {
        required: {
          unet_name: choices([
            "ideogram_4.6_bf16.safetensors",
            "ideogram/ideogram_4.6_int8_convrot.safetensors",
          ]),
        },
      },
    },
    LoraLoader: {
      input: {
        required: {
          lora_name: choices([
            "ideogram/qwen3vl_8b_ideogram_4.6_magic_prompt_lora_bf16.safetensors",
          ]),
        },
      },
    },
  };
  const picked = models.suggestModelFiles(family, info);
  assert.equal(picked.unet, "ideogram/ideogram_4.6_int8_convrot.safetensors");
  assert.equal(
    picked.magicPromptLora,
    info.LoraLoader.input.required.lora_name[0][0],
  );
});

test("manual-size Ideogram graph with Magic Prompt binds width and height to PrimitiveInt", () => {
  const graph = buildRecipe(family, { magicPrompt: true, width: 1280, height: 768 });
  const bindings = recipeBindings(graph);
  const widthBindings = bindings.filter((b) => b.key === "width");
  const heightBindings = bindings.filter((b) => b.key === "height");
  assert.equal(widthBindings.length, 1);
  assert.equal(heightBindings.length, 1);
  assert.equal(widthBindings[0].type, "PrimitiveInt");
  assert.equal(widthBindings[0].input, "value");
  assert.equal(heightBindings[0].type, "PrimitiveInt");
  assert.equal(heightBindings[0].input, "value");
  const checked = inspectBindings(graph, bindings);
  assert.equal(checked.values.width, 1280);
  assert.equal(checked.values.height, 768);
  assert.deepEqual(checked.blocked, {});

  const rewired = structuredClone(graph);
  const scheduler = Object.values(rewired).find((n) => n.class_type === "Ideogram4Scheduler");
  scheduler.inputs.width = ["999", 0];
  assert.equal(inspectBindings(rewired, bindings).blocked.width, "接続先が変わりました");
});

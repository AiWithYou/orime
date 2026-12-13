import assert from "node:assert/strict";
import test from "node:test";
import { buildRecipe, requiredNodes } from "../adapters/recipes.mjs";
import { inspectBindings, recipeBindings } from "../frontend/graph.mjs";
import { reconcileJob } from "../frontend/jobs.mjs";
import { suggestModelFiles } from "../frontend/model-files.mjs";

const music = "ace-music-v1-flash";
const speech = "irodori-tts-v5-small";
const checkpoint = "ace_music_v1_flash_int8_convrot.safetensors";

function inputs(graph, type) {
  return Object.values(graph).find((n) => n.class_type === type).inputs;
}

test("ACE uses the Flash encoder's actual length and a shared seed", () => {
  const graph = buildRecipe(music, {
    prompt: "piano",
    lyrics: "[Verse]\n雨が降る",
    seed: 27,
    duration: 45,
    checkpoint: "music/" + checkpoint,
  });
  const save = inputs(graph, "SaveAudioAdvanced");
  assert.equal(save.format, "flac");
  const decode = graph[save.audio[0]];
  assert.equal(decode.class_type, "VAEDecodeAudio");
  const sampler = graph[decode.inputs.samples[0]];
  assert.equal(sampler.class_type, "KSampler");
  const s = sampler.inputs;
  const encoded = graph[s.positive[0]];
  assert.equal(encoded.class_type, "TextEncodeAceMusicFlash");
  assert.equal(encoded.inputs.caption, "piano");
  assert.equal(encoded.inputs.lyrics, "[Verse]\n雨が降る");
  assert.equal(encoded.inputs.duration, 45);
  assert.equal(encoded.inputs.seed, 27);
  assert.equal(s.seed, 27);
  assert.deepEqual(
    [s.steps, s.cfg, s.sampler_name, s.scheduler],
    [15, 1, "ab3", "simple"],
  );
  assert.deepEqual(graph[s.latent_image[0]].inputs.seconds, [s.positive[0], 1]);
  assert.deepEqual(graph[s.negative[0]].inputs.conditioning, s.positive);
  assert.deepEqual(decode.inputs.vae, [s.model[0], 2]);
  assert.deepEqual(encoded.inputs.clip, [s.model[0], 1]);
  assert.equal(graph[s.model[0]].inputs.ckpt_name, "music/" + checkpoint);
  assert.deepEqual(
    new Set(requiredNodes[music]),
    new Set(Object.values(graph).map((n) => n.class_type)),
  );
  const bindings = recipeBindings(graph);
  assert.equal(bindings.filter((b) => b.key === "seed").length, 2);
  const { values } = inspectBindings(graph, bindings);
  assert.equal(values.prompt, "piano");
  assert.equal(values.duration, 45);
  assert.equal(values.lyrics, encoded.inputs.lyrics);
});

test("ACE can skip score generation and respects an explicit score in the editor", () => {
  const normal = buildRecipe(music, { prompt: "piano" });
  assert.equal(inputs(normal, "TextEncodeAceMusicFlash").use_abc, true);
  const fast = buildRecipe(music, { prompt: "piano", useAbc: false });
  const encoder = inputs(fast, "TextEncodeAceMusicFlash");
  assert.equal(encoder.use_abc, false);
  const bindings = recipeBindings(fast);
  assert.equal(inspectBindings(fast, bindings).values.useAbc, false);
  encoder.abc = ["90", 0];
  assert.ok(inspectBindings(fast, bindings).blocked.useAbc);
  assert.throws(
    () => buildRecipe(music, { prompt: "piano", useAbc: "false" }),
    /useAbc/,
  );
});

test("ACE matches nested Flash checkpoints, never ACE-Step or SDXL", () => {
  const info = (files) => ({
    CheckpointLoaderSimple: { input: { required: { ckpt_name: [files] } } },
  });
  const other = ["ace_step_v1.5.safetensors", "sd_xl_base_1.0.safetensors"];
  assert.deepEqual(suggestModelFiles(music, info(other)), {});
  const name = "music\\" + checkpoint;
  assert.deepEqual(suggestModelFiles(music, info([...other, name])), {
    checkpoint: name,
  });
  const graph = buildRecipe(music, { prompt: "jazz" });
  assert.equal(inputs(graph, "TextEncodeAceMusicFlash").lyrics, "");
  assert.equal(inputs(graph, "CheckpointLoaderSimple").ckpt_name, checkpoint);
});

test("Irodori selects standard v5 explicitly with optional, editable voice and style", () => {
  const plain = buildRecipe(speech, { prompt: "こんにちは。" });
  const n = inputs(plain, "IrodoriTTSGenerate");
  assert.equal(n.model_name, "Irodori-TTS-v5-Small");
  assert.equal(n.mode, "text");
  assert.equal(n.text, "こんにちは。");
  assert.equal(n.seconds, 0);
  assert.equal(n.allow_download, false);
  assert.equal(n.steps, 40);
  assert.equal(plain[inputs(plain, "SaveAudioAdvanced").audio[0]].inputs, n);
  const graph = buildRecipe(speech, {
    prompt: "おはよう。",
    voice: "低めの声",
    style: "優しく",
    seconds: 3.5,
    seed: 7,
    steps: 32,
    allowDownload: true,
  });
  const tts = inputs(graph, "IrodoriTTSGenerate");
  assert.equal(tts.mode, "text_caption");
  assert.equal(tts.caption, "低めの声");
  assert.equal(tts.style_caption, "優しく");
  assert.equal(tts.allow_download, true);
  const bindings = recipeBindings(graph);
  const { values } = inspectBindings(graph, bindings);
  for (const [key, value] of Object.entries({
    prompt: "おはよう。",
    voice: "低めの声",
    style: "優しく",
    seconds: 3.5,
    seed: 7,
    steps: 32,
    allowDownload: true,
  }))
    assert.equal(values[key], value);
  tts.text = ["99", 0];
  assert.ok(inspectBindings(graph, bindings).blocked.prompt);
});

test("audio recipes reject empty text, invalid controls and image inputs", () => {
  for (const family of [music, speech]) {
    for (const opts of [
      { prompt: "  " },
      { steps: 0 },
      { seed: -1 },
      { image: "source.png" },
      { mask: true },
      { lora: "image.safetensors" },
    ]) {
      assert.throws(() => buildRecipe(family, { prompt: "test", ...opts }));
    }
  }
  assert.throws(
    () => buildRecipe(music, { prompt: "test", duration: 601 }),
    /duration/,
  );
  assert.throws(
    () => buildRecipe(speech, { prompt: "test", seconds: 61 }),
    /seconds/,
  );
  assert.throws(
    () => buildRecipe(speech, { prompt: "test", allowDownload: "false" }),
    /allowDownload/,
  );
});

test("audio outputs are separate from images, including previews and mixed graphs", () => {
  const clip = { type: "output", subfolder: "audio", filename: "song.flac" };
  const preview = { type: "temp", filename: "speech.flac" };
  const image = { type: "output", filename: "cover.png" };
  const job = reconcileJob(
    { id: "a" },
    {
      a: {
        status: { completed: true },
        outputs: {
          1: { images: [image], audio: [clip] },
          2: { audio: [preview, { type: "input", filename: "source.wav" }] },
        },
      },
    },
    {},
  );
  assert.deepEqual(job.images, [image]);
  assert.deepEqual(job.audio, [clip, preview]);
});

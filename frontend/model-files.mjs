import { inputChoices } from "./graph.mjs";
export function detectUnlimitedSvgBackend(info) {
  if (!info?.LoadImage || !info.SaveSVGNode) return null;
  if (info.CLIPLoader && info.UnlimitedSVG_ImageToSVG) return "nynxz";
  if (info.UnlimitedSVGLoader && info.UnlimitedSVGImageToSVG) return "jtydhr88";
  return null;
}

export function detectIdeogram46Support(info = {}) {
  const missing = [];
  function nodes(types) {
    const absent = types.filter((type) => !info[type]);
    missing.push(...absent);
    return absent.length === 0;
  }
  function choice(type, input, value) {
    const options = inputChoices(info, type, input);
    if (!options.length || options.includes(value)) return true;
    missing.push(`${type}.${input}: ${value}`);
    return false;
  }
  const clip = choice("CLIPLoader", "type", "ideogram4");
  const resize = choice(
    "ResizeImageMaskNode",
    "resize_type",
    "stretch to multiple",
  );
  const t2i =
    nodes([
      "UNETLoader",
      "CLIPLoader",
      "VAELoader",
      "CLIPTextEncode",
      "EmptyFlux2LatentImage",
      "RandomNoise",
      "BasicGuider",
      "KSamplerSelect",
      "Ideogram4Scheduler",
      "SamplerCustomAdvanced",
      "VAEDecode",
      "SaveImage",
    ]) && clip;
  const edit =
    nodes([
      "LoadImage",
      "ResizeImageMaskNode",
      "GetImageSize",
      "ReferenceMultiLatent",
      "Ideogram46Snapback",
    ]) && resize;
  const magicPrompt = nodes([
    "LoraLoader",
    "Ideogram46MagicPrompt",
    "PrimitiveInt",
  ]);
  return { supported: t2i && edit, t2i, edit, magicPrompt, missing };
}

export function suggestModelFiles(family, info) {
  if (family === "unlimited-svg") {
    const backend = detectUnlimitedSvgBackend(info);
    if (!backend) return {};
    const nynxz = backend === "nynxz";
    const files = nynxz
      ? inputChoices(info, "CLIPLoader", "clip_name")
      : inputChoices(info, "UnlimitedSVGLoader", "model_name");
    const preferred = nynxz
      ? "unlimited_svg_bf16.safetensors"
      : "unlimited_svg.safetensors";
    const clip = files.includes(preferred)
      ? preferred
      : files.find((file) =>
          /unlimited[-_]svg/i.test(file.split(/[\\/]/).pop()),
        );
    return clip ? { clip } : {};
  }
  const picks = {};
  const choose = (key, type, input, names) => {
    const files = inputChoices(info, type, input);
    for (const name of names) {
      const found = files.includes(name)
        ? name
        : (family === "ideogram-4.6" || family === "ace-music-v1-flash") &&
          files.find(
            (file) =>
              typeof file === "string" && file.split(/[\\/]/).pop() === name,
          );
      if (found) {
        picks[key] = found;
        return;
      }
    }
  };
  const split = (unet, clip, vae) => {
    choose("unet", "UNETLoader", "unet_name", unet);
    choose("clip", "CLIPLoader", "clip_name", clip);
    choose("vae", "VAELoader", "vae_name", vae);
  };
  if (family === "ideogram-4.6") {
    split(
      [
        "ideogram_4.6_int8_convrot.safetensors",
        "ideogram_4.6_bf16.safetensors",
      ],
      ["int8_convrot", "w4a8", "w6a8", "fp8_scaled", "nvfp4", "bf16"].map(
        (format) => `qwen3vl_8b_${format}.safetensors`,
      ),
      ["flux2-vae.safetensors"],
    );
    choose("magicPromptLora", "LoraLoader", "lora_name", [
      "qwen3vl_8b_ideogram_4.6_magic_prompt_lora_bf16.safetensors",
    ]);
  }
  if (family === "ace-music-v1-flash")
    choose("checkpoint", "CheckpointLoaderSimple", "ckpt_name", [
      "ace_music_v1_flash_int8_convrot.safetensors",
    ]);
  if (family === "sdxl")
    choose("checkpoint", "CheckpointLoaderSimple", "ckpt_name", [
      "sd_xl_base_1.0.safetensors",
    ]);
  if (family === "anima" || family === "anima-preview") {
    split(
      family === "anima"
        ? [
            "anima-base-v1.0-int8convrot.safetensors",
            "anima-base-v1.0-int8rowwise.safetensors",
            "anima-base-v1.0.safetensors",
          ]
        : ["Anima-2.9B-preview-v1.safetensors", "anima-preview.safetensors"],
      ["qwen_3_06b_base.safetensors"],
      ["qwen_image_vae.safetensors"],
    );
    if (family === "anima")
      choose("modelPatch", "ModelPatchLoader", "name", [
        "anima-lllite-inpainting-v2.safetensors",
      ]);
  }
  if (family === "moss") {
    split(
      ["moss_image_sft_int8_convrot.safetensors"],
      ["qwen3.5_9b_w4a8_gptq.safetensors"],
      ["flux2-vae_small.safetensors"],
    );
    choose("lora", "LoraLoaderModelOnly", "lora_name", [
      "moss_image_edit_lora_rank_64_bf16.safetensors",
    ]);
  }
  if (family === "minimax-h3") {
    const paired =
      inputChoices(info, "UNETLoader", "unet_name").includes(
        "p-h3-image_w4a8.safetensors",
      ) &&
      inputChoices(info, "CLIPLoader", "clip_name").includes(
        "p-h3-image_text_encoder_w4a8.safetensors",
      );
    split(
      paired
        ? ["p-h3-image_w4a8.safetensors"]
        : ["minimax_h3_image_pruned_int8_convrot.safetensors"],
      paired
        ? ["p-h3-image_text_encoder_w4a8.safetensors"]
        : [
            "qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
            "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
          ],
      [
        "minimax_h3_image_vae_fp16.safetensors",
        "p-h3-image_vae_int8_convrot.safetensors",
      ],
    );
  }
  return picks;
}

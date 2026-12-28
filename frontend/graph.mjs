export function patchGraph(graph, bindings, values) {
  const next = structuredClone(graph);
  for (const binding of bindings) {
    if (!(binding.key in values)) continue;
    const node = next.nodes.find(
      (n) => String(n.id) === String(binding.nodeId),
    );
    if (
      !node ||
      node.type !== binding.type ||
      !Array.isArray(node.widgets_values) ||
      binding.index >= node.widgets_values.length
    )
      throw Error(
        "連携するノードが変更されています。ノード画面で確認してください。",
      );
    node.widgets_values[binding.index] = values[binding.key];
  }
  return next;
}
export function discoverBindings(prompt) {
  const entries = Object.entries(prompt).filter(
    ([, n]) => n.class_type === "CLIPTextEncode",
  );
  return entries.length === 1
    ? [
        {
          key: "prompt",
          nodeId: entries[0][0],
          input: "text",
          type: "CLIPTextEncode",
        },
      ]
    : [];
}
export function validatePrompt(prompt, info) {
  for (const [id, node] of Object.entries(prompt)) {
    if (!info[node.class_type])
      throw Error(`必要なノードがありません: ${node.class_type}`);
    const inputs = {
      ...info[node.class_type].input?.required,
      ...info[node.class_type].input?.optional,
    };
    for (const [key, value] of Object.entries(node.inputs)) {
      if (inputs[key]?.[1]?.image_upload) continue;
      const choices = inputChoices(info, node.class_type, key);
      if (
        node.class_type === "IrodoriTTSGenerate" &&
        key === "model_name" &&
        value === "Irodori-TTS-v5-Small" &&
        !choices.includes(value)
      )
        throw Error("ComfyUI-IrodoriTTS を v5 対応版に更新してください。");
      if (
        choices.length > 0 &&
        !Array.isArray(value) &&
        !choices.includes(value)
      )
        throw Error(
          `モデルまたは設定が見つかりません: ${key} = ${value} (ノード ${id})`,
        );
    }
  }
  return prompt;
}
export function maskAlpha(paintedAlpha) {
  return 255 - paintedAlpha;
}
export function inputChoices(info, type, input) {
  const spec =
    info[type]?.input?.required?.[input] ??
    info[type]?.input?.optional?.[input];
  if (Array.isArray(spec?.[0])) return spec[0];
  if (!Array.isArray(spec?.[1]?.options)) return [];
  if (spec[0] === "COMBO") return spec[1].options;
  if (spec[0] === "COMFY_DYNAMICCOMBO_V3")
    return spec[1].options.map((option) => option.key);
  return [];
}

const advancedKeys = {
  Ideogram4Scheduler: { mu: "mu", std: "std", alpha: "alpha" },
  CLIPLoader: { device: "clipDevice" },
  Ideogram46MagicPrompt: {
    max_length: "magicPromptMaxLength",
    temperature: "magicPromptTemperature",
    top_k: "magicPromptTopK",
    top_p: "magicPromptTopP",
  },
  Ideogram46Snapback: {
    change_threshold: "snapbackThreshold",
    blur: "snapbackBlur",
    feather: "snapbackFeather",
    shade_match: "snapbackShadeMatch",
  },
};

function advancedPromptBinding(prompt, samplerId) {
  let nodeId = samplerId;
  const roles = [];
  const follow = (input, type) => {
    const owner = prompt[nodeId];
    const target = owner.inputs[input];
    if (
      !Array.isArray(target) ||
      target[1] !== 0 ||
      prompt[target[0]]?.class_type !== type
    )
      return false;
    roles.push({ nodeId, type: owner.class_type, input, target: [...target] });
    nodeId = String(target[0]);
    return true;
  };
  if (!follow("guider", "BasicGuider")) return;
  if (follow("conditioning", "ReferenceMultiLatent")) {
    if (!follow("positive", "CLIPTextEncode")) return;
  } else if (!follow("conditioning", "CLIPTextEncode")) return;
  const input = follow("text", "Ideogram46MagicPrompt") ? "prompt" : "text";
  if (typeof prompt[nodeId].inputs[input] !== "string") return;
  return {
    key: "prompt",
    nodeId,
    type: prompt[nodeId].class_type,
    input,
    roles,
  };
}
const svgRepetitionKeys = {
  repetition_penalty: "repetitionPenalty",
  no_repeat_ngram_size: "noRepeatNgramSize",
};

// Old drafts have these inputs but no bindings. Only extend the converter
// already identified by the draft; inspectBindings still guards linked inputs.
export function missingSvgBindings(bindings) {
  const converter = bindings.find((b) => b.type === "UnlimitedSVG_ImageToSVG");
  if (!converter) return [];
  const { nodeId, type } = converter;
  return Object.entries(svgRepetitionKeys)
    .filter(([, key]) => !bindings.some((b) => b.key === key))
    .map(([input, key]) => ({ nodeId, type, input, key }));
}

export function recipeBindings(prompt) {
  const samplerEntry = Object.entries(prompt).find(
    ([, n]) => n.class_type === "KSampler",
  );
  const sampler = samplerEntry?.[1];
  const positive = String(sampler?.inputs.positive?.[0]);
  const negative = String(sampler?.inputs.negative?.[0]);
  const out = [];
  const advanced =
    !sampler &&
    Object.entries(prompt).find(
      ([, n]) => n.class_type === "SamplerCustomAdvanced",
    );
  if (advanced) {
    const binding = advancedPromptBinding(prompt, advanced[0]);
    if (binding) out.push(binding);
    const sigmas = advanced[1].inputs.sigmas;
    if (
      Array.isArray(sigmas) &&
      sigmas[1] === 0 &&
      prompt[sigmas[0]]?.class_type === "Ideogram4Scheduler"
    ) {
      const schedId = String(sigmas[0]);
      for (const dim of ["width", "height"]) {
        const ref = prompt[schedId].inputs[dim];
        if (
          Array.isArray(ref) &&
          ref[1] === 0 &&
          prompt[ref[0]]?.class_type === "PrimitiveInt" &&
          typeof prompt[ref[0]].inputs?.value === "number"
        ) {
          out.push({
            key: dim,
            nodeId: String(ref[0]),
            type: "PrimitiveInt",
            input: "value",
            roles: [
              {
                nodeId: schedId,
                type: "Ideogram4Scheduler",
                input: dim,
                target: [String(ref[0]), 0],
              },
            ],
          });
        }
      }
    }
  }
  const keys = {
    width: "width",
    height: "height",
    seed: "seed",
    noise_seed: "seed",
    steps: "steps",
    cfg: "cfg",
    denoise: "denoise",
    ckpt_name: "checkpoint",
    unet_name: "unet",
    clip_name: "clip",
    vae_name: "vae",
    sampler_name: "sampler_name",
    scheduler: "scheduler",
  };
  const svgKeys = {
    temperature: "temperature",
    max_tokens: "maxTokens",
    max_length: "maxTokens",
    image_size: "imageSize",
    auto_close_svg: "autoCloseSvg",
    crop_to_aspect: "cropToAspect",
  };
  const audioKeys = {
    TextEncodeAceMusicFlash: {
      caption: "prompt",
      lyrics: "lyrics",
      duration: "duration",
      use_abc: "useAbc",
    },
    IrodoriTTSGenerate: {
      text: "prompt",
      mode: "speechMode",
      caption: "voice",
      style_caption: "style",
      seconds: "seconds",
      allow_download: "allowDownload",
    },
  };
  for (const [id, n] of Object.entries(prompt))
    for (const [input, value] of Object.entries(n.inputs)) {
      let key = keys[input];
      if (advanced) {
        key = advancedKeys[n.class_type]?.[input] ?? key;
        if (
          n.class_type === "LoraLoader" &&
          input === "lora_name" &&
          n.inputs.strength_model === 0 &&
          n.inputs.strength_clip === 1
        )
          key = "magicPromptLora";
      }
      if (
        ["UnlimitedSVG_ImageToSVG", "UnlimitedSVGImageToSVG"].includes(
          n.class_type,
        )
      )
        key = svgKeys[input] ?? key;
      if (n.class_type === "UnlimitedSVG_ImageToSVG")
        key = svgRepetitionKeys[input] ?? key;
      if (n.class_type === "UnlimitedSVGLoader" && input === "model_name")
        key = "clip";
      if (input === "text" || input === "prompt")
        key =
          id === positive ? "prompt" : id === negative ? "negative" : undefined;
      key = audioKeys[n.class_type]?.[input] ?? key;
      if (key && !Array.isArray(value)) {
        const binding = { key, nodeId: id, type: n.class_type, input };
        if (sampler && ["prompt", "negative"].includes(key))
          binding.role = {
            nodeId: samplerEntry[0],
            type: "KSampler",
            input: key === "prompt" ? "positive" : "negative",
            target: [id, 0],
          };
        out.push(binding);
      }
    }
  return out;
}
export function inspectBindings(prompt, bindings) {
  const values = {},
    blocked = {};
  for (const b of bindings) {
    const roles = b.role ? [b.role, ...(b.roles ?? [])] : (b.roles ?? []);
    if (
      roles.some((role) => {
        const owner = prompt[role.nodeId];
        return (
          owner?.class_type !== role.type ||
          JSON.stringify(owner.inputs[role.input]) !==
            JSON.stringify(role.target)
        );
      })
    ) {
      blocked[b.key] = "接続先が変わりました";
      continue;
    }
    const n = prompt[b.nodeId];
    if (!n || n.class_type !== b.type || !(b.input in n.inputs)) {
      blocked[b.key] = "再指定が必要";
      continue;
    }
    const v = n.inputs[b.input];
    if (
      b.key === "useAbc" &&
      (Array.isArray(n.inputs.abc) || n.inputs.abc?.trim())
    ) {
      blocked.useAbc = "ノード画面で楽譜が指定されています";
      continue;
    }
    if (
      b.type === "IrodoriTTSGenerate" &&
      b.key === "voice" &&
      !["text", "text_caption"].includes(n.inputs.mode)
    ) {
      blocked.voice = "声の指定はノード画面で編集してください";
      continue;
    }
    if (Array.isArray(v)) {
      blocked[b.key] = "ノードから制御中";
      continue;
    }
    values[b.key] = v;
  }
  return { values, blocked };
}

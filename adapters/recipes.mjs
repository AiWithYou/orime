/**
 * Pure ComfyUI API prompt recipe builders for Orime.
 * Dependency-free, browser-compatible ES module derived from official ComfyUI nodes and templates.
 */

const MAX_RESOLUTION = 16384;
const MAX_STEPS = 10000;
const MAX_CFG = 100;

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      deepFreeze(value[key]);
    }
    Object.freeze(value);
  }
  return value;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readOptionalString(value, fieldName) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new Error(`${fieldName} must be a string`);
  }
  return value.trim() === '' ? undefined : value;
}

function readPromptString(value, fieldName) {
  if (value === undefined) return '';
  if (typeof value !== 'string') {
    throw new Error(`${fieldName} must be a string`);
  }
  return value;
}

function readInteger(value, fieldName, { min, max, defaultValue }) {
  if (value === undefined) return defaultValue;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${fieldName} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function readNumber(value, fieldName, { min, max, defaultValue }) {
  if (value === undefined) return defaultValue;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${fieldName} must be a finite number between ${min} and ${max}`);
  }
  return value;
}

function readDimension(value, fieldName, step, { allowZero = false, defaultValue }) {
  if (value === undefined) return defaultValue;
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error(`${fieldName} must be an integer multiple of ${step}`);
  }
  if (value === 0) {
    if (allowZero) return 0;
    throw new Error(`${fieldName} must be a positive multiple of ${step}`);
  }
  if (value < 0) {
    throw new Error(`${fieldName} must be a positive multiple of ${step}`);
  }
  if (value > MAX_RESOLUTION) {
    throw new Error(`${fieldName} must be <= ${MAX_RESOLUTION}`);
  }
  if (value % step !== 0) {
    throw new Error(`${fieldName} must be a multiple of ${step}`);
  }
  return value;
}

function readMaskSetting(value) {
  if (value === undefined || value === false || value === null || value === '') {
    return { active: false, file: undefined };
  }
  if (value === true) {
    return { active: true, file: undefined };
  }
  if (typeof value === 'string' && value.trim() !== '') {
    return { active: true, file: value };
  }
  throw new Error('mask must be a boolean or a non-empty filename string');
}

function createGraph() {
  let nextId = 1;
  const prompt = {};
  return {
    prompt,
    add(classType, inputs) {
      const id = String(nextId++);
      prompt[id] = { class_type: classType, inputs };
      return id;
    },
  };
}

function addTextEncodePair(graph, classType, clipRef, positiveText, negativeText, extraInputs = {}) {
  const posId = graph.add(classType, { clip: clipRef, text: positiveText, ...extraInputs });
  const negId = graph.add(classType, { clip: clipRef, text: negativeText, ...extraInputs });
  return [posId, negId];
}

function addSampleDecodeSave(graph, {
  modelRef,
  positiveRef,
  negativeRef,
  latentRef,
  vaeRef,
  samplerParams,
  filenamePrefix,
}) {
  const samplerId = graph.add('KSampler', {
    model: modelRef,
    seed: samplerParams.seed,
    steps: samplerParams.steps,
    cfg: samplerParams.cfg,
    sampler_name: samplerParams.sampler_name,
    scheduler: samplerParams.scheduler,
    positive: positiveRef,
    negative: negativeRef,
    latent_image: latentRef,
    denoise: samplerParams.denoise,
  });
  const decodeId = graph.add('VAEDecode', {
    samples: [samplerId, 0],
    vae: vaeRef,
  });
  graph.add('SaveImage', {
    images: [decodeId, 0],
    filename_prefix: filenamePrefix,
  });
}

function resolveSamplerParams(settings, defaults, overrides = {}) {
  const customSampler =
    readOptionalString(settings.sampler_name, 'sampler_name') ??
    readOptionalString(settings.sampler, 'sampler');
  const customScheduler = readOptionalString(settings.scheduler, 'scheduler');

  return {
    seed: readInteger(settings.seed, 'seed', { min: 0, max: Number.MAX_SAFE_INTEGER, defaultValue: 0 }),
    steps: readInteger(settings.steps, 'steps', {
      min: 1,
      max: MAX_STEPS,
      defaultValue: overrides.steps ?? defaults.steps,
    }),
    cfg: readNumber(settings.cfg, 'cfg', {
      min: 0,
      max: MAX_CFG,
      defaultValue: overrides.cfg ?? defaults.cfg,
    }),
    sampler_name: customSampler ?? overrides.sampler_name ?? defaults.sampler_name,
    scheduler: customScheduler ?? overrides.scheduler ?? defaults.scheduler,
    denoise: readNumber(settings.denoise, 'denoise', {
      min: 0,
      max: 1,
      defaultValue: overrides.denoise ?? defaults.denoise,
    }),
  };
}

function addSplitLoaders(graph, { unetName, clipName, clipType, vaeName, clipDevice = 'default' }) {
  const unetId = graph.add('UNETLoader', { unet_name: unetName, weight_dtype: 'default' });
  const clipId = graph.add('CLIPLoader', { clip_name: clipName, type: clipType, device: clipDevice });
  const vaeId = graph.add('VAELoader', { vae_name: vaeName });
  return { modelRef: [unetId, 0], clipRef: [clipId, 0], vaeRef: [vaeId, 0] };
}

function addImageAndOptionalMask(graph, image, mask) {
  const imageLoadId = graph.add('LoadImage', { image });
  const imageRef = [imageLoadId, 0];
  let maskRef = [imageLoadId, 1];
  if (mask.file !== undefined) {
    const maskLoadId = graph.add('LoadImage', { image: mask.file });
    maskRef = [maskLoadId, 1];
  }
  return { imageRef, maskRef };
}

function buildSdxlPrompt(spec, parsed) {
  const { checkpoint, unet, clip, vae, image, mask, promptText, negativeText, raw } = parsed;
  if (unet !== undefined || clip !== undefined) {
    throw new Error('sdxl uses checkpoint (+ optional vae); unet and clip overrides are not supported');
  }

  const graph = createGraph();
  const ckptId = graph.add('CheckpointLoaderSimple', {
    ckpt_name: checkpoint ?? spec.capabilities.defaults.checkpoint,
  });
  const vaeRef = vae !== undefined ? [graph.add('VAELoader', { vae_name: vae }), 0] : [ckptId, 2];

  const [posId, negId] = addTextEncodePair(graph, 'CLIPTextEncode', [ckptId, 1], promptText, negativeText);

  let latentRef;
  if (image !== undefined) {
    const { imageRef, maskRef } = addImageAndOptionalMask(graph, image, mask);
    const encodeId = graph.add('VAEEncode', { pixels: imageRef, vae: vaeRef });
    if (mask.active) {
      const setMaskId = graph.add('SetLatentNoiseMask', { samples: [encodeId, 0], mask: maskRef });
      latentRef = [setMaskId, 0];
    } else {
      latentRef = [encodeId, 0];
    }
  } else {
    const width = readDimension(raw.width, 'width', 8, { defaultValue: 1024 });
    const height = readDimension(raw.height, 'height', 8, { defaultValue: 1024 });
    latentRef = [graph.add('EmptyLatentImage', { width, height, batch_size: 1 }), 0];
  }

  addSampleDecodeSave(graph, {
    modelRef: [ckptId, 0],
    positiveRef: [posId, 0],
    negativeRef: [negId, 0],
    latentRef,
    vaeRef,
    samplerParams: resolveSamplerParams(raw, spec.capabilities.defaults, {
      denoise: image !== undefined ? 0.75 : 1,
    }),
    filenamePrefix: 'orime_sdxl',
  });
  return graph.prompt;
}

function buildAnimaPrompt(spec, parsed) {
  const { checkpoint, unet, clip, vae, modelPatch, image, mask, promptText, negativeText, raw } = parsed;
  const isPreview = spec.capabilities.canonical === 'anima-preview';

  if (checkpoint !== undefined && (unet !== undefined || clip !== undefined)) {
    throw new Error('anima cannot combine checkpoint with unet or clip');
  }
  if (!isPreview && image !== undefined && !mask.active) {
    throw new Error('anima-base-v1 requires mask inpainting when image is provided; unmasked img2img/edit is not supported');
  }

  const width = readDimension(raw.width, 'width', 8, { defaultValue: 1024 });
  const height = readDimension(raw.height, 'height', 8, { defaultValue: 1024 });
  const defaults = spec.capabilities.defaults;

  const graph = createGraph();
  let modelRef;
  let clipRef;
  let vaeRef;

  if (checkpoint !== undefined) {
    const ckptId = graph.add('CheckpointLoaderSimple', { ckpt_name: checkpoint });
    modelRef = [ckptId, 0];
    clipRef = [ckptId, 1];
    vaeRef = vae !== undefined ? [graph.add('VAELoader', { vae_name: vae }), 0] : [ckptId, 2];
  } else {
    ({ modelRef, clipRef, vaeRef } = addSplitLoaders(graph, {
      unetName: unet ?? defaults.unet,
      clipName: clip ?? defaults.clip,
      clipType: 'stable_diffusion',
      vaeName: vae ?? defaults.vae,
    }));
  }

  const isInpaint = !isPreview && image !== undefined && mask.active;
  if (isInpaint) {
    const patchId = graph.add('ModelPatchLoader', {
      name: modelPatch ?? defaults.modelPatch,
    });
    const { imageRef, maskRef } = addImageAndOptionalMask(graph, image, mask);
    const applyId = graph.add('AnimaLLLiteApply', {
      model: modelRef,
      model_patch: [patchId, 0],
      image: imageRef,
      mask: maskRef,
      strength: 1,
      start_percent: 0,
      end_percent: 1,
    });
    modelRef = [applyId, 0];
  }

  const [posId, negId] = addTextEncodePair(graph, 'CLIPTextEncode', clipRef, promptText, negativeText);
  const latentId = graph.add('EmptyLatentImage', { width, height, batch_size: 1 });

  addSampleDecodeSave(graph, {
    modelRef,
    positiveRef: [posId, 0],
    negativeRef: [negId, 0],
    latentRef: [latentId, 0],
    vaeRef,
    samplerParams: resolveSamplerParams(raw, defaults, {
      sampler_name: isInpaint ? 'euler' : defaults.sampler_name,
    }),
    filenamePrefix: isPreview ? 'orime_anima_preview' : 'orime_anima',
  });
  return graph.prompt;
}

function buildMiniMaxH3Prompt(spec, parsed) {
  const { checkpoint, unet, clip, vae, image, promptText, raw } = parsed;
  if (checkpoint !== undefined) {
    throw new Error('minimax-h3-image requires unet, clip, and vae loaders; checkpoint is not supported');
  }

  const isEdit = image !== undefined;
  const width = readDimension(raw.width, 'width', 32, {
    allowZero: isEdit,
    defaultValue: isEdit ? 0 : 2048,
  });
  const height = readDimension(raw.height, 'height', 32, {
    allowZero: isEdit,
    defaultValue: isEdit ? 0 : 2048,
  });
  const defaults = spec.capabilities.defaults;

  const graph = createGraph();
  const { modelRef, clipRef, vaeRef } = addSplitLoaders(graph, {
    unetName: unet ?? defaults.unet,
    clipName: clip ?? defaults.clip,
    clipType: 'minimax',
    vaeName: vae ?? defaults.vae,
  });

  const condInputs = {
    clip: clipRef,
    vae: vaeRef,
    prompt: promptText,
    width,
    height,
  };
  if (isEdit) {
    const loadId = graph.add('LoadImage', { image });
    condInputs['images.image_1'] = [loadId, 0];
  }

  const condId = graph.add('MiniMaxH3ImageConditioning', condInputs);
  const zeroId = graph.add('ConditioningZeroOut', { conditioning: [condId, 0] });

  addSampleDecodeSave(graph, {
    modelRef,
    positiveRef: [condId, 0],
    negativeRef: [zeroId, 0],
    latentRef: [condId, 1],
    vaeRef,
    samplerParams: resolveSamplerParams(raw, defaults),
    filenamePrefix: 'orime_minimax_h3',
  });
  return graph.prompt;
}

function buildMossPrompt(spec, parsed) {
  const { checkpoint, unet, clip, vae, lora, image, promptText, negativeText, raw } = parsed;
  if (checkpoint !== undefined) {
    throw new Error(`${spec.capabilities.canonical} requires unet, clip, and vae loaders; checkpoint is not supported`);
  }

  const isEdit = image !== undefined;
  const hasExplicitDims = raw.width !== undefined || raw.height !== undefined;
  const defaults = spec.capabilities.defaults;

  let width;
  let height;
  if (!isEdit || hasExplicitDims) {
    width = readDimension(raw.width, 'width', 16, { defaultValue: 1024 });
    height = readDimension(raw.height, 'height', 16, { defaultValue: 1024 });
  }

  const graph = createGraph();
  const { modelRef, clipRef, vaeRef } = addSplitLoaders(graph, {
    unetName: unet ?? defaults.unet,
    clipName: clip ?? defaults.clip,
    clipType: 'moss_image',
    vaeName: vae ?? defaults.vae,
  });

  let effectiveModelRef = modelRef;
  let posId;
  let negId;
  let latentWidth = width;
  let latentHeight = height;

  if (isEdit) {
    const loraId = graph.add('LoraLoaderModelOnly', {
      model: modelRef,
      lora_name: lora ?? defaults.lora,
      strength_model: 1,
    });
    const slgId = graph.add('SkipLayerGuidanceDiTSimple', {
      model: [loraId, 0],
      double_layers: '',
      single_layers: '22',
      start_percent: 0,
      end_percent: 1,
    });
    effectiveModelRef = [slgId, 0];

    const loadId = graph.add('LoadImage', { image });
    const scaleId = graph.add(hasExplicitDims ? 'ImageScale' : 'ImageScaleToTotalPixels', {
      image: [loadId, 0],
      upscale_method: 'lanczos',
      ...(hasExplicitDims ? { width, height, crop: 'disabled' } : { megapixels: 1, resolution_steps: 16 }),
    });

    const editEncodeInputs = {
      clip: clipRef,
      vae: vaeRef,
      edit_format: 'Moss-Image-Edit',
      image_strength: 1,
      'images.image_0': [scaleId, 0],
    };
    posId = graph.add('TextEncodeMOSSImageEdit', { prompt: promptText, ...editEncodeInputs });
    negId = graph.add('TextEncodeMOSSImageEdit', { prompt: negativeText, ...editEncodeInputs });

    if (!hasExplicitDims) {
      const sizeId = graph.add('GetImageSize', { image: [scaleId, 0] });
      latentWidth = [sizeId, 0];
      latentHeight = [sizeId, 1];
    }
  } else {
    [posId, negId] = addTextEncodePair(graph, 'CLIPTextEncode', clipRef, promptText, negativeText);
  }

  const latentId = graph.add('EmptyFlux2LatentImage', {
    width: latentWidth,
    height: latentHeight,
    batch_size: 1,
  });

  addSampleDecodeSave(graph, {
    modelRef: effectiveModelRef,
    positiveRef: [posId, 0],
    negativeRef: [negId, 0],
    latentRef: [latentId, 0],
    vaeRef,
    samplerParams: resolveSamplerParams(
      raw,
      defaults,
      isEdit ? { steps: 30, cfg: 4, sampler_name: 'euler', scheduler: 'normal', denoise: 1 } : {},
    ),
    filenamePrefix: spec.capabilities.canonical === 'moss-image-base' ? 'orime_moss_base' : 'orime_moss',
  });
  return graph.prompt;
}

const SDXL_SPEC = {
  capabilities: {
    canonical: 'sdxl',
    modes: { t2i: true, img2img: true, edit: false, inpaint: true },
    supportsNegativePrompt: true,
    supportsImageInput: true,
    supportsMask: true,
    loaderKind: 'checkpoint',
    defaults: {
      checkpoint: 'sd_xl_base_1.0.safetensors',
      width: 1024,
      height: 1024,
      step: 8,
      steps: 25,
      cfg: 7,
      sampler_name: 'dpmpp_2m',
      scheduler: 'karras',
      denoise: 1,
      img2imgDenoise: 0.75,
    },
    limitations: [
      'Dimensions must be positive multiples of 8 (max 16384).',
      'Uses CheckpointLoaderSimple (+ optional VAELoader); unet and clip overrides are not supported.',
    ],
  },
  requiredNodes: [
    'CheckpointLoaderSimple',
    'VAELoader',
    'CLIPTextEncode',
    'EmptyLatentImage',
    'LoadImage',
    'VAEEncode',
    'SetLatentNoiseMask',
    'KSampler',
    'VAEDecode',
    'SaveImage',
  ],
  build: buildSdxlPrompt,
};

const ANIMA_BASE_SPEC = {
  capabilities: {
    canonical: 'anima-base-v1',
    modes: { t2i: true, img2img: false, edit: false, inpaint: true },
    supportsNegativePrompt: true,
    supportsImageInput: true,
    supportsMask: true,
    loaderKind: 'split-or-checkpoint',
    defaults: {
      unet: 'anima-base-v1.0.safetensors',
      clip: 'qwen_3_06b_base.safetensors',
      clipType: 'stable_diffusion',
      vae: 'qwen_image_vae.safetensors',
      modelPatch: 'anima-lllite-inpainting-v2.safetensors',
      width: 1024,
      height: 1024,
      step: 8,
      steps: 30,
      cfg: 4,
      sampler_name: 'er_sde',
      inpaintSamplerName: 'euler',
      scheduler: 'simple',
      denoise: 1,
    },
    limitations: [
      'Official CLIPLoader type is "stable_diffusion".',
      'Unmasked img2img/reference editing is not supported; inpainting requires image + mask + LLLite patch.',
      'Designed for anime/non-photorealistic generation; weak photorealism and typography.',
    ],
  },
  requiredNodes: [
    'UNETLoader',
    'CLIPLoader',
    'VAELoader',
    'CheckpointLoaderSimple',
    'ModelPatchLoader',
    'AnimaLLLiteApply',
    'CLIPTextEncode',
    'EmptyLatentImage',
    'LoadImage',
    'KSampler',
    'VAEDecode',
    'SaveImage',
  ],
  build: buildAnimaPrompt,
};

const ANIMA_PREVIEW_SPEC = {
  capabilities: {
    canonical: 'anima-preview',
    modes: { t2i: true, img2img: false, edit: false, inpaint: false },
    supportsNegativePrompt: true,
    supportsImageInput: false,
    supportsMask: false,
    loaderKind: 'split-or-checkpoint',
    defaults: {
      unet: 'anima-preview3-base.safetensors',
      clip: 'qwen_3_06b_base.safetensors',
      clipType: 'stable_diffusion',
      vae: 'qwen_image_vae.safetensors',
      width: 1024,
      height: 1024,
      step: 8,
      steps: 30,
      cfg: 4,
      sampler_name: 'er_sde',
      scheduler: 'simple',
      denoise: 1,
    },
    limitations: [
      'Text-to-image only; image and mask inputs are not supported.',
      'Official CLIPLoader type is "stable_diffusion".',
    ],
  },
  requiredNodes: [
    'UNETLoader',
    'CLIPLoader',
    'VAELoader',
    'CheckpointLoaderSimple',
    'CLIPTextEncode',
    'EmptyLatentImage',
    'KSampler',
    'VAEDecode',
    'SaveImage',
  ],
  build: buildAnimaPrompt,
};

const MINIMAX_H3_SPEC = {
  capabilities: {
    canonical: 'minimax-h3-image',
    modes: { t2i: true, img2img: false, edit: true, inpaint: false },
    supportsNegativePrompt: false,
    supportsImageInput: true,
    supportsMask: false,
    loaderKind: 'split',
    defaults: {
      unet: 'minimax_h3_image_pruned_int8_convrot.safetensors',
      clip: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
      clipType: 'minimax',
      vae: 'minimax_h3_image_vae_fp16.safetensors',
      width: 2048,
      height: 2048,
      step: 32,
      steps: 6,
      cfg: 1,
      sampler_name: 'euler',
      scheduler: 'simple',
      denoise: 1,
    },
    limitations: [
      'Dimensions must be multiples of 32 (4 MP to ~20 MP recommended; 2048x2048 default T2I, 0 auto-sizes in edit).',
      'Uses ConditioningZeroOut instead of a negative prompt encoder.',
      'Mask inpainting is not supported by MiniMaxH3ImageConditioning.',
    ],
  },
  requiredNodes: [
    'UNETLoader',
    'CLIPLoader',
    'VAELoader',
    'LoadImage',
    'MiniMaxH3ImageConditioning',
    'ConditioningZeroOut',
    'KSampler',
    'VAEDecode',
    'SaveImage',
  ],
  build: buildMiniMaxH3Prompt,
};

const MOSS_SHARED_LIMITATIONS = [
  'Width and height must be positive multiples of 16.',
  'Image editing requires an edit LoRA (e.g. moss_image_edit_lora_rank_64_bf16.safetensors) and TextEncodeMOSSImageEdit.',
  'Mask inpainting is not supported by TextEncodeMOSSImageEdit.',
];

const MOSS_SHARED_NODES = [
  'UNETLoader',
  'CLIPLoader',
  'VAELoader',
  'CLIPTextEncode',
  'EmptyFlux2LatentImage',
  'LoraLoaderModelOnly',
  'SkipLayerGuidanceDiTSimple',
  'LoadImage',
  'ImageScaleToTotalPixels',
  'ImageScale',
  'GetImageSize',
  'TextEncodeMOSSImageEdit',
  'KSampler',
  'VAEDecode',
  'SaveImage',
];

function createMossSpec(canonical, unet) {
  return {
    capabilities: {
      canonical,
      modes: { t2i: true, img2img: false, edit: true, inpaint: false },
      supportsNegativePrompt: true,
      supportsImageInput: true,
      supportsMask: false,
      loaderKind: 'split',
      defaults: {
        unet,
        clip: 'qwen3.5_9b_w4a8_gptq.safetensors',
        clipType: 'moss_image',
        vae: 'flux2-vae_small.safetensors',
        lora: 'moss_image_edit_lora_rank_64_bf16.safetensors',
        width: 1024,
        height: 1024,
        step: 16,
        steps: 25,
        cfg: 2.5,
        sampler_name: 'er_sde',
        scheduler: 'simple',
        editSteps: 30,
        editCfg: 4,
        editSamplerName: 'euler',
        editScheduler: 'normal',
        denoise: 1,
      },
      limitations: MOSS_SHARED_LIMITATIONS,
    },
    requiredNodes: MOSS_SHARED_NODES,
    build: buildMossPrompt,
  };
}

const MOSS_SFT_SPEC = createMossSpec('moss-image', 'moss_image_sft_int8_convrot.safetensors');
const MOSS_BASE_SPEC = createMossSpec('moss-image-base', 'moss_image_base_int8_convrot.safetensors');

const UNLIMITED_SVG_SPEC = {
  capabilities: {
    canonical: 'unlimited-svg',
    modes: { t2i: false, img2img: false, edit: false, inpaint: false, imageToSvg: true },
    supportsNegativePrompt: false,
    supportsImageInput: true,
    supportsMask: false,
    loaderKind: 'text_encoder',
    defaults: {
      temperature: 0, maxTokens: 30000, imageSize: 2048, autoCloseSvg: true, cropToAspect: false,
      repetitionPenalty: 1, noRepeatNgramSize: 0,
    },
    limitations: ['Requires an input image and a compatible Unlimited-SVG extension.'],
  },
  requiredNodes: ['LoadImage', 'SaveSVGNode', 'CLIPLoader', 'UnlimitedSVG_ImageToSVG', 'UnlimitedSVGLoader', 'UnlimitedSVGImageToSVG'],
  build: buildUnlimitedSvgPrompt,
};

export function readSvgRepetitionControls(raw) {
  const defaults = UNLIMITED_SVG_SPEC.capabilities.defaults;
  return {
    repetition_penalty: readNumber(raw.repetitionPenalty, 'repetitionPenalty', { min: 0.5, max: 2, defaultValue: defaults.repetitionPenalty }),
    no_repeat_ngram_size: readInteger(raw.noRepeatNgramSize, 'noRepeatNgramSize', { min: 0, max: 64, defaultValue: defaults.noRepeatNgramSize }),
  };
}

function buildUnlimitedSvgPrompt(spec, parsed) {
  const { raw, image, clip } = parsed;
  if (!image) throw Error('Unlimited-SVG requires an input image');
  for (const key of ['checkpoint', 'unet', 'vae', 'lora', 'modelPatch']) {
    if (parsed[key]) throw Error(`Unlimited-SVG does not support ${key}`);
  }
  const backend = raw.backend ?? 'nynxz';
  if (!['nynxz', 'jtydhr88'].includes(backend)) throw Error('Invalid Unlimited-SVG backend');
  const nynxz = backend === 'nynxz';
  const defaults = spec.capabilities.defaults;
  const temperature = readNumber(raw.temperature, 'temperature', { min: 0, max: 2, defaultValue: defaults.temperature });
  const maxTokens = readInteger(raw.maxTokens, 'maxTokens', { min: nynxz ? 64 : 1, max: 32768, defaultValue: defaults.maxTokens });
  const seed = readInteger(raw.seed, 'seed', { min: 0, max: Number.MAX_SAFE_INTEGER, defaultValue: 0 });
  const imageSize = raw.imageSize ?? defaults.imageSize;
  if (![2048, 1280, 1024].includes(imageSize)) throw Error('Invalid imageSize');
  for (const key of ['autoCloseSvg', 'cropToAspect']) {
    if (raw[key] !== undefined && typeof raw[key] !== 'boolean') throw Error(`${key} must be a boolean`);
  }
  const graph = createGraph();
  const source = graph.add('LoadImage', { image });
  const inputs = { image: [source, 0], mask: [source, 1], temperature, seed };
  let converter;
  if (nynxz) {
    const model = graph.add('CLIPLoader', { clip_name: clip ?? 'unlimited_svg_bf16.safetensors', type: 'stable_diffusion', device: 'default' });
    converter = graph.add('UnlimitedSVG_ImageToSVG', {
      ...inputs, model: [model, 0], max_tokens: maxTokens, top_p: 1, top_k: 0,
      ...readSvgRepetitionControls(raw), image_size: imageSize,
      prompt: parsed.promptText.trim() ? parsed.promptText : '<image> SVG:',
      auto_close_svg: raw.autoCloseSvg ?? defaults.autoCloseSvg,
      crop_to_aspect: raw.cropToAspect ?? defaults.cropToAspect,
    });
  } else {
    const model = graph.add('UnlimitedSVGLoader', { model_name: clip ?? 'unlimited_svg.safetensors' });
    converter = graph.add('UnlimitedSVGImageToSVG', { ...inputs, clip: [model, 0], max_length: maxTokens });
  }
  graph.add('SaveSVGNode', { svg: [converter, 0], filename_prefix: 'svg/orime_unlimited_svg' });
  return graph.prompt;
}

const IDEOGRAM_SPEC = {
  capabilities: {
    canonical: 'ideogram-4.6',
    modes: { t2i: true, img2img: false, edit: true, inpaint: false },
    supportsNegativePrompt: false,
    supportsCfg: false,
    supportsImageInput: true,
    supportsReferences: true,
    supportsMask: false,
    loaderKind: 'split',
    defaults: {
      unet: 'ideogram_4.6_int8_convrot.safetensors',
      clip: 'qwen3vl_8b_int8_convrot.safetensors',
      clipType: 'ideogram4',
      clipDevice: 'default',
      vae: 'flux2-vae.safetensors',
      magicPromptLora: 'qwen3vl_8b_ideogram_4.6_magic_prompt_lora_bf16.safetensors',
      magicPrompt: false,
      magicPromptMaxLength: 8192,
      magicPromptTemperature: 0.7,
      magicPromptTopK: 20,
      magicPromptTopP: 0.8,
      width: 1024,
      height: 1024,
      step: 16,
      minDimension: 256,
      maxDimension: 8192,
      maxPixels: 4096 * 4096,
      maxAspectRatio: 6,
      steps: 12,
      sampler_name: 'euler',
      mu: 1.25,
      std: 2.25,
      alpha: 0.25,
      snapback: true,
      snapbackThreshold: 15,
      snapbackBlur: 8,
      snapbackFeather: 60,
      snapbackShadeMatch: true,
    },
    limitations: [
      'Requires ComfyUI v0.48.0+ (Ideogram4Scheduler, ReferenceMultiLatent, Ideogram46Snapback, ResizeImageMaskNode "stretch to multiple", CLIPLoader type "ideogram4").',
      'Dimensions must be multiples of 16 between 256 and 8192 per side, total pixels <= 4096x4096, and aspect ratio <= 6:1.',
      'CFG-free 12-step flow-matching sampler (SamplerCustomAdvanced + BasicGuider + Ideogram4Scheduler); negative prompts and CFG are not used.',
      'Use standard flux2-vae.safetensors (not flux2-vae_small.safetensors or custom pre-normalized VAEs).',
      'Magic Prompt requires the optional Qwen3-VL-8B magic prompt LoRA (loaded with strength_model: 0, strength_clip: 1) and Ideogram46MagicPrompt.',
      'No native mask input; Snapback preserves unchanged pixels automatically and Canvas painted masks are composited after generation.',
    ],
  },
  requiredNodes: [
    'UNETLoader',
    'CLIPLoader',
    'VAELoader',
    'LoraLoader',
    'Ideogram46MagicPrompt',
    'CLIPTextEncode',
    'LoadImage',
    'ResizeImageMaskNode',
    'GetImageSize',
    'ReferenceMultiLatent',
    'EmptyFlux2LatentImage',
    'PrimitiveInt',
    'RandomNoise',
    'BasicGuider',
    'KSamplerSelect',
    'Ideogram4Scheduler',
    'SamplerCustomAdvanced',
    'VAEDecode',
    'Ideogram46Snapback',
    'SaveImage',
  ],
  build: buildIdeogramPrompt,
};

/** Read the editable sampler controls for initial builds and subsequent Canvas widget updates. */
export function readIdeogramControls(raw) {
  const { defaults } = IDEOGRAM_SPEC.capabilities;
  const clipDevice = raw.clipDevice === undefined ? defaults.clipDevice : raw.clipDevice;
  if (!['default', 'cpu'].includes(clipDevice)) throw Error('clipDevice must be default or cpu');
  const flag = (key) => {
    if (raw[key] === undefined) return defaults[key];
    if (typeof raw[key] !== 'boolean') throw Error(`${key} must be boolean`);
    return raw[key];
  };
  const magicPrompt = flag('magicPrompt'),
    snapback = flag('snapback');
  const width = readDimension(raw.width, 'width', defaults.step, { defaultValue: defaults.width });
  const height = readDimension(raw.height, 'height', defaults.step, { defaultValue: defaults.height });
  if (
    Math.min(width, height) < defaults.minDimension ||
    Math.max(width, height) > defaults.maxDimension ||
    width * height > defaults.maxPixels ||
    Math.max(width / height, height / width) > defaults.maxAspectRatio
  ) {
    throw Error(
      'Invalid Ideogram width or height: use 256..8192, at most 4096² pixels and a 6:1 aspect ratio',
    );
  }
  const numeric = (key, min, max, read = readNumber) =>
    read(raw[key], key, { min, max, defaultValue: defaults[key] });
  const schedule = {
    steps: numeric('steps', 1, 200, readInteger),
    mu: numeric('mu', -10, 10),
    std: numeric('std', 0.1, 5),
    alpha: numeric('alpha', 0, 2),
  };
  const expansion = {
    max_length: numeric('magicPromptMaxLength', 1, 32768, readInteger),
    temperature: numeric('magicPromptTemperature', 0, 2),
    top_k: numeric('magicPromptTopK', 0, 1000, readInteger),
    top_p: numeric('magicPromptTopP', 0, 1),
  };
  const restoration = {
    change_threshold: numeric('snapbackThreshold', 0, 255),
    blur: numeric('snapbackBlur', 0, 64),
    feather: numeric('snapbackFeather', 0, 512),
    shade_match: flag('snapbackShadeMatch'),
  };
  const seed = readInteger(raw.seed, 'seed', { min: 0, max: Number.MAX_SAFE_INTEGER, defaultValue: 0 });
  const samplerName =
    readOptionalString(raw.sampler_name ?? raw.sampler, 'sampler_name') ?? defaults.sampler_name;
  return {
    width,
    height,
    schedule,
    expansion,
    restoration,
    clipDevice,
    magicPrompt,
    snapback,
    seed,
    samplerName,
  };
}

function buildIdeogramPrompt({ capabilities: { defaults } }, { raw, promptText, unet, clip, vae, image }) {
  for (const key of ['checkpoint', 'modelPatch', 'lora']) {
    if (raw[key] !== undefined)
      throw Error(`Ideogram 4.6 does not support ${key}; use split loaders and magicPromptLora.`);
  }
  if (raw.mask) throw Error('Ideogram 4.6 does not support a native mask');
  const references = raw.references === undefined ? [] : raw.references;
  if (
    !Array.isArray(references) ||
    Array.from(references).some((name) => typeof name !== 'string' || !name.trim())
  ) {
    throw Error('references must be an array of non-empty filenames');
  }
  const images = image ? [image, ...references] : references;
  if (images.length > 50) throw Error('image and references support up to 50 images');
  const automatic = image !== undefined && raw.width === undefined && raw.height === undefined;
  const {
    width,
    height,
    schedule,
    expansion,
    restoration,
    clipDevice,
    magicPrompt,
    snapback,
    seed,
    samplerName,
  } = readIdeogramControls(raw);
  const graph = createGraph();
  const { modelRef, clipRef, vaeRef } = addSplitLoaders(graph, {
    unetName: unet ?? defaults.unet,
    clipName: clip ?? defaults.clip,
    vaeName: vae ?? defaults.vae,
    clipType: defaults.clipType,
    clipDevice,
  });
  const originals = images.map((name) => [graph.add('LoadImage', { image: name }), 0]);
  const resized = originals.map((input) => [
    graph.add('ResizeImageMaskNode', {
      input,
      resize_type: 'stretch to multiple',
      'resize_type.multiple': 32,
      scale_method: 'lanczos',
    }),
    0,
  ]);
  let dimensions = { width, height };
  if (automatic) {
    const size = graph.add('GetImageSize', { image: resized[0] });
    dimensions = { width: [size, 0], height: [size, 1] };
  } else if (magicPrompt) {
    dimensions = {
      width: [graph.add('PrimitiveInt', { value: width }), 0],
      height: [graph.add('PrimitiveInt', { value: height }), 0],
    };
  }
  let text = promptText;
  if (magicPrompt) {
    const lora = graph.add('LoraLoader', {
      model: modelRef,
      clip: clipRef,
      strength_model: 0,
      strength_clip: 1,
      lora_name: readOptionalString(raw.magicPromptLora, 'magicPromptLora') ?? defaults.magicPromptLora,
    });
    const inputs = { clip: [lora, 1], prompt: text, ...dimensions, seed, ...expansion };
    originals.forEach((link, i) => {
      inputs[`images.image${i + 1}`] = link;
    });
    text = [graph.add('Ideogram46MagicPrompt', inputs), 0];
  }
  let conditioning = [graph.add('CLIPTextEncode', { clip: clipRef, text }), 0];
  if (resized.length) {
    const inputs = { positive: conditioning, vae: vaeRef, resolution: 'keep resolution' };
    resized.forEach((link, i) => {
      inputs[`images.image${i}`] = link;
    });
    conditioning = [graph.add('ReferenceMultiLatent', inputs), 0];
  }
  const latent = automatic
    ? [conditioning[0], 2]
    : [graph.add('EmptyFlux2LatentImage', { ...dimensions, batch_size: 1 }), 0];
  const sample = graph.add('SamplerCustomAdvanced', {
    noise: [graph.add('RandomNoise', { noise_seed: seed }), 0],
    guider: [graph.add('BasicGuider', { model: modelRef, conditioning }), 0],
    sampler: [graph.add('KSamplerSelect', { sampler_name: samplerName }), 0],
    sigmas: [graph.add('Ideogram4Scheduler', { ...schedule, ...dimensions }), 0],
    latent_image: latent,
  });
  let output = [graph.add('VAEDecode', { samples: [sample, 0], vae: vaeRef }), 0];
  if (image && snapback) {
    output = [graph.add('Ideogram46Snapback', { image: output, reference: originals[0], ...restoration }), 0];
  }
  graph.add('SaveImage', { images: output, filename_prefix: 'orime_ideogram_4_6' });
  return graph.prompt;
}

const audioCapabilities = {
  modes: { textToAudio: true },
  supportsNegativePrompt: false,
  supportsImageInput: false,
  supportsMask: false,
};

const ACE_MUSIC = {
  capabilities: {
    ...audioCapabilities,
    canonical: 'ace-music-v1-flash',
    loaderKind: 'checkpoint',
    defaults: {
      checkpoint: 'ace_music_v1_flash_int8_convrot.safetensors',
      lyrics: '', duration: 30, steps: 15, useAbc: true,
    },
    limitations: ['The song can finish before the requested duration.'],
  },
  requiredNodes: [
    'CheckpointLoaderSimple', 'TextEncodeAceMusicFlash', 'EmptyAceMusicFlashLatentAudio',
    'ConditioningZeroOut', 'KSampler', 'VAEDecodeAudio', 'SaveAudioAdvanced',
  ],
  build: buildAudioPrompt,
};

const IRODORI = {
  capabilities: {
    ...audioCapabilities,
    canonical: 'irodori-tts-v5-small',
    loaderKind: 'IrodoriTTSGenerate',
    defaults: { voice: '', style: '', seconds: 0, steps: 40, allowDownload: false },
    limitations: ['Requires ComfyUI-IrodoriTTS with v5 support.'],
  },
  requiredNodes: ['IrodoriTTSGenerate', 'SaveAudioAdvanced'],
  build: buildAudioPrompt,
};

export function readAudioControls(family, raw) {
  const spec = resolveSpec(family);
  if (!spec.capabilities.modes.textToAudio) throw Error('Expected an audio recipe');
  const music = spec === ACE_MUSIC;
  const { defaults } = spec.capabilities;
  const text = readPromptString(raw.prompt, 'prompt');
  if (!text.trim()) throw Error(music ? '曲のイメージを入力してください。' : '読み上げる文章を入力してください。');
  const seed = readInteger(raw.seed, 'seed', { min: 0, max: Number.MAX_SAFE_INTEGER, defaultValue: 0 });
  const steps = readInteger(raw.steps, 'steps', { min: 1, max: 200, defaultValue: defaults.steps });
  const toggle = music ? 'useAbc' : 'allowDownload';
  if (raw[toggle] !== undefined && typeof raw[toggle] !== 'boolean')
    throw Error(`${toggle} must be a boolean`);
  if (music) return {
    seed, steps, caption: text, lyrics: readPromptString(raw.lyrics, 'lyrics'),
    duration: readNumber(raw.duration, 'duration', { min: 1, max: 600, defaultValue: defaults.duration }),
    use_abc: raw.useAbc ?? defaults.useAbc,
  };
  const caption = readPromptString(raw.voice, 'voice');
  return {
    text, seed, steps, caption, mode: caption.trim() ? 'text_caption' : 'text',
    style_caption: readPromptString(raw.style, 'style'),
    seconds: readNumber(raw.seconds, 'seconds', { min: 0, max: 60, defaultValue: defaults.seconds }),
    allow_download: raw.allowDownload ?? defaults.allowDownload,
  };
}

function buildAudioPrompt(spec, parsed) {
  for (const key of ['unet', 'clip', 'vae', 'lora', 'modelPatch']) {
    if (parsed[key]) throw Error(`Audio recipes do not support ${key}`);
  }
  const music = spec === ACE_MUSIC;
  if (!music && parsed.checkpoint) throw Error('Irodori uses its own model loader');
  const controls = readAudioControls(spec.capabilities.canonical, parsed.raw);
  const graph = createGraph();
  let audio;
  if (music) {
    const { steps, ...encoding } = controls;
    const loader = graph.add('CheckpointLoaderSimple', {
      ckpt_name: parsed.checkpoint ?? spec.capabilities.defaults.checkpoint,
    });
    const encoder = graph.add('TextEncodeAceMusicFlash', {
      clip: [loader, 1], ...encoding, plan_mode: 'generate',
    });
    const latent = graph.add('EmptyAceMusicFlashLatentAudio', { seconds: [encoder, 1], batch_size: 1 });
    const zero = graph.add('ConditioningZeroOut', { conditioning: [encoder, 0] });
    const sampler = graph.add('KSampler', {
      model: [loader, 0], positive: [encoder, 0], negative: [zero, 0], latent_image: [latent, 0],
      seed: encoding.seed, steps, cfg: 1, sampler_name: 'ab3', scheduler: 'simple', denoise: 1,
    });
    audio = graph.add('VAEDecodeAudio', { samples: [sampler, 0], vae: [loader, 2] });
  } else {
    audio = graph.add('IrodoriTTSGenerate', {
      model_name: 'Irodori-TTS-v5-Small', ...controls,
      cfg_text: 3, cfg_reference: 5, cfg_caption: 3, duration_scale: 1,
      device: 'auto', precision: 'fp32', codec_device: 'cpu', unload_after_generate: true,
    });
  }
  graph.add('SaveAudioAdvanced', {
    audio: [audio, 0], format: 'flac', filename_prefix: music ? 'audio/orime_ace' : 'audio/orime_irodori',
  });
  return graph.prompt;
}

const FAMILY_SPECS = {
  'ace-music-v1-flash': ACE_MUSIC,
  'irodori-tts-v5-small': IRODORI,
  'ideogram-4.6': IDEOGRAM_SPEC,
  'ideogram4.6': IDEOGRAM_SPEC,
  'ideogram-46': IDEOGRAM_SPEC,
  ideogram46: IDEOGRAM_SPEC,
  'unlimited-svg': UNLIMITED_SVG_SPEC,
  unlimited_svg: UNLIMITED_SVG_SPEC,
  unlimitedsvg: UNLIMITED_SVG_SPEC,
  sdxl: SDXL_SPEC,
  anima: ANIMA_BASE_SPEC,
  'anima-base-v1': ANIMA_BASE_SPEC,
  'anima-base': ANIMA_BASE_SPEC,
  'anima-base-v1.0': ANIMA_BASE_SPEC,
  'anima-preview': ANIMA_PREVIEW_SPEC,
  'anima-preview3': ANIMA_PREVIEW_SPEC,
  'minimax-h3': MINIMAX_H3_SPEC,
  'minimax-h3-image': MINIMAX_H3_SPEC,
  moss: MOSS_SFT_SPEC,
  'moss-image': MOSS_SFT_SPEC,
  'moss-base': MOSS_BASE_SPEC,
  'moss-image-base': MOSS_BASE_SPEC,
};

function resolveSpec(family) {
  if (typeof family !== 'string' || family.trim() === '') {
    throw new Error('Unknown or missing model family');
  }
  const normalized = family.trim().toLowerCase();
  const spec = FAMILY_SPECS[normalized];
  if (!spec) {
    throw new Error(`Unsupported model family: "${family}"`);
  }
  return spec;
}

function parseSettings(spec, settings) {
  if (settings !== undefined && !isPlainObject(settings)) {
    throw new Error('settings must be a plain object');
  }
  const raw = settings ?? {};

  const promptText = readPromptString(raw.prompt, 'prompt');
  const negativeText = readPromptString(raw.negative, 'negative');
  const checkpoint = readOptionalString(raw.checkpoint, 'checkpoint');
  const unet = readOptionalString(raw.unet, 'unet');
  const clip = readOptionalString(raw.clip, 'clip');
  const vae = readOptionalString(raw.vae, 'vae');
  const lora = readOptionalString(raw.lora, 'lora');
  const modelPatch = readOptionalString(raw.modelPatch, 'modelPatch');
  const image = readOptionalString(raw.image, 'image');
  const mask = readMaskSetting(raw.mask);

  const caps = spec.capabilities;
  if (!caps.supportsImageInput && image !== undefined) {
    throw new Error(`Image input/editing is not supported for ${caps.canonical}`);
  }
  if (!caps.supportsMask && mask.active) {
    throw new Error(`Mask inpainting is not supported for ${caps.canonical}`);
  }
  if (mask.active && image === undefined) {
    throw new Error(`Mask inpainting requires an input image for ${caps.canonical}`);
  }

  return {
    raw,
    promptText,
    negativeText,
    checkpoint,
    unet,
    clip,
    vae,
    lora,
    modelPatch,
    image,
    mask,
  };
}

export const recipeCapabilities = deepFreeze(
  Object.fromEntries(
    Object.entries(FAMILY_SPECS).map(([key, spec]) => [key, spec.capabilities]),
  ),
);

export const requiredNodes = deepFreeze(
  Object.fromEntries(
    Object.entries(FAMILY_SPECS).map(([key, spec]) => [key, spec.requiredNodes]),
  ),
);

/**
 * Builds a ComfyUI API prompt graph for the given model family and settings.
 * @param {string} family
 * @param {Record<string, unknown>} [settings]
 * @returns {Record<string, { class_type: string, inputs: Record<string, unknown> }>}
 */
export function buildRecipe(family, settings = {}) {
  const spec = resolveSpec(family);
  const parsed = parseSettings(spec, settings);
  return spec.build(spec, parsed);
}

/**
 * Returns the deduplicated list of ComfyUI class_type names required for a specific buildRecipe call.
 * @param {string} family
 * @param {Record<string, unknown>} [settings]
 * @returns {string[]}
 */
export function getRequiredNodes(family, settings = {}) {
  const prompt = buildRecipe(family, settings);
  return [...new Set(Object.values(prompt).map((node) => node.class_type))];
}

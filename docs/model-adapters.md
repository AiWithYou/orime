# Model adapter contract

Adapters construct ComfyUI API prompt objects, not frontend workflow serialization. Input names and node classes must be based on current official source. Expose model-family-specific capabilities; never emulate unsupported mask/reference controls silently. Preserve explicit user filenames; detect missing nodes before queueing. Default model filenames are suggestions only.

Model weights are not bundled. Use the filenames reported by the connected ComfyUI instance; matching a filename does not establish model compatibility.

## Module API (`adapters/recipes.mjs`)

`adapters/recipes.mjs` is a dependency-free, browser-compatible ES module (no Node-only built-ins) exporting:

- **`buildRecipe(family, settings = {})`**: Builds and returns a ComfyUI API prompt graph (`{ [nodeId]: { class_type, inputs } }`). Throws an explicit `Error` for unknown families, invalid settings, conflicting loaders, or unsupported modes (such as image editing on a text-to-image-only variant or mask controls on models without mask wiring).
- **`recipeCapabilities`**: Frozen map keyed by every supported `family` / variant ID and alias, describing supported modes, negative prompt support, mask support, loader kind, defaults, and verified limitations.
- **`requiredNodes`**: Frozen map keyed by every supported `family` / variant ID and alias, listing every ComfyUI `class_type` that `buildRecipe` can emit for that family/variant so callers can check `/object_info` before queueing.
- **`getRequiredNodes(family, settings = {})`**: Convenience helper that returns the exact deduplicated array of ComfyUI `class_type` names emitted for a specific `buildRecipe(family, settings)` call (useful when a server supports a family's T2I graph but lacks nodes required only for editing/inpainting).

- **`readIdeogramControls(settings)`** validates the editable Ideogram sampler, size, Magic Prompt and Snapback controls for both new and compiled recipes.
- **`readAudioControls(family, settings)`** validates music and speech inputs before creating or updating the graph.

## Supported Families and Variants

| Family / Alias | Canonical Variant | Supported Modes | Default Loaders |
| --- | --- | --- | --- |
| `ace-music-v1-flash` | `ace-music-v1-flash` | Text and optional lyrics to music | `CheckpointLoaderSimple` |
| `irodori-tts-v5-small` | `irodori-tts-v5-small` | Japanese text to speech, optional voice and style descriptions | `IrodoriTTSGenerate` |
| `unlimited-svg`, `unlimited_svg`, `unlimitedsvg` | `unlimited-svg` | Image to SVG | `CLIPLoader` or `UnlimitedSVGLoader` |
| `ideogram-4.6`, `ideogram4.6`, `ideogram-46`, `ideogram46` | `ideogram-4.6` | `t2i`, `edit`, references | Separate diffusion model, Qwen3-VL-8B and FLUX.2 VAE |
| `sdxl` | `sdxl` | `t2i`, `img2img`, `inpaint` | `CheckpointLoaderSimple` (+ optional `VAELoader`) |
| `anima`, `anima-base-v1`, `anima-base`, `anima-base-v1.0` | `anima-base-v1` | `t2i`, `inpaint` (LLLite mask patch) | `UNETLoader` + `CLIPLoader` (`type: "stable_diffusion"`) + `VAELoader` (or `CheckpointLoaderSimple` via `checkpoint`) |
| `anima-preview`, `anima-preview3` | `anima-preview` | `t2i` only | `UNETLoader` + `CLIPLoader` (`type: "stable_diffusion"`) + `VAELoader` (or `CheckpointLoaderSimple` via `checkpoint`) |
| `minimax-h3`, `minimax-h3-image` | `minimax-h3-image` | `t2i`, `edit` | `UNETLoader` + `CLIPLoader` (`type: "minimax"`) + `VAELoader` |
| `moss`, `moss-image` | `moss-image` | `t2i`, `edit` (with edit LoRA) | `UNETLoader` + `CLIPLoader` (`type: "moss_image"`) + `VAELoader` |
| `moss-base`, `moss-image-base` | `moss-image-base` | `t2i`, `edit` (with edit LoRA) | `UNETLoader` + `CLIPLoader` (`type: "moss_image"`) + `VAELoader` |

Family matching is case-insensitive and trims surrounding whitespace.

## `settings` Fields

| Field | Type | Description |
| --- | --- | --- |
| `prompt` | `string` | Positive text prompt (default `""`). |
| `negative` | `string` | Negative text prompt (default `""`). Ignored by `ideogram-4.6` (positive conditioning only) and `minimax-h3-image` (uses `ConditioningZeroOut`) (`recipeCapabilities[family].supportsNegativePrompt === false`). |
| `width`, `height` | `number` | Target output pixel dimensions. Must respect each family's alignment step (`8` for SDXL/Anima, `16` for MOSS-Image and Ideogram 4.6, `32` for MiniMax-H3-Image). For `minimax-h3-image` edit mode, `0` or omitted lets `MiniMaxH3ImageConditioning` compute reference-scaled dimensions; for `moss-image` edit mode, omitting both uses `GetImageSize` from the 1 MP scaled input image. |
| `seed` | `number` | Non-negative integer noise seed (`default: 0`). |
| `steps` | `number` | Positive integer sampling step count (`1..200` for Ideogram 4.6, otherwise `1..10000`). |
| `cfg` | `number` | Classifier-Free Guidance scale (`0..100`). Unused by Ideogram 4.6. |
| `denoise` | `number` | Denoising strength in `[0, 1]`. |
| `sampler`, `sampler_name` | `string` | Optional ComfyUI `KSampler` sampler name override. |
| `scheduler` | `string` | Optional ComfyUI `KSampler` scheduler override. |
| `checkpoint` | `string` | Checkpoint filename for `CheckpointLoaderSimple` (`sdxl`, or single-file `anima` override). Rejected for `ideogram-4.6`, `minimax-h3-image` and `moss-image`. |
| `unet` | `string` | Diffusion model filename for `UNETLoader` (`anima`, `ideogram-4.6`, `minimax-h3-image`, `moss-image`). Rejected for `sdxl` and when combined with `checkpoint`. |
| `clip` | `string` | Text encoder filename (also selects the Unlimited-SVG model for either backend). Used by `CLIPLoader` (`anima`, `ideogram-4.6`, `minimax-h3-image`, `moss-image`). Rejected for `sdxl` and when combined with `checkpoint`. |
| `vae` | `string` | VAE filename for `VAELoader`. Supported across diffusion families (optional override on `sdxl`). |
| `lora` | `string` | Optional edit LoRA filename override for `moss-image` edit mode (`LoraLoaderModelOnly`). |
| `modelPatch` | `string` | Optional LLLite model patch filename override for `anima-base-v1` inpainting (`ModelPatchLoader`). |
| `image` | `string` | Input image filename (for `LoadImage`) to enter `img2img` / `edit` / `inpaint` mode. |
| `mask` | `boolean \| string` | Mask flag (`true` to use the input image's alpha channel via `LoadImage` output slot `1`, or a separate mask image filename string). Throws an `Error` if truthy without `image` or on any family/variant that does not wire mask inpainting (`anima-preview`, `ideogram-4.6`, `minimax-h3-image`, `moss-image`, `unlimited-svg`). |

## Family Specifications and Defaults

### 1. SDXL (`sdxl`)
- **Suggested checkpoint**: `sd_xl_base_1.0.safetensors`
- **Defaults**: `1024x1024` (step `8`), `steps: 25`, `cfg: 7`, `sampler_name: "dpmpp_2m"`, `scheduler: "karras"`, `denoise: 1` (`t2i`) / `0.75` (`img2img`, `inpaint`)
- **T2I graph**: `CheckpointLoaderSimple` -> `CLIPTextEncode` (pos/neg) + `EmptyLatentImage` -> `KSampler` -> `VAEDecode` -> `SaveImage`
- **img2img (`image`, no `mask`)**: `LoadImage` -> `VAEEncode` -> `KSampler` -> `VAEDecode` -> `SaveImage`
- **inpaint (`image` + `mask`)**: `LoadImage` -> `VAEEncode` -> `SetLatentNoiseMask` -> `KSampler` -> `VAEDecode` -> `SaveImage` (mask from `LoadImage` slot `1`, or a second `LoadImage` if `mask` is a separate filename)

### 2. Anima (`anima`, `anima-base-v1`, `anima-preview`)
- **Suggested files**:
  - `unet`: `anima-base-v1.0.safetensors` (`anima` / `anima-base-v1`), `anima-preview3-base.safetensors` (`anima-preview`)
  - `clip`: `qwen_3_06b_base.safetensors` loaded via `CLIPLoader` with `type: "stable_diffusion"`
  - `vae`: `qwen_image_vae.safetensors`
  - `modelPatch` (inpaint only): `anima-lllite-inpainting-v2.safetensors`
- **Defaults**: `1024x1024` (step `8`), `steps: 30`, `cfg: 4`, `scheduler: "simple"`, `denoise: 1`; `sampler_name: "er_sde"` for T2I (`"euler"` for Base v1 LLLite inpainting)
- **Capabilities and limits**:
  - Official Anima templates use `CLIPLoader` with `type: "stable_diffusion"` (not `"cosmos"` or `"anima"`).
  - `anima-preview` is **T2I-only**; passing `image` or `mask` throws an explicit `Error`.
  - `anima` / `anima-base-v1` has no unmasked `img2img` or reference edit workflow; passing `image` without `mask` throws an explicit `Error`.
  - When both `image` and `mask` are provided on `anima-base-v1`, the adapter constructs the official Anima LLLite inpainting graph (`ModelPatchLoader` + `AnimaLLLiteApply` + `EmptyLatentImage`). Note that this requires an installed Anima LLLite inpainting model patch file.
  - Designed for anime/non-photorealistic generation; weak photorealism and typography.

### 3. MiniMax-H3-Image (`minimax-h3`, `minimax-h3-image`)
- **Suggested files**:
  - `unet`: `minimax_h3_image_pruned_int8_convrot.safetensors`
  - `clip`: `qwen3vl_32b_minimax_h3_int8_convrot.safetensors` loaded via `CLIPLoader` with `type: "minimax"`
  - `vae`: `minimax_h3_image_vae_fp16.safetensors`
- **Defaults**: `2048x2048` for T2I (step `32`; `0` auto-sizes from `image_1` in edit mode), `steps: 6`, `cfg: 1`, `sampler_name: "euler"`, `scheduler: "simple"`, `denoise: 1`
- **Graph**:
  - `UNETLoader` + `CLIPLoader` + `VAELoader` -> `MiniMaxH3ImageConditioning` -> `ConditioningZeroOut` -> `KSampler` -> `VAEDecode` -> `SaveImage`
  - In edit mode (`image` provided), `LoadImage` connects to `MiniMaxH3ImageConditioning` input `images.image_1`. Prompts may reference the source picture as `<Picture 1>`.
- **Capabilities and limits**:
  - Does not work well at low resolutions (effective range is ~4 MP to ~20 MP; recommended sweet spot is ~16 MP such as `4096x4096`, with `2048x2048` as the reduced 4 MP default).
  - Dimensions must be multiples of `32`.
  - Official workflows do not use a negative text encoder (`ConditioningZeroOut` + `cfg: 1`).
  - `MiniMaxH3ImageConditioning` has no `mask` input; passing `mask` throws an explicit `Error`.

### 4. MOSS-Image (`moss`, `moss-image`, `moss-base`, `moss-image-base`)
- **Suggested files**:
  - `unet`: `moss_image_sft_int8_convrot.safetensors` (`moss` / `moss-image`), `moss_image_base_int8_convrot.safetensors` (`moss-base` / `moss-image-base`)
  - `clip`: `qwen3.5_9b_w4a8_gptq.safetensors` loaded via `CLIPLoader` with `type: "moss_image"`
  - `vae`: `flux2-vae_small.safetensors`
  - `lora` (edit mode only): `moss_image_edit_lora_rank_64_bf16.safetensors`
- **Defaults**:
  - T2I: `1024x1024` (step `16`), `steps: 25`, `cfg: 2.5`, `sampler_name: "er_sde"`, `scheduler: "simple"`, `denoise: 1`
  - Edit: `steps: 30`, `cfg: 4`, `sampler_name: "euler"`, `scheduler: "normal"`, `denoise: 1`
- **T2I graph**: `UNETLoader` + `CLIPLoader` + `VAELoader` -> `CLIPTextEncode` (pos/neg) + `EmptyFlux2LatentImage` -> `KSampler` -> `VAEDecode` -> `SaveImage`
- **Edit graph (`image` provided)**: `UNETLoader` -> `LoraLoaderModelOnly` -> `SkipLayerGuidanceDiTSimple` (`single_layers: "22"`), `LoadImage` -> `ImageScale` (explicit output dimensions, `lanczos`, no crop) or `ImageScaleToTotalPixels` (automatic dimensions: `1.0` MP, `resolution_steps: 16`) -> `TextEncodeMOSSImageEdit` (pos/neg with `edit_format: "Moss-Image-Edit"`, `images.image_0`, `image_strength: 1`) -> `EmptyFlux2LatentImage` (explicit dimensions or `GetImageSize` from scaled image) -> `KSampler` -> `VAEDecode` -> `SaveImage`
- **Capabilities and limits**:
  - Width and height must be positive multiples of `16` (recommended pixel budget ~1M-2M; extrapolation ~0.25M-4M).
  - Base/SFT checkpoints do not natively accept reference images on their own; image editing requires an edit LoRA (e.g. `moss_image_edit_lora_rank_64_bf16.safetensors`) and `TextEncodeMOSSImageEdit` (ComfyUI >= 0.43.0).
  - `TextEncodeMOSSImageEdit` has no `mask` input; passing `mask` throws an explicit `Error`.

### Unlimited-SVG

Supply an `image` filename. The converter uses both LoadImage outputs: RGB from slot 0 and the source transparency from slot 1 for white compositing. A separate painted mask, checkpoint, UNet, VAE, LoRA or model patch raises an error. SaveSVGNode writes the SVG with the prefix `svg/orime_unlimited_svg`.

Canvas detects the installed converter from ComfyUI. Backend `nynxz` (preferred) uses CLIPLoader and UnlimitedSVG_ImageToSVG with the default prompt `<image> SVG:`. API callers can override it with a nonempty `prompt`. Its resolution choices are 2048, 1280 and 1024, with optional aspect cropping and automatic SVG closing. Backend `jtydhr88` pairs UnlimitedSVGLoader with UnlimitedSVGImageToSVG. Both accept a clip filename, temperature, token limit (default 30000) and seed. Unsupported backends and invalid numeric settings raise errors. [Model card](https://huggingface.co/baidu/Unlimited-SVG) · [Nynxz](https://github.com/Nynxz/ComfyUI-UnlimitedSVG) · [jtydhr88](https://github.com/jtydhr88/ComfyUI-UnlimitedSVG)

## Audio recipes

Both recipes require a nonblank `prompt` and accept `seed` and `steps`. They write FLAC via `SaveAudioAdvanced`. Canvas image inputs, masks, LoRAs and upscaling do not apply.

- `ace-music-v1-flash` uses `prompt` as the caption, `lyrics` (empty for instrumental), `duration` (1–600 seconds, default 30), and a compatible `checkpoint`. The encoder generates the plan and, by default, an ABC score. Set `useAbc` to false to skip score generation. An explicit ABC input in the node editor takes precedence. The actual duration drives the latent length. The encoder and KSampler share the seed. Sampling uses 15 steps by default, CFG 1, ab3 and simple. [ComfyUI nodes](https://github.com/Comfy-Org/ComfyUI/blob/6fe8a34635f29664a0e2b12cc135c4426fe24dda/comfy_extras/nodes_ace.py) · [Official workflow](https://github.com/Comfy-Org/workflow_templates/blob/main/templates/audio_ace_music_flash.json)
- `irodori-tts-v5-small` selects the standard `Irodori-TTS-v5-Small` model explicitly. It uses `prompt` for the text, optional `voice` and `style` captions, 40 steps by default and `seconds` from 0 (automatic) to 60. `allowDownload` defaults to false. When enabled the extension fetches missing files. [Node installation and inputs](https://github.com/hybskgks28275/ComfyUI-IrodoriTTS) · [Model](https://huggingface.co/Aratako/Irodori-TTS-v5-Small)

## Error Behavior

`buildRecipe(family, settings)` throws descriptive `Error` instances instead of silently falling back when:
- `family` is missing or unknown.
- `settings` is defined and not a plain object (including `null` or arrays), or any provided field has an invalid type/range (`prompt`, `negative`, `width`, `height`, `seed`, `steps`, `cfg`, `denoise`, model filenames).
- `width` or `height` violates the family's step alignment (`8` for SDXL/Anima, `16` for MOSS-Image and Ideogram 4.6, `32` for MiniMax-H3-Image).
- `checkpoint` is passed to `ideogram-4.6`, `minimax-h3-image` or `moss-image`, `unet`/`clip` is passed to `sdxl`, or `checkpoint` is combined with `unet`/`clip` on `anima`.
- `image` is passed to `anima-preview` (T2I-only) or passed to `anima-base-v1` without `mask`.
- `mask` is truthy without `image`, or passed to `anima-preview`, `ideogram-4.6`, `minimax-h3-image`, `moss-image`, or `unlimited-svg`.

## Official Comfy-Org Source References

- ComfyUI core nodes and model definitions:
  - https://github.com/Comfy-Org/ComfyUI/blob/master/nodes.py
  - https://github.com/Comfy-Org/ComfyUI/blob/master/comfy/supported_models.py
  - https://github.com/Comfy-Org/ComfyUI/blob/master/comfy/text_encoders/anima.py
  - https://github.com/Comfy-Org/ComfyUI/blob/master/comfy_extras/nodes_minimax_h3.py
  - https://github.com/Comfy-Org/ComfyUI/blob/master/comfy_extras/nodes_moss_image.py
- Official ComfyUI workflow templates:
  - https://github.com/Comfy-Org/workflow_templates/blob/main/templates/image_sdxl_simple.json
  - https://github.com/Comfy-Org/workflow_templates/blob/main/templates/image_anima_preview.json
  - https://github.com/Comfy-Org/workflow_templates/blob/main/templates/image_anima_base_v1.json
  - https://github.com/Comfy-Org/workflow_templates/blob/main/templates/image_anima_lllite_image_inpainting.json
  - https://github.com/Comfy-Org/workflow_templates/blob/main/templates/image_minimax_h3_image_t2i.json
  - https://github.com/Comfy-Org/workflow_templates/blob/main/templates/image_minimax_h3_image_edit.json
  - https://github.com/Comfy-Org/workflow_templates/blob/main/templates/image_moss_image_t2i.json
  - https://github.com/Comfy-Org/workflow_templates/blob/main/templates/image_moss_image_base_t2i.json
  - https://github.com/Comfy-Org/workflow_templates/blob/main/templates/image_moss_image_edit.json

## Ideogram 4.6

Requires ComfyUI v0.48.0 or later. The default split loaders use `ideogram_4.6_int8_convrot.safetensors`, `qwen3vl_8b_int8_convrot.safetensors` (type `ideogram4`) and standard `flux2-vae.safetensors`. This is the 24 GB configuration. For 16 GB, select `qwen3vl_8b_w4a8.safetensors` and optionally set `clipDevice` to `cpu` (default `default`). Avoid the small or pre-normalized VAE. The model takes positive conditioning only. Euler, BasicGuider and SamplerCustomAdvanced use the following scheduler settings.

| Setting | Default | Accepted range |
| --- | --- | --- |
| width, height | 1024 × 1024 | 256–8192 per side in multiples of 16, at most 4096² pixels and 6:1 in either orientation |
| steps | 12 | integer 1–200 |
| mu, std, alpha | 1.25, 2.25, 0.25 | −10–10, 0.1–5, 0–2 |
| magicPromptMaxLength, magicPromptTopK | 8192, 20 | integers 1–32768, 0–1000 |
| magicPromptTemperature, magicPromptTopP | 0.7, 0.8 | 0–2, 0–1 |
| snapbackThreshold, snapbackBlur, snapbackFeather | 15, 8, 60 | 0–255, 0–64, 0–512 |

`references` defaults to an empty array. Supply nonblank uploaded filenames in display order, up to 50 images including the optional edit source (`image`). Each image is resized to the 32-pixel grid using Lanczos. ReferenceMultiLatent takes the resized images starting at `images.image0`. When editing with both dimensions omitted, GetImageSize supplies the scheduler dimensions and output 2 of ReferenceMultiLatent supplies the empty latent. Explicit dimensions or reference-only generation use EmptyFlux2LatentImage. An omitted single side defaults to 1024.

`magicPrompt` defaults to false. Set it to true to expand text using `magicPromptLora` (default `qwen3vl_8b_ideogram_4.6_magic_prompt_lora_bf16.safetensors`). LoraLoader applies strengths 0 to the model and 1 to the encoder. Magic Prompt receives the original images starting at `images.image1`. When `magicPrompt` is enabled with explicit dimensions, two `PrimitiveInt` nodes supply the `width` and `height` links shared by `Ideogram46MagicPrompt`, `EmptyFlux2LatentImage`, and `Ideogram4Scheduler` (since `Ideogram46MagicPrompt` defines `width` and `height` as link-only inputs). CLIPTextEncode encodes the expanded text with the original encoder. The noise and expansion use the same seed.

`snapback` and `snapbackShadeMatch` default to true. Snapback compares the decoded edit with the original first image. It restores pixels at the reference size or its 32-pixel grid size. Other output dimensions pass through. Canvas can composite a painted selection after generation. The adapter rejects a native mask, checkpoint, modelPatch or generic lora, invalid references, out-of-range or nonfinite values, unsupported devices and non-boolean switches.

[Official nodes](https://github.com/Comfy-Org/ComfyUI/pull/18322) · [Text-to-image workflow](https://github.com/Comfy-Org/workflow_templates/blob/main/templates/image_ideogram_4_6_text_to_image.json) · [Edit workflow](https://github.com/Comfy-Org/workflow_templates/blob/main/templates/image_ideogram_4_6_image_edit.json)

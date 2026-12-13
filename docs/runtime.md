# Runtime and graph contract

The Rust process listens only on loopback. COMFY_URL is a fixed loopback HTTP endpoint (default http://127.0.0.1:8188). Canvas uses /canvas-api; /nodes embeds the actual ComfyUI frontend through the same-origin proxy. A tiny injected frontend extension supplies graph loading, serialization and exact widget updates. Node UI owns the editable workflow; API prompts are compiled by ComfyUI. Returning to canvas preserves the graph. Unbound custom graphs retain all nodes and disable recipe controls until a new recipe is explicitly selected.

The server checks local Host/Origin and bounds request bodies. GUI shutdown requires an explicit matching origin. On Windows each launch has its own process record. The GUI stops its own launch; the stop script stops all launcher-owned sessions in the installation. Cancellation uses the atomic `/api/jobs/{id}/cancel` endpoint. Submitted graphs and returned output references are kept in local job records. PreviewImage temporary outputs are displayed, but require downloading for durable retention.

The UI uses a compact desktop inspector: 40px header, 288px inspector, 40px icon tools, central image area, 144px history and 24px status. Controls are 28px high with persistent 12px labels; steps/CFG share a row on models with guidance controls, scalar labels sit beside inputs, and prompt text retains its own multiline area. The generation action stays visible in a single bottom row. Model selection is available above the prompt, not duplicated below the generation button. Brush size shares the canvas zoom strip. Focus rings and labelled icon buttons remain visible/accessible. Touch targets grow on mobile. Empty canvas has no fake outputs.

For MOSS editing with explicit output dimensions, the reference image is resized to those exact dimensions before encoding. Conditioning at a different resolution can shift/zoom the result relative to the source mask. Automatic edit dimensions retain the native 1MP reference-sizing workflow.

Adding an image to a new MOSS/Anima recipe switches untouched sampling defaults to the editing defaults. Explicitly changed values and existing node graphs are preserved. Canvas keyboard commands ignore composing text, repeated keys and editable elements for single-key tools; Ctrl+Enter generates and Ctrl+S saves only in Canvas mode.

Failed jobs show the failing node type and a bounded exception message, rather than only a generic failed badge. ControlNet weights, VAE and architecture must match; MiniMax H3 Fun video ControlNet is not interchangeable with the P-H3 image recipe.

The settings dialog offers image-based node templates for crop/super-resolution and SDXL Canny Control-LoRA. They use the current canvas image, save the existing graph before switching, validate required nodes/files, and open the real node editor. They never install models automatically.

## Common recipe operations

New recipes can insert a LoRA chain at the declared model/CLIP loader outputs and optionally scale decoded results before saving. These operations apply only when creating a recipe, never by guessing insertion points in an imported graph. Existing/custom graphs expose standard widget inputs directly. A scale factor of 1 leaves the output unchanged; a selected upscale model uses ComfyUI's UpscaleModelLoader/ImageUpscaleWithModel. LoRA compatibility still depends on the selected model architecture and weights.

## Mask semantics

The source image and mask are uploaded separately so painted regions never destroy the input pixels. Mask PNGs contain the inverse of the painted alpha, including soft edges, on a black background. Connect the MASK output of that LoadImage node. Use the original image node for RGB. SDXL/Anima may use native mask conditioning. Ideogram 4.6, H3 and MOSS do not accept a native mask: their edit is full-image conditioning, followed by an explicit masked composite. Final masked compositing keeps unpainted source pixels unchanged. Generation outputs are resized to the original canvas dimensions before compositing.

## Recovery and explicit graph ownership

Saved jobs are displayed from disk even while ComfyUI is starting. On connection, Canvas reconciles outstanding jobs with ComfyUI. Large workflow histories do not require browser storage. Active jobs are polled frequently; missing jobs receive bounded retries and can be checked again on reconnection or reload. A successful cancellation is recorded for the selected job; known execution history takes precedence. An unacknowledged request with no history or queue entry remains unconfirmed.

The jobs list returns the latest 100 summaries and the draft picker shows the latest 30, ordered by creation time. Workflows, API graphs and draft settings remain on disk. Reopening an item requests its full record by ID. A missing record leaves the current work in place.

Drafts retain bindings, pinned controls and image input references. Switching to another graph in the node editor clears the previous canvas image and mask. Saving or running a graph preserves image dimensions and other inputs wired in the node editor. Canvas updates only its own remaining editable inputs. Bridge requests are serialized to prevent overlapping graph loads and edits.

Restoring a canvas draft reloads the source and alpha mask from ComfyUI input storage. These files must remain available. Replacing a source updates only declared image bindings and the dimensions of the recipe-owned final composite. Clearing all paint on a masked recipe means editing the whole image on its next execution.

Save also preserves edits that have not been generated. A draft can contain settings and canvas image references without a workflow. Standard workflow exports store canvas metadata under `extra.aikimi`; before the first graph is created, exports use an `aikimiDraft` envelope. Both can be reopened by Canvas. Clicking the already active mode does nothing.

The model picker can preselect known compatible files already present in ComfyUI. Quantized MOSS/Anima and a paired P-H3 model/encoder are preferred when available. It never downloads weights or substitutes similarly named incompatible exports. User selections remain editable before a graph is created; unknown files remain available for explicit selection.

Anima 3.8B is a distinct extension architecture with an additional encoder and connector. It must not be preselected for the standard Anima recipe. Use its dedicated extension workflow in node mode.
Drafts marked needsCanvasCompile restore the image and mask without rebuilding an existing workflow. The user explicitly selects a new recipe to incorporate new image/mask topology; this preserves nodes added in ComfyUI. Drafts without a workflow compile normally on first submission.

Family changes select only installed model patches and LoRAs. The workflow picker supports reopening the same JSON file. Canvas auto-fit has a 5% minimum. Ending or canceling an eraser stroke updates the mask state from the remaining pixels.

Local requests reject Host values containing a password, a non-root path, a query, or a fragment. Draft IDs include a monotonic sequence suffix and local job/draft writes use atomic temp-file replacement.

Canvas displays a live scaled brush cursor ring, supports Ctrl+wheel zoom (clamped to 25%–400%), highlights drag-and-drop targets, shows the active image resolution, and offers an undoable clear-mask action. Settings and Image Tools modals close on Escape or backdrop click, and history displays status badges with an explicit empty state.

## Audio

Music and speech use the same ComfyUI queue, workflow editor, cancellation and draft storage as image recipes. Switching from image editing to audio archives the source and mask before clearing the image input. The job list and detail records keep ComfyUI `audio` references separately from `images`. The player uses the local `/view` proxy, including range requests. Files remain in ComfyUI storage. The Irodori download switch covers the speech model, tokenizer and codec. An optional SilentCipher installation manages its own watermark weights.

## Image to SVG

Paste an image with Ctrl+V on the canvas or choose “SVGに変換” on a raster result. Generate with Unlimited-SVG to convert the entire input, including source transparency. Brush controls are hidden for this whole-image operation. This recipe bypasses painted-mask compositing, LoRAs and output scaling. Numeric COMBO widgets retain their numeric values when edited in Canvas.

SVG results use an img element with white, checkerboard and black backgrounds. The preview can display and copy the source as plain text or save the SVG. The proxy forwards Sec-Fetch-Dest and preserves the upstream Vary, Cache-Control, X-Content-Type-Options and Content-Disposition headers. A patched ComfyUI serves SVG as an image for image requests and as an attachment for navigation and source fetches.

## Ideogram 4.6 and generation progress

Canvas validates V3 dynamic-combo option keys from object_info, including the 32-pixel reference resize mode. SamplerCustomAdvanced prompt bindings follow BasicGuider, optional ReferenceMultiLatent, CLIPTextEncode and optional Magic Prompt. Changing any of those connections blocks the old prompt binding. Noise and Magic Prompt share the seed. Linked scheduler dimensions follow the first resized edit source in auto-size mode, or shared PrimitiveInt nodes when Magic Prompt is enabled with explicit dimensions.

Add or remove ordered references before compiling a recipe. Drafts retain their ComfyUI input filenames. With a painted selection, Snapback receives the mask to preserve edits inside the selection and the final composite keeps the original outside it. Choosing “編集に使う” from a standard text-only recipe archives its graph and opens the result as an edit source. Existing edit graphs and custom workflows retain their topology.

The status bar and Generate button show step progress for the active prompt through the same client ID on /ws and /prompt. Queue and history polling continue when the socket is unavailable.

## Startup and performance

For new Anima Base v1 and MOSS Image recipes, the optional EasyCache setting inserts a ComfyUI EasyCache node on the sampler's model input after model patches and LoRAs. The setting defaults to off. It keeps the seed, dimensions, sampler and requested step count, but reuses intermediate results and can change the image. The recipe and draft retain the choice. Compiled and imported workflows keep their own nodes. After node edits, Canvas indicates whether the sampler's model chain still uses EasyCache. Unavailable EasyCache support must be reported before submission.

The Rust server uses local HTTP and WebSockets only. The Windows launcher verifies the Orime PID and health response and records only processes it starts. If the ComfyUI port is already in use, the launcher opens Canvas immediately and leaves the connection check to Canvas. It never takes ownership of that listener. Delayed startup and automatic model release apply only to the configured launcher session. Release is requested after a Canvas generation completes and only for an idle, owned ComfyUI. Shutdown waits for an ongoing release to finish. Manual and borrowed servers are left running with their models intact.

Settings are installation-wide in `data/performance.json`. The dialog shows a choice while saving. Its effects, including trimming history, apply only after a successful save. ComfyUI startup and node preloading default to on. When delayed, the first action that needs each service waits for it to become ready. Canceling the wait cancels the pending action. Loading an image, painting and saving or opening a text-only draft do not require a running ComfyUI. Turning off preloading never discards an open graph. Automatic model and node updates default to on. Turning them off keeps initial, reconnect and explicit refreshes. Model release defaults to off.

The launcher and the dialog use the same validated preferences. Missing or invalid settings use the defaults. The decision to defer ComfyUI stays fixed for the current launch even when the next launch's preference changes.

Offline history shows the local records without requesting thumbnail files. Opening, downloading or editing a history image can start a deferred ComfyUI without loading the node editor. Connection checks slow down after an extended outage. A manual refresh or a launch request resumes fast checks.

During a session Canvas keeps a summary for each generation once Orime confirms it has saved the graph. Reopening that result reads its full workflow from disk. If saving fails, the submitted workflow stays in the current session so the result can still be reopened.

Undo and redo share a budget of 16, 64 (default), 128 or 256 MiB of mask pixel data and up to 12 operations. Each stroke saves the original pixels of each touched 64 × 64 area once. The latest operation remains undoable even when it alone exceeds the budget.

Unchanged Canvas input images and masks can reuse their uploaded files across submissions. Changes to the mask leave the source reusable. A submission checks the active graph identity even when no inputs changed. A completion event for the current prompt triggers a history check, with periodic checks as a fallback. History remains authoritative.

Local files and adopted outputs are decoded for validation before replacing the current work. Canvas draws the validated image directly, without encoding a Base64 copy. Removing a source releases both full-resolution canvas buffers and the mask undo history.

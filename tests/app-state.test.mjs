/** App state regression tests with mocked hooks, network and ComfyUI; no GPU required. */
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { transform } from 'esbuild';
import * as recipeModule from '../adapters/recipes.mjs';
import { recipeBindings, inspectBindings } from '../frontend/graph.mjs';
import { reconcileJob, cancelJob } from '../frontend/jobs.mjs';
import { recipeImageBindings } from '../frontend/canvas-inputs.mjs';
import { compositeMasked } from '../frontend/recipe-options.mjs';

const root = new URL('../', import.meta.url);
const clone = (value) => structuredClone(value);
const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

async function createAppHarness({
  api = async () => ({}),
  submit, socket, inputExists = async () => true, control,
  fetch = async () =>
    new Response(new Blob(["<svg/>"], { type: "application/octet-stream" })),
} = {}) {
  let source = await fs.readFile(new URL('frontend/main.jsx', root), 'utf8');
  const rootRender = /createRoot\(document[^\n]+\);\s*$/;
  const returnMain = /  return \(\r?\n    <main>/;
  assert.match(source, rootRender, 'App root mount must be found');
  assert.match(source, returnMain, 'App JSX return must be found');
  source = source.replace(rootRender, 'globalThis.__renderApp = App;');
  source = source.replace(
    returnMain,
    `  globalThis.__testApp = {
      generate, convertToSvg, selectFamily, adopt, sync, switchMode, update, editControl, save, archive, restoreDraft, newRecipe, openImageTool,
      setters: { setReady, setInfo, setCaps, setJobs, setSource, setMaskSource,
        setSettings, setActiveJob, setBusy, setMode, setCustom, setConnected, setDialog },
      refs: { workflow, bindings, bridge, canvas, dirty, changed,
        imageBindings },
      values: { family, settings, mode, custom, jobs, busy, activeJob, error, message, source, maskSource }
    };
  return (
    <main>`,
  );
  // The browser-only recipe URL is an injected dependency, not a code path mock.
  source = source.replace(
    /import\(\/\* @vite-ignore \*\/ (\w+)\)/g,
    'globalThis.__loadModule($1)',
  );
  const compiled = await transform(source, {
    loader: 'jsx', format: 'cjs', target: 'es2022',
  });

  const states = [], refs = [], effects = [], downloads = [], posts = [], uploads = [], timers = [];
  const memos = [], setters = [], dependencies = [];
  let stateIndex = 0, refIndex = 0, effectIndex = 0, memoIndex = 0;
  const react = {
    memo: (component) => ({ component }),
    createElement: (type, props, ...children) =>
      type?.component ? type.component(props) : { type, props, children },
    useMemo(factory, deps) {
      const i = memoIndex++;
      if (!deps || !memos[i] || !deps.every((v, j) => Object.is(v, memos[i].deps[j])))
        memos[i] = { value: factory(), deps };
      return memos[i].value;
    },
    useLayoutEffect: (effect) => effect(),
    useEffect(effect, deps) {
      dependencies[effectIndex] = deps;
      effects[effectIndex++] = effect;
    },
    useState(initial) {
      const i = stateIndex++;
      if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial;
      return [states[i], setters[i] ??= (value) => {
        states[i] = typeof value === 'function' ? value(states[i]) : value;
      }];
    },
    useRef(initial) {
      return refs[refIndex++] ??= { current: initial };
    },
  };
  const modules = {
    react,
    'react-dom/client': { createRoot: () => ({ render() {} }) },
    'lucide-react': {},
    './Canvas.jsx': () => null,
    './Audio.jsx': { AudioControls: 'AudioControls', AudioEditor: 'AudioEditor', AudioPlayer: 'AudioPlayer' },
    './ImageTools.jsx': () => null,
    './ResultPreview.jsx': () => null,
    './ShutdownButton.jsx': () => null,
    './PerformanceSettings.jsx': () => null,
    './style.css': {},
    './api.mjs': {
      ...(await import('../frontend/api.mjs')),
      api,
      async post(path, data) {
        posts.push([path, clone(data)]);
        if (path === '/prompt' && submit) return submit(data);
        if (control && path.startsWith('/canvas-api/')) return control(path, data);
        if (path === '/canvas-api/drafts') return { ...clone(data), id: 'fixture-draft', created: 1 };
        throw Error(`Unexpected real-operation path in App state harness: ${path}`);
      },
      download(name, data) { downloads.push({ name, data: clone(data) }); },
      imageURL: (image) => `/view?filename=${encodeURIComponent(image.filename)}&type=${image.type || 'output'}`,
      inputExists,
      async upload(blob, name) { uploads.push({ blob, name }); return name; },
      createBridge: () => { throw Error('Do not run the live bridge effect in this harness'); },
    },
  };
  for (const match of source.matchAll(/from ["'](\.\/[^"']+\.mjs)["']/g)) {
    const name = match[1];
    if (!(name in modules)) {
      modules[name] = await import(new URL(`frontend/${name.slice(2)}`, root));
    }
  }
  const objectURLs = new Set();
  const context = {
    require(name) {
      assert.ok(name in modules, `Unexpected dependency: ${name}`);
      return modules[name];
    },
    console, WebSocket: socket,
    window: Object.assign(new EventTarget(), {location: {href:"http://localhost:8199"}}),
    document: Object.assign(new EventTarget(), { hidden: false }),
    URL: class extends URL {
      static createObjectURL(blob) {
        const url = "blob:" + blob.type;
        objectURLs.add(url);
        return url;
      }
      static revokeObjectURL(url) { objectURLs.delete(url); }
    },
    fetch,
    Image: class {
      width = 640;
      height = 480;
      set src(value) {
        this.currentSrc = value;
        if (value === "blob:image/broken") return this.onerror();
        if (value === "blob:image/oversized") this.width = 50000;
        this.onload();
      }
    },
    localStorage: { getItem: () => null, setItem() {} },
    module: { exports: {} }, exports: {}, Set, structuredClone,
    crypto: globalThis.crypto,
    setInterval: fn => { timers.push(fn); return fn; }, clearInterval() {},
    setTimeout: fn => { timers.push(fn); return fn; }, clearTimeout() {},
    __loadModule: async (name) => {
      assert.equal(name, '/canvas-api/recipes.mjs');
      return recipeModule;
    },
  };
  vm.createContext(context);
  vm.runInContext(compiled.code, context, { filename: 'main.jsx (App state harness)' });
  const render = () => {
    stateIndex = refIndex = effectIndex = memoIndex = 0;
    const tree = context.__renderApp();
    return {...context.__testApp, tree};
  };
  let app = render();
  app.setters.setReady(true);
  app.setters.setCaps(recipeModule.recipeCapabilities.sdxl);
  const fixture = recipeModule.buildRecipe('sdxl', { prompt: 'fixture', checkpoint: 'fixture.safetensors' });
  app.setters.setInfo(Object.fromEntries(Object.values(fixture).map((n) => [n.class_type, { input: {} }])));
  const imageKey = {}, maskKey = {};
  app.refs.canvas.current = {
    inputKey: (mask) => mask ? maskKey : imageKey,
    hasMask: () => false,
    imageBlob: async (mask = false) => ({ fixture: mask ? 'mask' : 'image' }),
    size: [1024, 1024],
  };
  render();
  return { render, effects, dependencies, downloads, posts, uploads, timers, objectURLs,
    document: context.document, window: context.window };
}

function createFixtureBridge(initialPrompt = recipeModule.buildRecipe('sdxl', { prompt: 'COMFY OLD' })) {
  let prompt = clone(initialPrompt), graphId = 'fixture-graph-0', sequence = 0;
  const calls = [];
  const snapshot = () => ({
    graphId, prompt: clone(prompt), controls: [],
    workflow: {
      extra: { aikimiGraphId: graphId },
      nodes: Object.entries(prompt).map(([id, n]) => ({
        id, type: n.class_type, fixtureInputs: clone(n.inputs),
      })),
    },
  });
  return {
    calls, snapshot,
    async call(action, payload = {}) {
      calls.push({ action, payload: clone(payload) });
      if (action === 'load-api') {
        prompt = clone(payload.prompt);
        graphId = `fixture-graph-${++sequence}`;
      } else if (action === 'load-workflow') {
        prompt = Object.fromEntries(payload.workflow.nodes.map((n) => [n.id, {
          class_type: n.type, inputs: clone(n.fixtureInputs),
        }]));
        graphId = payload.workflow.extra?.aikimiGraphId || `fixture-graph-${++sequence}`;
      } else if (action === 'patch') {
        assert.equal(payload.graphId, graphId, 'App must send the current graph identity');
        for (const binding of payload.bindings) {
          if (!(binding.key in payload.values)) continue;
          const node = prompt[binding.nodeId];
          assert.equal(node.class_type, binding.type);
          assert.ok(!Array.isArray(node.inputs[binding.input]));
          node.inputs[binding.input] = payload.values[binding.key];
        }
      } else assert.equal(action, 'snapshot');
      return snapshot();
    },
  };
}

function attachBuiltRecipe(harness, bridge) {
  const app = harness.render();
  app.refs.bridge.current = bridge;
  app.refs.workflow.current = bridge.snapshot();
  app.refs.bindings.current = recipeBindings(bridge.snapshot().prompt);
  app.refs.dirty.current = false;
  return harness.render();
}

test('audio recipes archive the image and patch speech mode and both music seeds without rebuilding', async () => {
  const h = await createAppHarness();
  const bridge = createFixtureBridge();
  let app = h.render();
  app.refs.bridge.current = bridge;
  app.setters.setSource('fixture.png');
  app.refs.canvas.current.hasMask = () => true;
  app = h.render();
  await app.selectFamily('irodori-tts-v5-small');
  app = h.render();
  assert.equal(app.values.family, 'irodori-tts-v5-small');
  assert.equal(app.values.source, null);
  assert.ok(h.posts[0][1].canvasImage);
  assert.ok(h.posts[0][1].canvasMask);
  const info = Object.fromEntries(['irodori-tts-v5-small', 'ace-music-v1-flash'].flatMap(
    key => recipeModule.requiredNodes[key].map(type => [type, {input: {}}])));
  info.IrodoriTTSGenerate.input.optional = {model_name: ['COMBO', {options: ['Irodori-TTS-v5-Small']}]};
  app.setters.setInfo(info);
  app.update('prompt', 'おはよう。');
  const first = await h.render().sync();
  const speech = snap => Object.values(snap.prompt).find(n => n.class_type === 'IrodoriTTSGenerate').inputs;
  assert.equal(speech(first).mode, 'text');
  h.render().update('voice', '低い声');
  const voiced = await h.render().sync();
  assert.equal(first.graphId, voiced.graphId);
  assert.equal(speech(voiced).mode, 'text_caption');
  assert.equal(speech(voiced).caption, '低い声');
  h.render().update('voice', '');
  assert.equal(speech(await h.render().sync()).mode, 'text');
  h.render().update('prompt', ' ');
  await assert.rejects(h.render().sync(), /文章/);
  h.render().update('prompt', 'おはよう。');
  await h.render().selectFamily('ace-music-v1-flash');
  app = h.render();
  assert.equal(app.values.settings.prompt, '');
  app.update('prompt', 'pop');
  const music = await h.render().sync();
  app = h.render();
  app.update('seed', 987);
  app.update('useAbc', false);
  app.update('lyrics', '春が来た');
  const next = await h.render().sync();
  assert.equal(next.graphId, music.graphId);
  assert.deepEqual(Object.values(next.prompt).flatMap(n => n.inputs.seed ?? []), [987, 987]);
  assert.equal(Object.values(next.prompt).find(n => n.class_type === 'TextEncodeAceMusicFlash').inputs.use_abc, false);
  assert.equal(Object.values(next.prompt).find(n => n.class_type === 'TextEncodeAceMusicFlash').inputs.lyrics, '春が来た');
  assert.equal(h.uploads.length, 2);
});

test('an unchanged submission still rejects a switch to another graph', async () => {
  const h = await createAppHarness();
  const bridge = createFixtureBridge();
  const app = attachBuiltRecipe(h, bridge);
  const before = app.refs.workflow.current;
  await bridge.call('load-api', {
    prompt: recipeModule.buildRecipe('sdxl', { prompt: 'other' }),
  });
  await assert.rejects(app.sync(), /別のワークフロー/);
  assert.equal(app.refs.workflow.current, before);
  assert.equal(h.posts.length, 0);
});

test('a settings-only draft can be imported offline without starting the engine', async () => {
  const h = await createAppHarness();
  const app = h.render();
  app.setters.setReady(false);
  app.setters.setDialog(true);
  const picker = elements(h.render().tree).find(
    (n) => n.props?.accept === '.json',
  );
  const draft = {
    aikimiDraft: true,
    family: 'sdxl',
    settings: { prompt: 'offline' },
  };
  await picker.props.onChange({
    target: { files: [{ text: async () => JSON.stringify(draft) }] },
  });
  await flush();
  assert.equal(h.render().values.settings.prompt, 'offline');
  assert.deepEqual(
    h.posts.map(([path]) => path),
    ['/canvas-api/drafts'],
  );
});

test('last pinned input wins without dropping unrelated pending form changes', async () => {
  const h = await createAppHarness();
  const bridge = createFixtureBridge();
  let app = attachBuiltRecipe(h, bridge);
  const binding = app.refs.bindings.current.find((b) => b.key === 'prompt');
  app.update('prompt', 'FORM B');
  app.update('seed', 73);
  app = h.render();
  await app.editControl({ ...binding, key: `${binding.nodeId}.${binding.input}` }, 'PIN C');
  app = h.render();
  assert.equal(app.values.settings.prompt, 'PIN C');
  assert.equal(app.refs.changed.current.has('prompt'), false);
  assert.equal(app.refs.changed.current.has('seed'), true);
  const snap = await app.sync();
  assert.equal(snap.prompt[binding.nodeId].inputs[binding.input], 'PIN C');
  assert.equal(Object.values(snap.prompt).find((n) => n.class_type === 'KSampler').inputs.seed, 73);
});

test('disk history appears offline and preserves jobs submitted during recovery', async () => {
  let releaseDisk;
  const disk = new Promise((resolve) => { releaseDisk = resolve; });
  const h = await createAppHarness({
    api: async (path) => {
      if (path === '/canvas-api/jobs') return disk;
      throw Error('ComfyUI is offline');
    },
  });
  const recover = h.effects.find((f) => f.toString().includes('async function recover'));
  assert.ok(recover, 'Actual recovery effect must be found');
  const cleanup = recover();
  await flush();
  let app = h.render();
  app.setters.setJobs([{ id: 'new', status: '生成中', created: 2 }]);
  releaseDisk([{ id: 'old', status: '完了', created: 1 }]);
  await flush();
  app = h.render();
  assert.deepEqual(Array.from(app.values.jobs, (job) => job.id), ['new', 'old']);
  cleanup();
});

test('opening a saved result fetches just its graph and a missing draft preserves current work', async () => {
  const selected = createFixtureBridge(
    recipeModule.buildRecipe('sdxl', { prompt: 'recovered' }),
  ).snapshot();
  const calls = [];
  const h = await createAppHarness({
    api: async (path) => {
      calls.push(path);
      if (path === '/canvas-api/jobs/selected')
        return { workflow: selected.workflow };
      if (path === '/canvas-api/drafts')
        return [{ id: 'gone', created: 2, family: 'moss' }];
      throw Error('missing record');
    },
  });
  const bridge = createFixtureBridge();
  const app = attachBuiltRecipe(h, bridge);
  app.setters.setJobs([{ id: 'selected', status: '完了', hasGraph: true }]);
  app.setters.setConnected(true);
  h.render();
  h.effects.find((f) => f.toString().includes('setCatalogReady(Object.keys'))();
  const all = () => elements(h.render().tree);
  assert.equal(calls.length, 0);
  await all()
    .find((n) => n.props?.className === 'reopen')
    .props.onClick();
  assert.deepEqual(calls, ['/canvas-api/jobs/selected']);
  assert.deepEqual(bridge.snapshot().prompt, selected.prompt);
  app.setters.setDialog(true);
  h.render();
  h.effects.find((f) => f.toString().includes('"/canvas-api/drafts"'))();
  await flush();
  const previous = h.render().refs.workflow.current;
  await all()
    .find((n) => n.props?.className === 'draft-row')
    .props.onClick();
  assert.equal(calls.at(-1), '/canvas-api/drafts/gone');
  assert.equal(h.render().refs.workflow.current, previous);
  assert.match(h.render().values.error, /missing record/);
});

test('changing workflow in the node editor clears canvas input before generation', async () => {
  const h = await createAppHarness();
  const original = recipeModule.buildRecipe('sdxl', { image: 'input.png' });
  const bridge = createFixtureBridge(original);
  let app = attachBuiltRecipe(h, bridge);
  app.refs.imageBindings.current = recipeImageBindings(original, 'input.png');
  app.setters.setSource('input.png');
  app.setters.setMaskSource('mask.png');
  app.setters.setMode('nodes');
  await bridge.call('load-api', {prompt: recipeModule.buildRecipe('sdxl', {prompt: 'new graph'})});
  await h.render().switchMode('canvas');
  app = h.render();
  assert.equal(app.values.source, null);
  assert.equal(app.values.maskSource, null);
  assert.deepEqual((await app.sync()).prompt, bridge.snapshot().prompt);
});

test('saving and running a masked graph preserves a node-driven width and editable height', async () => {
  const h = await createAppHarness();
  const base = recipeModule.buildRecipe('sdxl', {image: 'input.png', mask: 'mask.png'});
  const graph = compositeMasked(base, {image: 'input.png', mask: 'mask.png', width: 64, height: 64});
  const bindings = recipeImageBindings(graph, 'input.png', 'mask.png');
  const scale = bindings.find((b) => b.key === 'imageWidth').nodeId;
  graph[scale].inputs.width = ['999', 0];
  graph['999'] = {class_type: 'PrimitiveInt', inputs: {value: 64}};
  const bridge = createFixtureBridge(graph);
  const app = attachBuiltRecipe(h, bridge);
  app.refs.bindings.current = recipeBindings(base);
  app.refs.imageBindings.current = bindings;
  app.setters.setSource('input.png');
  await h.render().save();
  assert.equal(h.downloads.length, 1, h.render().values.error);
  const result = await h.render().sync();
  assert.deepEqual(result.prompt[scale].inputs.width, ['999', 0]);
  assert.equal(result.prompt[scale].inputs.height, 1024);
  await h.render().newRecipe();
  assert.equal(h.render().refs.workflow.current, null);
});

test('clicking the already selected mode preserves unsent form edits', async () => {
  const h = await createAppHarness();
  const bridge = createFixtureBridge();
  let app = attachBuiltRecipe(h, bridge);
  app.update('prompt', 'UNSENT FORM');
  app = h.render();
  await app.switchMode('canvas');
  app = h.render();
  assert.equal(app.values.settings.prompt, 'UNSENT FORM');
  assert.equal(app.refs.changed.current.has('prompt'), true);
  assert.equal(bridge.calls.length, 0);
});

test('first node round trip before generation compiles and preserves the draft', async () => {
  const h = await createAppHarness();
  const bridge = createFixtureBridge();
  let app = h.render();
  app.refs.bridge.current = bridge;
  app.update('prompt', 'FIRST DRAFT');
  app.update('checkpoint', 'fixture.safetensors');
  app = h.render();
  await app.switchMode('nodes');
  app = h.render();
  assert.equal(app.values.error, '');
  assert.equal(app.values.mode, 'nodes');
  assert.ok(bridge.calls.some((call) => call.action === 'load-api'));
  const positive = app.refs.bindings.current.find((b) => b.key === 'prompt');
  assert.equal(bridge.snapshot().prompt[positive.nodeId].inputs[positive.input], 'FIRST DRAFT');
  await app.switchMode('canvas');
  app = h.render();
  assert.equal(app.values.mode, 'canvas');
  assert.equal(app.values.custom, false);
  assert.equal(app.values.settings.prompt, 'FIRST DRAFT');
  assert.equal(app.refs.dirty.current, false);
});

test('positive/negative rewiring blocks those bindings without blocking seed', () => {
  const prompt = recipeModule.buildRecipe('sdxl', { prompt: 'positive', negative: 'negative' });
  const bindings = recipeBindings(prompt);
  const sampler = Object.values(prompt).find((node) => node.class_type === 'KSampler');
  [sampler.inputs.positive, sampler.inputs.negative] = [sampler.inputs.negative, sampler.inputs.positive];
  const checked = inspectBindings(prompt, bindings);
  assert.ok(checked.blocked.prompt);
  assert.ok(checked.blocked.negative);
  assert.equal(checked.blocked.seed, undefined);
});

test('PreviewImage temp output remains visible in completed results', () => {
  const image = { filename: 'fixture-preview.png', type: 'temp', subfolder: '' };
  const job = reconcileJob({ id: 'preview' }, {
    preview: { status: { completed: true, status_str: 'success' }, outputs: { 9: { images: [image] } } },
  }, {});
  assert.equal(job.status, '完了');
  assert.deepEqual(job.images, [image]);
});

test('cancel uses the atomic job endpoint; no global interrupt is requested', async () => {
  const posts = [];
  await cancelJob(async () => ({}), async (...args) => { posts.push(args); }, 'fixture-id');
  assert.deepEqual(posts, [['/api/jobs/fixture-id/cancel', {}]]);
});

test('restored mask draft preserves its graph until explicit new recipe creation', async () => {
  const h = await createAppHarness();
  const prompt = recipeModule.buildRecipe('sdxl', { prompt: 'edit', image: 'old-input.png' });
  const bridge = createFixtureBridge(prompt);
  let app = attachBuiltRecipe(h, bridge);
  app.refs.imageBindings.current = recipeImageBindings(prompt, 'old-input.png');
  app.refs.canvas.current.hasMask = () => true;
  app.setters.setSource('data:image/png;base64,fixture');
  const classes = new Set([
    ...Object.values(prompt).map((n) => n.class_type),
    'SetLatentNoiseMask', 'ImageScale', 'ImageCompositeMasked',
  ]);
  app.setters.setInfo(Object.fromEntries([...classes].map((name) => [name, { input: {} }])));
  app = h.render();
  await app.save();
  const draft = h.downloads.at(-1)?.data;
  assert.equal(draft.aikimiDraft, true);
  assert.equal(draft.needsCanvasCompile, true);
  assert.equal(draft.nodes, undefined);
  await app.restoreDraft(draft);
  app = h.render();
  assert.ok(app.values.maskSource, 'Saved mask must remain selected after restore');
  assert.equal(app.refs.dirty.current, false, 'Restoring an existing graph must not schedule a rebuild');
  assert.match(app.values.message, /新規レシピ/);
  assert.deepEqual(bridge.snapshot().prompt, prompt, 'Restore must preserve all existing graph nodes');
  await assert.rejects(app.sync(), /マスク処理がありません/);
  assert.deepEqual(bridge.snapshot().prompt, prompt, 'Blocked synchronization must preserve the graph');
  await app.newRecipe();
  app = h.render();
  assert.equal(app.refs.dirty.current, true);
  assert.equal(app.refs.workflow.current, null);
  assert.ok(app.values.maskSource, 'Explicit new recipe creation must retain the restored mask');
  const synchronized = await app.sync();
  assert.ok(Object.values(synchronized.prompt).some((n) => n.class_type === 'ImageCompositeMasked'));
});

for (const explicitCustom of [true, false]) {
  test(`restored custom graph with unbound source preserves nodes (custom=${explicitCustom})`, async () => {
    const h = await createAppHarness();
    const prompt = recipeModule.buildRecipe('sdxl', { prompt: 'preserve custom graph' });
    const output = Object.values(prompt).find((n) => n.class_type === 'SaveImage');
    assert.ok(output, 'Fixture must have a real output path');
    prompt['9001'] = {
      class_type: 'FixtureCustomImageEffect',
      inputs: { image: clone(output.inputs.images), strength: 0.25 },
    };
    output.inputs.images = ['9001', 0];
    const bridge = createFixtureBridge(prompt);
    let app = attachBuiltRecipe(h, bridge);
    if (explicitCustom) app.refs.bindings.current = [];
    app.setters.setCustom(explicitCustom);
    app.setters.setSource('data:image/png;base64,fixture');
    // A standard recipe can keep valid bindings after a custom node is added.
    // Include image-recipe classes so an unwanted rebuild cannot hide behind
    // a deliberately incomplete object_info fixture.
    const classes = new Set([
      ...Object.values(prompt).map((n) => n.class_type), 'VAEEncode', 'LoadImage',
    ]);
    app.setters.setInfo(Object.fromEntries([...classes].map((name) => [name, { input: {} }])));
    app = h.render();
    await app.save();
    const draft = h.downloads.at(-1)?.data;
    assert.equal(draft.needsCanvasCompile, true);
    assert.equal(draft.custom, explicitCustom);
    assert.ok(draft.workflow.nodes.some((n) => n.id === '9001'));
    await app.restoreDraft(draft);
    app = h.render();
    assert.equal(app.refs.dirty.current, false, 'Existing custom graph must not be automatically rebuilt');
    assert.match(app.values.message, /新規レシピ/);
    assert.ok(app.values.source, 'Unbound source must remain available after restore');
    assert.deepEqual(bridge.snapshot().prompt, prompt);
    const callsBeforeSync = bridge.calls.length;
    await assert.rejects(app.sync(), /画像入力は未指定/);
    assert.deepEqual(bridge.snapshot().prompt, prompt, 'Unbound source must not erase any custom nodes or edges');
    assert.equal(bridge.calls.slice(callsBeforeSync).some((call) => call.action === 'load-api'), false);
  });
}

test("visibility and busy state gate catalog polling, and fresh tools share the latest catalog", async (t) => {
  let now = 0, downloads = 0, checks = 0;
  t.mock.method(Date, "now", () => now);
  const info = {
    LoadImage: {}, SaveImage: {},
    CannyEdgePreprocessor: { output: ["IMAGE"], input: { required: { image: ["IMAGE"] } } },
  };
  const h = await createAppHarness({
    api: async (path) => {
      if (path === "/canvas-api/performance") return { preferences: { autoRefresh: true } };
      if (path === "/canvas-api/status") { checks++; return { connected: true }; }
      assert.equal(path, "/object_info");
      downloads++;
      return JSON.stringify(info);
    },
  });
  const dispose = h.effects.find((f) => f.toString().includes("/canvas-api/performance"))();
  t.after(dispose);
  await flush();
  const app = h.render();
  app.refs.bridge.current = createFixtureBridge();
  app.setters.setSource("fixture");
  h.effects.find((f) => f.toString().includes("setCatalogReady(Object.keys"))();
  const visibility = (hidden) => {
    h.document.hidden = hidden;
    h.document.dispatchEvent(new Event("visibilitychange"));
  };
  assert.equal(downloads, 1);
  visibility(true);
  assert.equal(checks, 1);
  visibility(false);
  await flush();
  assert.equal(checks, 2);
  assert.equal(downloads, 2);
  app.setters.setBusy(true);
  h.render();
  visibility(true);
  visibility(false);
  await flush();
  assert.equal(checks, 2);
  app.setters.setBusy(false);
  await elements(h.render().tree).find((n) => n.props?.title === "画像ツール").props.onClick();
  const tools = elements(h.render().tree).find((n) => n.props?.onRefresh);
  await tools.props.onRefresh();
  assert.equal(downloads, 3);
  await h.render().openImageTool("canny", {});
  assert.equal(downloads, 3);
  now += 15000;
  await h.render().openImageTool("canny", {});
  assert.equal(downloads, 4);
});

test('image tool opening archives original work and preserves explicit image bindings on round trip', async () => {
  const info={LoadImage:{input:{}},SaveImage:{input:{}},CannyEdgePreprocessor:{output:['IMAGE'],input:{required:{image:['IMAGE'],resolution:['INT',{default:512,min:64,max:4096}]}}}};
  const h=await createAppHarness({api:async path=>{assert.equal(path,'/object_info');return info;}});
  const bridge=createFixtureBridge();
  let app=attachBuiltRecipe(h,bridge);
  app.setters.setSource('fixture-original-image');
  app=h.render();
  const original=bridge.snapshot().prompt;
  await app.openImageTool('canny',{resolution:768});
  app=h.render();
  assert.equal(h.posts[0][0],'/canvas-api/drafts');
  assert.equal(h.posts[0][1].workflow.nodes.length,Object.keys(original).length);
  assert.equal(app.values.source,'fixture-original-image');
  assert.equal(app.values.custom,true);
  assert.equal(app.refs.dirty.current,false);
  assert.equal(bridge.snapshot().prompt['2'].inputs.resolution,768);
  const graphId=bridge.snapshot().graphId;
  await app.switchMode('nodes');app=h.render();
  await app.switchMode('canvas');app=h.render();
  await app.sync();
  assert.equal(bridge.snapshot().graphId,graphId);
  assert.equal(bridge.snapshot().prompt['2'].inputs.resolution,768);
  assert.equal(bridge.snapshot().prompt['1'].inputs.image,h.uploads.at(-1).name);
});

test('invalid image tool schema does not replace the current graph or archive it', async () => {
  const h=await createAppHarness({api:async()=>({})});
  const bridge=createFixtureBridge();
  let app=attachBuiltRecipe(h,bridge);
  app.setters.setSource('fixture-image');app=h.render();
  const original=bridge.snapshot();
  await assert.rejects(app.openImageTool('canny',{}),/未導入/);
  assert.deepEqual(bridge.snapshot(),original);
  assert.equal(h.posts.length,0);
});

test("SVG result adoption restores image MIME", async () => {
  const h = await createAppHarness();
  await h.render().adopt({filename: "out.svg"});
  assert.equal(h.render().values.source.currentSrc, "blob:image/svg+xml");
  assert.equal(h.objectURLs.size, 0);
});

for (const [loader, converter] of [["CLIPLoader", "UnlimitedSVG_ImageToSVG"], ["UnlimitedSVGLoader", "UnlimitedSVGImageToSVG"]]) {
  test(`SVG canvas uses ${converter} and ignores painted masks`, async () => {
    const h = await createAppHarness(), app = h.render();
    app.refs.bridge.current = createFixtureBridge();
    app.setters.setMaskSource("old-mask");
    await app.selectFamily("unlimited-svg");
    assert.equal(h.render().values.maskSource, null);
    assert.equal(h.render().values.settings.maxTokens, 30000);
    await assert.rejects(h.render().sync(), /画像/);
    app.setters.setSource("source");
    await assert.rejects(h.render().sync(), /ノード/);
    app.refs.canvas.current.hasMask = () => true;
    app.setters.setInfo({[loader]: {}, [converter]: {}, LoadImage: {}, SaveSVGNode: {}});
    const snap = await h.render().sync();
    assert.deepEqual(Object.values(snap.prompt).map(n => n.class_type).sort(),
      [loader, converter, "SaveSVGNode", "LoadImage"].sort());
    await h.render().sync();
    assert.ok(h.uploads.every(u => u.blob.fixture === "image"));
  });
}

test("SVG advanced controls patch the bound converter, including in older saved drafts", async () => {
  const h = await createAppHarness(), app = h.render();
  app.refs.bridge.current = createFixtureBridge();
  await app.selectFamily("unlimited-svg");
  app.setters.setSource("source");
  app.setters.setInfo({ CLIPLoader: {}, UnlimitedSVG_ImageToSVG: {}, LoadImage: {}, SaveSVGNode: {} });
  const field = (name) => elements(h.render().tree).find((n) => n.props?.name === name)?.props;
  assert.equal(field("repetitionPenalty").value, 1);
  assert.equal(field("noRepeatNgramSize").value, 0);
  await h.render().sync();
  const draft = await h.render().archive();
  draft.bindings = draft.bindings.filter((b) => !["repetitionPenalty", "noRepeatNgramSize"].includes(b.key));
  delete draft.settings.repetitionPenalty;
  delete draft.settings.noRepeatNgramSize;
  await h.render().restoreDraft(draft);
  const original = h.render().refs.workflow.current;
  field("repetitionPenalty").onChange(1.12);
  field("noRepeatNgramSize").onChange(8);
  const next = await h.render().sync();
  assert.equal(next.graphId, original.graphId);
  const converter = Object.values(next.prompt).find((node) => node.class_type === "UnlimitedSVG_ImageToSVG");
  assert.equal(converter.inputs.repetition_penalty, 1.12);
  assert.equal(converter.inputs.no_repeat_ngram_size, 8);
  field("noRepeatNgramSize").onChange(2.5);
  await assert.rejects(h.render().sync(), /noRepeatNgramSize/);
});

test("converting a history image opens an SVG recipe in canvas and archives the old work", async () => {
  const h = await createAppHarness();
  const app = h.render();
  app.setters.setMode("nodes");
  await h.render().convertToSvg({filename: "source.png"});
  const {values} = h.render();
  assert.equal(values.mode, "canvas");
  assert.equal(values.family, "unlimited-svg");
  assert.ok(values.source);
  assert.equal(h.posts[0][1].family, "sdxl");
});

test("compiled SVG recipe still requires an active source image on sync", async () => {
  const h = await createAppHarness();
  let app = h.render();
  app.refs.bridge.current = createFixtureBridge();
  await app.selectFamily("unlimited-svg");
  app = h.render();
  app.setters.setSource("source");
  app.setters.setInfo({
    CLIPLoader: {},
    UnlimitedSVG_ImageToSVG: {},
    LoadImage: {},
    SaveSVGNode: {},
  });
  await h.render().sync();
  app = h.render();
  assert.equal(app.refs.dirty.current, false);
  app.setters.setSource(null);
  await assert.rejects(h.render().sync(), /画像/);
});

test("failed history fetch during convertToSvg preserves existing family, source, and workflow", async () => {
  const h = await createAppHarness({
    fetch: async () => new Response("Not Found", { status: 404 }),
  });
  const bridge = createFixtureBridge();
  let app = attachBuiltRecipe(h, bridge);
  app.setters.setSource("old-source");
  const originalWorkflow = app.refs.workflow.current;
  await assert.rejects(
    h.render().convertToSvg({ filename: "missing.png" }),
    /読み込めません/,
  );
  app = h.render();
  assert.equal(app.values.family, "sdxl");
  assert.equal(app.values.source, "old-source");
  assert.equal(app.refs.workflow.current, originalWorkflow);
  assert.equal(h.posts.length, 0);
});

test("opening nodes mode from unbuilt Unlimited-SVG without an image succeeds", async () => {
  const h = await createAppHarness();
  const bridge = createFixtureBridge();
  let app = h.render();
  app.refs.bridge.current = bridge;
  await app.selectFamily("unlimited-svg");
  h.render().update("clip", "unlimited_svg_bf16.safetensors");
  await h.render().switchMode("nodes");
  app = h.render();
  assert.equal(app.values.mode, "nodes");
  assert.equal(app.values.error, "");
  assert.equal(
    bridge.calls.some((call) => call.action === "load-api"),
    false,
  );
});

test("adopting a result archives a standard T2I graph and keeps editing and custom graphs", async () => {
  for (const kind of ["t2i", "edit", "custom"]) {
    const h = await createAppHarness();
    const graph = recipeModule.buildRecipe("sdxl", kind === "edit" ? { image: "a.png" } : {});
    const bridge = createFixtureBridge(graph);
    const app = attachBuiltRecipe(h, bridge);
    app.refs.imageBindings.current = recipeImageBindings(graph, "a.png");
    app.setters.setCustom(kind === "custom");
    await h.render().adopt({ filename: "next.png" });
    const next = h.render();
    assert.equal(next.refs.dirty.current, kind === "t2i");
    assert.equal(next.refs.workflow.current === null, kind === "t2i");
    assert.equal(h.posts.length, kind === "t2i" ? 1 : 0);
  }
});

test("Ideogram draft restores ordered references and compiles at the canvas size", async () => {
  const h = await createAppHarness();
  const bridge = createFixtureBridge();
  const app = h.render();
  app.refs.bridge.current = bridge;
  const info = Object.fromEntries(recipeModule.requiredNodes["ideogram-4.6"].map((n) => [n, {}]));
  app.setters.setInfo(info);
  await h.render().selectFamily("ideogram-4.6");
  const saved = await h.render().archive();
  await h
    .render()
    .restoreDraft({
      ...saved,
      canvasImage: "original.png",
      canvasReferences: ["r1.png", "r2.png"],
    });
  const graph = (await h.render().sync()).prompt;
  assert.deepEqual(
    Object.values(graph)
      .filter((n) => n.class_type === "LoadImage")
      .slice(1)
      .map((n) => n.inputs.image),
    ["r1.png", "r2.png"],
  );
  assert.ok(Object.values(graph).some((n) => n.class_type === "GetImageSize"));
  assert.deepEqual(Array.from((await h.render().archive()).canvasReferences), ["r1.png", "r2.png"]);
});

function elements(node) {
  if (Array.isArray(node)) return node.flatMap(elements);
  return node?.children ? [node, ...node.children.flatMap(elements)] : [];
}
function visibleText(node) {
  if (Array.isArray(node)) return node.map(visibleText).join("");
  if (node?.children) return visibleText(node.children);
  return typeof node === "string" || typeof node === "number" ? String(node) : "";
}

test("local image import validates before replacing work and archives text-only graphs", async () => {
  const h = await createAppHarness();
  const app = attachBuiltRecipe(h, createFixtureBridge());
  const original = app.refs.workflow.current;
  const open = (type) => elements(h.render().tree).find((e) => e.props?.onDimensions)
    .props.onOpenFile({ type, size: 2048 });
  app.setters.setSource("keep.png");
  app.setters.setMaskSource("mask.png");
  for (const type of ["image/broken", "image/oversized"]) {
    await open(type);
    const { values, refs } = h.render();
    assert.match(values.error, type.endsWith("broken") ? /読み込めません/ : /21MP/);
    assert.equal(values.source, "keep.png");
    assert.equal(values.maskSource, "mask.png");
    assert.equal(h.objectURLs.size, 0);
    assert.equal(refs.workflow.current, original);
    assert.equal(h.posts.length, 0);
  }
  app.setters.setSource(null);
  app.setters.setMaskSource(null);
  await open("image/png");
  const { values, refs } = h.render();
  assert.equal(values.error, "");
  assert.equal(values.source.currentSrc, "blob:image/png");
  assert.equal(h.objectURLs.size, 0);
  assert.equal(h.posts.length, 1);
  assert.equal(refs.workflow.current, null);
  assert.equal(refs.dirty.current, true);
});

test("canvas props are stable across unrelated edits and the mounted shortcut uses the latest state", async () => {
  const h = await createAppHarness(), app = h.render();
  const canvas = () => elements(h.render().tree).find((n) => n.props?.onDimensions).props;
  const index = h.effects.findIndex((f) => f.toString().includes('"keydown"'));
  assert.equal(h.dependencies[index].length, 0);
  const dispose = h.effects[index]();
  const first = canvas();
  app.update("prompt", "edited");
  const edited = canvas();
  for (const key of Object.keys(first)) assert.equal(edited[key], first[key], key);
  app.update("width", 768);
  assert.deepEqual(Array.from(canvas().frameSize), [768, 1024]);
  const larger = () => h.window.dispatchEvent(Object.assign(new Event("keydown"), {key: "]"}));
  larger();
  assert.equal(canvas().brush, 36);
  app.setters.setSource("source");
  h.render();
  larger();
  assert.equal(canvas().brush, 40);
  dispose();
  larger();
  assert.equal(canvas().brush, 40);
});

test("one polling interval keeps unchanged jobs and counts consecutive missing results", async () => {
  let missing = false;
  const h = await createAppHarness({
    api: async (path) => path === "/queue"
      ? { queue_running: missing ? [] : [[1, "local"]], queue_pending: [] }
      : {},
  });
  const app = h.render();
  app.setters.setConnected(true);
  app.setters.setJobs([{ id: "local", status: "待機中" }]);
  app.setters.setActiveJob("local");
  app.setters.setBusy(true);
  h.render();
  const index = h.effects.findIndex((f) => f.toString().includes('"/queue"'));
  const deps = h.dependencies[index];
  const cleanup = h.effects[index]();
  const poll = h.timers.at(-1);
  await poll();
  const running = h.render().values.jobs;
  assert.equal(running[0].status, "生成中");
  assert.deepEqual(h.dependencies[index], deps);
  await poll();
  assert.equal(h.render().values.jobs, running);
  missing = true;
  for (let count = 1; count <= 3; count++) {
    await poll();
    const { values } = h.render();
    assert.equal(values.jobs[0].missingChecks, count);
    assert.equal(values.busy, count < 3);
    if (count < 3) assert.deepEqual(h.dependencies[index], deps);
  }
  assert.notDeepEqual(h.dependencies[index], deps);
  cleanup();
});

test("only the current text generation appears on the stage and never becomes an input", async () => {
  const h = await createAppHarness({ submit: async () => ({ prompt_id: "mine" }) });
  const app = attachBuiltRecipe(h, createFixtureBridge());
  const old = { id: "old", status: "完了", images: [{ filename: "old.png" }] };
  const canvas = () => elements(h.render().tree).find((e) => e.props?.onDimensions).props;
  app.setters.setJobs([old]);
  assert.equal(canvas().result, null);
  assert.deepEqual(Array.from(canvas().frameSize), [1024, 1024]);
  await h.render().generate();
  const complete = {
    ...h.render().values.jobs[0],
    status: "完了",
    images: [{ filename: "temp.png", type: "temp" }, { filename: "out.png", type: "output" }],
  };
  app.setters.setJobs([old, complete]);
  assert.equal(canvas().result.image.filename, "out.png");
  assert.equal(canvas().source, null);
  await h.render().save();
  assert.equal(h.uploads.length, 0);
  canvas().onDismissResult();
  assert.equal(canvas().result, null);
  await h.render().newRecipe();
  const edit = recipeModule.buildRecipe("sdxl", { image: "original.png", mask: "mask.png" });
  attachBuiltRecipe(h, createFixtureBridge(edit));
  app.refs.imageBindings.current = recipeImageBindings(edit, "original.png", "mask.png");
  app.refs.canvas.current.hasMask = () => true;
  app.setters.setInfo(Object.fromEntries(Object.values(edit).map((node) => [node.class_type, {}])));
  app.setters.setSource("original.png");
  app.setters.setMaskSource("mask.png");
  await h.render().generate();
  assert.equal(h.render().values.error, "");
  app.setters.setJobs([complete]);
  assert.equal(canvas().result, null);
  assert.equal(canvas().source, "original.png");
  assert.equal(canvas().maskSource, "mask.png");
});

test("history plays audio without changing the image, and failed jobs keep an inline badge", async () => {
  const h = await createAppHarness();
  const app = h.render();
  const audio = { filename: "sample.flac", subfolder: "audio", type: "output" };
  app.setters.setConnected(true);
  app.setters.setSource("editing.png");
  app.setters.setJobs([
    { id: "song", status: "完了", audio: [audio] },
    { id: "failed", status: "失敗", error: "Node failed" },
  ]);
  const all = () => elements(h.render().tree);
  assert.equal(all().find(n => n.props?.title === "音声を保存").props.download, audio.filename);
  assert.equal(all().filter(n => n.props?.title === "生成結果を拡大").length, 0);
  all().find(n => n.props?.title === audio.filename).props.onClick();
  const player = all().find(n => n.type === "AudioPlayer");
  assert.equal(player.props.file.filename, audio.filename);
  player.props.onClose();
  assert.ok(!all().some(n => n.type === "AudioPlayer"));
  assert.equal(h.render().values.source, "editing.png");
  const badge = all().find(n => n.type === "em" && visibleText(n) === "失敗");
  assert.doesNotMatch(badge.props.className, /\berror\b/, "the alert overlay class must not cover job details");
});

test("offline history skips image transfers and opens a requested preview without loading nodes", async (t) => {
  const h = await createAppHarness({
    api: async (path) =>
      path === "/canvas-api/performance"
        ? {
            managed: true,
            deferred: true,
            preferences: { preloadNodes: false, autoRefresh: false },
          }
        : { connected: false },
    control: async () => ({ ok: true }),
  });
  t.after(
    h.effects.find((f) => f.toString().includes("/canvas-api/performance"))(),
  );
  await flush();
  const app = h.render();
  app.setters.setReady(false);
  app.setters.setJobs([
    { id: "saved", status: "完了", images: [{ filename: "saved.png" }] },
  ]);
  const all = () => elements(h.render().tree);
  const image = () =>
    all().find((n) => n.type === "img" && n.props.src?.includes("saved.png"));
  assert.equal(image(), undefined);
  all()
    .find((n) => n.props?.title === "生成結果を拡大")
    .props.onClick();
  h.render();
  t.after(
    h.effects.find((f) => f.toString().includes("/canvas-api/comfy/start"))(),
  );
  await flush();
  assert.equal(
    h.posts.filter(([p]) => p === "/canvas-api/comfy/start").length,
    1,
  );
  app.setters.setConnected(true);
  assert.ok(image());
  h.effects.find((f) => f.toString().includes("runWaiting"))();
  assert.equal(
    all().find((n) => n.props?.onConvertToSvg).props.image.filename,
    "saved.png",
  );
  assert.equal(
    all().some((n) => n.type === "iframe"),
    false,
  );
});

test("preview navigation follows image order and keeps its selection when jobs arrive", async () => {
  const h = await createAppHarness();
  h.render().setters.setConnected(true);
  const job = (id, ...names) => ({ id, status: "完了", images: names.map((filename) => ({ filename })) });
  const jobs = [job("one", "a.png", "b.svg"), job("empty"), job("two", "c.png")];
  h.render().setters.setJobs(jobs);
  const all = () => elements(h.render().tree);
  const dialog = () => all().find((n) => n.props?.onConvertToSvg)?.props;
  all().filter((n) => n.props?.title === "生成結果を拡大")[1].props.onClick();
  assert.equal(dialog().image.filename, "b.svg");
  assert.equal(dialog().count, 3);
  h.render().setters.setJobs([job("new", "d.png"), ...jobs]);
  assert.equal(dialog().image.filename, "b.svg");
  assert.equal(dialog().index, 2);
  dialog().onNavigate(1);
  assert.equal(dialog().image.filename, "c.png");
  dialog().onNavigate(-1);
  assert.equal(dialog().image.filename, "b.svg");
  dialog().onClose();
  assert.equal(dialog(), undefined);
});

test("Ideogram inspector applies size tiers, guards topology and uploads each reference once", async () => {
  const h = await createAppHarness();
  const app = h.render();
  app.refs.bridge.current = createFixtureBridge();
  const info = Object.fromEntries(recipeModule.requiredNodes["ideogram46"].map((n) => [n, {}]));
  const { magicPromptLora } = recipeModule.recipeCapabilities.ideogram46.defaults;
  info.LoraLoader.input = { required: { lora_name: [[magicPromptLora]] } };
  info.KSamplerSelect.input = { required: { sampler_name: [["euler", "heun"]] } };
  app.setters.setInfo(info);
  await h.render().selectFamily("ideogram-4.6");
  const all = () => elements(h.render().tree);
  const button = (text) => all().find((n) => n.type === "button" && visibleText(n) === text);
  assert.equal(h.render().values.settings.magicPrompt, true);
  assert.ok(!all().some((n) => n.props?.label === "CFG" || visibleText(n) === "スケジュール"));
  assert.ok(all().some((n) => n.type === "option" && visibleText(n) === "heun"));
  button("2MP").props.onClick();
  assert.ok(h.render().values.settings.width > 1024);
  const picker = all().find((n) => n.type === "input" && n.props.multiple);
  picker.props.onChange({ target: { files: [{ name: "style.png" }, { name: "layout.jpg" }] } });
  assert.deepEqual(
    all()
      .filter((n) => n.type?.name === "ReferenceThumbnail")
      .map((n) => n.props.number),
    [1, 2],
  );
  const saved = await h.render().archive();
  assert.equal(saved.canvasReferences.length, 2);
  h.render().setters.setSource("canvas.png");
  assert.ok(all().find((n) => n.props?.["aria-label"] === "幅").props.disabled);
  assert.deepEqual(
    all()
      .filter((n) => n.type?.name === "ReferenceThumbnail")
      .map((n) => n.props.number),
    [2, 3],
  );
  const graph = (await h.render().sync()).prompt;
  assert.deepEqual(
    Object.values(graph)
      .filter((n) => n.class_type === "LoadImage")
      .slice(1)
      .map((n) => n.inputs.image),
    Array.from(saved.canvasReferences),
  );
  assert.equal(h.uploads.filter((u) => u.name.startsWith("ref-")).length, 2);
  assert.equal(button("参照画像を追加").props.disabled, true);
  assert.ok(
    all().some(
      (n) =>
        n.type === "input" && n.props.type === "checkbox" && n.props.checked && n.props.disabled,
    ),
  );
});

test("WebSocket and submission share the client id and disconnected progress falls back to polling", async () => {
  let ws;
  class Socket {
    constructor(url) {
      this.url = url;
      ws = this;
    }
    close() {}
  }
  const h = await createAppHarness({
    socket: Socket,
    submit: async () => ({ prompt_id: "queued" }),
    api: async (path) =>
      path === "/queue"
        ? {}
        : {
            queued: {
              status: { completed: true, status_str: "success" },
              outputs: { 9: { images: [{ filename: "result.png" }] } },
            },
          },
  });
  attachBuiltRecipe(h, createFixtureBridge());
  h.render().setters.setConnected(true);
  h.render();
  const subscribe = h.effects.find((f) => f.toString().includes("new WebSocket"));
  const dispose = subscribe();
  await h.render().generate();
  const post = h.posts.find(([path]) => path === "/prompt");
  assert.equal(ws.url.pathname, "/ws");
  assert.equal(ws.url.searchParams.get("clientId"), post[1].client_id);
  ws.onmessage({
    data: JSON.stringify({ type: "progress", data: { prompt_id: "queued", value: 4, max: 12 } }),
  });
  const display = () =>
    elements(h.render().tree)
      .filter((n) => n.type === "footer" || n.props?.className === "primary generate")
      .map(visibleText);
  assert.ok(display().every((s) => s.includes("生成中 (4/12)")));
  ws.onclose();
  assert.ok(display().every((s) => !s.includes("4/12")));
  assert.ok(h.render().values.busy);
  const finishPolling = h.effects.find((f) => f.toString().includes('"/queue"'))();
  await h.timers.at(-1)();
  assert.equal(h.render().values.activeJob, null);
  assert.equal(h.render().values.jobs[0].status, "完了");
  finishPolling();
  dispose();
});

test("live history releases saved graphs and preserves unsaved ones", async () => {
  for (const saved of [true, false]) {
    const h = await createAppHarness({
      submit: async () => ({ prompt_id: "submitted", orime_saved: saved }),
    });
    const app = attachBuiltRecipe(h, createFixtureBridge());
    await app.generate();
    const [job] = h.render().values.jobs;
    assert.equal(job.id, "submitted");
    if (saved) {
      assert.equal(job.hasGraph, true);
      assert.equal(job.workflow, undefined);
      assert.equal(job.api, undefined);
    } else {
      assert.ok(job.workflow.nodes.length);
      assert.ok(Object.keys(job.api).length);
    }
  }
});

test("only the matching completion wakes polling and history decides the result", async () => {
  let socket;
  const paths = [];
  const h = await createAppHarness({
    socket: class {
      constructor() {
        socket = this;
      }
      close() {}
    },
    submit: async () => ({ prompt_id: "local" }),
    api: async (path) => {
      paths.push(path);
      return {
        local: {
          status: { status_str: "error", completed: false },
          outputs: {},
        },
      };
    },
  });
  attachBuiltRecipe(h, createFixtureBridge()).setters.setConnected(true);
  h.render();
  const disconnect = h.effects.find((f) =>
    f.toString().includes("new WebSocket"),
  )();
  await h.render().generate();
  h.render();
  const cleanup = h.effects.find((f) => f.toString().includes('"/queue"'))();
  const send = (prompt_id) =>
    socket.onmessage({
      data: JSON.stringify({
        type: "executing",
        data: { node: null, prompt_id },
      }),
    });
  send("other");
  await flush();
  assert.deepEqual(paths, []);
  send("local");
  await flush();
  assert.deepEqual(paths, ["/history/local"]);
  assert.equal(h.render().values.jobs[0].status, "失敗");
  assert.equal(h.render().values.busy, false);
  cleanup();
  disconnect();
});

test("delayed node startup keeps the frame absent until needed and resumes the first generation once", async (t) => {
  const h = await createAppHarness({
    api: async (path) => {
      if (path === "/canvas-api/performance")
        return {
          managed: true,
          deferred: true,
          preferences: {
            preloadNodes: false,
            autoRefresh: false,
            maskHistoryMiB: 64,
          },
        };
      if (path === "/canvas-api/status") return { connected: false };
      throw Error("unexpected " + path);
    },
    control: async () => ({ ok: true }),
    submit: async () => ({ prompt_id: "first" }),
  });
  const app = attachBuiltRecipe(h, createFixtureBridge());
  app.setters.setReady(false);
  h.render();
  const loadRuntime = h.effects.find((fn) =>
    fn.toString().includes("/canvas-api/performance"),
  );
  assert.ok(loadRuntime);
  t.after(loadRuntime());
  await flush();
  const frame = () =>
    elements(h.render().tree).find((n) => n.type === "iframe");
  const button = () =>
    elements(h.render().tree).find(
      (n) => n.props?.className === "primary generate",
    );
  assert.equal(frame(), undefined);
  assert.equal(button().props.disabled, false);
  button().props.onClick();
  h.render();
  const start = h.effects.find((fn) =>
    fn.toString().includes("/canvas-api/comfy/start"),
  );
  t.after(start());
  await flush();
  assert.equal(
    h.posts.filter(([p]) => p === "/canvas-api/comfy/start").length,
    1,
  );
  app.setters.setConnected(true);
  assert.ok(frame());
  h.effects.find((fn) =>
    fn.toString().includes("setCatalogReady(Object.keys"),
  )();
  assert.equal(h.posts.filter(([p]) => p === "/prompt").length, 0);
  app.setters.setReady(true);
  h.render();
  h.effects.find((fn) => fn.toString().includes("runWaiting"))();
  await flush();
  assert.equal(h.posts.filter(([p]) => p === "/prompt").length, 1);
  assert.equal(h.render().values.activeJob, "first");
});

test("cancelling while the node editor starts prevents a late submission", async () => {
  const h = await createAppHarness();
  const app = attachBuiltRecipe(h, createFixtureBridge());
  app.setters.setConnected(true);
  app.setters.setReady(false);
  const nodes = () => elements(h.render().tree);
  nodes()
    .find((n) => n.props?.className === "primary generate")
    .props.onClick();
  const waiting = nodes();
  const dialog = waiting.find((n) => n.props?.["aria-label"] === "起動待ち");
  assert.equal(dialog.props["aria-modal"], true);
  assert.equal(waiting.find((n) => n.type === "header").props.inert, true);
  assert.equal(
    waiting.find((n) => n.props?.className?.startsWith("workspace")).props
      .inert,
    true,
  );
  waiting
    .find((n) => n.type === "button" && n.children.includes("待機をやめる"))
    .props.onClick();
  app.setters.setReady(true);
  h.effects.find((fn) =>
    fn.toString().includes("setCatalogReady(Object.keys"),
  )();
  assert.equal(nodes().find((n) => n.type === "header").props.inert, false);
  h.effects.find((fn) => fn.toString().includes("runWaiting"))();
  await flush();
  assert.equal(h.posts.filter(([path]) => path === "/prompt").length, 0);
});

test("fast sampling is opt-in per recipe, survives a draft and never changes an existing graph", async () => {
  const h = await createAppHarness();
  const app = h.render();
  app.refs.bridge.current = createFixtureBridge();
  await app.selectFamily("moss");
  app.setters.setDialog(true);
  const cache = () =>
    elements(h.render().tree).find((n) => n.props?.name === "easyCache");
  const info = Object.fromEntries(
    Object.values(recipeModule.buildRecipe("moss", {})).map((n) => [
      n.class_type,
      {},
    ]),
  );
  app.setters.setConnected(true);
  app.setters.setInfo(info);
  assert.equal(cache().props.checked, false);
  assert.equal(cache().props.disabled, true);
  app.setters.setInfo({ ...info, EasyCache: {} });
  assert.equal(cache().props.disabled, false);
  cache().props.onChange({ target: { checked: true } });
  const draft = await h.render().archive();
  assert.equal(draft.extras.easyCache, true);
  await h.render().restoreDraft(draft);
  app.setters.setDialog(true);
  assert.equal(cache().props.checked, true);
  app.setters.setInfo(info);
  await assert.rejects(h.render().sync(), /EasyCache/);
  assert.equal(app.refs.bridge.current.calls.length, 0);
  app.setters.setInfo({ ...info, EasyCache: {} });
  const compiled = await h.render().sync();
  assert.equal(
    Object.values(compiled.prompt).filter((n) => n.class_type === "EasyCache")
      .length,
    1,
  );
  assert.equal(cache().props.disabled, true);
  assert.deepEqual((await h.render().sync()).prompt, compiled.prompt);
  await h.render().switchMode("nodes");
  const edited = structuredClone(compiled.workflow);
  const sampler = edited.nodes.find((n) => n.type === "KSampler");
  const bypassed = edited.nodes.find((n) => n.type === "EasyCache");
  sampler.fixtureInputs.model = bypassed.fixtureInputs.model;
  await app.refs.bridge.current.call("load-workflow", { workflow: edited });
  await h.render().switchMode("canvas");
  assert.equal(cache().props.checked, false);
  assert.equal(cache().props.disabled, true);
  await h.render().newRecipe();
  assert.equal(cache().props.disabled, false);
  cache().props.onChange({ target: { checked: false } });
  assert.equal(
    Object.values((await h.render().sync()).prompt).some(
      (n) => n.class_type === "EasyCache",
    ),
    false,
  );
});

test("pending preferences show immediately but only saved limits trim undo history", async (t) => {
  let reject;
  const h = await createAppHarness({
    api: async (path) =>
      path === "/canvas-api/performance"
        ? {
            managed: true,
            preferences: { preloadNodes: true, maskHistoryMiB: 64 },
          }
        : { connected: false },
    control: async () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  });
  t.after(
    h.effects.find((f) => f.toString().includes("/canvas-api/performance"))(),
  );
  await flush();
  h.render().setters.setDialog(true);
  const panel = () =>
    elements(h.render().tree).find((n) => n.props?.runtime).props;
  const canvas = () =>
    elements(h.render().tree).find((n) => n.props?.onDimensions).props;
  const saving = panel().onChange("maskHistoryMiB", 16);
  assert.equal(panel().pending.maskHistoryMiB, 16);
  assert.equal(canvas().maskHistoryMiB, 64);
  reject(Error("disk unavailable"));
  await saving;
  assert.equal(panel().pending, null);
  assert.equal(canvas().maskHistoryMiB, 64);
  assert.match(h.render().values.error, /disk unavailable/);
});

test("automatic release runs once after the local job succeeds, never on a borrowed server", async () => {
  for (const [managed, unloadModels, expected] of [
    [false, true, 0],
    [true, false, 0],
    [true, true, 1],
  ]) {
    const h = await createAppHarness({
      api: async (path) => {
        if (path === "/canvas-api/performance")
          return {
            managed,
            preferences: {
              unloadModels,
              preloadNodes: true,
              autoRefresh: false,
            },
          };
        if (path === "/canvas-api/status") return { connected: true };
        if (path === "/object_info")
          return Object.fromEntries(
            Object.values(recipeModule.buildRecipe("sdxl", {})).map((n) => [
              n.class_type,
              {},
            ]),
          );
        if (path === "/history/local")
          return { local: { status: { completed: true }, outputs: {} } };
        throw Error("unexpected " + path);
      },
      control: async () => ({ ok: true }),
      submit: async () => ({ prompt_id: "local" }),
    });
    attachBuiltRecipe(h, createFixtureBridge());
    const dispose = h.effects.find((fn) =>
      fn.toString().includes("/canvas-api/performance"),
    )();
    await flush();
    h.render().setters.setConnected(true);
    await h.render().generate();
    h.render();
    const cleanup = h.effects.find((f) => f.toString().includes('"/queue"'))();
    await h.timers.at(-1)();
    await flush();
    assert.equal(h.render().values.jobs[0].status, "完了");
    assert.equal(
      h.posts.filter(([p]) => p === "/canvas-api/comfy/release").length,
      expected,
    );
    cleanup();
    dispose();
  }
});

test("reusing an edit keeps input names stable, updates only changed pixels and repairs a missing upload", async () => {
  const missing = new Set();
  const h = await createAppHarness({
    inputExists: async (filename) => !missing.has(filename),
  });
  const prompt = recipeModule.buildRecipe("sdxl", {
    image: "old.png",
    mask: "old-mask.png",
  });
  const bridge = createFixtureBridge(prompt);
  const app = attachBuiltRecipe(h, bridge);
  app.refs.imageBindings.current = recipeImageBindings(
    prompt,
    "old.png",
    "old-mask.png",
  );
  app.refs.canvas.current.hasMask = () => true;
  const image = {},
    revisions = { mask: {} };
  app.refs.canvas.current.inputKey = (masked) =>
    masked ? revisions.mask : image;
  app.setters.setSource("source");
  const first = await h.render().sync();
  const names = Object.values(first.prompt)
    .filter((n) => n.class_type === "LoadImage")
    .map((n) => n.inputs.image);
  assert.equal(h.uploads.length, 2);
  const count = bridge.calls.length;
  h.render().update("seed", 999);
  const next = await h.render().sync();
  assert.equal(h.uploads.length, 2);
  assert.deepEqual(
    Object.values(next.prompt)
      .filter((n) => n.class_type === "LoadImage")
      .map((n) => n.inputs.image),
    names,
  );
  assert.equal(
    bridge.calls.slice(count).filter((c) => c.action === "patch").length,
    1,
  );
  assert.equal(bridge.calls.at(-1).payload.values.image, undefined);
  assert.equal(
    Object.values(next.prompt).find((n) => n.class_type === "KSampler").inputs
      .seed,
    999,
  );
  revisions.mask = {};
  await h.render().sync();
  assert.equal(h.uploads.length, 3);
  assert.equal(h.uploads[2].blob.fixture, "mask");
  missing.add(h.uploads[0].name);
  await h.render().save();
  assert.equal(h.uploads.length, 4);
  assert.equal(h.uploads[3].blob.fixture, "image");
  assert.notEqual(h.uploads[3].name, h.uploads[0].name);
});

test("manual dimensions keep their bounds when a compiled Ideogram recipe is reused", async () => {
  const h = await createAppHarness();
  const app = h.render();
  app.refs.bridge.current = createFixtureBridge();
  app.setters.setInfo(
    Object.fromEntries(recipeModule.requiredNodes.ideogram46.map((type) => [type, {}])),
  );
  await h.render().selectFamily("ideogram-4.6");
  await h.render().sync();
  h.render().update("width", 8192);
  h.render().update("height", 8192);
  await assert.rejects(h.render().sync(), /width|height/);
  assert.equal(
    Object.values(app.refs.bridge.current.snapshot().prompt).find(
      (n) => n.class_type === "Ideogram4Scheduler",
    ).inputs.width,
    1024,
  );
});

test("autoSize validates the 32px-aligned canvas dimensions and prompts switching to manual size when out of range", async () => {
  for (const badSize of [
    [128, 128],
    [5000, 5000],
    [2048, 256],
  ]) {
    const h = await createAppHarness();
    const app = h.render();
    app.refs.bridge.current = createFixtureBridge();
    app.setters.setInfo(
      Object.fromEntries(recipeModule.requiredNodes["ideogram-4.6"].map((type) => [type, {}])),
    );
    await h.render().selectFamily("ideogram-4.6");
    h.render().setters.setSource("data:image/png;base64,fixture");
    h.render().refs.canvas.current.size = badSize;
    await assert.rejects(h.render().sync(), /手動サイズ/);
    h.render().update("autoSize", false);
    await assert.doesNotReject(h.render().sync());
  }
});

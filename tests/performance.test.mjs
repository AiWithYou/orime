import assert from "node:assert/strict";
import test from "node:test";
import { api } from "../frontend/api.mjs";
import { monitorComfy } from "../frontend/performance.mjs";

const flush = () => new Promise((resolve) => setImmediate(resolve));

test("identical catalog text skips parsing and publication until changed or forced", async (t) => {
  let next,
    raw = '{"Tool":{"input":{}}}';
  const received = [];
  const parse = t.mock.method(JSON, "parse");
  const parses = () =>
    parse.mock.calls.filter(({ arguments: [s] }) => s.includes('"Tool"'))
      .length;
  t.mock.method(globalThis, "fetch", async (path, options) => {
    assert.equal("rawText" in options, false);
    return {
      ok: true,
      text: async () => (path === "/object_info" ? raw : '{"connected":true}'),
    };
  });
  const monitor = monitorComfy({
    api,
    onConnection() {},
    onInfo(info) {
      received.push(info);
    },
    onError: assert.fail,
    schedule(fn) {
      next = fn;
    },
    cancel() {},
  });
  t.after(() => monitor.dispose());
  await flush();
  for (let i = 0; i < 10; i++) await next();
  assert.equal(parses(), 1);
  assert.equal(received.length, 1);
  assert.ok(monitor.isFresh(received[0]));
  raw += "\n";
  await next();
  assert.equal(parses(), 2);
  assert.equal(received.length, 2);
  assert.equal(monitor.isFresh(received[0]), false);
  raw = '{"Tool":{"changed":true}}';
  await next();
  assert.equal(received[2].Tool.changed, true);
  monitor.refresh();
  await flush();
  assert.equal(parses(), 4);
  assert.equal(received.length, 4);
  assert.notEqual(received[2], received[3]);
});

test("pause skips all automatic I/O, resume respects preferences, manual refresh still runs", async () => {
  let next,
    paused = false,
    auto = true,
    delay;
  const paths = [],
    received = [];
  const monitor = monitorComfy({
    api: async (path) => {
      paths.push(path);
      return path === "/object_info" ? '{"Tool":{}}' : { connected: true };
    },
    shouldPause: () => paused,
    shouldAutoRefresh: () => auto,
    onConnection() {},
    onInfo: (info) => received.push(info),
    onError: assert.fail,
    schedule(fn, ms) {
      next = fn;
      delay = ms;
    },
    cancel() {},
  });
  await flush();
  assert.equal(paths.length, 2);
  paused = true;
  await next();
  await next();
  assert.equal(delay, 15000);
  assert.equal(paths.length, 2);
  monitor.refresh();
  await flush();
  assert.equal(received.length, 2);
  paused = false;
  monitor.resume();
  await flush();
  assert.equal(paths.length, 6);
  assert.equal(received.length, 2);
  auto = false;
  await next();
  assert.equal(paths.length, 7);
  assert.equal(paths.at(-1), "/canvas-api/status");
  monitor.dispose();
});

test("a rejected catalog cannot poison the text cache or extend its freshness", async (t) => {
  let now = 0,
    raw = '{"Tool":{}}',
    next;
  t.mock.method(Date, "now", () => now);
  const received = [],
    errors = [];
  const monitor = monitorComfy({
    api: async (path) => (path === "/object_info" ? raw : { connected: true }),
    onConnection() {},
    onInfo: (info) => received.push(info),
    onError: (error) => errors.push(error),
    schedule(fn) {
      next = fn;
    },
    cancel() {},
  });
  await flush();
  now = 15000;
  assert.equal(monitor.isFresh(received[0]), false);
  await next();
  assert.ok(monitor.isFresh(received[0]));
  now = 30000;
  raw = "{";
  await next();
  await next();
  assert.equal(errors.length, 2);
  assert.equal(monitor.isFresh(received[0]), false);
  assert.equal(received.length, 1);
  monitor.dispose();
});

test("a long outage backs off and manual refresh restarts fast checks", async () => {
  let next, delay;
  const watcher = monitorComfy({
    api: async () => ({ connected: false }),
    autoRefresh: () => false,
    onInfo: assert.fail,
    onConnection() {},
    onError: assert.fail,
    schedule(fn, ms) {
      next = fn;
      delay = ms;
    },
    cancel() {},
  });
  await flush();
  for (let i = 0; i < 180; i++) await next();
  assert.equal(delay, 15000);
  watcher.refresh();
  await flush();
  assert.ok(delay < 1000);
  watcher.dispose();
});

test("requests made during a catalog download share its result", async () => {
  let finish,
    delay,
    received = 0;
  const monitor = monitorComfy({
    api: async (path) =>
      path === "/canvas-api/status"
        ? { connected: true }
        : new Promise((resolve) => {
            finish = resolve;
          }),
    autoRefresh: () => true,
    onInfo: () => received++,
    onConnection() {},
    onError: assert.fail,
    schedule(fn, ms) {
      delay = ms;
    },
    cancel() {},
  });
  await flush();
  monitor.refresh();
  finish({ ok: true });
  await flush();
  assert.equal(received, 1);
  assert.equal(delay, 15000);
  monitor.dispose();
});

test("startup checks are quick and serial, optional refresh never skips reconnect or manual refresh", async () => {
  const calls = [],
    changes = [],
    received = [];
  let connected = false,
    auto = false,
    next,
    delay;
  const monitor = monitorComfy({
    api: async (path) => {
      calls.push(path);
      if (path === "/canvas-api/status") return { connected };
      assert.equal(path, "/object_info");
      return { number: calls.length };
    },
    autoRefresh: () => auto,
    onConnection: (status) => changes.push(status),
    onInfo: (info) => received.push(info),
    onError: assert.fail,
    schedule(fn, ms) {
      next = fn;
      delay = ms;
      return fn;
    },
    cancel() {},
  });
  await flush();
  assert.ok(delay < 1000);
  connected = true;
  await next();
  assert.equal(delay, 15000);
  await next();
  assert.equal(received.length, 1);
  monitor.refresh();
  await flush();
  assert.equal(received.length, 2);
  connected = false;
  await next();
  connected = true;
  await next();
  assert.equal(received.length, 3);
  auto = true;
  await next();
  assert.equal(received.length, 4);
  assert.deepEqual(changes, [false, true, false, true]);
  monitor.dispose();
});

test("a slow response cannot overlap checks or publish definitions after disposal", async () => {
  let complete,
    calls = 0;
  const monitor = monitorComfy({
    api: async (path) => {
      calls++;
      if (path === "/canvas-api/status") return { connected: true };
      return new Promise((resolve) => {
        complete = resolve;
      });
    },
    autoRefresh: () => true,
    onInfo: assert.fail,
    onConnection() {},
    onError: assert.fail,
    schedule: assert.fail,
    cancel() {},
  });
  await flush();
  monitor.refresh();
  monitor.refresh();
  assert.equal(calls, 2);
  monitor.dispose();
  complete({ stale: true });
  await flush();
});

test("a failed definition request retries even when automatic updates are off", async () => {
  let next,
    loaded,
    attempt = 0,
    errors = 0;
  const monitor = monitorComfy({
    api: async (path) => {
      if (path === "/canvas-api/status") return { connected: true };
      if (!attempt++) throw Error("not yet");
      return { ok: true };
    },
    autoRefresh: () => false,
    onConnection() {},
    onInfo: (info) => {
      loaded = info;
    },
    onError: () => errors++,
    schedule(fn) {
      next = fn;
    },
    cancel() {},
  });
  await flush();
  await next();
  assert.equal(errors, 1);
  assert.equal(loaded.ok, true);
  monitor.dispose();
});

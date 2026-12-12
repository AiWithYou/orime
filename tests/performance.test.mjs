import assert from "node:assert/strict";
import test from "node:test";
import { monitorComfy } from "../frontend/performance.mjs";

const flush = () => new Promise((resolve) => setImmediate(resolve));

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

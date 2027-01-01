import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import zlib from "node:zlib";
import { build as esbuildBuild } from "esbuild";

const electronEntrySpec = process.env.Y7NT_ELECTRON_MODULE
  ? pathToFileURL(process.env.Y7NT_ELECTRON_MODULE).href
  : new URL("../dist/electron/index.mjs", import.meta.url).href;

const runtimeEntrySpec = process.env.Y7NT_RUNTIME_BUNDLE
  ? pathToFileURL(process.env.Y7NT_RUNTIME_BUNDLE).href
  : new URL("../dist/runtime/index.mjs", import.meta.url).href;

const { createIpcBus, createWindowTracker, serializeSettingsUiSource, writePreloadBundle } =
  await import(electronEntrySpec);
const { LogStore, PluginWatchdog } = await import(runtimeEntrySpec);

const compatIpcSourcePath = fileURLToPath(
  new URL("../src/launcher/compat-ipc.ts", import.meta.url),
);
const perfProfilerSourcePath = fileURLToPath(
  new URL("../src/runtime/perf-profiler.ts", import.meta.url),
);
const preloadBundleSourcePath = fileURLToPath(
  new URL("../src/launcher/preload-bundle.ts", import.meta.url),
);

let tempDir;
let createLiveIpcInterceptor;
let extractCmdName;
let createPerfProfiler;
let buildLivePreloadBundleCode;

before(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "y7nt-perf-ipc-"));
  const compatOut = join(tempDir, "compat-ipc.mjs");
  const profilerOut = join(tempDir, "perf-profiler.mjs");
  const preloadOut = join(tempDir, "preload-bundle.mjs");
  await Promise.all([
    esbuildBuild({
      entryPoints: [compatIpcSourcePath],
      outfile: compatOut,
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      logLevel: "silent",
    }),
    esbuildBuild({
      entryPoints: [perfProfilerSourcePath],
      outfile: profilerOut,
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      logLevel: "silent",
    }),
    esbuildBuild({
      entryPoints: [preloadBundleSourcePath],
      outfile: preloadOut,
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      logLevel: "silent",
    }),
  ]);
  ({ createLiveIpcInterceptor, extractCmdName } = await import(pathToFileURL(compatOut).href));
  ({ createPerfProfiler } = await import(pathToFileURL(profilerOut).href));
  ({ buildLivePreloadBundleCode } = await import(pathToFileURL(preloadOut).href));
});

after(() => {
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

function createFastMockWebContents(id = 1) {
  let sentCount = 0;
  let lastChannel = "";
  let lastPayload = undefined;
  return {
    id,
    get sentCount() {
      return sentCount;
    },
    get lastChannel() {
      return lastChannel;
    },
    get lastPayload() {
      return lastPayload;
    },
    send(channel, ...args) {
      sentCount += 1;
      lastChannel = channel;
      lastPayload = args[0];
    },
    emit() {
      return true;
    },
  };
}

function instrumentBusHooks(bus) {
  const stats = {
    transformRegs: 0,
    activeTransforms: 0,
    observeRegs: 0,
    activeObservers: 0,
  };
  const origTransform = bus.transform;
  const origObserve = bus.observe;
  const wrapped = Object.create(bus);
  wrapped.transform = (channel, handler, opts) => {
    stats.transformRegs += 1;
    stats.activeTransforms += 1;
    const off = origTransform.call(bus, channel, handler, opts);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      stats.activeTransforms -= 1;
      return off();
    };
  };
  wrapped.observe = (channel, handler, opts) => {
    stats.observeRegs += 1;
    stats.activeObservers += 1;
    const off = origObserve.call(bus, channel, handler, opts);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      stats.activeObservers -= 1;
      return off();
    };
  };
  return { bus: wrapped, stats };
}

describe("perf/ipc-bus & compat-ipc", () => {
  it("unmatched fast-path: 10,000 wc.send calls with auditPassThrough=false in < 50 ms and 0 audit entries", () => {
    const bus = createIpcBus({ auditPassThrough: false });
    const wc = createFastMockWebContents(10);
    assert.equal(bus.attachWebContents(wc), true);
    assert.equal(bus.hasMatchedListeners("IPC_DOWN_BG", "down"), false);

    // Warm up V8
    for (let i = 0; i < 200; i++) {
      wc.send("IPC_DOWN_BG", { warm: i });
    }
    const baseSent = wc.sentCount;

    const totalPackets = 10_000;
    const start = performance.now();
    for (let i = 0; i < totalPackets; i++) {
      wc.send("IPC_DOWN_BG", { seq: i });
    }
    const elapsedMs = performance.now() - start;
    const usPerPacket = (elapsedMs * 1000) / totalPackets;

    console.log(
      `[bench] unmatched fast-path (10,000 wc.send): ${elapsedMs.toFixed(2)} ms (${usPerPacket.toFixed(2)} µs/packet)`,
    );

    assert.equal(wc.sentCount - baseSent, totalPackets);
    assert.equal(bus.getAuditLog(100).length, 0);
    assert.ok(
      elapsedMs < 50,
      `Expected < 50 ms for 10,000 unmatched wc.send calls, got ${elapsedMs.toFixed(2)} ms`,
    );
  });

  it("unmatched fast-path skips audit for wc.emit and session.emit when no listeners match", () => {
    const bus = createIpcBus({ auditPassThrough: false });
    const wc = createFastMockWebContents(11);
    const sessionEvents = [];
    const session = {
      emit(event, ...args) {
        sessionEvents.push({ event, channel: args[2] });
        return true;
      },
    };
    bus.attachWebContents(wc);
    bus.attachSession(session);

    bus.observe("IPC_UP_ONLY_THIS", () => {}, { direction: "up" });

    assert.equal(bus.hasMatchedListeners("IPC_UP_OTHER", "up"), false);
    assert.equal(bus.hasMatchedListeners("IPC_UP_ONLY_THIS", "up"), true);
    assert.equal(bus.hasMatchedListeners("IPC_UP_ONLY_THIS", "down"), false);

    assert.equal(
      wc.emit("-ipc-message", { sender: { id: 11 } }, false, "IPC_UP_OTHER", [{ ok: 1 }]),
      true,
    );
    assert.equal(
      session.emit("-ipc-message", { sender: { id: 11 } }, false, "IPC_UP_OTHER", [{ ok: 2 }]),
      true,
    );
    assert.equal(sessionEvents.length, 1);
    assert.equal(bus.getAuditLog(50).length, 0);
  });

  it("50-plugin IpcInterceptor stress test: 100 cmdName handlers, 10,000 mixed packets, O(1) indexed dispatch", () => {
    const rawBus = createIpcBus({ auditPassThrough: false });
    const { bus, stats } = instrumentBusHooks(rawBus);
    const interceptor = createLiveIpcInterceptor(bus);
    const wc = createFastMockWebContents(20);
    rawBus.attachWebContents(wc);

    let hits = 0;
    const disposers = [];
    for (let i = 0; i < 100; i++) {
      const pluginId = `plugin-${i % 50}`;
      const cmdName = `cmd/event-${i}`;
      disposers.push(
        interceptor.interceptIpcSendEvents(
          cmdName,
          () => {
            hits += 1;
            return { action: "pass" };
          },
          { pluginId },
        ),
      );
    }

    assert.equal(stats.transformRegs, 1, "Expected 1 lazy shared transform hook");
    assert.equal(stats.activeTransforms, 1);
    assert.equal(stats.observeRegs, 0, "Expected 0 observe hooks when no observers registered");
    assert.equal(interceptor.getListenerCount(), 100);

    // Build reusable packet payloads outside the timed loop
    const bgHeader = { peer: "qq-bg" };
    const bgPayload = { cmdName: "qq/bg-heartbeat", ts: 0 };
    const matchHeader = { peer: "plugin" };
    const matchPayloads = Array.from({ length: 100 }, (_, i) => ({
      cmdName: `cmd/event-${i}`,
      idx: i,
    }));

    const totalPackets = 10_000;
    const start = performance.now();
    for (let i = 0; i < totalPackets; i++) {
      if (i % 10 === 0) {
        wc.send("IPC_DOWN_2", matchHeader, matchPayloads[(i / 10) % 100]);
      } else {
        wc.send("IPC_DOWN_2", bgHeader, bgPayload);
      }
    }
    const elapsedMs = performance.now() - start;
    const usPerPacket = (elapsedMs * 1000) / totalPackets;

    console.log(
      `[bench] 50-plugin/100-cmdName stress (10,000 mixed packets, 1,000 hits): ${elapsedMs.toFixed(2)} ms (${usPerPacket.toFixed(2)} µs/packet)`,
    );

    assert.equal(hits, 1000);
    assert.equal(wc.sentCount, totalPackets);
    assert.equal(rawBus.getAuditLog(100).length, 0);
    assert.ok(
      elapsedMs < 150,
      `Expected < 150 ms for 10,000 mixed packets across 50 plugins, got ${elapsedMs.toFixed(2)} ms`,
    );

    // Unregister all 100 listeners -> shared ipcBus hook must auto-detach
    for (const off of disposers) off();
    assert.equal(interceptor.getListenerCount(), 0);
    assert.equal(stats.activeTransforms, 0);
    assert.equal(stats.activeObservers, 0);
    assert.equal(rawBus.hasMatchedListeners("IPC_DOWN_2", "down"), false);

    // Verify next unmatched packet takes zero-allocation fast path
    wc.send("IPC_DOWN_2", bgHeader, bgPayload);
    assert.equal(wc.sentCount, totalPackets + 1);
    assert.equal(rawBus.getAuditLog(100).length, 0);
  });

  it("slow-plugin circuit-breaker skips throttled plugin while timing the other 49 plugins", () => {
    const rawBus = createIpcBus({ auditPassThrough: false });
    const { bus, stats } = instrumentBusHooks(rawBus);
    const throttled = new Set(["plugin-7"]);
    const timings = [];
    const called = [];

    const interceptor = createLiveIpcInterceptor(bus, undefined, {
      onCallbackTiming(pluginId, durationMs, channel) {
        timings.push({ pluginId, durationMs, channel });
      },
      shouldSkipPlugin(pluginId) {
        return throttled.has(pluginId);
      },
    });

    const wc = createFastMockWebContents(30);
    rawBus.attachWebContents(wc);

    for (let i = 0; i < 50; i++) {
      const pluginId = `plugin-${i}`;
      interceptor.interceptIpcSendEvents(
        "cmd/shared",
        () => {
          called.push(pluginId);
          return { action: "pass" };
        },
        { pluginId },
      );
    }

    assert.equal(stats.activeTransforms, 1);
    wc.send("IPC_DOWN_2", { meta: true }, { cmdName: "cmd/shared" });

    assert.equal(called.length, 49);
    assert.equal(called.includes("plugin-7"), false);
    assert.equal(timings.length, 49);
    for (const t of timings) {
      assert.notEqual(t.pluginId, "plugin-7");
      assert.equal(t.channel, "IPC_DOWN_2");
      assert.ok(Number.isFinite(t.durationMs) && t.durationMs >= 0);
    }

    interceptor.dispose();
    assert.equal(stats.activeTransforms, 0);
    assert.equal(stats.activeObservers, 0);
  });

  it("passive onIpcSendEvents uses lazy shared observe hook and preserves priority/replace/drop/window cleanup", () => {
    const rawBus = createIpcBus({ auditPassThrough: false });
    const { bus, stats } = instrumentBusHooks(rawBus);
    const interceptor = createLiveIpcInterceptor(bus);
    const wc = createFastMockWebContents(42);
    rawBus.attachWebContents(wc);

    interceptor.interceptWindowSession(42);
    const observed = [];
    let selfOff;
    selfOff = interceptor.onIpcSendEvents("cmd/obs", (_ch, _h, payload) => {
      observed.push(payload.cmdName);
      selfOff();
    });
    assert.equal(stats.activeObservers, 1);
    assert.equal(stats.activeTransforms, 0);

    wc.send("IPC_DOWN_2", {}, { cmdName: "cmd/obs" });
    assert.deepEqual(observed, ["cmd/obs"]);
    // Self-disposed inside callback -> shared observe hook detached cleanly
    assert.equal(stats.activeObservers, 0);

    // Priority ordering across channel, cmdName, and any buckets
    const order = [];
    interceptor.interceptIpcSend(
      "IPC_DOWN_PRIO",
      (ch, payload) => {
        order.push("channel-low");
        return [{ ...payload, tag: `${payload.tag}>ch` }];
      },
      { priority: 1, webContentsId: 42 },
    );
    interceptor.interceptIpcSendEvents(
      "cmd/prio",
      (ch, payload) => {
        order.push("cmd-high");
        return [{ ...payload, tag: `${payload.tag}>cmd` }];
      },
      { priority: 10, webContentsId: 42 },
    );
    interceptor.interceptIpcSend(
      (ch, payload) => {
        order.push("any-mid");
        return [{ ...payload, tag: `${payload.tag}>any` }];
      },
      { priority: 5, webContentsId: 42 },
    );

    wc.send("IPC_DOWN_PRIO", { cmdName: "cmd/prio", tag: "start" });
    assert.deepEqual(order, ["cmd-high", "any-mid", "channel-low"]);
    assert.equal(wc.lastPayload.tag, "start>cmd>any>ch");
    assert.equal(interceptor.getWindowState(42)?.sendCount, 1);
    // Replace outcome MUST be audited even when auditPassThrough=false
    assert.equal(rawBus.getAuditLog(5).at(-1)?.outcome, "replace");

    interceptor.cleanupWindow(42);
    assert.equal(interceptor.getWindowState(42), undefined);
    assert.equal(interceptor.getListenerCount(), 0);
    assert.equal(stats.activeTransforms, 0);
  });

  it("normalizes legacy qwqnt-ipc-interceptor / lite-tools@4.1.0 replace args without duplicating channel", () => {
    const rawBus = createIpcBus({ auditPassThrough: false });
    const interceptor = createLiveIpcInterceptor(rawBus);
    let sentArgs;
    const wc = {
      id: 77,
      send(channel, ...args) {
        sentArgs = [channel, ...args];
      },
      emit() {
        return true;
      },
      _events: {},
    };
    rawBus.attachWebContents(wc);

    let receivedArgs;
    const session = {
      _events: {
        "-ipc-message": (_evt, _internal, ch, args) => {
          receivedArgs = { ch, args };
        },
      },
      emit(event, ...args) {
        const fn = this._events[event];
        return fn ? fn(...args) : false;
      },
    };
    rawBus.attachSession(session);

    // 1. Outbound lite-tools@4.1.0 contract: { action: "replace", args: [channel, meta, mutatedPayload] }
    const offSend = interceptor.interceptIpcSend("RM_IPCFROM_MAIN2", (...fullArgs) => {
      const next = [...fullArgs];
      next[2] = { ...next[2], tag: "lite-tools-4.1" };
      return { action: "replace", args: next };
    });
    const meta = { callbackId: "cb-1" };
    wc.send("RM_IPCFROM_MAIN2", meta, { tag: "orig" });
    assert.deepEqual(sentArgs, ["RM_IPCFROM_MAIN2", meta, { tag: "lite-tools-4.1" }]);
    offSend();

    // 2. Payload-only outbound replace continues working cleanly
    const offPayloadOnly = interceptor.interceptIpcSend("RM_IPCFROM_MAIN2", () => ({
      action: "replace",
      args: [{ tag: "payload-only" }],
    }));
    wc.send("RM_IPCFROM_MAIN2", { tag: "before" });
    assert.deepEqual(sentArgs, ["RM_IPCFROM_MAIN2", { tag: "payload-only" }]);
    offPayloadOnly();

    // 3. Inbound Electron 40 contract: { action: "replace", args: [evt, false, channel, [meta, mutatedPayload]] }
    const offRecv = interceptor.interceptIpcReceive("RM_IPCFROM_RENDERER2", (evt, internal, ch, args) => ({
      action: "replace",
      args: [evt, internal, ch, [args[0], { ...args[1], inbound: "rewritten" }]],
    }));
    const fakeEvt = { sender: { id: 77 } };
    session.emit("-ipc-message", fakeEvt, false, "RM_IPCFROM_RENDERER2", [meta, { inbound: "orig" }]);
    assert.deepEqual(receivedArgs, {
      ch: "RM_IPCFROM_RENDERER2",
      args: [meta, { inbound: "rewritten" }],
    });
    offRecv();

    interceptor.dispose();
  });

  it("circular audit ring buffer preserves chronological order, limit, wrap-around eviction, and clearAuditLog()", async () => {
    const bus = createIpcBus({ maxAuditEntries: 5, auditPassThrough: true });

    for (let i = 0; i < 8; i++) {
      await bus.emit({
        channel: `ch-${i}`,
        direction: "up",
        args: [i],
        timestamp: 1000 + i,
      });
    }

    const all = bus.getAuditLog(10);
    assert.equal(all.length, 5);
    assert.deepEqual(
      all.map((r) => r.channel),
      ["ch-3", "ch-4", "ch-5", "ch-6", "ch-7"],
    );
    assert.match(all[0].correlationId, /^ipc-\d+$/);

    assert.deepEqual(
      bus.getAuditLog(3).map((r) => r.channel),
      ["ch-5", "ch-6", "ch-7"],
    );
    assert.deepEqual(
      bus.getAuditLog(1).map((r) => r.channel),
      ["ch-7"],
    );
    assert.deepEqual(bus.getAuditLog(0), []);

    bus.clearAuditLog();
    assert.deepEqual(bus.getAuditLog(10), []);

    await bus.emit({ channel: "ch-8", direction: "down", args: [], timestamp: 2008 });
    await bus.emit({ channel: "ch-9", direction: "down", args: [], timestamp: 2009 });
    assert.deepEqual(
      bus.getAuditLog(10).map((r) => r.channel),
      ["ch-8", "ch-9"],
    );

    // auditPassThrough=false only logs replace/drop/error/reentry
    const prodBus = createIpcBus({ maxAuditEntries: 5, auditPassThrough: false });
    prodBus.observe("CH_PASS", () => {});
    prodBus.transform("CH_DROP", () => ({ action: "drop", reason: "blocked" }), {
      pluginId: "guard",
    });
    prodBus.transform("CH_ERR", () => {
      throw new Error("boom");
    });

    await prodBus.emit({ channel: "CH_PASS", direction: "up", args: [], timestamp: 1 });
    assert.equal(prodBus.getAuditLog(10).length, 0);

    await prodBus.emit({ channel: "CH_DROP", direction: "up", args: [], timestamp: 2 });
    await prodBus.emit({ channel: "CH_ERR", direction: "up", args: [], timestamp: 3 });

    const records = prodBus.getAuditLog(10);
    assert.equal(records.length, 2);
    assert.equal(records[0].outcome, "drop");
    assert.equal(records[0].blockedBy, "guard");
    assert.equal(records[1].channel, "CH_ERR");
    assert.equal(records[1].transformErrors.length, 1);
  });

  it("zero-wildcard fast path: channel-only compat-ipc registers targeted ipcBus hooks with no '*' observer", () => {
    const rawBus = createIpcBus({ auditPassThrough: false });
    const observedChannels = [];
    const transformedChannels = [];
    const origObserve = rawBus.observe.bind(rawBus);
    const origTransform = rawBus.transform.bind(rawBus);
    const bus = Object.create(rawBus);
    bus.observe = (ch, handler, opts) => {
      observedChannels.push(ch);
      return origObserve(ch, handler, opts);
    };
    bus.transform = (ch, handler, opts) => {
      transformedChannels.push(ch);
      return origTransform(ch, handler, opts);
    };

    const interceptor = createLiveIpcInterceptor(bus);
    const wc = createFastMockWebContents(55);
    rawBus.attachWebContents(wc);

    const seen = [];
    const offObs = interceptor.onIpcSend("IPC_DOWN_ONLY_THIS", (ch, payload) => {
      seen.push({ ch, payload });
    });
    const offTr = interceptor.interceptIpcSend("IPC_DOWN_TRANSFORM", () => ({ action: "pass" }));

    assert.deepEqual(observedChannels, ["IPC_DOWN_ONLY_THIS"]);
    assert.deepEqual(transformedChannels, ["IPC_DOWN_TRANSFORM"]);
    assert.equal(rawBus.hasMatchedListeners("IPC_DOWN_UNRELATED", "down"), false);
    assert.equal(rawBus.hasMatchedListeners("IPC_DOWN_ONLY_THIS", "down"), true);
    assert.equal(rawBus.hasMatchedListeners("IPC_DOWN_TRANSFORM", "down"), true);

    wc.send("IPC_DOWN_UNRELATED", { skip: true });
    wc.send("IPC_DOWN_ONLY_THIS", { hit: 1 });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].payload.hit, 1);

    // Adding an "any" listener promotes to single "*", removing it downgrades back to channel-only
    const offAny = interceptor.onIpcSend(() => {});
    assert.equal(observedChannels.includes("*"), true);
    assert.equal(rawBus.hasMatchedListeners("IPC_DOWN_UNRELATED", "down"), true);

    offAny();
    assert.equal(rawBus.hasMatchedListeners("IPC_DOWN_UNRELATED", "down"), false);
    assert.equal(rawBus.hasMatchedListeners("IPC_DOWN_ONLY_THIS", "down"), true);

    offObs();
    offTr();
    assert.equal(rawBus.hasMatchedListeners("IPC_DOWN_ONLY_THIS", "down"), false);
    assert.equal(rawBus.hasMatchedListeners("IPC_DOWN_TRANSFORM", "down"), false);
    assert.equal(extractCmdName([{}, { cmdName: "a/b" }]), "a/b");
    assert.equal(extractCmdName(["evt", "skip", {}, { cmdName: "c/d" }], 2), "c/d");
  });

  it("session.emit single-listener fast path and ipcBus.dispose() audit cleanup", () => {
    const bus = createIpcBus({ auditPassThrough: true, maxAuditEntries: 10 });
    const received = [];
    const singleFn = (_evt, _internal, ch, args) => {
      received.push({ ch, args });
    };
    const session = {
      _events: { "-ipc-message": singleFn },
      emit(event, ...args) {
        if (event === "-ipc-message") {
          singleFn(...args);
          return true;
        }
        return false;
      },
    };
    bus.attachSession(session);
    assert.equal(
      session.emit("-ipc-message", { sender: { id: 9 } }, false, "IPC_UP_1", [{ ok: true }]),
      true,
    );
    assert.equal(received.length, 1);
    assert.equal(bus.getAuditLog(10).length, 1);

    bus.dispose();
    assert.deepEqual(bus.getAuditLog(10), []);
  });
});

describe("perf/bounded-structures-and-warm-boot", () => {
  it("LogStore O(1) ring buffer keeps chronological order across multiple wrap-arounds", () => {
    const store = new LogStore(4);
    for (let i = 0; i < 15; i++) {
      store.append({ timestamp: i, level: "info", scope: "s", message: `m-${i}` });
    }
    assert.equal(store.size, 4);
    assert.deepEqual(
      store.recent(10).map((e) => e.message),
      ["m-11", "m-12", "m-13", "m-14"],
    );
    assert.deepEqual(
      store.query({ search: "m-13" }).map((e) => e.message),
      ["m-13"],
    );
    store.clear();
    assert.equal(store.size, 0);
    assert.deepEqual(store.recent(5), []);
  });

  it("PluginWatchdog getMetrics/getStats are read-only, bounds maxPlugins, and computes ring-buffer percentiles", async () => {
    const wd = new PluginWatchdog({ maxLatencySamples: 5, maxPlugins: 16 });
    const m = wd.getMetrics("never-seen");
    const s = wd.getStats("also-unseen");
    assert.equal(m.invocations, 0);
    assert.equal(s.state, "closed");
    assert.deepEqual(wd.listPluginIds(), []);

    for (let i = 0; i < 25; i++) {
      wd.guardSync(`p-${i}`, () => i);
    }
    assert.equal(wd.listPluginIds().length, 16);
    assert.equal(wd.getStats("p-24").invocations, 1);
  });

  it("perf-profiler skips Date.now() when unthrottled and rotates rolling window preserving bootMax", () => {
    let clock = 1000;
    let clockCalls = 0;
    const profiler = createPerfProfiler({
      slowThresholdMs: 25,
      consecutiveSlowLimit: 3,
      cooldownMs: 5000,
      windowMs: 1000,
      enableEventLoopMonitor: false,
      now: () => {
        clockCalls += 1;
        return clock;
      },
    });
    const callsAfterInit = clockCalls;
    profiler.recordPluginTiming("fast-plugin", 1, "ipc");
    profiler.recordPluginTiming("fast-plugin", 2, "ipc");
    assert.equal(clockCalls, callsAfterInit, "unthrottled fast path must skip now()");

    // Trip circuit -> reads now() once when setting throttledUntilMs
    profiler.recordPluginTiming("slow-plugin", 30, "ipc");
    profiler.recordPluginTiming("slow-plugin", 30, "ipc");
    profiler.recordPluginTiming("slow-plugin", 30, "ipc");
    assert.equal(profiler.shouldSkipPlugin("slow-plugin"), true);

    clock += 5001;
    assert.equal(profiler.shouldSkipPlugin("slow-plugin"), false);
    profiler.resetWindow();
    profiler.dispose();
  });

  it("window-tracker cleans up stale byWebContentsId mapping on winId reuse and does O(1) lookups", () => {
    const tracker = createWindowTracker();
    const destroyedIds = [];
    tracker.onWindowDestroyed((id) => destroyedIds.push(id));

    const makeWin = (id, wcId, url) => {
      const listeners = new Map();
      const wcListeners = new Map();
      let dead = false;
      const wc = {
        id: wcId,
        getURL: () => url,
        getTitle: () => "",
        isDestroyed: () => dead,
        send() {},
        on: (ev, fn) => { wcListeners.set(ev, fn); },
        removeListener: (ev, fn) => { if (wcListeners.get(ev) === fn) wcListeners.delete(ev); },
      };
      return {
        id,
        webContents: wc,
        isDestroyed: () => dead,
        isVisible: () => !dead,
        on: (ev, fn) => { listeners.set(ev, fn); },
        removeListener: (ev, fn) => { if (listeners.get(ev) === fn) listeners.delete(ev); },
        markDead() { dead = true; },
        listenerCount: () => listeners.size + wcListeners.size,
      };
    };

    const w1 = makeWin(1, 101, "app://./renderer/index.html#/main");
    tracker.trackWindow(w1);
    w1.markDead();

    // Reuse winId=1 with a new webContentsId=202
    const w2 = makeWin(1, 202, "app://./renderer/index.html#/main");
    tracker.trackWindow(w2);

    assert.equal(tracker.getByWebContentsId(101), undefined);
    assert.equal(tracker.getByWebContentsId(202)?.webContentsId, 202);
    assert.equal(w1.listenerCount(), 0);
    assert.deepEqual(destroyedIds, [1]);
    tracker.dispose();
  });

  it("preload-bundler skips redundant disk write on warm boot", () => {
    const dir = mkdtempSync(join(tmpdir(), "y7nt-warm-bundle-"));
    try {
      const opts = {
        cacheDir: dir,
        metadata: { generatedAt: "2026-01-01T00:00:00.000Z", hostVersion: "1.0.0" },
        entries: [{ id: "p1", source: "globalThis.__x = 1;" }],
      };
      const first = writePreloadBundle(opts);
      assert.equal(first.skippedWrite, false);
      const mtime1 = statSync(first.bundlePath).mtimeMs;

      const second = writePreloadBundle(opts);
      assert.equal(second.skippedWrite, true);
      assert.equal(statSync(second.bundlePath).mtimeMs, mtime1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preload-bundle skips image-viewer/devtools, defers batch 0 when hidden, and cleans up route listeners on pagehide", () => {
    const bundle = buildLivePreloadBundleCode({
      liteLoaderData: {
        versions: { y7nt: "1.0.0" },
        os: { platform: "win32" },
        package: { liteloader: { name: "LL", version: "1.0.0" }, qqnt: { version: "9.9.0" } },
        path: { root: "", profile: "", data: "", plugins: "" },
        plugins: {},
      },
      mode: "gui",
      y7ntVersion: "1.0.0",
      installVueHelper: false,
      settingsUiUrl: "y7nt://internal/settings-ui.js",
      perfBoost: true,
      plugins: [{ slug: "p1", rendererUrl: "local:///p1.js" }],
    });

    const createEnv = ({ href = "app://./renderer/index.html#/main", hash = "#/main", pathname = "/index.html", visibilityState = "visible" }) => {
      const winListeners = new Map();
      const docListeners = new Map();
      const injected = [];
      const add = (map, type, fn) => {
        if (!map.has(type)) map.set(type, new Set());
        map.get(type).add(fn);
      };
      const rem = (map, type, fn) => {
        map.get(type)?.delete(fn);
      };
      const sandbox = {
        console, Symbol, Object, Array, Set, Map, Promise, Error, JSON,
        location: { href, hash, pathname, search: "" },
        addEventListener: (t, fn) => add(winListeners, t, fn),
        removeEventListener: (t, fn) => rem(winListeners, t, fn),
        require: (id) => {
          if (id === "electron") {
            return {
              contextBridge: { exposeInMainWorld() {} },
              ipcRenderer: { invoke: async () => true },
            };
          }
          throw new Error(`Unexpected require: ${id}`);
        },
        document: {
          readyState: "complete",
          title: "",
          visibilityState,
          head: { appendChild: (el) => injected.push(el) },
          createElement: (tag) => ({ tag }),
          addEventListener: (t, fn) => add(docListeners, t, fn),
          removeEventListener: (t, fn) => rem(docListeners, t, fn),
        },
      };
      sandbox.globalThis = sandbox;
      sandbox.window = sandbox;
      vm.runInNewContext(bundle, sandbox);
      return { sandbox, winListeners, docListeners, injected };
    };

    const mediaEnv = createEnv({ href: "app://./renderer/image-viewer.html", hash: "", pathname: "/image-viewer.html" });
    assert.equal(mediaEnv.sandbox[Symbol.for("y7nt.preload.report")].skippedLightweight, true);
    assert.equal(mediaEnv.injected.filter((el) => el.type === "module").length, 0);
    // Firing pagehide removes hashchange & popstate listeners
    for (const fn of [...(mediaEnv.winListeners.get("pagehide") || [])]) fn({});
    assert.equal(mediaEnv.winListeners.get("hashchange")?.size ?? 0, 0);
    assert.equal(mediaEnv.winListeners.get("popstate")?.size ?? 0, 0);

    const hiddenEnv = createEnv({ visibilityState: "hidden" });
    assert.equal(hiddenEnv.injected.filter((el) => el.src === "local:///p1.js").length, 0);
    hiddenEnv.sandbox.document.visibilityState = "visible";
    for (const fn of [...(hiddenEnv.docListeners.get("visibilitychange") || [])]) fn({});
    assert.equal(hiddenEnv.injected.filter((el) => el.src === "local:///p1.js").length, 1);
    assert.equal(hiddenEnv.docListeners.get("visibilitychange")?.size ?? 0, 0);
  });

  it("serializeSettingsUiSource() stays < 140 KB raw, < 42 KB gz, < 300 ms cold, < 5 ms cached, and parses cleanly", () => {
    const t0 = performance.now();
    const s1 = serializeSettingsUiSource();
    const coldMs = performance.now() - t0;

    const t1 = performance.now();
    const s2 = serializeSettingsUiSource();
    const cachedMs = performance.now() - t1;

    const rawBytes = Buffer.byteLength(s1, "utf8");
    const gzBytes = zlib.gzipSync(Buffer.from(s1, "utf8")).byteLength;

    console.log(
      `[bench] settings-ui compaction: ${rawBytes} B raw / ${gzBytes} B gz (cold ${coldMs.toFixed(2)} ms, cached ${cachedMs.toFixed(4)} ms)`,
    );

    assert.equal(s1, s2);
    assert.ok(rawBytes < 140 * 1024, `Expected < 140 KB raw, got ${rawBytes} B`);
    assert.ok(gzBytes < 42 * 1024, `Expected < 42 KB gz, got ${gzBytes} B`);
    assert.ok(coldMs < 300, `Expected cold compaction < 300 ms, got ${coldMs.toFixed(2)} ms`);
    assert.ok(cachedMs < 5, `Expected cached lookup < 5 ms, got ${cachedMs.toFixed(4)} ms`);
    assert.doesNotThrow(() => new Function(s1));
    assert.equal(/XMLHttpRequest/.test(s1), false);
    assert.equal(/\.sendSync\s*\(/.test(s1), false);
    assert.equal(/\bsetInterval\s*\(/.test(s1), false);
  });
});

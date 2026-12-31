import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build as esbuildBuild } from "esbuild";

const electronEntrySpec = process.env.Y7NT_ELECTRON_MODULE
  ? pathToFileURL(process.env.Y7NT_ELECTRON_MODULE).href
  : new URL("../dist/electron/index.mjs", import.meta.url).href;

const { createIpcBus } = await import(electronEntrySpec);

const compatIpcSourcePath = fileURLToPath(
  new URL("../src/launcher/compat-ipc.ts", import.meta.url),
);

let tempDir;
let createLiveIpcInterceptor;

before(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "y7nt-perf-ipc-"));
  const outFile = join(tempDir, "compat-ipc.mjs");
  await esbuildBuild({
    entryPoints: [compatIpcSourcePath],
    outfile: outFile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    logLevel: "silent",
  });
  ({ createLiveIpcInterceptor } = await import(pathToFileURL(outFile).href));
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
});

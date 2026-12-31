import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const runtimeBundlePath = process.env.Y7NT_RUNTIME_BUNDLE
  ? pathToFileURL(process.env.Y7NT_RUNTIME_BUNDLE).href
  : new URL("../dist/runtime/index.mjs", import.meta.url).href;

const {
  CircuitOpenError,
  HmrBridge,
  HostRouter,
  PermissionManager,
  PluginManager,
  PluginWatchdog,
  WS_OPCODE,
  WsFrameDecoder,
  computeWebSocketAccept,
  validateManifest,
} = await import(runtimeBundlePath);

function makeProfile(root) {
  return {
    root,
    plugins: join(root, "plugins"),
    data: join(root, "data"),
    configs: join(root, "configs"),
    cache: join(root, "cache"),
    logs: join(root, "logs"),
    accounts: join(root, "accounts"),
    source: "override",
  };
}

function makeManifest(overrides = {}) {
  return {
    manifestVersion: 2,
    id: "hr-sample",
    name: "HR Sample Plugin",
    version: "1.0.0",
    engines: { y7nt: ">=0.1.0" },
    mode: ["gui", "headless"],
    platforms: ["win32", "linux", "darwin"],
    entry: { main: "./index.cjs" },
    ...overrides,
  };
}

function openRawWs({ port, host = "127.0.0.1", path, headers = {} }) {
  const key = randomBytes(16).toString("base64");
  const expectedAccept = computeWebSocketAccept(key);

  return new Promise((resolve, reject) => {
    const req = http.request({
      host,
      port,
      path,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Key": key,
        "Sec-WebSocket-Version": "13",
        ...headers,
      },
    });

    req.on("upgrade", (res, socket, head) => {
      assert.equal(res.headers["sec-websocket-accept"], expectedAccept);
      const decoder = new WsFrameDecoder();
      const pendingFrames = [];
      const waiters = [];

      const pushChunk = (chunk) => {
        for (const frame of decoder.push(chunk)) {
          if (waiters.length > 0) {
            waiters.shift().resolve(frame);
          } else {
            pendingFrames.push(frame);
          }
        }
      };

      if (head && head.length > 0) {
        pushChunk(head);
      }

      socket.on("data", pushChunk);
      socket.on("close", () => {
        while (waiters.length > 0) {
          waiters.shift().reject(new Error("WebSocket closed before expected frame"));
        }
      });

      resolve({
        socket,
        nextFrame(timeoutMs = 2000) {
          if (pendingFrames.length > 0) {
            return Promise.resolve(pendingFrames.shift());
          }
          return new Promise((resFrame, rejFrame) => {
            const timer = setTimeout(() => {
              const idx = waiters.findIndex((w) => w.resolve === wrappedResolve);
              if (idx >= 0) waiters.splice(idx, 1);
              rejFrame(new Error("Timed out waiting for WS frame"));
            }, timeoutMs);
            const wrappedResolve = (frame) => {
              clearTimeout(timer);
              resFrame(frame);
            };
            const wrappedReject = (err) => {
              clearTimeout(timer);
              rejFrame(err);
            };
            waiters.push({ resolve: wrappedResolve, reject: wrappedReject });
          });
        },
        close() {
          socket.destroy();
        },
      });
    });

    req.on("response", (res) => {
      res.resume();
      const err = new Error(`Unexpected HTTP status ${res.statusCode}`);
      err.statusCode = res.statusCode;
      reject(err);
    });

    req.on("error", reject);
    req.end();
  });
}

function encodeClientWsFrame(payload, opcode = WS_OPCODE.TEXT) {
  const data = typeof payload === "string" ? Buffer.from(payload, "utf8") : Buffer.from(payload);
  const mask = randomBytes(4);
  const len = data.length;
  const header = Buffer.allocUnsafe(len < 126 ? 2 : 4);
  header[0] = 0x80 | opcode;
  if (len < 126) {
    header[1] = 0x80 | len;
  } else {
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    masked[i] = data[i] ^ mask[i & 3];
  }
  return Buffer.concat([header, mask, masked]);
}

describe("hr-runtime foundations", () => {
  it("validates manifest ipcChannels (accepts valid, rejects forbidden prefixes & bad strings)", () => {
    const valid = validateManifest(
      makeManifest({
        ipcChannels: {
          invoke: ["hr-sample:get-data", "hr.sample/v1:ping"],
          events: ["hr-sample:updated"],
        },
      }),
    );
    assert.equal(valid.valid, true, JSON.stringify(valid.errors));

    for (const prefix of [
      "y7nt:settings:",
      "y7nt:market:",
      "y7nt:ll:",
      "y7nt:plugin:",
      "y7nt:vnext:",
      "Y7NT:settings:",
    ]) {
      const badInvoke = validateManifest(
        makeManifest({ ipcChannels: { invoke: [`${prefix}secret`] } }),
      );
      assert.equal(badInvoke.valid, false, `Expected ${prefix} invoke to be rejected`);

      const badEvent = validateManifest(
        makeManifest({ ipcChannels: { events: [`${prefix}event`] } }),
      );
      assert.equal(badEvent.valid, false, `Expected ${prefix} event to be rejected`);
    }

    assert.equal(validateManifest(makeManifest({ ipcChannels: { invoke: [""] } })).valid, false);
    assert.equal(
      validateManifest(makeManifest({ ipcChannels: { invoke: ["a".repeat(129)] } })).valid,
      false,
    );
    assert.equal(
      validateManifest(makeManifest({ ipcChannels: { invoke: ["bad channel"] } })).valid,
      false,
    );
    assert.equal(
      validateManifest(makeManifest({ ipcChannels: { invoke: ["bad\nchannel"] } })).valid,
      false,
    );
    assert.equal(
      validateManifest(makeManifest({ ipcChannels: { invoke: ["dup:ch", "dup:ch"] } })).valid,
      false,
    );
    assert.equal(
      validateManifest(makeManifest({ ipcChannels: { invoke: "not-an-array" } })).valid,
      false,
    );
    assert.equal(
      validateManifest(makeManifest({ ipcChannels: { unknown: ["x:y"] } })).valid,
      false,
    );
  });

  it("clearPluginRequireCache evicts transitive CJS helpers inside pluginDir only (never external or @y7nt/*)", async () => {
    const root = mkdtempSync(join(tmpdir(), "y7nt-hr-cache-"));
    const pluginDir = join(root, "plugins", "cjs-hot");
    const externalDir = join(root, "external");
    const y7ntFakeDir = join(pluginDir, "node_modules", "@y7nt", "fake");
    mkdirSync(pluginDir, { recursive: true });
    mkdirSync(externalDir, { recursive: true });
    mkdirSync(y7ntFakeDir, { recursive: true });

    const externalHelper = join(externalDir, "shared.cjs");
    writeFileSync(externalHelper, "module.exports = { tag: 'external-v1' };\n", "utf8");

    const fakeY7ntHelper = join(y7ntFakeDir, "index.cjs");
    writeFileSync(fakeY7ntHelper, "module.exports = { tag: 'sdk-keep' };\n", "utf8");

    const helperPath = join(pluginDir, "helper.cjs");
    writeFileSync(helperPath, "module.exports = { value: 'v1' };\n", "utf8");

    const entryPath = join(pluginDir, "index.cjs");
    writeFileSync(
      entryPath,
      [
        "const helper = require('./helper.cjs');",
        `const ext = require(${JSON.stringify(externalHelper)});`,
        "const fake = require('./node_modules/@y7nt/fake/index.cjs');",
        "module.exports = {",
        "  activate(ctx) {",
        "    globalThis.__y7ntHrCacheTest = { value: helper.value, ext: ext.tag, fake: fake.tag };",
        "    ctx.services.register('cjs-hot-val', helper.value);",
        "  }",
        "};",
      ].join("\n"),
      "utf8",
    );
    writeFileSync(
      join(pluginDir, "manifest.json"),
      JSON.stringify(makeManifest({ id: "cjs-hot", entry: { main: "./index.cjs" } })),
      "utf8",
    );

    const manager = new PluginManager({ profile: makeProfile(root), mode: "headless" });
    try {
      manager.discover();
      await manager.loadAll();
      assert.equal(globalThis.__y7ntHrCacheTest.value, "v1");

      const req = createRequire(import.meta.url);
      assert.ok(req.cache[req.resolve(entryPath)]);
      assert.ok(req.cache[req.resolve(helperPath)]);
      assert.ok(req.cache[req.resolve(externalHelper)]);
      assert.ok(req.cache[req.resolve(fakeY7ntHelper)]);

      const evicted = manager.clearPluginRequireCache(pluginDir);
      assert.ok(evicted >= 2, `Expected >=2 evicted entries, got ${evicted}`);
      assert.equal(req.cache[req.resolve(entryPath)], undefined);
      assert.equal(req.cache[req.resolve(helperPath)], undefined);
      assert.ok(req.cache[req.resolve(externalHelper)], "External module must NOT be evicted");
      assert.ok(req.cache[req.resolve(fakeY7ntHelper)], "@y7nt/* module must NOT be evicted");

      // Re-load v1 so reloadPlugin exercises automatic eviction of transitive helper.cjs
      await manager.reloadPlugin("cjs-hot");
      assert.ok(req.cache[req.resolve(helperPath)]);

      writeFileSync(helperPath, "module.exports = { value: 'v2' };\n", "utf8");
      await manager.reloadPlugin("cjs-hot");
      assert.equal(globalThis.__y7ntHrCacheTest.value, "v2");

      // unloadPlugin must also clear transitive cache
      await manager.unloadPlugin("cjs-hot");
      assert.equal(req.cache[req.resolve(entryPath)], undefined);
      assert.equal(req.cache[req.resolve(helperPath)], undefined);
      assert.ok(req.cache[req.resolve(externalHelper)]);
      assert.ok(req.cache[req.resolve(fakeY7ntHelper)]);
    } finally {
      delete globalThis.__y7ntHrCacheTest;
      await manager.unloadAll();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("removePlugin refuses active plugins and removes inactive plugins cleanly", async () => {
    const root = mkdtempSync(join(tmpdir(), "y7nt-hr-remove-"));
    const manager = new PluginManager({ profile: makeProfile(root), mode: "headless" });
    try {
      assert.equal(manager.removePlugin("nonexistent"), false);

      manager.registerPlugin(makeManifest({ id: "provider", services: { provides: ["svc.p"] } }), {
        activate: () => {},
      });
      manager.registerPlugin(makeManifest({ id: "consumer", services: { required: ["svc.p"] } }), {
        activate: () => {},
      });
      await manager.loadAll();

      assert.equal(manager.removePlugin("provider"), false);
      assert.ok(manager.getStatus("provider"));

      await manager.unloadPlugin("consumer");
      await manager.unloadPlugin("provider");

      assert.equal(manager.removePlugin("provider"), true);
      assert.equal(manager.getStatus("provider"), undefined);
      assert.equal(manager.removePlugin("provider"), false);
      assert.deepEqual(
        manager.list().map((p) => p.id),
        ["consumer"],
      );
      const graph = manager.getDependencyGraph();
      assert.equal(graph.ok, false);
      assert.equal(graph.missingServices.length, 1);
    } finally {
      await manager.unloadAll();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("flushes and clears AccountIsolateStore on deactivate", async () => {
    const root = mkdtempSync(join(tmpdir(), "y7nt-hr-isolate-"));
    const manager = new PluginManager({ profile: makeProfile(root), mode: "headless" });
    let capturedStore;
    try {
      manager.registerPlugin(makeManifest({ id: "iso-plugin" }), {
        activate: (ctx) => {
          capturedStore = ctx.isolate("10001", "u_10001");
          capturedStore.set("theme", "dark");
          capturedStore.set("count", 42);
        },
      });
      await manager.loadAll();
      assert.equal(capturedStore.get("theme"), "dark");

      await manager.unloadPlugin("iso-plugin");
      assert.deepEqual(capturedStore.keys(), []);

      const storeFile = join(root, "accounts", "iso-plugin", "10001", "store.json");
      assert.ok(existsSync(storeFile), "Expected store.json to be flushed on deactivate");
      const persisted = JSON.parse(readFileSync(storeFile, "utf8"));
      assert.equal(persisted.theme, "dark");
      assert.equal(persisted.count, 42);
    } finally {
      await manager.unloadAll();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("passes ctx.lifecycleReason for reload, disable, and shutdown", async () => {
    const root = mkdtempSync(join(tmpdir(), "y7nt-hr-reason-"));
    const manager = new PluginManager({ profile: makeProfile(root), mode: "headless" });
    const events = [];
    try {
      manager.registerPlugin(makeManifest({ id: "reason-plugin" }), {
        activate: (ctx) => {
          ctx.effect(() => {
            events.push(`effect:${ctx.lifecycleReason}`);
          });
        },
        deactivate: (ctx) => {
          events.push(`deactivate:${ctx.lifecycleReason}`);
        },
      });
      await manager.loadAll();

      await manager.reloadPlugin("reason-plugin");
      assert.deepEqual(events.slice(-2), ["deactivate:reload", "effect:reload"]);

      await manager.disablePlugin("reason-plugin");
      assert.deepEqual(events.slice(-2), ["deactivate:disable", "effect:disable"]);

      await manager.enablePlugin("reason-plugin");
      await manager.unloadAll();
      assert.deepEqual(events.slice(-2), ["deactivate:shutdown", "effect:shutdown"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("HostRouter.closePluginConnections sends WS close frame 1012 and closes SSE per plugin owner", async () => {
    const router = new HostRouter({ host: "127.0.0.1", port: 0 });
    const prA = router.createPluginRouter("plugin-a");
    const prB = router.createPluginRouter("plugin-b");

    let sseAClosed = false;
    prA.ws("/stream", (conn) => {
      conn.send("hello-a");
    });
    prA.sse("/events", (conn) => {
      conn.onClose(() => {
        sseAClosed = true;
      });
      conn.send("ready", { ok: true });
    });
    prB.ws("/stream", (conn) => {
      conn.send("hello-b");
    });

    const info = await router.listen();
    let wsA;
    let wsB;
    let sseReq;
    try {
      wsA = await openRawWs({
        port: info.port,
        path: "/ws/plugins/plugin-a/stream",
        headers: { Authorization: `Bearer ${info.token}` },
      });
      assert.equal((await wsA.nextFrame()).payload.toString("utf8"), "hello-a");

      wsB = await openRawWs({
        port: info.port,
        path: "/ws/plugins/plugin-b/stream",
        headers: { Authorization: `Bearer ${info.token}` },
      });
      assert.equal((await wsB.nextFrame()).payload.toString("utf8"), "hello-b");

      const sseEnded = new Promise((resolve, reject) => {
        sseReq = http.request({
          host: "127.0.0.1",
          port: info.port,
          path: "/api/plugins/plugin-a/events",
          method: "GET",
          headers: { Authorization: `Bearer ${info.token}` },
        });
        sseReq.on("response", (res) => {
          assert.equal(res.statusCode, 200);
          res.once("data", () => {
            res.on("end", resolve);
            res.resume();
            // Trigger close only after stream is established
            const closedCount = router.closePluginConnections("plugin-a", {
              code: 1012,
              reason: "plugin reload",
            });
            assert.equal(closedCount, 2);
          });
        });
        sseReq.on("error", reject);
        sseReq.end();
      });

      const closeFrameA = await wsA.nextFrame();
      assert.equal(closeFrameA.opcode, WS_OPCODE.CLOSE);
      assert.equal(closeFrameA.payload.readUInt16BE(0), 1012);
      assert.equal(closeFrameA.payload.subarray(2).toString("utf8"), "plugin reload");

      await sseEnded;
      assert.equal(sseAClosed, true);

      // Plugin B must remain unaffected until its own routes are removed
      router.removePluginRoutes("plugin-b");
      const closeFrameB = await wsB.nextFrame();
      assert.equal(closeFrameB.opcode, WS_OPCODE.CLOSE);
      assert.equal(closeFrameB.payload.readUInt16BE(0), 1012);
      assert.equal(closeFrameB.payload.subarray(2).toString("utf8"), "plugin unloaded");
    } finally {
      wsA?.close();
      wsB?.close();
      sseReq?.destroy();
      await router.close();
    }
  });

  it("blocks manifest id spoofing and upfront permission escalation without importing new code", async () => {
    const root = mkdtempSync(join(tmpdir(), "y7nt-hr-perm-"));
    const profile = makeProfile(root);
    const pluginDir = join(profile.plugins, "esc-plugin");
    mkdirSync(pluginDir, { recursive: true });

    const manifestPath = join(pluginDir, "manifest.json");
    writeFileSync(
      manifestPath,
      JSON.stringify(
        makeManifest({
          id: "esc-plugin",
          version: "1.0.0",
          permissions: ["ipc:transform"],
          services: { provides: ["svc.esc"] },
        }),
      ),
      "utf8",
    );

    const depDir = join(profile.plugins, "esc-dep");
    mkdirSync(depDir, { recursive: true });
    writeFileSync(
      join(depDir, "manifest.json"),
      JSON.stringify(
        makeManifest({
          id: "esc-dep",
          version: "1.0.0",
          services: { required: ["svc.esc"] },
        }),
      ),
      "utf8",
    );

    const permissionManager = new PermissionManager({ profile });
    permissionManager.grant("esc-plugin", ["ipc:transform"], "1.0.0");

    const loadedPaths = [];
    const manager = new PluginManager({
      profile,
      mode: "headless",
      permissionManager,
      moduleLoader: async (entryPath, manifest) => {
        loadedPaths.push(`${manifest.id}@${manifest.version}:${entryPath}`);
        return { activate: () => {}, deactivate: () => {} };
      },
    });

    try {
      manager.discover();
      await manager.loadAll();
      assert.equal(manager.getStatus("esc-plugin")?.state, "active");
      assert.equal(manager.getStatus("esc-dep")?.state, "active");
      assert.equal(loadedPaths.length, 2);

      // 1. Anti-spoof: changed manifest.id throws before deactivating running plugin
      writeFileSync(
        manifestPath,
        JSON.stringify(makeManifest({ id: "spoofed-id", version: "2.0.0" })),
        "utf8",
      );
      await assert.rejects(() => manager.reloadPlugin("esc-plugin"), /mismatch/);
      assert.equal(manager.getStatus("esc-plugin")?.state, "active");
      assert.equal(manager.getStatus("esc-dep")?.state, "active");
      assert.equal(loadedPaths.length, 2);

      // 2. Permission escalation: unloads old version, suspends dependents, never imports v2
      writeFileSync(
        manifestPath,
        JSON.stringify(
          makeManifest({
            id: "esc-plugin",
            version: "2.0.0",
            permissions: ["ipc:transform", "network:external"],
            services: { provides: ["svc.esc"] },
          }),
        ),
        "utf8",
      );
      const res = await manager.reloadPlugin("esc-plugin");
      assert.equal(res.state, "pending-reapproval");
      assert.equal(res.pendingApproval, true);
      assert.deepEqual(res.restoredDependents, []);
      assert.equal(manager.getStatus("esc-plugin")?.state, "pending-reapproval");
      assert.equal(manager.getStatus("esc-plugin")?.version, "2.0.0");
      assert.equal(manager.getStatus("esc-dep")?.state, "suspended");
      assert.equal(loadedPaths.length, 2, "New escalated code must NEVER be imported");
    } finally {
      await manager.unloadAll();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("preserves watchdog failures on autoReload: true and trips circuit breaker after 3 failures in 30s", async () => {
    const root = mkdtempSync(join(tmpdir(), "y7nt-hr-watchdog-"));
    const warnings = [];
    const watchdog = new PluginWatchdog({
      errorThreshold: 5,
      cooldownMs: 30_000,
      onWarning: (w) => warnings.push(w),
    });
    const manager = new PluginManager({
      profile: makeProfile(root),
      mode: "headless",
      watchdog,
    });

    let shouldFail = false;
    let activateCalls = 0;
    try {
      manager.registerPlugin(makeManifest({ id: "flaky-plugin" }), {
        activate: () => {
          activateCalls++;
          if (shouldFail) throw new Error("boom");
        },
      });
      await manager.loadAll();
      assert.equal(activateCalls, 1);

      shouldFail = true;
      await assert.rejects(() => manager.reloadPlugin("flaky-plugin", { autoReload: true }), /boom/);
      assert.equal(manager.getStatus("flaky-plugin")?.metrics.consecutiveErrors, 1);
      assert.equal(manager.getStatus("flaky-plugin")?.metrics.circuitOpen, false);

      await assert.rejects(() => manager.reloadPlugin("flaky-plugin", { autoReload: true }), /boom/);
      assert.equal(manager.getStatus("flaky-plugin")?.metrics.consecutiveErrors, 2);
      assert.equal(manager.getStatus("flaky-plugin")?.metrics.circuitOpen, false);

      await assert.rejects(() => manager.reloadPlugin("flaky-plugin", { autoReload: true }), /boom/);
      assert.equal(manager.getStatus("flaky-plugin")?.metrics.consecutiveErrors, 3);
      assert.equal(manager.getStatus("flaky-plugin")?.metrics.circuitOpen, true);
      assert.ok(warnings.some((w) => w.kind === "circuit-open"));

      const callsBeforeBlocked = activateCalls;
      await assert.rejects(
        () => manager.reloadPlugin("flaky-plugin", { autoReload: true }),
        (err) => err instanceof CircuitOpenError,
      );
      assert.equal(activateCalls, callsBeforeBlocked, "Tripped circuit must block activate()");

      // Explicit manual reload resets circuit and recovers
      shouldFail = false;
      const recovered = await manager.reloadPlugin("flaky-plugin", { autoReload: false });
      assert.equal(recovered.state, "active");
      assert.equal(manager.getStatus("flaky-plugin")?.metrics.circuitOpen, false);
    } finally {
      await manager.unloadAll();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("auto-binds electron and native disposers to scope.effect idempotently", async () => {
    const root = mkdtempSync(join(tmpdir(), "y7nt-hr-autobind-"));
    const counts = {
      settings: 0,
      winCreated: 0,
      winDestroyed: 0,
      ipcObserve: 0,
      ipcTransform: 0,
      hubSub: 0,
      lifecycle: 0,
    };
    const makeDisposer = (key) => {
      counts[key]++;
      return () => {
        counts[key]--;
      };
    };

    const electron = {
      preloads: { register: () => () => {}, list: () => [], unregister: () => false, sync: () => {} },
      ipc: {
        observe: () => makeDisposer("ipcObserve"),
        transform: () => makeDisposer("ipcTransform"),
        emit: async () => ({ action: "pass" }),
      },
      registerScheme: () => () => {},
      listSchemes: () => [],
      listWindows: () => [],
      getWindowsByRole: () => [],
      onWindowCreated: () => makeDisposer("winCreated"),
      onWindowDestroyed: () => makeDisposer("winDestroyed"),
      registerSettingsPage: () => makeDisposer("settings"),
    };

    const native = {
      wrapper: undefined,
      engine: undefined,
      session: undefined,
      currentAccount: undefined,
      hub: {
        subscribe: () => makeDisposer("hubSub"),
        subscribeService: () => () => {},
        dispatch: () => {},
        getSubscriberCount: () => 0,
        dispose: () => {},
      },
      getService: () => undefined,
      onLifecycle: () => makeDisposer("lifecycle"),
      isLoggedIn: () => false,
      listServices: () => [],
    };

    const manager = new PluginManager({
      profile: makeProfile(root),
      mode: "gui",
      electron,
      native,
    });

    try {
      manager.registerPlugin(makeManifest({ id: "leaky-plugin" }), {
        activate: (ctx) => {
          // Intentionally forget ctx.effect for all but one (and manually dispose one!)
          ctx.electron.registerSettingsPage({ id: "leaky-plugin", title: "Leaky" });
          const manualWinDisposer = ctx.electron.onWindowCreated(() => {});
          manualWinDisposer();
          manualWinDisposer(); // double call must be idempotent
          ctx.electron.onWindowDestroyed(() => {});
          ctx.electron.ipc.observe("IPC_UP_2", () => {});
          ctx.electron.ipc.transform("IPC_UP_2", () => ({ action: "pass" }));
          ctx.native.hub.subscribe("MsgService", "onRecvMsg", () => {});
          ctx.native.onLifecycle("onLogin", () => {});
        },
      });

      await manager.loadAll();
      assert.equal(counts.settings, 1);
      assert.equal(counts.winCreated, 0);
      assert.equal(counts.winDestroyed, 1);
      assert.equal(counts.ipcObserve, 1);
      assert.equal(counts.ipcTransform, 1);
      assert.equal(counts.hubSub, 1);
      assert.equal(counts.lifecycle, 1);

      await manager.unloadPlugin("leaky-plugin");
      assert.deepEqual(counts, {
        settings: 0,
        winCreated: 0,
        winDestroyed: 0,
        ipcObserve: 0,
        ipcTransform: 0,
        hubSub: 0,
        lifecycle: 0,
      });
    } finally {
      await manager.unloadAll();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("HmrBridge prefers Authorization Bearer header and passes structured reload options/results", async () => {
    const receivedCalls = [];
    const bridge = new HmrBridge({
      host: "127.0.0.1",
      port: 0,
      controller: {
        list: () => [{ id: "demo" }],
        getStatus: (id) => (id === "demo" ? { id: "demo", state: "active" } : undefined),
        reloadPlugin: async (id, opts) => {
          receivedCalls.push({ id, opts });
          return { ok: true, reloaded: id, restartRequired: false, durationMs: 12 };
        },
      },
    });

    const info = await bridge.start();
    let ws;
    try {
      // ?token= is rejected by default
      await assert.rejects(
        () =>
          openRawWs({
            port: info.port,
            path: `/hmr?token=${encodeURIComponent(info.token)}`,
          }),
        (err) => err.statusCode === 401,
      );

      // Authorization: Bearer <token> succeeds
      ws = await openRawWs({
        port: info.port,
        path: "/hmr",
        headers: { Authorization: `Bearer ${info.token}` },
      });

      ws.socket.write(
        encodeClientWsFrame(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 7,
            method: "plugin.reload",
            params: { id: "demo", autoReload: true },
          }),
        ),
      );
      const f1 = JSON.parse((await ws.nextFrame()).payload.toString("utf8"));
      const f2 = JSON.parse((await ws.nextFrame()).payload.toString("utf8"));
      const resp = [f1, f2].find((m) => m.id === 7);
      assert.ok(resp);
      assert.equal(resp.result.ok, true);
      assert.equal(resp.result.restartRequired, false);
      assert.deepEqual(receivedCalls, [{ id: "demo", opts: { autoReload: true } }]);
    } finally {
      ws?.close();
      await bridge.stop();
    }
  });
});

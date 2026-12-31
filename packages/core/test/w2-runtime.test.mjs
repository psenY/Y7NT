import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";

import {
  createPermissionManager,
  createRuntimeHost,
  resolveProfile,
} from "../dist/index.mjs";

const require = createRequire(import.meta.url);
globalThis[Symbol.for("y7nt.launcher.testing")] = true;
const {
  startLiveLauncher,
  buildLivePreloadBundleCode,
  createRuntimeStateController,
  mountMilkyPlugin,
  sanitizeSettingsPages,
  executePendingPluginDeletions,
  parseDeleteFlags,
} = require("../dist/launcher.cjs");

function makeTempDir(prefix = "y7nt-w2-rt-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function waitFor(predicate, { timeoutMs = 2000, intervalMs = 15, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms`);
}

function createMockSession() {
  const registeredSchemes = new Map();
  const preloads = [];
  const emitter = new EventEmitter();
  return Object.assign(emitter, {
    registerPreloadScript(s) {
      const id = s.id ?? `id-${preloads.length + 1}`;
      preloads.push({ ...s, id });
      return id;
    },
    getPreloadScripts() {
      return [...preloads];
    },
    unregisterPreloadScript(id) {
      const idx = preloads.findIndex((p) => p.id === id);
      if (idx >= 0) preloads.splice(idx, 1);
    },
    setPreloads() {},
    getPreloads() {
      return [];
    },
    protocol: {
      isProtocolRegistered: (scheme) => registeredSchemes.has(scheme),
      handle: (scheme, fn) => {
        registeredSchemes.set(scheme, fn);
      },
      registeredSchemes,
    },
  });
}

function createMockElectron(sharedSession = createMockSession()) {
  let nextWinId = 1;
  let nextWcId = 10;
  const appEmitter = new EventEmitter();
  let appReady = false;
  const ipcHandlers = new Map();
  const allWindows = [];

  class MockBrowserWindow extends EventEmitter {
    constructor(opts = {}) {
      super();
      this.id = nextWinId++;
      this._url = opts.url ?? "app://./renderer/index.html#/main";
      this._destroyed = false;
      const wc = new EventEmitter();
      wc.id = nextWcId++;
      wc.session = opts.session ?? sharedSession;
      wc.getURL = () => this._url;
      wc.getTitle = () => "QQ";
      wc.isDestroyed = () => this._destroyed;
      wc.send = () => {};
      this.webContents = wc;
      allWindows.push(this);
    }
    isDestroyed() {
      return this._destroyed;
    }
    isVisible() {
      return !this._destroyed;
    }
    close() {
      if (this._destroyed) return;
      this._destroyed = true;
      this.webContents.emit("destroyed");
      this.emit("closed");
    }
    static fromWebContents(wc) {
      return allWindows.find((w) => w.webContents === wc) ?? null;
    }
    static getAllWindows() {
      return allWindows.filter((w) => !w._destroyed);
    }
  }

  return {
    ipcHandlers,
    electronModule: {
      BrowserWindow: MockBrowserWindow,
      app: Object.assign(appEmitter, {
        isReady: () => appReady,
        whenReady: async () => {
          appReady = true;
          appEmitter.emit("ready");
        },
      }),
      protocol: {
        registerSchemesAsPrivileged() {},
      },
      ipcMain: {
        handle: (ch, fn) => ipcHandlers.set(ch, fn),
        removeHandler: (ch) => ipcHandlers.delete(ch),
        on() {},
        removeListener() {},
      },
      shell: {
        openExternal: async () => {},
        openPath: async () => "",
      },
    },
  };
}

function writeVNextPlugin(pluginsDir, id, manifestExtra = {}, mainCode = "export async function activate() {}") {
  const dir = join(pluginsDir, id);
  mkdirSync(dir, { recursive: true });
  const manifest = {
    manifestVersion: 2,
    id,
    name: `Plugin ${id}`,
    version: "1.0.0",
    engines: { y7nt: ">=0.1.0" },
    mode: ["gui", "headless"],
    platforms: ["win32", "linux", "darwin"],
    entry: { main: "./index.mjs" },
    ...manifestExtra,
  };
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  writeFileSync(join(dir, "index.mjs"), mainCode, "utf8");
  return dir;
}

describe("w2-runtime/y7nt:perf host service", () => {
  it("registerHostService exposes service across plugin unloads and disposes cleanly", async () => {
    const profileDir = makeTempDir("y7nt-w2-hostsvc-");
    try {
      const profile = resolveProfile({ overrideRoot: profileDir });
      const rt = createRuntimeHost({ profile, mode: "gui", startRouter: false });
      const disposeSvc = rt.plugins.registerHostService("y7nt:perf", { tag: "host-perf" });

      let seen;
      rt.plugins.registerPlugin(
        {
          manifestVersion: 2,
          id: "consumer-a",
          name: "Consumer A",
          version: "1.0.0",
          engines: { y7nt: ">=0.1.0" },
          mode: ["gui"],
          platforms: ["win32", "linux", "darwin"],
          entry: { main: "./index.mjs" },
        },
        {
          activate(ctx) {
            seen = ctx.services.get("y7nt:perf");
          },
        },
      );
      await rt.plugins.loadPlugin("consumer-a");
      assert.deepEqual(seen, { tag: "host-perf" });

      await rt.plugins.unloadPlugin("consumer-a");
      let seenAfterUnload;
      rt.plugins.registerPlugin(
        {
          manifestVersion: 2,
          id: "consumer-b",
          name: "Consumer B",
          version: "1.0.0",
          engines: { y7nt: ">=0.1.0" },
          mode: ["gui"],
          platforms: ["win32", "linux", "darwin"],
          entry: { main: "./index.mjs" },
        },
        {
          activate(ctx) {
            seenAfterUnload = ctx.services.get("y7nt:perf");
          },
        },
      );
      await rt.plugins.loadPlugin("consumer-b");
      assert.deepEqual(seenAfterUnload, { tag: "host-perf" });

      disposeSvc();
      let seenAfterDispose = "sentinel";
      rt.plugins.registerPlugin(
        {
          manifestVersion: 2,
          id: "consumer-c",
          name: "Consumer C",
          version: "1.0.0",
          engines: { y7nt: ">=0.1.0" },
          mode: ["gui"],
          platforms: ["win32", "linux", "darwin"],
          entry: { main: "./index.mjs" },
        },
        {
          activate(ctx) {
            seenAfterDispose = ctx.services.get("y7nt:perf");
          },
        },
      );
      await rt.plugins.loadPlugin("consumer-c");
      assert.equal(seenAfterDispose, undefined);
      await rt.stop();
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("registers y7nt:perf in startLiveLauncher with both PerfProfiler and devtools shapes", async () => {
    const profileDir = makeTempDir("y7nt-w2-perf-");
    const mock = createMockElectron();
    try {
      const pluginsDir = join(profileDir, "plugins");
      mkdirSync(pluginsDir, { recursive: true });
      writeVNextPlugin(
        pluginsDir,
        "perf-reader",
        {},
        `export async function activate(ctx) {
          globalThis.__y7ntTestPerfSvc = ctx.services.get("y7nt:perf");
        }`,
      );

      const handle = startLiveLauncher({
        profileOverride: profileDir,
        mode: "gui",
        securityProfile: "safe",
        chainToQQ: false,
        electronModule: mock.electronModule,
        process: { execPath: "C:/QQ/QQ.exe", argv: ["QQ.exe"], processType: "browser" },
      });
      await handle.ready;

      handle.perfProfiler.recordPluginTiming("perf-reader", 42, "ipc:test");
      await handle.host.runtime.watchdog.guard("wd-only", () => "ok");

      const svc = globalThis.__y7ntTestPerfSvc;
      assert.ok(svc, "y7nt:perf must be registered");
      assert.equal(typeof svc.getSnapshot, "function");
      assert.equal(typeof svc.getEventLoopSnapshot, "function");
      assert.equal(typeof svc.getEventLoopStats, "function");
      assert.equal(typeof svc.listPluginMetrics, "function");
      assert.equal(typeof svc.getAllPluginMetrics, "function");
      assert.equal(typeof svc.getWatchdogMetrics, "function");

      const snap = svc.getSnapshot();
      assert.ok(snap.eventLoopLag);
      assert.ok(Array.isArray(snap.plugins));

      const el = svc.getEventLoopSnapshot();
      const el2 = svc.getEventLoopStats();
      for (const key of ["p50Ms", "p95Ms", "maxMs", "sampleCount", "sampledAt", "p50", "p95", "max", "count"]) {
        assert.equal(typeof el[key], "number", `missing numeric ${key}`);
        assert.equal(typeof el2[key], "number", `missing numeric ${key}`);
      }

      const rows = svc.listPluginMetrics();
      assert.deepEqual(rows, svc.getAllPluginMetrics());
      assert.deepEqual(rows, svc.getWatchdogMetrics());
      const perfRow = rows.find((r) => r.pluginId === "perf-reader");
      assert.ok(perfRow, "merged metrics must include perf-reader");
      assert.equal(perfRow.calls, 1);
      assert.equal(perfRow.slowCalls, 1);
      assert.ok(perfRow.invocations >= 1);
      assert.ok(perfRow.maxMs >= 42);
      assert.ok(perfRow.maxDurationMs >= 42);
      assert.ok(typeof perfRow.avgMs === "number");
      assert.ok(typeof perfRow.avgDurationMs === "number");
      assert.equal(typeof perfRow.errors, "number");
      assert.equal(typeof perfRow.timeouts, "number");
      assert.equal(typeof perfRow.consecutiveErrors, "number");
      assert.equal(typeof perfRow.circuitOpen, "boolean");
      assert.equal(typeof perfRow.lastDurationMs, "number");
      assert.equal(typeof perfRow.throttled, "boolean");

      const wdRow = rows.find((r) => r.pluginId === "wd-only");
      assert.ok(wdRow, "merged metrics must include wd-only");
      assert.equal(wdRow.invocations, 1);

      await handle.dispose();
    } finally {
      delete globalThis.__y7ntTestPerfSvc;
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

describe("w2-runtime/launcher metadata, scheduleDailyCheck, updater-watch, settingsPages, delete/disable", () => {
  it("persists loadedVNextPlugins & kernelGrantsActive in y7nt-runtime.json and logs them", async () => {
    const profileDir = makeTempDir("y7nt-w2-meta-");
    const mock = createMockElectron();
    try {
      writeVNextPlugin(join(profileDir, "plugins"), "safe-meta");
      const handle = startLiveLauncher({
        profileOverride: profileDir,
        mode: "gui",
        securityProfile: "safe",
        chainToQQ: false,
        electronModule: mock.electronModule,
        process: { execPath: "C:/QQ/QQ.exe", argv: ["QQ.exe"], processType: "browser" },
      });
      const readyState = await handle.ready;
      assert.deepEqual(readyState.runtime.loadedVNextPlugins, ["safe-meta"]);
      assert.equal(readyState.runtime.kernelGrantsActive, false);

      const diskRuntime = JSON.parse(
        readFileSync(join(profileDir, "configs", "y7nt-runtime.json"), "utf8"),
      );
      assert.deepEqual(diskRuntime.loadedVNextPlugins, ["safe-meta"]);
      assert.equal(diskRuntime.kernelGrantsActive, false);

      await handle.dispose();
      const bootLog = readFileSync(join(profileDir, "logs", "y7nt-boot.log"), "utf8");
      assert.match(bootLog, /Y7NT ready.*vnext=1, kernelGrantsActive=false/);
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("wires updater-watch.ts from sibling versions/config.json and logs version changes", async () => {
    const rootDir = makeTempDir("y7nt-w2-upd-");
    const profileDir = join(rootDir, "profile");
    const resourcesPath = join(rootDir, "versions", "9.9.33-51728", "resources");
    const versionsConfigPath = join(rootDir, "versions", "config.json");
    mkdirSync(resourcesPath, { recursive: true });
    mkdirSync(join(profileDir, "configs"), { recursive: true });
    writeFileSync(
      versionsConfigPath,
      JSON.stringify({
        curVersion: "9.9.34-52000",
        prevVersion: "9.9.33-51728",
        readyVersion: "9.9.35-53000",
      }),
      "utf8",
    );
    writeFileSync(
      join(profileDir, "configs", "y7nt-runtime.json"),
      JSON.stringify({
        versionsConfigSnapshot: {
          curVersion: "9.9.33-51728",
        },
      }),
      "utf8",
    );

    const mock = createMockElectron();
    try {
      const handle = startLiveLauncher({
        profileOverride: profileDir,
        resourcesPath,
        mode: "gui",
        securityProfile: "safe",
        chainToQQ: false,
        electronModule: mock.electronModule,
        process: { execPath: "C:/QQ/QQ.exe", argv: ["QQ.exe"], processType: "browser" },
      });
      const readyState = await handle.ready;
      assert.equal(readyState.runtime.versionsConfigSnapshot?.curVersion, "9.9.34-52000");
      assert.equal(readyState.runtime.versionsConfigSnapshot?.readyVersion, "9.9.35-53000");

      await handle.dispose();
      const bootLog = readFileSync(join(profileDir, "logs", "y7nt-boot.log"), "utf8");
      assert.match(bootLog, /\[updater-watch\].*9\.9\.33-51728.*9\.9\.34-52000/);
      assert.match(bootLog, /\[updater-watch\].*9\.9\.35-53000/);
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("runs scheduleDailyCheck in safe GUI mode with initialDelayMs: 15_000 and disposes it on shutdown", async () => {
    const profileDir = makeTempDir("y7nt-w2-daily-");
    const mock = createMockElectron();
    let capturedOpts;
    let disposedCount = 0;
    const reqStub = (id) => {
      if (id === "@y7nt/plugin-market") {
        return {
          createMarketService() {
            return {
              list: async () => ({ ok: true, entries: [] }),
              refresh: async () => ({ ok: true, entries: [] }),
              install: async () => ({ ok: false }),
              checkUpdates: async () => ({ checked: true, updates: [] }),
              getSettings: () => ({ autoCheckUpdates: true }),
              setSettings: (p) => p,
              scheduleDailyCheck(opts) {
                capturedOpts = opts;
                return () => {
                  disposedCount += 1;
                };
              },
            };
          },
        };
      }
      return require(id);
    };
    reqStub.resolve = (id) => require.resolve(id);
    reqStub.cache = require.cache;

    try {
      const handle = startLiveLauncher({
        profileOverride: profileDir,
        mode: "gui",
        securityProfile: "safe",
        chainToQQ: false,
        requireFn: reqStub,
        electronModule: mock.electronModule,
        process: { execPath: "C:/QQ/QQ.exe", argv: ["QQ.exe"], processType: "browser" },
      });
      await handle.ready;
      assert.ok(capturedOpts, "scheduleDailyCheck must run in safe GUI mode");
      assert.equal(capturedOpts.initialDelayMs, 15_000);
      assert.equal(typeof capturedOpts.onError, "function");
      assert.equal(disposedCount, 0);

      await handle.dispose();
      assert.equal(disposedCount, 1, "scheduleDailyCheck disposer must be invoked on dispose");
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("exposes sanitized settingsPages in y7nt:settings:getState and strips unsafe URL/HTML icons", async () => {
    const profileDir = makeTempDir("y7nt-w2-pages-");
    const mock = createMockElectron();
    try {
      const handle = startLiveLauncher({
        profileOverride: profileDir,
        mode: "gui",
        securityProfile: "safe",
        chainToQQ: false,
        electronModule: mock.electronModule,
        process: { execPath: "C:/QQ/QQ.exe", argv: ["QQ.exe"], processType: "browser" },
      });
      await handle.ready;

      handle.host.electron.registerSettingsPage({
        id: "demo.safe",
        title: "Demo Safe",
        order: 2,
        icon: "gear",
        pageUrl: "local:///plugins/demo/settings.html",
        fields: [{ key: "enabled", type: "boolean", default: true }],
      });
      handle.host.electron.registerSettingsPage({
        id: "demo.unsafe",
        title: "Demo Unsafe",
        order: 1,
        icon: "<svg onload=alert(1)></svg>",
        pageUrl: "javascript:alert(1)",
        fields: [{ key: "label", type: "string", default: "ok" }],
      });

      const getState = mock.ipcHandlers.get("y7nt:settings:getState");
      const state = await getState({});
      assert.equal(state.settingsPages.length, 2);
      assert.equal(state.settingsPages[0].id, "demo.unsafe");
      assert.equal(state.settingsPages[0].pluginId, "demo.unsafe");
      assert.equal(state.settingsPages[0].icon, undefined);
      assert.equal(state.settingsPages[0].pageUrl, undefined);
      assert.equal(state.settingsPages[1].id, "demo.safe");
      assert.equal(state.settingsPages[1].icon, "gear");
      assert.equal(state.settingsPages[1].pageUrl, "local:///plugins/demo/settings.html");

      // Direct sanitizer check drops data:/file:/__proto__
      const sanitized = sanitizeSettingsPages([
        { id: "__proto__", title: "bad" },
        { id: "p1", title: "P1", icon: "data:text/html,<script>", pageUrl: "file:///etc/passwd" },
      ]);
      assert.equal(sanitized.length, 1);
      assert.equal(sanitized[0].icon, undefined);
      assert.equal(sanitized[0].pageUrl, undefined);

      await handle.dispose();
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("revokes permissions on deleteData=true, supports deleteGrant(), and hot-disables active vNext plugin", async () => {
    const profileDir = makeTempDir("y7nt-w2-del-");
    const mock = createMockElectron();
    try {
      const pluginsDir = join(profileDir, "plugins");
      writeVNextPlugin(pluginsDir, "elev-del", {
        permissions: ["fs:write"],
      });
      const profile = resolveProfile({ overrideRoot: profileDir });
      const pm = createPermissionManager(profile);
      pm.grant("elev-del", ["fs:write"], "1.0.0");
      assert.equal(pm.getGrant("elev-del")?.granted.length, 1);

      const handle = startLiveLauncher({
        profileOverride: profileDir,
        mode: "gui",
        securityProfile: "safe",
        chainToQQ: false,
        electronModule: mock.electronModule,
        process: { execPath: "C:/QQ/QQ.exe", argv: ["QQ.exe"], processType: "browser" },
      });
      await handle.ready;
      assert.ok(handle.loadedVNextPlugins.includes("elev-del"));

      const togglePlugin = mock.ipcHandlers.get("y7nt:settings:togglePlugin");
      const togRes = await togglePlugin({}, "elev-del", false);
      assert.equal(togRes.ok, true);
      assert.equal(handle.host.runtime.plugins.getStatus("elev-del")?.state, "disabled");
      assert.equal(handle.loadedVNextPlugins.includes("elev-del"), false);

      const deletePlugin = mock.ipcHandlers.get("y7nt:settings:deletePlugin");
      const delRes = await deletePlugin({}, "elev-del", true);
      assert.equal(delRes.ok, true);
      assert.equal(delRes.deleteData, true);

      pm.reload();
      assert.equal(pm.getGrant("elev-del"), undefined);

      // deleteGrant removes entry completely
      pm.grant("grant-del-test", ["fs:write"], "1.0.0");
      assert.equal(pm.deleteGrant("grant-del-test"), true);
      assert.equal(pm.getGrant("grant-del-test"), undefined);
      assert.equal(pm.deleteGrant("grant-del-test"), false);

      // parseDeleteFlags honors revokePermissions option
      const parsed = parseDeleteFlags({ deleteSelf: true, deleteData: false, revokePermissions: true });
      assert.equal(parsed.deleteSelf, true);
      assert.equal(parsed.deleteData, false);
      assert.equal(parsed.revokePermissions, true);

      // Deferred executePendingPluginDeletions revokes permissions
      const revokedSlugs = [];
      const llConfigPath = join(profileDir, "data", "LiteLoader", "config.json");
      mkdirSync(join(profileDir, "data", "LiteLoader"), { recursive: true });
      executePendingPluginDeletions({
        llConfigPath,
        llConfig: {
          enable_plugins: true,
          disabled_plugins: [],
          deleting_plugins: {
            "deferred-one": {
              plugin_path: join(pluginsDir, "deferred-one"),
              data_path: join(profileDir, "data", "deferred-one"),
              delete_self: true,
              delete_data: true,
            },
          },
        },
        pluginsDir,
        dataDir: join(profileDir, "data"),
        logBoot: () => {},
        onRevokePermissions: (slug) => revokedSlugs.push(slug),
      });
      assert.deepEqual(revokedSlugs, ["deferred-one"]);

      await handle.dispose();
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("getInstalledPlugins reads live vnextById rather than static boot discovery", async () => {
    const profileDir = makeTempDir("y7nt-w2-liveinst-");
    const mock = createMockElectron();
    let getInstalledRef;
    const reqStub = (id) => {
      if (id === "@y7nt/plugin-market") {
        return {
          createMarketService(opts) {
            getInstalledRef = opts.getInstalledPlugins;
            return {
              list: async () => ({ ok: true, entries: [] }),
              refresh: async () => ({ ok: true, entries: [] }),
              install: async (pluginId) => ({
                ok: true,
                id: pluginId,
                installDir: join(profileDir, "plugins", pluginId),
                source: "official",
              }),
              checkUpdates: async () => ({ checked: true, updates: [] }),
              getSettings: () => ({ autoCheckUpdates: false }),
              setSettings: (p) => p,
            };
          },
        };
      }
      return require(id);
    };
    reqStub.resolve = (id) => require.resolve(id);
    reqStub.cache = require.cache;

    try {
      const handle = startLiveLauncher({
        profileOverride: profileDir,
        mode: "gui",
        securityProfile: "safe",
        chainToQQ: false,
        requireFn: reqStub,
        electronModule: mock.electronModule,
        process: { execPath: "C:/QQ/QQ.exe", argv: ["QQ.exe"], processType: "browser" },
      });
      await handle.ready;

      // Write a brand-new vNext plugin after boot and install via market IPC
      writeVNextPlugin(join(profileDir, "plugins"), "newly-added", { version: "2.3.4" });
      const marketInstall = mock.ipcHandlers.get("y7nt:market:install");
      const res = await marketInstall({}, "newly-added");
      assert.equal(res.ok, true);

      const installed = getInstalledRef();
      const found = installed.find((p) => p.id === "newly-added");
      assert.ok(found, "getInstalledPlugins must include newly installed vNext plugin");
      assert.equal(found.version, "2.3.4");

      await handle.dispose();
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

describe("w2-runtime/runtime-state, mountMilkyPlugin, and preload-bundle", () => {
  it("prevents stale in-flight async writes from overwriting newer sync writes", async () => {
    const dir = makeTempDir("y7nt-w2-race-");
    const runtimePath = join(dir, "y7nt-runtime.json");
    try {
      let attached = false;
      const ctrl = createRuntimeStateController({
        runtimePath,
        getNative: () => ({
          isEngineAttached: attached,
          isSessionAttached: attached,
        }),
        log: () => {},
      });

      const base = {
        pid: process.pid,
        startedAt: "2026-12-31T00:00:00.000Z",
        mode: "gui",
        securityProfile: "safe",
        profile: dir,
        router: { url: "", port: 0, token: "" },
        loadedCompatPlugins: [],
        loadedVNextPlugins: [],
        skippedPlugins: [],
        kernelGrantsActive: false,
      };

      ctrl.writeSnapshot({ ...base, loadedVNextPlugins: ["v1"] });
      // Trigger async write with stale v1 snapshot
      ctrl.markWrapperLoaded();
      // Immediately overwrite synchronously with newer v2 snapshot
      attached = true;
      ctrl.writeSnapshot({ ...base, loadedVNextPlugins: ["v2"] });
      await ctrl.flush();

      await waitFor(() => existsSync(runtimePath), { label: "runtimePath exists" });
      const finalDoc = JSON.parse(readFileSync(runtimePath, "utf8"));
      assert.deepEqual(finalDoc.loadedVNextPlugins, ["v2"]);
      assert.equal(finalDoc.sessionAttached, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("mountMilkyPlugin calls loadPlugin('bot-milky') instead of loadAll()", async () => {
    let loadAllCalled = 0;
    const loadedIds = [];
    const reqStub = (id) => {
      if (id === "@y7nt/bot-milky" || id.endsWith("bot-milky/dist/index.cjs")) {
        return {
          MILKY_PROTOCOL_VERSION: "1.3.0",
          activate: async () => {},
        };
      }
      return require(id);
    };
    const status = { loaded: false, version: "1.3.0", actionsCount: 0 };
    const ok = await mountMilkyPlugin({
      runtime: {
        plugins: {
          registerPlugin() {},
          async loadPlugin(pluginId) {
            loadedIds.push(pluginId);
          },
          getStatus(pluginId) {
            return { state: pluginId === "bot-milky" ? "active" : "discovered" };
          },
          async loadAll() {
            loadAllCalled += 1;
            return { loaded: ["bot-milky"] };
          },
        },
      },
      reqFn: reqStub,
      status,
      logBoot: () => {},
    });
    assert.equal(ok, true);
    assert.equal(loadAllCalled, 0);
    assert.deepEqual(loadedIds, ["bot-milky"]);
  });

  it("escapes <, U+2028, and U+2029 in preload-bundle and keeps empty lazy preload < 15 KB", () => {
    const emptyLazy = buildLivePreloadBundleCode({
      liteLoaderData: {
        versions: { qqnt: "9.9.33", liteloader: "4.0.0-y7nt-compat", node: "22.0.0", chrome: "130.0.0", electron: "40.0.0", y7nt: "1.0.0" },
        os: { platform: "win32" },
        package: {
          liteloader: { name: "LiteLoaderQQNT", version: "4.0.0-y7nt-compat" },
          qqnt: { version: "9.9.33" },
        },
        path: { root: "/r", profile: "/p", data: "/d", plugins: "/pl" },
        plugins: {},
      },
      mode: "gui",
      plugins: [],
      installVueHelper: false,
      settingsUiUrl: "y7nt://internal/settings-ui.js",
    });
    const emptyBytes = Buffer.byteLength(emptyLazy, "utf8");
    assert.ok(emptyBytes < 15 * 1024, `expected empty lazy preload < 15 KB, got ${emptyBytes} B`);
    new vm.Script(emptyLazy);

    const tricky = buildLivePreloadBundleCode({
      liteLoaderData: {
        versions: { qqnt: "9.9.33", liteloader: "4.0.0-y7nt-compat", node: "22.0.0", chrome: "130.0.0", electron: "40.0.0", y7nt: "1.0.0" },
        os: { platform: "win32" },
        package: {
          liteloader: { name: "LiteLoaderQQNT", version: "4.0.0-y7nt-compat" },
          qqnt: { version: "9.9.33" },
        },
        path: { root: "/r", profile: "/p", data: "/d", plugins: "/pl" },
        plugins: {},
      },
      mode: "gui",
      plugins: [
        {
          slug: "tricky-plugin",
          name: "A</script>\u2028B\u2029C",
          rendererUrl: "local:///plugins/tricky-plugin/renderer.js",
        },
      ],
      installVueHelper: false,
      settingsUiUrl: "y7nt://internal/settings-ui.js",
    });
    assert.equal(tricky.includes("</script>"), false, "must escape < in script JSON");
    assert.equal(tricky.includes("\u2028"), false, "must escape U+2028");
    assert.equal(tricky.includes("\u2029"), false, "must escape U+2029");
    assert.ok(tricky.includes("\\u003c/script>"));
    assert.ok(tricky.includes("\\u2028"));
    assert.ok(tricky.includes("\\u2029"));
    assert.ok(tricky.includes("_EJ("), "bundle must use _EJ helper in _LM/_IB/_INJ");
    new vm.Script(tricky);
  });
});

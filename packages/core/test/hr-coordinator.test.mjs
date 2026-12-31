import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createRequire } from "node:module";

const req = createRequire(import.meta.url);
globalThis[Symbol.for("y7nt.launcher.testing")] = true;

const {
  startLiveLauncher,
  createHotReloadCoordinator,
  buildRelaunchCommand,
  diffEntryHashes,
  computePluginEntryHashes,
  isHostIpcSenderAllowed,
} = req("../dist/launcher.cjs");

const { createPermissionManager } = req("../dist/index.cjs");

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makeProfileDirs(root) {
  const profile = {
    root,
    plugins: join(root, "plugins"),
    data: join(root, "data"),
    configs: join(root, "configs"),
    cache: join(root, "cache"),
    logs: join(root, "logs"),
  };
  for (const dir of Object.values(profile)) {
    mkdirSync(dir, { recursive: true });
  }
  return profile;
}

function writeVNextPlugin(dir, manifest, files = {}) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
}

function createFakeElectronMock() {
  const ipcHandlers = new Map();
  const clipboardWrites = [];
  const rawElectron = {
    ipcMain: {
      handle(channel, fn) {
        ipcHandlers.set(channel, fn);
      },
      removeHandler(channel) {
        ipcHandlers.delete(channel);
      },
      on() {},
      removeListener() {},
    },
    clipboard: {
      writeText(text) {
        clipboardWrites.push(String(text));
      },
    },
    app: {
      isReady: () => true,
      whenReady: async () => {},
      on() {},
      removeListener() {},
      commandLine: {
        getSwitchValue: () => "",
        appendSwitch() {},
      },
    },
    protocol: {
      registerSchemesAsPrivileged() {},
      handle() {},
      isProtocolRegistered: () => false,
    },
    shell: {
      openExternal: async () => {},
      openPath: async () => "",
    },
  };
  return { rawElectron, ipcHandlers, clipboardWrites };
}

function createFakePluginManager(initialState = new Map()) {
  const states = new Map(initialState);
  const calls = [];
  let discoverCount = 0;
  let clearCacheDirs = [];
  let removedIds = [];
  return {
    calls,
    clearCacheDirs,
    removedIds,
    get discoverCount() {
      return discoverCount;
    },
    setState(id, state, error) {
      states.set(id, { id, state, error });
    },
    discover() {
      discoverCount += 1;
      calls.push("discover");
      return { discovered: [...states.keys()] };
    },
    getDependencyGraph() {
      const order = [...states.keys()].map((id) => ({ id }));
      const dependents = new Map();
      return { ok: true, order, dependencies: new Map(), dependents, cycles: [], missing: [] };
    },
    getStatus(id) {
      return states.get(id);
    },
    list() {
      return [...states.values()];
    },
    async loadPlugin(id) {
      calls.push(`loadPlugin:${id}`);
      states.set(id, { id, state: "active" });
    },
    async unloadPlugin(id) {
      calls.push(`unloadPlugin:${id}`);
      states.set(id, { id, state: "discovered" });
    },
    async enablePlugin(id) {
      calls.push(`enablePlugin:${id}`);
      states.set(id, { id, state: "active" });
      return { enabled: id, restored: [] };
    },
    async disablePlugin(id) {
      calls.push(`disablePlugin:${id}`);
      states.set(id, { id, state: "disabled" });
      return { disabled: id, suspended: [] };
    },
    async reloadPlugin(id, opts) {
      calls.push(`reloadPlugin:${id}:auto=${Boolean(opts?.autoReload)}`);
      states.set(id, { id, state: "active" });
      return { reloaded: id, restoredDependents: [], state: "active" };
    },
    async restoreSuspendedDependents() {
      return [];
    },
    clearPluginRequireCache(dir) {
      clearCacheDirs.push(dir);
      calls.push(`clearCache:${dir}`);
      return 2;
    },
    removePlugin(id) {
      removedIds.push(id);
      states.delete(id);
      calls.push(`removePlugin:${id}`);
      return true;
    },
  };
}

describe("launcher/hot-reload-coordinator", () => {
  it("diffs main/renderer/preload SHA-256 hashes accurately and skips renderer reload on main-only change", async () => {
    const root = makeTempDir("y7nt-hr-diff-");
    try {
      const profile = makeProfileDirs(root);
      const pluginDir = join(profile.plugins, "sample-gui");
      const manifest = {
        manifestVersion: 2,
        id: "sample-gui",
        name: "Sample GUI",
        version: "1.0.0",
        engines: { y7nt: ">=0.1.0" },
        mode: ["gui"],
        platforms: ["win32", "linux", "darwin"],
        entry: {
          main: "./main.cjs",
          renderer: "./renderer.mjs",
        },
      };
      writeVNextPlugin(pluginDir, manifest, {
        "main.cjs": "module.exports = { activate() {} };\n",
        "renderer.mjs": "export function activate() { return () => {}; }\n",
      });

      const vnextById = new Map([["sample-gui", { manifest, pluginDir }]]);
      const loadedVNextPlugins = ["sample-gui"];
      const disabled = new Set();
      const events = [];
      let coordinator;
      const win = {
        id: 1,
        isDestroyed: () => false,
        webContents: {
          id: 1,
          isDestroyed: () => false,
          getURL: () => "local://root/index.html",
          send(channel, payload) {
            events.push({ channel, payload });
            if (channel === "y7nt:vnext:renderer-lifecycle") {
              setImmediate(() =>
                coordinator.handleRendererAck({
                  ok: true,
                  pluginId: payload.pluginId,
                  epoch: payload.epoch,
                  windowId: 1,
                }),
              );
            }
          },
        },
      };
      const fakePlugins = createFakePluginManager(
        new Map([["sample-gui", { id: "sample-gui", state: "active" }]]),
      );
      const permissionManager = createPermissionManager(profile);
      coordinator = createHotReloadCoordinator({
        profile,
        mode: "gui",
        hostVersion: "1.0.0",
        platform: "win32",
        isSafeMode: () => true,
        isKernelActivated: () => false,
        vnextById,
        loadedVNextPlugins,
        permissionManager,
        plugins: fakePlugins,
        getWindows: () => [win],
        getDisabledSlugs: () => disabled,
        setPluginDisabled: () => true,
        rendererAckTimeoutMs: 500,
      });

      const initialRenderer = coordinator.registerInitialRenderer("sample-gui", manifest, pluginDir);
      assert.ok(initialRenderer?.url.startsWith("y7nt://plugins/sample-gui/renderer.mjs?hmr="));
      const initialEpoch = initialRenderer.epoch;

      // 1. Main-only change -> reload main ONLY, ZERO renderer unload/reload events!
      writeFileSync(join(pluginDir, "main.cjs"), "module.exports = { activate() { return 2; } };\n", "utf8");
      const mainOnlyRes = await coordinator.reloadPlugin("sample-gui", { autoReload: true });
      assert.equal(mainOnlyRes.ok, true);
      assert.equal(mainOnlyRes.mainReloaded, true);
      assert.equal(mainOnlyRes.rendererReloaded, false);
      assert.equal(mainOnlyRes.restartRequired, false);
      assert.equal(events.length, 0);

      // 2. Renderer change (including downgrade content) -> increments epoch & emits ?hmr=<epoch>
      writeFileSync(join(pluginDir, "renderer.mjs"), "export function activate() { /* v0 downgrade */ }\n", "utf8");
      const rendererRes = await coordinator.reloadPlugin("sample-gui", { autoReload: true });
      assert.equal(rendererRes.ok, true);
      assert.equal(rendererRes.rendererReloaded, true);
      assert.equal(rendererRes.mainReloaded, false);
      assert.ok(rendererRes.epoch > initialEpoch);
      const reloadEvt = events.find((e) => e.payload.action === "reload");
      assert.ok(reloadEvt);
      assert.equal(
        reloadEvt.payload.url,
        `y7nt://plugins/sample-gui/renderer.mjs?hmr=${rendererRes.epoch}`,
      );

      // 3. Preload added -> returns preload_changed
      const withPreload = {
        ...manifest,
        entry: { ...manifest.entry, preload: "./preload.cjs" },
      };
      writeVNextPlugin(pluginDir, withPreload, {
        "preload.cjs": "module.exports = {};\n",
      });
      const preloadRes = await coordinator.reloadPlugin("sample-gui");
      assert.equal(preloadRes.ok, true);
      assert.equal(preloadRes.restartRequired, true);
      assert.equal(preloadRes.restartReason, "preload_changed");

      // 4. Preload modified -> returns preload_changed
      writeFileSync(join(pluginDir, "preload.cjs"), "module.exports = { v: 2 };\n", "utf8");
      const preloadModRes = await coordinator.reloadPlugin("sample-gui");
      assert.equal(preloadModRes.ok, true);
      assert.equal(preloadModRes.restartRequired, true);
      assert.equal(preloadModRes.restartReason, "preload_changed");

      // Direct hash diff check (kept pure)
      const h1 = computePluginEntryHashes(manifest, pluginDir);
      const h2 = computePluginEntryHashes(withPreload, pluginDir);
      const diff = diffEntryHashes(h1, h2);
      assert.equal(diff.preloadChanged, true);
      assert.equal(diff.anyChanged, true);
      const diffRemoved = diffEntryHashes(h2, h1);
      assert.equal(diffRemoved.preloadChanged, true);

      // 5. Preload removed (migrating v0.1.0 -> v1.1.0 zero-preload) -> hot-reloads live
      const zeroPreloadV110 = {
        ...manifest,
        version: "1.1.0",
        entry: { main: "./main.cjs", renderer: "./renderer.mjs" },
      };
      writeVNextPlugin(pluginDir, zeroPreloadV110, {
        "main.cjs": "module.exports = { activate() { return 110; } };\n",
        "renderer.mjs": "export function activate() { return () => 'v110'; }\n",
      });
      const removePreloadRes = await coordinator.reloadPlugin("sample-gui");
      assert.equal(removePreloadRes.ok, true);
      assert.equal(removePreloadRes.restartRequired, false);
      assert.equal(removePreloadRes.restartReason, undefined);
      assert.equal(removePreloadRes.reloaded, true);

      // 6. onAfterSwap preload removed -> hot-reloads live (restartRequired: false)
      const swapHooks = coordinator.createSwapHooks("sample-gui");
      writeVNextPlugin(pluginDir, withPreload, { "preload.cjs": "module.exports = { v: 3 };\n" });
      await swapHooks.onBeforeSwap(pluginDir, { id: "sample-gui", version: "0.1.0" });
      const swapAddRes = await swapHooks.onAfterSwap(pluginDir, { id: "sample-gui", version: "0.1.0" });
      assert.equal(swapAddRes.ok, true);
      assert.equal(swapAddRes.restartRequired, true);
      assert.equal(swapAddRes.restartReason, "preload_changed");

      await swapHooks.onBeforeSwap(pluginDir, { id: "sample-gui", version: "1.1.0" });
      writeVNextPlugin(pluginDir, zeroPreloadV110, {
        "main.cjs": "module.exports = { activate() { return 111; } };\n",
        "renderer.mjs": "export function activate() { return () => 'v111'; }\n",
      });
      const swapRemoveRes = await swapHooks.onAfterSwap(pluginDir, { id: "sample-gui", version: "1.1.0" });
      assert.equal(swapRemoveRes.ok, true);
      assert.equal(swapRemoveRes.restartRequired, false);
      assert.equal(swapRemoveRes.restartReason, undefined);
      assert.equal(swapRemoveRes.reloaded, true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("enforces swapping barrier in getRendererManifest(), executes onBeforeSwap/onAfterSwap, and handles onRollback", async () => {
    const root = makeTempDir("y7nt-hr-swap-");
    try {
      const profile = makeProfileDirs(root);
      const pluginDir = join(profile.plugins, "swap-me");
      const stagingDir = join(profile.plugins, ".staging-swap-me");
      const manifestV1 = {
        manifestVersion: 2,
        id: "swap-me",
        name: "Swap Me",
        version: "1.0.0",
        engines: { y7nt: ">=0.1.0" },
        mode: ["gui"],
        platforms: ["win32", "linux", "darwin"],
        entry: { main: "./main.cjs", renderer: "./renderer.mjs" },
      };
      const manifestV2 = { ...manifestV1, version: "2.0.0" };
      writeVNextPlugin(pluginDir, manifestV1, {
        "main.cjs": "module.exports = { v: 1 };\n",
        "renderer.mjs": "export const v = 1;\n",
      });
      writeVNextPlugin(stagingDir, manifestV2, {
        "main.cjs": "module.exports = { v: 2 };\n",
        "renderer.mjs": "export const v = 2;\n",
      });

      const vnextById = new Map([["swap-me", { manifest: manifestV1, pluginDir }]]);
      const loadedVNextPlugins = ["swap-me"];
      const cacheEvictions = [];
      const wsCloses = [];
      const events = [];
      let coordinator;
      const win = {
        id: 2,
        isDestroyed: () => false,
        webContents: {
          id: 2,
          isDestroyed: () => false,
          getURL: () => "local://root/main.html",
          send(channel, payload) {
            events.push({ channel, payload });
            setImmediate(() =>
              coordinator.handleRendererAck({
                ok: true,
                pluginId: payload.pluginId,
                epoch: payload.epoch,
                windowId: 2,
              }),
            );
          },
        },
      };
      const fakePlugins = createFakePluginManager(
        new Map([["swap-me", { id: "swap-me", state: "active" }]]),
      );
      coordinator = createHotReloadCoordinator({
        profile,
        mode: "gui",
        hostVersion: "1.0.0",
        platform: "win32",
        isSafeMode: () => true,
        isKernelActivated: () => false,
        vnextById,
        loadedVNextPlugins,
        permissionManager: createPermissionManager(profile),
        plugins: fakePlugins,
        router: {
          closePluginConnections(id, opts) {
            wsCloses.push({ id, opts });
            return 1;
          },
        },
        getWindows: () => [win],
        getDisabledSlugs: () => new Set(),
        setPluginDisabled: () => true,
        clearSafeAssetCache: (p) => cacheEvictions.push(`safe:${p}`),
        clearLocalProtocolCache: (p) => cacheEvictions.push(`local:${p}`),
        rendererAckTimeoutMs: 500,
      });
      coordinator.registerInitialRenderer("swap-me", manifestV1, pluginDir);
      assert.equal(coordinator.getRendererManifest().length, 1);

      // Happy path swap
      const hooks = coordinator.createSwapHooks("swap-me");
      await hooks.onBeforeSwap(stagingDir, { id: "swap-me", version: "2.0.0" });
      assert.equal(coordinator.isSwapping("swap-me"), true);
      assert.equal(coordinator.getRendererManifest().length, 0);
      assert.ok(wsCloses.some((c) => c.id === "swap-me" && c.opts?.code === 1012));

      // Simulate installer swapping directory to v2
      writeVNextPlugin(pluginDir, manifestV2, {
        "main.cjs": "module.exports = { v: 2 };\n",
        "renderer.mjs": "export const v = 2;\n",
      });
      const afterRes = await hooks.onAfterSwap(pluginDir, { id: "swap-me", version: "2.0.0" });
      assert.equal(afterRes.ok, true);
      assert.equal(afterRes.reloaded, true);
      assert.equal(afterRes.restartRequired, false);
      assert.equal(coordinator.isSwapping("swap-me"), false);
      assert.equal(coordinator.getRendererManifest().length, 1);
      assert.ok(cacheEvictions.length >= 2);
      assert.equal(vnextById.get("swap-me").manifest.version, "2.0.0");

      // Rollback path restores v1 and returns honest reload_failed
      await hooks.onBeforeSwap(stagingDir, { id: "swap-me", version: "2.0.0" });
      assert.equal(coordinator.isSwapping("swap-me"), true);
      writeVNextPlugin(pluginDir, manifestV1, {
        "main.cjs": "module.exports = { v: 1 };\n",
        "renderer.mjs": "export const v = 1;\n",
      });
      const rbRes = await hooks.onRollback(pluginDir, { id: "swap-me", version: "2.0.0" }, new Error("boom"));
      assert.equal(rbRes.ok, false);
      assert.equal(rbRes.restartRequired, true);
      assert.equal(rbRes.restartReason, "reload_failed");
      assert.equal(coordinator.isSwapping("swap-me"), false);
      assert.equal(vnextById.get("swap-me").manifest.version, "1.0.0");
      assert.equal(coordinator.getRendererManifest().length, 1);
      assert.equal(fakePlugins.getStatus("swap-me")?.state, "active");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("unloads old plugin and returns pendingReapproval without activating new code on permission escalation", async () => {
    const root = makeTempDir("y7nt-hr-perm-");
    try {
      const profile = makeProfileDirs(root);
      const pluginDir = join(profile.plugins, "escalate-me");
      const manifestV1 = {
        manifestVersion: 2,
        id: "escalate-me",
        name: "Escalate Me",
        version: "1.0.0",
        engines: { y7nt: ">=0.1.0" },
        mode: ["gui"],
        platforms: ["win32", "linux", "darwin"],
        permissions: ["fs:plugin-data"],
        entry: { main: "./main.cjs" },
      };
      const manifestV2 = {
        ...manifestV1,
        version: "2.0.0",
        permissions: ["fs:plugin-data", "network:external"],
      };
      writeVNextPlugin(pluginDir, manifestV1, { "main.cjs": "module.exports = {};\n" });

      const permissionManager = createPermissionManager(profile);
      permissionManager.grant("escalate-me", ["fs:plugin-data"], "1.0.0");

      const fakePlugins = createFakePluginManager(
        new Map([["escalate-me", { id: "escalate-me", state: "active" }]]),
      );
      const vnextById = new Map([["escalate-me", { manifest: manifestV1, pluginDir }]]);
      const loadedVNextPlugins = ["escalate-me"];
      const coordinator = createHotReloadCoordinator({
        profile,
        mode: "gui",
        hostVersion: "1.0.0",
        platform: "win32",
        isSafeMode: () => true,
        isKernelActivated: () => false,
        vnextById,
        loadedVNextPlugins,
        permissionManager,
        plugins: fakePlugins,
        getDisabledSlugs: () => new Set(),
        setPluginDisabled: () => true,
      });

      const hooks = coordinator.createSwapHooks("escalate-me");
      writeVNextPlugin(pluginDir, manifestV2, { "main.cjs": "module.exports = { escalated: true };\n" });
      await hooks.onBeforeSwap(pluginDir, { id: "escalate-me", version: "2.0.0" });
      const res = await hooks.onAfterSwap(pluginDir, { id: "escalate-me", version: "2.0.0" });

      assert.equal(res.ok, true);
      assert.equal(res.reloaded, false);
      assert.equal(res.pendingReapproval, true);
      assert.equal(res.restartRequired, false);
      assert.equal(loadedVNextPlugins.includes("escalate-me"), false);
      assert.equal(fakePlugins.calls.includes("loadPlugin:escalate-me"), false);
      assert.equal(coordinator.isSwapping("escalate-me"), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("returns tier2_first_activation when safe mode first enables a kernel plugin and deletes grant on uninstall", async () => {
    const root = makeTempDir("y7nt-hr-tier2-");
    try {
      const profile = makeProfileDirs(root);
      const pluginDir = join(profile.plugins, "kernel-plugin");
      const manifest = {
        manifestVersion: 2,
        id: "kernel-plugin",
        name: "Kernel Plugin",
        version: "1.0.0",
        engines: { y7nt: ">=0.1.0" },
        mode: ["gui"],
        platforms: ["win32", "linux", "darwin"],
        permissions: ["native:read"],
        entry: { main: "./main.cjs" },
      };
      writeVNextPlugin(pluginDir, manifest, { "main.cjs": "module.exports = {};\n" });

      const permissionManager = createPermissionManager(profile);
      permissionManager.grant("kernel-plugin", ["native:read"], "1.0.0");

      const vnextById = new Map([["kernel-plugin", { manifest, pluginDir }]]);
      const fakePlugins = createFakePluginManager(
        new Map([["kernel-plugin", { id: "kernel-plugin", state: "disabled" }]]),
      );
      const coordinator = createHotReloadCoordinator({
        profile,
        mode: "gui",
        hostVersion: "1.0.0",
        platform: "win32",
        isSafeMode: () => true,
        isKernelActivated: () => false,
        vnextById,
        loadedVNextPlugins: [],
        permissionManager,
        plugins: fakePlugins,
        getDisabledSlugs: () => new Set(),
        setPluginDisabled: () => true,
      });

      const toggleRes = await coordinator.togglePlugin("kernel-plugin", true);
      assert.equal(toggleRes.ok, true);
      assert.equal(toggleRes.restartRequired, true);
      assert.equal(toggleRes.restartReason, "tier2_first_activation");

      const delRes = await coordinator.deletePlugin("kernel-plugin", {
        deleteSelf: true,
        deleteData: false,
        revokePermissions: true,
      });
      assert.equal(delRes.ok, true);
      assert.equal(delRes.deletedNow, true);
      assert.equal(delRes.restartRequired, false);
      assert.equal(existsSync(pluginDir), false);
      assert.equal(vnextById.has("kernel-plugin"), false);
      assert.equal(permissionManager.getGrant("kernel-plugin"), undefined);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("buildRelaunchCommand() builds safe cross-platform specs stripping mojo handle and preserving Y7NT_PROFILE & APPIMAGE", () => {
    const winSpec = buildRelaunchCommand({
      platform: "win32",
      execPath: "C:\\Program Files\\QQ\\QQ.exe",
      argv: ["--enable-logging", "--mojo-platform-channel-handle=1234", "--mojo-platform-channel-handle", "5678", "--flag"],
      env: { Y7NT_PROFILE: "C:\\Users\\me\\.y7nt" },
      pid: 4242,
    });
    assert.equal(winSpec.command, "powershell.exe");
    assert.equal(winSpec.windowsHide, true);
    assert.equal(winSpec.detached, true);
    assert.equal(winSpec.env.Y7NT_PROFILE, "C:\\Users\\me\\.y7nt");
    assert.equal(winSpec.env.Y7NT_RELAUNCH_SETTLE_MS, "600");
    assert.equal(winSpec.env.Y7NT_RELAUNCH_ARGS_JSON, JSON.stringify(["--enable-logging", "--flag"]));

    const macSpec = buildRelaunchCommand({
      platform: "darwin",
      execPath: "/Applications/QQ.app/Contents/MacOS/QQ",
      argv: ["--mojo-platform-channel-handle=99", "--hello"],
      env: { Y7NT_PROFILE: "/tmp/y7nt-mac" },
      pid: 1001,
    });
    assert.equal(macSpec.command, "/bin/sh");
    assert.ok(macSpec.args.includes("-a"));
    assert.ok(macSpec.args.includes("/Applications/QQ.app"));
    assert.equal(macSpec.env.Y7NT_PROFILE, "/tmp/y7nt-mac");

    const linuxSpec = buildRelaunchCommand({
      platform: "linux",
      execPath: "/tmp/.mount_QQ123/qq",
      argv: ["--mojo-platform-channel-handle=77", "--no-sandbox"],
      env: { Y7NT_PROFILE: "/tmp/y7nt-linux", APPIMAGE: "/home/me/QQ.AppImage" },
      pid: 2002,
    });
    assert.equal(linuxSpec.command, "/bin/sh");
    assert.equal(linuxSpec.env.Y7NT_RELAUNCH_EXE, "/home/me/QQ.AppImage");
    assert.equal(linuxSpec.args.includes("--mojo-platform-channel-handle=77"), false);
    assert.ok(linuxSpec.args.includes("/home/me/QQ.AppImage"));
    assert.ok(linuxSpec.args.includes("--no-sandbox"));
  });

  it("sender guard permits local/y7nt/app/file/headless and rejects remote/unsafe origins", () => {
    assert.equal(isHostIpcSenderAllowed({}), true);
    assert.equal(isHostIpcSenderAllowed({ senderFrame: { url: "local://root/settings.html" } }), true);
    assert.equal(isHostIpcSenderAllowed({ senderFrame: { url: "y7nt://internal/settings.html" } }), true);
    assert.equal(isHostIpcSenderAllowed({ senderFrame: { url: "app://./renderer/index.html#/setting" } }), true);
    assert.equal(isHostIpcSenderAllowed({ senderFrame: { url: "appimg://thumb/abc.png" } }), true);
    assert.equal(isHostIpcSenderAllowed({ senderFrame: { url: "application://./main.html" } }), true);
    assert.equal(isHostIpcSenderAllowed({ senderFrame: { url: "qqnt://renderer/index.html" } }), true);
    assert.equal(isHostIpcSenderAllowed({ senderFrame: { url: "file:///app/index.html" } }), true);
    assert.equal(isHostIpcSenderAllowed({ senderFrame: { url: "https://evil.example/page" } }), false);
    assert.equal(isHostIpcSenderAllowed({ senderFrame: { url: "http://127.0.0.1:8080/" } }), false);
    assert.equal(isHostIpcSenderAllowed({ senderFrame: { url: "data:text/html,<script>alert(1)</script>" } }), false);
    assert.equal(isHostIpcSenderAllowed({ senderFrame: { url: "blob:https://evil.example/id" } }), false);
    assert.equal(isHostIpcSenderAllowed({ senderFrame: { url: "javascript:alert(1)" } }), false);
    assert.equal(isHostIpcSenderAllowed({ senderFrame: { url: "ws://127.0.0.1:8080/" } }), false);
    assert.equal(isHostIpcSenderAllowed({ senderFrame: { url: "wss://evil.example/" } }), false);
  });

  it("wires live launcher IPCs, replaces getRouterToken with copyRouterToken, blocks remote senders, and keeps safe mode at 0 TCP ports", async () => {
    const profileDir = makeTempDir("y7nt-hr-launcher-");
    const mock = createFakeElectronMock();
    const handle = startLiveLauncher({
      env: { Y7NT_PROFILE: profileDir },
      profileOverride: profileDir,
      mode: "gui",
      securityProfile: "safe",
      chainToQQ: false,
      electronModule: mock.rawElectron,
      requireFn: req,
      process: {
        execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
        argv: ["QQ.exe"],
        processType: "browser",
      },
    });
    try {
      const ready = await handle.ready;
      assert.ok(ready);
      // Safe mode invariants: 0 TCP ports, 0 wrapper.node hook
      assert.equal(ready.runtime.router.port, 0);
      assert.equal(ready.runtime.hmr, undefined);
      assert.equal(handle.wrapperHooked(), false);

      // getRouterToken removed; copyRouterToken registered
      assert.equal(mock.ipcHandlers.has("y7nt:settings:getRouterToken"), false);
      assert.equal(mock.ipcHandlers.has("y7nt:settings:copyRouterToken"), true);
      assert.equal(mock.ipcHandlers.has("y7nt:settings:reloadPlugin"), true);
      assert.equal(mock.ipcHandlers.has("y7nt:settings:relaunchQQ"), true);
      assert.equal(mock.ipcHandlers.has("y7nt:vnext:renderer-manifest"), true);
      assert.equal(mock.ipcHandlers.has("y7nt:vnext:renderer-ack"), true);

      // QQNT app:// sender allowed
      const getState = mock.ipcHandlers.get("y7nt:settings:getState");
      const allowedApp = await getState({ senderFrame: { url: "app://./renderer/index.html#/setting" } });
      assert.equal(allowedApp.ok, undefined);
      assert.ok(allowedApp.y7ntVersion);

      // Remote sender rejected twice -> deduped WARN boot log line without query leak
      const blocked1 = await getState({ senderFrame: { url: "https://attacker.example/steal?token=SECRET123#frag" } });
      const blocked2 = await getState({ senderFrame: { url: "https://attacker.example/other?token=SECRET456" } });
      assert.deepEqual(blocked1, { ok: false, error: "forbidden-sender" });
      assert.deepEqual(blocked2, { ok: false, error: "forbidden-sender" });
      const bootLogPath = join(profileDir, "logs", "boot.log");
      if (existsSync(bootLogPath)) {
        const bootLog = readFileSync(bootLogPath, "utf8");
        const matches = bootLog.match(/Blocked host IPC "y7nt:settings:getState" from disallowed sender \(https:/g) || [];
        assert.equal(matches.length, 1, `expected deduped WARN log, got ${matches.length}`);
        assert.equal(bootLog.includes("SECRET123"), false, "boot log must not leak query string");
        assert.equal(bootLog.includes("SECRET456"), false, "boot log must not leak query string");
      }

      // copyRouterToken does not return raw token
      const copyRes = await mock.ipcHandlers.get("y7nt:settings:copyRouterToken")({});
      assert.equal(copyRes.ok, false);
      assert.equal(copyRes.error, "no-token");

      // renderer-manifest returns array cleanly
      const manifestRes = await mock.ipcHandlers.get("y7nt:vnext:renderer-manifest")({});
      assert.deepEqual(manifestRes, []);
    } finally {
      await handle.dispose();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

/**
 * 50-cycle hot-reload soak & leak gate test for both `.cjs` and `.mjs` plugins.
 *
 * If invoked without `--expose-gc` (e.g. plain `npm test`), spawns a child
 * Node process with `--expose-gc --experimental-vm-modules` so all 9 memory
 * and resource leak gates are verified deterministically every run.
 *
 * Gates (after 5 warmup cycles -> gc() -> baseline -> 50 reload cycles -> gc()):
 *   1. heapUsed delta: `.cjs` <= +2 MiB (OLS slope < 32 KiB/cycle); `.mjs` <= +6 MiB
 *   2. EventEmitter listener count delta == 0
 *   3. SettingsRegistry listPages().length, listSlots().length, onChange subscribers delta == 0
 *   4. IpcInterceptor listener count delta == 0
 *   5. ipcMain handlers map size delta == 0
 *   6. Active timers/handles delta == 0 (via process.getActiveResourcesInfo())
 *   7. PluginWatchdog bounded (listPluginIds().length <= 256, reentryDepth == 0)
 *   8. Protocol realpath caches bounded <= 512 and evicted on reload
 *   9. LogStore size bounded <= 1000
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  createPermissionManager,
  createY7NTHost,
  resolveProfile,
} from "../dist/index.mjs";

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const coreDir = resolve(__filename, "..", "..");
const repoRoot = resolve(coreDir, "..", "..");

const { createHotReloadCoordinator } = require(join(coreDir, "dist", "launcher.cjs"));
const compat = await import(
  pathToFileURL(join(repoRoot, "packages", "compat-liteloader-v4", "dist", "index.mjs")).href
);

const {
  createIpcInterceptorShim,
  resolveLocalProtocolUrl,
  clearLocalProtocolCache,
  getLocalProtocolCacheStats,
} = compat;

const WARMUP_CYCLES = 5;
const SOAK_CYCLES = 50;
const CJS_HEAP_LIMIT_BYTES = 2 * 1024 * 1024;
const CJS_SLOPE_LIMIT_BYTES_PER_CYCLE = 32 * 1024;
const MJS_HEAP_LIMIT_BYTES = 6 * 1024 * 1024;
const REALPATH_CACHE_LIMIT = 512;
const WATCHDOG_MAX_PLUGINS = 256;
const LOG_STORE_MAX_SIZE = 1000;
const TRACKED_RESOURCE_TYPES = new Set([
  "Timeout",
  "Immediate",
  "TCPSERVERWRAP",
  "TCPWRAP",
  "PIPEWRAP",
  "TIMERWRAP",
]);
const HARNESS_KEY = "__y7ntSoakHarness";
const RESULT_PREFIX = "__Y7NT_SOAK_JSON__:";

async function loadSchemeRegistryModule() {
  const esbuild = require("esbuild");
  const dir = mkdtempSync(join(tmpdir(), "y7nt-soak-scheme-"));
  const out = join(dir, "scheme-registry.mjs");
  await esbuild.build({
    entryPoints: [join(coreDir, "src", "electron", "scheme-registry.ts")],
    outfile: out,
    bundle: true,
    format: "esm",
    platform: "node",
    external: ["@y7nt/sdk"],
  });
  const mod = await import(pathToFileURL(out).href);
  return {
    mod,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function forceGc() {
  assert.equal(typeof globalThis.gc, "function", "globalThis.gc must be exposed");
  globalThis.gc();
  globalThis.gc();
}

function computeOlsSlope(points) {
  const n = points.length;
  if (n < 2) return 0;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (const [x, y] of points) {
    sumX += x;
    sumY += y;
    sumXY += x * y;
    sumXX += x * x;
  }
  const denom = n * sumXX - sumX * sumX;
  return denom === 0 ? 0 : (n * sumXY - sumX * sumY) / denom;
}

function countTrackedResources() {
  if (typeof process.getActiveResourcesInfo !== "function") {
    return 0;
  }
  let count = 0;
  for (const info of process.getActiveResourcesInfo()) {
    if (TRACKED_RESOURCE_TYPES.has(info)) {
      count += 1;
    }
  }
  return count;
}

function countEmitterListeners(emitters) {
  let total = 0;
  for (const emitter of emitters) {
    for (const name of emitter.eventNames()) {
      total += emitter.listenerCount(name);
    }
  }
  return total;
}

function writeCjsSoakPlugin(pluginDir, pluginId) {
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    join(pluginDir, "manifest.json"),
    JSON.stringify(
      {
        manifestVersion: 2,
        id: pluginId,
        name: "CJS Soak Plugin",
        version: "1.0.0",
        engines: { y7nt: ">=0.10.0" },
        mode: ["gui"],
        platforms: ["win32", "linux", "darwin"],
        entry: { main: "./index.cjs" },
      },
      null,
      2,
    ),
    "utf8",
  );
  writeFileSync(
    join(pluginDir, "helper.cjs"),
    `module.exports = { cycle: 0, label: "init" };\n`,
    "utf8",
  );
  writeFileSync(
    join(pluginDir, "asset.txt"),
    "soak-asset-cjs-0",
    "utf8",
  );
  writeFileSync(
    join(pluginDir, "index.cjs"),
    [
      `const helper = require("./helper.cjs");`,
      `module.exports = {`,
      `  activate(ctx) {`,
      `    const h = globalThis.${HARNESS_KEY};`,
      `    const tag = "cjs:" + helper.cycle;`,
      `    ctx.electron.ipc.observe("IPC_UP_2", () => { void tag; });`,
      `    ctx.electron.registerSettingsPage({`,
      `      id: ${JSON.stringify(pluginId)},`,
      `      title: "CJS Soak " + helper.cycle,`,
      `      fields: [{ key: "enabled", type: "boolean", title: "Enabled", default: true }],`,
      `    });`,
      `    ctx.router.get("/ping", (_req, res) => {`,
      `      res.status(200).json({ ok: true, cycle: helper.cycle, label: helper.label });`,
      `    });`,
      `    const iso = ctx.isolate("10001", "u_10001");`,
      `    iso.set("lastCycle", helper.cycle);`,
      `    const timer = setTimeout(() => { void tag; }, 60_000);`,
      `    ctx.effect(() => clearTimeout(timer));`,
      `    const onEvent = () => { void tag; };`,
      `    h.emitter.on("tick", onEvent);`,
      `    ctx.effect(() => h.emitter.off("tick", onEvent));`,
      `    const ipcCh = ${JSON.stringify(`${pluginId}:ping`)};`,
      `    h.ipcMain.handle(ipcCh, () => ({ cycle: helper.cycle }));`,
      `    ctx.effect(() => h.ipcMain.removeHandler(ipcCh));`,
      `    const offShim = h.ipcInterceptor.onIpcReceiveEvents("IPC_UP_2", () => { void tag; }, { pluginId: ${JSON.stringify(pluginId)} });`,
      `    ctx.effect(offShim);`,
      `    const offSettings = h.subscribeSettingsChange(() => { void tag; });`,
      `    ctx.effect(offSettings);`,
      `    const exitIpc = h.watchdog.enterIpc(${JSON.stringify(pluginId)}, "IPC_UP_2");`,
      `    exitIpc();`,
      `    for (let i = 0; i < 25; i++) {`,
      `      ctx.logger.info("soak cycle log " + helper.cycle + ":" + i);`,
      `    }`,
      `    h.recordActivated(helper.cycle);`,
      `  },`,
      `  deactivate() {},`,
      `};`,
      "",
    ].join("\n"),
    "utf8",
  );
}

function writeMjsSoakPlugin(pluginDir, pluginId) {
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    join(pluginDir, "manifest.json"),
    JSON.stringify(
      {
        manifestVersion: 2,
        id: pluginId,
        name: "MJS Soak Plugin",
        version: "1.0.0",
        engines: { y7nt: ">=0.10.0" },
        mode: ["gui"],
        platforms: ["win32", "linux", "darwin"],
        entry: { main: "./index.mjs" },
      },
      null,
      2,
    ),
    "utf8",
  );
  writeFileSync(
    join(pluginDir, "asset.txt"),
    "soak-asset-mjs-0",
    "utf8",
  );
  writeFileSync(
    join(pluginDir, "index.mjs"),
    [
      `export const cycleVersion = 0;`,
      `export function activate(ctx) {`,
      `  const h = globalThis.${HARNESS_KEY};`,
      `  const tag = "mjs:" + cycleVersion;`,
      `  ctx.electron.ipc.observe("IPC_UP_2", () => { void tag; });`,
      `  ctx.electron.registerSettingsPage({`,
      `    id: ${JSON.stringify(pluginId)},`,
      `    title: "MJS Soak " + cycleVersion,`,
      `    fields: [{ key: "enabled", type: "boolean", title: "Enabled", default: true }],`,
      `  });`,
      `  ctx.router.get("/ping", (_req, res) => {`,
      `    res.status(200).json({ ok: true, cycle: cycleVersion });`,
      `  });`,
      `  const iso = ctx.isolate("10002", "u_10002");`,
      `  iso.set("lastCycle", cycleVersion);`,
      `  const timer = setTimeout(() => { void tag; }, 60_000);`,
      `  ctx.effect(() => clearTimeout(timer));`,
      `  const onEvent = () => { void tag; };`,
      `  h.emitter.on("tick", onEvent);`,
      `  ctx.effect(() => h.emitter.off("tick", onEvent));`,
      `  const ipcCh = ${JSON.stringify(`${pluginId}:ping`)};`,
      `  h.ipcMain.handle(ipcCh, () => ({ cycle: cycleVersion }));`,
      `  ctx.effect(() => h.ipcMain.removeHandler(ipcCh));`,
      `  const offShim = h.ipcInterceptor.onIpcReceiveEvents("IPC_UP_2", () => { void tag; }, { pluginId: ${JSON.stringify(pluginId)} });`,
      `  ctx.effect(offShim);`,
      `  const offSettings = h.subscribeSettingsChange(() => { void tag; });`,
      `  ctx.effect(offSettings);`,
      `  const exitIpc = h.watchdog.enterIpc(${JSON.stringify(pluginId)}, "IPC_UP_2");`,
      `  exitIpc();`,
      `  for (let i = 0; i < 25; i++) {`,
      `    ctx.logger.info("mjs soak cycle log " + cycleVersion + ":" + i);`,
      `  }`,
      `  h.recordActivated(cycleVersion);`,
      `}`,
      `export function deactivate() {}`,
      "",
    ].join("\n"),
    "utf8",
  );
}

async function runSoakScenario(kind) {
  const isCjs = kind === "cjs";
  const pluginId = isCjs ? "soak-cjs-plugin" : "soak-mjs-plugin";
  const profileDir = mkdtempSync(join(tmpdir(), `y7nt-soak-${kind}-`));
  const schemeMod = await loadSchemeRegistryModule();
  const { resolveSafeAssetPath, clearSafeAssetCache, getSafeAssetCacheStats } = schemeMod.mod;

  const emitter = new EventEmitter();
  const ipcHandlers = new Map();
  const ipcMain = {
    handle(ch, fn) {
      ipcHandlers.set(ch, fn);
    },
    removeHandler(ch) {
      ipcHandlers.delete(ch);
    },
  };

  let settingsOnChangeCount = 0;
  let lastActivatedCycle = -1;
  let host;
  let ipcInterceptor;
  let evictedSafeTotal = 0;
  let evictedLocalTotal = 0;
  let maxSafeCacheSizeSeen = 0;
  let maxLocalCacheSizeSeen = 0;

  try {
    clearSafeAssetCache();
    clearLocalProtocolCache();

    const profile = resolveProfile({ overrideRoot: profileDir });
    const pluginDir = join(profile.plugins, pluginId);
    if (isCjs) {
      writeCjsSoakPlugin(pluginDir, pluginId);
    } else {
      writeMjsSoakPlugin(pluginDir, pluginId);
    }

    const permissionManager = createPermissionManager(profile);
    host = createY7NTHost({
      mode: "gui",
      profileOverride: profileDir,
      hostVersion: "1.0.0",
      electronVersion: "40.0.0",
      installDlopenHook: false,
      autoLoadPlugins: false,
      process: {
        execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
        argv: ["QQ.exe"],
        processType: "browser",
      },
      runtime: {
        permissionManager,
        logCapacity: LOG_STORE_MAX_SIZE,
        startRouter: true,
        router: { host: "127.0.0.1", port: 0 },
        watchdog: { maxPlugins: WATCHDOG_MAX_PLUGINS },
      },
    });

    ipcInterceptor = createIpcInterceptorShim(host.electron.ipc);

    const subscribeSettingsChange = (listener) => {
      settingsOnChangeCount += 1;
      const off = host.electron.settings.onChange(listener);
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        settingsOnChangeCount -= 1;
        off();
      };
    };

    globalThis[HARNESS_KEY] = {
      emitter,
      ipcMain,
      ipcInterceptor,
      watchdog: host.runtime.watchdog,
      subscribeSettingsChange,
      recordActivated(cycle) {
        lastActivatedCycle = cycle;
      },
    };

    const startInfo = await host.start();
    assert.equal(startInfo.activated, true);

    const { discovered, errors } = host.runtime.plugins.discover();
    assert.equal(errors.length, 0);
    assert.deepEqual(discovered, [pluginId]);

    await host.runtime.plugins.loadPlugin(pluginId);
    assert.equal(host.runtime.plugins.getStatus(pluginId)?.state, "active");

    const vnextById = new Map([
      [
        pluginId,
        {
          pluginDir,
          manifest: {
            manifestVersion: 2,
            id: pluginId,
            name: isCjs ? "CJS Soak Plugin" : "MJS Soak Plugin",
            version: "1.0.0",
            engines: { y7nt: ">=0.10.0" },
            mode: ["gui"],
            platforms: ["win32", "linux", "darwin"],
            entry: { main: isCjs ? "./index.cjs" : "./index.mjs" },
          },
        },
      ],
    ]);

    const coordinator = createHotReloadCoordinator({
      profile,
      mode: "gui",
      hostVersion: "1.0.0",
      platform: process.platform,
      isSafeMode: () => false,
      isKernelActivated: () => true,
      vnextById,
      loadedVNextPlugins: [pluginId],
      permissionManager,
      plugins: host.runtime.plugins,
      router: host.runtime.router,
      getWindows: () => [],
      getDisabledSlugs: () => new Set(),
      setPluginDisabled: () => true,
      clearSafeAssetCache: (prefix) => {
        const n = clearSafeAssetCache(prefix);
        evictedSafeTotal += n;
        return n;
      },
      clearLocalProtocolCache: (prefix) => {
        const n = clearLocalProtocolCache(prefix);
        evictedLocalTotal += n;
        return n;
      },
    });

    const mutateAndReload = async (cycle) => {
      // Touch realpath caches for pluginDir asset before reload so coordinator must evict them.
      const assetPath = join(pluginDir, "asset.txt");
      const safeRes = resolveSafeAssetPath(`y7nt://assets/asset.txt`, [pluginDir], {
        requireExists: true,
      });
      assert.equal(safeRes.ok, true, "safeAssetPath resolution for pluginDir asset must succeed");
      const localUrl = `local:///${assetPath.replace(/\\/g, "/")}`;
      resolveLocalProtocolUrl(localUrl, { allowedRoots: [pluginDir] });

      maxSafeCacheSizeSeen = Math.max(maxSafeCacheSizeSeen, getSafeAssetCacheStats().size);
      maxLocalCacheSizeSeen = Math.max(maxLocalCacheSizeSeen, getLocalProtocolCacheStats().size);

      if (isCjs) {
        writeFileSync(
          join(pluginDir, "helper.cjs"),
          `module.exports = { cycle: ${cycle}, label: "c${cycle}" };\n`,
          "utf8",
        );
        // Touch main.cjs comment so SHA-256 diff always triggers reloadPlugin cleanly.
        writeFileSync(
          join(pluginDir, "index.cjs"),
          [
            `// cycle ${cycle}`,
            `const helper = require("./helper.cjs");`,
            `module.exports = {`,
            `  activate(ctx) {`,
            `    const h = globalThis.${HARNESS_KEY};`,
            `    const tag = "cjs:" + helper.cycle;`,
            `    ctx.electron.ipc.observe("IPC_UP_2", () => { void tag; });`,
            `    ctx.electron.registerSettingsPage({`,
            `      id: ${JSON.stringify(pluginId)},`,
            `      title: "CJS Soak " + helper.cycle,`,
            `      fields: [{ key: "enabled", type: "boolean", title: "Enabled", default: true }],`,
            `    });`,
            `    ctx.router.get("/ping", (_req, res) => {`,
            `      res.status(200).json({ ok: true, cycle: helper.cycle, label: helper.label });`,
            `    });`,
            `    const iso = ctx.isolate("10001", "u_10001");`,
            `    iso.set("lastCycle", helper.cycle);`,
            `    const timer = setTimeout(() => { void tag; }, 60_000);`,
            `    ctx.effect(() => clearTimeout(timer));`,
            `    const onEvent = () => { void tag; };`,
            `    h.emitter.on("tick", onEvent);`,
            `    ctx.effect(() => h.emitter.off("tick", onEvent));`,
            `    const ipcCh = ${JSON.stringify(`${pluginId}:ping`)};`,
            `    h.ipcMain.handle(ipcCh, () => ({ cycle: helper.cycle }));`,
            `    ctx.effect(() => h.ipcMain.removeHandler(ipcCh));`,
            `    const offShim = h.ipcInterceptor.onIpcReceiveEvents("IPC_UP_2", () => { void tag; }, { pluginId: ${JSON.stringify(pluginId)} });`,
            `    ctx.effect(offShim);`,
            `    const offSettings = h.subscribeSettingsChange(() => { void tag; });`,
            `    ctx.effect(offSettings);`,
            `    const exitIpc = h.watchdog.enterIpc(${JSON.stringify(pluginId)}, "IPC_UP_2");`,
            `    exitIpc();`,
            `    for (let i = 0; i < 25; i++) {`,
            `      ctx.logger.info("soak cycle log " + helper.cycle + ":" + i);`,
            `    }`,
            `    h.recordActivated(helper.cycle);`,
            `  },`,
            `  deactivate() {},`,
            `};`,
            "",
          ].join("\n"),
          "utf8",
        );
      } else {
        writeFileSync(
          join(pluginDir, "index.mjs"),
          [
            `export const cycleVersion = ${cycle};`,
            `export function activate(ctx) {`,
            `  const h = globalThis.${HARNESS_KEY};`,
            `  const tag = "mjs:" + cycleVersion;`,
            `  ctx.electron.ipc.observe("IPC_UP_2", () => { void tag; });`,
            `  ctx.electron.registerSettingsPage({`,
            `    id: ${JSON.stringify(pluginId)},`,
            `    title: "MJS Soak " + cycleVersion,`,
            `    fields: [{ key: "enabled", type: "boolean", title: "Enabled", default: true }],`,
            `  });`,
            `  ctx.router.get("/ping", (_req, res) => {`,
            `    res.status(200).json({ ok: true, cycle: cycleVersion });`,
            `  });`,
            `  const iso = ctx.isolate("10002", "u_10002");`,
            `  iso.set("lastCycle", cycleVersion);`,
            `  const timer = setTimeout(() => { void tag; }, 60_000);`,
            `  ctx.effect(() => clearTimeout(timer));`,
            `  const onEvent = () => { void tag; };`,
            `  h.emitter.on("tick", onEvent);`,
            `  ctx.effect(() => h.emitter.off("tick", onEvent));`,
            `  const ipcCh = ${JSON.stringify(`${pluginId}:ping`)};`,
            `  h.ipcMain.handle(ipcCh, () => ({ cycle: cycleVersion }));`,
            `  ctx.effect(() => h.ipcMain.removeHandler(ipcCh));`,
            `  const offShim = h.ipcInterceptor.onIpcReceiveEvents("IPC_UP_2", () => { void tag; }, { pluginId: ${JSON.stringify(pluginId)} });`,
            `  ctx.effect(offShim);`,
            `  const offSettings = h.subscribeSettingsChange(() => { void tag; });`,
            `  ctx.effect(offSettings);`,
            `  const exitIpc = h.watchdog.enterIpc(${JSON.stringify(pluginId)}, "IPC_UP_2");`,
            `  exitIpc();`,
            `  for (let i = 0; i < 25; i++) {`,
            `    ctx.logger.info("mjs soak cycle log " + cycleVersion + ":" + i);`,
            `  }`,
            `  h.recordActivated(cycleVersion);`,
            `}`,
            `export function deactivate() {}`,
            "",
          ].join("\n"),
          "utf8",
        );
      }

      const res = await coordinator.reloadPlugin(pluginId, { autoReload: false });
      assert.equal(res.ok, true, `${kind} cycle ${cycle} reload failed: ${res.error}`);
      assert.equal(res.restartRequired, false, `${kind} cycle ${cycle} must hot-reload without restart`);
      assert.equal(
        lastActivatedCycle,
        cycle,
        `${kind} cycle ${cycle} did not activate fresh module code (got ${lastActivatedCycle})`,
      );
      // Confirm protocol realpath caches were evicted on reload.
      assert.equal(
        getSafeAssetCacheStats().size,
        0,
        `${kind} cycle ${cycle} left stale entries in safeAssetCache`,
      );
      assert.equal(
        getLocalProtocolCacheStats().size,
        0,
        `${kind} cycle ${cycle} left stale entries in localProtocolCache`,
      );
    };

    const snapshotMetrics = () => ({
      heapUsed: process.memoryUsage().heapUsed,
      emitterListeners: countEmitterListeners([emitter, process]),
      settingsPages: host.electron.settings.listPages().length,
      settingsSlots: host.electron.settings.listSlots().length,
      settingsOnChange: settingsOnChangeCount,
      ipcInterceptorListeners: ipcInterceptor.getListenerCount(),
      ipcMainHandlers: ipcHandlers.size,
      activeResources: countTrackedResources(),
      watchdogPlugins: host.runtime.watchdog.listPluginIds().length,
      watchdogMaxReentry: Math.max(
        0,
        ...host.runtime.watchdog
          .listPluginIds()
          .map((id) => host.runtime.watchdog.getStats(id).reentryDepth),
      ),
      safeCacheSize: getSafeAssetCacheStats().size,
      localCacheSize: getLocalProtocolCacheStats().size,
      logStoreSize: host.runtime.logs.size,
    });

    // Warmup cycles (populate V8 inline caches, lazy buffers, HTTP/router paths).
    for (let c = 1; c <= WARMUP_CYCLES; c++) {
      await mutateAndReload(c);
    }

    forceGc();
    const baseline = snapshotMetrics();
    const heapSamples = [[0, baseline.heapUsed]];

    for (let c = 1; c <= SOAK_CYCLES; c++) {
      await mutateAndReload(WARMUP_CYCLES + c);
      if (c % 10 === 0) {
        forceGc();
        heapSamples.push([c, process.memoryUsage().heapUsed]);
      }
    }

    forceGc();
    const after = snapshotMetrics();
    const heapDeltaBytes = after.heapUsed - baseline.heapUsed;
    const slopeBytesPerCycle = computeOlsSlope(heapSamples);

    const report = {
      kind,
      warmupCycles: WARMUP_CYCLES,
      soakCycles: SOAK_CYCLES,
      baseline,
      after,
      deltas: {
        heapUsedBytes: heapDeltaBytes,
        heapUsedSlopeBytesPerCycle: Math.round(slopeBytesPerCycle),
        emitterListeners: after.emitterListeners - baseline.emitterListeners,
        settingsPages: after.settingsPages - baseline.settingsPages,
        settingsSlots: after.settingsSlots - baseline.settingsSlots,
        settingsOnChange: after.settingsOnChange - baseline.settingsOnChange,
        ipcInterceptorListeners:
          after.ipcInterceptorListeners - baseline.ipcInterceptorListeners,
        ipcMainHandlers: after.ipcMainHandlers - baseline.ipcMainHandlers,
        activeResources: after.activeResources - baseline.activeResources,
      },
      eviction: {
        evictedSafeTotal,
        evictedLocalTotal,
        maxSafeCacheSizeSeen,
        maxLocalCacheSizeSeen,
      },
    };

    // Unload plugin completely and assert zero dangling IPC observers/pages/handlers.
    await host.runtime.plugins.unloadPlugin(pluginId);
    report.afterUnload = {
      settingsPages: host.electron.settings.listPages().length,
      settingsSlots: host.electron.settings.listSlots().length,
      settingsOnChange: settingsOnChangeCount,
      ipcInterceptorListeners: ipcInterceptor.getListenerCount(),
      ipcMainHandlers: ipcHandlers.size,
      hasIpcUp2Matched: host.electron.ipc.hasMatchedListeners("IPC_UP_2", "up"),
      emitterListeners: emitter.listenerCount("tick"),
    };

    return report;
  } finally {
    delete globalThis[HARNESS_KEY];
    ipcInterceptor?.dispose();
    if (host) {
      await host.dispose();
    }
    clearSafeAssetCache();
    clearLocalProtocolCache();
    schemeMod.cleanup();
    rmSync(profileDir, { recursive: true, force: true });
  }
}

function assertAllLeakGates(report) {
  const { kind, deltas, after, afterUnload, eviction } = report;

  // Gate 1: heapUsed delta & slope
  if (kind === "cjs") {
    assert.ok(
      deltas.heapUsedBytes <= CJS_HEAP_LIMIT_BYTES,
      `.cjs heapUsed delta ${deltas.heapUsedBytes} B exceeded +2 MiB limit (${CJS_HEAP_LIMIT_BYTES} B)`,
    );
    assert.ok(
      deltas.heapUsedSlopeBytesPerCycle < CJS_SLOPE_LIMIT_BYTES_PER_CYCLE,
      `.cjs heapUsed slope ${deltas.heapUsedSlopeBytesPerCycle} B/cycle exceeded 32 KiB/cycle`,
    );
  } else {
    assert.ok(
      deltas.heapUsedBytes <= MJS_HEAP_LIMIT_BYTES,
      `.mjs heapUsed delta ${deltas.heapUsedBytes} B exceeded +6 MiB limit (${MJS_HEAP_LIMIT_BYTES} B)`,
    );
  }

  // Gate 2: EventEmitter listener count delta == 0
  assert.equal(
    deltas.emitterListeners,
    0,
    `${kind} EventEmitter listener delta must be 0, got ${deltas.emitterListeners}`,
  );
  assert.equal(afterUnload.emitterListeners, 0, `${kind} tick listener leaked after unload`);

  // Gate 3: SettingsRegistry listPages, listSlots, onChange subscriber count delta == 0
  assert.equal(deltas.settingsPages, 0, `${kind} settings.listPages() delta must be 0`);
  assert.equal(deltas.settingsSlots, 0, `${kind} settings.listSlots() delta must be 0`);
  assert.equal(deltas.settingsOnChange, 0, `${kind} settings.onChange subscriber delta must be 0`);
  assert.equal(afterUnload.settingsPages, 0);
  assert.equal(afterUnload.settingsSlots, 0);
  assert.equal(afterUnload.settingsOnChange, 0);

  // Gate 4: IpcInterceptor listener count delta == 0
  assert.equal(
    deltas.ipcInterceptorListeners,
    0,
    `${kind} IpcInterceptor listener delta must be 0, got ${deltas.ipcInterceptorListeners}`,
  );
  assert.equal(afterUnload.ipcInterceptorListeners, 0);
  assert.equal(afterUnload.hasIpcUp2Matched, false);

  // Gate 5: ipcMain handlers map size delta == 0
  assert.equal(
    deltas.ipcMainHandlers,
    0,
    `${kind} ipcMain handlers map delta must be 0, got ${deltas.ipcMainHandlers}`,
  );
  assert.equal(afterUnload.ipcMainHandlers, 0);

  // Gate 6: Active timers/handles delta == 0
  assert.equal(
    deltas.activeResources,
    0,
    `${kind} active timers/handles delta must be 0, got ${deltas.activeResources}`,
  );

  // Gate 7: PluginWatchdog bounded (<= 256, reentryDepth == 0)
  assert.ok(
    after.watchdogPlugins <= WATCHDOG_MAX_PLUGINS,
    `${kind} PluginWatchdog listPluginIds() exceeded ${WATCHDOG_MAX_PLUGINS}: ${after.watchdogPlugins}`,
  );
  assert.equal(
    after.watchdogMaxReentry,
    0,
    `${kind} PluginWatchdog reentryDepth must be 0, got ${after.watchdogMaxReentry}`,
  );

  // Gate 8: Protocol realpath caches bounded <= 512 and evicted on reload
  assert.ok(eviction.maxSafeCacheSizeSeen <= REALPATH_CACHE_LIMIT);
  assert.ok(eviction.maxLocalCacheSizeSeen <= REALPATH_CACHE_LIMIT);
  assert.ok(eviction.evictedSafeTotal >= SOAK_CYCLES, `${kind} expected safeAssetCache evictions >= ${SOAK_CYCLES}, got ${eviction.evictedSafeTotal}`);
  assert.ok(eviction.evictedLocalTotal >= SOAK_CYCLES, `${kind} expected localProtocolCache evictions >= ${SOAK_CYCLES}, got ${eviction.evictedLocalTotal}`);
  assert.equal(after.safeCacheSize, 0);
  assert.equal(after.localCacheSize, 0);

  // Gate 9: LogStore size bounded <= 1000 (55 cycles * 25 logs = 1,375+ entries)
  assert.ok(
    after.logStoreSize <= LOG_STORE_MAX_SIZE,
    `${kind} LogStore exceeded ${LOG_STORE_MAX_SIZE}: ${after.logStoreSize}`,
  );
  assert.equal(
    after.logStoreSize,
    LOG_STORE_MAX_SIZE,
    `${kind} LogStore should have saturated at ${LOG_STORE_MAX_SIZE}, got ${after.logStoreSize}`,
  );
}

if (process.env.Y7NT_SOAK_CHILD === "1") {
  const kind = process.env.Y7NT_SOAK_KIND;
  const report = await runSoakScenario(kind);
  process.stdout.write(`${RESULT_PREFIX}${JSON.stringify(report)}\n`);
  process.exit(0);
}

function executeInGcProcess(kind) {
  const child = spawnSync(
    process.execPath,
    ["--expose-gc", "--experimental-vm-modules", __filename],
    {
      env: {
        ...process.env,
        Y7NT_SOAK_CHILD: "1",
        Y7NT_SOAK_KIND: kind,
      },
      encoding: "utf8",
      timeout: 60_000,
    },
  );
  if (child.status !== 0) {
    throw new Error(
      `Soak child (${kind}) failed (status=${child.status}):\nSTDOUT:\n${child.stdout}\nSTDERR:\n${child.stderr}`,
    );
  }
  const line = child.stdout
    .split(/\r?\n/)
    .find((l) => l.startsWith(RESULT_PREFIX));
  assert.ok(line, `Missing soak JSON report from child (${kind}):\n${child.stdout}`);
  return JSON.parse(line.slice(RESULT_PREFIX.length));
}

describe("hr-50cycle-soak (9 leak gates)", () => {
  it("passes all 9 leak gates over 50 consecutive .cjs reload cycles", async (t) => {
    const report =
      typeof globalThis.gc === "function"
        ? await runSoakScenario("cjs")
        : executeInGcProcess("cjs");

    t.diagnostic(
      `[cjs] heapDelta=${(report.deltas.heapUsedBytes / 1024).toFixed(1)} KiB, ` +
        `slope=${(report.deltas.heapUsedSlopeBytesPerCycle / 1024).toFixed(2)} KiB/cycle, ` +
        `evictedSafe=${report.eviction.evictedSafeTotal}, evictedLocal=${report.eviction.evictedLocalTotal}, ` +
        `logSize=${report.after.logStoreSize}`,
    );
    assertAllLeakGates(report);
  });

  it("passes all 9 leak gates over 50 consecutive .mjs reload cycles", async (t) => {
    const report =
      typeof globalThis.gc === "function"
        ? await runSoakScenario("mjs")
        : executeInGcProcess("mjs");

    t.diagnostic(
      `[mjs] heapDelta=${(report.deltas.heapUsedBytes / 1024).toFixed(1)} KiB, ` +
        `slope=${(report.deltas.heapUsedSlopeBytesPerCycle / 1024).toFixed(2)} KiB/cycle, ` +
        `evictedSafe=${report.eviction.evictedSafeTotal}, evictedLocal=${report.eviction.evictedLocalTotal}, ` +
        `logSize=${report.after.logStoreSize}`,
    );
    assertAllLeakGates(report);
  });
});

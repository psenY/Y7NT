import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import zlib from "node:zlib";

const require = createRequire(import.meta.url);
const coreDir = resolve(import.meta.dirname, "..");
const repoRoot = resolve(coreDir, "..", "..");
const launcherEntry = join(coreDir, "dist", "launcher.cjs");
const compatEntry = join(repoRoot, "packages", "compat-liteloader-v4", "dist", "index.mjs");
const schemeSrc = join(coreDir, "src", "electron", "scheme-registry.ts");
const bridgeSrc = join(coreDir, "src", "launcher", "electron-bridge.ts");

const { buildLivePreloadBundleCode } = require(launcherEntry);
const compat = await import(pathToFileURL(compatEntry).href);

// Bundle TypeScript helpers with esbuild? No external deps — check if dist/electron or esbuild exists,
// or import compiled module via Node's native loader / repo build tool.
// Let's check: scripts/build.mjs builds packages/core/dist/*.mjs, let's import clearSafeAssetCache
// & createVNextPluginsHandler via a tiny helper loading the bundled CJS/ESM exports OR esbuild from repo.
let esbuild;
try {
  esbuild = require("esbuild");
} catch {
  esbuild = null;
}

async function importTsModule(tsPath, name) {
  if (!esbuild) {
    throw new Error(`esbuild required to load ${tsPath} directly in test`);
  }
  const dir = mkdtempSync(join(tmpdir(), `y7nt-test-${name}-`));
  const out = join(dir, `${name}.mjs`);
  await esbuild.build({
    entryPoints: [tsPath],
    outfile: out,
    bundle: true,
    format: "esm",
    platform: "node",
    external: ["@y7nt/sdk"],
  });
  const mod = await import(pathToFileURL(out).href);
  return { mod, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function makeTempDir(prefix = "y7nt-hr-pp-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

function baseLiteLoaderData(root = "C:/mock") {
  return {
    versions: { node: "22.0.0", electron: "40.0.0", qqnt: "9.9.33", y7nt: "1.0.0" },
    os: { platform: "win32" },
    package: {
      liteloader: { name: "LiteLoaderQQNT", version: "4.0.0-y7nt-compat" },
      qqnt: { version: "9.9.33" },
    },
    path: {
      root,
      profile: `${root}/profile`,
      data: `${root}/data`,
      plugins: `${root}/plugins`,
    },
    plugins: {},
  };
}

function createPreloadSandbox({
  location = { href: "app://./main", hash: "#/main", pathname: "/main", search: "" },
  modules = {},
  manifest = [],
  onInvoke,
  deactivateTimeoutMs,
} = {}) {
  const exposed = {};
  const ipcListeners = new Map();
  const invoked = [];
  const acks = [];
  const styleNodes = [];

  const ipcRenderer = {
    invoke: async (ch, ...args) => {
      invoked.push({ ch, args });
      if (ch === "y7nt:vnext:renderer-manifest") {
        return manifest;
      }
      if (ch === "y7nt:vnext:renderer-ack") {
        acks.push(args[0]);
        return { ok: true };
      }
      if (onInvoke) {
        return onInvoke(ch, ...args);
      }
      return { ok: true, ch };
    },
    on: (ch, fn) => {
      if (!ipcListeners.has(ch)) ipcListeners.set(ch, []);
      ipcListeners.get(ch).push(fn);
    },
    removeListener: (ch, fn) => {
      const list = ipcListeners.get(ch);
      if (list) ipcListeners.set(ch, list.filter((x) => x !== fn));
    },
  };

  function makeStyleNode(attrs = {}) {
    const node = {
      tagName: "STYLE",
      attrs,
      removed: false,
      remove() {
        this.removed = true;
        const idx = styleNodes.indexOf(this);
        if (idx >= 0) styleNodes.splice(idx, 1);
      },
      parentNode: {
        removeChild(child) {
          child.remove();
        },
      },
    };
    styleNodes.push(node);
    return node;
  }

  function querySelectorAll(selector) {
    const pluginMatch = /^style\[data-y7nt-plugin="([^"]+)"\]$/.exec(selector);
    if (pluginMatch) {
      const id = pluginMatch[1].replace(/\\(["\\])/g, "$1");
      return styleNodes.filter(
        (n) => !n.removed && n.attrs["data-y7nt-plugin"] === id,
      );
    }
    return styleNodes.filter(
      (n) => !n.removed && (n.attrs.selector === selector || n.attrs.id === selector.replace(/^#/, "")),
    );
  }

  const sandbox = {
    console,
    Symbol,
    Object,
    Array,
    Set,
    Map,
    Promise,
    Error,
    JSON,
    Date,
    RegExp,
    String,
    Number,
    Boolean,
    AbortController,
    setTimeout,
    clearTimeout,
    location,
    addEventListener() {},
    removeEventListener() {},
    require: (id) => {
      if (id === "electron") {
        return {
          contextBridge: {
            exposeInMainWorld: (k, v) => {
              exposed[k] = v;
            },
          },
          ipcRenderer,
          webUtils: { getPathForFile: (f) => f?.path ?? "" },
        };
      }
      throw new Error(`Unexpected require: ${id}`);
    },
    document: {
      readyState: "complete",
      title: "QQ",
      head: { appendChild() {} },
      createElement: (tag) => ({ tag }),
      addEventListener() {},
      querySelectorAll,
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;

  const code = buildLivePreloadBundleCode({
    liteLoaderData: baseLiteLoaderData(),
    mode: "safe",
    plugins: [],
    installVueHelper: false,
    settingsUiUrl: "y7nt://internal/settings-ui.js",
    perfBoost: true,
    deactivateTimeoutMs,
  });

  const ctx = vm.createContext(sandbox);
  const script = new vm.Script(code, {
    filename: "y7nt-preload-bundle.js",
    importModuleDynamically: async (specifier) => {
      const factory = modules[specifier];
      if (!factory) {
        throw new Error(`Mock module not found: ${specifier}`);
      }
      const modExports = typeof factory === "function" ? await factory() : factory;
      const keys = Object.keys(modExports);
      const synth = new vm.SyntheticModule(
        keys,
        function () {
          for (const k of keys) this.setExport(k, modExports[k]);
        },
        { context: ctx },
      );
      await synth.link(() => {
        throw new Error("Unexpected nested import");
      });
      await synth.evaluate();
      return synth;
    },
  });

  script.runInContext(ctx);

  const emitIpc = (ch, ...args) => {
    const list = [...(ipcListeners.get(ch) ?? [])];
    for (const fn of list) fn({}, ...args);
  };

  return {
    code,
    exposed,
    sandbox,
    invoked,
    acks,
    ipcListeners,
    styleNodes,
    makeStyleNode,
    emitIpc,
  };
}

function waitTicks(ms = 30) {
  return new Promise((r) => setTimeout(r, ms));
}

describe("Phase 1: y7nt://plugins protocol routing & cache eviction", () => {
  it("serves plugin assets with no-store, handles ?hmr=, rejects bad ?hmr=/traversal/symlink/%00/unknown/swapping", async () => {
    const { mod: bridgeMod, cleanup } = await importTsModule(bridgeSrc, "bridge");
    const tmp = makeTempDir();
    try {
      const pluginDir = join(tmp, "plugins", "my-plugin");
      const outsideDir = join(tmp, "outside");
      mkdirSync(join(pluginDir, "sub"), { recursive: true });
      mkdirSync(outsideDir, { recursive: true });
      writeFileSync(join(pluginDir, "renderer.mjs"), "export const ok = 1;", "utf8");
      writeFileSync(join(pluginDir, "sub", "chunk.js"), "export const c = 2;", "utf8");
      writeFileSync(join(outsideDir, "secret.txt"), "TOP-SECRET", "utf8");

      let symlinkCreated = false;
      try {
        symlinkSync(join(outsideDir, "secret.txt"), join(pluginDir, "escape.txt"));
        symlinkCreated = true;
      } catch {
        // Windows without Developer Mode / admin may deny file symlinks; try directory junction
        try {
          symlinkSync(outsideDir, join(pluginDir, "escape-dir"), "junction");
          symlinkCreated = "dir";
        } catch {
          symlinkCreated = false;
        }
      }

      let swapping = false;
      const handler = bridgeMod.createVNextPluginsHandler({
        resolveVNextPluginDir: (id) => (id === "my-plugin" ? pluginDir : undefined),
        isPluginSwapping: (id) => id === "my-plugin" && swapping,
      });

      // Happy path
      const okRes = await handler({ url: "y7nt://plugins/my-plugin/renderer.mjs" });
      assert.equal(okRes.status, 200);
      assert.equal(okRes.headers.get("cache-control"), "no-store");
      assert.match(okRes.headers.get("content-type") ?? "", /javascript/);
      assert.equal(await okRes.text(), "export const ok = 1;");

      // Nested asset + valid ?hmr=123
      const hmrRes = await handler({ url: "y7nt://plugins/my-plugin/sub/chunk.js?hmr=123" });
      assert.equal(hmrRes.status, 200);
      assert.equal(hmrRes.headers.get("cache-control"), "no-store");
      assert.equal(hmrRes.headers.get("pragma"), "no-cache");
      assert.equal(hmrRes.headers.get("expires"), "0");
      assert.equal(await hmrRes.text(), "export const c = 2;");

      // Invalid ?hmr= values -> 400
      for (const bad of ["abc", "", "-1", "1.5", "12a"]) {
        const res = await handler({ url: `y7nt://plugins/my-plugin/renderer.mjs?hmr=${bad}` });
        assert.equal(res.status, 400, `expected 400 for ?hmr=${bad}`);
      }

      // Unknown plugin -> 404
      const unknownRes = await handler({ url: "y7nt://plugins/does-not-exist/renderer.mjs" });
      assert.equal(unknownRes.status, 404);

      // Missing file in known plugin -> 404
      const missingRes = await handler({ url: "y7nt://plugins/my-plugin/missing.mjs" });
      assert.equal(missingRes.status, 404);

      // Swapping plugin -> 503
      swapping = true;
      const swapRes = await handler({ url: "y7nt://plugins/my-plugin/renderer.mjs" });
      assert.equal(swapRes.status, 503);
      assert.equal(swapRes.headers.get("cache-control"), "no-store");
      swapping = false;

      // Traversal / backslash / drive / null byte / reserved slug -> 403
      const forbiddenUrls = [
        "y7nt://plugins/my-plugin/../outside/secret.txt",
        "y7nt://plugins/my-plugin/%2e%2e/outside/secret.txt",
        "y7nt://plugins/my-plugin/sub\\..\\renderer.mjs",
        "y7nt://plugins/my-plugin/sub%5crenderer.mjs",
        "y7nt://plugins/my-plugin/C:/Windows/win.ini",
        "y7nt://plugins/my-plugin/renderer.mjs%00.png",
        "y7nt://plugins/../renderer.mjs",
        "y7nt://plugins/__proto__/renderer.mjs",
        "y7nt://plugins/con/renderer.mjs",
      ];
      for (const url of forbiddenUrls) {
        const res = await handler({ url });
        assert.equal(res.status, 403, `expected 403 for ${url}, got ${res.status}`);
      }

      // Symlink escape -> 403
      if (symlinkCreated === true) {
        const symRes = await handler({ url: "y7nt://plugins/my-plugin/escape.txt" });
        assert.equal(symRes.status, 403);
      } else if (symlinkCreated === "dir") {
        const symRes = await handler({ url: "y7nt://plugins/my-plugin/escape-dir/secret.txt" });
        assert.equal(symRes.status, 403);
      }
    } finally {
      cleanup();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("evicts realpath caches selectively by prefix and completely via clearSafeAssetCache & clearLocalProtocolCache", async () => {
    const { mod: schemeMod, cleanup } = await importTsModule(schemeSrc, "scheme");
    const tmp = makeTempDir();
    try {
      const dirA = join(tmp, "alpha");
      const dirB = join(tmp, "alpha-extra");
      mkdirSync(dirA, { recursive: true });
      mkdirSync(dirB, { recursive: true });
      writeFileSync(join(dirA, "a.js"), "a", "utf8");
      writeFileSync(join(dirB, "b.js"), "b", "utf8");

      // scheme-registry cache eviction
      schemeMod.clearSafeAssetCache();
      assert.equal(schemeMod.getSafeAssetCacheStats().size, 0);
      schemeMod.resolveSafeAssetPath(`y7nt://assets/alpha/a.js`, [tmp], { requireExists: true });
      schemeMod.resolveSafeAssetPath(`y7nt://assets/alpha-extra/b.js`, [tmp], { requireExists: true });
      const beforeSafe = schemeMod.getSafeAssetCacheStats().size;
      assert.ok(beforeSafe >= 3, `expected >= 3 cached entries, got ${beforeSafe}`);
      const evictedSafe = schemeMod.clearSafeAssetCache(dirA);
      assert.ok(evictedSafe >= 1, `expected prefix eviction >= 1, got ${evictedSafe}`);
      assert.ok(schemeMod.getSafeAssetCacheStats().size < beforeSafe);
      // Should NOT have evicted alpha-extra/b.js (dir prefix boundary check!)
      const remainingSafe = schemeMod.clearSafeAssetCache();
      assert.ok(remainingSafe >= 1, "alpha-extra entry should remain until full clear");
      assert.equal(schemeMod.getSafeAssetCacheStats().size, 0);

      // local-protocol cache eviction
      compat.clearLocalProtocolCache();
      assert.equal(compat.getLocalProtocolCacheStats().size, 0);
      compat.resolveLocalProtocolUrl(compat.pathToLocalProtocolUrl(join(dirA, "a.js")), {
        allowedRoots: [tmp],
      });
      compat.resolveLocalProtocolUrl(compat.pathToLocalProtocolUrl(join(dirB, "b.js")), {
        allowedRoots: [tmp],
      });
      const beforeLocal = compat.getLocalProtocolCacheStats().size;
      assert.ok(beforeLocal >= 3);
      const evictedLocal = compat.clearLocalProtocolCache(dirA);
      assert.ok(evictedLocal >= 1);
      assert.ok(compat.getLocalProtocolCacheStats().size < beforeLocal);
      const remainingLocal = compat.clearLocalProtocolCache();
      assert.ok(remainingLocal >= 1);
      assert.equal(compat.getLocalProtocolCacheStats().size, 0);
    } finally {
      cleanup();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("emits cache-control: no-store on executable/plugin assets over local:// and rejects invalid ?hmr=", async () => {
    const tmp = makeTempDir();
    try {
      const jsFile = join(tmp, "mod.mjs");
      const cssFile = join(tmp, "style.css");
      const pngFile = join(tmp, "pic.png");
      writeFileSync(jsFile, "export default 1;", "utf8");
      writeFileSync(cssFile, "body{}", "utf8");
      writeFileSync(pngFile, Buffer.from([137, 80, 78, 71]), "binary");

      const handler = compat.createLocalProtocolHandler({ allowedRoots: [tmp] });

      const jsRes = await handler(new Request(compat.pathToLocalProtocolUrl(jsFile)));
      assert.equal(jsRes.status, 200);
      assert.equal(jsRes.headers.get("cache-control"), "no-store");

      const cssRes = await handler(new Request(compat.pathToLocalProtocolUrl(cssFile)));
      assert.equal(cssRes.status, 200);
      assert.equal(cssRes.headers.get("cache-control"), "no-store");

      const pngRes = await handler(new Request(compat.pathToLocalProtocolUrl(pngFile)));
      assert.equal(pngRes.status, 200);
      assert.equal(pngRes.headers.get("cache-control"), null);

      const pngHmrRes = await handler(
        new Request(`${compat.pathToLocalProtocolUrl(pngFile)}?hmr=42`),
      );
      assert.equal(pngHmrRes.status, 200);
      assert.equal(pngHmrRes.headers.get("cache-control"), "no-store");

      const badHmrRes = await handler(
        new Request(`${compat.pathToLocalProtocolUrl(jsFile)}?hmr=abc`),
      );
      assert.equal(badHmrRes.status, 400);

      assert.throws(
        () =>
          compat.resolveLocalProtocolUrl(`${compat.pathToLocalProtocolUrl(jsFile)}?hmr=bad`, {
            allowedRoots: [tmp],
          }),
        /Invalid hmr query parameter/,
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("Phase 1: preload security, capability allowlist & byte budget", () => {
  it("keeps empty lazy preload < 15 KiB (target <= 11.5 KiB) with zero forbidden APIs", () => {
    const code = buildLivePreloadBundleCode({
      liteLoaderData: baseLiteLoaderData(),
      mode: "safe",
      plugins: [],
      installVueHelper: false,
      settingsUiUrl: "y7nt://internal/settings-ui.js",
    });
    const rawBytes = Buffer.byteLength(code, "utf8");
    const gzBytes = zlib.gzipSync(code).byteLength;
    assert.ok(rawBytes < 15 * 1024, `expected < 15 KiB, got ${rawBytes} B`);
    assert.ok(rawBytes <= 11.5 * 1024, `expected <= 11.5 KiB target, got ${rawBytes} B`);
    assert.ok(gzBytes > 0);
    assert.equal(/XMLHttpRequest/i.test(code), false);
    assert.equal(/\.sendSync\s*\(/.test(code), false);
    assert.equal(/\bsetInterval\s*\(/.test(code), false);
    assert.equal(code.includes("__y7ntActivatedRenderers"), false);
  });

  it("removes unscoped window.y7nt.invoke, public plugin() factory, and getRouterToken; adds copyRouterToken/reloadPlugin/relaunchQQ", async () => {
    const env = createPreloadSandbox();
    const y7nt = env.exposed.y7nt;
    assert.ok(y7nt);
    assert.equal(y7nt.invoke, undefined);
    assert.equal(y7nt.plugin, undefined);
    assert.equal(y7nt.settings.getRouterToken, undefined);

    await y7nt.settings.copyRouterToken();
    await y7nt.settings.reloadPlugin("demo");
    await y7nt.settings.relaunchQQ();
    assert.deepEqual(
      env.invoked.filter((x) => x.ch.startsWith("y7nt:settings:")),
      [
        { ch: "y7nt:settings:copyRouterToken", args: [] },
        { ch: "y7nt:settings:reloadPlugin", args: ["demo"] },
        { ch: "y7nt:settings:relaunchQQ", args: [] },
      ],
    );
  });

  it("enforces manifest ipcChannels allowlist and blocks forbidden host prefixes", async () => {
    let capturedToolkit;
    let receivedEvent;
    const env = createPreloadSandbox({
      modules: {
        "y7nt://plugins/p1/r.mjs?hmr=1": {
          activate(toolkit) {
            capturedToolkit = toolkit;
            const unsub = toolkit.on("p1:evt", (val) => {
              receivedEvent = val;
            });
            toolkit.on("y7nt:settings:secret", () => {
              receivedEvent = "FORBIDDEN";
            });
            toolkit.on("undeclared:evt", () => {
              receivedEvent = "UNDECLARED";
            });
            return unsub;
          },
        },
      },
    });

    env.emitIpc("y7nt:vnext:renderer-lifecycle", {
      action: "load",
      pluginId: "p1",
      url: "y7nt://plugins/p1/r.mjs?hmr=1",
      epoch: 1,
      ipcChannels: {
        invoke: [
          "p1:ping",
          "y7nt:settings:getState",
          "Y7NT:MARKET:install",
          "y7nt:ll:config:get",
          "y7nt:plugin:reload",
          "y7nt:vnext:renderer-ack",
          "bad channel",
          "",
          "x".repeat(129),
        ],
        events: ["p1:evt", "y7nt:settings:secret"],
      },
    });
    await waitTicks(40);
    assert.ok(capturedToolkit);

    // Allowed invoke works
    const res = await capturedToolkit.invoke("p1:ping", 42);
    assert.equal(res.ch, "p1:ping");
    assert.equal(await capturedToolkit.ipc.invoke("p1:ping", 7).then((r) => r.ch), "p1:ping");

    // Undeclared & forbidden channels rejected
    for (const ch of [
      "other:channel",
      "y7nt:settings:getState",
      "Y7NT:MARKET:install",
      "y7nt:ll:config:get",
      "y7nt:plugin:reload",
      "y7nt:vnext:renderer-ack",
      "bad channel",
      "",
      "x".repeat(129),
    ]) {
      await assert.rejects(() => capturedToolkit.invoke(ch), /IPC denied/);
    }

    // Allowed event delivers; forbidden/undeclared do not
    env.emitIpc("y7nt:settings:secret", "leak");
    env.emitIpc("undeclared:evt", "nope");
    assert.equal(receivedEvent, undefined);
    env.emitIpc("p1:evt", "hello");
    assert.equal(receivedEvent, "hello");
  });
});

describe("Phase 1: Renderer HMR lifecycle, epoch coalescing, timeout & hydration", () => {
  it("loads, reloads with AbortSignal + style sweep, coalesces stale epochs, and handles async supersede", async () => {
    const events = [];
    let releaseImport1;
    let releaseActivate2;
    let signal1;
    let signal2;
    const import1Gate = new Promise((r) => {
      releaseImport1 = r;
    });
    const activate2Gate = new Promise((r) => {
      releaseActivate2 = r;
    });

    const env = createPreloadSandbox({
      modules: {
        "y7nt://plugins/demo/r.mjs?hmr=1": {
          activate(_tk, opts) {
            signal1 = opts.signal;
            events.push("activate-1");
            return () => {
              events.push("dispose-1");
            };
          },
        },
        "y7nt://plugins/demo/r.mjs?hmr=2": {
          activate(_tk, opts) {
            signal2 = opts.signal;
            events.push("activate-2");
            return () => {
              events.push("dispose-2");
            };
          },
        },
        "y7nt://plugins/race/r.mjs?hmr=1": async () => {
          await import1Gate;
          return {
            activate() {
              events.push("race-activate-1-should-not-run");
            },
          };
        },
        "y7nt://plugins/race/r.mjs?hmr=2": {
          async activate(_tk, opts) {
            events.push("race-activate-2-start");
            await activate2Gate;
            events.push(`race-activate-2-end-aborted=${opts.signal.aborted}`);
            return () => {
              events.push("race-dispose-2-immediate");
            };
          },
        },
        "y7nt://plugins/race/r.mjs?hmr=3": {
          activate() {
            events.push("race-activate-3");
          },
        },
      },
    });

    const stylePlugin = env.makeStyleNode({ "data-y7nt-plugin": "demo" });
    const styleLegacy = env.makeStyleNode({ id: "legacy-demo-style" });
    const styleOther = env.makeStyleNode({ "data-y7nt-plugin": "other" });

    // Load epoch 1
    env.emitIpc("y7nt:vnext:renderer-lifecycle", {
      action: "load",
      pluginId: "demo",
      url: "y7nt://plugins/demo/r.mjs?hmr=1",
      epoch: 1,
    });
    await waitTicks(40);
    assert.deepEqual(events, ["activate-1"]);

    // Reload epoch 2 -> aborts signal1, disposes 1, sweeps demo styles (not other!)
    env.emitIpc("y7nt:vnext:renderer-lifecycle", {
      action: "reload",
      pluginId: "demo",
      url: "y7nt://plugins/demo/r.mjs?hmr=2",
      epoch: 2,
      legacyStyleSelectors: ["#legacy-demo-style"],
    });
    await waitTicks(40);
    assert.equal(signal1.aborted, true);
    assert.equal(signal2.aborted, false);
    assert.equal(stylePlugin.removed, true);
    assert.equal(styleLegacy.removed, true);
    assert.equal(styleOther.removed, false);
    assert.deepEqual(events, ["activate-1", "dispose-1", "activate-2"]);

    // Stale epoch 1 after epoch 2 is ignored (never calls activate-1 again)
    env.emitIpc("y7nt:vnext:renderer-lifecycle", {
      action: "reload",
      pluginId: "demo",
      url: "y7nt://plugins/demo/r.mjs?hmr=1",
      epoch: 1,
    });
    await waitTicks(30);
    assert.deepEqual(events, ["activate-1", "dispose-1", "activate-2"]);

    // Race test A: epoch 2 arrives while epoch 1 import() is in flight
    env.emitIpc("y7nt:vnext:renderer-lifecycle", {
      action: "load",
      pluginId: "race",
      url: "y7nt://plugins/race/r.mjs?hmr=1",
      epoch: 1,
    });
    env.emitIpc("y7nt:vnext:renderer-lifecycle", {
      action: "reload",
      pluginId: "race",
      url: "y7nt://plugins/race/r.mjs?hmr=2",
      epoch: 2,
    });
    releaseImport1();
    await waitTicks(40);
    assert.equal(events.includes("race-activate-1-should-not-run"), false);
    assert.equal(events.includes("race-activate-2-start"), true);

    // Race test B: epoch 3 arrives while epoch 2 async activate() is still running
    env.emitIpc("y7nt:vnext:renderer-lifecycle", {
      action: "reload",
      pluginId: "race",
      url: "y7nt://plugins/race/r.mjs?hmr=3",
      epoch: 3,
    });
    releaseActivate2();
    await waitTicks(50);
    assert.ok(events.includes("race-activate-2-end-aborted=true"));
    assert.ok(events.includes("race-dispose-2-immediate"));
    assert.ok(events.includes("race-activate-3"));
    assert.ok(env.acks.some((a) => a.pluginId === "demo" && a.epoch === 2 && a.ok));
  });

  it("enforces deactivate timeout and catches throwing disposers cleanly", async () => {
    const events = [];
    const env = createPreloadSandbox({
      deactivateTimeoutMs: 60,
      modules: {
        "y7nt://plugins/hang/r.mjs?hmr=1": {
          activate() {
            events.push("hang-activate-1");
            return () => new Promise(() => {}); // never resolves!
          },
        },
        "y7nt://plugins/hang/r.mjs?hmr=2": {
          activate() {
            events.push("hang-activate-2");
            return () => {
              throw new Error("boom in dispose");
            };
          },
        },
      },
    });

    env.emitIpc("y7nt:vnext:renderer-lifecycle", {
      action: "load",
      pluginId: "hang",
      url: "y7nt://plugins/hang/r.mjs?hmr=1",
      epoch: 1,
    });
    await waitTicks(30);
    assert.deepEqual(events, ["hang-activate-1"]);

    const t0 = Date.now();
    env.emitIpc("y7nt:vnext:renderer-lifecycle", {
      action: "reload",
      pluginId: "hang",
      url: "y7nt://plugins/hang/r.mjs?hmr=2",
      epoch: 2,
    });
    await waitTicks(140);
    const elapsed = Date.now() - t0;
    assert.deepEqual(events, ["hang-activate-1", "hang-activate-2"]);
    assert.ok(elapsed < 1000, `expected fast timeout, got ${elapsed} ms`);

    env.emitIpc("y7nt:vnext:renderer-lifecycle", {
      action: "unload",
      pluginId: "hang",
      epoch: 3,
    });
    await waitTicks(40);
    assert.ok(env.acks.some((a) => a.pluginId === "hang" && a.epoch === 3 && a.ok));
  });

  it("hydrates active renderers from y7nt:vnext:renderer-manifest on main window and skips lightweight windows", async () => {
    const hydrated = [];
    const mainEnv = createPreloadSandbox({
      location: { href: "app://./main", hash: "#/main", pathname: "/main", search: "" },
      manifest: [
        {
          pluginId: "hyd",
          url: "y7nt://plugins/hyd/r.mjs?hmr=5",
          epoch: 5,
          ipcChannels: { invoke: ["hyd:ok"] },
        },
      ],
      modules: {
        "y7nt://plugins/hyd/r.mjs?hmr=5": {
          activate(tk) {
            hydrated.push(typeof tk.invoke);
          },
        },
      },
    });
    await waitTicks(50);
    assert.deepEqual(hydrated, ["function"]);
    assert.ok(mainEnv.invoked.some((x) => x.ch === "y7nt:vnext:renderer-manifest"));

    const trayEnv = createPreloadSandbox({
      location: { href: "app://./tray", hash: "#/tray", pathname: "/tray", search: "" },
      manifest: [{ pluginId: "hyd", url: "y7nt://plugins/hyd/r.mjs?hmr=5", epoch: 5 }],
      modules: {
        "y7nt://plugins/hyd/r.mjs?hmr=5": {
          activate() {
            hydrated.push("TRAY-SHOULD-NOT-RUN");
          },
        },
      },
    });
    await waitTicks(40);
    assert.equal(trayEnv.invoked.some((x) => x.ch === "y7nt:vnext:renderer-manifest"), false);
    assert.deepEqual(hydrated, ["function"]);
  });

  it("cleans up signal, styles, and tracked toolkit.on listeners when activate() throws or unloads, and ignores same-epoch replay", async () => {
    let thrownSignal;
    let leakedHits = 0;
    let manualHits = 0;
    let replayActivations = 0;
    let manualUnsub;

    const env = createPreloadSandbox({
      modules: {
        "y7nt://plugins/boom/r.mjs?hmr=1": {
          async activate(tk, opts) {
            thrownSignal = opts.signal;
            env.makeStyleNode({ "data-y7nt-plugin": "boom" });
            env.makeStyleNode({ id: "boom-legacy" });
            tk.on("boom:evt", () => {
              leakedHits++;
            });
            throw new Error("activate failed");
          },
        },
        "y7nt://plugins/sub/r.mjs?hmr=1": {
          activate(tk) {
            replayActivations++;
            tk.on("sub:auto", () => {
              leakedHits++;
            });
            manualUnsub = tk.on("sub:manual", () => {
              manualHits++;
            });
          },
        },
      },
    });

    // 1. Rejected activate() aborts signal, sweeps plugin + legacy styles, removes tracked listener
    env.emitIpc("y7nt:vnext:renderer-lifecycle", {
      action: "load",
      pluginId: "boom",
      url: "y7nt://plugins/boom/r.mjs?hmr=1",
      epoch: 1,
      ipcChannels: { events: ["boom:evt"] },
      legacyStyleSelectors: ["#boom-legacy"],
    });
    await waitTicks(40);
    assert.equal(thrownSignal?.aborted, true);
    assert.equal(env.styleNodes.length, 0);
    env.emitIpc("boom:evt", "after-throw");
    assert.equal(leakedHits, 0);
    assert.ok(env.acks.some((a) => a.pluginId === "boom" && a.epoch === 1 && a.ok === false));

    // 2. Load sub at epoch 1; same-epoch replay must be ignored
    env.emitIpc("y7nt:vnext:renderer-lifecycle", {
      action: "load",
      pluginId: "sub",
      url: "y7nt://plugins/sub/r.mjs?hmr=1",
      epoch: 1,
      ipcChannels: { events: ["sub:auto", "sub:manual"] },
    });
    await waitTicks(40);
    assert.equal(replayActivations, 1);

    env.emitIpc("y7nt:vnext:renderer-lifecycle", {
      action: "reload",
      pluginId: "sub",
      url: "y7nt://plugins/sub/r.mjs?hmr=1",
      epoch: 1,
      ipcChannels: { events: ["sub:auto", "sub:manual"] },
    });
    await waitTicks(40);
    assert.equal(replayActivations, 1);

    // Events deliver while active; manual unsub works safely before unload
    env.emitIpc("sub:auto", 1);
    env.emitIpc("sub:manual", 1);
    assert.equal(leakedHits, 1);
    assert.equal(manualHits, 1);
    manualUnsub();
    env.emitIpc("sub:manual", 2);
    assert.equal(manualHits, 1);

    // Unload at epoch 2 auto-unsubscribes remaining toolkit.on listener (and calling manualUnsub again is a no-op)
    env.emitIpc("y7nt:vnext:renderer-lifecycle", {
      action: "unload",
      pluginId: "sub",
      epoch: 2,
    });
    await waitTicks(40);
    manualUnsub();
    env.emitIpc("sub:auto", 2);
    env.emitIpc("sub:manual", 3);
    assert.equal(leakedHits, 1);
    assert.equal(manualHits, 1);
  });
});

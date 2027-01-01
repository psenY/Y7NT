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
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";

import { createLocalProtocolHandler } from "../../compat-liteloader-v4/dist/index.mjs";

const require = createRequire(import.meta.url);
globalThis[Symbol.for("y7nt.launcher.testing")] = true;
const { startLiveLauncher, buildLivePreloadBundleCode } = require("../dist/launcher.cjs");
const { serializeVueHookSource } = require("../dist/electron/index.cjs");

function makeTempDir(prefix = "y7nt-parity-") {
  return mkdtempSync(join(tmpdir(), prefix));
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
  let nextWcId = 100;
  const appEmitter = new EventEmitter();
  let appReady = false;
  const ipcHandlers = new Map();
  const schemeFlushCalls = [];
  const switches = new Map();
  const allWindows = [];
  const constructorCalls = [];
  const openExternalCalls = [];
  const openPathCalls = [];

  class MockBrowserWindow extends EventEmitter {
    constructor(opts = {}) {
      super();
      constructorCalls.push({ opts, at: performance.now() });
      this.id = nextWinId++;
      this._url = opts.url ?? "app://./renderer/index.html#/main";
      this._destroyed = false;
      this.sent = [];
      const wc = new EventEmitter();
      wc.id = nextWcId++;
      wc.session = opts.session ?? sharedSession;
      wc.getURL = () => this._url;
      wc.getTitle = () => "QQ";
      wc.isDestroyed = () => this._destroyed;
      wc.send = (channel, ...args) => {
        this.sent.push({ channel, args });
      };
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

  const app = Object.assign(appEmitter, {
    isReady: () => appReady,
    whenReady: async () => {
      appReady = true;
      appEmitter.emit("ready");
    },
    commandLine: {
      hasSwitch: (name) => switches.has(name),
      getSwitchValue: (name) => switches.get(name) ?? "",
      appendSwitch: (name, value) => {
        switches.set(name, String(value ?? ""));
      },
    },
  });

  const electronModule = {
    BrowserWindow: MockBrowserWindow,
    app,
    protocol: {
      registerSchemesAsPrivileged: (schemes) => schemeFlushCalls.push(schemes),
    },
    ipcMain: {
      handle: (ch, fn) => ipcHandlers.set(ch, fn),
      removeHandler: (ch) => ipcHandlers.delete(ch),
      on() {},
      removeListener() {},
    },
    shell: {
      openExternal: async (url) => {
        openExternalCalls.push(url);
      },
      openPath: async (p) => {
        openPathCalls.push(p);
        return "";
      },
    },
  };

  return {
    electronModule,
    sharedSession,
    ipcHandlers,
    schemeFlushCalls,
    switches,
    constructorCalls,
    openExternalCalls,
    openPathCalls,
  };
}

function writePlugin(pluginsDir, folder, manifest, files = {}) {
  const dir = join(pluginsDir, folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    if (Buffer.isBuffer(content)) writeFileSync(full, content);
    else writeFileSync(full, content, "utf8");
  }
  return dir;
}

describe("llqqnt-v4-parity/protocol", () => {
  it("serves local://root/src/common/static/default.png (PNG 200), jails root/profile, and enforces allowMediaOutsideRoots", async () => {
    const rootDir = makeTempDir("y7nt-par-root-");
    const profileDir = makeTempDir("y7nt-par-prof-");
    const outsideDir = makeTempDir("y7nt-par-out-");
    try {
      const rootAsset = join(rootDir, "assets", "ok.txt");
      const profAsset = join(profileDir, "data", "cfg.json");
      mkdirSync(join(rootDir, "assets"), { recursive: true });
      mkdirSync(join(profileDir, "data"), { recursive: true });
      writeFileSync(rootAsset, "root-ok", "utf8");
      writeFileSync(profAsset, '{"ok":true}', "utf8");

      const pngPath = join(outsideDir, "wall.png");
      const jpgPath = join(outsideDir, "photo.jpg");
      const webpPath = join(outsideDir, "sticker.webp");
      const mp3Path = join(outsideDir, "bgm.mp3");
      const jsPath = join(outsideDir, "evil.js");
      const jsonPath = join(outsideDir, "secret.json");
      const txtPath = join(outsideDir, "secret.txt");
      const envPath = join(outsideDir, ".env");

      const tinyPng = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
        "base64",
      );
      writeFileSync(pngPath, tinyPng);
      writeFileSync(jpgPath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      writeFileSync(webpPath, Buffer.from("RIFFxxxxWEBP"));
      writeFileSync(mp3Path, Buffer.from("ID3"));
      writeFileSync(jsPath, "alert(1)", "utf8");
      writeFileSync(jsonPath, '{"token":"secret"}', "utf8");
      writeFileSync(txtPath, "secret", "utf8");
      writeFileSync(envPath, "TOKEN=secret", "utf8");

      const handler = createLocalProtocolHandler({
        allowedRoots: [profileDir],
        rootDir,
        profileDir,
        allowMediaOutsideRoots: true,
        virtualAssets: new Map([
          ["root/src/common/static/default.png", { body: tinyPng, contentType: "image/png" }],
        ]),
      });

      // Virtual fallback default.png
      const defRes = await handler(new Request("local://root/src/common/static/default.png"));
      assert.equal(defRes.status, 200);
      assert.equal(defRes.headers.get("content-type"), "image/png");
      const defBuf = Buffer.from(await defRes.arrayBuffer());
      assert.equal(defBuf[0], 0x89);
      assert.equal(defBuf[1], 0x50);

      // Jailed root & profile assets
      assert.equal((await handler(new Request("local://root/assets/ok.txt"))).status, 200);
      assert.equal((await handler(new Request("local://profile/data/cfg.json"))).status, 200);

      // Traversal blocked on root/profile (both raw .. and percent-encoded %2e%2e)
      assert.equal((await handler({ url: "local://root/../../etc/passwd" })).status, 403);
      assert.equal((await handler({ url: "local://root/%2e%2e/%2e%2e/etc/passwd" })).status, 403);
      assert.equal((await handler({ url: "local://profile/../secret.txt" })).status, 403);
      assert.equal((await handler({ url: "local://profile/%2e%2e/secret.txt" })).status, 403);

      // Symlink escape from root/profile blocked (when OS permits symlinks)
      let symlinkCreated = false;
      const escapeLink = join(rootDir, "escape.png");
      try {
        symlinkSync(jsPath, escapeLink);
        symlinkCreated = true;
      } catch {
        // Windows without Developer Mode may block symlinks
      }
      if (symlinkCreated) {
        assert.equal((await handler(new Request("local://root/escape.png"))).status, 403);
      }

      // allowMediaOutsideRoots: passive media allowed (200)
      const toLocal = (p) => `local:///${p.replace(/\\/g, "/")}`;
      for (const media of [pngPath, jpgPath, webpPath, mp3Path]) {
        const res = await handler(new Request(toLocal(media)));
        assert.equal(res.status, 200, `expected 200 for media ${media}`);
      }

      // allowMediaOutsideRoots: non-media blocked (403)
      for (const blocked of [jsPath, jsonPath, txtPath, envPath]) {
        const res = await handler(new Request(toLocal(blocked)));
        assert.equal(res.status, 403, `expected 403 for non-media ${blocked}`);
      }

      // Traversal outside roots blocked (403)
      const travUrl = toLocal(outsideDir) + "/../" + "wall.png";
      assert.equal((await handler({ url: travUrl })).status, 403);
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
      rmSync(profileDir, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });
});

describe("llqqnt-v4-parity/store-metadata-shell-and-hooks", () => {
  it("matches LLQQNT 1.4.1 disable polarity, delete 3-arg contract, boot deleting_plugins cleanup, package metadata, shell booleans, fetch-schemes, safe onLogin, and onBrowserWindowCreating", async () => {
    const profileDir = makeTempDir("y7nt-par-boot-");
    const pluginsDir = join(profileDir, "plugins");
    const dataDir = join(profileDir, "data");
    const llConfigDir = join(dataDir, "LiteLoader");
    const appDir = join(profileDir, "app");
    mkdirSync(llConfigDir, { recursive: true });
    mkdirSync(appDir, { recursive: true });

    // Sanitized QQ package.json with buildVersion
    writeFileSync(
      join(appDir, "package.json"),
      JSON.stringify({
        name: "qqnt",
        version: "9.9.33-51728",
        buildVersion: "51728",
      }),
      "utf8",
    );

    // Queued plugin slated for deletion on boot
    const stalePluginDir = writePlugin(pluginsDir, "stale-plugin", {
      manifest_version: 4,
      type: "extension",
      name: "Stale",
      slug: "stale-plugin",
      version: "1.0.0",
      platform: ["win32", "linux", "darwin"],
    });
    const staleDataDir = join(dataDir, "stale-plugin");
    mkdirSync(staleDataDir, { recursive: true });
    writeFileSync(join(staleDataDir, "config.json"), "{}", "utf8");

    // Target plugins for disable/delete tests
    const togglePluginDir = writePlugin(pluginsDir, "toggle-me", {
      manifest_version: 4,
      type: "extension",
      name: "Toggle Me",
      slug: "toggle-me",
      version: "1.0.0",
      platform: ["win32", "linux", "darwin"],
    });
    const toggleDataDir = join(dataDir, "toggle-me");
    mkdirSync(toggleDataDir, { recursive: true });
    writeFileSync(join(toggleDataDir, "keep.json"), '{"keep":true}', "utf8");

    const delSelfDir = writePlugin(pluginsDir, "del-self", {
      manifest_version: 4,
      type: "extension",
      name: "Del Self",
      slug: "del-self",
      version: "1.0.0",
      platform: ["win32", "linux", "darwin"],
    });
    const delSelfDataDir = join(dataDir, "del-self");
    mkdirSync(delSelfDataDir, { recursive: true });
    writeFileSync(join(delSelfDataDir, "persist.json"), '{"p":1}', "utf8");

    const delBothDir = writePlugin(pluginsDir, "del-both", {
      manifest_version: 4,
      type: "extension",
      name: "Del Both",
      slug: "del-both",
      version: "1.0.0",
      platform: ["win32", "linux", "darwin"],
    });
    const delBothDataDir = join(dataDir, "del-both");
    mkdirSync(delBothDataDir, { recursive: true });
    writeFileSync(join(delBothDataDir, "wipe.json"), '{"w":1}', "utf8");

    const hookEvents = [];
    globalThis.__y7ntParityEvents = hookEvents;

    writePlugin(
      pluginsDir,
      "hook-plugin",
      {
        manifest_version: 4,
        type: "extension",
        name: "Hook Plugin",
        slug: "hook-plugin",
        version: "1.0.0",
        platform: ["win32", "linux", "darwin"],
        injects: { main: "./main.js" },
      },
      {
        "main.js": `
          module.exports = {
            onBrowserWindowCreating(opts) {
              globalThis.__y7ntParityEvents.push({ type: "creating", title: opts && opts.title });
            },
            onBrowserWindowCreated(win) {
              globalThis.__y7ntParityEvents.push({ type: "created", id: win.id });
            },
            onLogin(uid) {
              globalThis.__y7ntParityEvents.push({ type: "onLogin", uid });
            },
          };
        `,
      },
    );

    const llConfigPath = join(llConfigDir, "config.json");
    writeFileSync(
      llConfigPath,
      JSON.stringify({
        enable_plugins: true,
        disabled_plugins: [],
        deleting_plugins: {
          "stale-plugin": {
            plugin_path: stalePluginDir,
            data_path: staleDataDir,
            delete_self: true,
            delete_data: true,
          },
        },
      }),
      "utf8",
    );

    const mock = createMockElectron();
    // Seed existing switch to test deduplication
    mock.electronModule.app.commandLine.appendSwitch("fetch-schemes", "app,local");
    const fakeCache = { electron: { exports: mock.electronModule } };
    const fakeRequire = (id) => (id === "electron" ? fakeCache.electron.exports : require(id));
    fakeRequire.resolve = (id) => (id === "electron" ? "electron" : require.resolve(id));
    fakeRequire.cache = fakeCache;

    const handle = startLiveLauncher({
      process: {
        execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
        argv: ["QQ.exe"],
        processType: "browser",
      },
      profileOverride: profileDir,
      resourcesPath: profileDir,
      securityProfile: "safe",
      chainToQQ: false,
      enableMilky: false,
      requireFn: fakeRequire,
    });

    try {
      await handle.ready;

      // 1. deleting_plugins executes automatically on boot
      assert.equal(existsSync(stalePluginDir), false, "queued stale plugin dir must be removed on boot");
      assert.equal(existsSync(staleDataDir), false, "queued stale data dir must be removed on boot");
      const afterBootCfg = JSON.parse(readFileSync(llConfigPath, "utf8"));
      assert.equal(afterBootCfg.deleting_plugins["stale-plugin"], undefined);

      // 2. LiteLoader.package metadata populated
      assert.equal(handle.liteLoader.package.qqnt.buildVersion, "51728");
      assert.equal(typeof handle.liteLoader.package.liteloader.repository.url, "string");
      assert.ok(handle.liteLoader.package.liteloader.repository.url.length > 0);

      // 3. app.commandLine fetch-schemes includes local & y7nt deduplicated
      const schemesRaw = mock.switches.get("fetch-schemes") ?? "";
      const schemeList = schemesRaw.split(",").filter(Boolean);
      assert.ok(schemeList.includes("app"));
      assert.ok(schemeList.includes("local"));
      assert.ok(schemeList.includes("y7nt"));
      assert.equal(new Set(schemeList).size, schemeList.length, "fetch-schemes must be deduplicated");

      // 4. disable(slug, false) disables; disable(slug, true) enables (LLQQNT 1.4.1 polarity)
      assert.equal(handle.liteLoader.api.plugin.disable("toggle-me", false), true);
      let cfg = JSON.parse(readFileSync(llConfigPath, "utf8"));
      assert.equal(cfg.disabled_plugins.includes("toggle-me"), true);
      assert.equal(handle.liteLoader.api.plugin.disable("toggle-me", true), true);
      cfg = JSON.parse(readFileSync(llConfigPath, "utf8"));
      assert.equal(cfg.disabled_plugins.includes("toggle-me"), false);

      // 5. delete(slug, [false, false], false) is a strict NO-OP
      assert.equal(handle.liteLoader.api.plugin.delete("toggle-me", [false, false], false), true);
      cfg = JSON.parse(readFileSync(llConfigPath, "utf8"));
      assert.equal(existsSync(togglePluginDir), true);
      assert.equal(existsSync(toggleDataDir), true);
      assert.equal(cfg.disabled_plugins.includes("toggle-me"), false);
      assert.equal(cfg.deleting_plugins["toggle-me"], undefined);

      // 6. delete(slug, [true, false], true) removes plugin dir only
      assert.equal(handle.liteLoader.api.plugin.delete("del-self", [true, false], true), true);
      assert.equal(existsSync(delSelfDir), false);
      assert.equal(existsSync(delSelfDataDir), true);

      // 7. delete(slug, [true, true], true) removes plugin + data dirs
      assert.equal(handle.liteLoader.api.plugin.delete("del-both", [true, true], true), true);
      assert.equal(existsSync(delBothDir), false);
      assert.equal(existsSync(delBothDataDir), false);

      // 8. openExternal / openPath return Promise<boolean>
      assert.equal(await handle.liteLoader.api.openExternal("https://example.com"), true);
      assert.equal(await handle.liteLoader.api.openPath(profileDir), true);
      assert.equal(await handle.liteLoader.api.openPath(join(profileDir, "..", "outside")), false);

      // 9. default.png served via real launcher local:// handler
      const el = fakeRequire("electron");
      const win = new el.BrowserWindow({ title: "ParityWin", url: "app://./renderer/index.html#/main" });
      const localHandler = mock.sharedSession.protocol.registeredSchemes.get("local");
      const defRes = await localHandler({ url: "local://root/src/common/static/default.png" });
      assert.equal(defRes.status, 200);
      assert.equal(defRes.headers.get("content-type"), "image/png");

      // 10. onBrowserWindowCreating invoked BEFORE BrowserWindow creation (and before onBrowserWindowCreated)
      const creatingIdx = hookEvents.findIndex((e) => e.type === "creating" && e.title === "ParityWin");
      const createdIdx = hookEvents.findIndex((e) => e.type === "created" && e.id === win.id);
      assert.ok(creatingIdx >= 0, "onBrowserWindowCreating must fire");
      assert.ok(createdIdx > creatingIdx, "onBrowserWindowCreating must precede onBrowserWindowCreated");

      // 11. safe mode fires onLogin(uid) via targeted O(1) onIpcSendEvents with zero wrapper.node hook
      assert.equal(handle.wrapperHooked(), false);
      assert.equal(handle.securityProfile, "safe");
      win.webContents.send(
        "RM_IPCFROM_MAIN2",
        { peerId: 2 },
        { cmdName: "nodeIKernelSessionListener/onSessionInitComplete", payload: { uid: "u_safe_42" } },
      );
      const loginDeadline = Date.now() + 2000;
      while (
        hookEvents.filter((e) => e.type === "onLogin").length === 0 &&
        Date.now() < loginDeadline
      ) {
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.deepEqual(
        hookEvents.filter((e) => e.type === "onLogin"),
        [{ type: "onLogin", uid: "u_safe_42" }],
      );

      // 12. compat-ipc string[] array overload & onIpcSend / onIpcReceive observers + shared disposer
      const seenSend = [];
      const seenRecv = [];
      const seenMulti = [];
      const offSend = handle.ipcInterceptor.onIpcSend("CHAN_A", (ch, ...args) => {
        seenSend.push({ ch, args });
      });
      const offRecv = handle.ipcInterceptor.onIpcReceive("CHAN_B", (ch, ...args) => {
        seenRecv.push({ ch, args });
      });
      const offMulti = handle.ipcInterceptor.onIpcSendEvents(["evt/one", "evt/two"], (ch, ...args) => {
        seenMulti.push({ ch, cmd: args[1]?.cmdName });
      });

      win.webContents.send("CHAN_A", 123);
      win.webContents.send("RM_IPCFROM_MAIN2", {}, { cmdName: "evt/one" });
      win.webContents.send("RM_IPCFROM_MAIN2", {}, { cmdName: "evt/two" });
      await handle.host.electron.ipc.emit({
        channel: "CHAN_B",
        direction: "up",
        args: [{ ok: true }],
        timestamp: Date.now(),
      });

      assert.equal(seenSend.length, 1);
      assert.equal(seenRecv.length, 1);
      assert.deepEqual(
        seenMulti.map((x) => x.cmd),
        ["evt/one", "evt/two"],
      );

      // Single shared disposer removes all array targets at once
      offSend();
      offRecv();
      offMulti();
      win.webContents.send("CHAN_A", 456);
      win.webContents.send("RM_IPCFROM_MAIN2", {}, { cmdName: "evt/one" });
      win.webContents.send("RM_IPCFROM_MAIN2", {}, { cmdName: "evt/two" });
      await handle.host.electron.ipc.emit({
        channel: "CHAN_B",
        direction: "up",
        args: [{ ok: false }],
        timestamp: Date.now(),
      });
      assert.equal(seenSend.length, 1);
      assert.equal(seenRecv.length, 1);
      assert.equal(seenMulti.length, 2);

      win.close();
    } finally {
      await handle.dispose();
      delete globalThis.__y7ntParityEvents;
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

describe("llqqnt-v4-parity/preload-and-renderer-order", () => {
  const baseData = {
    versions: { y7nt: "1.0.0", qqnt: "9.9.33" },
    os: { platform: "win32" },
    package: {
      liteloader: { name: "LiteLoaderQQNT", version: "4.0.0", repository: { url: "https://github.com/LiteLoaderQQNT/LiteLoaderQQNT" } },
      qqnt: { version: "9.9.33", buildVersion: "51728" },
    },
    path: { root: "C:\\y7nt", profile: "C:\\profile", data: "C:\\profile\\data", plugins: "C:\\profile\\plugins" },
    plugins: {},
  };

  it("provides per-plugin __filename, __dirname, and relative require('./helper') for both Windows and POSIX paths", () => {
    const bundle = buildLivePreloadBundleCode({
      liteLoaderData: baseData,
      mode: "gui",
      y7ntVersion: "1.0.0",
      installVueHelper: false,
      settingsUiUrl: "y7nt://internal/settings-ui.js",
      plugins: [
        {
          slug: "win-plug",
          filename: "C:\\plugins\\win-plug\\src\\preload.js",
          dirname: "C:\\plugins\\win-plug\\src",
          preloadSource: `
            const helper = require("./helper");
            const shared = require("../shared");
            globalThis.__winResult = { __filename, __dirname, helper, shared };
          `,
        },
        {
          slug: "posix-plug",
          filename: "/opt/plugins/posix-plug/src/preload.js",
          dirname: "/opt/plugins/posix-plug/src",
          preloadSource: `
            const helper = require("./helper");
            const shared = require("../shared");
            globalThis.__posixResult = { __filename, __dirname, helper, shared };
          `,
        },
      ],
    });

    const requiredIds = [];
    const sandbox = {
      Symbol, Object, Array, Set, Map, Promise, Error, JSON, console,
      location: { hash: "#/main", pathname: "/index.html" },
      require(id) {
        requiredIds.push(id);
        if (id === "electron") {
          return {
            contextBridge: { exposeInMainWorld() {} },
            ipcRenderer: { invoke: async () => true },
          };
        }
        return { resolved: id };
      },
      document: {
        readyState: "complete",
        head: { appendChild() {} },
        createElement: (tag) => ({ tag }),
        addEventListener() {},
      },
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    vm.runInNewContext(bundle, sandbox);

    assert.equal(sandbox.__winResult.__filename, "C:\\plugins\\win-plug\\src\\preload.js");
    assert.equal(sandbox.__winResult.__dirname, "C:\\plugins\\win-plug\\src");
    assert.deepEqual({ ...sandbox.__winResult.helper }, { resolved: "C:\\plugins\\win-plug\\src\\helper" });
    assert.deepEqual({ ...sandbox.__winResult.shared }, { resolved: "C:\\plugins\\win-plug\\shared" });

    assert.equal(sandbox.__posixResult.__filename, "/opt/plugins/posix-plug/src/preload.js");
    assert.equal(sandbox.__posixResult.__dirname, "/opt/plugins/posix-plug/src");
    assert.deepEqual({ ...sandbox.__posixResult.helper }, { resolved: "/opt/plugins/posix-plug/src/helper" });
    assert.deepEqual({ ...sandbox.__posixResult.shared }, { resolved: "/opt/plugins/posix-plug/shared" });
  });

  it("chains renderer ESM imports sequentially in topological order via __y7ntRChain and wires vueHookSource when enabled", async () => {
    const vueHookSource = serializeVueHookSource();
    const bundle = buildLivePreloadBundleCode({
      liteLoaderData: baseData,
      mode: "gui",
      y7ntVersion: "1.0.0",
      installVueHelper: true,
      vueHookSource,
      settingsUiUrl: "y7nt://internal/settings-ui.js",
      perfBoost: true,
      plugins: [
        { slug: "dep-first", rendererUrl: "local:///p1.js" },
        { slug: "dep-second", rendererUrl: "local:///p2.js" },
        { slug: "dep-third", rendererUrl: "local:///p3.js" },
      ],
    });

    const executedScripts = [];
    const sandbox = {
      Symbol, Object, Array, Set, Map, Promise, Error, JSON, console,
      location: { hash: "#/main", pathname: "/index.html" },
      require(id) {
        if (id === "electron") {
          return {
            contextBridge: { exposeInMainWorld() {} },
            ipcRenderer: { invoke: async () => true },
            webFrame: {
              executeJavaScript: (code) => {
                executedScripts.push(code);
                return Promise.resolve();
              },
            },
          };
        }
        throw new Error(`unexpected require: ${id}`);
      },
      document: {
        readyState: "complete",
        head: { appendChild() {} },
        createElement: (tag) => ({ tag }),
        addEventListener() {},
      },
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    vm.runInNewContext(bundle, sandbox);

    const vueIdx = executedScripts.findIndex((s) => s.includes("y7nt.vue.hook.installed"));
    const helperIdx = executedScripts.findIndex((s) => s.includes("__y7ntVueMountRegistry"));
    const chainIdx = executedScripts.findIndex((s) => s.includes("__y7ntRChain"));
    assert.ok(vueIdx >= 0, "vueHookSource must be executed on #/main");
    assert.ok(helperIdx > vueIdx, "vueHelper must run after vueHookSource");
    assert.ok(chainIdx > helperIdx, "renderer ESM chain must run after vueHookSource & helper");

    const chainCode = executedScripts[chainIdx];
    const p1Pos = chainCode.indexOf("local:///p1.js");
    const p2Pos = chainCode.indexOf("local:///p2.js");
    const p3Pos = chainCode.indexOf("local:///p3.js");
    assert.ok(p1Pos > 0 && p2Pos > p1Pos && p3Pos > p2Pos, "imports must be chained in exact topological order");
    assert.ok(chainCode.includes("p=p.then("), "must sequence imports via promise chaining");
  });
});

describe("llqqnt-v4-parity/v08-registry-89-fixes", () => {
  it("resolves thumbnail manifest alias (thumb wins), keeps main-process LiteLoader.api mutable, satisfies semver >= 1.2.0, exposes allowServiceWorkers on local://, and preserves webContents._events", async () => {
    const profileDir = makeTempDir("y7nt-par-v08-");
    const pluginsDir = join(profileDir, "plugins");
    const dataDir = join(profileDir, "data");
    mkdirSync(join(dataDir, "LiteLoader"), { recursive: true });
    writeFileSync(
      join(dataDir, "LiteLoader", "config.json"),
      JSON.stringify({ enable_plugins: true, disabled_plugins: [], deleting_plugins: {} }),
      "utf8",
    );

    const tinyPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
      "base64",
    );

    // Plugin using non-standard `thumbnail` only
    writePlugin(
      pluginsDir,
      "thumb-alias-only",
      {
        manifest_version: 4,
        type: "extension",
        name: "Thumb Alias Only",
        slug: "thumb-alias-only",
        version: "1.0.0",
        thumbnail: "./assets/alias.png",
        platform: ["win32", "linux", "darwin"],
        injects: { renderer: "./renderer.js" },
      },
      {
        "renderer.js": "export const ok = true;",
        "assets/alias.png": tinyPng,
      },
    );

    // Plugin with both `thumb` and `thumbnail` (`thumb` must win)
    writePlugin(
      pluginsDir,
      "thumb-both",
      {
        manifest_version: 4,
        type: "extension",
        name: "Thumb Both",
        slug: "thumb-both",
        version: "1.0.0",
        thumb: "./assets/canonical.png",
        thumbnail: "./assets/legacy.png",
        platform: ["win32", "linux", "darwin"],
        injects: { renderer: "./renderer.js" },
      },
      {
        "renderer.js": "export const ok = true;",
        "assets/canonical.png": tinyPng,
        "assets/legacy.png": tinyPng,
      },
    );

    // Framework plugin mimicking CheckUpdateModule mutating globalThis.LiteLoader.api
    writePlugin(
      pluginsDir,
      "check-update-mock",
      {
        manifest_version: 4,
        type: "framework",
        name: "CheckUpdateMock",
        slug: "LiteLoaderQQNT_CheckUpdateModule",
        version: "1.0.0",
        platform: ["win32", "linux", "darwin"],
        injects: { main: "./main.js" },
      },
      {
        "main.js": `
          const ll = globalThis.LiteLoader;
          ll.api.registerCompFunc = () => "registered";
          ll.api.useMirrors = () => true;
          ll.api.setMinLoaderVer = () => true;
          ll.api.checkUpdate = async () => false;
          ll.api.downloadUpdate = async () => false;
          ll.api.showRelaunchDialog = () => {};
          module.exports = {};
        `,
      },
    );

    const mock = createMockElectron();
    const fakeCache = { electron: { exports: mock.electronModule } };
    const fakeRequire = (id) => (id === "electron" ? fakeCache.electron.exports : require(id));
    fakeRequire.resolve = (id) => (id === "electron" ? "electron" : require.resolve(id));
    fakeRequire.cache = fakeCache;

    const handle = startLiveLauncher({
      process: {
        execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
        argv: ["QQ.exe"],
        processType: "browser",
      },
      profileOverride: profileDir,
      resourcesPath: profileDir,
      securityProfile: "safe",
      chainToQQ: false,
      enableMilky: false,
      requireFn: fakeRequire,
    });

    try {
      await handle.ready;

      // 1. Raw manifest keys preserved on LiteLoader.plugins
      const aliasManifest = handle.liteLoader.plugins["thumb-alias-only"].manifest;
      assert.equal(aliasManifest.thumbnail, "./assets/alias.png");
      assert.equal(aliasManifest.thumb, undefined);

      const bothManifest = handle.liteLoader.plugins["thumb-both"].manifest;
      assert.equal(bothManifest.thumb, "./assets/canonical.png");
      assert.equal(bothManifest.thumbnail, "./assets/legacy.png");

      // 2. Preload bundle renderer entries resolve `thumbnail` fallback and prefer `thumb`
      const bundleCode = readFileSync(handle.bundlePath, "utf8");
      const match = bundleCode.match(/var __rendererEntries = (\[.*?\]);/s);
      assert.ok(match, "__rendererEntries must be present in preload bundle");
      const entries = JSON.parse(match[1]);
      const aliasEntry = entries.find((e) => e.slug === "thumb-alias-only");
      const bothEntry = entries.find((e) => e.slug === "thumb-both");
      assert.ok(aliasEntry?.thumb.startsWith("local:///") && aliasEntry.thumb.endsWith("/assets/alias.png"));
      assert.ok(bothEntry?.thumb.startsWith("local:///") && bothEntry.thumb.endsWith("/assets/canonical.png"));

      // 3. Main-process globalThis.LiteLoader & LiteLoader.api are mutable/extensible
      assert.equal(Object.isFrozen(globalThis.LiteLoader), false);
      assert.equal(Object.isFrozen(globalThis.LiteLoader.api), false);
      assert.equal(globalThis.LiteLoader.api.registerCompFunc(), "registered");
      assert.equal(typeof globalThis.LiteLoader.api.useMirrors, "function");
      assert.equal(typeof globalThis.LiteLoader.api.setMinLoaderVer, "function");
      assert.equal(typeof globalThis.LiteLoader.api.checkUpdate, "function");
      assert.equal(typeof globalThis.LiteLoader.api.downloadUpdate, "function");
      assert.equal(typeof globalThis.LiteLoader.api.showRelaunchDialog, "function");

      // 4. LiteLoader.versions.liteloader satisfies semver >= 1.2.0
      const llVer = String(globalThis.LiteLoader.versions.liteloader);
      const majorMatch = llVer.match(/^(\d+)\.(\d+)\.(\d+)/);
      assert.ok(majorMatch, `expected semver-like version, got ${llVer}`);
      assert.ok(Number(majorMatch[1]) >= 4, `expected major >= 4, got ${llVer}`);

      // 5. allowServiceWorkers: true present on LOCAL_SCHEME_PRIVILEGES
      const localSpec = handle.host.electron.schemes.listSchemes().find((s) => s.scheme === "local");
      assert.ok(localSpec, "local scheme must be registered");
      assert.equal(localSpec.privileges.allowServiceWorkers, true);

      // 6. webContents._events["-ipc-message"] remains intact & wrappable after attachWebContents
      const el = fakeRequire("electron");
      const win = new el.BrowserWindow({ title: "WcEvents", url: "app://./renderer/index.html#/main" });
      const seen = [];
      win.webContents.on("-ipc-message", (_ev, ch, payload) => {
        seen.push({ ch, payload });
      });
      const origSlot = win.webContents._events["-ipc-message"];
      assert.equal(typeof origSlot, "function");
      win.webContents._events["-ipc-message"] = function (ev, ch, payload) {
        return origSlot.call(this, ev, ch, `wrapped:${payload}`);
      };
      win.webContents.emit("-ipc-message", { sender: win.webContents }, "TEST_CH", "hi");
      assert.deepEqual(seen, [{ ch: "TEST_CH", payload: "wrapped:hi" }]);
      win.close();
    } finally {
      await handle.dispose();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

describe("llqqnt-v4-parity/wave2-security-install-cache-and-shadow", () => {
  it("enforces slug traversal in config API, blocks openExternal unsafe schemes, evicts config cache on delete, and exposes plugin metadata in settings state", async () => {
    const profileDir = makeTempDir("y7nt-par-w2-");
    const outsideDir = makeTempDir("y7nt-par-w2-out-");
    const pluginsDir = join(profileDir, "plugins");
    const dataDir = join(profileDir, "data");
    mkdirSync(join(dataDir, "LiteLoader"), { recursive: true });
    writeFileSync(
      join(dataDir, "LiteLoader", "config.json"),
      JSON.stringify({ enable_plugins: true, disabled_plugins: [], deleting_plugins: {} }),
      "utf8",
    );

    const tinyPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
      "base64",
    );

    // Plugin with rich metadata & thumbnail alias
    writePlugin(
      pluginsDir,
      "meta-plugin",
      {
        manifest_version: 4,
        type: "extension",
        name: "Meta Plugin",
        slug: "meta-plugin",
        version: "2.0.0",
        authors: [{ name: "Alice", link: "https://example.com" }],
        repository: { repo: "alice/meta-plugin", branch: "main" },
        dependencies: ["ipc_interceptor"],
        thumbnail: "./thumb.png",
        platform: ["win32", "linux", "darwin"],
      },
      { "thumb.png": tinyPng },
    );

    // Plugin slated for immediate delete + data cache eviction test
    const delDir = writePlugin(pluginsDir, "evict-me", {
      manifest_version: 4,
      type: "extension",
      name: "Evict Me",
      slug: "evict-me",
      version: "1.0.0",
      platform: ["win32", "linux", "darwin"],
    });
    const delDataDir = join(dataDir, "evict-me");
    mkdirSync(delDataDir, { recursive: true });
    writeFileSync(join(delDataDir, "config.json"), '{"old":true}', "utf8");

    // Symlinked parent dir inside profile pointing outside (for non-existent child escape test)
    const linkDir = join(profileDir, "escape-link");
    let linkCreated = false;
    try {
      symlinkSync(outsideDir, linkDir, process.platform === "win32" ? "junction" : "dir");
      linkCreated = true;
    } catch {
      // Ignore if OS denies symlink/junction
    }

    const mock = createMockElectron();
    const fakeCache = { electron: { exports: mock.electronModule } };
    const fakeRequire = (id) => (id === "electron" ? fakeCache.electron.exports : require(id));
    fakeRequire.resolve = (id) => (id === "electron" ? "electron" : require.resolve(id));
    fakeRequire.cache = fakeCache;

    const handle = startLiveLauncher({
      process: {
        execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
        argv: ["QQ.exe"],
        processType: "browser",
      },
      profileOverride: profileDir,
      resourcesPath: profileDir,
      securityProfile: "safe",
      chainToQQ: false,
      enableMilky: false,
      requireFn: fakeRequire,
    });

    try {
      await handle.ready;

      // 1. config.get / config.set block traversal slugs
      const sentinel = join(profileDir, "escaped-config.json");
      for (const bad of ["../../escaped", "../escaped", "a/b", "a\\b", ".", "..", "bad\0slug"]) {
        const res = handle.liteLoader.api.config.get(bad, { fallback: 1 });
        assert.deepEqual(res, { fallback: 1 });
        assert.equal(handle.liteLoader.api.config.set(bad, { hacked: true }), false);
      }
      assert.equal(existsSync(sentinel), false);

      // 2. openPath blocks non-existent path inside symlinked parent escaping root
      if (linkCreated) {
        const nonExistentEscape = join(linkDir, "nonexistent-subdir", "file.txt");
        assert.equal(await handle.liteLoader.api.openPath(nonExistentEscape), false);
      }

      // 3. openExternal allows http/https/mailto and blocks file/ms-settings/javascript/custom
      assert.equal(await handle.liteLoader.api.openExternal("https://example.com"), true);
      assert.equal(await handle.liteLoader.api.openExternal("http://example.com"), true);
      assert.equal(await handle.liteLoader.api.openExternal("mailto:user@example.com"), true);
      for (const blocked of [
        "file:///C:/Windows/win.ini",
        "ms-settings:developers",
        "javascript:alert(1)",
        "customscheme://payload",
        "not-a-url",
      ]) {
        assert.equal(await handle.liteLoader.api.openExternal(blocked), false, `must block ${blocked}`);
      }
      assert.deepEqual(mock.openExternalCalls, [
        "https://example.com/",
        "http://example.com/",
        "mailto:user@example.com",
      ]);

      // 4. In-memory LiteLoader.plugins[slug].disabled updates on disable()
      assert.equal(handle.liteLoader.plugins["meta-plugin"].disabled, false);
      handle.liteLoader.api.plugin.disable("meta-plugin", false);
      assert.equal(handle.liteLoader.plugins["meta-plugin"].disabled, true);
      handle.liteLoader.api.plugin.disable("meta-plugin", true);
      assert.equal(handle.liteLoader.plugins["meta-plugin"].disabled, false);

      // 5. buildSettingsPluginList exposes authors, repository, dependencies, thumb
      const getState = mock.ipcHandlers.get("y7nt:settings:getState");
      assert.equal(typeof getState, "function");
      const state = getState({});
      const metaEntry = state.plugins.find((p) => p.slug === "meta-plugin");
      assert.ok(metaEntry);
      assert.deepEqual(metaEntry.authors, [{ name: "Alice", link: "https://example.com" }]);
      assert.deepEqual(metaEntry.repository, { repo: "alice/meta-plugin", branch: "main" });
      assert.deepEqual(metaEntry.dependencies, ["ipc_interceptor"]);
      assert.ok(metaEntry.thumb.startsWith("local:///") && metaEntry.thumb.endsWith("/thumb.png"));

      // 6. Config cache evicted on immediate delete so deleted config is NOT resurrected on flush
      assert.equal(handle.liteLoader.api.config.set("evict-me", { dirty: true }), true);
      assert.equal(handle.liteLoader.api.plugin.delete("evict-me", [true, true], true), true);
      assert.equal(existsSync(delDir), false);
      assert.equal(existsSync(delDataDir), false);
      assert.equal(handle.liteLoader.plugins["evict-me"], undefined);
      await new Promise((r) => setTimeout(r, 120));
      assert.equal(existsSync(join(delDataDir, "config.json")), false, "deleted plugin config must NOT be resurrected");
    } finally {
      await handle.dispose();
      assert.equal(existsSync(join(delDataDir, "config.json")), false, "exit flush must NOT resurrect deleted config");
      rmSync(profileDir, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("installs atomically (cleans stale files, skips symlinks, validates manifest v4) and hardens zip extraction", async () => {
    const profileDir = makeTempDir("y7nt-par-install-");
    const srcRoot = makeTempDir("y7nt-par-src-");
    const pluginsDir = join(profileDir, "plugins");
    mkdirSync(join(profileDir, "data", "LiteLoader"), { recursive: true });
    writeFileSync(
      join(profileDir, "data", "LiteLoader", "config.json"),
      JSON.stringify({ enable_plugins: true, disabled_plugins: [], deleting_plugins: {} }),
      "utf8",
    );

    // Seed existing v1 plugin with a stale file that v2 does NOT include
    writePlugin(
      pluginsDir,
      "atomic-demo",
      {
        manifest_version: 4,
        type: "extension",
        name: "Atomic Demo",
        slug: "atomic-demo",
        version: "1.0.0",
        platform: ["win32", "linux", "darwin"],
      },
      { "stale.txt": "remove-me", "index.js": "// v1" },
    );

    // Prepare v2 folder with a symlink inside (symlink should be skipped)
    const v2Dir = join(srcRoot, "atomic-v2");
    writePlugin(
      srcRoot,
      "atomic-v2",
      {
        manifest_version: 4,
        type: "extension",
        name: "Atomic Demo",
        slug: "atomic-demo",
        version: "2.0.0",
        platform: ["win32", "linux", "darwin"],
      },
      { "index.js": "// v2" },
    );
    const outsideSecret = join(srcRoot, "secret.txt");
    writeFileSync(outsideSecret, "SECRET", "utf8");
    let createdSym = false;
    try {
      symlinkSync(outsideSecret, join(v2Dir, "evil-link.txt"));
      createdSym = true;
    } catch {
      // Ignore when OS blocks file symlinks
    }

    // Invalid manifest (missing version)
    const invalidDir = join(srcRoot, "invalid-plug");
    mkdirSync(invalidDir, { recursive: true });
    writeFileSync(
      join(invalidDir, "manifest.json"),
      JSON.stringify({ manifest_version: 4, slug: "atomic-demo", name: "Bad" }),
      "utf8",
    );

    // Mock major.node internal_admzip for zip-security unit checks
    let mockZipEntries = [];
    let mockZipExtractFn = () => {};
    const mock = createMockElectron();
    const fakeCache = { electron: { exports: mock.electronModule } };
    const fakeRequire = (id) => {
      if (id === "electron") return fakeCache.electron.exports;
      if (id === "major.node") {
        return {
          internal_admzip: class {
            getEntries() {
              return mockZipEntries;
            }
            extractAllTo(dest) {
              mockZipExtractFn(dest);
            }
          },
        };
      }
      return require(id);
    };
    fakeRequire.resolve = (id) => (id === "electron" ? "electron" : require.resolve(id));
    fakeRequire.cache = fakeCache;

    const handle = startLiveLauncher({
      process: {
        execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
        argv: ["QQ.exe"],
        processType: "browser",
      },
      profileOverride: profileDir,
      resourcesPath: profileDir,
      securityProfile: "safe",
      chainToQQ: false,
      enableMilky: false,
      requireFn: fakeRequire,
    });

    try {
      await handle.ready;
      const installIpc = mock.ipcHandlers.get("y7nt:settings:installPlugin");

      // 1. Invalid manifest v4 rejected & existing v1 preserved
      const badRes = await installIpc({}, invalidDir);
      assert.equal(badRes.ok, false);
      assert.equal(existsSync(join(pluginsDir, "atomic-demo", "stale.txt")), true);

      // 2. Atomic v2 install cleans stale.txt, skips symlink, updates LiteLoader.plugins
      const okRes = await installIpc({}, v2Dir);
      assert.equal(okRes.ok, true);
      assert.equal(okRes.version, "2.0.0");
      assert.equal(existsSync(join(pluginsDir, "atomic-demo", "stale.txt")), false);
      assert.equal(readFileSync(join(pluginsDir, "atomic-demo", "index.js"), "utf8"), "// v2");
      if (createdSym) {
        assert.equal(existsSync(join(pluginsDir, "atomic-demo", "evil-link.txt")), false);
      }
      assert.equal(handle.liteLoader.plugins["atomic-demo"].manifest.version, "2.0.0");

      // 3. Hardened zip extraction: 2-level unwrap + __MACOSX ignored
      const dummyZip = join(srcRoot, "two-level.zip");
      writeFileSync(dummyZip, "PK", "utf8");
      mockZipEntries = [
        { entryName: "__MACOSX/._manifest.json", header: { size: 10, attr: 0 } },
        { entryName: "__MACOSX/repo/manifest.json", header: { size: 10, attr: 0 } },
        { entryName: "repo-v1/dist/manifest.json", header: { size: 100, attr: 0 } },
      ];
      mockZipExtractFn = (dest) => {
        writePlugin(join(dest, "__MACOSX"), "repo", { manifest_version: 4, slug: "fake", name: "Fake", version: "0.0.1", platform: ["win32"] });
        writePlugin(join(dest, "repo-v1"), "dist", {
          manifest_version: 4,
          type: "extension",
          slug: "two-level-plug",
          name: "Two Level",
          version: "1.2.3",
          platform: ["win32", "linux", "darwin"],
        });
      };
      const zipOk = await installIpc({}, dummyZip);
      assert.equal(zipOk.ok, true);
      assert.equal(zipOk.slug, "two-level-plug");

      // 4. Ambiguous multi-manifest zip rejected
      mockZipEntries = [
        { entryName: "a/manifest.json", header: { size: 10, attr: 0 } },
        { entryName: "b/manifest.json", header: { size: 10, attr: 0 } },
      ];
      mockZipExtractFn = (dest) => {
        writePlugin(dest, "a", { manifest_version: 4, slug: "a", name: "A", version: "1.0.0", platform: ["win32"] });
        writePlugin(dest, "b", { manifest_version: 4, slug: "b", name: "B", version: "1.0.0", platform: ["win32"] });
      };
      const ambRes = await installIpc({}, dummyZip);
      assert.equal(ambRes.ok, false);
      assert.match(ambRes.error, /ambiguous/i);

      // 5. Symlink entry rejected in zip
      mockZipEntries = [
        { entryName: "link.txt", header: { size: 10, attr: (0o120777 << 16) >>> 0 } },
      ];
      const symZipRes = await installIpc({}, dummyZip);
      assert.equal(symZipRes.ok, false);
      assert.match(symZipRes.error, /symlink/i);

      // 6. Zip-bomb total uncompressed size cap rejected
      mockZipEntries = [
        { entryName: "huge.bin", header: { size: 300 * 1024 * 1024, attr: 0 } },
      ];
      const bombRes = await installIpc({}, dummyZip);
      assert.equal(bombRes.ok, false);
      assert.match(bombRes.error, /max uncompressed size/i);
    } finally {
      await handle.dispose();
      rmSync(profileDir, { recursive: true, force: true });
      rmSync(srcRoot, { recursive: true, force: true });
    }
  });

  it("vue-hook host(n) traverses ShadowRoot.host", () => {
    const code = serializeVueHookSource();
    class FakeHTMLElement {
      constructor(tag) {
        this.tag = tag;
        this.nodeType = 1;
        this.__VUE__ = undefined;
        this.classes = new Set();
        this.classList = {
          add: (c) => this.classes.add(c),
          remove: (c) => this.classes.delete(c),
        };
      }
    }
    const hostEl = new FakeHTMLElement("my-shadow-host");
    const shadowRoot = {
      nodeType: 11,
      parentElement: null,
      parentNode: null,
      host: hostEl,
    };
    const innerTextNode = {
      nodeType: 3,
      parentElement: null,
      parentNode: shadowRoot,
    };

    const sandbox = {
      Symbol, Object, Array, Set, Map, Promise, Error, Reflect, Proxy,
      HTMLElement: FakeHTMLElement,
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    vm.runInNewContext(code, sandbox);

    const fakeComp = {
      uid: 42,
      vnode: { el: innerTextNode },
      isUnmounted: false,
    };
    new sandbox.Proxy({ _: fakeComp }, {});

    assert.ok(Array.isArray(hostEl.__VUE__));
    assert.equal(hostEl.__VUE__.includes(fakeComp), true);
    assert.equal(hostEl.classes.has("vue-component"), true);
  });
});

describe("llqqnt-v4-parity/wave5-perf-badge-and-electron-bridge", () => {
  it("wires live slowCalls, consecutiveSlowCalls, throttled, and avgMs into settings plugin list and verifies role throttling + listener cleanup", async () => {
    const profileDir = makeTempDir("y7nt-par-w5-");
    const pluginsDir = join(profileDir, "plugins");
    const dataDir = join(profileDir, "data");
    mkdirSync(join(dataDir, "LiteLoader"), { recursive: true });
    writeFileSync(
      join(dataDir, "LiteLoader", "config.json"),
      JSON.stringify({ enable_plugins: true, disabled_plugins: [], deleting_plugins: {} }),
      "utf8",
    );

    // Plugin with deterministic slow hook (>25ms) to light up slowCalls badge & auto-throttle
    writePlugin(
      pluginsDir,
      "slow-plugin",
      {
        manifest_version: 4,
        type: "extension",
        name: "Slow Plugin",
        slug: "slow-plugin",
        version: "1.0.0",
        platform: ["win32", "linux", "darwin"],
        injects: { main: "./main.js" },
      },
      {
        "main.js": `
          module.exports = {
            onBrowserWindowCreated() {
              const end = performance.now() + 30;
              while (performance.now() < end) {}
            },
          };
        `,
      },
    );

    const mock = createMockElectron();
    const throttleCalls = [];
    const OrigWin = mock.electronModule.BrowserWindow;
    class TrackingBrowserWindow extends OrigWin {
      constructor(opts = {}) {
        super(opts);
        this._title = opts.title ?? "";
        this.webContents.getTitle = () => this._title;
        this.webContents.setBackgroundThrottling = (allowed) => {
          throttleCalls.push({ id: this.id, url: this._url, title: this._title, allowed });
        };
      }
    }
    mock.electronModule.BrowserWindow = TrackingBrowserWindow;

    const fakeCache = { electron: { exports: mock.electronModule } };
    const fakeRequire = (id) => (id === "electron" ? fakeCache.electron.exports : require(id));
    fakeRequire.resolve = (id) => (id === "electron" ? "electron" : require.resolve(id));
    fakeRequire.cache = fakeCache;

    const handle = startLiveLauncher({
      process: {
        execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
        argv: ["QQ.exe"],
        processType: "browser",
      },
      profileOverride: profileDir,
      resourcesPath: profileDir,
      securityProfile: "safe",
      chainToQQ: false,
      enableMilky: false,
      requireFn: fakeRequire,
    });

    try {
      await handle.ready;
      const el = fakeRequire("electron");
      const getState = mock.ipcHandlers.get("y7nt:settings:getState");

      // Role classification checks for setBackgroundThrottling
      const roleCases = [
        { url: "app://./renderer/index.html#/main", title: "QQ", expectThrottle: false },
        { url: "app://./renderer/index.html#/chat", title: "Chat", expectThrottle: false },
        { url: "app://./renderer/index.html#/setting/common", title: "设置", expectThrottle: true },
        { url: "app://./renderer/index.html#/tray-menu", title: "Tray", expectThrottle: false },
        { url: "app://./renderer/index.html#/tray-notification", title: "Notification", expectThrottle: false },
        { url: "about:blank", title: "", expectThrottle: undefined },
        { url: "app://./renderer/popup.html", title: "tooltip", expectThrottle: undefined },
      ];

      let wins = [];
      for (const tc of roleCases) {
        const w = new el.BrowserWindow({ url: tc.url, title: tc.title });
        wins.push(w);
        const winCalls = throttleCalls.filter((c) => c.id === w.id);
        if (tc.expectThrottle === undefined) {
          assert.equal(
            winCalls.length,
            0,
            `expected no setBackgroundThrottling call for ${tc.url} (${tc.title})`,
          );
        } else {
          const last = winCalls.at(-1);
          assert.ok(last, `expected setBackgroundThrottling call for ${tc.url}`);
          assert.equal(last.allowed, tc.expectThrottle, `role mismatch for ${tc.url} (${tc.title})`);
        }
        if (wins.length === 1) {
          const warnState = getState({});
          const warnEntry = warnState.plugins.find((p) => p.slug === "slow-plugin");
          assert.ok(warnEntry, "slow-plugin must exist in settings plugin list");
          assert.equal(warnEntry.slowCalls, 1);
          assert.equal(warnEntry.consecutiveSlowCalls, 1);
          assert.equal(warnEntry.throttled, false);
          assert.ok(typeof warnEntry.avgMs === "number" && warnEntry.avgMs >= 25);
        }
      }

      // After 5 consecutive slow calls the plugin transitions to throttled=true
      const state = getState({});
      const slowEntry = state.plugins.find((p) => p.slug === "slow-plugin");
      assert.ok(slowEntry, "slow-plugin must exist in settings plugin list");
      assert.equal(slowEntry.slowCalls, 5);
      assert.equal(slowEntry.consecutiveSlowCalls, 5);
      assert.equal(slowEntry.throttled, true);
      assert.ok(typeof slowEntry.avgMs === "number" && slowEntry.avgMs >= 25);

      // Verify listeners detach cleanly on destroyed
      const mainWin = wins[0];
      assert.ok(mainWin.webContents.listenerCount("dom-ready") >= 1);
      assert.ok(mainWin.webContents.listenerCount("did-navigate") >= 1);
      assert.ok(mainWin.webContents.listenerCount("destroyed") >= 1);
      mainWin.close();
      assert.equal(mainWin.webContents.listenerCount("dom-ready"), 0);
      assert.equal(mainWin.webContents.listenerCount("did-navigate"), 0);
      assert.equal(mainWin.webContents.listenerCount("destroyed"), 0);

      // Settings window detaches electron-bridge nav listeners after navigating to #/setting
      // (window-tracker retains its own dom-ready listener until destroyed)
      const settingWin = wins[2];
      const beforeDomReady = settingWin.webContents.listenerCount("dom-ready");
      const beforeDidNav = settingWin.webContents.listenerCount("did-navigate");
      assert.equal(beforeDomReady, 2);
      assert.equal(beforeDidNav, 1);
      settingWin.webContents.emit("dom-ready");
      assert.equal(settingWin.webContents.listenerCount("dom-ready"), beforeDomReady - 1);
      assert.equal(settingWin.webContents.listenerCount("did-navigate"), 0);
      settingWin.close();
      assert.equal(settingWin.webContents.listenerCount("dom-ready"), 0);
      assert.equal(settingWin.webContents.listenerCount("did-navigate"), 0);
      assert.equal(settingWin.webContents.listenerCount("destroyed"), 0);

      // Explicit webPreferences.backgroundThrottling: false must never be overridden
      const noThrottleWin = new el.BrowserWindow({
        url: "app://./renderer/index.html#/setting/common",
        title: "设置",
        webPreferences: { backgroundThrottling: false },
      });
      assert.equal(
        throttleCalls.filter((c) => c.id === noThrottleWin.id && c.allowed === true).length,
        0,
        "explicit backgroundThrottling: false window must never receive setBackgroundThrottling(true)",
      );
      noThrottleWin.close();

      // Pooled #/blank window must remain untouched initially, switch to unthrottled
      // on did-navigate-in-page to #/tray-notification, and detach listener on close.
      const pooledTrayWin = new el.BrowserWindow({
        url: "app://./renderer/index.html#/blank",
        title: "",
      });
      assert.equal(
        throttleCalls.filter((c) => c.id === pooledTrayWin.id).length,
        0,
        "pooled #/blank window must not be force-throttled",
      );
      assert.ok(pooledTrayWin.webContents.listenerCount("did-navigate-in-page") >= 1);
      pooledTrayWin._url = "app://./renderer/index.html#/tray-notification";
      pooledTrayWin.webContents.emit("did-navigate-in-page");
      assert.equal(
        throttleCalls.filter((c) => c.id === pooledTrayWin.id).at(-1)?.allowed,
        false,
        "pooled window navigated in-page to #/tray-notification must call setBackgroundThrottling(false)",
      );
      pooledTrayWin.close();
      assert.equal(pooledTrayWin.webContents.listenerCount("did-navigate-in-page"), 0);

      // Blank window with empty URL & title defers throttling until navigation
      const blankWin = new el.BrowserWindow({ url: "", title: "" });
      assert.equal(throttleCalls.filter((c) => c.id === blankWin.id).length, 0);
      blankWin._url = "app://./renderer/index.html#/chat";
      blankWin.webContents.emit("did-navigate");
      assert.equal(throttleCalls.filter((c) => c.id === blankWin.id).at(-1)?.allowed, false);
      blankWin.close();

      // Already-destroyed webContents must not attach leaked nav/destroyed listeners
      // (both electron-bridge and window-tracker guard wc.isDestroyed())
      const deadWin = new OrigWin({ url: "about:blank" });
      deadWin._destroyed = true;
      mock.electronModule.app.emit("browser-window-created", {}, deadWin);
      assert.equal(deadWin.webContents.listenerCount("did-navigate"), 0);
      assert.equal(deadWin.webContents.listenerCount("dom-ready"), 0);
      assert.equal(deadWin.webContents.listenerCount("destroyed"), 0);

      for (const w of wins) {
        if (!w.isDestroyed()) w.close();
      }
    } finally {
      await handle.dispose();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

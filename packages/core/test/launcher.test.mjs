import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import Module, { createRequire } from "node:module";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import vm from "node:vm";

import {
  MockElectron40Session,
  MockWrapperNode,
} from "../../sdk/dist/testing.mjs";

const require = createRequire(import.meta.url);
globalThis[Symbol.for("y7nt.launcher.testing")] = true;
const launcherEntry = process.env.Y7NT_LAUNCHER_BUNDLE || "../dist/launcher.cjs";
const { buildLivePreloadBundleCode, startLiveLauncher } = require(launcherEntry);

function makeTempDir(prefix = "y7nt-launcher-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

function createMockSession() {
  const base = new MockElectron40Session();
  const emitter = new EventEmitter();
  const registeredSchemes = new Map();

  const session = Object.assign(emitter, {
    registerPreloadScript: (s) => base.registerPreloadScript(s),
    getPreloadScripts: () => base.getPreloadScripts(),
    unregisterPreloadScript: (id) => base.unregisterPreloadScript(id),
    setPreloads: (p) => base.setPreloads(p),
    getPreloads: () => base.getPreloads(),
    get unregisteredIds() {
      return base.unregisteredIds;
    },
    protocol: {
      isProtocolRegistered: (scheme) => registeredSchemes.has(scheme),
      handle: (scheme, fn) => {
        registeredSchemes.set(scheme, fn);
      },
      registeredSchemes,
    },
  });
  return session;
}

function createMockElectron(sharedSession = createMockSession()) {
  let nextWinId = 1;
  let nextWcId = 10;
  const appEmitter = new EventEmitter();
  let appReady = false;
  const schemeFlushCalls = [];
  const ipcHandlers = new Map();
  const allWindows = [];

  class MockLiveBrowserWindow extends EventEmitter {
    constructor(opts = {}) {
      super();
      this.id = nextWinId++;
      this._url = opts.url ?? "app://./renderer/index.html#/main";
      this._title = opts.title ?? "QQ";
      this._destroyed = false;
      this.sent = [];

      const wc = new EventEmitter();
      wc.id = nextWcId++;
      wc.session = opts.session ?? sharedSession;
      wc.getURL = () => this._url;
      wc.getTitle = () => this._title;
      wc.isDestroyed = () => this._destroyed;
      wc.send = (channel, ...args) => {
        this.sent.push({ channel, args });
      };
      this.webContents = wc;
      allWindows.push(this);
    }
    setURL(u) {
      this._url = u;
    }
    setTitle(t) {
      this._title = t;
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
  });

  const protocol = {
    registerSchemesAsPrivileged(schemes) {
      schemeFlushCalls.push(schemes);
    },
  };

  const ipcMain = {
    handle(ch, fn) {
      ipcHandlers.set(ch, fn);
    },
    removeHandler(ch) {
      ipcHandlers.delete(ch);
    },
    on() {},
    removeListener() {},
  };

  const electronModule = {
    BrowserWindow: MockLiveBrowserWindow,
    app,
    protocol,
    ipcMain,
    shell: {
      openExternal: async () => {},
      openPath: async () => "",
    },
  };

  return {
    electronModule,
    sharedSession,
    schemeFlushCalls,
    ipcHandlers,
    allWindows,
    setReady: (v) => {
      appReady = v;
    },
  };
}

function writeCompatPlugin(pluginsDir, folderName, manifest, files = {}) {
  const dir = join(pluginsDir, folderName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  for (const [rel, content] of Object.entries(files)) {
    const target = join(dir, rel);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, content, "utf8");
  }
  return dir;
}

describe("launcher/layer0-guard", () => {
  it("stays completely inert for QQEX.exe and --loadapp=exAppDoc while chaining to QQNT", async () => {
    const profileDir = makeTempDir("y7nt-l0-");
    const origLauncher = globalThis.launcher;
    try {
      for (const procCase of [
        {
          execPath: "C:\\Program Files\\Tencent\\QQNT\\QQEX.exe",
          argv: ["QQEX.exe"],
          processType: "browser",
        },
        {
          execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
          argv: ["QQ.exe", "--loadapp=exAppDoc"],
          processType: "browser",
        },
        {
          execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
          argv: ["QQ.exe", "--type=renderer"],
          processType: "browser",
        },
      ]) {
        const chained = [];
        globalThis.launcher = { installPathPkgJson: { main: "./y7nt-shim.js" } };
        const fakeProcess = {
          dlopen() {},
        };
        const origDlopen = fakeProcess.dlopen;
        const mock = createMockElectron();
        const fakeRequire = (id) => {
          chained.push(id);
          return {};
        };
        fakeRequire.resolve = (id) => id;
        fakeRequire.cache = {};

        const handle = startLiveLauncher({
          process: procCase,
          profileOverride: profileDir,
          resourcesPath: profileDir,
          qqAppEntryPath: "MOCK_QQ_ENTRY",
          requireFn: fakeRequire,
          electronModule: mock.electronModule,
          dlopenTarget: fakeProcess,
        });

        assert.equal(handle.activated, false);
        assert.deepEqual(chained, ["MOCK_QQ_ENTRY"]);
        assert.equal(fakeProcess.dlopen, origDlopen, "dlopen must NOT be hooked");
        assert.equal(mock.schemeFlushCalls.length, 0);
        assert.equal(existsSync(join(profileDir, "logs", "y7nt-boot.log")), false);
        assert.equal(existsSync(join(profileDir, "configs", "y7nt-runtime.json")), false);

        await new Promise((r) => setImmediate(r));
        assert.equal(
          globalThis.launcher.installPathPkgJson.main,
          "./application.asar/app_launcher/index.js",
        );
        await handle.dispose();
      }
    } finally {
      globalThis.launcher = origLauncher;
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

describe("launcher/full-live-boot", () => {
  it("hooks Electron, merges schemes, writes 0-sync-XHR preload bundle, skips qwqnt-ipc-interceptor, runs compat + Milky, and tears down cleanly", async () => {
    const profileDir = makeTempDir("y7nt-live-");
    const pluginsDir = join(profileDir, "plugins");
    const llConfigDir = join(profileDir, "data", "LiteLoader");
    mkdirSync(llConfigDir, { recursive: true });
    writeFileSync(
      join(llConfigDir, "config.json"),
      JSON.stringify({
        enable_plugins: true,
        disabled_plugins: ["disabled-sample"],
        deleting_plugins: {},
      }),
      "utf8",
    );

    const forbiddenMarker = join(profileDir, "OLD_IPC_INTERCEPTOR_LOADED");
    writeCompatPlugin(
      pluginsDir,
      "qwqnt-ipc-interceptor",
      {
        manifest_version: 4,
        type: "framework",
        name: "Old IPC Interceptor",
        slug: "ipc_interceptor",
        version: "1.2.1",
        platform: ["win32", "linux", "darwin"],
        injects: { main: "./dist/main/index.js" },
      },
      {
        "dist/main/index.js": `require("fs").writeFileSync(${JSON.stringify(forbiddenMarker)}, "bad");`,
      },
    );

    writeCompatPlugin(
      pluginsDir,
      "disabled-sample",
      {
        manifest_version: 4,
        type: "extension",
        name: "Disabled Plugin",
        slug: "disabled-sample",
        version: "1.0.0",
        platform: ["win32", "linux", "darwin"],
        injects: { main: "./index.js" },
      },
      {
        "index.js": `throw new Error("Disabled plugin must never load");`,
      },
    );

    const events = [];
    globalThis.__y7ntTestEvents = events;

    writeCompatPlugin(
      pluginsDir,
      "lite-tools.v4.0.6",
      {
        manifest_version: 4,
        type: "extension",
        name: "Lite Tools Mock",
        slug: "lite-tools",
        version: "4.0.6",
        dependencies: ["ipc_interceptor"],
        platform: ["win32", "linux", "darwin"],
        injects: {
          main: "./dist/main/index.js",
          preload: "./dist/preload/index.js",
          renderer: "./dist/renderer/index.ll.js",
        },
      },
      {
        "dist/main/index.js": `
          const hasLL = Boolean(globalThis.LiteLoader && globalThis.LiteLoader.plugins["lite-tools"]);
          const hasIpc = Boolean(globalThis.IpcInterceptor);
          globalThis.__y7ntTestEvents.push({ type: "lite-tools:main", hasLL, hasIpc });
          const offSend = globalThis.IpcInterceptor.interceptIpcSend((ch, ...args) => {
            if (args[1] && args[1].cmdName === "block-me") {
              return { action: "block" };
            }
            return { action: "pass" };
          });
          const offLogin = globalThis.IpcInterceptor.onIpcSendEvents("nodeIKernelSessionListener/onSessionInitComplete", (...a) => {
            globalThis.__y7ntTestEvents.push({ type: "lite-tools:ipc-login", uid: a[2]?.payload?.uid });
            offLogin();
          });
          globalThis.__y7ntTestOffSend = offSend;
          module.exports = {
            onBrowserWindowCreated(win) {
              globalThis.__y7ntTestEvents.push({ type: "lite-tools:win", id: win.id, hasWc: Boolean(win.webContents) });
            },
            onSettingWindowCreated(win) {
              globalThis.__y7ntTestEvents.push({ type: "lite-tools:settings", id: win.id });
            },
            onLogin(uid) {
              globalThis.__y7ntTestEvents.push({ type: "lite-tools:onLogin", uid });
            },
          };
        `,
        "dist/preload/index.js": `
          const { contextBridge } = require("electron");
          contextBridge.exposeInMainWorld("lite_tools", { ok: true, slug: LiteLoader.plugins["lite-tools"].manifest.slug });
        `,
        "dist/renderer/index.ll.js": `/* touches __VUE__ */ export const ready = true;`,
      },
    );

    writeCompatPlugin(
      pluginsDir,
      "LiteLoaderQQNT-HK-Theme-main",
      {
        manifest_version: 4,
        type: "theme",
        name: "HK Theme Mock",
        slug: "LiteLoaderQQNT-HK-Theme",
        version: "1.0.6",
        platform: ["win32", "linux", "darwin"],
        injects: {
          main: "./src/main.js",
          preload: "./src/preload.js",
          renderer: "./src/renderer.js",
        },
      },
      {
        "src/main.js": `
          module.exports = {
            onBrowserWindowCreated(win) {
              globalThis.__y7ntTestEvents.push({ type: "hk-theme:win", id: win.id });
            },
          };
        `,
        "src/preload.js": `
          const { contextBridge } = require("electron");
          contextBridge.exposeInMainWorld("hk_theme", { loaded: true });
        `,
        "src/renderer.js": `export const theme = "hk";`,
      },
    );

    const mock = createMockElectron();
    const origRegisterSchemes = mock.electronModule.protocol.registerSchemesAsPrivileged;
    const origElectronExports = mock.electronModule;
    const fakeCache = {
      electron: { exports: mock.electronModule },
    };

    const mockWrapper = new MockWrapperNode();
    const fakeProcess = {
      dlopen(mod, filename) {
        if (String(filename).toLowerCase().endsWith("wrapper.node")) {
          mod.exports = mockWrapper.exports;
          return;
        }
        throw new Error(`Unexpected dlopen: ${filename}`);
      },
    };
    const origDlopen = fakeProcess.dlopen;

    let chainedEntry = null;
    const fakeRequire = (id) => {
      if (id === "electron") return fakeCache.electron.exports;
      if (id === "MOCK_QQ_ENTRY") {
        chainedEntry = id;
        // Simulate QQ registering its own schemes and dlopening wrapper.node during boot
        fakeCache.electron.exports.protocol.registerSchemesAsPrivileged([
          { scheme: "app", privileges: { standard: true, secure: true } },
        ]);
        const mod = { exports: {} };
        fakeProcess.dlopen(mod, "C:\\QQNT\\versions\\9.9.33-51728\\resources\\app\\wrapper.node");
        return {};
      }
      return require(id);
    };
    fakeRequire.resolve = (id) => (id === "electron" ? "electron" : require.resolve(id));
    fakeRequire.cache = fakeCache;

    const origLauncher = globalThis.launcher;
    globalThis.launcher = { installPathPkgJson: { main: "./y7nt-shim.js" } };

    const handle = startLiveLauncher({
      process: {
        execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
        argv: ["QQ.exe"],
        processType: "browser",
      },
      profileOverride: profileDir,
      resourcesPath: profileDir,
      qqAppEntryPath: "MOCK_QQ_ENTRY",
      requireFn: fakeRequire,
      dlopenTarget: fakeProcess,
      port: 0,
    });

    try {
      await handle.ready;
      assert.equal(handle.activated, true);
      assert.equal(chainedEntry, "MOCK_QQ_ENTRY");
      assert.equal(handle.wrapperLoaded(), true, "wrapper.node dlopen must set wrapperLoaded=true");
      assert.equal(handle.engineAttached(), false, "engine is not attached yet");
      assert.equal(handle.sessionAttached(), false, "session is not attached yet");
      assert.equal(handle.wrapperHooked(), false, "wrapperHooked must stay false until session is attached");
      assert.equal(existsSync(forbiddenMarker), false, "must NOT load archived qwqnt-ipc-interceptor main");
      assert.ok(handle.skippedPlugins.includes("ipc_interceptor"));
      assert.ok(handle.loadedCompatPlugins.includes("lite-tools"));
      assert.ok(handle.loadedCompatPlugins.includes("LiteLoaderQQNT-HK-Theme"));
      assert.equal(handle.loadedCompatPlugins.includes("disabled-sample"), false);

      // Verify `globalThis.LiteLoader` marks `ipc_interceptor` enabled
      assert.equal(globalThis.LiteLoader.plugins.ipc_interceptor.disabled, false);

      // Verify `globalThis.LiteLoader.api.config.get/set` persists to data/<slug>/config.json
      assert.equal(globalThis.LiteLoader.api.config.set("lite-tools", { hello: "y7nt" }), true);
      assert.deepEqual(globalThis.LiteLoader.api.config.get("lite-tools", { fallback: 1 }), {
        fallback: 1,
        hello: "y7nt",
      });

      // Verify Electron proxy is cached AND `Module._load("electron")` returns it
      const el1 = fakeRequire("electron");
      const el2 = fakeRequire("electron");
      assert.equal(el1, el2, "cached Electron proxy must be reused");
      assert.equal(Module._load("electron", null, false), el1, "Module._load('electron') must return cached proxy");
      assert.notEqual(el1, origElectronExports);

      // Trigger app.whenReady() -> single merged scheme flush containing app, local, y7nt
      await el1.app.whenReady();
      assert.equal(mock.schemeFlushCalls.length, 1, "schemes must flush exactly once");
      const flushed = mock.schemeFlushCalls[0];
      const byScheme = new Map(flushed.map((s) => [s.scheme, s.privileges]));
      assert.equal(byScheme.get("app")?.standard, true);
      assert.equal(byScheme.get("local")?.standard, false);
      assert.equal(byScheme.get("local")?.secure, true);
      assert.equal(byScheme.get("local")?.supportFetchAPI, true);
      assert.equal(byScheme.get("local")?.bypassCSP, true);
      assert.equal(byScheme.get("local")?.stream, true);
      assert.equal(byScheme.get("y7nt")?.standard, true);
      assert.equal(byScheme.get("y7nt")?.secure, true);
      assert.equal(byScheme.get("y7nt")?.supportFetchAPI, true);
      assert.equal(byScheme.get("y7nt")?.corsEnabled, true);
      assert.equal(byScheme.get("y7nt")?.codeCache, true);

      // Verify `setImmediate` restores QQ main entry
      await new Promise((r) => setImmediate(r));
      assert.equal(
        globalThis.launcher.installPathPkgJson.main,
        "./application.asar/app_launcher/index.js",
      );

      // Verify preload bundle exists, has 0 sync XHR & 0 sendSync, and runs cleanly in VM sandbox
      assert.equal(handle.bundlePath, join(profileDir, ".cache", "y7nt-preload-bundle.js"));
      const bundleCode = readFileSync(handle.bundlePath, "utf8");
      assert.equal(/XMLHttpRequest/i.test(bundleCode), false, "bundle must have 0 XMLHttpRequest");
      assert.equal(/\.sendSync\s*\(/.test(bundleCode), false, "bundle must have 0 sendSync");

      const exposed = {};
      const injectedScripts = [];
      const vmSandbox = {
        console,
        Symbol,
        Object,
        Array,
        Set,
        Map,
        Promise,
        Error,
        JSON,
        require: (id) => {
          if (id === "electron") {
            return {
              contextBridge: {
                exposeInMainWorld: (k, v) => {
                  exposed[k] = v;
                },
              },
              ipcRenderer: {
                invoke: async (ch, ...args) => ({ ch, args }),
              },
              webUtils: {
                getPathForFile: (f) => `mock:${f?.name ?? ""}`,
              },
            };
          }
          throw new Error(`Unexpected require in sandbox: ${id}`);
        },
        document: {
          readyState: "complete",
          head: {
            appendChild: (el) => injectedScripts.push(el),
          },
          createElement: (tag) => ({ tag }),
          addEventListener() {},
        },
      };
      vmSandbox.globalThis = vmSandbox;
      vm.runInNewContext(bundleCode, vmSandbox);
      assert.equal(exposed.LiteLoader.plugins["lite-tools"].manifest.slug, "lite-tools");
      assert.equal(exposed.y7nt.webUtils.getPathForFile({ name: "a.png" }), "mock:a.png");
      assert.equal(exposed.lite_tools.ok, true);
      assert.equal(exposed.hk_theme.loaded, true);
      const moduleScripts = injectedScripts.filter((s) => s.type === "module");
      assert.ok(moduleScripts.length >= 2, "must inject renderer module scripts via local:///");
      assert.ok(moduleScripts.every((s) => s.src.startsWith("local:///")));
      const vueInlineScript = injectedScripts.find(
        (s) => typeof s.textContent === "string" && s.textContent.includes("__y7ntVueMountRegistry"),
      );
      assert.ok(vueInlineScript, "Vue helper inline script must inject when plugin uses __VUE__");
      assert.equal(vmSandbox[Symbol.for("y7nt.preload.report")].vueHelperInstalled, true);

      // Create BrowserWindow through proxied constructor
      const win = new el1.BrowserWindow({ url: "app://./renderer/index.html#/main" });
      assert.ok(events.some((e) => e.type === "lite-tools:win" && e.id === win.id && e.hasWc));
      assert.ok(events.some((e) => e.type === "hk-theme:win" && e.id === win.id));
      assert.ok(mock.sharedSession.protocol.registeredSchemes.has("local"));
      assert.ok(mock.sharedSession.protocol.registeredSchemes.has("y7nt"));

      // Duplicate `app.emit("browser-window-created")` for same window must be deduped (run once)
      el1.app.emit("browser-window-created", {}, win);
      assert.equal(
        events.filter((e) => e.type === "lite-tools:win" && e.id === win.id).length,
        1,
        "hookBrowserWindowInstance must run at most once per BrowserWindow",
      );

      // Unproxied BrowserWindow created directly and emitted via `app` event must still be hooked
      const rawWin = new origElectronExports.BrowserWindow({ url: "app://./renderer/index.html#/chat" });
      el1.app.emit("browser-window-created", {}, rawWin);
      assert.equal(
        events.filter((e) => e.type === "lite-tools:win" && e.id === rawWin.id).length,
        1,
        "app browser-window-created fallback must hook unproxied BrowserWindow instances",
      );

      // Settings window detection
      const settingWin = new el1.BrowserWindow({ url: "app://./renderer/index.html#/setting/settings/common" });
      settingWin.webContents.emit("dom-ready");
      assert.ok(events.some((e) => e.type === "lite-tools:settings" && e.id === settingWin.id));

      // `IpcInterceptor` packet blocking works synchronously
      const origSentLen = win.sent.length;
      win.webContents.send("RM_IPCFROM_MAIN2", { peerId: 2 }, { cmdName: "block-me" });
      assert.equal(win.sent.length, origSentLen, "blocked IPC packet must be dropped");

      // `nodeIKernelSessionListener/onSessionInitComplete` triggers onLogin(uid) once (deduped)
      win.webContents.send(
        "RM_IPCFROM_MAIN2",
        { peerId: 2 },
        { cmdName: "nodeIKernelSessionListener/onSessionInitComplete", payload: { uid: "u_999" } },
      );
      win.webContents.send(
        "RM_IPCFROM_MAIN2",
        { peerId: 2 },
        { cmdName: "nodeIKernelSessionListener/onSessionInitComplete", payload: { uid: "u_999" } },
      );
      const deadline = Date.now() + 2000;
      while (
        Date.now() < deadline &&
        (!events.some((e) => e.type === "lite-tools:onLogin" && e.uid === "u_999") ||
          !events.some((e) => e.type === "lite-tools:ipc-login" && e.uid === "u_999"))
      ) {
        await new Promise((r) => setTimeout(r, 10));
      }
      await new Promise((r) => setTimeout(r, 25));
      const loginEvents = events.filter((e) => e.type === "lite-tools:onLogin" && e.uid === "u_999");
      assert.equal(loginEvents.length, 1, "onLogin must be deduped per uid");
      assert.ok(events.some((e) => e.type === "lite-tools:ipc-login" && e.uid === "u_999"));

      // Verify `ready` state: Bearer-auth router + @y7nt/bot-milky + runtime JSON + no token leak in boot log
      const readyState = await handle.ready;
      assert.ok(readyState.router);
      assert.equal(readyState.milkyLoaded, true);

      const unauthRes = await fetch(`${readyState.router.url}/api/plugins/bot-milky/actions`);
      assert.equal(unauthRes.status, 401);
      const authedRes = await fetch(`${readyState.router.url}/api/plugins/bot-milky/actions`, {
        headers: { Authorization: `Bearer ${readyState.router.token}` },
      });
      assert.equal(authedRes.status, 200);
      const milkyBody = await authedRes.json();
      assert.equal(milkyBody.status, "ok");
      assert.ok(Array.isArray(milkyBody.data?.actions) && milkyBody.data.actions.length > 0);

      // Runtime JSON assertions (post-onSessionInitComplete fallback attached engine; session stays false without getNTWrapperSession)
      const runtimeJson = JSON.parse(readFileSync(readyState.runtimePath, "utf8"));
      assert.equal(runtimeJson.pid, process.pid);
      assert.equal(runtimeJson.mode, "gui");
      assert.equal(resolve(runtimeJson.profile), resolve(profileDir));
      assert.equal(runtimeJson.router.port, readyState.router.port);
      assert.equal(runtimeJson.router.token, readyState.router.token);
      assert.equal(runtimeJson.wrapperLoaded, true);
      assert.equal(runtimeJson.engineAttached, true);
      assert.equal(runtimeJson.sessionAttached, false);
      assert.equal(runtimeJson.wrapperHooked, false);
      assert.ok(runtimeJson.loadedCompatPlugins.includes("lite-tools"));
      assert.ok(runtimeJson.skippedPlugins.includes("ipc_interceptor"));

      // Clean dispose tears down router + hooks
      const origLoadBeforeDispose = Module._load;
      await handle.dispose();

      // Boot log (flushed on dispose) MUST NEVER contain the Bearer token
      const bootLog = readFileSync(handle.bootLogPath, "utf8");
      assert.equal(bootLog.includes(readyState.router.token), false, "boot log must NEVER leak Bearer token");
      assert.notEqual(Module._load, origLoadBeforeDispose, "Module._load restored on dispose");
      assert.equal(fakeProcess.dlopen, origDlopen, "dlopen restored on dispose");
      assert.equal(fakeCache.electron.exports, origElectronExports, "electron cache restored");
      assert.equal(
        mock.electronModule.protocol.registerSchemesAsPrivileged,
        origRegisterSchemes,
        "registerSchemesAsPrivileged restored",
      );
      assert.equal(globalThis.LiteLoader, undefined);
      assert.equal(globalThis.IpcInterceptor, undefined);
      assert.equal(mock.ipcHandlers.size, 0, "ipcMain handlers removed on dispose");

      // Router is closed after dispose
      await assert.rejects(() => fetch(`${readyState.router.url}/api/plugins/bot-milky/actions`));
    } finally {
      await handle.dispose();
      delete globalThis.__y7ntTestEvents;
      delete globalThis.__y7ntTestOffSend;
      globalThis.launcher = origLauncher;
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

describe("launcher/electron40-frozen-properties", () => {
  it("handles getter-only cacheEntry.exports and frozen electron/protocol/app without throwing", async () => {
    const profileDir = makeTempDir("y7nt-frozen-");
    const mock = createMockElectron();
    Object.freeze(mock.electronModule.protocol);
    Object.freeze(mock.electronModule.app);
    Object.freeze(mock.electronModule);

    const origEntry = { id: "electron", loaded: true };
    Object.defineProperty(origEntry, "exports", {
      get: () => mock.electronModule,
      enumerable: true,
      configurable: false,
    });
    const fakeCache = { electron: origEntry };

    let chained = false;
    const fakeRequire = (id) => {
      if (id === "electron") return fakeCache.electron.exports;
      if (id === "MOCK_QQ_ENTRY") {
        chained = true;
        fakeCache.electron.exports.protocol.registerSchemesAsPrivileged([
          { scheme: "app", privileges: { standard: true, secure: true } },
        ]);
        return {};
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
      qqAppEntryPath: "MOCK_QQ_ENTRY",
      enableMilky: false,
      requireFn: fakeRequire,
      dlopenTarget: { dlopen() {} },
    });

    try {
      await handle.ready;
      assert.equal(handle.activated, true);
      assert.equal(chained, true, "must chain to QQ entry even when Electron objects are frozen");
      const el = fakeRequire("electron");
      assert.notEqual(el, mock.electronModule);
      assert.equal(Module._load("electron", null, false), el);

      // Must not throw and must merge + flush app, local, y7nt exactly once
      await el.app.whenReady();
      assert.equal(mock.schemeFlushCalls.length, 1);
      const schemes = new Set(mock.schemeFlushCalls[0].map((s) => s.scheme));
      assert.ok(schemes.has("app"));
      assert.ok(schemes.has("local"));
      assert.ok(schemes.has("y7nt"));

      // Must still hook BrowserWindow instances through frozen electron
      const win = new el.BrowserWindow({ url: "app://./renderer/index.html#/main" });
      assert.ok(mock.sharedSession.protocol.registeredSchemes.has("local"));
      assert.ok(mock.sharedSession.protocol.registeredSchemes.has("y7nt"));
      win.close();

      await handle.dispose();
      assert.equal(fakeCache.electron, origEntry, "original cache entry restored on dispose");
      assert.equal(fakeCache.electron.exports, mock.electronModule);
    } finally {
      await handle.dispose();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("handles non-writable non-configurable cacheEntry.exports and schemeRegistry.attachProtocol(Object.freeze(protocol))", async () => {
    const profileDir = makeTempDir("y7nt-nonwritable-");
    const mock = createMockElectron();
    Object.freeze(mock.electronModule.protocol);
    Object.freeze(mock.electronModule);

    // Freeze public Electron app methods while keeping Node EventEmitter's internal counters writable
    for (const key of ["isReady", "whenReady"]) {
      const desc = Object.getOwnPropertyDescriptor(mock.electronModule.app, key);
      if (desc) {
        Object.defineProperty(mock.electronModule.app, key, {
          ...desc,
          writable: false,
          configurable: false,
        });
      }
    }

    const { createSchemeRegistry } = require("../dist/electron/index.cjs");
    const reg = createSchemeRegistry();
    const standaloneProtocol = Object.freeze({
      registerSchemesAsPrivileged() {},
    });
    assert.equal(
      reg.attachProtocol(standaloneProtocol),
      true,
      "attachProtocol must not throw on frozen protocol",
    );

    const origEntry = { id: "electron", loaded: true };
    Object.defineProperty(origEntry, "exports", {
      value: mock.electronModule,
      writable: false,
      enumerable: true,
      configurable: false,
    });
    const fakeCache = { electron: origEntry };

    let chained = false;
    const fakeRequire = (id) => {
      if (id === "electron") return fakeCache.electron.exports;
      if (id === "MOCK_QQ_ENTRY") {
        chained = true;
        fakeCache.electron.exports.protocol.registerSchemesAsPrivileged([
          { scheme: "app", privileges: { standard: true, secure: true } },
        ]);
        return {};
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
      qqAppEntryPath: "MOCK_QQ_ENTRY",
      enableMilky: false,
      requireFn: fakeRequire,
      dlopenTarget: { dlopen() {} },
    });

    try {
      await handle.ready;
      assert.equal(chained, true);
      const el = fakeRequire("electron");
      await el.app.whenReady();
      assert.equal(mock.schemeFlushCalls.length, 1);
      const schemes = new Set(mock.schemeFlushCalls[0].map((s) => s.scheme));
      assert.ok(schemes.has("app"));
      assert.ok(schemes.has("local"));
      assert.ok(schemes.has("y7nt"));
      await handle.dispose();
      assert.equal(fakeCache.electron, origEntry);
    } finally {
      await handle.dispose();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

describe("launcher/500-windows-o1", () => {
  it("keeps getPreloadScripts().length constant O(1) across 500 BrowserWindows with 0 undefined unregisters", async () => {
    const profileDir = makeTempDir("y7nt-500-");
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
      chainToQQ: false,
      enableMilky: false,
      requireFn: fakeRequire,
      dlopenTarget: { dlopen() {} },
    });

    try {
      await handle.ready;
      const el = fakeRequire("electron");
      const wins = [];
      for (let i = 0; i < 500; i++) {
        const win = new el.BrowserWindow({ url: `app://qqnt/win-${i}` });
        if (i % 50 === 0) {
          mock.sharedSession.setPreloads(["C:\\QQ\\preload_base.js"]);
        }
        wins.push(win);
      }

      assert.equal(handle.host.electron.windows.listWindows().length, 500);
      assert.equal(
        mock.sharedSession.unregisteredIds.includes(undefined),
        false,
        "must never call unregisterPreloadScript(undefined)",
      );
      assert.equal(
        mock.sharedSession.getPreloadScripts().length,
        1,
        `expected constant O(1) preload scripts = 1, got ${mock.sharedSession.getPreloadScripts().length}`,
      );

      for (const w of wins) w.close();
      assert.equal(handle.host.electron.windows.listWindows().length, 0);
    } finally {
      await handle.dispose();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

describe("launcher/settings-ipc-and-bundle", () => {
  it("exposes y7nt:settings:* IPC safely (no token leak in getState), validates openPath/slug, installs/deletes plugins, and writes valid preload bundle", async () => {
    const profileDir = makeTempDir("y7nt-settings-ipc-");
    const pluginsDir = join(profileDir, "plugins");
    const llConfigDir = join(profileDir, "data", "LiteLoader");
    mkdirSync(llConfigDir, { recursive: true });
    writeFileSync(
      join(llConfigDir, "config.json"),
      JSON.stringify({
        enable_plugins: true,
        disabled_plugins: ["disabled-one"],
        deleting_plugins: {},
      }),
      "utf8",
    );

    writeCompatPlugin(
      pluginsDir,
      "lite-tools",
      {
        manifest_version: 4,
        type: "extension",
        name: "Lite Tools",
        slug: "lite-tools",
        version: "4.0.6",
        platform: ["win32", "linux", "darwin"],
        injects: { renderer: "./renderer.js" },
      },
      { "renderer.js": "export const onSettingWindowCreated = () => {};" },
    );

    writeCompatPlugin(
      pluginsDir,
      "disabled-one",
      {
        manifest_version: 4,
        type: "theme",
        name: "Disabled One",
        slug: "disabled-one",
        version: "1.0.0",
        platform: ["win32", "linux", "darwin"],
      },
    );

    const mock = createMockElectron();
    const openedPaths = [];
    mock.electronModule.shell.openPath = async (p) => {
      openedPaths.push(p);
      return "";
    };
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
      chainToQQ: false,
      enableMilky: true,
      requireFn: fakeRequire,
      dlopenTarget: { dlopen() {} },
    });

    try {
      const readyState = await handle.ready;
      assert.ok(readyState?.router?.token);

      // 1. Preload bundle syntax check + 0 XHR / 0 sendSync / 0 setInterval + settings UI included
      const bundleCode = readFileSync(handle.bundlePath, "utf8");
      assert.doesNotThrow(() => new Function(bundleCode));
      assert.equal(/XMLHttpRequest/i.test(bundleCode), false);
      assert.equal(/\.sendSync\s*\(/.test(bundleCode), false);
      assert.equal(/\bsetInterval\s*\(/.test(bundleCode), false);
      assert.equal(bundleCode.includes("__y7ntRendererRegistry"), true);
      assert.equal(bundleCode.includes("y7nt:settings:"), true);
      assert.equal(bundleCode.includes('_sf("getState")'), true);
      assert.equal(bundleCode.includes('_sf("copyRouterToken")'), true);
      assert.equal(bundleCode.includes("getRouterToken"), false);

      // 2. y7nt:settings:getState MUST NOT contain raw Bearer token
      const getState = mock.ipcHandlers.get("y7nt:settings:getState");
      assert.equal(typeof getState, "function");
      const state = await getState({});
      const stateJson = JSON.stringify(state);
      assert.equal(stateJson.includes(readyState.router.token), false, "getState must NEVER leak raw Bearer token");
      assert.equal(state.y7ntVersion, "1.2.1");
      assert.equal(state.wrapperLoaded, false);
      assert.equal(state.engineAttached, false);
      assert.equal(state.sessionAttached, false);
      assert.equal(state.wrapperHooked, false);
      assert.equal(state.hasRouterToken, true);
      assert.equal(state.milkyLoaded, true);
      assert.ok(state.milkyActionsCount > 0);
      assert.ok(state.plugins.some((p) => p.slug === "lite-tools" && p.disabled === false));
      assert.ok(state.plugins.some((p) => p.slug === "disabled-one" && p.disabled === true));
      assert.ok(state.plugins.some((p) => p.slug === "ipc_interceptor" && p.replacedByShim === true));

      // 3. y7nt:settings:getRouterToken is removed; copyRouterToken writes to clipboard without returning raw token
      assert.equal(mock.ipcHandlers.get("y7nt:settings:getRouterToken"), undefined);
      let copiedToken = "";
      mock.electronModule.clipboard = {
        writeText: (text) => {
          copiedToken = text;
        },
      };
      const copyToken = mock.ipcHandlers.get("y7nt:settings:copyRouterToken");
      assert.equal(typeof copyToken, "function");
      const copyRes = await copyToken({});
      assert.deepEqual(copyRes, { ok: true });
      assert.equal(copiedToken, readyState.router.token);

      // 4. y7nt:settings:togglePlugin atomically updates config.json & rejects traversal
      const togglePlugin = mock.ipcHandlers.get("y7nt:settings:togglePlugin");
      const badToggle = await togglePlugin({}, "../evil", false);
      assert.equal(badToggle.ok, false);
      const okToggle = await togglePlugin({}, "lite-tools", false);
      assert.equal(okToggle.ok, true);
      assert.equal(okToggle.restartRequired, true);
      const cfgAfterToggle = JSON.parse(readFileSync(join(llConfigDir, "config.json"), "utf8"));
      assert.ok(cfgAfterToggle.disabled_plugins.includes("lite-tools"));

      // 5. y7nt:settings:openPath containment
      const openPath = mock.ipcHandlers.get("y7nt:settings:openPath");
      const okOpen = await openPath({}, "plugins");
      assert.equal(okOpen.ok, true);
      assert.equal(resolve(okOpen.path), resolve(pluginsDir));
      const badOpen = await openPath({}, resolve(profileDir, "..", "outside-secret"));
      assert.equal(badOpen.ok, false);
      assert.equal(openedPaths.length, 1);

      // 6. y7nt:settings:installPlugin AND y7nt:ll:plugin:install delegate to safe installer
      const incomingDir = makeTempDir("y7nt-install-src-");
      const incomingLlDir = makeTempDir("y7nt-ll-install-src-");
      try {
        writeFileSync(
          join(incomingDir, "manifest.json"),
          JSON.stringify({
            manifest_version: 4,
            type: "extension",
            name: "Installed Sample",
            slug: "installed-sample",
            version: "2.0.0",
            platform: ["win32"],
          }),
          "utf8",
        );
        const installPlugin = mock.ipcHandlers.get("y7nt:settings:installPlugin");
        const installRes = await installPlugin({}, join(incomingDir, "manifest.json"));
        assert.equal(installRes.ok, true);
        assert.equal(installRes.slug, "installed-sample");
        assert.equal(existsSync(join(pluginsDir, "installed-sample", "manifest.json")), true);

        writeFileSync(
          join(incomingLlDir, "manifest.json"),
          JSON.stringify({
            manifest_version: 4,
            type: "extension",
            name: "LL Installed Sample",
            slug: "ll-installed-sample",
            version: "1.0.0",
            platform: ["win32"],
          }),
          "utf8",
        );
        const llInstall = mock.ipcHandlers.get("y7nt:ll:plugin:install");
        assert.equal(typeof llInstall, "function");
        assert.equal(await llInstall({}, join(incomingLlDir, "manifest.json")), true);
        assert.equal(existsSync(join(pluginsDir, "ll-installed-sample", "manifest.json")), true);
        assert.equal(await llInstall({}, join(incomingLlDir, "missing.zip")), false);
      } finally {
        rmSync(incomingDir, { recursive: true, force: true });
        rmSync(incomingLlDir, { recursive: true, force: true });
      }

      // 7. y7nt:settings:deletePlugin queues deletion in config.json
      const deletePlugin = mock.ipcHandlers.get("y7nt:settings:deletePlugin");
      const delRes = await deletePlugin({}, "disabled-one", true);
      assert.equal(delRes.ok, true);
      const cfgAfterDel = JSON.parse(readFileSync(join(llConfigDir, "config.json"), "utf8"));
      assert.ok(cfgAfterDel.deleting_plugins["disabled-one"]);
      assert.ok(cfgAfterDel.deleting_plugins["disabled-one"].data_path);
    } finally {
      await handle.dispose();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

describe("launcher/v02-truthful-flags-and-vue-gating", () => {
  it("keeps installVueHelper=false when only a disabled plugin references __VUE__, and sets true when an enabled plugin declares permissions:['vue-hook']", async () => {
    const profileDir = makeTempDir("y7nt-vue-gate-");
    const pluginsDir = join(profileDir, "plugins");
    const llConfigDir = join(profileDir, "data", "LiteLoader");
    mkdirSync(llConfigDir, { recursive: true });
    writeFileSync(
      join(llConfigDir, "config.json"),
      JSON.stringify({
        enable_plugins: true,
        disabled_plugins: ["disabled-vue"],
        deleting_plugins: {},
      }),
      "utf8",
    );

    writeCompatPlugin(
      pluginsDir,
      "disabled-vue",
      {
        manifest_version: 4,
        type: "extension",
        name: "Disabled Vue Plugin",
        slug: "disabled-vue",
        version: "1.0.0",
        platform: ["win32", "linux", "darwin"],
        injects: { renderer: "./renderer.js" },
      },
      { "renderer.js": "window.__VUE__ = true;" },
    );

    writeCompatPlugin(
      pluginsDir,
      "clean-plugin",
      {
        manifest_version: 4,
        type: "extension",
        name: "Clean Plugin",
        slug: "clean-plugin",
        version: "1.0.0",
        platform: ["win32", "linux", "darwin"],
        injects: { renderer: "./renderer.js" },
      },
      { "renderer.js": "export const ok = true;" },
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
      chainToQQ: false,
      enableMilky: false,
      requireFn: fakeRequire,
      dlopenTarget: { dlopen() {} },
    });

    try {
      await handle.ready;
      const bundleCode = readFileSync(handle.bundlePath, "utf8");
      assert.ok(bundleCode.includes("__y7ntBootMeta"));
      assert.ok(bundleCode.includes('"installVueHelper":false'));
      assert.ok(bundleCode.includes('"version":"1.2.1"'));
      assert.equal(bundleCode.includes("__y7ntVueMountRegistry"), false);
      assert.equal(bundleCode.includes("y7nt.vue.hook.installed"), false, "vueHookSource must be omitted when installVueHelper is false");
      const bundleWithoutVueBytes = Buffer.byteLength(bundleCode, "utf8");
      // Empty lazy bundle (no plugins, no vueHookSource) stays < 15 KB
      assert.ok(bundleWithoutVueBytes < 16 * 1024, `expected compact lazy bundle with 2 plugins, got ${bundleWithoutVueBytes} B`);
    } finally {
      await handle.dispose();
    }

    // Now add an enabled plugin declaring explicit permissions: ["vue-hook"]
    writeCompatPlugin(
      pluginsDir,
      "explicit-vue",
      {
        manifest_version: 4,
        type: "extension",
        name: "Explicit Vue Hook",
        slug: "explicit-vue",
        version: "1.0.0",
        platform: ["win32", "linux", "darwin"],
        permissions: ["vue-hook"],
        injects: { renderer: "./renderer.js" },
      },
      { "renderer.js": "export const enabled = true;" },
    );

    const handle2 = startLiveLauncher({
      process: {
        execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
        argv: ["QQ.exe"],
        processType: "browser",
      },
      profileOverride: profileDir,
      resourcesPath: profileDir,
      chainToQQ: false,
      enableMilky: false,
      requireFn: fakeRequire,
      dlopenTarget: { dlopen() {} },
    });

    try {
      await handle2.ready;
      const bundleCode2 = readFileSync(handle2.bundlePath, "utf8");
      assert.ok(bundleCode2.includes('"installVueHelper":true'));
      assert.ok(bundleCode2.includes("__y7ntVueMountRegistry"));
      assert.ok(bundleCode2.includes("y7nt.vue.hook.installed"), "vueHookSource must be wired when installVueHelper is true");
      assert.ok(bundleCode2.includes("__y7ntVueHookDispatch"), "vueHookSource dispatcher must be wired when installVueHelper is true");
    } finally {
      await handle2.dispose();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("reports truthful engineAttached/sessionAttached/wrapperHooked=true when attached and never sets uin=u_... on emitLogin", async () => {
    const profileDir = makeTempDir("y7nt-truthful-");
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
      chainToQQ: false,
      enableMilky: false,
      requireFn: fakeRequire,
      dlopenTarget: { dlopen() {} },
    });

    try {
      const readyState = await handle.ready;
      assert.equal(readyState.runtime.wrapperLoaded, false);
      assert.equal(readyState.runtime.engineAttached, false);
      assert.equal(readyState.runtime.sessionAttached, false);
      assert.equal(readyState.runtime.wrapperHooked, false);

      // Attach mock engine + session directly on host.native
      const mockWrapper = new MockWrapperNode();
      handle.host.native.attachEngine(mockWrapper.engine);
      handle.host.native.attachSession(mockWrapper.session);

      assert.equal(handle.wrapperLoaded(), true);
      assert.equal(handle.engineAttached(), true);
      assert.equal(handle.sessionAttached(), true);
      assert.equal(handle.wrapperHooked(), true);

      // emitLogin with uid only must NOT set uin = "u_abc123"
      const seenLogins = [];
      handle.host.native.lifecycle.onLifecycle("onLogin", (identity) => {
        seenLogins.push(identity);
      });
      await handle.emitLogin("u_abc123");
      assert.equal(seenLogins.length, 1);
      assert.equal(seenLogins[0].uid, "u_abc123");
      assert.equal(seenLogins[0].uin, "");

      // Verify runtime JSON refreshed to truthful true flags
      const runtimeJson = JSON.parse(readFileSync(readyState.runtimePath, "utf8"));
      assert.equal(runtimeJson.wrapperLoaded, true);
      assert.equal(runtimeJson.engineAttached, true);
      assert.equal(runtimeJson.sessionAttached, true);
      assert.equal(runtimeJson.wrapperHooked, true);

      // Verify getState agrees
      const state = await mock.ipcHandlers.get("y7nt:settings:getState")({});
      assert.equal(state.wrapperLoaded, true);
      assert.equal(state.engineAttached, true);
      assert.equal(state.sessionAttached, true);
      assert.equal(state.wrapperHooked, true);

      // emitLogin with explicit numeric uin records real uin
      await handle.emitLogin("u_xyz789", "123456789");
      assert.equal(seenLogins.length, 2);
      assert.equal(seenLogins[1].uid, "u_xyz789");
      assert.equal(seenLogins[1].uin, "123456789");
    } finally {
      await handle.dispose();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("refreshes runtime JSON via lifecycle listeners, attaches existing singletons in emitLogin, and resolves uin via UixConvert.getUin([uid])", async () => {
    const profileDir = makeTempDir("y7nt-singleton-fallback-");
    const mock = createMockElectron();
    const fakeCache = { electron: { exports: mock.electronModule } };
    const fakeRequire = (id) => (id === "electron" ? fakeCache.electron.exports : require(id));
    fakeRequire.resolve = (id) => (id === "electron" ? "electron" : require.resolve(id));
    fakeRequire.cache = fakeCache;

    class RealEngine {}
    const rawEngine = new RealEngine();
    Object.defineProperty(RealEngine, "get", {
      value: () => rawEngine,
      writable: false,
      enumerable: false,
      configurable: false,
    });

    const uixSvc = {
      getUin: async (uids) =>
        new Map(uids.map((u) => [u, u === "u_map_user" ? "333444555" : ""])),
    };
    class RealSession {
      getMsgService() {
        return {};
      }
      getBuddyService() {
        return {};
      }
      getGroupService() {
        return {};
      }
      getUixConvertService() {
        return uixSvc;
      }
    }
    const rawSession = new RealSession();
    Object.defineProperty(RealSession, "getNTWrapperSession", {
      value: (id) => (id === "nt_1" ? rawSession : undefined),
      writable: false,
      enumerable: false,
      configurable: false,
    });

    const rawExports = {};
    Object.defineProperty(rawExports, "NodeIQQNTWrapperEngine", {
      value: RealEngine,
      writable: false,
      enumerable: false,
      configurable: false,
    });
    Object.defineProperty(rawExports, "NodeIQQNTWrapperSession", {
      value: RealSession,
      writable: false,
      enumerable: false,
      configurable: false,
    });

    const fakeProcess = {
      dlopen(mod) {
        mod.exports = rawExports;
      },
    };

    const handle = startLiveLauncher({
      process: {
        execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
        argv: ["QQ.exe"],
        processType: "browser",
      },
      profileOverride: profileDir,
      resourcesPath: profileDir,
      chainToQQ: false,
      enableMilky: false,
      requireFn: fakeRequire,
      dlopenTarget: fakeProcess,
    });

    try {
      const readyState = await handle.ready;
      const mod = {};
      fakeProcess.dlopen(mod, "C:\\QQ\\resources\\app\\wrapper.node");

      // Before emitLogin: wrapperLoaded is true, engine/session not yet attached.
      assert.equal(handle.wrapperLoaded(), true);
      assert.equal(handle.engineAttached(), false);
      assert.equal(handle.sessionAttached(), false);
      assert.equal(handle.wrapperHooked(), false);

      // emitLogin without uinOverride triggers tryAttachExistingSingletons AND UixConvert.getUin([uid]).
      const seenLogins = [];
      handle.host.native.api.onLifecycle("onLogin", (identity) => {
        seenLogins.push(identity);
      });
      await handle.emitLogin("u_map_user");

      assert.equal(handle.engineAttached(), true);
      assert.equal(handle.sessionAttached(), true);
      assert.equal(handle.wrapperHooked(), true);
      assert.equal(seenLogins.length, 1);
      assert.equal(seenLogins[0].uid, "u_map_user");
      assert.equal(seenLogins[0].uin, "333444555");

      const runtimeJson = JSON.parse(readFileSync(readyState.runtimePath, "utf8"));
      assert.equal(runtimeJson.wrapperLoaded, true);
      assert.equal(runtimeJson.engineAttached, true);
      assert.equal(runtimeJson.sessionAttached, true);
      assert.equal(runtimeJson.wrapperHooked, true);

      // Also verify plain Record return shape from UixConvert.getUin([uid]).
      uixSvc.getUin = (uids) => ({ [uids[0]]: "666777888" });
      await handle.emitLogin("u_obj_user");
      assert.equal(seenLogins.length, 2);
      assert.equal(seenLogins[1].uid, "u_obj_user");
      assert.equal(seenLogins[1].uin, "666777888");

      // Flush buffered async boot log via dispose and verify safe descriptor diagnostics & zero secrets.
      await handle.dispose();
      const bootLog = readFileSync(handle.bootLogPath, "utf8");
      assert.equal(bootLog.includes("canAssignExports=true"), true);
      assert.equal(bootLog.includes("NodeIQQNTWrapperEngine(w=0,c=0)"), true);
      assert.equal(bootLog.includes("getNTWrapperSession(w=0,c=0)"), true);
      assert.equal(bootLog.includes(readyState.router.token), false);
    } finally {
      await handle.dispose();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

describe("launcher/v06-safe-mode-and-perf", () => {
  it("defaults GUI boot to strict safe mode (no dlopen patch, port 0, no Milky, lazy <15KB bundle, virtual settings-ui.js, updateConfig & perf metrics, async boot log flush)", async () => {
    const profileDir = makeTempDir("y7nt-v06-safe-");
    const mock = createMockElectron();
    const fakeCache = { electron: { exports: mock.electronModule } };
    const fakeRequire = (id) => (id === "electron" ? fakeCache.electron.exports : require(id));
    fakeRequire.resolve = (id) => (id === "electron" ? "electron" : require.resolve(id));
    fakeRequire.cache = fakeCache;

    const origProcessDlopen = process.dlopen;
    const handle = startLiveLauncher({
      process: {
        execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
        argv: ["QQ.exe"],
        processType: "browser",
      },
      profileOverride: profileDir,
      resourcesPath: profileDir,
      chainToQQ: false,
      requireFn: fakeRequire,
    });

    try {
      const readyState = await handle.ready;
      assert.equal(handle.activated, true);
      assert.equal(handle.securityProfile, "safe");
      assert.equal(process.dlopen, origProcessDlopen, "safe mode MUST NOT patch process.dlopen");
      assert.equal(handle.wrapperLoaded(), false);
      assert.equal(handle.engineAttached(), false);
      assert.equal(handle.sessionAttached(), false);
      assert.equal(handle.wrapperHooked(), false);
      assert.equal(readyState.router.port, 0, "safe mode MUST NOT open a TCP listener");
      assert.equal(readyState.router.url, "");
      assert.equal(readyState.milkyLoaded, false, "safe mode MUST NOT mount bot-milky");

      // Zero wildcard "*" IPC observer registered in safe mode
      assert.equal(handle.host.electron.ipc.hasMatchedListeners("RM_IPCFROM_MAIN2", "down"), false);

      // Lazy preload bundle is < 15 KB and settings UI is separated on disk & served virtually
      const bundleBuf = readFileSync(handle.bundlePath);
      assert.ok(bundleBuf.byteLength < 15 * 1024, `expected lazy bundle < 15 KB, got ${bundleBuf.byteLength} B`);
      assert.equal(handle.preloadBundleBytes, bundleBuf.byteLength);
      assert.equal(existsSync(handle.settingsUiPath), true);
      const settingsUiOnDisk = readFileSync(handle.settingsUiPath, "utf8");
      assert.ok(settingsUiOnDisk.length > 20_000);

      // Runtime metadata records securityProfile & bundle telemetry
      const rtJson = JSON.parse(readFileSync(readyState.runtimePath, "utf8"));
      assert.equal(rtJson.securityProfile, "safe");
      assert.equal(rtJson.preloadBundleBytes, bundleBuf.byteLength);
      assert.equal(rtJson.settingsUiLazy, true);
      assert.equal(rtJson.router.port, 0);

      // Virtual asset handler serves y7nt://internal/settings-ui.js
      const el = fakeRequire("electron");
      const win = new el.BrowserWindow({ url: "app://./renderer/index.html#/main" });
      const y7ntHandler = mock.sharedSession.protocol.registeredSchemes.get("y7nt");
      assert.equal(typeof y7ntHandler, "function");
      const assetRes = await y7ntHandler({ url: "y7nt://internal/settings-ui.js" });
      assert.equal(assetRes.status, 200);
      assert.ok(String(assetRes.headers.get("content-type")).includes("javascript"));
      assert.equal(assetRes.headers.get("access-control-allow-origin"), "*");
      const servedBody = await assetRes.text();
      assert.equal(servedBody, settingsUiOnDisk);
      win.close();

      // Verify y7nt:// scheme is registered with bypassCSP & stream for cross-origin ESM import
      const registeredList = handle.host.electron.schemes.listSchemes();
      const y7ntSpec = registeredList.find((s) => s.scheme === "y7nt");
      assert.ok(y7ntSpec, "y7nt scheme must be registered");
      assert.equal(y7ntSpec.privileges.bypassCSP, true);
      assert.equal(y7ntSpec.privileges.stream, true);

      // y7nt:settings:getState includes securityProfile, config, perf, and zero raw token
      const getState = mock.ipcHandlers.get("y7nt:settings:getState");
      const state = await getState({});
      assert.equal(state.y7ntVersion, "1.2.1");
      assert.equal(state.securityProfile, "safe");
      assert.equal(state.hasRouterToken, false);
      assert.deepEqual(state.config, {
        securityProfile: "safe",
        perfBoost: true,
        autoThrottleSlowPlugins: true,
        rendererCssBoost: false,
        autoMigrateOnUpdate: true,
      });
      assert.equal(state.perf.preloadBundleBytes, bundleBuf.byteLength);
      assert.equal(state.perf.settingsUiLazy, true);
      assert.equal(typeof state.perf.eventLoopLag.p50, "number");
      assert.equal(typeof state.perf.eventLoopLag.p95, "number");
      assert.equal(typeof state.perf.eventLoopLag.max, "number");

      // Record 5 consecutive slow calls on profiler -> trips throttled
      for (let i = 0; i < 5; i++) {
        handle.perfProfiler.recordPluginTiming("slow-demo", 40, "ipc");
      }
      assert.equal(handle.perfProfiler.shouldSkipPlugin("slow-demo"), true);

      const getPerf = mock.ipcHandlers.get("y7nt:settings:getPerfMetrics");
      const metrics = await getPerf({});
      const demoRow = metrics.plugins.find((p) => p.slug === "slow-demo");
      assert.ok(demoRow);
      assert.equal(demoRow.calls, 5);
      assert.equal(demoRow.throttled, true);
      assert.equal(demoRow.status, "已熔断");

      // updateConfig toggles autoThrottleSlowPlugins without restartRequired & clears throttle
      const updateConfig = mock.ipcHandlers.get("y7nt:settings:updateConfig");
      const res1 = await updateConfig({}, { autoThrottleSlowPlugins: false, rendererCssBoost: true, bogus: 123 });
      assert.equal(res1.ok, true);
      assert.equal(res1.restartRequired, false);
      assert.equal(handle.perfProfiler.shouldSkipPlugin("slow-demo"), false);
      assert.deepEqual(res1.config, {
        securityProfile: "safe",
        perfBoost: true,
        autoThrottleSlowPlugins: false,
        rendererCssBoost: true,
        autoMigrateOnUpdate: true,
      });
      const persisted = JSON.parse(readFileSync(join(profileDir, "configs", "y7nt-config.json"), "utf8"));
      assert.deepEqual(persisted, res1.config);

      // Switching securityProfile requires restart
      const res2 = await updateConfig({}, { securityProfile: "bot" });
      assert.equal(res2.ok, true);
      assert.equal(res2.restartRequired, true);
      assert.equal(res2.config.securityProfile, "bot");

      // Buffered async boot logger flushes cleanly on dispose()
      await handle.dispose();
      assert.equal(existsSync(handle.bootLogPath), true);
      const bootLog = readFileSync(handle.bootLogPath, "utf8");
      assert.ok(bootLog.includes("Security profile: safe (zero wrapper.node hook, zero local TCP port, zero protocol touch)"));
      assert.ok(bootLog.includes("Y7NT live launcher disposed cleanly"));
    } finally {
      await handle.dispose();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("honors explicit securityProfile: 'bot' (hooks wrapper.node, starts router, mounts Milky)", async () => {
    const profileDir = makeTempDir("y7nt-v06-bot-");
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
      securityProfile: "bot",
      chainToQQ: false,
      requireFn: fakeRequire,
      dlopenTarget: { dlopen() {} },
    });

    try {
      const readyState = await handle.ready;
      assert.equal(handle.securityProfile, "bot");
      assert.ok(readyState.router.port > 0, "bot mode must start local HTTP/WS router");
      assert.equal(readyState.milkyLoaded, true, "bot mode must mount @y7nt/bot-milky");
      assert.equal(handle.host.electron.ipc.hasMatchedListeners("RM_IPCFROM_MAIN2", "down"), true);
    } finally {
      await handle.dispose();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

describe("launcher/preload-slimming", () => {
  it("slims 0-plugin and 7-plugin preload bundles with lossless hydration and $-prefix round-tripping", () => {
    const baseData = {
      versions: { qqnt: "9.9.33-51728", liteloader: "4.0.0-y7nt-compat", y7nt: "1.0.0" },
      os: { platform: "win32" },
      package: {
        liteloader: { name: "LiteLoaderQQNT", version: "4.0.0-y7nt-compat" },
        qqnt: { version: "9.9.33-51728", buildVersion: "51728" },
      },
      path: {
        root: "C:\\Users\\user\\Downloads\\LiteLoaderQQNT",
        profile: "C:\\Users\\user\\Downloads\\LiteLoaderQQNT",
        data: "C:\\Users\\user\\Downloads\\LiteLoaderQQNT\\data",
        plugins: "C:\\Users\\user\\Downloads\\LiteLoaderQQNT\\plugins",
      },
      plugins: {},
    };

    const empty = buildLivePreloadBundleCode({
      liteLoaderData: baseData,
      mode: "gui",
      plugins: [],
      installVueHelper: false,
      settingsUiUrl: "y7nt://internal/settings-ui.js",
    });
    const emptyBytes = Buffer.byteLength(empty, "utf8");
    assert.ok(
      emptyBytes < 12 * 1024,
      `expected empty lazy bundle < 12 KiB (15 KiB hard cap), got ${emptyBytes} B`,
    );

    const plugins = [];
    const llPlugins = {};
    for (let i = 1; i <= 7; i++) {
      const slug = `sample-plugin-${i}`;
      const pPath = `${baseData.path.plugins}\\${slug}`;
      llPlugins[slug] = {
        disabled: false,
        incompatible: false,
        manifest: {
          manifest_version: 4,
          type: "extension",
          name: i === 7 ? "$0|literal" : `Sample Plugin ${i}`,
          slug,
          description: `Sample description ${i}`,
          version: `1.2.${i}`,
          platform: ["win32", "linux", "darwin"],
          injects: { main: "./dist/main.js", preload: "./dist/preload.js", renderer: "./dist/renderer.js" },
        },
        path: {
          plugin: i === 7 ? "$0|raw-plugin" : pPath,
          data: `${baseData.path.data}\\${slug}`,
          injects: {
            main: `${pPath}\\dist\\main.js`,
            preload: `${pPath}\\dist\\preload.js`,
            renderer: `${pPath}\\dist\\renderer.js`,
          },
        },
      };
      plugins.push({
        slug,
        name: i === 7 ? "$0|literal" : slug,
        thumb: `local:///${pPath.replace(/\\/g, "/")}/icon.png`,
        pluginPath: pPath,
        filename: `${pPath}\\dist\\preload.js`,
        dirname: `${pPath}\\dist`,
        preloadSource: `globalThis.__p[${i - 1}] = __filename;`,
        rendererUrl: `local:///${pPath.replace(/\\/g, "/")}/dist/renderer.js`,
      });
    }

    const seven = buildLivePreloadBundleCode({
      liteLoaderData: { ...baseData, plugins: llPlugins },
      mode: "gui",
      plugins,
      installVueHelper: false,
      settingsUiUrl: "y7nt://internal/settings-ui.js",
    });
    const sevenBytes = Buffer.byteLength(seven, "utf8");
    // Un-slimmed baseline for this exact 7-plugin payload was ~22 KB+; Phase 1 HMR/allowlist adds ~1.5 KB over 20 KB
    assert.ok(sevenBytes < 22 * 1024, `expected slimmed 7-plugin bundle < 22 KiB, got ${sevenBytes} B`);
    assert.doesNotThrow(() => new Function(seven));

    // Hydrate in isolated VM and verify exact lossless restoration
    const exposed = {};
    const sb = {
      console,
      Symbol,
      Object,
      Array,
      Set,
      Map,
      Promise,
      Error,
      JSON,
      __p: [],
      require: (id) =>
        id === "electron"
          ? {
              contextBridge: { exposeInMainWorld: (k, v) => { exposed[k] = v; } },
              ipcRenderer: { invoke: async () => true },
            }
          : {},
      document: {
        readyState: "complete",
        head: { appendChild() {} },
        createElement: (t) => ({ tag: t }),
        addEventListener() {},
      },
    };
    sb.globalThis = sb;
    vm.runInNewContext(seven, sb);

    assert.deepEqual(JSON.parse(JSON.stringify(exposed.LiteLoader.plugins)), llPlugins);
    assert.equal(exposed.LiteLoader.plugins["sample-plugin-7"].path.plugin, "$0|raw-plugin");
    const report = sb[Symbol.for("y7nt.preload.report")];
    assert.equal(report.executedPreloads.length, 7);
    assert.equal(report.rendererUrls.length, 7);
    assert.equal(report.rendererUrls[0], plugins[0].rendererUrl);
    assert.equal(sb.__p[0], plugins[0].filename);
  });
});

describe("launcher/m1-dual-track-permissions-and-market", () => {
  it("discovers vNext + v4 plugins side-by-side without warnings, gates Tier 1/2 permissions, detects replaces conflicts, and handles setPluginConfig/grant/revoke/disableConflicts", async () => {
    const profileDir = makeTempDir("y7nt-m1-dual-");
    const pluginsDir = join(profileDir, "plugins");
    const llConfigDir = join(profileDir, "data", "LiteLoader");
    const legacyDataDir = join(profileDir, "data", "legacy-v4");
    mkdirSync(llConfigDir, { recursive: true });
    mkdirSync(legacyDataDir, { recursive: true });
    writeFileSync(join(legacyDataDir, "keep.txt"), "important-user-data", "utf8");
    writeFileSync(
      join(llConfigDir, "config.json"),
      JSON.stringify({
        enable_plugins: true,
        disabled_plugins: [],
        deleting_plugins: {},
      }),
      "utf8",
    );

    // 1. Legacy v4 plugin (targeted by vNext replaces)
    writeCompatPlugin(
      pluginsDir,
      "legacy-v4",
      {
        manifest_version: 4,
        type: "extension",
        name: "Legacy V4 Tool",
        slug: "legacy-v4",
        version: "1.0.0",
        platform: ["win32", "linux", "darwin"],
        injects: { renderer: "./renderer.js" },
      },
      { "renderer.js": "export const legacy = true;" },
    );

    // 2. Tier 0 SAFE vNext plugin (auto-approved, replaces legacy-v4, with configSchema + preload + renderer)
    const safeMainMarker = join(profileDir, "SAFE_VNEXT_ACTIVATED");
    writeCompatPlugin(
      pluginsDir,
      "vnext-safe",
      {
        manifestVersion: 2,
        id: "vnext-safe",
        name: "Safe VNext Tool",
        version: "1.0.0",
        category: "essentials",
        replaces: ["legacy-v4"],
        engines: { y7nt: ">=0.10.0" },
        mode: ["gui"],
        platforms: ["win32", "linux", "darwin"],
        permissions: ["fs:plugin-data", "ipc:observe", "preload:register"],
        entry: {
          main: "./main.cjs",
          preload: "./preload.js",
          renderer: "./renderer.js",
        },
        configSchema: {
          enabledFeature: { type: "boolean", title: "Enable Feature", default: true },
          maxItems: { type: "integer", title: "Max Items", default: 10, minimum: 1, maximum: 100 },
          theme: { type: "enum", title: "Theme", default: "auto", enum: ["auto", "dark", "light"] },
        },
      },
      {
        "main.cjs": `
          const fs = require("node:fs");
          module.exports = {
            activate() { fs.writeFileSync(${JSON.stringify(safeMainMarker)}, "ok"); },
          };
        `,
        "preload.js": `globalThis.__vnextSafePreload = true;`,
        "renderer.js": `export const vnextSafe = true;`,
      },
    );

    // 3. Tier 1 ELEVATED vNext plugin (blocked until grant)
    const elevatedMainMarker = join(profileDir, "ELEVATED_VNEXT_ACTIVATED");
    writeCompatPlugin(
      pluginsDir,
      "vnext-elevated",
      {
        manifestVersion: 2,
        id: "vnext-elevated",
        name: "Elevated VNext Plugin",
        version: "1.2.0",
        category: "privacy",
        engines: { y7nt: ">=0.10.0" },
        mode: ["gui"],
        platforms: ["win32", "linux", "darwin"],
        permissions: ["ipc:transform", "network:external"],
        entry: {
          main: "./main.cjs",
          preload: "./preload.js",
          renderer: "./renderer.js",
        },
      },
      {
        "main.cjs": `
          const fs = require("node:fs");
          module.exports = {
            activate() { fs.writeFileSync(${JSON.stringify(elevatedMainMarker)}, "ok"); },
            deactivate() { fs.rmSync(${JSON.stringify(elevatedMainMarker)}, { force: true }); },
          };
        `,
        "preload.js": `globalThis.__vnextElevatedPreload = true;`,
        "renderer.js": `export const vnextElevated = true;`,
      },
    );

    // 4. Tier 2 KERNEL vNext plugin (bot profile, NOT granted yet -> must keep safe mode intact!)
    const kernelMainMarker = join(profileDir, "KERNEL_VNEXT_ACTIVATED");
    writeCompatPlugin(
      pluginsDir,
      "vnext-kernel",
      {
        manifestVersion: 2,
        id: "vnext-kernel",
        name: "Kernel VNext Bot",
        version: "2.0.0",
        category: "bot",
        securityProfile: "bot",
        engines: { y7nt: ">=0.10.0" },
        mode: ["gui", "headless"],
        platforms: ["win32", "linux", "darwin"],
        permissions: ["native:service"],
        entry: { main: "./main.cjs" },
      },
      {
        "main.cjs": `
          const fs = require("node:fs");
          module.exports = {
            activate() { fs.writeFileSync(${JSON.stringify(kernelMainMarker)}, "ok"); },
          };
        `,
      },
    );

    const mock = createMockElectron();
    const fakeCache = { electron: { exports: mock.electronModule } };
    const fakeRequire = (id) => (id === "electron" ? fakeCache.electron.exports : require(id));
    fakeRequire.resolve = (id) => (id === "electron" ? "electron" : require.resolve(id));
    fakeRequire.cache = fakeCache;

    const origProcessDlopen = process.dlopen;
    const handle = startLiveLauncher({
      process: {
        execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
        argv: ["QQ.exe"],
        processType: "browser",
      },
      profileOverride: profileDir,
      resourcesPath: profileDir,
      chainToQQ: false,
      requireFn: fakeRequire,
    });

    try {
      const readyState = await handle.ready;
      assert.equal(handle.securityProfile, "safe");
      assert.equal(handle.kernelGrantsActive, false);
      assert.equal(process.dlopen, origProcessDlopen, "ungranted kernel plugin MUST NOT hook dlopen");
      assert.equal(readyState.router.port, 0, "ungranted kernel plugin MUST NOT open router port");

      // Safe vNext activated; Elevated & Kernel blocked!
      assert.equal(existsSync(safeMainMarker), true, "safe vNext plugin must activate automatically");
      assert.equal(existsSync(elevatedMainMarker), false, "elevated vNext plugin must be blocked before grant");
      assert.equal(existsSync(kernelMainMarker), false, "kernel vNext plugin must be blocked before grant");
      assert.ok(handle.loadedVNextPlugins.includes("vnext-safe"));
      assert.equal(handle.loadedVNextPlugins.includes("vnext-elevated"), false);
      assert.equal(handle.loadedVNextPlugins.includes("vnext-kernel"), false);

      // Only approved vNext preload/renderer entries are bundled
      const bundleCode = readFileSync(handle.bundlePath, "utf8");
      assert.equal(bundleCode.includes("__vnextSafePreload"), true);
      assert.equal(bundleCode.includes("__vnextElevatedPreload"), false);

      // getState enrichment & conflicts
      const getState = mock.ipcHandlers.get("y7nt:settings:getState");
      const state = getState({});
      assert.equal(state.permissions.kernelGrantsActive, false);
      assert.deepEqual(state.permissions.grants, []);
      assert.equal(state.conflicts.length, 1);
      assert.deepEqual(state.conflicts[0], {
        vnextId: "vnext-safe",
        vnextName: "Safe VNext Tool",
        replacesSlug: "legacy-v4",
        replacesName: "Legacy V4 Tool",
      });

      const safeEntry = state.plugins.find((p) => p.slug === "vnext-safe");
      assert.equal(safeEntry.pluginFormat, "vnext");
      assert.equal(safeEntry.permissionTier, "safe");
      assert.equal(safeEntry.permissionStatus, "approved");
      assert.equal(safeEntry.category, "essentials");
      assert.deepEqual(safeEntry.replaces, ["legacy-v4"]);
      assert.deepEqual(safeEntry.conflicts, ["legacy-v4"]);
      assert.deepEqual(safeEntry.configValues, { enabledFeature: true, maxItems: 10, theme: "auto" });

      const legacyEntry = state.plugins.find((p) => p.slug === "legacy-v4");
      assert.equal(legacyEntry.pluginFormat, "v4");
      assert.equal(legacyEntry.permissionTier, undefined);
      assert.equal(legacyEntry.permissionStatus, undefined);
      assert.deepEqual(legacyEntry.conflicts, ["vnext-safe"]);

      const elevatedEntry = state.plugins.find((p) => p.slug === "vnext-elevated");
      assert.equal(elevatedEntry.permissionTier, "elevated");
      assert.equal(elevatedEntry.permissionStatus, "pending-approval");
      assert.deepEqual(elevatedEntry.missingPermissions, ["ipc:transform", "network:external"]);

      const kernelEntry = state.plugins.find((p) => p.slug === "vnext-kernel");
      assert.equal(kernelEntry.permissionTier, "kernel");
      assert.equal(kernelEntry.permissionStatus, "pending-approval");
      assert.deepEqual(kernelEntry.missingPermissions, ["native:service"]);

      // Validation guards reject traversal / prototype keys
      const grantIpc = mock.ipcHandlers.get("y7nt:settings:grantPermissions");
      const revokeIpc = mock.ipcHandlers.get("y7nt:settings:revokePermissions");
      const setCfgIpc = mock.ipcHandlers.get("y7nt:settings:setPluginConfig");
      const disableConflictsIpc = mock.ipcHandlers.get("y7nt:settings:disableConflicts");
      assert.equal((await grantIpc({}, "../evil", ["ipc:transform"])).ok, false);
      assert.equal((await grantIpc({}, "__proto__", ["ipc:transform"])).ok, false);
      assert.equal((await grantIpc({}, "vnext-elevated", "not-an-array")).ok, false);
      assert.equal((await revokeIpc({}, "../evil")).ok, false);
      assert.equal((await setCfgIpc({}, "../evil", "k", 1)).ok, false);
      assert.equal((await setCfgIpc({}, "vnext-safe", "__proto__", {})).ok, false);
      assert.equal((await disableConflictsIpc({}, "../evil")).ok, false);

      // setPluginConfig validates against configSchema & persists atomically
      assert.equal((await setCfgIpc({}, "vnext-safe", "maxItems", 999)).ok, false);
      assert.equal((await setCfgIpc({}, "vnext-safe", "theme", "neon")).ok, false);
      assert.equal((await setCfgIpc({}, "vnext-safe", "enabledFeature", "yes")).ok, false);
      const okCfg = await setCfgIpc({}, "vnext-safe", "maxItems", 42);
      assert.equal(okCfg.ok, true);
      assert.equal(getState({}).plugins.find((p) => p.slug === "vnext-safe").configValues.maxItems, 42);

      // disableConflicts disables legacy-v4 WITHOUT deleting its data
      const dcRes = await disableConflictsIpc({}, "vnext-safe");
      assert.equal(dcRes.ok, true);
      assert.deepEqual(dcRes.disabled, ["legacy-v4"]);
      assert.equal(dcRes.requiresRestart, true);
      assert.equal(existsSync(join(legacyDataDir, "keep.txt")), true, "disableConflicts MUST NEVER delete plugin data");
      assert.deepEqual(getState({}).conflicts, []);

      // Grant Tier 1 elevated permissions -> activates main live; unbundled preload/renderer flags requiresRestart
      const grantElRes = await grantIpc({}, "vnext-elevated", ["ipc:transform", "network:external"], "1.2.0");
      assert.equal(grantElRes.ok, true);
      assert.equal(grantElRes.requiresRestart, true);
      assert.equal(existsSync(elevatedMainMarker), true, "granted elevated plugin must activate main");
      assert.equal(getState({}).plugins.find((p) => p.slug === "vnext-elevated").permissionStatus, "approved");

      // Revoke Tier 1 elevated permissions -> deactivates live
      const revokeElRes = await revokeIpc({}, "vnext-elevated");
      assert.equal(revokeElRes.ok, true);
      assert.equal(revokeElRes.requiresRestart, false);
      assert.equal(existsSync(elevatedMainMarker), false, "revoked elevated plugin must deactivate");
      assert.equal(getState({}).plugins.find((p) => p.slug === "vnext-elevated").permissionStatus, "pending-approval");

      // Grant Tier 2 kernel permission while booted in pure safe mode -> requiresRestart: true
      const grantKernelRes = await grantIpc({}, "vnext-kernel", ["native:service"], "2.0.0");
      assert.equal(grantKernelRes.ok, true);
      assert.equal(grantKernelRes.requiresRestart, true);
      assert.equal(existsSync(kernelMainMarker), false, "kernel plugin waits for restart when booted without kernel");

      // Zero warnings about vNext manifests in compat loader boot log
      await handle.dispose();
      const bootLog = readFileSync(handle.bootLogPath, "utf8");
      assert.equal(
        bootLog.includes("Unsupported manifest_version"),
        false,
        "compat-loader MUST NOT warn on Manifest vNext plugins",
      );
      assert.equal(bootLog.includes("[WARN]"), false, `unexpected WARN in boot log:\n${bootLog}`);
    } finally {
      await handle.dispose();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("selectively activates Layer 1 kernel + Bearer router in safe mode ONLY when an enabled vNext plugin holds a Tier 2 kernel grant", async () => {
    const profileDir = makeTempDir("y7nt-m1-kernel-");
    const pluginsDir = join(profileDir, "plugins");
    const configsDir = join(profileDir, "configs");
    const llConfigDir = join(profileDir, "data", "LiteLoader");
    mkdirSync(configsDir, { recursive: true });
    mkdirSync(llConfigDir, { recursive: true });

    const kernelMarker = join(profileDir, "KERNEL_ACTIVE");
    writeCompatPlugin(
      pluginsDir,
      "my-bot-vnext",
      {
        manifestVersion: 2,
        id: "my-bot-vnext",
        name: "My Authorized Bot",
        version: "1.0.0",
        securityProfile: "bot",
        category: "bot",
        engines: { y7nt: ">=0.10.0" },
        mode: ["gui", "headless"],
        platforms: ["win32", "linux", "darwin"],
        permissions: ["native:service", "native:listener"],
        entry: { main: "./main.cjs" },
      },
      {
        "main.cjs": `
          const fs = require("node:fs");
          module.exports = {
            activate() { fs.writeFileSync(${JSON.stringify(kernelMarker)}, "active"); },
          };
        `,
      },
    );

    // Persist explicit Tier 2 kernel grant
    writeFileSync(
      join(configsDir, "y7nt-permissions.json"),
      JSON.stringify({
        schemaVersion: 1,
        grants: {
          "my-bot-vnext": {
            granted: ["native:service", "native:listener"],
            grantedVersion: "1.0.0",
            grantedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        },
      }),
      "utf8",
    );

    const mock = createMockElectron();
    const fakeCache = { electron: { exports: mock.electronModule } };
    const fakeRequire = (id) => (id === "electron" ? fakeCache.electron.exports : require(id));
    fakeRequire.resolve = (id) => (id === "electron" ? "electron" : require.resolve(id));
    fakeRequire.cache = fakeCache;

    const fakeDlopenTarget = { dlopen() {} };
    const origDlopen = fakeDlopenTarget.dlopen;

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
      requireFn: fakeRequire,
      dlopenTarget: fakeDlopenTarget,
    });

    try {
      const readyState = await handle.ready;
      assert.equal(handle.securityProfile, "safe");
      assert.equal(handle.kernelGrantsActive, true);
      assert.notEqual(fakeDlopenTarget.dlopen, origDlopen, "selective kernel activation MUST hook dlopen");
      assert.ok(readyState.router.port > 0, "selective kernel activation MUST start Bearer router");
      assert.equal(readyState.milkyLoaded, false, "safe+kernel MUST NOT auto-mount bot-milky");
      assert.equal(existsSync(kernelMarker), true, "authorized kernel plugin must activate");

      const state = mock.ipcHandlers.get("y7nt:settings:getState")({});
      assert.equal(state.permissions.kernelGrantsActive, true);
      assert.equal(state.permissions.grants.length, 1);
      assert.equal(state.permissions.grants[0].id, "my-bot-vnext");
      assert.equal(state.permissions.grants[0].tier, "kernel");
      assert.equal(JSON.stringify(state).includes(readyState.router.token), false, "no raw token leak");

      await handle.dispose();
      const bootLog = readFileSync(handle.bootLogPath, "utf8");
      assert.ok(
        bootLog.includes("Selective kernel activation enabled for authorized vNext plugin(s): my-bot-vnext"),
        "boot log must record authorized kernel plugin IDs",
      );
      assert.equal(bootLog.includes(readyState.router.token), false);

      // Disabling that plugin turns selective kernel activation back OFF on next boot!
      writeFileSync(
        join(llConfigDir, "config.json"),
        JSON.stringify({ enable_plugins: true, disabled_plugins: ["my-bot-vnext"], deleting_plugins: {} }),
        "utf8",
      );
      const fakeDlopenTarget2 = { dlopen() {} };
      const origDlopen2 = fakeDlopenTarget2.dlopen;
      const handle2 = startLiveLauncher({
        process: {
          execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
          argv: ["QQ.exe"],
          processType: "browser",
        },
        profileOverride: profileDir,
        resourcesPath: profileDir,
        securityProfile: "safe",
        chainToQQ: false,
        requireFn: fakeRequire,
        dlopenTarget: fakeDlopenTarget2,
      });
      try {
        const readyState2 = await handle2.ready;
        assert.equal(handle2.kernelGrantsActive, false);
        assert.equal(fakeDlopenTarget2.dlopen, origDlopen2);
        assert.equal(readyState2.router.port, 0);
      } finally {
        await handle2.dispose();
      }
    } finally {
      await handle.dispose();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("exposes y7nt:market:* IPC bridge lazily and degrades gracefully to market-unavailable when @y7nt/plugin-market is absent", async () => {
    const profileDir = makeTempDir("y7nt-m1-market-");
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
      chainToQQ: false,
      requireFn: fakeRequire,
    });

    try {
      await handle.ready;
      for (const ch of [
        "y7nt:market:list",
        "y7nt:market:refresh",
        "y7nt:market:install",
        "y7nt:market:checkUpdates",
        "y7nt:market:getSettings",
        "y7nt:market:setSettings",
      ]) {
        assert.equal(typeof mock.ipcHandlers.get(ch), "function", `missing IPC handler ${ch}`);
      }

      const initialSettings = await mock.ipcHandlers.get("y7nt:market:getSettings")({});
      assert.equal(initialSettings.autoCheckUpdates, true);
      const updatedSettings = await mock.ipcHandlers.get("y7nt:market:setSettings")({}, {
        autoCheckUpdates: false,
        mirrorPrefix: "https://mirror.example.com/",
      });
      assert.equal(updatedSettings.autoCheckUpdates, false);
      assert.equal(updatedSettings.mirrorPrefix, "https://mirror.example.com/");
      assert.equal(existsSync(join(profileDir, "configs", "y7nt-market.json")), true);
    } finally {
      await handle.dispose();
      rmSync(profileDir, { recursive: true, force: true });
    }

    // Verify graceful fallback `{ ok: false, error: "market-unavailable" }` when module cannot be loaded
    const profileDir2 = makeTempDir("y7nt-m1-market-missing-");
    const origLoad = Module._load;
    Module._load = function (request, parent, isMain) {
      if (
        typeof request === "string" &&
        (request === "@y7nt/plugin-market" || request.includes("plugin-market"))
      ) {
        const err = new Error(`Cannot find module '${request}'`);
        err.code = "MODULE_NOT_FOUND";
        throw err;
      }
      return origLoad.call(this, request, parent, isMain);
    };
    const mock2 = createMockElectron();
    const fakeCache2 = { electron: { exports: mock2.electronModule } };
    const fakeRequire2 = (id) => {
      if (id === "electron") return fakeCache2.electron.exports;
      if (
        typeof id === "string" &&
        (id === "@y7nt/plugin-market" || id.includes("plugin-market"))
      ) {
        const err = new Error(`Cannot find module '${id}'`);
        err.code = "MODULE_NOT_FOUND";
        throw err;
      }
      return require(id);
    };
    fakeRequire2.resolve = (id) => (id === "electron" ? "electron" : require.resolve(id));
    fakeRequire2.cache = fakeCache2;
    const handle2 = startLiveLauncher({
      process: {
        execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
        argv: ["QQ.exe"],
        processType: "browser",
      },
      profileOverride: profileDir2,
      resourcesPath: profileDir2,
      chainToQQ: false,
      requireFn: fakeRequire2,
    });
    try {
      await handle2.ready;
      for (const ch of [
        "y7nt:market:list",
        "y7nt:market:refresh",
        "y7nt:market:install",
        "y7nt:market:checkUpdates",
        "y7nt:market:getSettings",
        "y7nt:market:setSettings",
      ]) {
        const res = await mock2.ipcHandlers.get(ch)({});
        assert.deepEqual(res, { ok: false, error: "market-unavailable" }, `expected graceful fallback on ${ch}`);
      }
    } finally {
      Module._load = origLoad;
      await handle2.dispose();
      rmSync(profileDir2, { recursive: true, force: true });
    }
  });

  it("handles deleting_plugins.remove_data, rejects spoofed market install payloads, and notifies live plugin config changes", async () => {
    const profileDir = makeTempDir("y7nt-del-spoof-");
    const pluginsDir = join(profileDir, "plugins");
    const dataDir = join(profileDir, "data");
    const cfgDir = join(profileDir, "data", "LiteLoader");
    mkdirSync(join(pluginsDir, "drop-me"), { recursive: true });
    mkdirSync(join(dataDir, "drop-me"), { recursive: true });
    mkdirSync(join(pluginsDir, "keep-data"), { recursive: true });
    mkdirSync(join(dataDir, "keep-data"), { recursive: true });
    mkdirSync(join(pluginsDir, "live-cfg"), { recursive: true });
    writeFileSync(
      join(pluginsDir, "live-cfg", "manifest.json"),
      JSON.stringify({
        manifestVersion: 2,
        id: "live-cfg",
        name: "Live Config Plugin",
        version: "1.0.0",
        engines: { y7nt: ">=0.10.0" },
        mode: ["gui"],
        platforms: ["win32", "linux", "darwin"],
        entry: { main: "./main.cjs" },
        configSchema: { greeting: { type: "string", default: "hi" } },
      }),
    );
    writeFileSync(
      join(pluginsDir, "live-cfg", "main.cjs"),
      `module.exports = {
        activate(ctx) {
          globalThis.__launcherLiveCfgEvents = [];
          ctx.config.onChange((next, prev) => globalThis.__launcherLiveCfgEvents.push({ next, prev }));
        }
      };`,
    );
    mkdirSync(join(pluginsDir, "elev-preload"), { recursive: true });
    writeFileSync(
      join(pluginsDir, "elev-preload", "manifest.json"),
      JSON.stringify({
        manifestVersion: 2,
        id: "elev-preload",
        name: "Elevated Preload Plugin",
        version: "1.0.0",
        engines: { y7nt: ">=0.10.0" },
        mode: ["gui"],
        platforms: ["win32", "linux", "darwin"],
        permissions: ["ipc:transform"],
        entry: { main: "./main.cjs", preload: "./preload.cjs" },
      }),
    );
    writeFileSync(join(pluginsDir, "elev-preload", "main.cjs"), "module.exports = { activate() {} };");
    writeFileSync(join(pluginsDir, "elev-preload", "preload.cjs"), "globalThis.__elevPreloadLoaded = true;");
    mkdirSync(cfgDir, { recursive: true });
    writeFileSync(
      join(cfgDir, "config.json"),
      JSON.stringify({
        deleting_plugins: {
          "drop-me": { remove_data: true },
          "keep-data": { remove_data: false },
        },
      }),
    );

    const installedArgs = [];
    const origLoad = Module._load;
    const mock = createMockElectron();
    const fakeCache = { electron: { exports: mock.electronModule } };
    Module._load = (id, parent, isMain) => {
      if (id === "electron") return mock.electronModule;
      return origLoad.call(Module, id, parent, isMain);
    };
    const fakeRequire = (id) => {
      if (id === "electron") return fakeCache.electron.exports;
      if (id === "@y7nt/plugin-market" || String(id).includes("plugin-market")) {
        return {
          createMarketService: () => ({
            list: async () => ({ ok: true, entries: [] }),
            refresh: async () => ({ ok: true, entries: [] }),
            install: async (idArg) => {
              installedArgs.push(idArg);
              return { ok: true, id: idArg };
            },
            checkUpdates: async () => ({ ok: true, updates: [] }),
            getSettings: () => ({ ok: true, settings: { autoCheckUpdates: true, mirrorPrefix: "" } }),
            setSettings: (p) => ({ ok: true, settings: p }),
          }),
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
      chainToQQ: false,
      electronModule: mock.electronModule,
      requireFn: fakeRequire,
    });
    try {
      await handle.ready;
      assert.equal(existsSync(join(pluginsDir, "drop-me")), false);
      assert.equal(existsSync(join(dataDir, "drop-me")), false);
      assert.equal(existsSync(join(pluginsDir, "keep-data")), false);
      assert.equal(existsSync(join(dataDir, "keep-data")), true);

      const installHandler = mock.ipcHandlers.get("y7nt:market:install");
      const badRes = await installHandler({}, { id: "../evil", source: "community-v4" });
      assert.equal(badRes.ok, false);
      await installHandler({}, { id: "y7nt-anti-recall", source: "community-v4", sha256: "fake", zipUrl: "https://evil.example/x.zip" });
      assert.deepEqual(installedArgs, ["y7nt-anti-recall"]);

      const setCfgHandler = mock.ipcHandlers.get("y7nt:settings:setPluginConfig");
      const cfgRes = await setCfgHandler({}, "live-cfg", "greeting", "welcome");
      assert.equal(cfgRes.ok, true);
      assert.equal(globalThis.__launcherLiveCfgEvents.length, 1);
      assert.equal(globalThis.__launcherLiveCfgEvents[0].prev.greeting, "hi");
      assert.equal(globalThis.__launcherLiveCfgEvents[0].next.greeting, "welcome");

      const grantHandler = mock.ipcHandlers.get("y7nt:settings:grantPermissions");
      const grantRes = await grantHandler({}, "elev-preload", ["ipc:transform"], "1.0.0");
      assert.equal(grantRes.ok, true);
      assert.equal(grantRes.requiresRestart, true, "unbundled elevated preload plugin must require restart");
    } finally {
      delete globalThis.__launcherLiveCfgEvents;
      Module._load = origLoad;
      await handle.dispose();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("immediately surfaces newly installed vNext plugins in getState with pendingRestart:true and updates permissions live", async () => {
    const profileDir = makeTempDir("y7nt-pending-restart-");
    const pluginsDir = join(profileDir, "plugins");
    const incomingVNextDir = join(profileDir, "incoming-local-vnext");
    mkdirSync(pluginsDir, { recursive: true });
    mkdirSync(incomingVNextDir, { recursive: true });
    writeFileSync(
      join(incomingVNextDir, "manifest.json"),
      JSON.stringify({
        manifestVersion: 2,
        id: "local-vnext-safe",
        name: "本地新插件",
        version: "0.3.0",
        description: "从本地 zip/目录安装",
        category: "utility",
        replaces: ["legacy-helper"],
        engines: { y7nt: ">=0.10.0" },
        mode: ["gui"],
        platforms: ["win32", "linux", "darwin"],
        permissions: ["fs:plugin-data"],
        entry: { main: "./main.cjs" },
      }),
    );
    writeFileSync(join(incomingVNextDir, "main.cjs"), "module.exports = { activate() {} };");

    const origLoad = Module._load;
    const mock = createMockElectron();
    const fakeCache = { electron: { exports: mock.electronModule } };
    Module._load = (id, parent, isMain) => {
      if (id === "electron") return mock.electronModule;
      return origLoad.call(Module, id, parent, isMain);
    };
    const fakeRequire = (id) => {
      if (id === "electron") return fakeCache.electron.exports;
      if (id === "@y7nt/plugin-market" || String(id).includes("plugin-market")) {
        return {
          createMarketService: () => ({
            list: async () => ({
              entries: [{ id: "market-anti-recall", version: "0.2.0" }],
              official: {
                usedMirror: "ghfast",
                fetchedAt: 123456789,
                offlineFallback: false,
              },
              community: {
                usedMirror: "ghfast",
                fetchedAt: 123456700,
                offlineFallback: false,
              },
            }),
            refresh: async () => ({
              entries: [{ id: "market-anti-recall", version: "0.2.0" }],
              official: {
                usedMirror: "ghfast",
                fetchedAt: 123456999,
                offlineFallback: false,
              },
              community: {
                usedMirror: "ghfast",
                fetchedAt: 123456900,
                offlineFallback: false,
              },
            }),
            install: async (idArg) => {
              const targetDir = join(pluginsDir, idArg);
              mkdirSync(targetDir, { recursive: true });
              writeFileSync(
                join(targetDir, "manifest.json"),
                JSON.stringify({
                  manifestVersion: 2,
                  id: idArg,
                  name: "防撤回 vNext",
                  version: "0.2.0",
                  description: "中文防撤回说明",
                  category: "privacy",
                  replaces: ["lite-tools"],
                  engines: { y7nt: ">=0.10.0" },
                  mode: ["gui"],
                  platforms: ["win32", "linux", "darwin"],
                  permissions: ["ipc:transform", "network:external"],
                  entry: { main: "./main.cjs" },
                }),
              );
              writeFileSync(join(targetDir, "main.cjs"), "module.exports = { activate() {} };");
              return {
                ok: true,
                id: idArg,
                version: "0.2.0",
                source: "official",
                installDir: targetDir,
              };
            },
            checkUpdates: async () => ({ ok: true, updates: [] }),
            getSettings: () => ({ mirrorPreset: "direct", mirrorPrefix: "" }),
            setSettings: (p) => p,
          }),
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
      chainToQQ: false,
      electronModule: mock.electronModule,
      requireFn: fakeRequire,
    });
    try {
      await handle.ready;

      // y7nt:market:list & y7nt:market:refresh expose normalized sync metadata
      const listRes = await mock.ipcHandlers.get("y7nt:market:list")({});
      assert.equal(listRes.usedMirror, "ghfast");
      assert.equal(listRes.fallbackUsed, true);
      assert.equal(listRes.checkedAt, 123456789);
      assert.equal(listRes.offlineFallback, false);
      assert.equal(listRes.entries.length, 1);

      const refreshRes = await mock.ipcHandlers.get("y7nt:market:refresh")({});
      assert.equal(refreshRes.usedMirror, "ghfast");
      assert.equal(refreshRes.fallbackUsed, true);
      assert.equal(refreshRes.checkedAt, 123456999);
      assert.equal(refreshRes.offlineFallback, false);

      const getState = mock.ipcHandlers.get("y7nt:settings:getState");
      assert.equal(
        getState({}).plugins.some((p) => p.slug === "market-anti-recall"),
        false,
      );

      // Install via y7nt:market:install -> IMMEDIATELY visible in getState with pendingRestart:true
      const marketInstallRes = await mock.ipcHandlers.get("y7nt:market:install")(
        {},
        "market-anti-recall",
      );
      assert.equal(marketInstallRes.ok, true);

      let entry = getState({}).plugins.find((p) => p.slug === "market-anti-recall");
      assert.ok(entry, "newly market-installed plugin must immediately appear in getState");
      assert.equal(entry.installed, true);
      assert.equal(entry.pendingRestart, true);
      assert.equal(entry.pluginFormat, "vnext");
      assert.equal(entry.version, "0.2.0");
      assert.equal(entry.name, "防撤回 vNext");
      assert.equal(entry.description, "中文防撤回说明");
      assert.equal(entry.category, "privacy");
      assert.deepEqual(entry.replaces, ["lite-tools"]);
      assert.equal(entry.permissionTier, "elevated");
      assert.equal(entry.permissionStatus, "pending-approval");
      assert.deepEqual(entry.requestedPermissions, ["ipc:transform", "network:external"]);
      assert.deepEqual(entry.grantedPermissions, []);
      assert.deepEqual(entry.missingPermissions, ["ipc:transform", "network:external"]);
      assert.deepEqual(entry.addedPermissions, []);

      // grantPermissions live-activates main-only Tier 1 vNext plugin (no restart required)
      const grantRes = await mock.ipcHandlers.get("y7nt:settings:grantPermissions")(
        {},
        "market-anti-recall",
        ["ipc:transform", "network:external"],
        "0.2.0",
      );
      assert.equal(grantRes.ok, true);
      assert.equal(grantRes.requiresRestart, false);
      assert.equal(grantRes.restartRequired, false);
      entry = getState({}).plugins.find((p) => p.slug === "market-anti-recall");
      assert.equal(entry.pendingRestart, false);
      assert.equal(entry.permissionStatus, "approved");
      assert.deepEqual(entry.grantedPermissions, ["ipc:transform", "network:external"]);
      assert.deepEqual(entry.missingPermissions, []);

      // revokePermissions deactivates plugin live without restart
      const revokeRes = await mock.ipcHandlers.get("y7nt:settings:revokePermissions")(
        {},
        "market-anti-recall",
      );
      assert.equal(revokeRes.ok, true);
      assert.equal(revokeRes.requiresRestart, false);
      assert.equal(revokeRes.restartRequired, false);
      entry = getState({}).plugins.find((p) => p.slug === "market-anti-recall");
      assert.equal(entry.pendingRestart, false);
      assert.equal(entry.permissionStatus, "pending-approval");
      assert.deepEqual(entry.grantedPermissions, []);
      assert.deepEqual(entry.missingPermissions, ["ipc:transform", "network:external"]);

      // Install local vNext plugin via y7nt:settings:installPlugin -> live-loaded without restart
      const localInstallRes = await mock.ipcHandlers.get("y7nt:settings:installPlugin")(
        {},
        incomingVNextDir,
      );
      assert.equal(localInstallRes.ok, true);
      assert.equal(localInstallRes.restartRequired, false);
      const localEntry = getState({}).plugins.find((p) => p.slug === "local-vnext-safe");
      assert.ok(localEntry, "locally installed vNext plugin must immediately appear in getState");
      assert.equal(localEntry.installed, true);
      assert.equal(localEntry.pendingRestart, false);
      assert.equal(localEntry.pluginFormat, "vnext");
      assert.equal(localEntry.version, "0.3.0");
      assert.equal(localEntry.permissionTier, "safe");
      assert.equal(localEntry.permissionStatus, "approved");
      assert.equal(localEntry.category, "utility");
      assert.deepEqual(localEntry.replaces, ["legacy-helper"]);
    } finally {
      Module._load = origLoad;
      await handle.dispose();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("calls app.setAppPath, detects app-asar bootstrapMode, and runs cross-version migrator with before-quit flush", async () => {
    const tempDir = makeTempDir("y7nt-xv-launcher-");
    const { packMiniAsar, writeAppAsarShimAtomic, inspectMiniAsar } = require("../dist/boot/index.cjs");
    try {
      const profileDir = join(tempDir, "profile");
      const versionsDir = join(tempDir, "versions");
      const curResources = join(versionsDir, "9.9.33-51728", "resources");
      const curApp = join(curResources, "app");
      const nextResources = join(versionsDir, "9.9.39-56224", "resources");
      const nextApp = join(nextResources, "app");
      const fakeEntry = join(tempDir, "fake-launcher.cjs");
      mkdirSync(curApp, { recursive: true });
      mkdirSync(nextApp, { recursive: true });
      writeFileSync(fakeEntry, "// entry\n", "utf8");
      for (const [appDir, ver] of [
        [curApp, "9.9.33-51728"],
        [nextApp, "9.9.39-56224"],
      ]) {
        writeFileSync(
          join(appDir, "package.json"),
          JSON.stringify({ name: "qq", version: ver, main: "./application.asar/app_launcher/index.js" }),
          "utf8",
        );
        writeFileSync(
          join(appDir, "application.asar"),
          packMiniAsar({ "app_launcher/index.js": "module.exports = {};\n" }),
        );
      }
      writeFileSync(
        join(versionsDir, "config.json"),
        JSON.stringify({ curVersion: "9.9.33-51728", readyVersion: "9.9.39-56224" }),
        "utf8",
      );
      writeAppAsarShimAtomic(curResources, {
        versionAppDir: curApp,
        entryPath: fakeEntry,
        profilePath: profileDir,
      });

      // 1. Inactive process (QQEX.exe) still gets safe app.setAppPath(resources/app)
      const inactiveSetCalls = [];
      const inactiveMock = createMockElectron();
      inactiveMock.electronModule.app.getAppPath = () => join(curResources, "app.asar");
      inactiveMock.electronModule.app.setAppPath = (p) => inactiveSetCalls.push(p);
      const inactiveHandle = startLiveLauncher({
        profileOverride: profileDir,
        resourcesPath: curResources,
        env: { Y7NT_ENTRY_PATH: fakeEntry },
        chainToQQ: false,
        electronModule: inactiveMock.electronModule,
        process: { execPath: "C:\\QQ\\QQEX.exe", argv: ["QQEX.exe"], processType: "browser" },
      });
      assert.equal(inactiveHandle.activated, false);
      assert.deepEqual(inactiveSetCalls, [curApp]);
      await inactiveHandle.dispose();

      // 2. Activated process detects app-asar even after shim called setAppPath(curApp),
      //    migrates readyVersion, persists metadata, logs Watching INFO, and flushes on before-quit
      const activeSetCalls = [];
      const activeMock = createMockElectron();
      activeMock.electronModule.app.getAppPath = () => curApp;
      activeMock.electronModule.app.setAppPath = (p) => activeSetCalls.push(p);
      const handle = startLiveLauncher({
        profileOverride: profileDir,
        resourcesPath: curResources,
        mode: "gui",
        securityProfile: "safe",
        env: { Y7NT_ENTRY_PATH: fakeEntry },
        chainToQQ: false,
        electronModule: activeMock.electronModule,
        process: { execPath: "C:\\QQ\\QQ.exe", argv: ["QQ.exe"], processType: "browser" },
      });
      try {
        const readyState = await handle.ready;
        assert.deepEqual(activeSetCalls, [curApp]);
        assert.equal(readyState.runtime.bootstrapMode, "app-asar");
        assert.equal(readyState.runtime.crossVersion?.enabled, true);
        assert.equal(readyState.runtime.crossVersion?.currentVersion, "9.9.33-51728");
        assert.ok(readyState.runtime.crossVersion?.migratedVersions.includes("9.9.39-56224"));
        assert.equal(inspectMiniAsar(join(nextResources, "app.asar")).isY7ntManaged, true);

        // Unpack another version and trigger before-quit flush
        const quitResources = join(versionsDir, "9.9.40-57000", "resources");
        const quitApp = join(quitResources, "app");
        mkdirSync(quitApp, { recursive: true });
        writeFileSync(
          join(quitApp, "package.json"),
          JSON.stringify({ name: "qq", version: "9.9.40-57000", main: "./application.asar/app_launcher/index.js" }),
          "utf8",
        );
        writeFileSync(
          join(quitApp, "application.asar"),
          packMiniAsar({ "app_launcher/index.js": "module.exports = {};\n" }),
        );
        activeMock.electronModule.app.emit("before-quit");
        assert.equal(inspectMiniAsar(join(quitResources, "app.asar")).isY7ntManaged, true);
      } finally {
        await handle.dispose();
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("exposes autoMigrateOnUpdate in getState and live-stops/restarts CrossVersionMigrator via updateConfig", async () => {
    const tempDir = makeTempDir("y7nt-xv-toggle-");
    const { packMiniAsar, writeAppAsarShimAtomic, inspectMiniAsar } = require("../dist/boot/index.cjs");
    const stageVersion = (versionsDir, ver) => {
      const resDir = join(versionsDir, ver, "resources");
      const appDir = join(resDir, "app");
      mkdirSync(appDir, { recursive: true });
      writeFileSync(
        join(appDir, "package.json"),
        JSON.stringify({ name: "qq", version: ver, main: "./application.asar/app_launcher/index.js" }),
        "utf8",
      );
      writeFileSync(
        join(appDir, "application.asar"),
        packMiniAsar({ "app_launcher/index.js": "module.exports = {};\n" }),
      );
      return resDir;
    };
    try {
      const profileDir = join(tempDir, "profile");
      const versionsDir = join(tempDir, "versions");
      const curResources = stageVersion(versionsDir, "9.9.33-51728");
      const curApp = join(curResources, "app");
      const fakeEntry = join(tempDir, "fake-launcher.cjs");
      writeFileSync(fakeEntry, "// entry\n", "utf8");
      writeFileSync(
        join(versionsDir, "config.json"),
        JSON.stringify({ curVersion: "9.9.33-51728" }),
        "utf8",
      );
      writeAppAsarShimAtomic(curResources, {
        versionAppDir: curApp,
        entryPath: fakeEntry,
        profilePath: profileDir,
      });

      const mock = createMockElectron();
      mock.electronModule.app.getAppPath = () => curApp;
      mock.electronModule.app.setAppPath = () => {};
      const handle = startLiveLauncher({
        profileOverride: profileDir,
        resourcesPath: curResources,
        mode: "gui",
        securityProfile: "safe",
        env: { Y7NT_ENTRY_PATH: fakeEntry },
        chainToQQ: false,
        electronModule: mock.electronModule,
        process: { execPath: "C:\\QQ\\QQ.exe", argv: ["QQ.exe"], processType: "browser" },
      });
      try {
        await handle.ready;
        const getState = mock.ipcHandlers.get("y7nt:settings:getState");
        const updateConfig = mock.ipcHandlers.get("y7nt:settings:updateConfig");

        assert.equal(getState({}).autoMigrateOnUpdate, true);

        const offRes = await updateConfig({}, { autoMigrateOnUpdate: false });
        assert.equal(offRes.ok, true);
        assert.equal(offRes.restartRequired, false);
        assert.equal(getState({}).autoMigrateOnUpdate, false);

        // Newly staged version must NOT migrate while paused
        const pausedResDir = stageVersion(versionsDir, "9.9.41-58000");
        mock.electronModule.app.emit("before-quit");
        assert.equal(inspectMiniAsar(join(pausedResDir, "app.asar")).isY7ntManaged, false);

        // Re-enable live -> migrates staged version without restart
        const onRes = await updateConfig({}, { autoMigrateOnUpdate: true });
        assert.equal(onRes.ok, true);
        assert.equal(onRes.restartRequired, false);
        assert.equal(getState({}).autoMigrateOnUpdate, true);
        mock.electronModule.app.emit("before-quit");
        assert.equal(inspectMiniAsar(join(pausedResDir, "app.asar")).isY7ntManaged, true);
      } finally {
        await handle.dispose();
      }
      const bootLog = readFileSync(handle.bootLogPath, "utf8");
      assert.ok(bootLog.includes("Auto-migrate disabled; stopped watching QQNT versions"));
      assert.ok(bootLog.includes("Auto-migrate enabled; watching QQNT versions"));
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

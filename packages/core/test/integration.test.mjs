import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  MockBrowserWindow,
  MockElectron40Session,
  MockWrapperNode,
} from "../../sdk/dist/testing.mjs";

import {
  FRAMEWORK_BUNDLE_PRELOAD_ID,
  auditPreloadSource,
  buildPreloadBundleCode,
  createY7NTHost,
  writePreloadBundle,
} from "../dist/index.mjs";

import { createLiteLoaderCompatAdapter } from "../../compat-liteloader-v4/dist/index.mjs";
import milkyPlugin from "../../bot-milky/dist/index.mjs";

function makeTempProfile() {
  return mkdtempSync(join(tmpdir(), "y7nt-int-"));
}

describe("integration/process-guard-isolation", () => {
  it("stays completely inert for QQEX.exe, --loadapp=exAppDoc, and --type=renderer", async () => {
    const profileDir = makeTempProfile();
    const origDlopen = process.dlopen;
    try {
      const cases = [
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
      ];

      for (const proc of cases) {
        const host = createY7NTHost({
          process: proc,
          profileOverride: profileDir,
        });
        assert.equal(host.activated, false);
        assert.equal(host.native, undefined);
        assert.equal(host.electron, undefined);
        assert.equal(host.runtime, undefined);

        const res = await host.start();
        assert.equal(res.activated, false);
        assert.equal(process.dlopen, origDlopen);

        await host.dispose();
        assert.equal(process.dlopen, origDlopen);
      }
    } finally {
      process.dlopen = origDlopen;
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

describe("integration/gui-full-stack", () => {
  it("boots Layers 0-3, hooks wrapper.node dlopen, survives 500 windows O(1), runs compat + bot-milky, and tears down cleanly", async () => {
    const profileDir = makeTempProfile();
    const pluginsDir = join(profileDir, "plugins");
    const mockLlPluginDir = join(pluginsDir, "lite-tools");
    mkdirSync(mockLlPluginDir, { recursive: true });
    writeFileSync(
      join(mockLlPluginDir, "manifest.json"),
      JSON.stringify({
        manifest_version: 4,
        type: "extension",
        name: "Mock Lite Tools",
        slug: "lite-tools",
        version: "4.0.6",
        dependencies: ["ipc_interceptor"],
        platform: ["win32", "linux", "darwin"],
        injects: { main: "./index.js" },
      }),
      "utf8",
    );
    writeFileSync(join(mockLlPluginDir, "index.js"), "module.exports = {};\n", "utf8");

    const origDlopen = process.dlopen;
    const mockWrapper = new MockWrapperNode();

    const host = createY7NTHost({
      process: {
        execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
        argv: ["QQ.exe"],
        processType: "browser",
      },
      profileOverride: profileDir,
      mode: "gui",
      installDlopenHook: false,
      autoLoadPlugins: false,
      runtime: {
        router: { host: "127.0.0.1", port: 0 },
      },
    });

    try {
      assert.equal(host.activated, true);
      assert.equal(host.mode, "gui");
      assert.ok(host.native);
      assert.ok(host.electron);
      assert.ok(host.runtime);

      // Install dlopen hook with fake target to intercept wrapper.node
      let interceptedWrapper = false;
      const fakeProcess = {
        dlopen(mod, filename) {
          if (String(filename).toLowerCase().endsWith("wrapper.node")) {
            mod.exports = mockWrapper.exports;
            return;
          }
          throw new Error(`Unexpected dlopen: ${filename}`);
        },
      };
      const offDlopen = host.native.installDlopenHook({
        target: fakeProcess,
        onWrapperLoaded() {
          interceptedWrapper = true;
        },
      });
      const fakeModule = { exports: {} };
      fakeProcess.dlopen(fakeModule, "C:\\Program Files\\Tencent\\QQNT\\versions\\9.9.33-51728\\resources\\app\\wrapper.node");
      assert.equal(interceptedWrapper, true, "dlopen hook must intercept wrapper.node");
      const wrappedExports = fakeModule.exports;
      assert.ok(wrappedExports);
      host.native.attachEngine(mockWrapper.engine);
      host.native.attachSession(mockWrapper.session, { uin: "10001", uid: "u_10001" });

      // Layer 2: 500 BrowserWindows on MockElectron40Session stay O(1), 0 undefined unregisters, 0 sync XHR
      const session = new MockElectron40Session();
      const bundle = writePreloadBundle({
        cacheDir: join(profileDir, "cache"),
        entries: [
          {
            id: "test-plugin",
            source: "return { ok: true };",
          },
        ],
      });
      const bundleCode = readFileSync(bundle.bundlePath, "utf8");
      assert.equal(
        auditPreloadSource(bundleCode).length,
        0,
        "generated preload bundle must contain zero sync XHR / sendSync / local:///",
      );
      assert.ok(buildPreloadBundleCode({ entries: [] }).code.includes("y7nt.preload.loaded"));

      host.electron.preloads.attachSession(session);
      host.electron.preloads.register({
        id: FRAMEWORK_BUNDLE_PRELOAD_ID,
        type: "frame",
        filePath: bundle.bundlePath,
        ownerId: "host",
      });

      const windows = [];
      for (let i = 0; i < 500; i++) {
        const win = new MockBrowserWindow({ url: `app://qqnt/win-${i}` });
        host.electron.windows.trackWindow(win);
        if (i % 100 === 0) {
          session.setPreloads(["C:\\QQ\\preload_qq_browser_base.js"]);
        }
        windows.push(win);
      }

      assert.equal(host.electron.windows.listWindows().length, 500);
      assert.equal(
        session.unregisteredIds.includes(undefined),
        false,
        "must never call unregisterPreloadScript(undefined)",
      );
      assert.equal(
        session.unregisteredIds.includes(FRAMEWORK_BUNDLE_PRELOAD_ID),
        false,
        "framework preload ID must never be unregistered by setPreloads",
      );
      assert.ok(
        session.getPreloadScripts().length <= 2,
        `expected O(1) preload scripts, got ${session.getPreloadScripts().length}`,
      );

      for (const win of windows) win.close();
      assert.equal(host.electron.windows.listWindows().length, 0);

      // Register & activate bot-milky plugin on the integrated host
      host.runtime.plugins.registerPlugin(
        {
          manifestVersion: 2,
          id: "bot-milky",
          name: "Bot Milky",
          version: "0.1.0",
          engines: { y7nt: ">=0.1.0" },
          mode: ["gui", "headless"],
          platforms: ["win32", "linux", "darwin"],
          entry: { main: "./index.mjs" },
        },
        milkyPlugin,
      );

      // Attach compat-liteloader-v4 adapter
      const compat = createLiteLoaderCompatAdapter({
        paths: {
          root: profileDir,
          profile: profileDir,
          data: join(profileDir, "data"),
          plugins: pluginsDir,
        },
        ipcBus: host.electron.ipc,
      });
      assert.ok(compat.plugins.some((p) => p.manifest.slug === "lite-tools"));

      const started = await host.start();
      assert.equal(started.activated, true);
      assert.ok(started.router);
      const loaded = await host.runtime.plugins.loadAll();
      assert.deepEqual(loaded.loaded, ["bot-milky"]);

      // Verify Bearer-authenticated Milky actions route on host router
      const unauth = await fetch(`${started.router.url}/api/plugins/bot-milky/actions`);
      assert.equal(unauth.status, 401);
      const authed = await fetch(`${started.router.url}/api/plugins/bot-milky/actions`, {
        headers: { Authorization: `Bearer ${started.router.token}` },
      });
      assert.equal(authed.status, 200);
      const body = await authed.json();
      assert.equal(body.status, "ok");
      assert.ok(Array.isArray(body.data?.actions) && body.data.actions.length > 0);

      // Trigger login event and verify listener ref-count active before dispose
      host.native.lifecycle.onLogin({
        identity: { uin: "10001", uid: "u_10001" },
        session: mockWrapper.session,
      });
      assert.equal(host.native.api.isLoggedIn(), true);

      // Dispose compat + host -> native listener ref-count must drop to 0
      compat.dispose();
      offDlopen();
      await host.dispose();

      assert.equal(host.native.hub.getSubscriberCount(), 0);
      assert.equal(mockWrapper.getService("Msg").getListenerCount(), 0);
      assert.equal(interceptedWrapper, true);
    } finally {
      await host.dispose();
      process.dlopen = origDlopen;
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

describe("integration/headless-mode", () => {
  it("skips Electron Layer 2 while running Layer 1 native kernel + Layer 3 router", async () => {
    const profileDir = makeTempProfile();
    const host = createY7NTHost({
      process: {
        execPath: "/opt/QQ/qq",
        argv: ["/opt/QQ/qq", "--y7nt-headless"],
        processType: "browser",
      },
      profileOverride: profileDir,
      installDlopenHook: false,
      autoLoadPlugins: false,
      runtime: {
        router: { host: "127.0.0.1", port: 0 },
      },
    });

    try {
      assert.equal(host.activated, true);
      assert.equal(host.mode, "headless");
      assert.equal(host.electron, undefined, "Layer 2 Electron host must be skipped in headless mode");
      assert.ok(host.native);
      assert.ok(host.runtime);

      host.runtime.plugins.registerPlugin(
        {
          manifestVersion: 2,
          id: "headless-ping",
          name: "Headless Ping",
          version: "0.1.0",
          engines: { y7nt: ">=0.1.0" },
          mode: ["headless"],
          platforms: ["win32", "linux", "darwin"],
          entry: { main: "./index.mjs" },
        },
        {
          activate(ctx) {
            ctx.effect(
              ctx.router.get("/ping", (_req, res) => res.json({ mode: ctx.mode, ok: true })),
            );
          },
        },
      );

      const started = await host.start();
      assert.equal(started.mode, "headless");
      const loaded = await host.runtime.plugins.loadAll();
      assert.deepEqual(loaded.loaded, ["headless-ping"]);

      const resp = await fetch(`${started.router.url}/api/plugins/headless-ping/ping`, {
        headers: { Authorization: `Bearer ${started.router.token}` },
      });
      assert.equal(resp.status, 200);
      assert.deepEqual(await resp.json(), { mode: "headless", ok: true });
    } finally {
      await host.dispose();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

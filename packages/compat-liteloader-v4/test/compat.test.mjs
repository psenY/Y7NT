import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const bundlePath =
  process.env.Y7NT_COMPAT_BUNDLE ??
  new URL("../dist/index.mjs", import.meta.url).href;
const sdkTestingPath =
  process.env.Y7NT_SDK_TESTING_BUNDLE ??
  new URL("../../sdk/dist/testing.mjs", import.meta.url).href;

const compat = await import(
  bundlePath.startsWith("file:") ? bundlePath : pathToFileURL(bundlePath).href
);
const { createMockPluginContext, MockBrowserWindow } = await import(
  sdkTestingPath.startsWith("file:")
    ? sdkTestingPath
    : pathToFileURL(sdkTestingPath).href
);

async function waitFor(fn, timeoutMs = 2000, intervalMs = 10) {
  const deadline = Date.now() + timeoutMs;
  while (!fn() && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return Boolean(fn());
}

// Realistic LLQQNT manifest v4 fixtures (lite-tools, HK-Theme, Kill-Update)
const LITE_TOOLS_MANIFEST = {
  manifest_version: 4,
  type: "extension",
  name: "轻量工具箱",
  slug: "lite-tools",
  description: "Mock lite-tools v4 fixture with ipc_interceptor dependency",
  version: "4.0.6",
  authors: [{ name: "mock-author", link: "https://example.com" }],
  dependencies: ["ipc_interceptor"],
  platform: ["win32", "linux", "darwin"],
  injects: {
    main: "./dist/main/index.js",
    preload: "./dist/preload/index.js",
    renderer: "./dist/renderer/index.ll.js",
  },
};

const HK_THEME_MANIFEST = {
  manifest_version: 4,
  type: "theme",
  name: "HK Theme",
  slug: "LiteLoaderQQNT-HK-Theme",
  description: "Mock HK-Theme v4 fixture",
  version: "1.0.6",
  platform: ["win32", "linux", "darwin"],
  injects: {
    renderer: "./src/renderer.js",
  },
};

const KILL_UPDATE_MANIFEST = {
  manifest_version: 4,
  type: "extension",
  name: "Kill Update",
  slug: "kill-update",
  description: "Mock Kill-Update v4 fixture",
  version: "0.1.6",
  platform: ["win32"],
  injects: {
    main: "./src/main.js",
  },
};

function createTempPluginTree() {
  const root = mkdtempSync(join(tmpdir(), "y7nt-compat-test-"));
  const pluginsDir = join(root, "plugins");
  const dataDir = join(root, "data");
  mkdirSync(pluginsDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });

  const writePlugin = (folder, manifest) => {
    const dir = join(pluginsDir, folder);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  };

  writePlugin("lite-tools.v4.0.6", LITE_TOOLS_MANIFEST);
  writePlugin("LiteLoaderQQNT-HK-Theme-main", HK_THEME_MANIFEST);
  writePlugin("LiteLoaderQQNT-Kill-Update-0.1.6", KILL_UPDATE_MANIFEST);

  // Add a plugin depending on HK-Theme to verify topological sort order
  writePlugin("theme-addon", {
    manifest_version: 4,
    type: "extension",
    name: "Theme Addon",
    slug: "theme-addon",
    version: "1.0.0",
    dependencies: ["LiteLoaderQQNT-HK-Theme"],
    platform: ["win32", "linux", "darwin"],
    injects: { renderer: "./index.js" },
  });

  // Add an invalid folder to confirm warnings don't crash discovery
  const brokenDir = join(pluginsDir, "broken-plugin");
  mkdirSync(brokenDir, { recursive: true });
  writeFileSync(join(brokenDir, "manifest.json"), '{"manifest_version": 3}', "utf8");

  return {
    root,
    profile: root,
    plugins: pluginsDir,
    data: dataDir,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test("manifest v4 parser validates fixtures, converts to ManifestVNext, and sorts dependencies", () => {
  const tree = createTempPluginTree();
  try {
    const result = compat.discoverLiteLoaderPlugins(tree.plugins, tree.data, {
      platform: "win32",
    });

    assert.equal(result.plugins.length, 4);
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0].reason, /manifest_version/i);
    assert.equal(result.cycles.length, 0);

    const slugs = result.plugins.map((p) => p.manifest.slug);
    assert.ok(slugs.includes("lite-tools"));
    assert.ok(slugs.includes("LiteLoaderQQNT-HK-Theme"));
    assert.ok(slugs.includes("kill-update"));
    assert.ok(
      slugs.indexOf("LiteLoaderQQNT-HK-Theme") < slugs.indexOf("theme-addon"),
      "dependency must precede dependent plugin",
    );

    const liteTools = result.plugins.find((p) => p.manifest.slug === "lite-tools");
    assert.equal(liteTools.incompatible, false);
    assert.equal(liteTools.y7ntManifest.id, "lite-tools");
    assert.equal(liteTools.y7ntManifest.manifestVersion, 2);
    assert.deepEqual(liteTools.y7ntManifest.services?.required, ["ipc_interceptor"]);
    assert.ok(liteTools.y7ntManifest.permissions?.includes("ipc:transform"));
    assert.ok(liteTools.y7ntManifest.permissions?.includes("preload:register"));

    // Platform compatibility check (Kill-Update is win32-only)
    const killOnLinux = compat.discoverLiteLoaderPlugins(tree.plugins, tree.data, {
      platform: "linux",
    });
    const ku = killOnLinux.plugins.find((p) => p.manifest.slug === "kill-update");
    assert.equal(ku.incompatible, true);
  } finally {
    tree.cleanup();
  }
});

test("preload shim emits deeply frozen snapshot with 0 sync XHR and 0 sendSync", async () => {
  const calls = [];
  const snapshot = compat.createLiteLoaderSnapshot({
    versions: { qqnt: "9.9.33-51728", electron: "40.0.0", y7nt: "0.1.0" },
    platform: "win32",
    paths: {
      root: "C:\\y7nt",
      profile: "C:\\profile",
      data: "C:\\profile\\data",
      plugins: "C:\\profile\\plugins",
    },
    plugins: [
      compat.toLiteLoaderPluginRecord(
        compat.parseManifestV4(LITE_TOOLS_MANIFEST),
        "C:\\profile\\plugins\\lite-tools",
        "C:\\profile\\data\\lite-tools",
        { platform: "win32" },
      ),
    ],
    invoke: async (channel, ...args) => {
      calls.push({ channel, args });
      if (channel.endsWith("config:get")) return { enabled: true };
      return true;
    },
  });

  // Snapshot is deeply frozen
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(Object.isFrozen(snapshot.versions), true);
  assert.equal(Object.isFrozen(snapshot.plugins), true);
  assert.equal(Object.isFrozen(snapshot.plugins["lite-tools"]), true);
  assert.throws(() => {
    snapshot.versions.qqnt = "mutated";
  }, TypeError);

  // Async APIs work strictly via invoke
  const cfg = await snapshot.api.config.get("lite-tools", { enabled: false });
  assert.deepEqual(cfg, { enabled: true });
  await snapshot.api.config.set("lite-tools", { enabled: false });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].channel, "y7nt:ll:config:get");
  assert.equal(calls[1].channel, "y7nt:ll:config:set");

  // Generated inline preload bundle contains zero sync XHR / sendSync / dynamic require
  const source = compat.generatePreloadShimSource({
    versions: { qqnt: "9.9.33-51728" },
    platform: "win32",
    paths: {
      root: "C:\\y7nt",
      profile: "C:\\profile",
      data: "C:\\profile\\data",
      plugins: "C:\\profile\\plugins",
    },
    plugins: [],
  });

  assert.equal(/XMLHttpRequest/i.test(source), false, "must not contain XMLHttpRequest");
  assert.equal(/sendSync\s*\(/i.test(source), false, "must not contain sendSync");
  assert.equal(/\brequire\s*\(/i.test(source), false, "must not contain require()");

  // Execute generated snippet against a fake contextBridge + async ipcRenderer
  const exposed = {};
  const fakeElectron = {
    contextBridge: {
      exposeInMainWorld(name, val) {
        exposed[name] = val;
      },
    },
    ipcRenderer: {
      invoke: async (ch, ...a) => ({ ch, a }),
    },
  };
  const fn = new Function("electron", source);
  fn(fakeElectron);
  assert.ok(exposed.LiteLoader);
  assert.equal(Object.isFrozen(exposed.LiteLoader), true);
  const res = await exposed.LiteLoader.api.config.get("lite-tools");
  assert.equal(res.ch, "y7nt:ll:config:get");
});

test("clean-room IpcInterceptor shim isolates per-window state, supports array listeners, and auto-expires via timeout", async () => {
  const bundle = createMockPluginContext({
    manifest: { id: "compat-test" },
  });
  const shim = compat.createIpcInterceptorShim(bundle.ctx.electron.ipc);

  // Per-window isolation (NO global isProxySession bug)
  const stateA = shim.interceptWindowSession(101);
  assert.equal(stateA.proxied, true);
  assert.equal(shim.getWindowState(202), undefined);

  const observed = [];
  const offSendArray = shim.interceptIpcSend(
    "IPC_DOWN_2",
    [
      (args, ctx) => {
        observed.push(`w101-first:${ctx.webContentsId}:${args[0]}`);
        return [`${args[0]}-step1`];
      },
      (args) => {
        observed.push(`w101-second:${args[0]}`);
        return { args: [`${args[0]}-step2`] };
      },
    ],
    { webContentsId: 101 },
  );

  // Window 202 traffic must NOT be intercepted by window 101 listener
  const win202Result = await bundle.ctx.electron.ipc.emit({
    channel: "IPC_DOWN_2",
    direction: "down",
    args: ["hello"],
    webContentsId: 202,
    timestamp: Date.now(),
  });
  assert.deepEqual(win202Result, { action: "pass" });
  assert.equal(observed.length, 0);

  // Window 101 traffic runs both array listeners in order
  const win101Result = await bundle.ctx.electron.ipc.emit({
    channel: "IPC_DOWN_2",
    direction: "down",
    args: ["hello"],
    webContentsId: 101,
    timestamp: Date.now(),
  });
  assert.deepEqual(win101Result, {
    action: "replace",
    args: ["hello-step1-step2"],
  });
  assert.deepEqual(observed, [
    "w101-first:101:hello",
    "w101-second:hello-step1",
  ]);
  assert.equal(shim.getWindowState(101)?.interceptedSendPackets, 1);
  assert.equal(shim.getWindowState(202), undefined);

  // Returning false drops packet cleanly
  const offDrop = shim.interceptIpcReceive("IPC_UP_2", (args) => {
    if (args[0] === "block") return false;
  });
  const dropped = await bundle.ctx.electron.ipc.emit({
    channel: "IPC_UP_2",
    direction: "up",
    args: ["block"],
    webContentsId: 101,
    timestamp: Date.now(),
  });
  assert.equal(dropped.action, "drop");

  // Read-only event observers receive frozen snapshots of the incoming packet
  let observerSawArgs;
  const offObs = shim.onIpcSendEvents("IPC_DOWN_2", (args) => {
    observerSawArgs = args;
    assert.equal(Object.isFrozen(args), true);
  });
  const pingResult = await bundle.ctx.electron.ipc.emit({
    channel: "IPC_DOWN_2",
    direction: "down",
    args: ["ping"],
    webContentsId: 101,
    timestamp: Date.now(),
  });
  assert.deepEqual(observerSawArgs, ["ping"]);
  assert.deepEqual(pingResult, { action: "replace", args: ["ping-step1-step2"] });

  // Timeout-cleaned listener prevents lite-tools-style leaks
  let timedOut = false;
  shim.interceptIpcSend("TEMP_CHANNEL", () => {}, {
    timeoutMs: 30,
    onTimeout: () => {
      timedOut = true;
    },
  });
  const countBefore = shim.getListenerCount({ channel: "TEMP_CHANNEL" });
  assert.equal(countBefore, 1);
  await waitFor(() => timedOut && shim.getListenerCount({ channel: "TEMP_CHANNEL" }) === 0);
  assert.equal(timedOut, true);
  assert.equal(shim.getListenerCount({ channel: "TEMP_CHANNEL" }), 0);

  // Cleanup window removes only that window's listeners & state
  shim.cleanupWindow(101);
  assert.equal(shim.getWindowState(101), undefined);
  assert.equal(shim.getListenerCount({ webContentsId: 101 }), 0);

  offSendArray();
  offDrop();
  offObs();
  shim.dispose();
  assert.equal(shim.getListenerCount(), 0);
  await bundle.disposeAll();
});

test("local:/// protocol handles Windows spaces, #, %, Unicode, and rejects traversal attacks", async () => {
  const root = mkdtempSync(join(tmpdir(), "y7nt-local-proto-"));
  try {
    const specialDir = join(root, "my plugins #1", "100% 中文");
    mkdirSync(specialDir, { recursive: true });
    const specialFile = join(specialDir, "style #theme 100% 测试.css");
    writeFileSync(specialFile, "body { color: teal; }", "utf8");

    const localUrl = compat.pathToLocalProtocolUrl(specialFile);
    assert.ok(localUrl.startsWith("local:///"));
    assert.ok(localUrl.includes("%20"));
    assert.ok(localUrl.includes("%23"));
    assert.ok(localUrl.includes("%25"));

    const handler = compat.createLocalProtocolHandler({ allowedRoots: [root] });
    const okResp = await handler(new Request(localUrl));
    assert.equal(okResp.status, 200);
    assert.match(okResp.headers.get("content-type") ?? "", /text\/css/);
    assert.equal(await okResp.text(), "body { color: teal; }");

    // Traversal attack via ../
    const outsideResp = await handler(
      new Request(`${compat.pathToLocalProtocolUrl(root)}/../../Windows/win.ini`),
    );
    assert.equal(outsideResp.status, 403);

    // Traversal attack via encoded %2e%2e
    assert.throws(
      () =>
        compat.resolveLocalProtocolUrl(
          `${compat.pathToLocalProtocolUrl(root)}/%2e%2e/%2e%2e/secret.txt`,
          { allowedRoots: [root] },
        ),
      (err) => err instanceof compat.LocalProtocolError && err.code === "FORBIDDEN",
    );

    // Null byte rejection
    assert.throws(
      () =>
        compat.resolveLocalProtocolUrl(
          `${compat.pathToLocalProtocolUrl(root)}/foo%00.css`,
          { allowedRoots: [root] },
        ),
      (err) => err instanceof compat.LocalProtocolError && err.code === "FORBIDDEN",
    );

    // Cross-drive escape rejection under win32 semantics
    assert.throws(
      () =>
        compat.resolveLocalProtocolUrl("local:///D:/secret/passwords.txt", {
          allowedRoots: ["C:\\allowed\\plugins"],
          platform: "win32",
        }),
      (err) => err instanceof compat.LocalProtocolError && err.code === "FORBIDDEN",
    );

    // Allowed Windows special path resolution under win32 semantics
    const winResolved = compat.resolveLocalProtocolUrl(
      "local:///C:/my%20plugins/a%23b%20100%25%20%E4%B8%AD%E6%96%87.js",
      {
        allowedRoots: ["C:\\my plugins"],
        platform: "win32",
      },
    );
    assert.equal(winResolved, "C:\\my plugins\\a#b 100% 中文.js");

    // Non-local scheme rejected
    assert.throws(
      () => compat.resolveLocalProtocolUrl("http://example.com/a.js", { allowedRoots: [root] }),
      (err) => err instanceof compat.LocalProtocolError && err.code === "INVALID_SCHEME",
    );

    // Non-localhost host rejected
    assert.throws(
      () =>
        compat.resolveLocalProtocolUrl("local://evil-host/share/file.js", {
          allowedRoots: [root],
        }),
      (err) => err instanceof compat.LocalProtocolError && err.code === "FORBIDDEN",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("createLiteLoaderCompatAdapter integrates plugin discovery, ipc_interceptor service, hooks, and teardown", async () => {
  const tree = createTempPluginTree();
  const bundle = createMockPluginContext({
    manifest: { id: "compat-liteloader-v4" },
  });

  try {
    const adapter = compat.createLiteLoaderCompatAdapter({
      ctx: bundle.ctx,
      paths: {
        root: tree.root,
        profile: tree.profile,
        data: tree.data,
        plugins: tree.plugins,
      },
      discoveryOptions: { platform: "win32" },
    });

    assert.equal(adapter.plugins.length, 4);
    assert.equal(bundle.ctx.services.has("ipc_interceptor"), true);
    assert.equal(bundle.ctx.services.get("ipc_interceptor"), adapter.ipcInterceptor);

    const events = [];
    adapter.registerPluginHooks("lite-tools", {
      onBrowserWindowCreated: (w) => events.push(`win:${w.id}`),
      onSettingWindowCreated: (w) => events.push(`setting:${w.id}`),
      onLogin: (uid) => events.push(`login:${uid}`),
    });

    const mockWin = new MockBrowserWindow({ id: 7, webContentsId: 77, url: "app://main" });
    const tracked = {
      id: mockWin.id,
      webContentsId: mockWin.webContents.id,
      role: "main",
      url: mockWin.webContents.getURL(),
      title: "",
      createdAt: Date.now(),
      isDestroyed: () => mockWin.isDestroyed(),
      isVisible: () => mockWin.isVisible(),
      send: (ch, ...a) => mockWin.webContents.send(ch, ...a),
    };

    await adapter.onBrowserWindowCreated(tracked);
    await adapter.onSettingWindowCreated(tracked);
    await adapter.onLogin({ uin: "10001", uid: "u_10001" });

    assert.deepEqual(events, ["win:7", "setting:7", "login:u_10001"]);
    assert.equal(adapter.ipcInterceptor.getWindowState(77)?.proxied, true);

    await bundle.disposeAll();
    assert.equal(bundle.ctx.services.has("ipc_interceptor"), false);
    assert.equal(adapter.ipcInterceptor.getListenerCount(), 0);
  } finally {
    tree.cleanup();
  }
});

  // Keep unused resolve import quiet
void resolve;

test("local://root/, local://profile/, binary virtualAssets, and allowMediaOutsideRoots security", async () => {
  const rootDir = mkdtempSync(join(tmpdir(), "y7nt-local-root-"));
  const profileDir = mkdtempSync(join(tmpdir(), "y7nt-local-profile-"));
  const outsideDir = mkdtempSync(join(tmpdir(), "y7nt-local-outside-"));
  try {
    mkdirSync(join(rootDir, "src"), { recursive: true });
    writeFileSync(join(rootDir, "src", "hello.txt"), "from-root", "utf8");
    mkdirSync(join(profileDir, "data"), { recursive: true });
    writeFileSync(join(profileDir, "data", "p.txt"), "from-profile", "utf8");

    const imgBytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
      "base64",
    );
    const outsidePng = join(outsideDir, "wallpaper.png");
    const outsideTxt = join(outsideDir, "secret.txt");
    const outsideJs = join(outsideDir, "evil.js");
    const outsideJson = join(outsideDir, "config.json");
    const outsideHtml = join(outsideDir, "page.html");
    writeFileSync(outsidePng, imgBytes);
    writeFileSync(outsideTxt, "TOP_SECRET", "utf8");
    writeFileSync(outsideJs, "alert(1)", "utf8");
    writeFileSync(outsideJson, '{"token":"nope"}', "utf8");
    writeFileSync(outsideHtml, "<h1>no</h1>", "utf8");

    const virtualAssets = new Map([
      ["root/src/common/static/default.png", { body: imgBytes, contentType: "image/png" }],
    ]);

    const strictHandler = compat.createLocalProtocolHandler({
      allowedRoots: [profileDir],
      rootDir,
      profileDir,
      virtualAssets,
      allowMediaOutsideRoots: false,
    });
    assert.equal(await (await strictHandler(new Request("local://root/src/hello.txt"))).text(), "from-root");
    assert.equal(await (await strictHandler(new Request("local://profile/data/p.txt"))).text(), "from-profile");
    assert.throws(
      () => compat.resolveLocalProtocolUrl("local://root/../../secret.txt", { allowedRoots: [profileDir], rootDir, profileDir }),
      (err) => err instanceof compat.LocalProtocolError && err.statusCode === 403,
    );
    assert.equal((await strictHandler(new Request("local://root/..%2f..%2fsecret.txt"))).status, 403);
    assert.equal((await strictHandler(new Request(compat.pathToLocalProtocolUrl(outsidePng)))).status, 403);

    const defResp = await strictHandler(new Request("local://root/src/common/static/default.png"));
    assert.equal(defResp.status, 200);
    assert.equal(defResp.headers.get("content-type"), "image/png");
    assert.equal(Buffer.from(await defResp.arrayBuffer()).byteLength, imgBytes.byteLength);

    const mediaHandler = compat.createLocalProtocolHandler({
      allowedRoots: [profileDir],
      rootDir,
      profileDir,
      virtualAssets,
      allowMediaOutsideRoots: true,
    });
    const okImg = await mediaHandler(new Request(compat.pathToLocalProtocolUrl(outsidePng)));
    assert.equal(okImg.status, 200);
    assert.equal(okImg.headers.get("content-type"), "image/png");
    assert.equal((await mediaHandler(new Request(compat.pathToLocalProtocolUrl(outsideTxt)))).status, 403);
    assert.equal((await mediaHandler(new Request(compat.pathToLocalProtocolUrl(outsideJs)))).status, 403);
    assert.equal((await mediaHandler(new Request(compat.pathToLocalProtocolUrl(outsideJson)))).status, 403);
    assert.equal((await mediaHandler(new Request(compat.pathToLocalProtocolUrl(outsideHtml)))).status, 403);
    assert.equal(
      (await mediaHandler(new Request(`${compat.pathToLocalProtocolUrl(outsideDir)}/sub/..%2fwallpaper.png`))).status,
      403,
    );
    assert.throws(
      () =>
        compat.resolveLocalProtocolUrl(
          `${compat.pathToLocalProtocolUrl(outsideDir)}/sub/../wallpaper.png`,
          { allowedRoots: [profileDir], rootDir, profileDir, allowMediaOutsideRoots: true },
        ),
      (err) => err instanceof compat.LocalProtocolError && err.statusCode === 403,
    );

    // Explicit platform: "linux" checks so Windows runs also cover the POSIX code path
    const linuxOpts = {
      allowedRoots: ["/tmp/y7nt-profile"],
      rootDir: "/tmp/y7nt-root",
      profileDir: "/tmp/y7nt-profile",
      platform: "linux",
    };
    assert.equal(
      compat.resolveLocalProtocolUrl("local://root/src/hello.txt", linuxOpts),
      "/tmp/y7nt-root/src/hello.txt",
    );
    assert.equal(
      compat.resolveLocalProtocolUrl("local://profile/data/p.txt", linuxOpts),
      "/tmp/y7nt-profile/data/p.txt",
    );
    assert.equal(
      compat.resolveLocalProtocolUrl(
        "local:///tmp/my%20plugins/a%23b%20100%25%20%E4%B8%AD%E6%96%87.css",
        { allowedRoots: ["/tmp/my plugins"], platform: "linux" },
      ),
      "/tmp/my plugins/a#b 100% 中文.css",
    );
    assert.throws(
      () => compat.resolveLocalProtocolUrl("local://", linuxOpts),
      (err) => err instanceof compat.LocalProtocolError && err.statusCode === 400,
    );
    assert.throws(
      () => compat.resolveLocalProtocolUrl("local:///tmp/outside/wallpaper.png", { ...linuxOpts, allowMediaOutsideRoots: false }),
      (err) => err instanceof compat.LocalProtocolError && err.statusCode === 403,
    );
    assert.equal(
      compat.resolveLocalProtocolUrl("local:///tmp/outside/wallpaper.png", { ...linuxOpts, allowMediaOutsideRoots: true }),
      "/tmp/outside/wallpaper.png",
    );
    const linuxMediaHandler = compat.createLocalProtocolHandler({
      ...linuxOpts,
      virtualAssets,
      allowMediaOutsideRoots: true,
    });
    // Raw `../` traversal must be rejected by resolveLocalProtocolUrl (WHATWG `new Request()` collapses unencoded `..`)
    for (const rawBlocked of [
      "local://root/../../secret.txt",
      "local:///tmp/outside/sub/../wallpaper.png",
    ]) {
      assert.throws(
        () => compat.resolveLocalProtocolUrl(rawBlocked, { ...linuxOpts, allowMediaOutsideRoots: true }),
        (err) => err instanceof compat.LocalProtocolError && err.statusCode === 403,
        `expected 403 for linux resolveLocalProtocolUrl(${rawBlocked})`,
      );
    }
    for (const blocked of [
      "local://root/..%2f..%2fsecret.txt",
      "local:///tmp/outside/secret.txt",
      "local:///tmp/outside/evil.js",
      "local:///tmp/outside/config.json",
      "local:///tmp/outside/page.html",
      "local:///tmp/outside/sub/..%2fwallpaper.png",
      "local:///tmp/outside/sub/..%5cwallpaper.png",
    ]) {
      assert.throws(
        () => compat.resolveLocalProtocolUrl(blocked, { ...linuxOpts, allowMediaOutsideRoots: true }),
        (err) => err instanceof compat.LocalProtocolError && err.statusCode === 403,
        `expected 403 for linux resolveLocalProtocolUrl(${blocked})`,
      );
      assert.equal(
        (await linuxMediaHandler(new Request(blocked))).status,
        403,
        `expected 403 for linux handler(${blocked})`,
      );
    }

    // Matching win32 encoded-separator traversal check for cross-platform parity
    assert.throws(
      () =>
        compat.resolveLocalProtocolUrl("local:///C:/outside/sub/..%2fwallpaper.png", {
          allowedRoots: ["C:\\profile"],
          rootDir: "C:\\root",
          profileDir: "C:\\profile",
          allowMediaOutsideRoots: true,
          platform: "win32",
        }),
      (err) => err instanceof compat.LocalProtocolError && err.statusCode === 403,
    );
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
    rmSync(profileDir, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
});

test("preload shim forwards plugin.delete(slug, flags, now), plugin.disable(slug, disabled), and qqPackage metadata", async () => {
  const calls = [];
  const snap = compat.createLiteLoaderSnapshot({
    versions: { qqnt: "9.9.33-51728" },
    qqPackage: { name: "QQ", buildVersion: "51728", version: "9.9.33-51728" },
    paths: {
      root: "C:\\y7nt",
      profile: "C:\\profile",
      data: "C:\\profile\\data",
      plugins: "C:\\profile\\plugins",
    },
    invoke: async (channel, ...args) => {
      calls.push({ channel, args });
      return true;
    },
  });
  assert.equal(snap.package.qqnt.buildVersion, "51728");
  assert.equal(snap.package.liteloader.repository?.url, "https://github.com/psenY/Y7NT");
  await snap.api.plugin.delete("demo", [false, false], true);
  await snap.api.plugin.disable("demo", false);
  await snap.api.plugin.disable("demo", true);
  assert.deepEqual(calls, [
    { channel: "y7nt:ll:plugin:delete", args: ["demo", [false, false], true] },
    { channel: "y7nt:ll:plugin:disable", args: ["demo", false] },
    { channel: "y7nt:ll:plugin:disable", args: ["demo", true] },
  ]);

  const source = compat.generatePreloadShimSource({
    versions: { qqnt: "9.9.33-51728" },
    paths: {
      root: "C:\\y7nt",
      profile: "C:\\profile",
      data: "C:\\profile\\data",
      plugins: "C:\\profile\\plugins",
    },
  });
  const exposed = {};
  const ipcCalls = [];
  const fn = new Function("electron", source);
  fn({
    contextBridge: { exposeInMainWorld: (k, v) => { exposed[k] = v; } },
    ipcRenderer: { invoke: async (ch, ...a) => { ipcCalls.push({ ch, a }); return true; } },
  });
  await exposed.LiteLoader.api.plugin.delete("p1", [true, false], true);
  await exposed.LiteLoader.api.plugin.disable("p1", false);
  assert.deepEqual(ipcCalls, [
    { ch: "y7nt:ll:plugin:delete", a: ["p1", [true, false], true] },
    { ch: "y7nt:ll:plugin:disable", a: ["p1", false] },
  ]);
});

test("manifest v4 preserves permissions array and raw thumbnail alias key", () => {
  const parsed = compat.parseManifestV4({
    ...LITE_TOOLS_MANIFEST,
    permissions: ["vue-hook", "  "],
  });
  assert.deepEqual(parsed.permissions, ["vue-hook"]);

  const withThumbnailOnly = compat.parseManifestV4({
    ...HK_THEME_MANIFEST,
    thumbnail: "./assets/preview.png",
  });
  assert.equal(withThumbnailOnly.thumbnail, "./assets/preview.png");
  assert.equal(withThumbnailOnly.thumb, undefined);

  const withBoth = compat.parseManifestV4({
    ...HK_THEME_MANIFEST,
    thumb: "./assets/canonical.png",
    thumbnail: "./assets/legacy.png",
  });
  assert.equal(withBoth.thumb, "./assets/canonical.png");
  assert.equal(withBoth.thumbnail, "./assets/legacy.png");
});

test("isSafePluginSlug rejects traversal slugs in parseManifestV4 and discoverLiteLoaderPlugins", () => {
  const badSlugs = [
    "",
    ".",
    "..",
    "../escape",
    "..\\escape",
    "a/b",
    "a\\b",
    "foo..bar",
    "bad\0slug",
    "-leading-dash",
  ];
  for (const slug of badSlugs) {
    assert.equal(compat.isSafePluginSlug(slug), false, `expected unsafe slug: ${JSON.stringify(slug)}`);
    assert.throws(
      () => compat.parseManifestV4({ ...HK_THEME_MANIFEST, slug }),
      compat.LiteLoaderManifestError,
      `parseManifestV4 must reject unsafe slug: ${JSON.stringify(slug)}`,
    );
  }
  assert.equal(compat.isSafePluginSlug("valid_plugin-1.0"), true);

  const tree = createTempPluginTree();
  try {
    const evilDir = join(tree.plugins, "evil-plugin");
    mkdirSync(evilDir, { recursive: true });
    writeFileSync(
      join(evilDir, "manifest.json"),
      JSON.stringify({ ...HK_THEME_MANIFEST, slug: "../../escaped" }),
      "utf8",
    );
    const result = compat.discoverLiteLoaderPlugins(tree.plugins, tree.data, {
      platform: "win32",
    });
    assert.equal(result.plugins.some((p) => p.manifest.slug.includes("escaped")), false);
    assert.ok(result.warnings.some((w) => w.dir.endsWith("evil-plugin") && /unsafe plugin slug/i.test(w.reason)));
  } finally {
    tree.cleanup();
  }
});

test("duplicate slug resolution picks higher semver deterministically and reports duplicates", () => {
  const root = mkdtempSync(join(tmpdir(), "y7nt-dup-slug-"));
  const pluginsDir = join(root, "plugins");
  const dataDir = join(root, "data");
  mkdirSync(pluginsDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  try {
    const write = (folder, version, name) => {
      const dir = join(pluginsDir, folder);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "manifest.json"),
        JSON.stringify({
          manifest_version: 4,
          type: "framework",
          name,
          slug: "euphony",
          version,
          platform: ["win32", "linux", "darwin"],
        }),
        "utf8",
      );
    };
    // Deliberately put older version in a folder that sorts AFTER newer version
    write("a-euphony-new", "1.1.1", "Euphony New");
    write("z-euphony-old", "1.0.0", "Euphony Old");

    assert.ok(compat.compareSemver("1.1.1", "1.0.0") > 0);
    assert.ok(compat.compareSemver("1.0.0-alpha.1", "1.0.0") < 0);
    assert.equal(compat.compareSemver("v1.2.3", "1.2.3"), 0);

    const res = compat.discoverLiteLoaderPlugins(pluginsDir, dataDir, { platform: "win32" });
    assert.equal(res.plugins.length, 1);
    assert.equal(res.plugins[0].manifest.version, "1.1.1");
    assert.equal(res.duplicates.length, 1);
    assert.equal(res.duplicates[0].slug, "euphony");
    assert.equal(res.duplicates[0].winnerVersion, "1.1.1");
    assert.equal(res.duplicates[0].droppedVersion, "1.0.0");
    assert.ok(res.warnings.some((w) => /duplicate slug/i.test(w.reason)));

    // Also test when higher version sorts AFTER older version
    const dirHigher = join(pluginsDir, "zz-euphony-higher");
    mkdirSync(dirHigher, { recursive: true });
    writeFileSync(
      join(dirHigher, "manifest.json"),
      JSON.stringify({
        manifest_version: 4,
        type: "framework",
        name: "Euphony Highest",
        slug: "euphony",
        version: "1.2.0",
        platform: ["win32", "linux", "darwin"],
      }),
      "utf8",
    );
    const res2 = compat.discoverLiteLoaderPlugins(pluginsDir, dataDir, { platform: "win32" });
    assert.equal(res2.plugins.length, 1);
    assert.equal(res2.plugins[0].manifest.version, "1.2.0");
    assert.equal(res2.duplicates.length, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("discovery and adapter expose cycles, missingDependencies, and disabledDependencies with warnings", () => {
  const root = mkdtempSync(join(tmpdir(), "y7nt-deps-"));
  const pluginsDir = join(root, "plugins");
  const dataDir = join(root, "data");
  mkdirSync(pluginsDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  try {
    const write = (slug, deps = []) => {
      const dir = join(pluginsDir, slug);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "manifest.json"),
        JSON.stringify({
          manifest_version: 4,
          type: "extension",
          name: slug,
          slug,
          version: "1.0.0",
          dependencies: deps,
          platform: ["win32", "linux", "darwin"],
        }),
        "utf8",
      );
    };
    write("cycle-a", ["cycle-b"]);
    write("cycle-b", ["cycle-a"]);
    write("disabled-lib", []);
    write("needs-things", ["missing-lib", "disabled-lib"]);

    const res = compat.discoverLiteLoaderPlugins(pluginsDir, dataDir, {
      platform: "win32",
      disabledSlugs: ["disabled-lib"],
    });
    assert.equal(res.cycles.length, 1);
    assert.equal(res.missingDependencies.length, 1);
    assert.equal(res.missingDependencies[0].dependency, "missing-lib");
    assert.equal(res.disabledDependencies.length, 1);
    assert.equal(res.disabledDependencies[0].dependency, "disabled-lib");
    assert.equal(res.disabledDependencies[0].reason, "disabled");
    assert.ok(res.warnings.some((w) => /cycle/i.test(w.reason)));
    assert.ok(res.warnings.some((w) => /missing dependency/i.test(w.reason)));
    assert.ok(res.warnings.some((w) => /disabled plugin/i.test(w.reason)));

    const adapter = compat.createLiteLoaderCompatAdapter({
      paths: { root, profile: root, data: dataDir, plugins: pluginsDir },
      discoveryOptions: { platform: "win32", disabledSlugs: ["disabled-lib"] },
    });
    assert.equal(adapter.cycles.length, 1);
    assert.equal(adapter.missingDependencies.length, 1);
    assert.equal(adapter.disabledDependencies.length, 1);
    adapter.dispose();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("local:// supports Range 206/416, HEAD, directory 403, new MIME/media exts, and case-insensitive %00 rejection", async () => {
  const root = mkdtempSync(join(tmpdir(), "y7nt-local-range-"));
  const outside = mkdtempSync(join(tmpdir(), "y7nt-local-range-out-"));
  try {
    const dataFile = join(root, "sample.bin");
    writeFileSync(dataFile, Buffer.from("0123456789ABCDEF"));
    const subDir = join(root, "subdir");
    mkdirSync(subDir, { recursive: true });

    const handler = compat.createLocalProtocolHandler({
      allowedRoots: [root],
      allowMediaOutsideRoots: true,
      virtualAssets: new Map([
        ["root/v.bin", { body: Buffer.from("ABCDEFGHIJ"), contentType: "application/octet-stream" }],
      ]),
    });

    const dataUrl = compat.pathToLocalProtocolUrl(dataFile);

    // 206 closed range
    const r206 = await handler(new Request(dataUrl, { headers: { Range: "bytes=2-5" } }));
    assert.equal(r206.status, 206);
    assert.equal(r206.headers.get("accept-ranges"), "bytes");
    assert.equal(r206.headers.get("content-range"), "bytes 2-5/16");
    assert.equal(r206.headers.get("content-length"), "4");
    assert.equal(await r206.text(), "2345");

    // 206 suffix range
    const rSuffix = await handler(new Request(dataUrl, { headers: { Range: "bytes=-4" } }));
    assert.equal(rSuffix.status, 206);
    assert.equal(rSuffix.headers.get("content-range"), "bytes 12-15/16");
    assert.equal(await rSuffix.text(), "CDEF");

    // 416 unsatisfiable range
    const r416 = await handler(new Request(dataUrl, { headers: { Range: "bytes=99-100" } }));
    assert.equal(r416.status, 416);
    assert.equal(r416.headers.get("content-range"), "bytes */16");

    // HEAD 200 and HEAD 206
    const h200 = await handler(new Request(dataUrl, { method: "HEAD" }));
    assert.equal(h200.status, 200);
    assert.equal(h200.headers.get("content-length"), "16");
    assert.equal(h200.headers.get("accept-ranges"), "bytes");
    assert.equal((await h200.arrayBuffer()).byteLength, 0);

    const h206 = await handler(new Request(dataUrl, { method: "HEAD", headers: { Range: "bytes=0-3" } }));
    assert.equal(h206.status, 206);
    assert.equal(h206.headers.get("content-range"), "bytes 0-3/16");
    assert.equal((await h206.arrayBuffer()).byteLength, 0);

    // Virtual asset Range & HEAD
    const v206 = await handler(new Request("local://root/v.bin", { headers: { Range: "bytes=1-4" } }));
    assert.equal(v206.status, 206);
    assert.equal(await v206.text(), "BCDE");
    const vHead = await handler(new Request("local://root/v.bin", { method: "HEAD" }));
    assert.equal(vHead.status, 200);
    assert.equal((await vHead.arrayBuffer()).byteLength, 0);

    // Directory request returns 403 instead of 500 EISDIR
    const dirResp = await handler(new Request(compat.pathToLocalProtocolUrl(subDir)));
    assert.equal(dirResp.status, 403);

    // New font/audio/video MIME types & allowMediaOutsideRoots allowlist
    const expectedMimes = [
      ["font.otf", "font/otf"],
      ["font.eot", "application/vnd.ms-fontobject"],
      ["voice.opus", "audio/opus"],
      ["voice.aac", "audio/aac"],
      ["clip.mkv", "video/x-matroska"],
      ["clip.mov", "video/quicktime"],
    ];
    for (const [name, mime] of expectedMimes) {
      const f = join(outside, name);
      writeFileSync(f, Buffer.from("MEDIA"));
      const resp = await handler(new Request(compat.pathToLocalProtocolUrl(f)));
      assert.equal(resp.status, 200, `expected 200 for ${name}`);
      assert.equal(resp.headers.get("content-type"), mime, `wrong MIME for ${name}`);
    }

    // Explicit platform: "linux" extname check for new media extension
    assert.equal(
      compat.resolveLocalProtocolUrl("local:///tmp/outside/clip.opus", {
        allowedRoots: ["/tmp/profile"],
        allowMediaOutsideRoots: true,
        platform: "linux",
      }),
      "/tmp/outside/clip.opus",
    );

    // Null byte check
    const nullResp = await handler({ url: `${compat.pathToLocalProtocolUrl(root)}/a%00b.js` });
    assert.equal(nullResp.status, 403);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

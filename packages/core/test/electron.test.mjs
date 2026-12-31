import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";

import {
  MockBrowserWindow,
  MockElectron40Session,
} from "../../sdk/dist/testing.mjs";

const electronEntrySpec = process.env.Y7NT_ELECTRON_MODULE
  ? pathToFileURL(process.env.Y7NT_ELECTRON_MODULE).href
  : new URL("../dist/electron/index.mjs", import.meta.url).href;

const {
  FRAMEWORK_BUNDLE_PRELOAD_ID,
  PRELOAD_GUARD_SYMBOL_KEY,
  auditPreloadSource,
  classifyDetailedWindowRole,
  classifyIpcChannel,
  classifyWindowRole,
  createElectronHost,
  createIpcBus,
  createSafeAssetHandler,
  createSchemeRegistry,
  createSettingsRegistry,
  createSyntheticPreloadId,
  createUnifiedPreloadRegistry,
  createVueMountRegistry,
  createWindowTracker,
  findNearestHtmlElement,
  getCachedElectronProxy,
  getCachedWindowProxy,
  inferIpcDirection,
  isSessionHooked,
  mountIdempotent,
  normalizePreloadPath,
  observeMutations,
  resolvePathForFile,
  resolveSafeAssetPath,
  serializeRendererToolkitSource,
  validateSettingsFieldValue,
  watchRoute,
  writePreloadBundle,
} = await import(electronEntrySpec);

describe("electron/preload-registry", () => {
  it("survives 500-window stress test on MockElectron40Session with constant script count", () => {
    const session = new MockElectron40Session();
    const registry = createUnifiedPreloadRegistry();
    const bundlePath = "C:\\Y7NT\\cache\\preload-bundle.js";

    assert.equal(registry.attachSession(session), true);
    // Double attach is a no-op guarded by WeakSet
    assert.equal(registry.attachSession(session), false);
    assert.equal(isSessionHooked(session), true);

    // Dead legacy method must not exist
    assert.equal("_getPreloadPaths" in registry, false);
    assert.equal("_getPreloadPaths" in session, false);

    registry.register({
      id: FRAMEWORK_BUNDLE_PRELOAD_ID,
      type: "frame",
      filePath: bundlePath,
      ownerId: "host",
      priority: 100,
    });

    // Deduplicate same path with different casing/slashes
    const dupId = session.registerPreloadScript({
      type: "frame",
      filePath: "c:/y7nt/cache/PRELOAD-BUNDLE.JS",
    });
    assert.equal(dupId, FRAMEWORK_BUNDLE_PRELOAD_ID);

    // Calling unregisterPreloadScript with undefined/null or framework synthetic IDs is ignored
    session.unregisterPreloadScript(undefined);
    session.unregisterPreloadScript(null);
    session.unregisterPreloadScript(FRAMEWORK_BUNDLE_PRELOAD_ID);
    session.unregisterPreloadScript("__y7nt_custom__");

    // Simulate 500 windows calling setPreloads() (including framework path mixed in)
    for (let i = 0; i < 500; i++) {
      session.setPreloads([
        "C:\\QQNT\\app\\qq-preload.js",
        bundlePath.toUpperCase(),
      ]);
      // Duplicate registration attempts stay deduped
      session.registerPreloadScript({
        type: "frame",
        filePath: bundlePath,
      });
      // Every single iteration keeps exactly 1 managed preload script
      assert.equal(session.getPreloadScripts().length, 1);
      // Framework path is stripped from legacy getPreloads()
      assert.deepEqual(session.getPreloads(), ["C:\\QQNT\\app\\qq-preload.js"]);
    }

    assert.equal(session.unregisteredIds.length, 0);
    assert.equal(
      session.getPreloadScripts()[0].id,
      FRAMEWORK_BUNDLE_PRELOAD_ID,
    );
    assert.equal(
      normalizePreloadPath("C:\\Foo\\Bar.JS"),
      normalizePreloadPath("c:/foo/bar.js"),
    );

    // Synthetic IDs are deterministic for the same path
    assert.equal(
      createSyntheticPreloadId("C:\\A\\b.js", "demo"),
      createSyntheticPreloadId("c:/a/B.JS", "demo"),
    );

    // Explicit registry.unregister() cleanly removes the managed script
    assert.equal(registry.unregister(FRAMEWORK_BUNDLE_PRELOAD_ID), true);
    assert.equal(session.getPreloadScripts().length, 0);
  });

  it("re-restores framework scripts even if native setPreloads bypasses JS unregisterPreloadScript", () => {
    const scripts = new Map();
    const nativeSession = {
      registerPreloadScript(s) {
        scripts.set(s.id, { ...s });
        return s.id;
      },
      getPreloadScripts() {
        return [...scripts.values()].map((s) => ({ ...s }));
      },
      unregisterPreloadScript(id) {
        scripts.delete(id);
      },
      setPreloads(_preloads) {
        // Native C++ wipe directly mutating internal map without calling JS unregisterPreloadScript
        for (const [id, s] of scripts) {
          if (s.type === "frame") scripts.delete(id);
        }
      },
      getPreloads() {
        return [];
      },
    };

    const registry = createUnifiedPreloadRegistry();
    registry.attachSession(nativeSession);
    registry.register({
      id: FRAMEWORK_BUNDLE_PRELOAD_ID,
      type: "frame",
      filePath: "C:\\Y7NT\\cache\\preload-bundle.js",
    });
    assert.equal(nativeSession.getPreloadScripts().length, 1);

    nativeSession.setPreloads(["C:\\Y7NT\\cache\\preload-bundle.js"]);
    assert.equal(nativeSession.getPreloadScripts().length, 1);
    assert.equal(
      nativeSession.getPreloadScripts()[0].id,
      FRAMEWORK_BUNDLE_PRELOAD_ID,
    );
  });

  it("caches proxyElectron and proxyWindow instances without per-read churn", () => {
    const electronMod = { BrowserWindow: class {} };
    const winCtor = electronMod.BrowserWindow;
    const handler = { get: (t, p) => t[p] };

    const ep1 = getCachedElectronProxy(electronMod, handler);
    const ep2 = getCachedElectronProxy(electronMod, handler);
    assert.equal(ep1, ep2);

    const wp1 = getCachedWindowProxy(winCtor, handler);
    const wp2 = getCachedWindowProxy(winCtor, handler);
    assert.equal(wp1, wp2);
  });
});

describe("electron/preload-bundler", () => {
  it("atomically writes bundle, enforces once-per-realm guard, and isolates errors in sandboxed & non-sandboxed modes", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "y7nt-preload-bundle-"));
    try {
      const result = writePreloadBundle({
        cacheDir: tempDir,
        metadata: {
          hostVersion: "0.1.0",
          extra: { mode: "gui" },
        },
        entries: [
          {
            id: "plugin-first",
            priority: 10,
            source: `
              globalThis.__order.push("first");
              globalThis.__reqTypes.push(typeof require);
              globalThis.__ctxFrozen = Object.isFrozen(__y7ntCtx) && Object.isFrozen(__y7ntCtx.metadata);
              if (typeof require === "function") {
                globalThis.__reqResult = require("test-mod");
              }
            `,
          },
          {
            id: "plugin-boom",
            priority: 5,
            source: `
              globalThis.__order.push("boom");
              throw new Error("isolated boom");
            `,
          },
          {
            id: "plugin-last",
            priority: 1,
            source: `
              globalThis.__order.push("last");
            `,
          },
        ],
      });

      assert.equal(existsSync(result.bundlePath), true);
      // No leftover .tmp files
      const files = readdirSync(tempDir);
      assert.deepEqual(files, ["preload-bundle.js"]);

      const diskCode = readFileSync(result.bundlePath, "utf8");
      assert.equal(diskCode, result.code);
      assert.equal(diskCode.includes("XMLHttpRequest"), false);
      assert.equal(diskCode.includes("sendSync"), false);
      assert.equal(diskCode.includes("local:///"), false);

      // Verify audit helper flags discouraged patterns
      const audit = auditPreloadSource(
        `const x = new XMLHttpRequest(); x.open("GET", "local:///a.js", false); ipc.sendSync("ch");`,
      );
      assert.equal(audit.length, 3);

      // 1) Sandboxed mode (process.sandboxed = true, require === undefined)
      const sandboxGlobal = {
        __order: [],
        __reqTypes: [],
        __ctxFrozen: false,
        process: { sandboxed: true },
        require: () => {
          throw new Error("must not receive require in sandbox");
        },
        console: { error: () => {} },
      };
      sandboxGlobal.globalThis = sandboxGlobal;
      vm.runInNewContext(diskCode, sandboxGlobal);
      // Re-run in same realm -> guard prevents duplicate execution
      vm.runInNewContext(diskCode, sandboxGlobal);

      assert.equal(sandboxGlobal[Symbol.for(PRELOAD_GUARD_SYMBOL_KEY)], true);
      assert.deepEqual(sandboxGlobal.__order, ["first", "boom", "last"]);
      assert.deepEqual(sandboxGlobal.__reqTypes, ["undefined"]);
      assert.equal(sandboxGlobal.__ctxFrozen, true);
      const sandboxReport = sandboxGlobal[Symbol.for("y7nt.preload.report")];
      assert.equal(sandboxReport.sandboxed, true);
      assert.deepEqual(Array.from(sandboxReport.executed), ["plugin-first", "plugin-last"]);
      assert.equal(sandboxReport.errors.length, 1);
      assert.equal(sandboxReport.errors[0].pluginId, "plugin-boom");

      // 2) Non-sandboxed mode (process.sandboxed = false, real require passed)
      const unsandboxGlobal = {
        __order: [],
        __reqTypes: [],
        __ctxFrozen: false,
        __reqResult: undefined,
        process: { sandboxed: false },
        require: (id) => `loaded:${id}`,
        console: { error: () => {} },
      };
      unsandboxGlobal.globalThis = unsandboxGlobal;
      vm.runInNewContext(diskCode, unsandboxGlobal);
      assert.deepEqual(unsandboxGlobal.__reqTypes, ["function"]);
      assert.equal(unsandboxGlobal.__reqResult, "loaded:test-mod");
      assert.deepEqual(unsandboxGlobal.__order, ["first", "boom", "last"]);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("electron/scheme-registry", () => {
  it("merges multiple pre-ready registerSchemesAsPrivileged calls into one flush and warns post-ready", () => {
    const warnings = [];
    const flushCalls = [];
    const events = new Map();
    let appReady = false;

    const protocol = {
      registerSchemesAsPrivileged(schemes) {
        flushCalls.push(schemes);
      },
    };
    const app = {
      isReady: () => appReady,
      once: (event, listener) => {
        events.set(event, listener);
      },
    };

    const registry = createSchemeRegistry({
      logger: { warn: (msg, meta) => warnings.push({ msg, meta }) },
    });

    assert.equal(registry.attachProtocol(protocol, app), true);
    assert.equal(registry.attachProtocol(protocol, app), false);

    // Simulate QQNT calling registerSchemesAsPrivileged twice before ready
    protocol.registerSchemesAsPrivileged([
      {
        scheme: "appimg",
        privileges: { standard: true, secure: true },
      },
    ]);
    protocol.registerSchemesAsPrivileged([
      {
        scheme: "APPIMG",
        privileges: {
          supportFetchAPI: true,
          corsEnabled: true,
          codeCache: true,
          bypassCSP: true,
          allowServiceWorkers: true,
          stream: true,
        },
      },
    ]);
    // Plugin registers another scheme
    registry.registerScheme({
      scheme: "y7nt",
      privileges: { standard: true, secure: true, supportFetchAPI: true },
      ownerId: "host",
    });

    // Not flushed yet until will-finish-launching / flush()
    assert.equal(flushCalls.length, 0);

    // Trigger will-finish-launching -> single deduplicated flush
    events.get("will-finish-launching")();
    assert.equal(flushCalls.length, 1);
    assert.equal(flushCalls[0].length, 2);

    const appimg = flushCalls[0].find((s) => s.scheme === "appimg");
    assert.equal(appimg.privileges.standard, true);
    assert.equal(appimg.privileges.secure, true);
    assert.equal(appimg.privileges.supportFetchAPI, true);
    assert.equal(appimg.privileges.corsEnabled, true);
    assert.equal(appimg.privileges.codeCache, true);
    assert.equal(appimg.privileges.bypassCSP, true);
    assert.equal(appimg.privileges.allowServiceWorkers, true);
    assert.equal(appimg.privileges.stream, true);

    // Post-ready call warns without throwing or flushing again
    appReady = true;
    assert.doesNotThrow(() => {
      protocol.registerSchemesAsPrivileged([
        { scheme: "late", privileges: { secure: true } },
      ]);
    });
    assert.equal(flushCalls.length, 1);
    assert.equal(warnings.length >= 1, true);
  });

  it("handles spaces, #, %, Unicode via pathToFileURL and rejects traversal outside allowed roots", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "y7nt-scheme-"));
    const outsideDir = mkdtempSync(join(tmpdir(), "y7nt-outside-"));
    try {
      const trickyName = "hello world #1 100% 中文.txt";
      const trickyPath = join(tempDir, trickyName);
      writeFileSync(trickyPath, "safe-content", "utf8");

      const secretPath = join(outsideDir, "secret.txt");
      writeFileSync(secretPath, "do-not-leak", "utf8");

      const requestUrl = `y7nt://assets/${encodeURIComponent(trickyName)}`;
      const ok = resolveSafeAssetPath(requestUrl, [tempDir], {
        requireExists: true,
      });
      assert.equal(ok.ok, true);
      assert.equal(ok.fileUrl, pathToFileURL(ok.filePath).href);

      const handler = createSafeAssetHandler({ allowedRoots: [tempDir] });
      const resOk = await handler({ url: requestUrl });
      assert.equal(resOk.status, 200);
      assert.equal(await resOk.text(), "safe-content");

      // Path traversal (raw and encoded) must be rejected with 403
      const traversal = resolveSafeAssetPath(
        "y7nt://assets/../../etc/passwd",
        [tempDir],
      );
      assert.equal(traversal.ok, false);
      assert.equal(traversal.status, 403);

      const encodedTraversal = await handler({
        url: "y7nt://assets/%2e%2e/%2e%2e/secret.txt",
      });
      assert.equal(encodedTraversal.status, 403);

      // Absolute path outside root rejected
      const outsideUrl = pathToFileURL(secretPath).href;
      const outsideRes = await handler({ url: outsideUrl });
      assert.equal(outsideRes.status, 403);

      // Malformed percent encoding rejected with 400
      const badEncoding = resolveSafeAssetPath(
        "y7nt://assets/%E0%A4%A",
        [tempDir],
      );
      assert.equal(badEncoding.ok, false);
      assert.equal(badEncoding.status, 400);

      // Symlink escape rejected with 403 (skip only if OS disallows symlink creation)
      const linkPath = join(tempDir, "escape-link.txt");
      let symlinkCreated = false;
      try {
        symlinkSync(secretPath, linkPath);
        symlinkCreated = true;
      } catch {
        symlinkCreated = false;
      }
      if (symlinkCreated) {
        const symRes = await handler({ url: "y7nt://assets/escape-link.txt" });
        assert.equal(symRes.status, 403);
      }

      // Windows drive path handling in custom scheme URL
      const winSample = resolveSafeAssetPath(
        "local:///C:/App%20Root/file%20%231.js",
        ["C:\\App Root"],
        { caseInsensitive: true },
      );
      if (process.platform === "win32") {
        assert.equal(winSample.ok, true);
        assert.equal(winSample.fileUrl.includes("%231.js"), true);
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });
});

describe("electron/ipc-bus", () => {
  it("supports array listeners, Electron 40 dual arg layouts, observe isolation, priority transform & audit trail", async () => {
    const bus = createIpcBus();
    assert.equal(classifyIpcChannel("RM_IPC_FROM_RENDERER"), "rm-ipc");
    assert.equal(classifyIpcChannel("IPC_UP_2"), "ipc-up");
    assert.equal(classifyIpcChannel("IPC_DOWN_2"), "ipc-down");
    assert.equal(inferIpcDirection("IPC_UP_2"), "up");
    assert.equal(inferIpcDirection("IPC_DOWN_2"), "down");

    const received = [];
    const session = {
      _events: {
        "-ipc-message": [
          (ev, internal, ch, args) => received.push({ l: 1, internal, ch, args }),
          (ev, internal, ch, args) => received.push({ l: 2, internal, ch, args }),
        ],
      },
      emit(event, ...args) {
        const handlers = this._events[event];
        if (Array.isArray(handlers)) {
          for (const h of handlers) h(...args);
          return true;
        }
        return false;
      },
    };

    assert.equal(bus.attachSession(session), true);
    assert.equal(bus.attachSession(session), false);

    // Observer tries to mutate snapshot and throws
    let observedCopy;
    bus.observe(
      "IPC_UP_2",
      (packet) => {
        observedCopy = packet;
        assert.equal(Object.isFrozen(packet), true);
        assert.equal(Object.isFrozen(packet.args), true);
        assert.equal(Object.isFrozen(packet.args[0]), true);
        throw new Error("observer boom");
      },
      { pluginId: "obs-bad" },
    );

    // Transforms run in priority order (high -> low)
    const order = [];
    bus.transform(
      "IPC_UP_2",
      (packet) => {
        order.push("low");
        return {
          action: "replace",
          args: [{ ...packet.args[0], step: `${packet.args[0].step}->low` }],
        };
      },
      { priority: 1, pluginId: "tr-low" },
    );
    bus.transform(
      "IPC_UP_2",
      (packet) => {
        order.push("high");
        return {
          action: "replace",
          args: [{ ...packet.args[0], step: "high" }],
        };
      },
      { priority: 10, pluginId: "tr-high" },
    );

    // Electron 40 layout: (event, internal, channel, argsArray)
    session.emit(
      "-ipc-message",
      { sender: { id: 7 } },
      false,
      "IPC_UP_2",
      [{ step: "orig" }],
    );

    assert.equal(received.length, 2);
    assert.equal(received[0].l, 1);
    assert.equal(received[1].l, 2);
    assert.deepEqual(received[0].args, [{ step: "high->low" }]);
    assert.deepEqual(received[1].args, [{ step: "high->low" }]);
    assert.deepEqual(order, ["high", "low"]);
    assert.equal(observedCopy.args[0].step, "orig");

    const lastAudit = bus.getAuditLog(1)[0];
    assert.equal(lastAudit.outcome, "replace");
    assert.deepEqual(lastAudit.transformedBy, ["tr-high", "tr-low"]);
    assert.equal(lastAudit.observerErrors.length, 1);
    assert.equal(lastAudit.observerErrors[0].pluginId, "obs-bad");

    // Block/drop works via webContents.send hook and records blockedBy
    const win = new MockBrowserWindow({ id: 1, webContentsId: 10 });
    assert.equal(bus.attachWebContents(win.webContents), true);
    assert.equal(bus.attachWebContents(win.webContents), false);

    bus.transform(
      "IPC_DOWN_2",
      () => ({ action: "block", reason: "policy" }),
      { pluginId: "tr-guard" },
    );
    win.webContents.send("IPC_DOWN_2", { secret: true });
    assert.equal(win.webContents.sentMessages.length, 0);
    const dropAudit = bus.getAuditLog(1)[0];
    assert.equal(dropAudit.outcome, "drop");
    assert.equal(dropAudit.blockedBy, "tr-guard");
    assert.equal(dropAudit.dropReason, "policy");
  });

  it("enforces AsyncLocalStorage reentry guard and propagates correlationId", async () => {
    const bus = createIpcBus();
    let seenCorrelationId;
    let calls = 0;

    bus.observe("RM_IPC_TEST", async () => {
      calls += 1;
      seenCorrelationId = bus.getCurrentContext()?.correlationId;
      // Re-emitting the same channel+direction is guarded
      await bus.emit({
        channel: "RM_IPC_TEST",
        direction: "up",
        args: ["loop"],
        timestamp: Date.now(),
      });
    });

    await bus.withCorrelationId("corr-42", async () => {
      await bus.emit({
        channel: "RM_IPC_TEST",
        direction: "up",
        args: ["initial"],
        timestamp: Date.now(),
      });
    });

    assert.equal(calls, 1);
    assert.equal(seenCorrelationId, "corr-42");
    const audits = bus.getAuditLog(5);
    assert.equal(audits.some((a) => a.reentryGuarded === true && a.correlationId === "corr-42"), true);
  });

  it("supports zero-copy shallow observe mode (default for '*') and deep-clone copy/freeze when requested", async () => {
    const bus = createIpcBus();
    const rawBytes = new Uint8Array([1, 2, 3, 4]);
    const meta = { tag: "media", nested: { count: 1 } };

    let wildcardSeen;
    let explicitShallowSeen;
    let deepCloneSeen;
    let defaultChannelSeen;

    bus.observe("*", (packet) => {
      wildcardSeen = packet;
    });
    bus.observe(
      "IPC_UP_MEDIA",
      (packet) => {
        explicitShallowSeen = packet;
      },
      { snapshotMode: "shallow" },
    );
    bus.observe(
      "IPC_UP_MEDIA",
      (packet) => {
        deepCloneSeen = packet;
      },
      { snapshotMode: "deep-clone" },
    );
    bus.observe("IPC_UP_MEDIA", (packet) => {
      defaultChannelSeen = packet;
    });

    await bus.emit({
      channel: "IPC_UP_MEDIA",
      direction: "up",
      args: [rawBytes, meta],
      timestamp: Date.now(),
    });

    // Wildcard '*' defaults to shallow zero-copy: Uint8Array reference identity (===)
    assert.equal(Object.isFrozen(wildcardSeen), true);
    assert.equal(Object.isFrozen(wildcardSeen.args), true);
    assert.equal(wildcardSeen.args[0], rawBytes);
    assert.equal(wildcardSeen.args[1], meta);

    // Explicit shallow mode also keeps exact reference identity (===)
    assert.equal(explicitShallowSeen.args[0], rawBytes);
    assert.equal(explicitShallowSeen.args[1], meta);

    // Deep-clone mode copies Uint8Array and deeply freezes plain objects
    assert.notEqual(deepCloneSeen.args[0], rawBytes);
    assert.deepEqual(deepCloneSeen.args[0], rawBytes);
    deepCloneSeen.args[0][0] = 99;
    assert.equal(rawBytes[0], 1);
    assert.notEqual(deepCloneSeen.args[1], meta);
    assert.equal(Object.isFrozen(deepCloneSeen.args[1]), true);
    assert.equal(Object.isFrozen(deepCloneSeen.args[1].nested), true);

    // Channel-specific observer without explicit mode keeps deep-clone default
    assert.notEqual(defaultChannelSeen.args[0], rawBytes);
    assert.equal(Object.isFrozen(defaultChannelSeen.args[1]), true);

    // Bus-level snapshotMode: "shallow" also makes sync webContents.send zero-copy
    const shallowBus = createIpcBus({ snapshotMode: "shallow" });
    let syncSeen;
    shallowBus.observe("IPC_DOWN_MEDIA", (packet) => {
      syncSeen = packet;
    });
    const win = new MockBrowserWindow({ id: 9, webContentsId: 90 });
    shallowBus.attachWebContents(win.webContents);
    win.webContents.send("IPC_DOWN_MEDIA", rawBytes);
    assert.equal(Object.isFrozen(syncSeen), true);
    assert.equal(Object.isFrozen(syncSeen.args), true);
    assert.equal(syncSeen.args[0], rawBytes);
  });
});

describe("electron/window-tracker", () => {
  it("tracks dynamic roles, emits lifecycle events, and cleans up destroyed windows", () => {
    const tracker = createWindowTracker();
    const created = [];
    const domReady = [];
    const destroyed = [];
    const appListeners = new Map();

    tracker.onWindowCreated((w) => created.push(w.id));
    tracker.onDomReady((w) => domReady.push(w.role));
    tracker.onWindowDestroyed((id) => destroyed.push(id));

    const fakeApp = {
      on(ev, fn) {
        appListeners.set(ev, fn);
      },
    };
    assert.equal(tracker.attachApp(fakeApp), true);
    assert.equal(tracker.attachApp(fakeApp), false);

    const mainWin = new MockBrowserWindow({
      id: 1,
      webContentsId: 42,
      url: "app://./renderer/index.html#/main/message",
      title: "QQ",
      show: true,
    });
    const settingsWin = new MockBrowserWindow({
      id: 2,
      webContentsId: 43,
      url: "app://./renderer/index.html#/setting/settings/common",
      title: "设置",
    });
    const trayWin = new MockBrowserWindow({
      id: 3,
      webContentsId: 44,
      url: "app://./renderer/tray-notification.html",
    });

    appListeners.get("browser-window-created")({}, mainWin);
    tracker.trackWindow(settingsWin);
    tracker.trackWindow(trayWin);

    mainWin.webContents.emit("dom-ready");

    assert.deepEqual(created, [1, 2, 3]);
    assert.deepEqual(domReady, ["main"]);
    assert.equal(tracker.getPrimaryWindow("main")?.webContentsId, 42);
    assert.equal(tracker.getWindowsByRole("settings").length, 1);
    assert.equal(tracker.getWindowsByDetailedRole("tray-notification").length, 1);
    assert.equal(classifyDetailedWindowRole("app://./tray-menu.html"), "tray-menu");
    assert.equal(classifyDetailedWindowRole("app://./image-viewer.html"), "image-viewer");
    assert.equal(classifyWindowRole("app://./image-viewer.html"), "media");
    assert.equal(classifyWindowRole("devtools://devtools/bundled/inspector.html"), "devtools");
    assert.equal(classifyWindowRole("about:blank"), "unknown");

    // Closing removes tracked handle automatically
    mainWin.close();
    assert.deepEqual(destroyed, [1]);
    assert.equal(tracker.getById(1), undefined);
    assert.equal(tracker.getByWebContentsId(42), undefined);
    assert.equal(tracker.listWindows().length, 2);
  });

  it("handles Electron 40 teardown when win.webContents getter throws TypeError('Object has been destroyed') on closed", () => {
    const tracker = createWindowTracker();
    const destroyed = [];
    tracker.onWindowDestroyed((id) => destroyed.push(id));

    const listeners = new Map();
    const wcListeners = new Map();
    let tornDown = false;
    const fakeWc = {
      id: 777,
      getURL: () => {
        if (tornDown) throw new TypeError("Object has been destroyed");
        return "app://./renderer/index.html#/main";
      },
      getTitle: () => {
        if (tornDown) throw new TypeError("Object has been destroyed");
        return "QQ";
      },
      isDestroyed: () => {
        if (tornDown) throw new TypeError("Object has been destroyed");
        return false;
      },
      send: () => {
        if (tornDown) throw new TypeError("Object has been destroyed");
      },
      on: (ev, fn) => wcListeners.set(ev, fn),
      removeListener: (ev) => {
        if (tornDown) throw new TypeError("Object has been destroyed");
        wcListeners.delete(ev);
      },
    };
    const fakeWin = {
      id: 77,
      get webContents() {
        if (tornDown) {
          throw new TypeError("Object has been destroyed");
        }
        return fakeWc;
      },
      isDestroyed: () => {
        if (tornDown) throw new TypeError("Object has been destroyed");
        return false;
      },
      isVisible: () => {
        if (tornDown) throw new TypeError("Object has been destroyed");
        return true;
      },
      on: (ev, fn) => listeners.set(ev, fn),
      removeListener: (ev) => {
        if (tornDown) throw new TypeError("Object has been destroyed");
        listeners.delete(ev);
      },
    };

    const snap = tracker.trackWindow(fakeWin);
    assert.equal(snap.id, 77);
    assert.equal(snap.webContentsId, 777);

    // Simulate Electron 40 teardown before 'closed' fires
    tornDown = true;
    assert.doesNotThrow(() => listeners.get("closed")());
    assert.deepEqual(destroyed, [77]);
    assert.equal(tracker.getById(77), undefined);
    assert.equal(tracker.getByWebContentsId(777), undefined);
    assert.deepEqual(tracker.listWindows(), []);
    assert.doesNotThrow(() => tracker.dispose());
  });

  it("guards wc.isDestroyed() before attaching dom-ready and destroyed listeners", () => {
    const tracker = createWindowTracker();
    const wcOnCalls = [];
    const wcRemoveCalls = [];
    const winListeners = new Map();
    const destroyedWc = {
      id: 901,
      getURL: () => "",
      getTitle: () => "",
      isDestroyed: () => true,
      send: () => {
        throw new Error("should not send to destroyed wc");
      },
      on: (ev) => {
        wcOnCalls.push(ev);
        throw new TypeError("Object has been destroyed");
      },
      removeListener: (ev) => {
        wcRemoveCalls.push(ev);
      },
    };
    const win = {
      id: 90,
      webContents: destroyedWc,
      isDestroyed: () => false,
      isVisible: () => false,
      on: (ev, fn) => winListeners.set(ev, fn),
      removeListener: (ev) => winListeners.delete(ev),
    };

    const snap = tracker.trackWindow(win);
    assert.equal(snap.isDestroyed(), true);
    assert.deepEqual(wcOnCalls, []);
    assert.doesNotThrow(() => tracker.dispose());
    assert.deepEqual(wcRemoveCalls, []);
  });
});

describe("electron/renderer-toolkit", () => {
  it("splices unmounted Vue components out of el.__VUE__ and guards null.parentElement", () => {
    const registry = createVueMountRegistry();
    const el = { __VUE__: ["existing-app"] };
    const comp = { name: "Y7ntPanel" };
    let unmounted = 0;

    const id = registry.mount(el, comp, { unmount: () => unmounted++ });
    assert.deepEqual(el.__VUE__, ["existing-app", comp]);
    assert.equal(registry.size(), 1);

    assert.equal(registry.unmount(id), true);
    assert.equal(unmounted, 1);
    assert.deepEqual(el.__VUE__, ["existing-app"]);
    assert.equal(registry.size(), 0);

    // Safe ancestor walk across SVG/detached/null nodes
    class FakeHtmlElement {}
    const host = Object.assign(new FakeHtmlElement(), { parentElement: null });
    const svgChild = { parentElement: host, nodeType: 1 };
    const detachedText = { parentElement: null, parentNode: null, nodeType: 3 };

    assert.equal(findNearestHtmlElement(svgChild, FakeHtmlElement), host);
    assert.equal(findNearestHtmlElement(detachedText, FakeHtmlElement), null);
    assert.equal(findNearestHtmlElement(null, FakeHtmlElement), null);
  });

  it("disconnects AbortSignal-scoped MutationObserver, watches routes, and mounts idempotently", () => {
    let disconnected = false;
    class FakeObserver {
      observe() {}
      disconnect() {
        disconnected = true;
      }
    }
    const ac = new AbortController();
    observeMutations({}, () => {}, {
      signal: ac.signal,
      MutationObserverCtor: FakeObserver,
    });
    assert.equal(disconnected, false);
    ac.abort();
    assert.equal(disconnected, true);

    // Route watcher combines location.hash + location.pathname
    const loc = { hash: "#/main/", pathname: "/index.html" };
    const listeners = new Map();
    const eventTarget = {
      addEventListener: (ev, fn) => listeners.set(ev, fn),
      removeEventListener: (ev) => listeners.delete(ev),
    };
    const routeAc = new AbortController();
    const routes = [];
    watchRoute((r) => routes.push(r), {
      signal: routeAc.signal,
      location: loc,
      eventTarget,
      match: /\/setting\/settings\/|#\/main\//,
    });
    loc.hash = "#/setting";
    loc.pathname = "/setting/settings/plugins";
    listeners.get("hashchange")();
    routeAc.abort();
    assert.deepEqual(routes, ["#/main//index.html", "#/setting/setting/settings/plugins"]);
    assert.equal(listeners.size, 0);

    // Idempotent mount prevents duplicates
    const mounted = new Map();
    const container = {
      querySelector(sel) {
        const m = sel.match(/="([^"]+)"/);
        return m ? mounted.get(m[1]) ?? null : null;
      },
      appendChild(node) {
        mounted.set(node.id, node);
      },
    };
    const makeBtn = () => ({
      id: "",
      setAttribute(k, v) {
        if (k === "data-y7nt-mount-id") this.id = v;
      },
    });
    const first = mountIdempotent(container, "y7nt-nav", makeBtn);
    const second = mountIdempotent(container, "y7nt-nav", makeBtn);
    assert.equal(first.created, true);
    assert.equal(second.created, false);
    assert.equal(first.element, second.element);
    assert.equal(mounted.size, 1);

    // Serialized snippet executes cleanly in isolated VM without Node APIs
    const snippet = serializeRendererToolkitSource();
    assert.equal(snippet.includes("XMLHttpRequest"), false);
    assert.equal(snippet.includes("sendSync"), false);
    const sandbox = {};
    sandbox.globalThis = sandbox;
    vm.runInNewContext(snippet, sandbox);
    assert.equal(typeof sandbox.__y7ntRendererToolkit.createVueMountRegistry, "function");
  });
});

describe("electron/settings-registry & createElectronHost", () => {
  it("manages declarative settings pages, custom view slots, and webUtils.getPathForFile", async () => {
    const settings = createSettingsRegistry();
    let slotDisposed = false;

    const offPage = settings.registerPage({
      id: "demo",
      title: "Demo Plugin",
      order: 10,
      fields: [{ key: "port", type: "integer", minimum: 1024, maximum: 65535 }],
    });
    const offSlot = settings.registerSlot({
      id: "demo-slot",
      pageId: "demo",
      mount() {
        return () => {
          slotDisposed = true;
        };
      },
    });

    assert.equal(settings.listPages().length, 1);
    assert.equal(
      validateSettingsFieldValue(settings.getPage("demo").fields[0], 8080).valid,
      true,
    );
    assert.equal(
      validateSettingsFieldValue(settings.getPage("demo").fields[0], 80).valid,
      false,
    );

    const unmountSlots = settings.mountSlots("demo", {});
    await unmountSlots();
    assert.equal(slotDisposed, true);

    await offSlot();
    await offPage();
    assert.equal(settings.listPages().length, 0);
    assert.equal(settings.listSlots("demo").length, 0);

    // Electron 40 webUtils.getPathForFile wrapper
    assert.equal(
      resolvePathForFile(
        { getPathForFile: (f) => `C:\\Uploads\\${f.name}` },
        { name: "pic.png" },
      ),
      "C:\\Uploads\\pic.png",
    );
    assert.equal(resolvePathForFile({ getPathForFile: () => "" }, { name: "x" }), undefined);
    assert.throws(
      () => resolvePathForFile(undefined, { name: "pic.png", path: "legacy" }),
      /webUtils\.getPathForFile/,
    );

    // Full host factory
    const host = createElectronHost();
    assert.equal(typeof host.preloads.register, "function");
    assert.equal(typeof host.ipc.observe, "function");
    assert.equal(typeof host.registerScheme, "function");
    assert.equal(typeof host.listWindows, "function");
    assert.equal(typeof host.registerSettingsPage, "function");
    host.dispose();
  });

  it("handles invalid regex patterns, rejects unsafe object keys, isolates/idempotizes mountSlots, handles empty partition, and respects cacheMaxEntries=0", async () => {
    // settings-registry: invalid regex returns { valid: false } instead of throwing
    assert.equal(
      validateSettingsFieldValue({ key: "re", type: "string", pattern: "[" }, "abc").valid,
      false,
    );
    // settings-registry: object field rejects prototype-pollution keys
    const unsafeObj = JSON.parse('{"__proto__":{"polluted":true}}');
    assert.equal(
      validateSettingsFieldValue({ key: "cfg", type: "object" }, unsafeObj).valid,
      false,
    );
    // settings-registry: mountSlots disposer is idempotent and error-safe
    const settings = createSettingsRegistry();
    const calls = [];
    settings.registerSlot({
      id: "slot-a",
      pageId: "p",
      order: 1,
      mount: () => () => {
        calls.push("dispose-a");
      },
    });
    settings.registerSlot({
      id: "slot-b",
      pageId: "p",
      order: 2,
      mount: () => () => {
        calls.push("dispose-b");
        throw new Error("slot-b boom");
      },
    });
    const unmount = settings.mountSlots("p", {});
    await unmount();
    await unmount();
    assert.deepEqual(calls, ["dispose-b", "dispose-a"]);
    settings.dispose();

    // preload-registry: empty string partition "" is honored distinctly from undefined
    const session = new MockElectron40Session();
    const reg = createUnifiedPreloadRegistry();
    reg.attachSession(session, "");
    const offEmpty = reg.register(
      { id: "__y7nt_empty__", type: "frame", filePath: "C:\\Y7NT\\empty.js" },
      "",
    );
    assert.equal(session.getPreloadScripts().length, 1);
    offEmpty();
    assert.equal(session.getPreloadScripts().length, 0);
    reg.dispose();

    // scheme-registry: cacheMaxEntries <= 0 skips inserting into realpathCache
    const tmp = mkdtempSync(join(tmpdir(), "y7nt-cache0-"));
    try {
      const { build: esbuildBuild } = await import("esbuild");
      const out = join(tmp, "scheme-registry.mjs");
      await esbuildBuild({
        entryPoints: [new URL("../src/electron/scheme-registry.ts", import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1")],
        outfile: out,
        bundle: true,
        platform: "node",
        format: "esm",
        target: "node22",
        logLevel: "silent",
      });
      const mod = await import(pathToFileURL(out).href);
      const f = join(tmp, "a.txt");
      writeFileSync(f, "ok", "utf8");
      mod.clearSafeAssetCache();
      const res = mod.resolveSafeAssetPath("y7nt://assets/a.txt", [tmp], {
        requireExists: true,
        cacheMaxEntries: 0,
      });
      assert.equal(res.ok, true);
      assert.equal(mod.getSafeAssetCacheStats().size, 0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

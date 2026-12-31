import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { MockWrapperNode } from "@y7nt/sdk/testing";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const CORE_DIR = resolve(TEST_DIR, "..");
const SRC_NATIVE_INDEX = join(CORE_DIR, "src", "native", "index.ts");

let nativeMod;
let tempBundleDir;

async function waitFor(fn, timeoutMs = 2000, intervalMs = 10) {
  const deadline = Date.now() + timeoutMs;
  while (!fn() && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return Boolean(fn());
}

before(async () => {
  if (process.env.Y7NT_NATIVE_BUNDLE && existsSync(process.env.Y7NT_NATIVE_BUNDLE)) {
    nativeMod = await import(pathToFileURL(process.env.Y7NT_NATIVE_BUNDLE).href);
    return;
  }

  const distNative = join(CORE_DIR, "dist", "native", "index.mjs");
  if (existsSync(distNative)) {
    nativeMod = await import(pathToFileURL(distNative).href);
    return;
  }

  // Standalone fallback: bundle directly into os.tmpdir() with zero repo pollution.
  tempBundleDir = mkdtempSync(join(tmpdir(), "y7nt-native-test-"));
  const outFile = join(tempBundleDir, "native.mjs");
  const rootDir = resolve(CORE_DIR, "..", "..");
  const esbuildBin = join(rootDir, "node_modules", "esbuild", "bin", "esbuild");
  execFileSync(
    process.execPath,
    [
      esbuildBin,
      SRC_NATIVE_INDEX,
      "--bundle",
      "--format=esm",
      "--platform=node",
      "--target=node22",
      `--outfile=${outFile}`,
    ],
    { cwd: rootDir, stdio: "inherit" },
  );
  nativeMod = await import(pathToFileURL(outFile).href);
});

after(() => {
  if (tempBundleDir) {
    rmSync(tempBundleDir, { recursive: true, force: true });
  }
});

function createCountingService(shortName, returnOpaqueId = false) {
  const fullName = shortName.endsWith("Service")
    ? shortName
    : `${shortName}Service`;
  const base = fullName.replace(/Service$/, "");
  const addMethod = `addKernel${base}Listener`;
  const removeMethod = `removeKernel${base}Listener`;

  let addCalls = 0;
  let removeCalls = 0;
  const removedIds = [];
  const registered = new Map();
  let seq = 100;

  const svc = {
    [addMethod](listener) {
      addCalls += 1;
      const id = returnOpaqueId ? { token: `native-${base}-${seq++}` } : seq++;
      registered.set(id, listener);
      return id;
    },
    [removeMethod](id) {
      removeCalls += 1;
      removedIds.push(id);
      return registered.delete(id);
    },
    emit(eventName, ...args) {
      let last;
      for (const listener of [...registered.values()]) {
        const fn = listener[eventName];
        if (typeof fn === "function") {
          last = fn(...args);
        }
      }
      return last;
    },
    echoBuffer(buf) {
      return buf;
    },
    getStats() {
      return {
        addCalls,
        removeCalls,
        removedIds: [...removedIds],
        activeCount: registered.size,
      };
    },
  };

  return svc;
}

describe("native/dlopen-hook", () => {
  it("matches wrapper.node strictly by case-insensitive basename", () => {
    const { isWrapperNodeFilename } = nativeMod;
    assert.equal(isWrapperNodeFilename("wrapper.node"), true);
    assert.equal(isWrapperNodeFilename("WRAPPER.NODE"), true);
    assert.equal(
      isWrapperNodeFilename(
        "C:\\Program Files\\Tencent\\QQNT\\versions\\9.9.33-51728\\resources\\app\\wrapper.node",
      ),
      true,
    );
    assert.equal(isWrapperNodeFilename("/opt/QQ/resources/app/Wrapper.Node"), true);
    assert.equal(isWrapperNodeFilename("major.node"), false);
    assert.equal(isWrapperNodeFilename("AudioFoundation.node"), false);
    assert.equal(isWrapperNodeFilename("my-wrapper.node"), false);
    assert.equal(isWrapperNodeFilename("wrapper.node.bak"), false);
    assert.equal(isWrapperNodeFilename(""), false);
  });

  it("intercepts wrapper.node idempotently, ignores other .node files, and restores dlopen", () => {
    const { installDlopenHook, resetNativeRelayForTests } = nativeMod;
    resetNativeRelayForTests();

    const mockExports = { NodeIQQNTWrapperEngine: { get: () => ({}) } };
    const majorExports = { major: true };
    const originalDlopen = function originalDlopen(mod, filename) {
      mod.exports = filename.toLowerCase().includes("wrapper.node")
        ? mockExports
        : majorExports;
    };
    const fakeProc = { dlopen: originalDlopen };

    const seenA = [];
    const seenB = [];
    const disposeA = installDlopenHook({
      target: fakeProc,
      onWrapperLoaded: (ev) => seenA.push(ev),
    });
    const wrappedRef = fakeProc.dlopen;
    const disposeB = installDlopenHook({
      target: fakeProc,
      onWrapperLoaded: (ev) => seenB.push(ev),
    });

    // Idempotent: second install reuses the exact same wrapper function.
    assert.equal(fakeProc.dlopen, wrappedRef);

    // Unrelated .node ignored by hooks but still loaded normally.
    const modMajor = {};
    fakeProc.dlopen(modMajor, "C:\\QQ\\major.node");
    assert.equal(modMajor.exports, majorExports);
    assert.equal(seenA.length, 0);
    assert.equal(seenB.length, 0);

    // wrapper.node triggers both hooks.
    const modWrapper = {};
    fakeProc.dlopen(modWrapper, "C:\\QQ\\resources\\app\\Wrapper.NODE");
    assert.equal(modWrapper.exports, mockExports);
    assert.equal(seenA.length, 1);
    assert.equal(seenB.length, 1);
    assert.equal(seenA[0].exports, mockExports);
    assert.equal(seenA[0].alreadySeen, false);

    // Unsubscribe A keeps wrapper active for B.
    disposeA();
    disposeA(); // idempotent disposer
    assert.equal(disposeA.isActive(), false);
    assert.equal(fakeProc.dlopen, wrappedRef);

    const modWrapper2 = {};
    fakeProc.dlopen(modWrapper2, "/opt/QQ/wrapper.node");
    assert.equal(seenA.length, 1);
    assert.equal(seenB.length, 2);
    assert.equal(seenB[1].alreadySeen, true);

    // Replay existing for HMR subscriber.
    const replayed = [];
    const disposeC = installDlopenHook({
      target: fakeProc,
      replayExisting: true,
      onWrapperLoaded: (ev) => replayed.push(ev),
    });
    assert.equal(replayed.length, 1);
    assert.equal(replayed[0].exports, mockExports);

    // Removing all subscribers restores original dlopen.
    disposeB();
    disposeC();
    assert.equal(fakeProc.dlopen, originalDlopen);
  });
});

describe("native/relay", () => {
  it("stores HMR-safe WeakMap state on globalThis[Symbol.for('y7nt.nativeRelay')]", () => {
    const {
      getNativeRelay,
      getRelayState,
      markInitialized,
      getInitRecord,
      recordProxy,
      getRecordedProxy,
      bumpRelayGeneration,
      NATIVE_RELAY_SYMBOL,
      resetNativeRelayForTests,
    } = nativeMod;
    resetNativeRelayForTests();

    assert.equal(NATIVE_RELAY_SYMBOL, Symbol.for("y7nt.nativeRelay"));

    const r1 = getNativeRelay();
    const r2 = getNativeRelay();
    assert.equal(r1, r2);
    assert.equal(globalThis[Symbol.for("y7nt.nativeRelay")], r1);
    assert.ok(r1.states instanceof WeakMap);

    const rawSingleton = { id: "engine-singleton" };
    const proxyObj = { wrapped: true };
    markInitialized(rawSingleton, "engine.init", { ok: 42 });
    recordProxy(rawSingleton, proxyObj, "engine");

    const gen = bumpRelayGeneration();
    assert.equal(gen, 2);
    assert.deepEqual(getInitRecord(rawSingleton, "engine.init")?.result, {
      ok: 42,
    });
    assert.equal(getRecordedProxy(rawSingleton), proxyObj);
    assert.equal(getRelayState(rawSingleton).wrapped, true);
    assert.equal(getRelayState(rawSingleton).kind, "engine");
  });
});

describe("native/multicast-hub", () => {
  it("ref-counts 0->1->2->1->0, preserves opaque native listener ID, isolates errors, and passes Buffers zero-copy", async () => {
    const { NativeMulticastHub } = nativeMod;
    const msgSvc = createCountingService("Msg", true);
    const errors = [];

    const hub = new NativeMulticastHub({
      serviceResolver: (name) => (name === "MsgService" ? msgSvc : undefined),
      onError: (err, ctx) => errors.push({ err, ctx }),
    });

    const received = [];
    const buf = Buffer.from([1, 2, 3, 4, 5]);
    const u8 = new Uint8Array([9, 8, 7]);

    // 0 -> 1: registers AT MOST 1 native listener.
    const off1 = hub.subscribe("Msg", "onRecvMsg", (args, meta) => {
      received.push({ who: "sub1", buf: args[0], u8: args[1], meta });
      throw new Error("sync boom");
    });
    assert.equal(hub.getSubscriberCount("Msg"), 1);
    assert.equal(msgSvc.getStats().addCalls, 1);
    assert.equal(msgSvc.getStats().activeCount, 1);
    const nativeId = hub.getNativeListenerId("Msg");
    assert.deepEqual(nativeId, { token: "native-Msg-100" });

    // 1 -> 2: MUST NOT call addKernelMsgListener again.
    const off2 = hub.subscribe("MsgService", "onRecvMsg", async (args, meta) => {
      received.push({ who: "sub2", buf: args[0], u8: args[1], meta });
      throw new Error("async boom");
    });
    assert.equal(hub.getSubscriberCount("Msg"), 2);
    assert.equal(msgSvc.getStats().addCalls, 1);
    assert.equal(msgSvc.getStats().activeCount, 1);

    // Emit through native service: verifies zero-copy identity & frozen meta & error isolation.
    msgSvc.emit("onRecvMsg", buf, u8);
    await waitFor(() => received.length === 2 && errors.length === 2);

    assert.equal(received.length, 2);
    assert.equal(received[0].buf, buf);
    assert.equal(received[0].u8, u8);
    assert.equal(received[1].buf, buf);
    assert.equal(Object.isFrozen(received[0].meta), true);
    assert.equal(received[0].meta.service, "MsgService");
    assert.equal(received[0].meta.event, "onRecvMsg");
    assert.equal(errors.length, 2);
    assert.match(errors[0].err.message, /sync boom/);
    assert.match(errors[1].err.message, /async boom/);

    // 2 -> 1: MUST NOT remove native listener yet.
    off1();
    off1(); // idempotent
    assert.equal(hub.getSubscriberCount("Msg"), 1);
    assert.equal(msgSvc.getStats().removeCalls, 0);
    assert.equal(msgSvc.getStats().activeCount, 1);

    // 1 -> 0: MUST remove native listener using the exact preserved native ID.
    off2();
    assert.equal(hub.getSubscriberCount("Msg"), 0);
    assert.equal(msgSvc.getStats().removeCalls, 1);
    assert.equal(msgSvc.getStats().activeCount, 0);
    assert.equal(msgSvc.getStats().removedIds[0], nativeId);
  });

  it("supports separate listenerClass slots and explicit non-void return combiners", () => {
    const { NativeMulticastHub, firstDefinedCombiner } = nativeMod;
    const msgSvc = createCountingService("Msg");

    const hub = new NativeMulticastHub({
      serviceResolver: () => msgSvc,
      combineResults: firstDefinedCombiner,
    });

    const offA = hub.subscribe(
      "Msg",
      "onCheck",
      () => undefined,
      { listenerClass: "NodeIKernelMsgListener" },
    );
    const offB = hub.subscribe(
      "Msg",
      "onCheck",
      () => "first-win",
      { listenerClass: "NodeIKernelMsgListener" },
    );
    const offC = hub.subscribe(
      "Msg",
      "onCheck",
      () => "second-lose",
      { listenerClass: "NodeIKernelMsgListener" },
    );
    const offOtherClass = hub.subscribe(
      "Msg",
      "onSpecial",
      () => "other-class",
      {
        listenerClass: "NodeIKernelMsgExtraListener",
        addMethod: "addKernelMsgListener",
        removeMethod: "removeKernelMsgListener",
      },
    );

    assert.equal(msgSvc.getStats().addCalls, 2);
    const result = hub.dispatchWithResult("Msg", "onCheck", [], {
      listenerClass: "NodeIKernelMsgListener",
    });
    assert.equal(result, "first-win");

    offA();
    offB();
    offC();
    assert.equal(msgSvc.getStats().removeCalls, 1);
    offOtherClass();
    assert.equal(msgSvc.getStats().removeCalls, 2);
  });

  it("respects ignoreOrigins and supports deferred service attach", () => {
    const { NativeMulticastHub } = nativeMod;
    const hub = new NativeMulticastHub();
    const seen = [];
    const off = hub.subscribe(
      "Group",
      "onGroupMsg",
      (args, meta) => seen.push({ args, origin: meta.origin }),
      { ignoreOrigins: ["bot"] },
    );

    // Subscribed before session ready -> deferred attach.
    assert.equal(hub.getNativeListenerCount("Group"), 0);
    const groupSvc = createCountingService("Group");
    hub.attachService("Group", groupSvc);
    assert.equal(hub.getNativeListenerCount("Group"), 1);

    hub.dispatch("Group", "onGroupMsg", ["from-bot"], "bot");
    hub.dispatch("Group", "onGroupMsg", ["from-ui"], "ui");
    assert.equal(seen.length, 1);
    assert.equal(seen[0].origin, "ui");

    off();
    assert.equal(groupSvc.getStats().removeCalls, 1);
  });
});

describe("native/service-proxy", () => {
  it("guards duplicate engine/session init calls and avoids HMR double-wrapping", () => {
    const { wrapEngineProxy, wrapSessionProxy, resetNativeRelayForTests } =
      nativeMod;
    resetNativeRelayForTests();

    const mock = new MockWrapperNode({
      services: ["Msg", "Group", "Buddy", "RichMedia", "Login", "AI"],
    });
    const warnings = [];

    const engine1 = wrapEngineProxy(mock.engine, {
      onWarn: (msg) => warnings.push(msg),
    });
    const engine2 = wrapEngineProxy(mock.engine, {
      onWarn: (msg) => warnings.push(msg),
    });
    assert.equal(engine1, engine2);

    const r1 = engine1.initWithDeskTopConfig({});
    const r2 = engine1.initWithDeskTopConfig({});
    const r3 = engine2.initWithMobileConfig({});
    assert.deepEqual(r1, { ok: true });
    assert.equal(r2, r1);
    assert.equal(r3, r1);
    assert.equal(mock.engineInitCount, 1);
    assert.equal(warnings.length, 2);

    const session1 = wrapSessionProxy(mock.session, {
      onWarn: (msg) => warnings.push(msg),
    });
    const session2 = wrapSessionProxy(mock.session, {
      onWarn: (msg) => warnings.push(msg),
    });
    assert.equal(session1, session2);

    const s1 = session1.proxy.init({});
    const s2 = session2.proxy.init({});
    assert.equal(s2, s1);
    assert.equal(mock.sessionInitCount, 1);
    assert.equal(warnings.length, 3);

    // Discovers 72+ style getters including AIService.
    const services = session1.listServices();
    assert.ok(services.includes("AIService"));
    assert.ok(services.includes("MsgService"));

    const aiSvc = session1.getService("AI");
    assert.equal(aiSvc?.name, "AIService");

    // Zero-copy Buffer passthrough.
    const msgSvc = session1.getService("Msg");
    const payload = Buffer.from("binary-zero-copy-payload");
    const echoed = msgSvc.call("echoBuffer", [payload]);
    assert.equal(echoed, payload);
  });

  it("wraps djinni argc assertions and missing methods as typed KernelContractError", () => {
    const {
      createKernelServiceProxy,
      KernelContractError,
      resetNativeRelayForTests,
    } = nativeMod;
    resetNativeRelayForTests();

    const rawDriftService = {
      djinniCall() {
        throw new Error(
          "QQNTWrapperSession::getAIService assertion (argc == 2) failed",
        );
      },
      needsArgs() {
        throw new Error("NodeIKernelMsgService::sendMsg needs 3 arguments");
      },
    };

    const proxy = createKernelServiceProxy("AI", rawDriftService);

    assert.throws(
      () => proxy.call("djinniCall", ["only-one"]),
      (err) => {
        assert.ok(err instanceof KernelContractError);
        assert.equal(err.kind, "argc-mismatch");
        assert.equal(err.serviceName, "AIService");
        assert.equal(err.methodName, "djinniCall");
        assert.equal(err.expectedArgc, 2);
        assert.equal(err.actualArgc, 1);
        return true;
      },
    );

    assert.throws(
      () => proxy.call("needsArgs", []),
      (err) => {
        assert.ok(err instanceof KernelContractError);
        assert.equal(err.kind, "argc-mismatch");
        assert.equal(err.expectedArgc, 3);
        assert.equal(err.actualArgc, 0);
        return true;
      },
    );

    assert.throws(
      () => proxy.call("nonExistentMethod", []),
      (err) => {
        assert.ok(err instanceof KernelContractError);
        assert.equal(err.kind, "missing-method");
        assert.equal(err.methodName, "nonExistentMethod");
        return true;
      },
    );
  });
});

describe("native/session-lifecycle", () => {
  it("tracks full state machine and tears down post-login tier on logout & account switch", () => {
    const {
      SessionLifecycleMachine,
      NativeMulticastHub,
      classifyServiceTier,
    } = nativeMod;

    assert.equal(classifyServiceTier("Engine"), "pre-login");
    assert.equal(classifyServiceTier("LoginService"), "pre-login");
    assert.equal(classifyServiceTier("SystemService"), "pre-login");
    assert.equal(classifyServiceTier("DeviceInfo"), "pre-login");
    assert.equal(classifyServiceTier("StartupSessionWrapper"), "pre-login");
    assert.equal(classifyServiceTier("MsgService"), "post-login");
    assert.equal(classifyServiceTier("Group"), "post-login");
    assert.equal(classifyServiceTier("RichMediaService"), "post-login");
    assert.equal(classifyServiceTier("AIService"), "post-login");

    const loginSvc = createCountingService("Login");
    const msgSvc = createCountingService("Msg");
    const services = { LoginService: loginSvc, MsgService: msgSvc };

    const hub = new NativeMulticastHub({
      serviceResolver: (name) => services[name],
      tierResolver: classifyServiceTier,
    });

    const events = [];
    const lifecycle = new SessionLifecycleMachine({
      onTeardownPostLogin: (identity) => {
        events.push(`teardown-post:${identity?.uin ?? ""}:${identity?.reason ?? ""}`);
        hub.teardownTier("post-login");
      },
      onTeardownPreLogin: () => {
        events.push("teardown-pre");
        hub.teardownTier("pre-login");
      },
    });

    lifecycle.onLifecycle("onWrapperEngineInit", () => events.push("engine"));
    lifecycle.onLifecycle("onSessionCreated", (_s, id) =>
      events.push(`session:${id?.uin ?? ""}`),
    );
    lifecycle.onLifecycle("onLogin", (id) => events.push(`login:${id.uin}`));
    lifecycle.onLifecycle("onLogout", (id) =>
      events.push(`logout:${id.uin}:${id.reason ?? ""}`),
    );
    lifecycle.onLifecycle("onSessionDestroyed", () => events.push("destroyed"));

    assert.equal(lifecycle.state, "idle");
    lifecycle.onWrapperEngineInit({});
    assert.equal(lifecycle.state, "engine-init");

    const sessionObj = { getSessionId: () => "sess-1" };
    lifecycle.onSessionCreated(sessionObj, "10001");
    assert.equal(lifecycle.state, "session-created");

    hub.subscribe("Login", "onQRCodeStatus", () => {});
    hub.subscribe("Msg", "onRecvMsg", () => {});
    assert.equal(loginSvc.getStats().activeCount, 1);
    assert.equal(msgSvc.getStats().activeCount, 1);

    // Login account A.
    lifecycle.onLogin({ uin: "10001", uid: "u_10001", session: sessionObj });
    assert.equal(lifecycle.state, "logged-in");
    assert.equal(lifecycle.isLoggedIn(), true);

    // Account switch A -> B auto-tears down A's post-login tier while keeping LoginService.
    lifecycle.onLogin({ uin: "20002", uid: "u_20002", session: sessionObj });
    assert.equal(msgSvc.getStats().removeCalls, 1);
    assert.equal(msgSvc.getStats().activeCount, 0);
    assert.equal(loginSvc.getStats().activeCount, 1);

    // Re-subscribe Msg for B, then logout.
    hub.subscribe("Msg", "onRecvMsg", () => {});
    assert.equal(msgSvc.getStats().activeCount, 1);
    lifecycle.onLogout({ uin: "20002", reason: "user-exit" });
    assert.equal(lifecycle.state, "logged-out");
    assert.equal(lifecycle.isLoggedIn(), false);
    assert.equal(msgSvc.getStats().activeCount, 0);
    assert.equal(loginSvc.getStats().activeCount, 1);

    // Session destroyed tears down pre-login tier as well.
    lifecycle.onSessionDestroyed();
    assert.equal(lifecycle.state, "destroyed");
    assert.equal(loginSvc.getStats().activeCount, 0);

    assert.ok(events.includes("logout:10001:account-switch"));
    assert.ok(events.includes("logout:20002:user-exit"));
    assert.ok(events.includes("teardown-pre"));
    assert.ok(events.includes("destroyed"));
  });
});

describe("native/isolate", () => {
  it("isolates multi-account data with atomic writes, namespaces, and strict path-traversal rejection", async () => {
    const { AccountIsolateManager } = nativeMod;
    const profileDir = mkdtempSync(join(tmpdir(), "y7nt-isolate-test-"));
    try {
      const accountsDir = join(profileDir, "accounts");
      const manager = new AccountIsolateManager({ accountsDir });

      const accA = manager.getIsolate("10001", "u_a");
      const accB = manager.getIsolate("20002", "u_b");

      assert.equal(accA.dataDir, join(accountsDir, "10001"));
      assert.equal(accB.dataDir, join(accountsDir, "20002"));

      accA.set("token", "secret-A");
      accA.set("count", 7);
      accB.set("token", "secret-B");

      assert.equal(accA.get("token"), "secret-A");
      assert.equal(accB.get("token"), "secret-B");
      assert.deepEqual(accA.keys().sort(), ["count", "token"]);
      assert.deepEqual(accB.keys(), ["token"]);

      const nsA = accA.namespace("plugin.alpha");
      const nsB = accB.namespace("plugin.alpha");
      nsA.set("theme", "dark");
      nsB.set("theme", "light");
      assert.equal(nsA.get("theme"), "dark");
      assert.equal(nsB.get("theme"), "light");

      await accA.flush();
      await accB.flush();

      // Verify atomic persistence left no .tmp files.
      const filesA = readdirSync(accA.dataDir);
      assert.ok(filesA.includes("store.json"));
      assert.ok(!filesA.some((f) => f.includes(".tmp.")));
      const persistedA = JSON.parse(
        readFileSync(join(accA.dataDir, "store.json"), "utf8"),
      );
      assert.equal(persistedA.token, "secret-A");
      assert.equal(persistedA.count, 7);

      // Effect disposer executes when account is disposed.
      let disposed = false;
      accA.effect(() => {
        disposed = true;
      });
      manager.disposeAccount("10001");
      assert.equal(disposed, true);

      // Re-opening reads persisted disk state cleanly.
      const accAReloaded = manager.getIsolate("10001");
      assert.equal(accAReloaded.get("token"), "secret-A");

      // Clear without removeFiles only clears in-memory state.
      accAReloaded.clear();
      assert.equal(accAReloaded.keys().length, 0);
      assert.ok(existsSync(join(accAReloaded.dataDir, "store.json")));

      // Strict path-traversal rejection.
      const badInputs = [
        "",
        "   ",
        ".",
        "..",
        "../20002",
        "..\\20002",
        "10001/20002",
        "10001\\20002",
        "C:evil",
        "10001\0evil",
        "bad name with spaces",
      ];
      for (const bad of badInputs) {
        assert.throws(() => manager.getIsolate(bad), /Invalid accountId/);
        assert.throws(() => accB.namespace(bad), /Invalid namespace/);
      }
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

describe("native/dual-bridge", () => {
  it("propagates origin via AsyncLocalStorage and prevents blind double-emit and echo loops", async () => {
    const { DualBridge } = nativeMod;
    const emitted = [];
    let clock = 1000;

    const bridge = new DualBridge({
      synthesizeAllowlist: ["Msg:onCustomOnly"],
      ipcSink: (ev) => emitted.push(ev),
      echoTtlMs: 5000,
      now: () => clock,
    });

    // AsyncLocalStorage propagates across async boundaries.
    const observed = await bridge.runWithOrigin(
      { origin: "bot", correlationId: "corr-1", pluginId: "milky" },
      async () => {
        await Promise.resolve();
        const before = bridge.getCurrentOrigin();
        await new Promise((r) => setTimeout(r, 5));
        const afterCtx = bridge.getCurrentOrigin();
        return { before, afterCtx };
      },
    );
    assert.equal(observed.before?.origin, "bot");
    assert.equal(observed.afterCtx?.correlationId, "corr-1");
    assert.equal(observed.afterCtx?.pluginId, "milky");
    assert.equal(bridge.getCurrentOrigin(), undefined);

    // Non-allowlisted event is NOT blindly double-emitted.
    const r1 = bridge.forwardNativeEvent("Msg", "onAddSendMsg", ["echoed"]);
    assert.equal(r1.emitted, false);
    assert.equal(r1.reason, "not-allowlisted");
    assert.equal(emitted.length, 0);

    // Allowlisted event IS synthesized with source: "native-direct" + correlationId + zero-copy Buffer.
    const buf = Buffer.from([42, 43]);
    const r2 = bridge.forwardNativeEvent("Msg", "onCustomOnly", [buf], {
      origin: "bot",
      correlationId: "corr-custom-1",
    });
    assert.equal(r2.emitted, true);
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].source, "native-direct");
    assert.equal(emitted[0].origin, "bot");
    assert.equal(emitted[0].correlationId, "corr-custom-1");
    assert.equal(emitted[0].args[0], buf);

    // Repeating same correlationId is echo-suppressed.
    const r3 = bridge.forwardNativeEvent("Msg", "onCustomOnly", [buf], {
      origin: "bot",
      correlationId: "corr-custom-1",
    });
    assert.equal(r3.emitted, false);
    assert.equal(r3.reason, "echo-suppressed");

    // Events already tagged source: "native-direct" are echo-suppressed.
    const r4 = bridge.forwardNativeEvent("Msg", "onCustomOnly", [buf], {
      origin: "bot",
      correlationId: "corr-custom-2",
      source: "native-direct",
    });
    assert.equal(r4.emitted, false);
    assert.equal(r4.reason, "echo-suppressed");

    // TTL expiry allows reuse after window elapses.
    clock += 6000;
    const r5 = bridge.forwardNativeEvent("Msg", "onCustomOnly", [buf], {
      origin: "bot",
      correlationId: "corr-custom-1",
    });
    assert.equal(r5.emitted, true);
    assert.equal(emitted.length, 2);
  });
});

describe("native/createNativeKernelHost", () => {
  it("wires relay, hub, lifecycle, bridge, dlopen hook, isolate, and NativeKernelApi cleanly", () => {
    const { createNativeKernelHost, resetNativeRelayForTests } = nativeMod;
    resetNativeRelayForTests();

    const profileDir = mkdtempSync(join(tmpdir(), "y7nt-host-test-"));
    try {
      const synthesized = [];
      const mock = new MockWrapperNode({
        services: ["Msg", "Group", "Login", "AI"],
      });

      const host = createNativeKernelHost({
        profileDir,
        bridge: {
          synthesizeAllowlist: ["Msg:onSynthetic"],
          ipcSink: (ev) => synthesized.push(ev),
        },
      });

      const fakeProc = {
        dlopen(mod, _filename) {
          mod.exports = mock.exports;
        },
      };
      host.installDlopenHook({ target: fakeProc });

      const mod = {};
      fakeProc.dlopen(mod, "C:\\QQNT\\resources\\app\\wrapper.node");
      assert.equal(host.lifecycle.state, "wrapper-loaded");
      // dlopen-hook MUST assign the wrapped Proxy back to module.exports.
      assert.notEqual(mod.exports, mock.exports);
      assert.equal(mod.exports, host.api.wrapper);
      assert.equal(host.isEngineAttached, false);
      assert.equal(host.isSessionAttached, false);

      // Wrapper ctor returns strict `===` RAW engine to major.node while
      // attaching the guarded proxy internally on host.api.engine.
      const rawEngine = mod.exports.NodeIQQNTWrapperEngine.get();
      assert.equal(rawEngine, mock.engine);
      assert.equal(host.isEngineAttached, true);
      assert.equal(host.getRawEngine(), mock.engine);
      assert.ok(host.api.engine);
      assert.notEqual(host.api.engine, mock.engine);
      host.api.engine.initWithDeskTopConfig({});
      host.api.engine.initWithDeskTopConfig({});
      assert.equal(mock.engineInitCount, 1);
      assert.equal(host.lifecycle.state, "engine-init");

      // Wrapper ctor returns strict `===` RAW session to major.node while
      // attaching the guarded proxy internally on host.api.session.
      const rawSession = mod.exports.NodeIQQNTWrapperSession.create();
      assert.equal(rawSession, mock.session);
      assert.equal(host.isSessionAttached, true);
      assert.equal(host.getRawSession(), mock.session);
      assert.ok(host.api.session);
      assert.notEqual(host.api.session, mock.session);
      assert.equal(host.lifecycle.state, "session-created");
      assert.ok(host.api.listServices().includes("AIService"));

      const msgRaw = mock.getService("Msg");
      let seenCount = 0;
      host.hub.subscribe("Msg", "onRecvMsg", () => {
        seenCount += 1;
      });
      assert.equal(msgRaw.getListenerCount(), 1);

      host.lifecycle.onLogin({ uin: "99999", uid: "u_99999", session: host.api.session });
      assert.equal(host.api.isLoggedIn(), true);
      assert.equal(host.api.currentAccount?.uin, "99999");

      const isolate = host.getIsolate("99999");
      isolate.set("hello", "world");
      let isolateDisposed = false;
      isolate.effect(() => {
        isolateDisposed = true;
      });

      host.bridge.runWithOrigin({ origin: "bot", correlationId: "c-host" }, () => {
        msgRaw.emit("onRecvMsg", { text: "hi" });
        host.hub.dispatch("Msg", "onSynthetic", ["ping"], "bot");
      });

      assert.equal(seenCount, 1);
      assert.equal(synthesized.length, 1);
      assert.equal(synthesized[0].source, "native-direct");
      assert.equal(synthesized[0].correlationId, "c-host");

      host.lifecycle.onLogout({ uin: "99999", reason: "bye" });
      assert.equal(msgRaw.getListenerCount(), 0);
      assert.equal(isolateDisposed, true);

      host.dispose();
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

describe("native/napi-unwrap-safety & dlopen assignment", () => {
  it("preserves non-enumerable class statics, returns strict raw instances for get/create/getNTWrapperSession/construct, and avoids Illegal invocation on native getters", () => {
    const { createNativeKernelHost, resetNativeRelayForTests } = nativeMod;
    resetNativeRelayForTests();

    const privateBrand = new WeakSet();
    let engineInstance;
    let sessionInstance;

    class FakeNativeEngine {
      constructor(tag) {
        this.tag = tag;
        privateBrand.add(this);
        Object.defineProperty(this, "nativeBrand", {
          get() {
            if (!privateBrand.has(this)) {
              throw new TypeError("Illegal invocation");
            }
            return `engine:${this.tag}`;
          },
          enumerable: true,
          configurable: true,
        });
      }
      static get() {
        if (!engineInstance) {
          engineInstance = new FakeNativeEngine("singleton");
        }
        return engineInstance;
      }
      initWithDeskTopConfig() {
        return { ok: true };
      }
    }
    Object.defineProperty(FakeNativeEngine, "hiddenStatic", {
      value: "preserved-engine-static",
      enumerable: false,
      configurable: true,
    });

    class FakeNativeSession {
      constructor(id) {
        this.id = id;
        privateBrand.add(this);
        Object.defineProperty(this, "nativeBrand", {
          get() {
            if (!privateBrand.has(this)) {
              throw new TypeError("Illegal invocation");
            }
            return `session:${this.id}`;
          },
          enumerable: true,
          configurable: true,
        });
      }
      static create() {
        sessionInstance = new FakeNativeSession("created");
        return sessionInstance;
      }
      static getNTWrapperSession() {
        return sessionInstance;
      }
      getAIService() {
        return { ping: () => "pong" };
      }
      init(cfg) {
        this.lastCfg = cfg;
        return 0;
      }
      onLine() {
        return 0;
      }
    }
    Object.defineProperty(FakeNativeSession, "hiddenStatic", {
      value: "preserved-session-static",
      enumerable: false,
      configurable: true,
    });

    const rawExports = {
      NodeIQQNTWrapperEngine: FakeNativeEngine,
      NodeIQQNTWrapperSession: FakeNativeSession,
    };
    Object.defineProperty(rawExports, "nonEnumExport", {
      value: 1337,
      enumerable: false,
      configurable: true,
    });

    const observedInits = [];
    const host = createNativeKernelHost({
      onSessionInitObserved: (ev) => observedInits.push(ev),
    });

    const fakeProc = {
      dlopen(mod) {
        mod.exports = rawExports;
      },
    };
    host.installDlopenHook({ target: fakeProc });

    const mod = {};
    fakeProc.dlopen(mod, "C:\\QQ\\resources\\app\\wrapper.node");

    // Non-enumerable properties preserved via Proxy (never shallow-spread).
    assert.notEqual(mod.exports, rawExports);
    assert.equal(mod.exports.nonEnumExport, 1337);
    assert.equal(mod.exports.NodeIQQNTWrapperEngine.hiddenStatic, "preserved-engine-static");
    assert.equal(mod.exports.NodeIQQNTWrapperSession.hiddenStatic, "preserved-session-static");

    // get() returns strict === raw instance; native getter works on proxy via Reflect.get(target, prop, target).
    const gotEngine = mod.exports.NodeIQQNTWrapperEngine.get();
    assert.equal(gotEngine, engineInstance);
    assert.equal(host.isEngineAttached, true);
    assert.equal(host.getRawEngine(), engineInstance);
    assert.equal(host.api.engine.nativeBrand, "engine:singleton");

    // construct trap also returns strict === raw instance.
    const constructedEngine = new mod.exports.NodeIQQNTWrapperEngine("ctor");
    assert.equal(privateBrand.has(constructedEngine), true);
    assert.equal(host.getRawEngine(), constructedEngine);
    assert.equal(host.api.engine.nativeBrand, "engine:ctor");

    // create() and getNTWrapperSession() return strict === raw instance.
    const createdSession = mod.exports.NodeIQQNTWrapperSession.create();
    assert.equal(createdSession, sessionInstance);
    assert.equal(host.isSessionAttached, true);
    assert.equal(host.getRawSession(), sessionInstance);
    assert.equal(host.api.session.nativeBrand, "session:created");

    const fetchedSession = mod.exports.NodeIQQNTWrapperSession.getNTWrapperSession();
    assert.equal(fetchedSession, sessionInstance);

    // Calling rawSession.init({ selfUin, selfUid }) directly (like major.node) extracts real identity.
    const ret = createdSession.init({ selfUin: "123456789", selfUid: "u_abc" });
    assert.equal(ret, 0);
    assert.equal(observedInits.length, 1);
    assert.equal(observedInits[0].uin, "123456789");
    assert.equal(observedInits[0].uid, "u_abc");
    assert.equal(observedInits[0].session, createdSession);
    assert.equal(observedInits[0].source, "init");
    assert.equal(host.api.isLoggedIn(), true);
    assert.equal(host.api.currentAccount?.uin, "123456789");
    assert.equal(host.api.currentAccount?.uid, "u_abc");

    // onLine() also fires onSessionInitObserved using retained identity.
    createdSession.onLine();
    assert.equal(observedInits.length, 2);
    assert.equal(observedInits[1].source, "onLine");
    assert.equal(observedInits[1].uin, "123456789");
    assert.equal(observedInits[1].uid, "u_abc");

    // Frozen session method never throws when attaching.
    const frozenSession = Object.freeze({
      init: () => 0,
      onLine: () => 0,
      offLine: () => 0,
      close: () => 0,
    });
    assert.doesNotThrow(() => host.attachSession(frozenSession));

    host.dispose();
    assert.equal(host.isEngineAttached, false);
    assert.equal(host.isSessionAttached, false);
  });

  it("handles non-writable module.exports safely via in-place fallback without throwing", () => {
    const { createNativeKernelHost, resetNativeRelayForTests } = nativeMod;
    resetNativeRelayForTests();

    const rawEngine = { ok: true };
    const rawExports = {
      NodeIQQNTWrapperEngine: {
        get: () => rawEngine,
      },
    };
    const mod = {};
    Object.defineProperty(mod, "exports", {
      value: rawExports,
      writable: false,
      configurable: false,
    });

    const host = createNativeKernelHost();
    const fakeProc = {
      dlopen() {
        // mod.exports is pre-bound non-writable to rawExports.
      },
    };
    host.installDlopenHook({ target: fakeProc });

    assert.doesNotThrow(() =>
      fakeProc.dlopen(mod, "C:\\QQ\\resources\\app\\wrapper.node"),
    );
    // module.exports remains rawExports (non-writable), but writable property was patched in-place.
    assert.equal(mod.exports, rawExports);
    assert.equal(mod.exports.NodeIQQNTWrapperEngine.get(), rawEngine);
    assert.equal(host.isEngineAttached, true);
    assert.equal(host.getRawEngine(), rawEngine);

    host.dispose();
  });

  it("intercepts napi_default=0 (non-writable, non-enumerable, non-configurable) wrapper exports and static methods via shadow-target Proxy while preserving raw identity and instanceof", () => {
    const { createNativeKernelHost, resetNativeRelayForTests } = nativeMod;
    resetNativeRelayForTests();

    class NapiEngine {
      initWithDeskTopConfig() {
        return { ok: true };
      }
    }
    const rawEngine = new NapiEngine();
    Object.defineProperty(NapiEngine, "get", {
      value: () => rawEngine,
      writable: false,
      enumerable: false,
      configurable: false,
    });

    class NapiSession {
      getMsgService() {
        return {};
      }
      getBuddyService() {
        return {};
      }
      getGroupService() {
        return {};
      }
    }
    const rawSession = new NapiSession();
    Object.defineProperty(NapiSession, "getNTWrapperSession", {
      value: (id) => (id === "nt_1" ? rawSession : undefined),
      writable: false,
      enumerable: false,
      configurable: false,
    });
    Object.defineProperty(NapiSession, "create", {
      value: () => rawSession,
      writable: false,
      enumerable: false,
      configurable: false,
    });

    const rawExports = {};
    Object.defineProperty(rawExports, "NodeIQQNTWrapperEngine", {
      value: NapiEngine,
      writable: false,
      enumerable: false,
      configurable: false,
    });
    Object.defineProperty(rawExports, "NodeIQQNTWrapperSession", {
      value: NapiSession,
      writable: false,
      enumerable: false,
      configurable: false,
    });

    const host = createNativeKernelHost();
    const fakeProc = {
      dlopen(m) {
        m.exports = rawExports;
      },
    };
    host.installDlopenHook({ target: fakeProc });

    const mod = {};
    fakeProc.dlopen(mod, "C:\\QQ\\resources\\app\\wrapper.node");

    // Proxy replaced module.exports, and relay.activeWrapper kept rawExports.
    assert.notEqual(mod.exports, rawExports);
    assert.equal(host.relay.activeWrapper, rawExports);
    assert.equal(mod.exports, host.api.wrapper);

    // Own descriptors on wrapped proxy must never throw ES Proxy invariant errors.
    assert.doesNotThrow(() => Object.getOwnPropertyDescriptor(mod.exports, "NodeIQQNTWrapperEngine"));
    assert.doesNotThrow(() => Object.getOwnPropertyDescriptor(mod.exports, "NodeIQQNTWrapperSession"));
    assert.doesNotThrow(() => Object.getOwnPropertyNames(mod.exports));
    assert.doesNotThrow(() => Object.getOwnPropertyNames(mod.exports.NodeIQQNTWrapperEngine));
    assert.doesNotThrow(() => Object.getOwnPropertyNames(mod.exports.NodeIQQNTWrapperSession));

    // Shadow-target Proxy intercepts napi_default=0 static methods and returns RAW instances.
    const gotEngine = mod.exports.NodeIQQNTWrapperEngine.get();
    assert.equal(gotEngine, rawEngine);
    assert.equal(rawEngine instanceof mod.exports.NodeIQQNTWrapperEngine, true);
    assert.equal(host.isEngineAttached, true);
    assert.equal(host.getRawEngine(), rawEngine);

    const gotSession = mod.exports.NodeIQQNTWrapperSession.getNTWrapperSession("nt_1");
    assert.equal(gotSession, rawSession);
    assert.equal(rawSession instanceof mod.exports.NodeIQQNTWrapperSession, true);
    assert.equal(host.isSessionAttached, true);
    assert.equal(host.getRawSession(), rawSession);
    assert.ok(host.api.listServices().includes("MsgService"));

    host.dispose();
  });

  it("performs dual assignment (in-place AND module.exports) in dlopen-hook while keeping relay.activeWrapper raw", () => {
    const { installDlopenHook, resetNativeRelayForTests } = nativeMod;
    resetNativeRelayForTests();

    const origEngine = { get: () => ({ id: "e" }) };
    const wrappedEngine = { get: () => ({ id: "e-wrapped" }) };
    const rawExports = { NodeIQQNTWrapperEngine: origEngine };
    const wrappedExports = { NodeIQQNTWrapperEngine: wrappedEngine };

    const relay = nativeMod.getNativeRelay();
    const fakeProc = {
      dlopen(m) {
        m.exports = rawExports;
      },
    };
    const dispose = installDlopenHook({
      target: fakeProc,
      relay,
      wrapExports: () => wrappedExports,
    });

    const mod = {};
    fakeProc.dlopen(mod, "C:\\QQ\\resources\\app\\wrapper.node");
    // Both module.exports AND rawExports.NodeIQQNTWrapperEngine were updated.
    assert.equal(mod.exports, wrappedExports);
    assert.equal(rawExports.NodeIQQNTWrapperEngine, wrappedEngine);
    // relay.activeWrapper stays strictly equal to rawExports.
    assert.equal(relay.activeWrapper, rawExports);

    dispose();
  });

  it("tryAttachExistingSingletons attaches engine and valid session, ignores stubs, and catches native errors", () => {
    const { createNativeKernelHost, resetNativeRelayForTests } = nativeMod;
    resetNativeRelayForTests();

    const rawEngine = { initWithDeskTopConfig: () => ({ ok: true }) };
    const rawSession = {
      getMsgService: () => ({}),
      getBuddyService: () => ({}),
    };
    const stubSession = { notASession: true };

    const rawExports = {
      NodeIQQNTWrapperEngine: {
        get: () => rawEngine,
      },
      NodeIQQNTWrapperSession: {
        getNTWrapperSession: (id) => (id === "nt_1" ? rawSession : stubSession),
      },
    };

    const host = createNativeKernelHost();
    host.relay.activeWrapper = rawExports;

    // Stub session must NOT be attached as a real session.
    const rStub = host.tryAttachExistingSingletons({ sessionId: "stub_id" });
    assert.deepEqual(rStub, { engineAttached: true, sessionAttached: false });
    assert.equal(host.isEngineAttached, true);
    assert.equal(host.isSessionAttached, false);

    // Real session on nt_1 attaches cleanly; engine is already attached.
    const rReal = host.tryAttachExistingSingletons({
      sessionId: "nt_1",
      uid: "u_123",
    });
    assert.deepEqual(rReal, { engineAttached: false, sessionAttached: true });
    assert.equal(host.isSessionAttached, true);
    assert.equal(host.getRawSession(), rawSession);

    // Throwing native getters are caught safely and warned.
    const warnings = [];
    const hostErr = createNativeKernelHost({
      onWarn: (msg) => warnings.push(msg),
    });
    hostErr.relay.activeWrapper = {
      NodeIQQNTWrapperEngine: {
        get: () => {
          throw new Error("engine boom");
        },
      },
      NodeIQQNTWrapperSession: {
        getNTWrapperSession: () => {
          throw new Error("session boom");
        },
      },
    };
    assert.doesNotThrow(() => {
      const rErr = hostErr.tryAttachExistingSingletons({ sessionId: "nt_1" });
      assert.deepEqual(rErr, { engineAttached: false, sessionAttached: false });
    });
    assert.equal(warnings.length, 2);

    host.dispose();
    hostErr.dispose();
  });
});

describe("native/raw-protocol", () => {
  it("forwards MSF/SSO/SsoCmdReqByContend zero-copy and guards argc mismatches", () => {
    const {
      sendMsfRequest,
      sendSSORequest,
      sendSsoCmdReqByContend,
      KernelContractError,
      createKernelServiceProxy,
    } = nativeMod;

    const captured = {};
    const msfSvc = {
      sendMsfRequest(cmd, payload, opt, cb) {
        captured.msf = { cmd, payload, opt, cb, argc: arguments.length };
        return "msf-ok";
      },
    };
    const ecdhSvc = {
      sendSSORequest(a0, a1, a2, a3) {
        captured.sso = { a0, a1, a2, a3, argc: arguments.length };
        return "sso-ok";
      },
    };
    const msgSvc = {
      sendSsoCmdReqByContend(cmd, payload) {
        captured.contend = { cmd, payload, argc: arguments.length };
        return "contend-ok";
      },
    };

    const buf1 = Buffer.from([1, 2, 3]);
    const buf2 = Buffer.from([4, 5, 6]);
    const buf3 = new Uint8Array([7, 8, 9]);
    const cb = () => {};

    assert.equal(sendMsfRequest(msfSvc, "trpc.msf.test", buf1, { timeout: 10 }, cb), "msf-ok");
    assert.equal(captured.msf.argc, 4);
    assert.equal(captured.msf.payload, buf1);

    assert.equal(sendSSORequest(ecdhSvc, "trpc.sso.test", buf2, 1, cb), "sso-ok");
    assert.equal(captured.sso.argc, 4);
    assert.equal(captured.sso.a1, buf2);

    // Also works through KernelServiceProxy wrapper zero-copy.
    const msgProxy = createKernelServiceProxy("Msg", msgSvc);
    assert.equal(sendSsoCmdReqByContend(msgProxy, "trpc.msg.test", buf3), "contend-ok");
    assert.equal(captured.contend.argc, 2);
    assert.equal(captured.contend.payload, buf3);

    // argc mismatch throws typed KernelContractError before touching native addon.
    assert.throws(
      () => sendMsfRequest(msfSvc, "trpc.msf.bad", buf1),
      (err) => err instanceof KernelContractError && err.kind === "argc-mismatch" && err.expectedArgc === 4,
    );
    assert.throws(
      () => sendSSORequest(ecdhSvc, "only-one"),
      (err) => err instanceof KernelContractError && err.kind === "argc-mismatch" && err.expectedArgc === 4,
    );
  });

  it("installs safe non-destructive inbound observers for onMsfPush, onSendOidbReply, and onSendSSOReply with zero-copy Buffers", () => {
    const { onMsfPush, onSendOidbReply, onSendSSOReply } = nativeMod;

    const origCalls = [];
    const origMsfPush = function (cmd, buf, seq) {
      origCalls.push({ fn: "onMsfPush", cmd, buf, seq, argc: arguments.length });
      return "orig-push";
    };
    const origOidbReply = function (a, b, c, buf, e) {
      origCalls.push({ fn: "onSendOidbReply", buf, argc: arguments.length });
      return "orig-oidb";
    };
    const origSsoReply = function (a, b, c, d, buf) {
      origCalls.push({ fn: "onSendSSOReply", buf, argc: arguments.length });
      return "orig-sso";
    };

    const listener = {
      onMsfPush: origMsfPush,
      onSendOidbReply: origOidbReply,
      onSendSSOReply: origSsoReply,
    };

    const observed = [];
    const errors = [];

    const offPushThrow = onMsfPush(
      listener,
      () => {
        throw new Error("observer boom");
      },
      { onError: (err) => errors.push(err) },
    );
    const offPush = onMsfPush(listener, (args, meta) => {
      observed.push({ method: meta.method, expectedArgc: meta.expectedArgc, buf: args[1] });
    });
    const offOidb = onSendOidbReply(listener, (args, meta) => {
      observed.push({ method: meta.method, expectedArgc: meta.expectedArgc, buf: args[3] });
    });
    const offSso = onSendSSOReply(listener, (args, meta) => {
      observed.push({ method: meta.method, expectedArgc: meta.expectedArgc, buf: args[4] });
    });

    const b1 = Buffer.from([10, 20]);
    const b2 = Buffer.from([30, 40]);
    const b3 = new Uint8Array([50, 60]);

    assert.equal(listener.onMsfPush("cmd.push", b1, 1), "orig-push");
    assert.equal(listener.onSendOidbReply(0, 1, "ok", b2, 2), "orig-oidb");
    assert.equal(listener.onSendSSOReply(0, 2, "cmd.sso", "ok", b3), "orig-sso");

    assert.equal(errors.length, 1);
    assert.equal(origCalls.length, 3);
    assert.equal(origCalls[0].buf, b1);
    assert.equal(origCalls[1].buf, b2);
    assert.equal(origCalls[2].buf, b3);

    assert.equal(observed.length, 3);
    assert.equal(observed[0].expectedArgc, 3);
    assert.equal(observed[0].buf, b1);
    assert.equal(observed[1].expectedArgc, 5);
    assert.equal(observed[1].buf, b2);
    assert.equal(observed[2].expectedArgc, 5);
    assert.equal(observed[2].buf, b3);

    // Disposing restores original listener functions strictly `===`.
    offPushThrow();
    assert.notEqual(listener.onMsfPush, origMsfPush);
    offPush();
    assert.equal(listener.onMsfPush, origMsfPush);
    offOidb();
    assert.equal(listener.onSendOidbReply, origOidbReply);
    offSso();
    assert.equal(listener.onSendSSOReply, origSsoReply);
  });
});

describe("native/wave2-hardening", () => {
  it("wires offLine/close to post-login teardown, handles same-UIN re-login, and retries rejected init()", async () => {
    const {
      createNativeKernelHost,
      resetNativeRelayForTests,
      wrapWrapperExports,
    } = nativeMod;
    resetNativeRelayForTests();

    const msgSvc = createCountingService("Msg");
    let initCalls = 0;
    const rawSession = {
      getMsgService: () => msgSvc,
      init() {
        initCalls++;
        if (initCalls === 1) return Promise.reject(new Error("transient init failure"));
        return Promise.resolve({ result: 0 });
      },
      onLine() {},
      offLine() {},
      close() {},
    };

    const host = createNativeKernelHost();
    const wrappedSession = host.attachSession(rawSession);

    // Rejected init must NOT be cached forever
    await assert.rejects(() => wrappedSession.proxy.init({ selfUin: "10001" }), /transient/);
    const secondInit = await wrappedSession.proxy.init({ selfUin: "10001" });
    assert.deepEqual(secondInit, { result: 0 });
    assert.equal(initCalls, 2);

    // Simulate login + post-login subscription
    host.lifecycle.onLogin({ uin: "10001", session: wrappedSession.proxy });
    host.hub.subscribe("Msg", "onRecvMsg", () => {});
    assert.equal(host.hub.getSubscriberCount("Msg"), 1);

    // Native offLine() must tear down post-login hub slots
    rawSession.offLine();
    assert.equal(host.hub.getSubscriberCount("Msg"), 0);
    assert.equal(host.lifecycle.state, "logged-out");

    // Same-UIN re-login on a new session triggers teardown
    const logoutReasons = [];
    host.lifecycle.onLifecycle("onLogout", (info) => logoutReasons.push(info.reason));
    host.lifecycle.onLogin({ uin: "10001", session: wrappedSession.proxy });
    const rawSession2 = { getMsgService: () => msgSvc, offLine() {}, close() {} };
    host.lifecycle.onLogin({ uin: "10001", session: rawSession2 });
    assert.ok(logoutReasons.includes("re-login"));

    // HMR wrapWrapperExports rebinds onEngine callback on cached wrapper proxy
    const rawEngine = { id: "e1" };
    const rawExports = { NodeIQQNTWrapperEngine: { get: () => rawEngine } };
    const calls1 = [];
    const calls2 = [];
    const w1 = wrapWrapperExports(rawExports, { relay: host.relay, onEngine: () => calls1.push(1) });
    const w2 = wrapWrapperExports(rawExports, { relay: host.relay, onEngine: () => calls2.push(1) });
    assert.equal(w1, w2);
    w2.NodeIQQNTWrapperEngine.get();
    assert.equal(calls1.length, 0);
    assert.equal(calls2.length, 1);

    host.dispose();
  });

  it("supports prototype methods in subscribeService and cleans up zombie subscriber when addKernel*Listener throws", () => {
    const { NativeMulticastHub } = nativeMod;
    const msgSvc = createCountingService("Msg");
    const hub = new NativeMulticastHub({
      serviceResolver: (n) => (n === "MsgService" ? msgSvc : undefined),
    });

    class Listener {
      constructor() {
        this.seen = [];
      }
      onRecvMsg(msg) {
        this.seen.push(msg);
      }
    }
    const inst = new Listener();
    const off = hub.subscribeService("Msg", inst);
    msgSvc.emit("onRecvMsg", "proto-ok");
    assert.deepEqual(inst.seen, ["proto-ok"]);
    off();
    assert.equal(hub.getSubscriberCount("Msg"), 0);

    // Throwing addKernel*Listener must NOT leave zombie subscriber
    const badSvc = {
      addKernelGroupListener() {
        throw new Error("native attach failed");
      },
      removeKernelGroupListener() {},
    };
    hub.attachService("Group", badSvc);
    assert.throws(() => hub.subscribe("Group", "onGroupNotifiesUpdated", () => {}), /native attach failed/);
    assert.equal(hub.getSubscriberCount("Group"), 0);
    hub.dispose();
  });

  it("chains dlopen wrapExports and isolates per-listener onError", () => {
    const { installDlopenHook, resetNativeRelayForTests } = nativeMod;
    resetNativeRelayForTests();
    const fakeProc = {
      dlopen(mod) {
        mod.exports = { base: true };
      },
    };
    const errsA = [];
    const errsB = [];
    const offA = installDlopenHook({
      target: fakeProc,
      onError: (e) => errsA.push(e.message),
      wrapExports: (exp) => ({ ...exp, stepA: true }),
      onWrapperLoaded: () => {
        throw new Error("err-A");
      },
    });
    const offB = installDlopenHook({
      target: fakeProc,
      onError: (e) => errsB.push(e.message),
      wrapExports: (exp) => ({ ...exp, stepB: true }),
      onWrapperLoaded: () => {
        throw new Error("err-B");
      },
    });

    const mod = {};
    fakeProc.dlopen(mod, "wrapper.node");
    assert.equal(mod.exports.stepA, true);
    assert.equal(mod.exports.stepB, true);
    assert.deepEqual(errsA, ["err-A"]);
    assert.deepEqual(errsB, ["err-B"]);
    offA();
    offB();
  });

  it("persists empty state on isolate.clear() and flushes dirty state on disposeAccount()", async () => {
    const { AccountIsolateManager } = nativeMod;
    const dir = mkdtempSync(join(tmpdir(), "y7nt-iso-hard-"));
    try {
      const mgr = new AccountIsolateManager({ accountsDir: dir, autoPersist: false });
      const store = mgr.getIsolate("10001");
      store.set("k", "v1");
      mgr.disposeAccount("10001");

      // Reopen and verify dirty write was flushed on disposeAccount()
      const mgr2 = new AccountIsolateManager({ accountsDir: dir, autoPersist: true });
      const reopened = mgr2.getIsolate("10001");
      assert.equal(reopened.get("k"), "v1");

      // clear() without removeFiles persists empty JSON so stale keys do not resurrect
      reopened.clear();
      mgr2.disposeAll();
      const mgr3 = new AccountIsolateManager({ accountsDir: dir, autoPersist: true });
      assert.equal(mgr3.getIsolate("10001").get("k"), undefined);
      mgr3.disposeAll();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("canonicalizes msg / msgService / NodeIKernelMsgService to MsgService without double-slot mismatch", () => {
    const { normalizeServiceName, NativeMulticastHub } = nativeMod;
    assert.equal(normalizeServiceName("msg"), "MsgService");
    assert.equal(normalizeServiceName("msgService"), "MsgService");
    assert.equal(normalizeServiceName("NodeIKernelMsgService"), "MsgService");
    assert.equal(normalizeServiceName("getMsgService"), "MsgService");

    const hub = new NativeMulticastHub();
    let count = 0;
    const off1 = hub.subscribe("msg", "onRecvMsg", () => {
      count += 1;
    });
    const off2 = hub.subscribe("NodeIKernelMsgService", "onRecvMsg", () => {
      count += 1;
    });
    assert.equal(hub.getSubscriberCount("msg"), 2);
    assert.equal(hub.getSubscriberCount("NodeIKernelMsgService"), 2);
    hub.dispatch("msg", "onRecvMsg", ["hello"]);
    assert.equal(count, 2);
    off1();
    off2();
    hub.dispose();
  });
});

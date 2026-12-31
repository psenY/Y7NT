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
    await new Promise((r) => setTimeout(r, 10));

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

      const engine = host.api.wrapper.NodeIQQNTWrapperEngine.get();
      engine.initWithDeskTopConfig({});
      engine.initWithDeskTopConfig({});
      assert.equal(mock.engineInitCount, 1);
      assert.equal(host.lifecycle.state, "engine-init");

      const session = host.api.wrapper.NodeIQQNTWrapperSession.create();
      assert.equal(host.lifecycle.state, "session-created");
      assert.ok(host.api.listServices().includes("AIService"));

      const msgRaw = mock.getService("Msg");
      let seenCount = 0;
      host.hub.subscribe("Msg", "onRecvMsg", () => {
        seenCount += 1;
      });
      assert.equal(msgRaw.getListenerCount(), 1);

      host.lifecycle.onLogin({ uin: "99999", uid: "u_99999", session });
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

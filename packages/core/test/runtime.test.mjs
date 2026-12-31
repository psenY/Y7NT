import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const runtimeBundlePath = process.env.Y7NT_RUNTIME_BUNDLE
  ? pathToFileURL(process.env.Y7NT_RUNTIME_BUNDLE).href
  : new URL("../dist/runtime/index.mjs", import.meta.url).href;

const {
  CircuitOpenError,
  FiberScope,
  HmrBridge,
  HostRouter,
  LogStore,
  PermissionManager,
  PluginManager,
  PluginWatchdog,
  WS_OPCODE,
  WatchdogTimeoutError,
  WsFrameDecoder,
  assertSafePluginId,
  computeWebSocketAccept,
  createPermissionManager,
  createRuntimeHost,
  createScopedLogger,
  encodeWsFrame,
  resolveDependencyGraph,
  satisfiesSemver,
  timingSafeEqualToken,
  validateManifest,
} = await import(runtimeBundlePath);

function makeProfile(root) {
  return {
    root,
    plugins: join(root, "plugins"),
    data: join(root, "data"),
    configs: join(root, "configs"),
    cache: join(root, "cache"),
    logs: join(root, "logs"),
    accounts: join(root, "accounts"),
    source: "override",
  };
}

function makeManifest(overrides = {}) {
  return {
    manifestVersion: 2,
    id: "sample-plugin",
    name: "Sample Plugin",
    version: "1.0.0",
    engines: { y7nt: ">=0.1.0" },
    mode: ["gui", "headless"],
    platforms: ["win32", "linux", "darwin"],
    entry: { main: "./index.mjs" },
    ...overrides,
  };
}

async function waitFor(predicate, { timeoutMs = 1500, intervalMs = 5, message = "waitFor timed out" } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  if (predicate()) return;
  throw new Error(message);
}

function encodeClientWsFrame(payload, opcode = WS_OPCODE.TEXT) {
  const data = typeof payload === "string" ? Buffer.from(payload, "utf8") : Buffer.from(payload);
  const mask = randomBytes(4);
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | len;
  } else {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    masked[i] = data[i] ^ mask[i & 3];
  }
  return Buffer.concat([header, mask, masked]);
}

function openRawWs({ port, host = "127.0.0.1", path, headers = {} }) {
  const key = randomBytes(16).toString("base64");
  const expectedAccept = computeWebSocketAccept(key);

  return new Promise((resolve, reject) => {
    const req = http.request({
      host,
      port,
      path,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Key": key,
        "Sec-WebSocket-Version": "13",
        ...headers,
      },
    });

    req.on("upgrade", (res, socket, head) => {
      assert.equal(res.headers["sec-websocket-accept"], expectedAccept);
      const decoder = new WsFrameDecoder();
      const pendingFrames = [];
      const waiters = [];

      const pushBuf = (buf) => {
        if (!buf || buf.length === 0) return;
        for (const frame of decoder.push(buf)) {
          const w = waiters.shift();
          if (w) w(frame);
          else pendingFrames.push(frame);
        }
      };

      socket.on("data", pushBuf);
      if (head && head.length > 0) pushBuf(head);

      resolve({
        socket,
        sendText(text) {
          socket.write(encodeClientWsFrame(text, WS_OPCODE.TEXT));
        },
        sendPing(data = "hi") {
          socket.write(encodeClientWsFrame(data, WS_OPCODE.PING));
        },
        nextFrame(timeoutMs = 2000) {
          if (pendingFrames.length > 0) {
            return Promise.resolve(pendingFrames.shift());
          }
          return new Promise((resFrame, rejFrame) => {
            const timer = setTimeout(
              () => rejFrame(new Error("Timed out waiting for WS frame")),
              timeoutMs,
            );
            waiters.push((frame) => {
              clearTimeout(timer);
              resFrame(frame);
            });
          });
        },
        close() {
          socket.destroy();
        },
      });
    });

    req.on("response", (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        const err = new Error(`Unexpected HTTP status ${res.statusCode}`);
        err.statusCode = res.statusCode;
        err.body = body;
        reject(err);
      });
    });

    req.on("error", reject);
    req.end();
  });
}

describe("runtime/manifest-validator", () => {
  it("matches semver ranges (^, ~, >=, exact, *, ||)", () => {
    assert.equal(satisfiesSemver("1.2.3", "1.2.3"), true);
    assert.equal(satisfiesSemver("1.2.4", "1.2.3"), false);
    assert.equal(satisfiesSemver("1.9.0", "^1.2.3"), true);
    assert.equal(satisfiesSemver("2.0.0", "^1.2.3"), false);
    assert.equal(satisfiesSemver("0.2.5", "^0.2.3"), true);
    assert.equal(satisfiesSemver("0.3.0", "^0.2.3"), false);
    assert.equal(satisfiesSemver("1.2.9", "~1.2.3"), true);
    assert.equal(satisfiesSemver("1.3.0", "~1.2.3"), false);
    assert.equal(satisfiesSemver("22.16.0", ">=22.0.0"), true);
    assert.equal(satisfiesSemver("20.10.0", ">=22.0.0"), false);
    assert.equal(satisfiesSemver("0.5.0", "*"), true);
    assert.equal(satisfiesSemver("1.5.0", ">=1.0.0 <2.0.0"), true);
    assert.equal(satisfiesSemver("3.0.0", "^1.0.0 || ^3.0.0"), true);
  });

  it("validates valid manifest and rejects invalid fields & traversal entries", () => {
    const ok = validateManifest(
      makeManifest({
        services: { provides: ["svc.a"], required: ["svc.b?"], optional: ["svc.c"] },
        configSchema: { enabled: { type: "boolean", default: true } },
      }),
      { hostVersion: "0.1.0", nodeVersion: "22.16.0", mode: "headless", platform: "win32" },
    );
    assert.equal(ok.valid, true);
    assert.equal(ok.errors.length, 0);

    const bad = validateManifest({
      id: "INVALID ID",
      name: "",
      version: "not-semver",
      engines: {},
      mode: ["invalid"],
      platforms: [],
      entry: { main: "../../escape.js" },
    });
    assert.equal(bad.valid, false);
    assert.ok(bad.errors.some((e) => e.field === "id"));
    assert.ok(bad.errors.some((e) => e.field === "version"));
    assert.ok(bad.errors.some((e) => e.field === "engines.y7nt"));
    assert.ok(bad.errors.some((e) => e.field === "entry.main"));
  });

  it("performs Kahn topo sort, allows optional `?` deps, and rejects cycles & missing required", () => {
    const a = makeManifest({ id: "plugin-a", services: { provides: ["db"] } });
    const b = makeManifest({
      id: "plugin-b",
      services: { provides: ["cache"], required: ["db", "optional-metrics?"] },
    });
    const c = makeManifest({
      id: "plugin-c",
      services: { required: ["cache"], optional: ["nonexistent"] },
    });

    const sorted = resolveDependencyGraph([c, b, a]);
    assert.equal(sorted.ok, true);
    assert.deepEqual(
      sorted.order.map((m) => m.id),
      ["plugin-a", "plugin-b", "plugin-c"],
    );

    const missing = resolveDependencyGraph([
      makeManifest({ id: "needs-x", services: { required: ["svc-x"] } }),
    ]);
    assert.equal(missing.ok, false);
    assert.equal(missing.missingServices.length, 1);
    assert.equal(missing.missingServices[0].service, "svc-x");

    const cyc1 = makeManifest({ id: "cyc-1", services: { provides: ["s1"], required: ["s2"] } });
    const cyc2 = makeManifest({ id: "cyc-2", services: { provides: ["s2"], required: ["s1"] } });
    const cyclic = resolveDependencyGraph([cyc1, cyc2]);
    assert.equal(cyclic.ok, false);
    assert.deepEqual(cyclic.cycle, ["cyc-1", "cyc-2"]);
    assert.match(cyclic.errors[0], /Circular/);
  });

  it("rejects prototype-pollution keys and excessive nesting in configSchema", () => {
    const protoManifest = makeManifest({
      configSchema: JSON.parse(
        '{"__proto__":{"type":"boolean"},"constructor":{"type":"string"},"nested":{"type":"object","properties":{"prototype":{"type":"number"}}}}',
      ),
    });
    const protoRes = validateManifest(protoManifest);
    assert.equal(protoRes.valid, false);
    assert.ok(protoRes.errors.some((e) => e.field === "configSchema.__proto__"));
    assert.ok(protoRes.errors.some((e) => e.field === "configSchema.constructor"));
    assert.ok(protoRes.errors.some((e) => e.field === "configSchema.nested.properties.prototype"));

    // Deeply nested configSchema beyond MAX_CONFIG_SCHEMA_DEPTH (16)
    let schema = { type: "boolean" };
    for (let i = 0; i < 20; i++) {
      schema = { type: "array", items: schema };
    }
    const deepRes = validateManifest(makeManifest({ configSchema: { deep: schema } }));
    assert.equal(deepRes.valid, false);
    assert.ok(deepRes.errors.some((e) => /maximum depth/i.test(e.message)));
  });

  it("validates securityProfile, replaces, category, and safe relative icon paths", () => {
    const valid = validateManifest(
      makeManifest({
        securityProfile: "bot",
        replaces: ["DemoMode", "lite-tools", "ipc_interceptor"],
        category: "devtools",
        icon: "assets/icon.svg",
      }),
    );
    assert.equal(valid.valid, true);

    const badFields = validateManifest(
      makeManifest({
        securityProfile: "root",
        replaces: ["../escape", "constructor", "prototype", "__proto__", "dup", "dup"],
        category: "unknown-cat",
      }),
    );
    assert.equal(badFields.valid, false);
    assert.ok(badFields.errors.some((e) => e.field === "securityProfile"));
    assert.ok(badFields.errors.some((e) => e.field === "replaces"));
    assert.ok(badFields.errors.some((e) => e.field === "category"));

    const badIcons = [
      "../icon.png",
      "assets/../../icon.png",
      "assets\\..\\icon.png",
      "/etc/icon.png",
      "\\\\server\\share\\icon.png",
      "C:\\icon.png",
      "C:/icon.png",
      "C:icon.png",
      "icon\0.png",
      ".",
      "./",
      "",
    ];
    for (const icon of badIcons) {
      const res = validateManifest(makeManifest({ icon }));
      assert.equal(res.valid, false, `Expected icon "${icon}" to be rejected`);
      assert.ok(res.errors.some((e) => e.field === "icon"), `Expected icon error for "${icon}"`);
    }

    assert.equal(validateManifest(makeManifest({ icon: "./icon.png" })).valid, true);
    assert.equal(validateManifest(makeManifest({ icon: "icon.png" })).valid, true);
  });
});

describe("runtime/fiber-scope & logger", () => {
  it("disposes nested scopes and effects in LIFO order even when one throws", async () => {
    const log = [];
    const seenErrors = [];
    const root = new FiberScope({ name: "root", onError: (e) => seenErrors.push(e) });

    root.effect(async () => {
      await Promise.resolve();
      log.push("root-1");
    });

    const child = root.fork("child");
    child.effect(() => {
      log.push("child-1");
    });
    child.effect(() => {
      log.push("child-2-throws");
      throw new Error("boom");
    });

    root.effect(() => {
      log.push("root-2");
    });

    const errs = await root.dispose();
    assert.deepEqual(log, ["root-2", "child-2-throws", "child-1", "root-1"]);
    assert.equal(errs.length, 1);
    assert.equal(seenErrors.length, 1);
    assert.equal(root.disposed, true);
    assert.equal(child.disposed, true);
  });

  it("bounds ring buffer LogStore and queries by scope/level/search", () => {
    const store = new LogStore(3);
    const logger = createScopedLogger("alpha", store);
    logger.debug("first");
    logger.info("second event");
    logger.warn("third warning");
    logger.error("fourth error");

    assert.equal(store.size, 3);
    const hits = store.query({ minLevel: "warn", search: "error" });
    assert.equal(hits.length, 1);
    assert.equal(hits[0].message, "fourth error");
  });

  it("supports idempotent concurrent dispose, child detach, and error-safe late effect registration", async () => {
    const errors = [];
    const root = new FiberScope({ name: "root", onError: (e) => errors.push(e) });
    const child = root.fork("child");
    let childCleaned = 0;
    child.effect(() => {
      childCleaned += 1;
    });

    // Disposing child detaches it from parent
    await child.dispose();
    assert.equal(childCleaned, 1);
    assert.equal(root.size, 0);

    // Concurrent dispose calls share completion and only run once
    let rootCleaned = 0;
    root.effect(async () => {
      await new Promise((r) => setTimeout(r, 10));
      rootCleaned += 1;
    });
    const [e1, e2] = await Promise.all([root.dispose(), root.dispose()]);
    assert.equal(e1.length, 0);
    assert.equal(e2.length, 0);
    assert.equal(rootCleaned, 1);

    // Effect added after dispose runs immediately and isolates throws
    root.effect(() => {
      throw new Error("late-boom");
    });
    assert.equal(errors.length, 1);
  });
});

describe("runtime/watchdog", () => {
  it("trips circuit breaker on threshold, recovers via half-open, enforces timeout, and warns on growth/reentry", async () => {
    let now = 1000;
    const warnings = [];
    const wd = new PluginWatchdog({
      errorThreshold: 2,
      cooldownMs: 5000,
      timeoutMs: 40,
      listenerGrowthThreshold: 5,
      maxReentryDepth: 2,
      onWarning: (w) => warnings.push(w),
      now: () => now,
    });

    // Trigger 2 errors to open circuit
    await assert.rejects(() => wd.guard("p1", () => { throw new Error("e1"); }));
    await assert.rejects(() => wd.guard("p1", () => { throw new Error("e2"); }));
    assert.equal(wd.getStats("p1").state, "open");
    await assert.rejects(() => wd.guard("p1", () => "blocked"), CircuitOpenError);

    // Advance past cooldown -> half-open -> success closes circuit
    now += 5001;
    const recovered = await wd.guard("p1", () => "ok");
    assert.equal(recovered, "ok");
    assert.equal(wd.getStats("p1").state, "closed");

    // Timeout enforcement
    await assert.rejects(
      () => wd.guard("p2", () => new Promise((r) => setTimeout(r, 200)), { timeoutMs: 25 }),
      WatchdogTimeoutError,
    );
    assert.equal(wd.getMetrics("p2").timeouts, 1);

    // Listener growth & IPC reentry warnings
    wd.recordListenerCount("p3", 2);
    wd.recordListenerCount("p3", 8);
    assert.ok(warnings.some((w) => w.kind === "listener-growth"));

    const exit1 = wd.enterIpc("p3", "IPC_UP_2");
    const exit2 = wd.enterIpc("p3", "IPC_UP_2");
    const exit3 = wd.enterIpc("p3", "IPC_UP_2");
    assert.ok(warnings.some((w) => w.kind === "ipc-reentry"));
    exit3();
    exit2();
    exit1();
  });
});

describe("runtime/plugin-manager", () => {
  it("loads in topo order, cascades suspend on disable, restores on enable, and unloads reverse-topo", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "y7nt-pm-"));
    try {
      const events = [];
      const pm = new PluginManager({ profile: makeProfile(tempRoot), mode: "headless" });

      pm.registerPlugin(
        makeManifest({ id: "base", services: { provides: ["core.db"] } }),
        {
          activate: (ctx) => {
            events.push("activate:base");
            ctx.services.register("core.db", { ready: true });
            ctx.effect(() => {
              events.push("dispose:base");
            });
          },
        },
      );
      pm.registerPlugin(
        makeManifest({ id: "consumer", services: { required: ["core.db"] } }),
        {
          activate: (ctx) => {
            assert.equal(ctx.services.has("core.db"), true);
            events.push("activate:consumer");
            ctx.effect(() => {
              events.push("dispose:consumer");
            });
          },
        },
      );

      const loaded = await pm.loadAll();
      assert.deepEqual(loaded.loaded, ["base", "consumer"]);

      const dis = await pm.disablePlugin("base", { suspendDependents: true });
      assert.deepEqual(dis.suspended, ["consumer"]);
      assert.equal(pm.getStatus("base").state, "disabled");
      assert.equal(pm.getStatus("consumer").state, "suspended");
      assert.equal(pm.getStatus("consumer").suspendedBy, "base");

      const en = await pm.enablePlugin("base");
      assert.deepEqual(en.restored, ["consumer"]);
      assert.equal(pm.getStatus("base").state, "active");
      assert.equal(pm.getStatus("consumer").state, "active");

      const unloaded = await pm.unloadAll();
      assert.deepEqual(unloaded, ["consumer", "base"]);
      assert.deepEqual(events.slice(-2), ["dispose:consumer", "dispose:base"]);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("keeps running plugin active and records error when reloadPlugin encounters malformed or invalid manifest.json", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "y7nt-pm-reload-"));
    const profile = makeProfile(tempRoot);
    const pluginDir = join(profile.plugins, "reload-safe");
    mkdirSync(pluginDir, { recursive: true });
    const manifestPath = join(pluginDir, "manifest.json");
    const entryPath = join(pluginDir, "index.mjs");
    writeFileSync(
      manifestPath,
      JSON.stringify(makeManifest({ id: "reload-safe", version: "1.0.0" })),
      "utf8",
    );
    writeFileSync(
      entryPath,
      `
      export function activate(ctx) {
        globalThis.__reloadSafeEvents.push("activate:" + ctx.manifest.version);
        ctx.effect(() => {
          globalThis.__reloadSafeEvents.push("dispose:" + ctx.manifest.version);
        });
      }
      `,
      "utf8",
    );

    globalThis.__reloadSafeEvents = [];
    const pm = new PluginManager({ profile, mode: "headless" });
    try {
      const disc = pm.discover();
      assert.deepEqual(disc.discovered, ["reload-safe"]);
      assert.deepEqual(disc.errors, []);
      const loaded = await pm.loadAll();
      assert.deepEqual(loaded.loaded, ["reload-safe"]);
      assert.equal(pm.getStatus("reload-safe").state, "active");
      assert.deepEqual(globalThis.__reloadSafeEvents, ["activate:1.0.0"]);

      // Malformed JSON must not deactivate the healthy running plugin.
      writeFileSync(manifestPath, "{ broken json", "utf8");
      await assert.rejects(
        () => pm.reloadPlugin("reload-safe"),
        /parse|JSON/i,
      );
      const afterMalformed = pm.getStatus("reload-safe");
      assert.equal(afterMalformed.state, "active");
      assert.match(String(afterMalformed.error), /parse error/i);
      assert.deepEqual(globalThis.__reloadSafeEvents, ["activate:1.0.0"]);

      // Schema-invalid manifest must also leave the running plugin intact.
      writeFileSync(manifestPath, JSON.stringify({ manifestVersion: 99 }), "utf8");
      await assert.rejects(
        () => pm.reloadPlugin("reload-safe"),
        /validation/i,
      );
      const afterInvalid = pm.getStatus("reload-safe");
      assert.equal(afterInvalid.state, "active");
      assert.ok(afterInvalid.error);
      assert.deepEqual(globalThis.__reloadSafeEvents, ["activate:1.0.0"]);

      // Restoring valid manifest reloads cleanly and clears lastError.
      writeFileSync(
        manifestPath,
        JSON.stringify(makeManifest({ id: "reload-safe", version: "1.0.1" })),
        "utf8",
      );
      const reloaded = await pm.reloadPlugin("reload-safe");
      assert.equal(reloaded.state, "active");
      assert.equal(pm.getStatus("reload-safe").error, undefined);
      assert.deepEqual(globalThis.__reloadSafeEvents, [
        "activate:1.0.0",
        "dispose:1.0.0",
        "activate:1.0.1",
      ]);

      await pm.unloadAll();
    } finally {
      delete globalThis.__reloadSafeEvents;
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});

describe("runtime/router & hmr-bridge", () => {
  it("enforces Bearer auth (401/200), serves public routes, blocks traversal, and echoes RFC 6455 WS", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "y7nt-router-"));
    const staticDir = join(tempDir, "public");
    mkdirSync(staticDir, { recursive: true });
    writeFileSync(join(staticDir, "index.html"), "<h1>hello y7nt</h1>", "utf8");
    writeFileSync(join(tempDir, "secret.txt"), "TOP_SECRET", "utf8");
    try {
      symlinkSync(join(tempDir, "secret.txt"), join(staticDir, "link.txt"));
    } catch {
      // Symlink creation may require privileges on some Windows setups.
    }

    const router = new HostRouter({ host: "127.0.0.1", port: 0 });
    const pr = router.createPluginRouter("demo");
    pr.get("/secret", (_req, res) => res.json({ ok: true }));
    pr.get("/health", (_req, res) => res.json({ public: true }), { auth: false });
    pr.static("/", staticDir);
    pr.ws("/echo", (conn) => {
      conn.onMessage((data) => conn.send(`echo:${String(data)}`));
    });

    const info = await router.listen();
    try {
      // Auth route without token -> 401
      const unauth = await fetch(`${info.url}/api/plugins/demo/secret`);
      assert.equal(unauth.status, 401);

      // Auth route with wrong token -> 401
      const wrong = await fetch(`${info.url}/api/plugins/demo/secret`, {
        headers: { Authorization: "Bearer wrong-token" },
      });
      assert.equal(wrong.status, 401);

      // Auth route with valid token -> 200
      const authed = await fetch(`${info.url}/api/plugins/demo/secret`, {
        headers: { Authorization: `Bearer ${info.token}` },
      });
      assert.equal(authed.status, 200);
      assert.deepEqual(await authed.json(), { ok: true });

      // Public route -> 200 without token
      const pub = await fetch(`${info.url}/plugins/demo/api/health`);
      assert.equal(pub.status, 200);
      assert.deepEqual(await pub.json(), { public: true });

      // Static ok
      const page = await fetch(`${info.url}/plugins/demo/page/index.html`);
      assert.equal(page.status, 200);
      assert.match(await page.text(), /hello y7nt/);

      // Traversal blocked (raw socket to preserve literal `../` segments)
      const traversalStatus = await new Promise((resolve, reject) => {
        const req = http.request({
          host: "127.0.0.1",
          port: info.port,
          path: "/plugins/demo/page/../secret.txt",
          method: "GET",
        });
        req.on("response", (res) => {
          res.resume();
          resolve(res.statusCode);
        });
        req.on("error", reject);
        req.end();
      });
      assert.equal(traversalStatus, 403);

      // Encoded traversal blocked (raw HTTP to preserve `%2e%2e` on the wire)
      const encTravStatus = await new Promise((resolve, reject) => {
        const req = http.request({
          host: "127.0.0.1",
          port: info.port,
          path: "/plugins/demo/page/%2e%2e/secret.txt",
          method: "GET",
        });
        req.on("response", (res) => {
          res.resume();
          resolve(res.statusCode);
        });
        req.on("error", reject);
        req.end();
      });
      assert.equal(encTravStatus, 403);

      // Client-normalized traversal via fetch also cannot read outside static root
      const fetchTrav = await fetch(`${info.url}/plugins/demo/page/%2e%2e/secret.txt`);
      assert.ok(fetchTrav.status === 403 || fetchTrav.status === 404);

      // WS unauthenticated upgrade -> 401
      await assert.rejects(
        () => openRawWs({ port: info.port, path: "/ws/plugins/demo/echo" }),
        (err) => err.statusCode === 401,
      );

      // WS authenticated echo + ping/pong
      const ws = await openRawWs({
        port: info.port,
        path: "/ws/plugins/demo/echo",
        headers: { Authorization: `Bearer ${info.token}` },
      });
      ws.sendPing("ping1");
      const pong = await ws.nextFrame();
      assert.equal(pong.opcode, WS_OPCODE.PONG);
      assert.equal(pong.payload.toString("utf8"), "ping1");

      ws.sendText("hello-ws");
      const msg = await ws.nextFrame();
      assert.equal(msg.opcode, WS_OPCODE.TEXT);
      assert.equal(msg.payload.toString("utf8"), "echo:hello-ws");
      ws.close();
    } finally {
      await router.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("authenticates HMR JSON-RPC WS bridge and reloads plugins", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "y7nt-hmr-"));
    const host = createRuntimeHost({
      profile: makeProfile(tempRoot),
      mode: "headless",
      hmr: true,
    });
    let activations = 0;
    host.plugins.registerPlugin(makeManifest({ id: "hot-demo" }), {
      activate: () => {
        activations++;
      },
    });
    await host.plugins.loadAll();
    const started = await host.start();

    try {
      assert.ok(started.hmr);
      assert.equal(started.hmr.host, "127.0.0.1");

      // Unauthenticated HMR upgrade rejected with 401
      await assert.rejects(
        () => openRawWs({ port: started.hmr.port, path: "/hmr" }),
        (err) => err.statusCode === 401,
      );

      const ws = await openRawWs({
        port: started.hmr.port,
        path: "/hmr",
        headers: { Authorization: `Bearer ${started.hmr.token}` },
      });

      ws.sendText(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "plugin.list" }));
      const listResp = JSON.parse((await ws.nextFrame()).payload.toString("utf8"));
      assert.equal(listResp.id, 1);
      assert.equal(listResp.result[0].id, "hot-demo");

      ws.sendText(
        JSON.stringify({ jsonrpc: "2.0", id: 2, method: "plugin.reload", params: { id: "hot-demo" } }),
      );
      // Either broadcast notification or response arrives first
      const f1 = JSON.parse((await ws.nextFrame()).payload.toString("utf8"));
      const f2 = JSON.parse((await ws.nextFrame()).payload.toString("utf8"));
      const reloadResp = [f1, f2].find((m) => m.id === 2);
      assert.ok(reloadResp);
      assert.equal(reloadResp.result.reloaded, "hot-demo");
      assert.equal(activations, 2);

      ws.close();
    } finally {
      await host.stop();
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("supports WS ping/pong/onPong/readyState/bufferedAmount, timingSafeEqual, 413 body limit, and SSE streams", async () => {
    assert.equal(timingSafeEqualToken("secret-token", "secret-token"), true);
    assert.equal(timingSafeEqualToken("secret-token", "short"), false);
    assert.equal(timingSafeEqualToken("secret-token", "secret-tokeN"), false);
    assert.equal(timingSafeEqualToken("", "x"), false);

    const router = new HostRouter({ host: "127.0.0.1", port: 0, maxBodyBytes: 64 });
    const pr = router.createPluginRouter("w4");

    pr.post("/echo-body", (req, res) => {
      res.json({ bytes: req.rawBody?.length ?? 0 });
    });

      let serverConn;
      let resolveServerClosed;
      const serverClosed = new Promise((r) => {
        resolveServerClosed = r;
      });
      const pongPayloads = [];
      let pongErrors = 0;
      pr.ws("/hb", (conn) => {
        serverConn = conn;
        conn.onClose(() => {
          resolveServerClosed();
        });
        assert.equal(conn.readyState, 1);
      assert.equal(typeof conn.bufferedAmount, "number");
      assert.ok(conn.bufferedAmount >= 0);
      conn.onError(() => {
        pongErrors += 1;
      });
      conn.onPong(() => {
        throw new Error("isolated pong listener fault");
      });
      conn.onPong((buf) => {
        pongPayloads.push(Buffer.from(buf).toString("utf8"));
      });
      assert.throws(() => conn.ping("x".repeat(126)), RangeError);
      conn.ping("srv-ping");
      conn.pong("srv-pong");
    });

    let sseClosed = false;
    let activeSse;
    pr.sse("/events", (conn) => {
      activeSse = conn;
      conn.onClose(() => {
        sseClosed = true;
      });
      conn.comment("hello");
      conn.send("msg\r\ninjected", { line: "a\nb" }, "evt-1");
    });

    const info = await router.listen();
    try {
      // 1. Body size limit (413) with declared Content-Length
      const tooBig = await fetch(`${info.url}/api/plugins/w4/echo-body`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${info.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ pad: "a".repeat(200) }),
      });
      assert.equal(tooBig.status, 413);

      // Small body succeeds (200)
      const okBody = await fetch(`${info.url}/api/plugins/w4/echo-body`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${info.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ok: true }),
      });
      assert.equal(okBody.status, 200);

      // 2. Streaming chunked body without Content-Length exceeding maxBodyBytes -> 413
      const chunkedStatus = await new Promise((resolve, reject) => {
        const req = http.request({
          host: "127.0.0.1",
          port: info.port,
          path: "/api/plugins/w4/echo-body",
          method: "POST",
          headers: {
            Authorization: `Bearer ${info.token}`,
            "Content-Type": "application/octet-stream",
            "Transfer-Encoding": "chunked",
          },
        });
        req.on("response", (res) => {
          res.resume();
          resolve(res.statusCode);
        });
        req.on("error", reject);
        req.write(Buffer.alloc(40, 0x41));
        req.write(Buffer.alloc(40, 0x42));
        req.end();
      });
      assert.equal(chunkedStatus, 413);

      // 3. WS ping/pong/onPong/readyState/bufferedAmount
      const ws = await openRawWs({
        port: info.port,
        path: "/ws/plugins/w4/hb",
        headers: { Authorization: `Bearer ${info.token}` },
      });
      const f1 = await ws.nextFrame();
      const f2 = await ws.nextFrame();
      assert.equal(f1.opcode, WS_OPCODE.PING);
      assert.equal(f1.payload.toString("utf8"), "srv-ping");
      assert.equal(f2.opcode, WS_OPCODE.PONG);
      assert.equal(f2.payload.toString("utf8"), "srv-pong");

      ws.socket.write(encodeClientWsFrame("cli-pong", WS_OPCODE.PONG));
      await waitFor(() => pongPayloads.length === 1 && pongErrors === 1, {
        message: "WS pong handler did not fire",
      });
      assert.deepEqual(pongPayloads, ["cli-pong"]);
      assert.equal(pongErrors, 1);

      ws.socket.write(encodeClientWsFrame(Buffer.from([0x03, 0xe8]), WS_OPCODE.CLOSE));
      await Promise.race([
        serverClosed,
        new Promise((_, rej) => setTimeout(() => rej(new Error("WS close timeout")), 1000)),
      ]);
      ws.close();
      assert.equal(serverConn.readyState, 3);

      // 4. SSE auth (401 without token) and streaming (200 with ?token=)
      const sseUnauth = await fetch(`${info.url}/api/plugins/w4/events`);
      assert.equal(sseUnauth.status, 401);

      const sseBody = await new Promise((resolve, reject) => {
        const req = http.request({
          host: "127.0.0.1",
          port: info.port,
          path: `/api/plugins/w4/events?token=${encodeURIComponent(info.token)}`,
          method: "GET",
        });
        req.on("response", (res) => {
          assert.equal(res.statusCode, 200);
          assert.match(String(res.headers["content-type"]), /text\/event-stream/);
          assert.equal(res.headers["x-accel-buffering"], "no");
          let acc = "";
          res.on("data", (chunk) => {
            acc += chunk.toString("utf8");
            if (acc.includes("data: {\"line\":\"a\\nb\"}")) {
              res.destroy();
              resolve(acc);
            }
          });
        });
        req.on("error", reject);
        req.end();
      });
      assert.match(sseBody, /: hello\n\n/);
      assert.match(sseBody, /event: msg injected\n/);
      assert.match(sseBody, /id: evt-1\n/);
      await waitFor(() => sseClosed && activeSse.closed, {
        message: "SSE connection did not close",
      });
      assert.equal(sseClosed, true);
      assert.equal(activeSse.closed, true);
    } finally {
      await router.close();
    }
  });
});

describe("runtime/permission-manager & PluginManager gating", () => {
  it("handles Tier 0 auto-approval, Tier 1/2 atomic grants, reapproval on upgrade, revoke, and hasKernelGrants", () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "y7nt-perm-"));
    try {
      const profile = makeProfile(tempRoot);
      const pm = createPermissionManager(profile);
      assert.equal(pm.getFilePath(), join(profile.configs, "y7nt-permissions.json"));

      // Safe plugin ID guards
      for (const badId of ["../x", "a/b", "a\\b", "id\0", "__proto__", "constructor", "prototype", ""]) {
        assert.throws(() => assertSafePluginId(badId));
        assert.throws(() => pm.grant(badId, ["network:external"], "1.0.0"));
        assert.throws(() => pm.revoke(badId));
        assert.throws(() => pm.getGrant(badId));
      }

      // Tier 0 auto-approved
      const safeManifest = makeManifest({
        id: "safe-one",
        permissions: ["fs:plugin-data", "ipc:observe"],
      });
      const safeEval = pm.evaluate(safeManifest);
      assert.equal(safeEval.tier, "safe");
      assert.equal(safeEval.status, "approved");
      assert.deepEqual(safeEval.required, []);

      // Tier 1 elevated pending until granted
      const elevV1 = makeManifest({
        id: "elev-one",
        version: "1.0.0",
        permissions: ["network:external", "custom:special"],
      });
      const pending1 = pm.evaluate(elevV1);
      assert.equal(pending1.tier, "elevated");
      assert.equal(pending1.status, "pending-approval");
      assert.deepEqual(pending1.missing, ["network:external", "custom:special"]);
      assert.deepEqual(pending1.addedSinceGrant, []);

      // Grant merges & persists atomically (no leftover .tmp-* files)
      pm.grant("elev-one", ["network:external"], "1.0.0");
      pm.grant("elev-one", ["custom:special"], "1.0.0");
      const files = readdirSync(profile.configs);
      assert.deepEqual(files, ["y7nt-permissions.json"]);
      const rawDoc = JSON.parse(readFileSync(pm.getFilePath(), "utf8"));
      assert.equal(rawDoc.schemaVersion, 1);
      assert.deepEqual(rawDoc.grants["elev-one"].granted, ["network:external", "custom:special"]);

      // Reload via fresh PermissionManager instance
      const pm2 = new PermissionManager({ profile });
      assert.equal(pm2.evaluate(elevV1).status, "approved");
      assert.equal(pm2.hasKernelGrants(), false);

      // Upgrade adds a new permission -> pending-reapproval with addedSinceGrant
      const elevV2 = makeManifest({
        id: "elev-one",
        version: "1.1.0",
        permissions: ["network:external", "custom:special", "ipc:transform"],
      });
      const reapp = pm2.evaluate(elevV2);
      assert.equal(reapp.status, "pending-reapproval");
      assert.deepEqual(reapp.missing, ["ipc:transform"]);
      assert.deepEqual(reapp.addedSinceGrant, ["ipc:transform"]);

      // Bot profile without explicit kernel permission requires native:service
      const botManifest = makeManifest({
        id: "bot-one",
        securityProfile: "bot",
        permissions: ["ipc:observe"],
      });
      const botEval = pm2.evaluate(botManifest);
      assert.equal(botEval.tier, "kernel");
      assert.equal(botEval.status, "pending-approval");
      assert.deepEqual(botEval.required, ["native:service"]);

      pm2.grant("bot-one", ["native:service"], "1.0.0");
      assert.equal(pm2.evaluate(botManifest).status, "approved");
      assert.equal(pm2.hasKernelGrants(["elev-one"]), false);
      assert.equal(pm2.hasKernelGrants(["bot-one"]), true);
      assert.equal(pm2.hasKernelGrants(), true);

      // Partial revoke -> pending-reapproval
      const partRev = pm2.revoke("elev-one", ["custom:special"]);
      assert.ok(partRev.revokedAt);
      assert.deepEqual(partRev.granted, ["network:external"]);
      assert.equal(pm2.evaluate(elevV1).status, "pending-reapproval");

      // Full revoke -> pending-approval & hasKernelGrants becomes false
      const fullRev = pm2.revoke("bot-one");
      assert.ok(fullRev.revokedAt);
      assert.deepEqual(fullRev.granted, []);
      assert.equal(pm2.evaluate(botManifest).status, "pending-approval");
      assert.equal(pm2.hasKernelGrants(["bot-one"]), false);
      assert.equal(pm2.hasKernelGrants(), false);

      // Corrupted JSON fails closed
      writeFileSync(pm2.getFilePath(), "{ invalid json", "utf8");
      pm2.reload();
      assert.deepEqual(pm2.listGrants(), {});
      assert.equal(pm2.evaluate(elevV1).status, "pending-approval");
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("blocks unapproved plugins in PluginManager without loading entrypoint and re-locks on reload upgrade", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "y7nt-pm-perm-"));
    const profile = makeProfile(tempRoot);
    const permDir = join(profile.plugins, "gated-plugin");
    mkdirSync(permDir, { recursive: true });
    const manifestPath = join(permDir, "manifest.json");
    const entryPath = join(permDir, "index.mjs");
    writeFileSync(
      manifestPath,
      JSON.stringify(
        makeManifest({
          id: "gated-plugin",
          version: "1.0.0",
          category: "privacy",
          replaces: ["DemoMode"],
          permissions: ["ipc:transform"],
        }),
      ),
      "utf8",
    );
    writeFileSync(
      entryPath,
      `
      export function activate(ctx) {
        globalThis.__gatedActivations.push(ctx.manifest.version);
      }
      `,
      "utf8",
    );

    globalThis.__gatedActivations = [];
    const permManager = new PermissionManager({ profile });
    const pm = new PluginManager({
      profile,
      mode: "headless",
      permissionManager: permManager,
    });

    try {
      pm.registerPlugin(
        makeManifest({
          id: "safe-plugin",
          permissions: ["fs:plugin-data"],
          category: "utility",
        }),
        { activate: () => globalThis.__gatedActivations.push("safe") },
      );
      const disc = pm.discover();
      assert.deepEqual(disc.discovered, ["gated-plugin"]);

      const loaded = await pm.loadAll();
      assert.deepEqual(loaded.loaded, ["safe-plugin"]);
      assert.deepEqual(loaded.failed, []);
      assert.deepEqual(globalThis.__gatedActivations, ["safe"]);

      const blockedSnap = pm.getStatus("gated-plugin");
      assert.equal(blockedSnap.state, "pending-approval");
      assert.equal(blockedSnap.category, "privacy");
      assert.deepEqual(blockedSnap.replaces, ["DemoMode"]);
      assert.equal(blockedSnap.permissionEvaluation.status, "pending-approval");
      assert.ok(
        pm.queryLogs({ scope: "gated-plugin" }).some((l) => /awaiting approval/i.test(l.message)),
      );

      // Grant permission -> loadPlugin succeeds
      permManager.grant("gated-plugin", ["ipc:transform"], "1.0.0");
      await pm.loadPlugin("gated-plugin");
      assert.equal(pm.getStatus("gated-plugin").state, "active");
      assert.deepEqual(globalThis.__gatedActivations, ["safe", "1.0.0"]);

      // Upgrade adds a new permission -> reloadPlugin stops and sets pending-reapproval
      writeFileSync(
        manifestPath,
        JSON.stringify(
          makeManifest({
            id: "gated-plugin",
            version: "1.1.0",
            category: "privacy",
            replaces: ["DemoMode"],
            permissions: ["ipc:transform", "native:read"],
          }),
        ),
        "utf8",
      );
      const reloadRes = await pm.reloadPlugin("gated-plugin");
      assert.equal(reloadRes.state, "pending-reapproval");
      assert.deepEqual(globalThis.__gatedActivations, ["safe", "1.0.0"]);
      const reappSnap = pm.getStatus("gated-plugin");
      assert.equal(reappSnap.state, "pending-reapproval");
      assert.deepEqual(reappSnap.permissionEvaluation.addedSinceGrant, ["native:read"]);

      await pm.unloadAll();
    } finally {
      delete globalThis.__gatedActivations;
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("notifyConfigChange updates in-memory config and fires ctx.config.onChange, and reloadPlugin respects disabled state", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "y7nt-cfg-sync-"));
    try {
      const profile = makeProfile(tempRoot);
      const pluginDir = join(profile.plugins, "cfg-sync");
      mkdirSync(pluginDir, { recursive: true });
      writeFileSync(
        join(pluginDir, "manifest.json"),
        JSON.stringify({
          manifestVersion: 2,
          id: "cfg-sync",
          name: "Config Sync",
          version: "1.0.0",
          engines: { y7nt: ">=0.1.0" },
          mode: ["gui"],
          platforms: ["win32", "linux", "darwin"],
          entry: { main: "./main.cjs" },
          configSchema: { greeting: { type: "string", default: "hi" } },
        }),
      );
      writeFileSync(
        join(pluginDir, "main.cjs"),
        `module.exports = {
          activate(ctx) {
            globalThis.__cfgSyncEvents = [];
            globalThis.__cfgSyncGet = () => ctx.config.get();
            ctx.config.onChange((next, prev) => globalThis.__cfgSyncEvents.push({ next, prev }));
          }
        };`,
      );
      const pm = new PluginManager({ profile, mode: "gui" });
      pm.discover();
      await pm.loadAll();
      assert.equal(pm.notifyConfigChange("cfg-sync", { greeting: "hello" }), true);
      assert.equal(globalThis.__cfgSyncGet().greeting, "hello");
      assert.equal(globalThis.__cfgSyncEvents.length, 1);
      assert.equal(globalThis.__cfgSyncEvents[0].prev.greeting, "hi");
      assert.equal(globalThis.__cfgSyncEvents[0].next.greeting, "hello");

      await pm.disablePlugin("cfg-sync");
      const reloadRes = await pm.reloadPlugin("cfg-sync");
      assert.equal(reloadRes.state, "disabled");
      assert.equal(pm.getStatus("cfg-sync").state, "disabled");
      await pm.unloadAll();
    } finally {
      delete globalThis.__cfgSyncEvents;
      delete globalThis.__cfgSyncGet;
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});

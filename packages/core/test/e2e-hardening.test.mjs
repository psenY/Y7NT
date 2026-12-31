import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import zlib from "node:zlib";
import { build as esbuildBuild } from "esbuild";

import {
  DAEMON_FRAME_HEADER_SIZE,
  DAEMON_STATE_FILENAME,
  FRAME_BINARY,
  FRAME_JSON,
} from "@y7nt/sdk";

import {
  WS_OPCODE,
  WsFrameDecoder,
  auditPreloadSource,
  computeWebSocketAccept,
  createDaemonBridge,
  createIpcBus,
  createRuntimeHost,
  serializeSettingsUiSource,
} from "../dist/index.mjs";

import {
  createLocalProtocolHandler,
  discoverLiteLoaderPlugins,
  parseManifestV4,
  pathToLocalProtocolUrl,
  resolveLocalProtocolUrl,
} from "../../compat-liteloader-v4/dist/index.mjs";

import {
  createY7NTDaemon,
  encodeJsonFrame,
  readDaemonState,
} from "../../daemon/dist/index.mjs";

const compatIpcSourcePath = fileURLToPath(
  new URL("../src/launcher/compat-ipc.ts", import.meta.url),
);
const compatLoaderSourcePath = fileURLToPath(
  new URL("../src/launcher/compat-loader.ts", import.meta.url),
);
const perfProfilerSourcePath = fileURLToPath(
  new URL("../src/runtime/perf-profiler.ts", import.meta.url),
);
const preloadBundleSourcePath = fileURLToPath(
  new URL("../src/launcher/preload-bundle.ts", import.meta.url),
);

let bundleTempDir;
let createLiveIpcInterceptor;
let createPerfProfiler;
let buildLivePreloadBundleCode;
let discoverCompatPlugins;
let installCompatLoaderBridge;
let isSafePluginSlug;

before(async () => {
  bundleTempDir = mkdtempSync(join(tmpdir(), "y7nt-e2e-bundles-"));
  const compatIpcOut = join(bundleTempDir, "compat-ipc.mjs");
  const compatLoaderOut = join(bundleTempDir, "compat-loader.mjs");
  const profilerOut = join(bundleTempDir, "perf-profiler.mjs");
  const preloadOut = join(bundleTempDir, "preload-bundle.mjs");
  await Promise.all([
    esbuildBuild({
      entryPoints: [compatIpcSourcePath],
      outfile: compatIpcOut,
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      logLevel: "silent",
    }),
    esbuildBuild({
      entryPoints: [compatLoaderSourcePath],
      outfile: compatLoaderOut,
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      logLevel: "silent",
    }),
    esbuildBuild({
      entryPoints: [perfProfilerSourcePath],
      outfile: profilerOut,
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      logLevel: "silent",
    }),
    esbuildBuild({
      entryPoints: [preloadBundleSourcePath],
      outfile: preloadOut,
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      logLevel: "silent",
    }),
  ]);
  ({ createLiveIpcInterceptor } = await import(pathToFileURL(compatIpcOut).href));
  ({
    discoverCompatPlugins,
    installCompatLoaderBridge,
    isSafePluginSlug,
  } = await import(pathToFileURL(compatLoaderOut).href));
  ({ createPerfProfiler } = await import(pathToFileURL(profilerOut).href));
  ({ buildLivePreloadBundleCode } = await import(pathToFileURL(preloadOut).href));
});

after(() => {
  if (bundleTempDir) {
    rmSync(bundleTempDir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makePipePath(label) {
  const rand = randomBytes(6).toString("hex");
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\y7nt-e2e-${label}-${process.pid}-${rand}`;
  }
  return join(tmpdir(), `y7nt-e2e-${label}-${process.pid}-${rand}.sock`);
}

function makeProfileDirs(root) {
  const profile = {
    root,
    configs: join(root, "configs"),
    plugins: join(root, "plugins"),
    data: join(root, "data"),
    logs: join(root, "logs"),
    cache: join(root, "cache"),
    accounts: join(root, "accounts"),
  };
  for (const dir of Object.values(profile)) {
    mkdirSync(dir, { recursive: true });
  }
  return profile;
}

/**
 * Pure-Node stored (uncompressed) ZIP writer using built-in `zlib.crc32` (Node 22+).
 * Zero subprocesses, 100% deterministic and cross-platform (Win32 + POSIX).
 */
function buildStoredZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const dataBuf = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(entry.content ?? "", "utf8");
    const crc = entry.isDir ? 0 : (zlib.crc32(dataBuf) >>> 0);
    const size = entry.isDir ? 0 : dataBuf.length;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 flag
    lfh.writeUInt16LE(0, 8); // store method
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(size, 18);
    lfh.writeUInt32LE(size, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf);
    if (!entry.isDir && dataBuf.length > 0) localParts.push(dataBuf);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(0x0314, 4); // made by Unix / 2.0
    cdh.writeUInt16LE(20, 6); // version needed
    cdh.writeUInt16LE(0x0800, 8); // UTF-8 flag
    cdh.writeUInt16LE(0, 10); // store method
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(size, 20);
    cdh.writeUInt32LE(size, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    // Unix dir mode (0o040755) vs regular file (0o100644)
    cdh.writeUInt32LE(((entry.isDir ? 0o040755 : 0o100644) << 16) >>> 0, 38);
    cdh.writeUInt32LE(offset, 42);

    centralParts.push(cdh, nameBuf);
    offset += 30 + nameBuf.length + (entry.isDir ? 0 : dataBuf.length);
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function createFastMockWebContents(id = 1) {
  let sentCount = 0;
  return {
    id,
    get sentCount() {
      return sentCount;
    },
    send() {
      sentCount += 1;
    },
    emit() {
      return true;
    },
  };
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
        sendPing(data = "e2e") {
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
            timer.unref?.();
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
        const err = new Error(`Unexpected HTTP status ${res.statusCode}: ${body}`);
        err.statusCode = res.statusCode;
        reject(err);
      });
    });

    req.on("error", reject);
    req.end();
  });
}

async function waitFor(predicate, timeoutMs = 1500, intervalMs = 15) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return predicate();
}

function createMockElectronIpc() {
  const handlers = new Map();
  return {
    handlers,
    electron: {
      ipcMain: {
        handle: (ch, fn) => handlers.set(ch, fn),
        removeHandler: (ch) => handlers.delete(ch),
        on() {},
        removeListener() {},
      },
      shell: {
        openExternal: async () => {},
        openPath: async () => "",
      },
    },
  };
}

// ===========================================================================
// 1. Fault-isolated crashing plugin + slow-plugin auto-throttling & recovery
// ===========================================================================

describe("e2e-hardening/fault-isolation-and-throttling", () => {
  it("isolates a crashing plugin in Layer 3 PluginManager while healthy sibling routes stay 200 OK", async () => {
    const profileDir = makeTempDir("y7nt-e2e-fault-");
    const runtime = createRuntimeHost({
      profileOverride: profileDir,
      mode: "headless",
      autoLoadPlugins: false,
      router: { host: "127.0.0.1", port: 0 },
    });

    try {
      const baseManifest = {
        manifestVersion: 2,
        engines: { y7nt: ">=0.1.0" },
        mode: ["headless", "gui"],
        platforms: ["win32", "linux", "darwin"],
        entry: { main: "./index.mjs" },
      };

      runtime.plugins.registerPlugin(
        { ...baseManifest, id: "crash-on-activate", name: "Crash Activate", version: "1.0.0" },
        {
          activate() {
            throw new Error("boom-during-activate");
          },
        },
      );

      let healthyHits = 0;
      runtime.plugins.registerPlugin(
        { ...baseManifest, id: "healthy-sibling", name: "Healthy Sibling", version: "1.0.0" },
        {
          activate(ctx) {
            ctx.effect(
              ctx.router.get("/ping", (_req, res) => {
                healthyHits += 1;
                res.json({ ok: true, hits: healthyHits });
              }),
            );
          },
        },
      );

      const started = await runtime.start();
      const loaded = await runtime.plugins.loadAll();

      assert.ok(loaded.loaded.includes("healthy-sibling"));
      assert.ok(loaded.failed.includes("crash-on-activate"));
      assert.equal(runtime.plugins.getStatus("crash-on-activate")?.state, "error");
      assert.equal(runtime.plugins.getStatus("healthy-sibling")?.state, "active");

      const res = await fetch(`${started.router.url}/api/plugins/healthy-sibling/ping`, {
        headers: { Authorization: `Bearer ${started.router.token}` },
      });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true, hits: 1 });
    } finally {
      await runtime.stop();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("isolates throwing IPC callbacks, auto-throttles slow plugin, keeps healthy sibling unaffected, and recovers after cooldown", () => {
    let clock = 1_000;
    const profiler = createPerfProfiler({
      slowThresholdMs: 10,
      consecutiveSlowLimit: 3,
      cooldownMs: 5_000,
      enableEventLoopMonitor: false,
      now: () => clock,
    });
    const bus = createIpcBus({ auditPassThrough: false });
    const caughtErrors = [];

    const interceptor = createLiveIpcInterceptor(
      bus,
      (err, context) => {
        caughtErrors.push({ message: err instanceof Error ? err.message : String(err), context });
      },
      {
        onCallbackTiming(pluginId, _durationMs, channel) {
          // Inject deterministic timing for slow-plugin so test is never CPU-speed dependent
          const simulatedMs = pluginId === "slow-plugin" && clock < 6_000 ? 42 : 0.2;
          profiler.recordPluginTiming(pluginId, simulatedMs, channel);
        },
        shouldSkipPlugin(pluginId) {
          return profiler.shouldSkipPlugin(pluginId);
        },
      },
    );

    const wc = createFastMockWebContents(42);
    bus.attachWebContents(wc);

    let crashCalls = 0;
    let slowCalls = 0;
    let healthyCalls = 0;

    const offCrash = interceptor.interceptIpcSendEvents(
      "cmd/chaos",
      () => {
        crashCalls += 1;
        throw new Error("sync-plugin-crash");
      },
      { pluginId: "crash-plugin", priority: 30 },
    );
    const offSlow = interceptor.interceptIpcSendEvents(
      "cmd/chaos",
      () => {
        slowCalls += 1;
        return { action: "pass" };
      },
      { pluginId: "slow-plugin", priority: 20 },
    );
    const offHealthy = interceptor.interceptIpcSendEvents(
      "cmd/chaos",
      () => {
        healthyCalls += 1;
        return { action: "pass" };
      },
      { pluginId: "healthy-plugin", priority: 10 },
    );

    try {
      // 3 packets trip slow-plugin circuit breaker while crash-plugin throws every time
      for (let i = 0; i < 3; i++) {
        wc.send("IPC_DOWN_2", {}, { cmdName: "cmd/chaos", seq: i });
      }
      assert.equal(crashCalls, 3);
      assert.equal(caughtErrors.length, 3);
      assert.ok(caughtErrors.every((e) => e.message.includes("sync-plugin-crash")));
      assert.equal(slowCalls, 3);
      assert.equal(healthyCalls, 3);

      const trippedSnap = profiler.getSnapshot();
      const slowStat = trippedSnap.plugins.find((p) => p.pluginId === "slow-plugin");
      assert.ok(slowStat);
      assert.equal(slowStat.throttled, true);
      assert.equal(slowStat.status, "已熔断");
      assert.equal(slowStat.slowCalls, 3);
      assert.equal(profiler.shouldSkipPlugin("slow-plugin"), true);

      // Next 2 packets must skip slow-plugin while healthy-plugin keeps executing
      wc.send("IPC_DOWN_2", {}, { cmdName: "cmd/chaos", seq: 3 });
      wc.send("IPC_DOWN_2", {}, { cmdName: "cmd/chaos", seq: 4 });
      assert.equal(slowCalls, 3, "throttled slow-plugin must be skipped");
      assert.equal(healthyCalls, 5, "healthy sibling must stay unaffected");
      assert.equal(wc.sentCount, 5);

      // Advance clock past cooldown -> automatic recovery
      clock += 5_001;
      assert.equal(profiler.shouldSkipPlugin("slow-plugin"), false);
      wc.send("IPC_DOWN_2", {}, { cmdName: "cmd/chaos", seq: 5 });
      assert.equal(slowCalls, 4, "recovered slow-plugin must resume execution");
      assert.equal(healthyCalls, 6);

      const recoveredSnap = profiler.getSnapshot();
      const recoveredSlow = recoveredSnap.plugins.find((p) => p.pluginId === "slow-plugin");
      assert.ok(recoveredSlow);
      assert.equal(recoveredSlow.throttled, false);
      assert.equal(recoveredSlow.consecutiveSlowCalls, 0);
      assert.equal(recoveredSlow.status, "偶发慢调用");
    } finally {
      offCrash();
      offSlow();
      offHealthy();
      interceptor.dispose();
      profiler.dispose();
    }
  });
});

// ===========================================================================
// 2. local:// protocol fuzz & security matrix (win32 & linux simulated)
// ===========================================================================

describe("e2e-hardening/local-protocol-security-fuzz", () => {
  for (const simPlatform of ["win32", "linux"]) {
    it(`blocks traversal/fuzz vectors on simulated platform=${simPlatform}`, async () => {
      const rootDir = simPlatform === "win32" ? "C:\\y7nt\\root" : "/y7nt/root";
      const profileDir = simPlatform === "win32" ? "C:\\y7nt\\profile" : "/y7nt/profile";

      const handler = createLocalProtocolHandler({
        allowedRoots: [rootDir, profileDir],
        rootDir,
        profileDir,
        platform: simPlatform,
      });

      const fuzzUrls = [
        // Encoded slash (%2f / %2F)
        "local://root/%2e%2e%2fsecret.txt",
        "local://root/sub%2f..%2f..%2fsecret.txt",
        "local://root/..%2Fsecret.txt",
        // Encoded backslash (%5c / %5C)
        "local://root/..%5csecret.txt",
        "local://root/sub%5C..%5C..%5Csecret.txt",
        // Null byte (%00)
        "local://root/ok.png%00.txt",
        "local://root/sub%00/ok.png",
        "local://profile/data.json%00",
        // Raw ..
        "local://root/../secret.txt",
        "local://profile/../../etc/passwd",
        "local://root/a/b/../../../secret.txt",
        // Unauthorized remote / UNC host
        "local://evil.example/secret.txt",
        "local://127.0.0.1/secret.txt",
      ];

      for (const url of fuzzUrls) {
        const res = await handler({ url });
        assert.ok(
          res.status === 403 || res.status === 400,
          `[${simPlatform}] expected 403/400 for ${url}, got ${res.status}`,
        );
      }

      // Double-encoding must never leak outside root (403 or 404, never 200 or 500)
      const doubleEncUrls = [
        "local://root/%252e%252e%252fsecret.txt",
        "local://root/%2e%2e%252fsecret.txt",
        "local://profile/%252e%252e%255csecret.txt",
      ];
      for (const url of doubleEncUrls) {
        const res = await handler({ url });
        assert.ok(
          res.status === 400 || res.status === 403 || res.status === 404,
          `[${simPlatform}] expected 400/403/404 for double-encoded ${url}, got ${res.status}`,
        );
      }

      // Malformed percent-encoding must return 400 (never 500)
      const badPct = await handler({ url: "local://root/%ZZ/file.txt" });
      assert.equal(badPct.status, 400);

      // Prefix-sibling escape (/y7nt/root2 vs /y7nt/root) must throw FORBIDDEN
      const siblingUrl =
        simPlatform === "win32"
          ? "local:///C:/y7nt/root2/secret.txt"
          : "local:///y7nt/root2/secret.txt";
      assert.throws(
        () =>
          resolveLocalProtocolUrl(siblingUrl, {
            allowedRoots: [rootDir],
            platform: simPlatform,
          }),
        (err) => err && err.statusCode === 403,
      );

      // Absolute drive/root containment with encoded separator
      const absEncoded =
        simPlatform === "win32"
          ? "local:///C:/y7nt/root/%2e%2e%5csecret.txt"
          : "local:///y7nt/root/%2e%2e%2fsecret.txt";
      assert.throws(
        () =>
          resolveLocalProtocolUrl(absEncoded, {
            allowedRoots: [rootDir],
            platform: simPlatform,
          }),
        (err) => err && err.statusCode === 403,
      );
    });
  }

  it("handles Unicode/spaces/# filenames, directories (403/404), HEAD, Range 206/416, and .wasm/.opus/.otf MIME types", async () => {
    const rootDir = makeTempDir("y7nt-e2e-local-");
    try {
      const subDir = join(rootDir, "subdir");
      mkdirSync(subDir, { recursive: true });

      const trickyName = "插件 资源 #1 (中文).txt";
      const trickyPath = join(rootDir, trickyName);
      writeFileSync(trickyPath, "0123456789ABCDEF", "utf8");

      writeFileSync(join(rootDir, "mod.wasm"), Buffer.from([0x00, 0x61, 0x73, 0x6d]));
      writeFileSync(join(rootDir, "voice.opus"), Buffer.from("OggS"));
      writeFileSync(join(rootDir, "font.otf"), Buffer.from("OTTO"));

      const handler = createLocalProtocolHandler({
        allowedRoots: [rootDir],
        rootDir,
      });

      // Unicode / spaces / '#' round-trip
      const trickyUrl = pathToLocalProtocolUrl(trickyPath);
      const okRes = await handler(new Request(trickyUrl));
      assert.equal(okRes.status, 200);
      assert.equal(await okRes.text(), "0123456789ABCDEF");

      // Directory request -> 403/404, NOT 500
      for (const dirUrl of ["local://root/subdir", "local://root/subdir/"]) {
        const dirRes = await handler(new Request(dirUrl));
        assert.ok(
          dirRes.status === 403 || dirRes.status === 404,
          `expected 403/404 for directory ${dirUrl}, got ${dirRes.status}`,
        );
      }

      // HEAD method
      const headRes = await handler(new Request(trickyUrl, { method: "HEAD" }));
      assert.equal(headRes.status, 200);
      assert.equal(headRes.headers.get("content-length"), "16");
      assert.equal(headRes.headers.get("accept-ranges"), "bytes");
      assert.equal((await headRes.arrayBuffer()).byteLength, 0);

      // Range: bytes=0-3 -> 206
      const rangeRes = await handler(
        new Request(trickyUrl, { headers: { Range: "bytes=0-3" } }),
      );
      assert.equal(rangeRes.status, 206);
      assert.equal(rangeRes.headers.get("content-range"), "bytes 0-3/16");
      assert.equal(rangeRes.headers.get("content-length"), "4");
      assert.equal(await rangeRes.text(), "0123");

      // HEAD + Range -> 206 with empty body
      const headRangeRes = await handler(
        new Request(trickyUrl, { method: "HEAD", headers: { Range: "bytes=0-3" } }),
      );
      assert.equal(headRangeRes.status, 206);
      assert.equal(headRangeRes.headers.get("content-range"), "bytes 0-3/16");
      assert.equal((await headRangeRes.arrayBuffer()).byteLength, 0);

      // Out-of-range -> 416
      for (const badRange of ["bytes=999-1000", "bytes=10-2", "bytes=-"]) {
        const r416 = await handler(
          new Request(trickyUrl, { headers: { Range: badRange } }),
        );
        assert.equal(r416.status, 416, `expected 416 for ${badRange}`);
        assert.equal(r416.headers.get("content-range"), "bytes */16");
      }

      // MIME types: .wasm, .opus, .otf
      const mimeCases = [
        ["local://root/mod.wasm", "application/wasm"],
        ["local://root/voice.opus", "audio/opus"],
        ["local://root/font.otf", "font/otf"],
      ];
      for (const [url, expectedMime] of mimeCases) {
        const res = await handler(new Request(url));
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("content-type"), expectedMime);
      }
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
    }
  });
});

// ===========================================================================
// 3. Full plugin lifecycle via compat-loader in an isolated temp profile
// ===========================================================================

describe("e2e-hardening/compat-plugin-lifecycle", () => {
  it("rejects traversal slugs, atomically installs nested folder/zip, cleans stale files on upgrade, toggles disable/enable, and evicts config cache on deleteData=true", async () => {
    const root = makeTempDir("y7nt-e2e-life-");
    const sourcesDir = makeTempDir("y7nt-e2e-src-");
    const prevLiteLoader = globalThis.LiteLoader;
    const cleanups = [];
    const runCleanups = () => {
      while (cleanups.length > 0) cleanups.pop()();
    };

    try {
      const profile = makeProfileDirs(root);
      const llConfigPath = join(profile.data, "LiteLoader", "config.json");
      const bootLogPath = join(profile.logs, "y7nt-boot.log");

      // 1. Slug traversal rejection
      for (const badSlug of [
        "",
        ".",
        "..",
        "../evil",
        "a/b",
        "a\\b",
        "foo\0bar",
        "x".repeat(129),
      ]) {
        assert.equal(isSafePluginSlug(badSlug), false, `must reject slug: ${JSON.stringify(badSlug)}`);
      }
      assert.equal(isSafePluginSlug("demo-life"), true);

      const badPluginDir = join(sourcesDir, "bad-plugin");
      mkdirSync(badPluginDir, { recursive: true });
      writeFileSync(
        join(badPluginDir, "manifest.json"),
        JSON.stringify({
          manifest_version: 4,
          type: "extension",
          name: "Bad Slug",
          slug: "../escape",
          version: "1.0.0",
          platform: ["win32", "linux", "darwin"],
        }),
        "utf8",
      );

      // 2. Zip-Slip archive must be rejected
      const zipSlipPath = join(sourcesDir, "slip.zip");
      writeFileSync(
        zipSlipPath,
        buildStoredZipBuffer([
          {
            name: "manifest.json",
            content: JSON.stringify({
              manifest_version: 4,
              type: "extension",
              name: "Slip",
              slug: "slip-plugin",
              version: "1.0.0",
              platform: ["win32", "linux", "darwin"],
            }),
          },
          { name: "../escaped.txt", content: "pwned" },
        ]),
      );

      // 3. v1 folder plugin (includes stale-v1.js to verify cleanup on upgrade)
      const v1Dir = join(sourcesDir, "demo-life-v1");
      mkdirSync(v1Dir, { recursive: true });
      writeFileSync(
        join(v1Dir, "manifest.json"),
        JSON.stringify({
          manifest_version: 4,
          type: "extension",
          name: "Demo Life",
          slug: "demo-life",
          version: "1.0.0",
          platform: ["win32", "linux", "darwin"],
          injects: { main: "./index.js" },
        }),
        "utf8",
      );
      writeFileSync(join(v1Dir, "index.js"), "module.exports = { v: 1 };\n", "utf8");
      writeFileSync(join(v1Dir, "stale-v1.js"), "// should vanish on v2 upgrade\n", "utf8");

      // 4. v2 nested ZIP (level-2 unwrap: repo-v2/dist/manifest.json + __MACOSX noise)
      const v2ZipPath = join(sourcesDir, "demo-life-v2.zip");
      writeFileSync(
        v2ZipPath,
        buildStoredZipBuffer([
          { name: "__MACOSX/", isDir: true },
          { name: "__MACOSX/._manifest.json", content: "noise" },
          { name: "repo-v2/", isDir: true },
          { name: "repo-v2/dist/", isDir: true },
          {
            name: "repo-v2/dist/manifest.json",
            content: JSON.stringify({
              manifest_version: 4,
              type: "extension",
              name: "Demo Life",
              slug: "demo-life",
              version: "2.0.0",
              platform: ["win32", "linux", "darwin"],
              injects: { main: "./index.js" },
            }),
          },
          { name: "repo-v2/dist/index.js", content: "module.exports = { v: 2 };\n" },
          { name: "repo-v2/dist/v2-only.js", content: "// fresh v2 file\n" },
        ]),
      );

      const compatMod = { discoverLiteLoaderPlugins, parseManifestV4, createLocalProtocolHandler };
      const mockIpc = createMockElectronIpc();
      const fakeRuntimeState = {
        getFlags: () => ({ wrapperLoaded: false, engineAttached: false, sessionAttached: false, wrapperHooked: false }),
        getSnapshot: () => undefined,
        refresh: () => {},
      };

      const makeBridge = (discoveryPlugins, liteLoaderData) =>
        installCompatLoaderBridge({
          profile,
          bootLogPath,
          llConfigPath,
          discoveryPlugins,
          liteLoaderData,
          mode: "gui",
          qqVersion: "9.9.33-51728",
          rawElectron: mockIpc.electron,
          runtimeState: fakeRuntimeState,
          getRouterToken: () => "",
          getMilkyStatus: () => ({ loaded: false, version: "1.3.0", actionsCount: 0 }),
          addCleanup: (fn) => cleanups.push(fn),
          parseManifestV4,
        });

      const emptyDiscovery = discoverCompatPlugins({
        compatMod,
        profileRoot: profile.root,
        pluginsDir: profile.plugins,
        dataDir: profile.data,
        liteLoaderRoot: profile.root,
        qqVersion: "9.9.33-51728",
        logBoot: () => {},
      });
      const bridge1 = makeBridge(emptyDiscovery.discovery.plugins, emptyDiscovery.liteLoaderData);

      // Traversal slug rejected
      const badRes = bridge1.installPluginFromFile(badPluginDir);
      assert.equal(badRes.ok, false);
      assert.equal(existsSync(join(root, "escape")), false);

      // Zip-Slip rejected
      const slipRes = bridge1.installPluginFromFile(zipSlipPath);
      assert.equal(slipRes.ok, false);
      assert.equal(existsSync(join(profile.plugins, "slip-plugin")), false);

      // Atomic install v1 from folder
      const instV1 = bridge1.installPluginFromFile(v1Dir);
      assert.equal(instV1.ok, true);
      assert.equal(instV1.slug, "demo-life");
      assert.equal(instV1.version, "1.0.0");
      assert.equal(existsSync(join(profile.plugins, "demo-life", "stale-v1.js")), true);

      // Atomic upgrade v2 from nested .zip -> stale-v1.js removed, no leftover staging/backup dirs
      const instV2 = bridge1.installPluginFromFile(v2ZipPath);
      assert.equal(instV2.ok, true);
      assert.equal(instV2.version, "2.0.0");
      assert.equal(existsSync(join(profile.plugins, "demo-life", "v2-only.js")), true);
      assert.equal(existsSync(join(profile.plugins, "demo-life", "stale-v1.js")), false);
      assert.deepEqual(
        readdirSync(profile.plugins).filter((n) => n.includes(".staging-") || n.includes(".backup-")),
        [],
        "atomic upgrade must leave zero .staging- or .backup- directories",
      );
      const pluginEntriesAfterUpgrade = readFileSync(
        join(profile.plugins, "demo-life", "manifest.json"),
        "utf8",
      );
      assert.equal(JSON.parse(pluginEntriesAfterUpgrade).version, "2.0.0");

      // Re-discover installed v2 plugin
      runCleanups();
      const discV2 = discoverCompatPlugins({
        compatMod,
        profileRoot: profile.root,
        pluginsDir: profile.plugins,
        dataDir: profile.data,
        liteLoaderRoot: profile.root,
        qqVersion: "9.9.33-51728",
        logBoot: () => {},
      });
      assert.ok(discV2.discovery.plugins.some((p) => p.manifest.slug === "demo-life" && p.manifest.version === "2.0.0"));

      // Mount bridge with discovered plugin
      makeBridge(discV2.discovery.plugins, discV2.liteLoaderData);

      // Disable via settings IPC -> verify disabled_plugins persisted
      const toggle = mockIpc.handlers.get("y7nt:settings:togglePlugin");
      const disRes = await toggle({}, "demo-life", false);
      assert.equal(disRes.ok, true);
      const discDisabled = discoverCompatPlugins({
        compatMod,
        profileRoot: profile.root,
        pluginsDir: profile.plugins,
        dataDir: profile.data,
        liteLoaderRoot: profile.root,
        qqVersion: "9.9.33-51728",
        logBoot: () => {},
      });
      assert.equal(discDisabled.discovery.plugins.find((p) => p.manifest.slug === "demo-life")?.disabled, true);

      // Re-enable using LLQQNT polarity: api.plugin.disable(slug, true) enables!
      globalThis.LiteLoader.api.plugin.disable("demo-life", true);
      const discEnabled = discoverCompatPlugins({
        compatMod,
        profileRoot: profile.root,
        pluginsDir: profile.plugins,
        dataDir: profile.data,
        liteLoaderRoot: profile.root,
        qqVersion: "9.9.33-51728",
        logBoot: () => {},
      });
      assert.equal(discEnabled.discovery.plugins.find((p) => p.manifest.slug === "demo-life")?.disabled, false);

      // Populate plugin config.json in cache (dirty, pending async flush)
      const dataCfgPath = join(profile.data, "demo-life", "config.json");
      mkdirSync(join(profile.data, "demo-life"), { recursive: true });
      writeFileSync(dataCfgPath, JSON.stringify({ initial: true }), "utf8");
      assert.equal(globalThis.LiteLoader.api.config.get("demo-life").initial, true);
      globalThis.LiteLoader.api.config.set("demo-life", { mutatedAfterRead: true });

      // Delete immediately with deleteData: true ([true, true], now=true)
      const delOk = globalThis.LiteLoader.api.plugin.delete("demo-life", [true, true], true);
      assert.equal(delOk, true);
      assert.equal(existsSync(join(profile.plugins, "demo-life")), false);
      assert.equal(existsSync(dataCfgPath), false);

      // Flush cleanup must NOT resurrect deleted config.json from in-memory cache!
      runCleanups();
      assert.equal(
        existsSync(dataCfgPath),
        false,
        "config cache eviction must prevent flushConfigsSync from resurrecting deleted config.json",
      );
    } finally {
      runCleanups();
      if (prevLiteLoader === undefined) delete globalThis.LiteLoader;
      else globalThis.LiteLoader = prevLiteLoader;
      rmSync(root, { recursive: true, force: true });
      rmSync(sourcesDir, { recursive: true, force: true });
    }
  });
});

// ===========================================================================
// 4. Multi-QQ daemon Named-Pipe/UDS + daemon-bridge + Milky HTTP/WS roundtrip
// ===========================================================================

describe("e2e-hardening/daemon-bridge-milky-roundtrip", () => {
  it("connects multi-QQ bridges, serves Milky HTTP/WS, evicts duplicate instanceId preserving primary, fails soft on oversized frames, and cleans up on shutdown", async () => {
    const profile = makeTempDir("y7nt-e2e-daemon-");
    const pipePath = makePipePath("milky");
    const logs = [];
    const daemon = createY7NTDaemon({
      profileRoot: profile,
      pipePath,
      standalone: true,
      enableMilky: true,
      maxFrameBytes: 64 * 1024,
      heartbeatIntervalMs: 60,
      heartbeatTimeoutMs: 600,
      onLog: (lvl, msg) => logs.push(`${lvl}:${msg}`),
    });

    let b1;
    let b1Dup;
    let b2;
    let ws;
    let rawAttacker;
    let started;

    try {
      started = await daemon.start();
      assert.equal(daemon.running, true);
      assert.ok(existsSync(daemon.endpoint.statePath));
      const state = readDaemonState(daemon.endpoint.statePath);
      assert.equal(state?.pipePath, pipePath);

      const makeMockNative = (uin, uid, label) => ({
        currentAccount: { uin, uid },
        isLoggedIn: () => true,
        listServices: () => ["MsgService"],
        getService: (name) => ({
          name,
          raw: {},
          call: (method, args) => ({ label, service: name, method, args }),
        }),
      });

      b1 = createDaemonBridge({
        profileRoot: profile,
        instanceId: "qq-e2e-1",
        native: makeMockNative("111111", "u_111111", "b1"),
        maxFrameBytes: 64 * 1024,
        autoReconnect: false,
      });
      b2 = createDaemonBridge({
        profileRoot: profile,
        instanceId: "qq-e2e-2",
        native: makeMockNative("222222", "u_222222", "b2"),
        maxFrameBytes: 64 * 1024,
        autoReconnect: false,
      });

      const [c1, c2] = await Promise.all([b1.connect(), b2.connect()]);
      assert.equal(c1.connected, true);
      assert.equal(c2.connected, true);
      assert.ok(await waitFor(() => daemon.listInstances().length === 2));

      // Bridge receives direct RPC from daemon
      const info1 = await daemon.invokeBridge("native.getLoginInfo", {}, { targetInstanceId: "qq-e2e-1" });
      assert.equal(info1.result.uin, "111111");

      // Milky HTTP roundtrip: 401 unauthenticated, 200 authenticated
      const routerPort = started.router.port;
      const unauth = await fetch(`${started.router.url}/api/plugins/bot-milky/api/get_login_info`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(unauth.status, 401);

      const loginResp = await fetch(`${started.router.url}/api/plugins/bot-milky/api/get_login_info`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Authorization: `Bearer ${started.router.token}`,
        },
        body: "{}",
      });
      assert.equal(loginResp.status, 200);
      const loginJson = await loginResp.json();
      assert.equal(loginJson.status, "ok");
      assert.equal(loginJson.data.uin, 111111);

      // Milky WebSocket smoke roundtrip (101 upgrade + ping/pong)
      ws = await openRawWs({
        port: routerPort,
        path: "/ws/plugins/bot-milky/event",
        headers: { Authorization: `Bearer ${started.router.token}` },
      });
      ws.sendPing("milky-ok");
      const pong = await ws.nextFrame(2000);
      assert.equal(pong.opcode, WS_OPCODE.PONG);
      assert.equal(pong.payload.toString("utf8"), "milky-ok");

      // Duplicate instanceId eviction preserves primary instance
      b1Dup = createDaemonBridge({
        profileRoot: profile,
        instanceId: "qq-e2e-1",
        native: makeMockNative("111111", "u_111111", "b1-dup"),
        maxFrameBytes: 64 * 1024,
        autoReconnect: false,
      });
      assert.equal((await b1Dup.connect()).connected, true);
      assert.ok(await waitFor(() => daemon.listInstances().length === 2));
      assert.equal(daemon.nativeProxy.currentAccount?.uin, "111111");
      assert.equal(daemon.nativeProxy.currentAccount?.sessionId, "qq-e2e-1");

      const afterDup = await daemon.invokeBridge(
        "native.invoke",
        { service: "MsgService", method: "ping", args: [] },
        { targetInstanceId: "qq-e2e-1" },
      );
      assert.equal(afterDup.result.label, "b1-dup");

      // Oversized frame & circular payload fail soft on bridge without crashing
      const bigBody = Buffer.alloc(70 * 1024, 0x41);
      b1Dup.emitEvent("oversized.test", { ok: true }, { body: bigBody });
      const circular = {};
      circular.self = circular;
      b1Dup.emitEvent("circular.test", circular);

      // Oversized header sent by a rogue raw socket does not crash daemon or hurt b2
      rawAttacker = net.createConnection(pipePath);
      await new Promise((r, rej) => {
        rawAttacker.once("connect", r);
        rawAttacker.once("error", rej);
      });
      const evilHeader = Buffer.alloc(DAEMON_FRAME_HEADER_SIZE);
      evilHeader[0] = FRAME_BINARY;
      evilHeader.writeUInt32BE(128, 1);
      evilHeader.writeUInt32BE(512 * 1024, 5);
      rawAttacker.on("error", () => {});
      rawAttacker.write(evilHeader);

      const info2 = await daemon.invokeBridge("native.getLoginInfo", {}, { targetInstanceId: "qq-e2e-2" });
      assert.equal(info2.result.uin, "222222");

      // Handshake token must never appear in daemon logs
      assert.equal(logs.some((l) => l.includes(daemon.token)), false);
    } finally {
      rawAttacker?.destroy();
      ws?.close();
      b1?.dispose();
      b1Dup?.dispose();
      b2?.dispose();
      await daemon.stop();
      assert.equal(daemon.running, false);
      assert.equal(existsSync(daemon.endpoint.statePath), false);
      if (process.platform !== "win32") {
        assert.equal(existsSync(pipePath), false);
      }
      rmSync(profile, { recursive: true, force: true });
    }
  });

  it("automatically reconnects after forced disconnect and transient failed retry", async () => {
    const profile = makeTempDir("y7nt-e2e-recon-");
    const configsDir = join(profile, "configs");
    mkdirSync(configsDir, { recursive: true });
    const pipePath = makePipePath("recon");
    const token = randomBytes(16).toString("base64url");

    writeFileSync(
      join(configsDir, DAEMON_STATE_FILENAME),
      JSON.stringify({
        version: "0.10.2",
        protocolVersion: 1,
        pid: process.pid,
        startedAt: new Date().toISOString(),
        pipePath,
        transport: process.platform === "win32" ? "pipe" : "unix",
        token,
        standalone: true,
      }),
      "utf8",
    );

    let attempt = 0;
    const seenEvents = [];
    const sockets = new Set();

    const srv = net.createServer((sock) => {
      sockets.add(sock);
      sock.once("close", () => sockets.delete(sock));
      attempt += 1;
      const curAttempt = attempt;

      // Attempt #2 deliberately drops pre-handshake to simulate failed retry
      if (curAttempt === 2) {
        sock.destroy();
        return;
      }

      let acc = Buffer.alloc(0);
      sock.on("data", (chunk) => {
        acc = Buffer.concat([acc, chunk]);
        while (acc.length >= DAEMON_FRAME_HEADER_SIZE) {
          const metaLen = acc.readUInt32BE(1);
          const bodyLen = acc.readUInt32BE(5);
          const total = DAEMON_FRAME_HEADER_SIZE + metaLen + bodyLen;
          if (acc.length < total) break;
          const meta = JSON.parse(
            acc.subarray(DAEMON_FRAME_HEADER_SIZE, DAEMON_FRAME_HEADER_SIZE + metaLen).toString("utf8"),
          );
          acc = acc.subarray(total);
          if (meta.kind === "handshake") {
            sock.write(encodeJsonFrame({ kind: "handshake_ack", ok: true }));
            // Force-disconnect right after first successful connect
            if (curAttempt === 1) {
              setTimeout(() => sock.destroy(), 25);
            }
          } else if (meta.kind === "event") {
            seenEvents.push(meta.event);
          }
        }
      });
    });

    await new Promise((r) => srv.listen(pipePath, r));

    const bridge = createDaemonBridge({
      profileRoot: profile,
      instanceId: "qq-recon-1",
      autoReconnect: true,
      reconnectBaseMs: 25,
      reconnectMaxMs: 60,
      connectTimeoutMs: 400,
    });

    try {
      const initial = await bridge.connect();
      assert.equal(initial.connected, true);

      // Queue an event right as attempt #1 gets severed; it must flush on attempt #3
      await waitFor(() => !bridge.connected, 1000, 10);
      bridge.emitEvent("after-disconnect", { ok: true });

      const reconnected = await waitFor(
        () => attempt >= 3 && bridge.connected && seenEvents.includes("after-disconnect"),
        2500,
        20,
      );
      assert.equal(reconnected, true, `expected reconnect & flush (attempt=${attempt}, events=${seenEvents.join(",")})`);
    } finally {
      bridge.dispose();
      for (const s of sockets) s.destroy();
      await new Promise((r) => srv.close(() => r()));
      rmSync(profile, { recursive: true, force: true });
    }
  });
});

// ===========================================================================
// 5. Regression budgets (bundle size, syntax, forbidden APIs, IPC fast-path)
// ===========================================================================

describe("e2e-hardening/regression-budgets", () => {
  it("enforces empty lazy preload bundle < 15 KB, Settings UI < 128 KB raw / < 35 KB gzip, valid syntax, and zero XHR/sendSync/setInterval", () => {
    const emptyPreload = buildLivePreloadBundleCode({
      liteLoaderData: {
        versions: { qqnt: "9.9.33", liteloader: "4.0.0-y7nt-compat" },
        os: { platform: process.platform },
        package: {
          liteloader: { name: "LiteLoaderQQNT", version: "4.0.0-y7nt-compat" },
          qqnt: { version: "9.9.33" },
        },
        path: { root: "/r", profile: "/p", data: "/d", plugins: "/pl" },
        plugins: {},
      },
      mode: "gui",
      plugins: [],
      installVueHelper: false,
      settingsUiUrl: "y7nt://internal/settings-ui.js",
    });

    const preloadBytes = Buffer.byteLength(emptyPreload, "utf8");
    assert.ok(
      preloadBytes < 15 * 1024,
      `empty lazy preload bundle must be < 15 KB, got ${preloadBytes} bytes`,
    );
    assert.doesNotThrow(() => new Function(emptyPreload), "preload bundle must parse as valid JS");
    assert.deepEqual(
      auditPreloadSource(emptyPreload),
      [],
      "empty lazy preload bundle must pass auditPreloadSource with zero findings",
    );
    const emptyPreloadNoHeaderComment = emptyPreload.replace(/^\s*\/\*[\s\S]*?\*\//, "");
    assert.equal(/XMLHttpRequest/.test(emptyPreloadNoHeaderComment), false, "preload must not use XMLHttpRequest");
    assert.equal(/sendSync/.test(emptyPreloadNoHeaderComment), false, "preload must not use sendSync");
    assert.equal(/setInterval\(/.test(emptyPreloadNoHeaderComment), false, "preload must not call setInterval(");

    const settingsUi = serializeSettingsUiSource();
    const rawBytes = Buffer.byteLength(settingsUi, "utf8");
    const gzBytes = zlib.gzipSync(settingsUi).byteLength;

    assert.ok(
      rawBytes < 128 * 1024,
      `Settings UI raw size must be < 128 KB, got ${rawBytes} bytes`,
    );
    assert.ok(
      gzBytes < 35 * 1024,
      `Settings UI gzip size must be < 35 KB, got ${gzBytes} bytes`,
    );
    assert.doesNotThrow(() => new Function(settingsUi), "Settings UI source must parse as valid JS");
    assert.equal(/XMLHttpRequest/.test(settingsUi), false, "Settings UI must not use XMLHttpRequest");
    assert.equal(/sendSync/.test(settingsUi), false, "Settings UI must not use sendSync");
    assert.equal(/setInterval\(/.test(settingsUi), false, "Settings UI must not call setInterval(");
  });

  it("keeps IPC unmatched fast-path fast with zero audit entries", () => {
    const bus = createIpcBus({ auditPassThrough: false });
    const wc = createFastMockWebContents(99);
    assert.equal(bus.attachWebContents(wc), true);

    for (let i = 0; i < 200; i++) {
      wc.send("IPC_DOWN_BG", { warm: i });
    }
    const baseSent = wc.sentCount;
    const total = 10_000;
    const start = performance.now();
    for (let i = 0; i < total; i++) {
      wc.send("IPC_DOWN_BG", { seq: i });
    }
    const elapsedMs = performance.now() - start;

    assert.equal(wc.sentCount - baseSent, total);
    assert.equal(bus.getAuditLog(10).length, 0);
    // Generous ceiling for slow shared CI runners; typically < 5 ms locally
    assert.ok(
      elapsedMs < 250,
      `IPC unmatched fast-path regression: 10,000 calls took ${elapsedMs.toFixed(2)} ms`,
    );
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const cliBundlePath = process.env.Y7NT_CLI_BUNDLE
  ? pathToFileURL(process.env.Y7NT_CLI_BUNDLE).href
  : new URL("../dist/index.mjs", import.meta.url).href;

const {
  DEFAULT_RETRY_BACKOFFS_MS,
  MJS_RELOAD_HINT_THRESHOLD,
  getReloadExitCode,
  probePluginBuildReady,
  reloadPluginCli,
  runCli,
  shouldIgnoreWatchPath,
  watchPluginDev,
  withFsRetry,
} = await import(cliBundlePath);

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeServerTextFrame(text) {
  const payload = Buffer.from(text, "utf8");
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  }
  const h = Buffer.alloc(4);
  h[0] = 0x81;
  h[1] = 126;
  h.writeUInt16BE(payload.length, 2);
  return Buffer.concat([h, payload]);
}

function decodeClientTextFrame(buf) {
  if (buf.length < 6) return null;
  let len = buf[1] & 0x7f;
  let off = 2;
  if (len === 126) {
    len = buf.readUInt16BE(2);
    off = 4;
  }
  if (buf.length < off + 4 + len) return null;
  const mask = buf.subarray(off, off + 4);
  const out = Buffer.alloc(len);
  for (let i = 0; i < len; i++) out[i] = buf[off + 4 + i] ^ mask[i % 4];
  return out.toString("utf8");
}

function createMockHmrServer({ expectedToken, onReload }) {
  const observed = [];
  const sockets = new Set();
  const server = createServer((_req, res) => {
    res.statusCode = 426;
    res.end("Upgrade Required");
  });
  server.on("connection", (s) => {
    sockets.add(s);
    s.once("close", () => sockets.delete(s));
  });
  server.on("upgrade", (req, socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    observed.push({
      url: req.url,
      authorization: req.headers.authorization,
    });
    if (req.headers.authorization !== `Bearer ${expectedToken}`) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const key = req.headers["sec-websocket-key"];
    const accept = createHash("sha1").update(key + WS_GUID).digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    let buf = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const text = decodeClientTextFrame(buf);
      if (!text) return;
      const rpc = JSON.parse(text);
      const result = onReload(rpc.params?.id);
      socket.write(
        encodeServerTextFrame(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result })),
      );
    });
    socket.on("error", () => {});
  });
  return {
    observed,
    start: () =>
      new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => {
          const addr = server.address();
          resolve(`ws://127.0.0.1:${addr.port}/hmr`);
        });
      }),
    close: () =>
      new Promise((resolve) => {
        for (const s of sockets) {
          try {
            s.destroy();
          } catch {}
        }
        sockets.clear();
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

describe("cli/plugin reload", () => {
  it("documents plugin reload and dev --watch in Chinese-first help", async () => {
    const out = [];
    const code = await runCli(["--help"], {
      stdout: (l) => out.push(l),
      stderr: () => {},
    });
    assert.equal(code, 0);
    const text = out.join("\n");
    assert.match(text, /y7nt plugin reload <id>/);
    assert.match(text, /y7nt dev --watch <pluginDir>/);
    assert.match(text, /Authorization: Bearer/);
  });

  it("returns exit codes 0 (reloaded), 2 (pending_restart), 1 (failed) with header-only Bearer auth", async () => {
    const token = "secret-bearer-token-123";
    let nextResult = { ok: true, id: "demo", status: "reloaded", durationMs: 42 };
    const srv = createMockHmrServer({
      expectedToken: token,
      onReload: () => nextResult,
    });
    const url = await srv.start();
    try {
      // 1. Reloaded -> exit 0
      const out0 = [];
      const code0 = await runCli(
        ["plugin", "reload", "demo", "--hmr-url", url, "--token", token, "--json"],
        { stdout: (l) => out0.push(l), stderr: () => {} },
      );
      assert.equal(code0, 0);
      const res0 = JSON.parse(out0.join("\n"));
      assert.equal(res0.ok, true);
      assert.equal(res0.status, "reloaded");
      assert.equal(res0.durationMs, 42);
      assert.equal(srv.observed[0].authorization, `Bearer ${token}`);
      assert.equal(srv.observed[0].url, "/hmr");

      // 2. Pending restart -> exit 2
      nextResult = {
        ok: true,
        id: "demo",
        status: "pending_restart",
        reason: "preload_changed",
        durationMs: 18,
      };
      const out2 = [];
      const code2 = await runCli(
        ["plugin", "reload", "demo", "--hmr-url", url, "--token", token, "--json"],
        { stdout: (l) => out2.push(l), stderr: () => {} },
      );
      assert.equal(code2, 2);
      const res2 = JSON.parse(out2.join("\n"));
      assert.equal(res2.status, "pending_restart");
      assert.equal(res2.reason, "preload_changed");

      // 3. Failed result -> exit 1
      nextResult = {
        ok: false,
        id: "demo",
        status: "failed",
        reason: "reload_failed",
        error: "boom",
        durationMs: 7,
      };
      const out1 = [];
      const code1 = await runCli(
        ["plugin", "reload", "demo", "--hmr-url", url, "--token", token, "--json"],
        { stdout: (l) => out1.push(l), stderr: () => {} },
      );
      assert.equal(code1, 1);
      assert.equal(JSON.parse(out1.join("\n")).status, "failed");

      // 4. Reject ?token= query param strictly without sending request
      const beforeCount = srv.observed.length;
      const badQuery = await reloadPluginCli("demo", {
        hmrUrl: `${url}?token=${token}`,
        token,
      });
      assert.equal(badQuery.ok, false);
      assert.equal(badQuery.status, "failed");
      assert.equal(getReloadExitCode(badQuery), 1);
      assert.match(badQuery.error, /\?token=/);
      assert.equal(srv.observed.length, beforeCount);

      // 5. Reject non-loopback host
      const nonLoop = await reloadPluginCli("demo", {
        hmrUrl: "ws://example.com:9000/hmr",
        token,
      });
      assert.equal(nonLoop.ok, false);
      assert.equal(nonLoop.status, "failed");

      // 6. Wrong token -> HTTP 401 -> exit 1
      const unauth = await reloadPluginCli("demo", { hmrUrl: url, token: "wrong" });
      assert.equal(unauth.ok, false);
      assert.equal(unauth.status, "failed");
      assert.match(unauth.error, /401/);

      // 7. Missing daemon state -> exit 1
      const tmpProfile = mkdtempSync(join(tmpdir(), "y7nt-reload-empty-"));
      try {
        const noDaemon = await reloadPluginCli("demo", { profile: tmpProfile });
        assert.equal(noDaemon.ok, false);
        assert.equal(noDaemon.status, "failed");
        assert.equal(getReloadExitCode(noDaemon), 1);
      } finally {
        rmSync(tmpProfile, { recursive: true, force: true });
      }
    } finally {
      await srv.close();
    }
  });
});

describe("cli/dev --watch helpers", () => {
  it("ignores node_modules, .git, *.tmp, *.swp, *.bak", () => {
    assert.equal(shouldIgnoreWatchPath("node_modules/foo/index.js"), true);
    assert.equal(shouldIgnoreWatchPath("src\\node_modules\\a.js"), true);
    assert.equal(shouldIgnoreWatchPath(".git/HEAD"), true);
    assert.equal(shouldIgnoreWatchPath("dist/main.cjs.tmp"), true);
    assert.equal(shouldIgnoreWatchPath("src/index.ts.SWP"), true);
    assert.equal(shouldIgnoreWatchPath("manifest.json.bak"), true);
    assert.equal(shouldIgnoreWatchPath("manifest.json"), false);
    assert.equal(shouldIgnoreWatchPath("dist/main.cjs"), false);
    assert.equal(shouldIgnoreWatchPath("dist/renderer.mjs"), false);
  });

  it("retries EBUSY/EACCES with 100/250/500 ms backoff and fails fast on ENOENT", async () => {
    assert.deepEqual([...DEFAULT_RETRY_BACKOFFS_MS], [100, 250, 500]);
    const waits = [];
    let tries = 0;
    const val = await withFsRetry(
      () => {
        tries += 1;
        if (tries === 1) {
          const e = new Error("busy");
          e.code = "EBUSY";
          throw e;
        }
        if (tries === 2) {
          const e = new Error("locked");
          e.code = "EACCES";
          throw e;
        }
        return "ok";
      },
      { sleepFn: async (ms) => { waits.push(ms); } },
    );
    assert.equal(val, "ok");
    assert.deepEqual(waits, [100, 250]);

    let enoentTries = 0;
    await assert.rejects(
      () =>
        withFsRetry(
          () => {
            enoentTries += 1;
            const e = new Error("missing");
            e.code = "ENOENT";
            throw e;
          },
          { sleepFn: async () => {} },
        ),
      /missing/,
    );
    assert.equal(enoentTries, 1);
  });

  it("probePluginBuildReady validates manifest JSON, non-empty entry, and mtime+size stability", async () => {
    const dir = mkdtempSync(join(tmpdir(), "y7nt-probe-"));
    try {
      // Invalid manifest
      writeFileSync(join(dir, "manifest.json"), "{broken", "utf8");
      const badJson = await probePluginBuildReady(dir, { settleMs: 0 });
      assert.equal(badJson.ready, false);

      // Empty entry file (size === 0)
      writeFileSync(
        join(dir, "manifest.json"),
        JSON.stringify({
          manifestVersion: 2,
          id: "probe-demo",
          entry: { main: "./main.cjs", renderer: "./renderer.mjs" },
        }),
        "utf8",
      );
      writeFileSync(join(dir, "main.cjs"), "", "utf8");
      writeFileSync(join(dir, "renderer.mjs"), "export function activate(){}", "utf8");
      const emptyEntry = await probePluginBuildReady(dir, { settleMs: 0 });
      assert.equal(emptyEntry.ready, false);
      assert.match(emptyEntry.reason, /size=0/);

      // Unstable mtime/size during settle window
      writeFileSync(join(dir, "main.cjs"), "module.exports = {};", "utf8");
      const unstable = await probePluginBuildReady(dir, {
        settleMs: 1,
        sleepFn: async () => {
          writeFileSync(join(dir, "main.cjs"), "module.exports = { v: 2 };", "utf8");
          const future = new Date(Date.now() + 5000);
          utimesSync(join(dir, "main.cjs"), future, future);
        },
      });
      assert.equal(unstable.ready, false);
      assert.match(unstable.reason, /未稳定/);

      // Valid stable build reports hasMjsEntry = true
      const ok = await probePluginBuildReady(dir, { settleMs: 20 });
      assert.equal(ok.ready, true);
      assert.equal(ok.id, "probe-demo");
      assert.equal(ok.hasMjsEntry, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("watchPluginDev debounces bursts, ignores temp files, isolates errors, and warns on .mjs threshold", async () => {
    assert.equal(MJS_RELOAD_HINT_THRESHOLD, 50);
    const dir = mkdtempSync(join(tmpdir(), "y7nt-watch-"));
    try {
      mkdirSync(join(dir, "node_modules"), { recursive: true });
      writeFileSync(
        join(dir, "manifest.json"),
        JSON.stringify({
          manifestVersion: 2,
          id: "watch-demo",
          entry: { renderer: "./renderer.mjs" },
        }),
        "utf8",
      );
      writeFileSync(join(dir, "renderer.mjs"), "export const v = 1;", "utf8");

      const logs = [];
      const reloads = [];
      let shouldThrow = true;
      const handle = await watchPluginDev({
        pluginDir: dir,
        debounceMs: 40,
        settleMs: 10,
        mjsHintThreshold: 2,
        onLog: (level, msg) => logs.push({ level, msg }),
        reloadFn: async (id) => {
          reloads.push(id);
          if (shouldThrow) {
            shouldThrow = false;
            throw new Error("simulated failure");
          }
          return { ok: true, id, status: "reloaded", durationMs: 5 };
        },
      });

      try {
        // Ignored writes must NOT trigger reload
        writeFileSync(join(dir, "scratch.tmp"), "ignored", "utf8");
        writeFileSync(join(dir, "node_modules", "dep.js"), "ignored", "utf8");
        await new Promise((r) => setTimeout(r, 120));
        assert.equal(reloads.length, 0);

        // Burst of real edits coalesces into 1 reload (first throws, watcher survives)
        writeFileSync(join(dir, "renderer.mjs"), "export const v = 2;", "utf8");
        writeFileSync(join(dir, "renderer.mjs"), "export const v = 3;", "utf8");
        await new Promise((r) => setTimeout(r, 200));
        assert.equal(reloads.length, 1);
        assert.ok(logs.some((l) => l.level === "ERROR" && l.msg.includes("simulated failure")));

        // Subsequent two successful .mjs reloads trigger the hint
        writeFileSync(join(dir, "renderer.mjs"), "export const v = 4;", "utf8");
        await new Promise((r) => setTimeout(r, 200));
        writeFileSync(join(dir, "renderer.mjs"), "export const v = 5;", "utf8");
        await new Promise((r) => setTimeout(r, 200));
        assert.equal(handle.getMjsReloadCount(), 2);
        assert.ok(logs.some((l) => l.level === "WARN" && l.msg.includes("V8 ESM")));
      } finally {
        handle.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

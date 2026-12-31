import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DAEMON_FRAME_HEADER_SIZE,
  DAEMON_STATE_FILENAME,
  FRAME_BINARY,
  FRAME_JSON,
} from "@y7nt/sdk";
import { createDaemonBridge } from "../dist/index.mjs";

function makePipePath(label) {
  const rand = randomBytes(6).toString("hex");
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\y7nt-bridge-test-${label}-${process.pid}-${rand}`;
  }
  return join(tmpdir(), `y7nt-bridge-test-${label}-${process.pid}-${rand}.sock`);
}

function encodeFrame(type, meta, body) {
  const metaBuf = Buffer.from(JSON.stringify(meta), "utf8");
  const bodyBuf = body ?? Buffer.alloc(0);
  const header = Buffer.allocUnsafe(DAEMON_FRAME_HEADER_SIZE);
  header[0] = type;
  header.writeUInt32BE(metaBuf.length, 1);
  header.writeUInt32BE(bodyBuf.length, 5);
  return Buffer.concat([header, metaBuf, bodyBuf]);
}

function decodeFramesFromBuffer(buf) {
  const out = [];
  let offset = 0;
  while (buf.length - offset >= DAEMON_FRAME_HEADER_SIZE) {
    const type = buf[offset];
    const metaLen = buf.readUInt32BE(offset + 1);
    const bodyLen = buf.readUInt32BE(offset + 5);
    const total = DAEMON_FRAME_HEADER_SIZE + metaLen + bodyLen;
    if (buf.length - offset < total) break;
    const meta = JSON.parse(
      buf.subarray(offset + DAEMON_FRAME_HEADER_SIZE, offset + DAEMON_FRAME_HEADER_SIZE + metaLen).toString("utf8"),
    );
    const body = buf.subarray(
      offset + DAEMON_FRAME_HEADER_SIZE + metaLen,
      offset + total,
    );
    out.push({ type, meta, body });
    offset += total;
  }
  return { frames: out, rest: buf.subarray(offset) };
}

describe("core/bridge", () => {
  it("falls back cleanly without throwing when daemon is unreachable", async () => {
    const profile = mkdtempSync(join(tmpdir(), "y7nt-bridge-miss-"));
    try {
      const bridge = createDaemonBridge({
        profileRoot: profile,
        pipePath: makePipePath("missing"),
        token: "unused-token",
        connectTimeoutMs: 300,
        autoReconnect: false,
      });
      const res = await bridge.connect();
      assert.equal(res.connected, false);
      assert.ok(typeof res.fallbackReason === "string" && res.fallbackReason.length > 0);
      assert.equal(bridge.connected, false);
      bridge.dispose();
    } finally {
      rmSync(profile, { recursive: true, force: true });
    }
  });

  it("buffers events in a bounded ring buffer while offline, connects over real pipe, flushes events, and dispatches RPCs", async () => {
    const profile = mkdtempSync(join(tmpdir(), "y7nt-bridge-live-"));
    const configsDir = join(profile, "configs");
    mkdirSync(configsDir, { recursive: true });
    const pipePath = makePipePath("live");
    const token = randomBytes(16).toString("base64url");

    writeFileSync(
      join(configsDir, DAEMON_STATE_FILENAME),
      JSON.stringify({
        version: "0.5.0",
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

    const receivedEvents = [];
    const rpcResponses = new Map();
    let serverSock;

    const srv = net.createServer((sock) => {
      serverSock = sock;
      let acc = Buffer.alloc(0);
      let authed = false;
      sock.on("data", (chunk) => {
        acc = Buffer.concat([acc, chunk]);
        const decoded = decodeFramesFromBuffer(acc);
        acc = decoded.rest;
        for (const frame of decoded.frames) {
          if (!authed && frame.meta.kind === "handshake") {
            assert.equal(frame.meta.token, token);
            assert.equal(frame.meta.role, "bridge");
            authed = true;
            sock.write(encodeFrame(FRAME_JSON, { kind: "handshake_ack", ok: true }));
            continue;
          }
          if (frame.meta.kind === "event") {
            receivedEvents.push(frame.meta);
          } else if (frame.meta.kind === "rpc_response") {
            rpcResponses.set(frame.meta.response.id, {
              response: frame.meta.response,
              body: frame.body,
            });
          }
        }
      });
    });

    await new Promise((r) => srv.listen(pipePath, r));

    const mockNative = {
      currentAccount: { uin: "555666", uid: "u_555666" },
      isLoggedIn: () => true,
      listServices: () => ["MsgService"],
      getService: (name) => {
        if (name !== "MsgService") return undefined;
        return {
          name: "MsgService",
          raw: {},
          call: (method, args) => ({ called: `${name}.${method}`, args }),
        };
      },
    };

    const bridge = createDaemonBridge({
      profileRoot: profile,
      instanceId: "qq-bridge-1",
      native: mockNative,
      maxBufferedEvents: 3,
      autoReconnect: false,
    });

    try {
      // Buffer 4 events with capacity 3 -> oldest dropped
      bridge.emitEvent("ev-1", { n: 1 });
      bridge.emitEvent("ev-2", { n: 2 });
      bridge.emitEvent("ev-3", { n: 3 });
      bridge.emitEvent("ev-4", { n: 4 });
      assert.equal(bridge.bufferedEventCount, 3);
      assert.equal(bridge.droppedEventCount, 1);

      const conn = await bridge.connect();
      assert.equal(conn.connected, true);
      assert.equal(bridge.connected, true);

      await new Promise((r) => setTimeout(r, 80));
      assert.deepEqual(
        receivedEvents.map((e) => e.event),
        ["ev-2", "ev-3", "ev-4"],
      );
      assert.equal(bridge.bufferedEventCount, 0);

      // Test RPC dispatch: native.getLoginInfo
      serverSock.write(
        encodeFrame(FRAME_JSON, {
          kind: "rpc_request",
          request: { id: "r1", method: "native.getLoginInfo" },
        }),
      );
      // Test RPC dispatch: native.invoke
      serverSock.write(
        encodeFrame(FRAME_JSON, {
          kind: "rpc_request",
          request: {
            id: "r2",
            method: "native.invoke",
            params: { service: "MsgService", method: "sendMsg", args: ["hi"] },
          },
        }),
      );
      // Test raw binary RPC echo
      const binPayload = randomBytes(4096);
      serverSock.write(
        encodeFrame(
          FRAME_BINARY,
          { kind: "rpc_request", request: { id: "r3", method: "binary.echo" } },
          binPayload,
        ),
      );

      await new Promise((r) => setTimeout(r, 100));
      assert.equal(rpcResponses.get("r1")?.response.ok, true);
      assert.equal(rpcResponses.get("r1")?.response.result.uin, "555666");
      assert.equal(rpcResponses.get("r2")?.response.result.called, "MsgService.sendMsg");
      assert.equal(Buffer.compare(rpcResponses.get("r3")?.body, binPayload), 0);

      bridge.disconnect();
      assert.equal(bridge.connected, false);
    } finally {
      bridge.dispose();
      serverSock?.destroy();
      await new Promise((r) => srv.close(() => r()));
      rmSync(profile, { recursive: true, force: true });
    }
  });

  it("handles trailing ping after handshake_ack, awaits updateIdentity rpc_response, deduplicates concurrent connect(), and fails soft on oversized/unencodable frames", async () => {
    const profile = mkdtempSync(join(tmpdir(), "y7nt-bridge-hard-"));
    const configsDir = join(profile, "configs");
    mkdirSync(configsDir, { recursive: true });
    const pipePath = makePipePath("hard");
    const token = randomBytes(16).toString("base64url");
    writeFileSync(
      join(configsDir, DAEMON_STATE_FILENAME),
      JSON.stringify({
        version: "0.5.0",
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

    let connectionCount = 0;
    let sawPong = false;
    const srv = net.createServer((sock) => {
      connectionCount++;
      let acc = Buffer.alloc(0);
      let authed = false;
      sock.on("data", (chunk) => {
        acc = Buffer.concat([acc, chunk]);
        const decoded = decodeFramesFromBuffer(acc);
        acc = decoded.rest;
        for (const frame of decoded.frames) {
          if (!authed && frame.meta.kind === "handshake") {
            authed = true;
            // Send handshake_ack AND trailing ping coalesced in a single write
            sock.write(
              Buffer.concat([
                encodeFrame(FRAME_JSON, { kind: "handshake_ack", ok: true }),
                encodeFrame(FRAME_JSON, { kind: "ping", timestamp: Date.now() }),
              ]),
            );
            continue;
          }
          if (frame.meta.kind === "pong") {
            sawPong = true;
          } else if (frame.meta.kind === "rpc_request" && frame.meta.request.method === "bridge.updateIdentity") {
            sock.write(
              encodeFrame(FRAME_JSON, {
                kind: "rpc_response",
                response: { id: frame.meta.request.id, ok: true, result: { updated: true } },
              }),
            );
          }
        }
      });
    });

    await new Promise((r) => srv.listen(pipePath, r));

    const bridge = createDaemonBridge({
      profileRoot: profile,
      instanceId: "qq-hard-1",
      maxFrameBytes: 4096,
      autoReconnect: false,
      connectTimeoutMs: 500,
    });

    try {
      // Concurrent connect() calls share a single socket handshake
      const [c1, c2] = await Promise.all([bridge.connect(), bridge.connect()]);
      assert.equal(c1.connected, true);
      assert.equal(c2.connected, true);
      assert.equal(connectionCount, 1);

      await new Promise((r) => setTimeout(r, 60));
      assert.equal(sawPong, true, "trailing ping after handshake_ack must be answered with pong");

      // updateIdentity awaits rpc_response
      const ok = await bridge.updateIdentity({ uin: "998877", uid: "u_998877" });
      assert.equal(ok, true);

      // Fail-soft on oversized frame and circular payload
      const circular = {};
      circular.self = circular;
      assert.equal(bridge.emitEvent("huge", { data: "x".repeat(8192) }), false);
      assert.equal(bridge.emitEvent("circ", circular), false);
      assert.equal(bridge.connected, true);
    } finally {
      bridge.dispose();
      await new Promise((r) => srv.close(() => r()));
      rmSync(profile, { recursive: true, force: true });
    }
  });

  it("keeps retrying reconnect after initial failed retry until daemon returns", async () => {
    const profile = mkdtempSync(join(tmpdir(), "y7nt-bridge-retry-"));
    const configsDir = join(profile, "configs");
    mkdirSync(configsDir, { recursive: true });
    const pipePath = makePipePath("retry");
    const token = randomBytes(16).toString("base64url");
    writeFileSync(
      join(configsDir, DAEMON_STATE_FILENAME),
      JSON.stringify({
        version: "0.5.0",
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

    let srv;
    let firstSock;
    const startServer = () =>
      new Promise((resolveStart) => {
        srv = net.createServer((sock) => {
          firstSock = sock;
          sock.on("data", () => {
            sock.write(encodeFrame(FRAME_JSON, { kind: "handshake_ack", ok: true }));
          });
        });
        srv.listen(pipePath, resolveStart);
      });

    const bridge = createDaemonBridge({
      profileRoot: profile,
      instanceId: "qq-retry-1",
      autoReconnect: true,
      reconnectBaseMs: 30,
      reconnectMaxMs: 60,
      connectTimeoutMs: 120,
    });

    try {
      await startServer();
      const first = await bridge.connect();
      assert.equal(first.connected, true);

      // Tear down server for ~180ms so multiple reconnect attempts fail
      firstSock?.destroy();
      await new Promise((r) => srv.close(() => r()));
      await new Promise((r) => setTimeout(r, 180));
      assert.equal(bridge.connected, false);

      // Bring daemon back — bridge MUST eventually reconnect on its own
      await startServer();
      let reconnected = false;
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 40));
        if (bridge.connected) {
          reconnected = true;
          break;
        }
      }
      assert.equal(reconnected, true, "bridge must keep retrying reconnect until daemon returns");
    } finally {
      bridge.dispose();
      firstSock?.destroy();
      if (srv?.listening) await new Promise((r) => srv.close(() => r()));
      rmSync(profile, { recursive: true, force: true });
    }
  });
});

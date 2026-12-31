import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const {
  DAEMON_FRAME_HEADER_SIZE,
  FRAME_BINARY,
  FRAME_FILE_REF,
  FRAME_JSON,
  DaemonPipeClient,
  FrameDecodeError,
  FrameDecoder,
  createY7NTDaemon,
  encodeBinaryFrame,
  encodeFileRefFrame,
  encodeJsonFrame,
  hashProfileRoot,
  readDaemonState,
  resolveDaemonPipePath,
} = await import("../dist/index.mjs");

function makeTestPipePath(label) {
  const rand = randomBytes(6).toString("hex");
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\y7nt-test-${label}-${process.pid}-${rand}`;
  }
  return join(tmpdir(), `y7nt-test-${label}-${process.pid}-${rand}.sock`);
}

function makeTempProfile(label) {
  return mkdtempSync(join(tmpdir(), `y7nt-daemon-${label}-`));
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

describe("daemon/transport", () => {
  it("resolves OS-appropriate pipe path under length limits", () => {
    const winPath = resolveDaemonPipePath("C:\\Users\\Alice\\.y7nt", "win32");
    assert.match(winPath, /^\\\\\.\\pipe\\y7nt-daemon-[0-9a-f]{12}$/);

    const shortPosix = resolveDaemonPipePath("/tmp/y7nt", "linux");
    assert.ok(shortPosix.endsWith("y7nt-daemon.sock"));
    assert.ok(Buffer.byteLength(shortPosix, "utf8") <= 100);

    const longPosix = resolveDaemonPipePath("/a/very/long/" + "x".repeat(120), "linux");
    assert.match(longPosix, /y7nt-daemon-[0-9a-f]{12}\.sock$/);
  });

  it("hashProfileRoot preserves case sensitivity on POSIX and lowercases on win32", () => {
    assert.notEqual(
      hashProfileRoot("/tmp/Profile", "linux"),
      hashProfileRoot("/tmp/profile", "linux"),
    );
    assert.notEqual(
      hashProfileRoot("/tmp/Profile", "darwin"),
      hashProfileRoot("/tmp/profile", "darwin"),
    );
    assert.equal(
      hashProfileRoot("C:\\Users\\Alice\\.y7nt", "win32"),
      hashProfileRoot("c:\\users\\alice\\.y7nt", "win32"),
    );
  });

  it("reassembles split chunks byte-by-byte and enforces maxFrameBytes DoS guard", () => {
    const decoder = new FrameDecoder(1024);
    const f1 = encodeJsonFrame({ kind: "ping", n: 1 }, 1024);
    const f2 = encodeBinaryFrame({ kind: "bin", n: 2 }, Buffer.from([1, 2, 3, 4, 5]), 1024);
    const combined = Buffer.concat([f1, f2]);

    const decoded = [];
    // Feed 1 byte at a time across headers and bodies
    for (let i = 0; i < combined.length; i++) {
      decoded.push(...decoder.push(combined.subarray(i, i + 1)));
    }
    assert.equal(decoded.length, 2);
    assert.equal(decoded[0].type, FRAME_JSON);
    assert.equal(decoded[0].meta.n, 1);
    assert.equal(decoded[1].type, FRAME_BINARY);
    assert.deepEqual([...decoded[1].body], [1, 2, 3, 4, 5]);

    // Oversized header must throw immediately without waiting for full body
    const fakeHeader = Buffer.alloc(DAEMON_FRAME_HEADER_SIZE);
    fakeHeader[0] = FRAME_BINARY;
    fakeHeader.writeUInt32BE(10, 1);
    fakeHeader.writeUInt32BE(2048, 5);
    assert.throws(() => decoder.push(fakeHeader), FrameDecodeError);
  });
});

describe("daemon/server", () => {
  it("enforces CSPRNG handshake authentication and never logs or returns token", async () => {
    const profile = makeTempProfile("auth");
    const pipePath = makeTestPipePath("auth");
    const logs = [];
    const daemon = createY7NTDaemon({
      profileRoot: profile,
      pipePath,
      standalone: true,
      enableMilky: false,
      onLog: (lvl, msg) => logs.push(`${lvl}:${msg}`),
    });

    try {
      const started = await daemon.start();
      assert.equal(started.endpoint.path, pipePath);
      const state = readDaemonState(daemon.endpoint.statePath);
      assert.ok(state);
      assert.equal(state.token, daemon.token);

      // Wrong token must be rejected
      await assert.rejects(
        () =>
          DaemonPipeClient.connect({
            pipePath,
            token: "wrong-token-value",
            role: "client",
          }),
        /Unauthorized|rejected/i,
      );

      // Valid token must succeed
      const client = await DaemonPipeClient.connect({
        pipePath,
        token: daemon.token,
        role: "client",
      });
      try {
        const status = await client.call("daemon.status");
        assert.equal(status.running, true);
        assert.equal(status.endpoint, pipePath);
        assert.ok(!JSON.stringify(status).includes(daemon.token), "status must never expose token");
      } finally {
        client.close();
      }

      // Logs must never contain the token
      assert.ok(logs.every((l) => !l.includes(daemon.token)), "logs must never contain token");
    } finally {
      await daemon.stop();
      assert.equal(existsSync(daemon.endpoint.statePath), false);
      rmSync(profile, { recursive: true, force: true });
    }
  });

  it("round-trips a 256 KB raw Buffer over FRAME_BINARY byte-for-byte with zero Base64 inflation", async () => {
    const profile = makeTempProfile("bin");
    const pipePath = makeTestPipePath("bin");
    const daemon = createY7NTDaemon({
      profileRoot: profile,
      pipePath,
      standalone: true,
      enableMilky: false,
    });

    const payload = randomBytes(256 * 1024);

    try {
      await daemon.start();

      // Connect a mock QQ bridge that echoes FRAME_BINARY verbatim
      const bridge = await DaemonPipeClient.connect({
        pipePath,
        token: daemon.token,
        role: "bridge",
        instanceId: "qq-bin-1",
        uin: "10001",
      });
      bridge.onRequest((req, frame) => {
        if (req.method === "binary.echo") {
          assert.equal(frame.type, FRAME_BINARY);
          assert.equal(frame.body.length, payload.length);
          return { result: { byteLength: frame.body.length }, body: frame.body };
        }
        throw new Error(`Unexpected method ${req.method}`);
      });

      const client = await DaemonPipeClient.connect({
        pipePath,
        token: daemon.token,
        role: "client",
      });

      try {
        // Verify raw wire size is header + small JSON meta + exact 256KB (no 1.33x Base64 inflation)
        const wireFrame = encodeBinaryFrame({ kind: "rpc_request", id: "check" }, payload);
        assert.ok(wireFrame.length < payload.length + 256, `expected near-raw size, got ${wireFrame.length}`);

        const echoed = await client.callRaw(
          "binary.echo",
          {},
          { targetInstanceId: "qq-bin-1", body: payload },
        );
        assert.equal(echoed.result.byteLength, payload.length);
        assert.equal(echoed.body.length, payload.length);
        assert.equal(Buffer.compare(echoed.body, payload), 0, "256KB binary payload must match byte-for-byte");
      } finally {
        client.close();
        bridge.close();
      }
    } finally {
      await daemon.stop();
      rmSync(profile, { recursive: true, force: true });
    }
  });

  it("forwards FRAME_FILE_REF descriptors cleanly without copying file bytes", async () => {
    const profile = makeTempProfile("fileref");
    const pipePath = makeTestPipePath("fileref");
    const daemon = createY7NTDaemon({
      profileRoot: profile,
      pipePath,
      standalone: true,
      enableMilky: false,
    });

    const sampleRef = {
      path: "C:\\media\\large-video.mp4",
      size: 1_500_000_000,
      mime: "video/mp4",
      sha256: "a".repeat(64),
    };

    try {
      await daemon.start();
      let daemonSawRef;
      daemon.onFileRef((ref) => {
        daemonSawRef = ref;
      });

      const bridge = await DaemonPipeClient.connect({
        pipePath,
        token: daemon.token,
        role: "bridge",
        instanceId: "qq-file-1",
        uin: "20001",
      });
      let bridgeSawRef;
      bridge.onRequest((req, frame) => {
        if (req.method === "file.forward") {
          assert.equal(frame.type, FRAME_FILE_REF);
          bridgeSawRef = frame.meta.fileRef;
          return { result: { accepted: true }, fileRef: frame.meta.fileRef };
        }
        throw new Error(`Unexpected ${req.method}`);
      });

      const client = await DaemonPipeClient.connect({
        pipePath,
        token: daemon.token,
        role: "client",
      });
      try {
        // 1. One-way event FRAME_FILE_REF
        client.sendEvent("media.ready", { note: "huge" }, { fileRef: sampleRef });
        await sleep(80);
        assert.deepEqual(daemonSawRef, sampleRef);

        // 2. RPC forwarding FRAME_FILE_REF
        const rpcRes = await client.call("file.forward", {}, {
          targetUin: "20001",
          fileRef: sampleRef,
        });
        assert.equal(rpcRes.accepted, true);
        assert.deepEqual(bridgeSawRef, sampleRef);

        // Ensure encodeFileRefFrame rejects invalid descriptor
        assert.throws(() => encodeFileRefFrame({ path: "", size: -1 }), FrameDecodeError);
      } finally {
        client.close();
        bridge.close();
      }
    } finally {
      await daemon.stop();
      rmSync(profile, { recursive: true, force: true });
    }
  });

  it("routes Milky actions across 2 concurrent mock QQ bridges by instanceId and uin", async () => {
    const profile = makeTempProfile("multiqq");
    const pipePath = makeTestPipePath("multiqq");
    const daemon = createY7NTDaemon({
      profileRoot: profile,
      pipePath,
      standalone: true,
      enableMilky: true,
    });

    const sentByBridge = { A: [], B: [] };

    function attachMockBridge(client, label, uin, nickname) {
      client.onRequest((req) => {
        if (req.method === "native.getLoginInfo") {
          return { result: { uin, uid: `u_${uin}`, nickname } };
        }
        if (req.method === "native.invoke") {
          const { service, method, args } = req.params;
          if (service === "MsgService" && method === "sendMsg") {
            sentByBridge[label].push(args);
            return { result: { msgId: `msg-${label}-1`, msgSeq: 42 } };
          }
          if (service === "ProfileService" && method === "getUserDetailInfo") {
            return { result: { uin, nick: nickname } };
          }
          return { result: { ok: true, bridge: label, service, method } };
        }
        if (req.method === "bridge.ping") {
          return { result: { pong: true, bridge: label, uin } };
        }
        throw new Error(`Unhandled RPC ${req.method}`);
      });
    }

    try {
      await daemon.start();
      const bridgeA = await DaemonPipeClient.connect({
        pipePath,
        token: daemon.token,
        role: "bridge",
        instanceId: "qq-A",
        uin: "111111",
        uid: "u_111111",
        mode: "gui",
        services: ["MsgService", "ProfileService"],
      });
      const bridgeB = await DaemonPipeClient.connect({
        pipePath,
        token: daemon.token,
        role: "bridge",
        instanceId: "qq-B",
        uin: "222222",
        uid: "u_222222",
        mode: "headless",
        services: ["MsgService", "ProfileService"],
      });
      attachMockBridge(bridgeA, "A", "111111", "Alice");
      attachMockBridge(bridgeB, "B", "222222", "Bob");

      const client = await DaemonPipeClient.connect({
        pipePath,
        token: daemon.token,
        role: "client",
      });

      try {
        const instances = await client.call("daemon.listInstances");
        assert.equal(instances.length, 2);

        // Route Milky get_login_info to each QQ instance
        const loginA = await client.call(
          "milky.execute",
          { action: "get_login_info" },
          { targetInstanceId: "qq-A" },
        );
        const loginB = await client.call(
          "milky.execute",
          { action: "get_login_info" },
          { targetUin: "222222" },
        );
        assert.equal(loginA.uin, 111111);
        assert.equal(loginB.uin, 222222);

        // Route Milky send_group_message to each QQ instance
        await client.call(
          "milky.execute",
          {
            action: "send_group_message",
            params: {
              group_id: 90001,
              message: [{ type: "text", data: { text: "hello from A" } }],
            },
          },
          { targetInstanceId: "qq-A" },
        );
        await client.call(
          "milky.execute",
          {
            action: "send_group_message",
            params: {
              group_id: 90002,
              message: [{ type: "text", data: { text: "hello from B" } }],
            },
          },
          { targetUin: "222222" },
        );

        assert.equal(sentByBridge.A.length, 1);
        assert.equal(sentByBridge.B.length, 1);
        assert.equal(sentByBridge.A[0][1].peerUid, "90001");
        assert.equal(sentByBridge.B[0][1].peerUid, "90002");
      } finally {
        client.close();
        bridgeA.close();
        bridgeB.close();
      }
    } finally {
      await daemon.stop();
      rmSync(profile, { recursive: true, force: true });
    }
  });

  it("reloads a daemon plugin (zero-QQ-restart HMR) while both QQ bridges stay connected", async () => {
    const profile = makeTempProfile("hmr");
    const pipePath = makeTestPipePath("hmr");
    const pluginDir = join(profile, "plugins", "hot-test");
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      join(pluginDir, "manifest.json"),
      JSON.stringify({
        manifestVersion: 2,
        id: "hot-test",
        name: "Hot Test",
        version: "1.0.0",
        engines: { y7nt: ">=0.1.0" },
        mode: ["headless", "gui"],
        platforms: ["win32", "linux", "darwin"],
        entry: { main: "./index.mjs" },
      }),
      "utf8",
    );
    writeFileSync(
      join(pluginDir, "index.mjs"),
      `let count = 0; export function activate(ctx) { count++; ctx.router.get("/ping", (_req, res) => res.json({ v: 1, count })); }\n`,
      "utf8",
    );

    const daemon = createY7NTDaemon({
      profileRoot: profile,
      pipePath,
      standalone: true,
      enableMilky: false,
      autoLoadPlugins: true,
    });

    try {
      await daemon.start();
      const b1 = await DaemonPipeClient.connect({
        pipePath,
        token: daemon.token,
        role: "bridge",
        instanceId: "qq-hmr-1",
        uin: "333333",
      });
      const b2 = await DaemonPipeClient.connect({
        pipePath,
        token: daemon.token,
        role: "bridge",
        instanceId: "qq-hmr-2",
        uin: "444444",
      });
      b1.onRequest(() => ({ result: { pong: true, id: "qq-hmr-1" } }));
      b2.onRequest(() => ({ result: { pong: true, id: "qq-hmr-2" } }));

      const seenReloads = [];
      b1.onEvent((ev) => {
        if (ev.meta.event === "daemon.pluginReloaded") seenReloads.push("b1");
      });
      b2.onEvent((ev) => {
        if (ev.meta.event === "daemon.pluginReloaded") seenReloads.push("b2");
      });

      const client = await DaemonPipeClient.connect({
        pipePath,
        token: daemon.token,
        role: "client",
      });
      try {
        const reloadRes = await client.call("daemon.reloadPlugin", { id: "hot-test" });
        assert.equal(reloadRes.reloaded, "hot-test");
        assert.equal(reloadRes.state, "active");

        await sleep(50);
        assert.equal(b1.isConnected, true);
        assert.equal(b2.isConnected, true);
        assert.deepEqual(seenReloads.sort(), ["b1", "b2"]);

        // Both bridges stay responsive after plugin reload
        const p1 = await client.call("bridge.ping", {}, { targetInstanceId: "qq-hmr-1" });
        const p2 = await client.call("bridge.ping", {}, { targetInstanceId: "qq-hmr-2" });
        assert.equal(p1.id, "qq-hmr-1");
        assert.equal(p2.id, "qq-hmr-2");
      } finally {
        client.close();
        b1.close();
        b2.close();
      }
    } finally {
      await daemon.stop();
      rmSync(profile, { recursive: true, force: true });
    }
  });

  it("evicts silent dead peers on heartbeat timeout", async () => {
    const profile = makeTempProfile("hb");
    const pipePath = makeTestPipePath("hb");
    const daemon = createY7NTDaemon({
      profileRoot: profile,
      pipePath,
      standalone: true,
      enableMilky: false,
      heartbeatIntervalMs: 80,
      heartbeatTimeoutMs: 180,
    });

    try {
      await daemon.start();
      // Raw socket completes handshake then ignores all ping frames
      const deadSock = await new Promise((resolveConn, rejectConn) => {
        const sock = net.createConnection(pipePath);
        sock.once("error", rejectConn);
        sock.once("connect", () => {
          sock.write(
            encodeJsonFrame({
              kind: "handshake",
              role: "bridge",
              token: daemon.token,
              instanceId: "qq-silent",
              pid: 99999,
              mode: "headless",
            }),
          );
          resolveConn(sock);
        });
      });

      const closedPromise = new Promise((r) => deadSock.once("close", r));
      // Drain incoming pings without replying with pong so Windows emits "close" on destroy.
      deadSock.resume();
      await sleep(60);
      assert.equal(daemon.listInstances().length, 1);

      // Wait for heartbeat timeout sweep to evict silent peer
      await closedPromise;
      await sleep(60);
      assert.equal(daemon.listInstances().length, 0);
    } finally {
      await daemon.stop();
      rmSync(profile, { recursive: true, force: true });
    }
  });

  it("enforces FrameDecoder bounds, maxMetaBytes, isValidFileRef traversal checks, and duplicate instanceId ordering", async () => {
    const { isValidFileRef } = await import("../dist/index.mjs");
    assert.throws(() => new FrameDecoder(NaN), RangeError);
    assert.throws(() => new FrameDecoder(0), RangeError);
    assert.throws(() => new FrameDecoder(-10), RangeError);
    assert.throws(() => new FrameDecoder(1024, 0), RangeError);

    // maxMetaBytes rejects oversized JSON header before allocation/JSON.parse
    const decoder = new FrameDecoder(4096, 64);
    const metaBig = Buffer.alloc(DAEMON_FRAME_HEADER_SIZE);
    metaBig[0] = FRAME_JSON;
    metaBig.writeUInt32BE(128, 1);
    metaBig.writeUInt32BE(0, 5);
    assert.throws(() => decoder.push(metaBig), FrameDecodeError);

    // isValidFileRef blocks traversal & NUL bytes
    assert.equal(isValidFileRef({ path: "../secret.txt", size: 10 }), false);
    assert.equal(isValidFileRef({ path: "C:\\dir\\..\\secret.txt", size: 10 }), false);
    assert.equal(isValidFileRef({ path: "ok\0bad.mp4", size: 10 }), false);
    assert.equal(isValidFileRef({ path: "C:\\media\\ok.mp4", size: 10 }), true);

    const profile = makeTempProfile("hardening");
    const pipePath = makeTestPipePath("hardening");
    const daemon = createY7NTDaemon({
      profileRoot: profile,
      pipePath,
      standalone: true,
      enableMilky: false,
      maxConnections: 4,
      heartbeatIntervalMs: 80,
      heartbeatTimeoutMs: 220,
    });

    try {
      await daemon.start();
      const logouts = [];
      daemon.nativeProxy.onLifecycle("onLogout", (info) => logouts.push(info));

      const bA1 = await DaemonPipeClient.connect({
        pipePath,
        token: daemon.token,
        role: "bridge",
        instanceId: "qq-A",
        uin: "1001",
      });
      const bB = await DaemonPipeClient.connect({
        pipePath,
        token: daemon.token,
        role: "bridge",
        instanceId: "qq-B",
        uin: "2002",
      });
      // Replace qq-A with a new connection; qq-A must remain registered and primary
      const bA2 = await DaemonPipeClient.connect({
        pipePath,
        token: daemon.token,
        role: "bridge",
        instanceId: "qq-A",
        uin: "1001",
      });
      await sleep(40);
      assert.equal(daemon.listInstances().length, 2);
      assert.equal(daemon.nativeProxy.currentAccount?.uin, "1001");
      assert.equal(daemon.nativeProxy.currentAccount?.sessionId, "qq-A");

      // Empty uin update must be rejected; switching uin emits onLogout for old uin
      await assert.rejects(() => bA2.call("bridge.updateIdentity", { uin: "" }));
      await bA2.call("bridge.updateIdentity", { uin: "3003" });
      assert.ok(logouts.some((l) => l.uin === "1001" && l.reason === "account-switch"));

      bA1.close();
      bA2.close();
      bB.close();
    } finally {
      await daemon.stop();
      rmSync(profile, { recursive: true, force: true });
    }
  });
});

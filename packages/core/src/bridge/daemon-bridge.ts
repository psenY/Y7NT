/**
 * Thin In-QQ Daemon Bridge (`packages/core/src/bridge/daemon-bridge.ts`).
 *
 * Connects a QQNT host process (Layer 1/2) to an out-of-process `@y7nt/daemon`
 * over a length-prefixed binary Named Pipe (Windows) or Unix Domain Socket (POSIX).
 *
 * Guarantees:
 * - Opt-in (`Y7NT_DAEMON=1`); if daemon is unreachable, fails soft and falls back
 *   to in-process mode so `QQ.exe` NEVER fails to boot.
 * - Bounded reconnect ring buffer for Layer 1 lifecycle/multicast events.
 * - Zero Base64 inflation for raw `Buffer`/`Uint8Array` payloads.
 * - Never logs handshake tokens.
 */

import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import net, { type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  DAEMON_DEFAULT_MAX_FRAME_BYTES,
  DAEMON_FRAME_HEADER_SIZE,
  DAEMON_STATE_FILENAME,
  FRAME_BINARY,
  FRAME_FILE_REF,
  FRAME_JSON,
  type DaemonFileRef,
  type DaemonFrameType,
  type DaemonRpcRequest,
  type DaemonRpcResponse,
  type DaemonStateFile,
  type ElectronHostApi,
  type KernelOrigin,
  type NativeKernelApi,
  type RuntimeMode,
} from "@y7nt/sdk";

interface BridgeDecodedFrame {
  type: DaemonFrameType;
  meta: Record<string, unknown>;
  body: Buffer;
}

function isFrameType(v: number): v is DaemonFrameType {
  return v === FRAME_JSON || v === FRAME_BINARY || v === FRAME_FILE_REF;
}

function encodeBridgeFrame(
  type: DaemonFrameType,
  meta: Record<string, unknown>,
  body?: Buffer | Uint8Array,
  maxFrameBytes: number = DAEMON_DEFAULT_MAX_FRAME_BYTES,
): Buffer {
  const metaBuf = Buffer.from(JSON.stringify(meta), "utf8");
  const bodyBuf =
    !body || body.byteLength === 0
      ? Buffer.alloc(0)
      : Buffer.isBuffer(body)
        ? body
        : Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  const payloadBytes = metaBuf.length + bodyBuf.length;
  if (payloadBytes > maxFrameBytes) {
    throw new Error(`Bridge frame size ${payloadBytes} exceeds limit ${maxFrameBytes}`);
  }
  const header = Buffer.allocUnsafe(DAEMON_FRAME_HEADER_SIZE);
  header[0] = type;
  header.writeUInt32BE(metaBuf.length, 1);
  header.writeUInt32BE(bodyBuf.length, 5);
  return bodyBuf.length > 0
    ? Buffer.concat([header, metaBuf, bodyBuf], DAEMON_FRAME_HEADER_SIZE + payloadBytes)
    : Buffer.concat([header, metaBuf], DAEMON_FRAME_HEADER_SIZE + metaBuf.length);
}

class BridgeFrameDecoder {
  private chunks: Buffer[] = [];
  private bufferedLength = 0;

  constructor(private readonly maxFrameBytes: number) {}

  reset(): void {
    this.chunks = [];
    this.bufferedLength = 0;
  }

  private peekHeader(): Buffer {
    const first = this.chunks[0]!;
    if (first.length >= DAEMON_FRAME_HEADER_SIZE) return first;
    const header = Buffer.allocUnsafe(DAEMON_FRAME_HEADER_SIZE);
    let offset = 0;
    for (const chunk of this.chunks) {
      const take = Math.min(DAEMON_FRAME_HEADER_SIZE - offset, chunk.length);
      chunk.copy(header, offset, 0, take);
      offset += take;
      if (offset === DAEMON_FRAME_HEADER_SIZE) break;
    }
    return header;
  }

  private consume(length: number): Buffer {
    if (length === 0) return Buffer.alloc(0);
    const first = this.chunks[0]!;
    if (first.length === length) {
      this.chunks.shift();
      this.bufferedLength -= length;
      return first;
    }
    if (first.length > length) {
      const slice = first.subarray(0, length);
      this.chunks[0] = first.subarray(length);
      this.bufferedLength -= length;
      return slice;
    }
    const out = Buffer.allocUnsafe(length);
    let offset = 0;
    while (offset < length) {
      const head = this.chunks[0]!;
      const take = Math.min(length - offset, head.length);
      head.copy(out, offset, 0, take);
      offset += take;
      if (take === head.length) this.chunks.shift();
      else this.chunks[0] = head.subarray(take);
    }
    this.bufferedLength -= length;
    return out;
  }

  push(chunk: Buffer): BridgeDecodedFrame[] {
    if (chunk.length === 0) return [];
    this.chunks.push(chunk);
    this.bufferedLength += chunk.length;

    const frames: BridgeDecodedFrame[] = [];
    while (this.bufferedLength >= DAEMON_FRAME_HEADER_SIZE) {
      const header = this.peekHeader();
      const rawType = header[0]!;
      if (!isFrameType(rawType)) {
        this.reset();
        throw new Error(`Unknown bridge frame type: 0x${rawType.toString(16)}`);
      }
      const metaLen = header.readUInt32BE(1);
      const bodyLen = header.readUInt32BE(5);
      const payloadBytes = metaLen + bodyLen;
      if (
        !Number.isSafeInteger(payloadBytes) ||
        metaLen > this.maxFrameBytes ||
        bodyLen > this.maxFrameBytes ||
        payloadBytes > this.maxFrameBytes
      ) {
        this.reset();
        throw new Error(`Incoming frame size ${payloadBytes} exceeds limit ${this.maxFrameBytes}`);
      }
      if (this.bufferedLength < DAEMON_FRAME_HEADER_SIZE + payloadBytes) break;

      this.consume(DAEMON_FRAME_HEADER_SIZE);
      const metaBuf = this.consume(metaLen);
      const bodyBuf = this.consume(bodyLen);
      const meta = JSON.parse(metaBuf.toString("utf8")) as Record<string, unknown>;
      frames.push({ type: rawType, meta, body: bodyBuf });
    }
    return frames;
  }
}

function resolveDefaultBridgePipePath(profileRoot: string): string {
  const absProfile = resolve(profileRoot);
  const norm = absProfile.replace(/\\/g, "/").toLowerCase();
  const digest = createHash("sha256").update(norm, "utf8").digest("hex").slice(0, 12);
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\y7nt-daemon-${digest}`;
  }
  const preferred = join(absProfile, ".cache", "y7nt-daemon.sock");
  if (Buffer.byteLength(preferred, "utf8") <= 100) return preferred;
  return join(tmpdir(), `y7nt-daemon-${digest}.sock`);
}

function readBridgeDaemonState(statePath: string): DaemonStateFile | undefined {
  try {
    if (!existsSync(statePath)) return undefined;
    const raw = JSON.parse(readFileSync(statePath, "utf8")) as Partial<DaemonStateFile>;
    if (typeof raw.pipePath !== "string" || typeof raw.token !== "string") {
      return undefined;
    }
    return raw as DaemonStateFile;
  } catch {
    return undefined;
  }
}

export interface DaemonBridgeOptions {
  /** Profile root directory used to locate `<profile>/configs/y7nt-daemon.json`. */
  profileRoot: string;
  /** Optional explicit pipe path override (defaults to state file or resolved path). */
  pipePath?: string;
  /** Optional explicit handshake token override (defaults to state file). */
  token?: string;
  /** Unique bridge instance identifier (defaults to `qq-<pid>-<rand>`). */
  instanceId?: string;
  /** Process ID reported to daemon (defaults to `process.pid`). */
  pid?: number;
  /** Runtime mode reported to daemon ("gui" | "headless"). */
  mode?: RuntimeMode;
  /** Layer 1 `NativeKernelApi` handled locally by this bridge. */
  native?: NativeKernelApi;
  /** Layer 2 `ElectronHostApi` handled locally by this bridge. */
  electron?: ElectronHostApi;
  /** Declared capabilities advertised during handshake. */
  capabilities?: string[];
  /** Maximum ring buffer capacity for events queued while disconnected (default: 512). */
  maxBufferedEvents?: number;
  /** Maximum wire frame size (default: 32 MiB). */
  maxFrameBytes?: number;
  /** Connection/handshake timeout in milliseconds (default: 2000). */
  connectTimeoutMs?: number;
  /** Whether to schedule reconnect attempts after unexpected disconnect (default: true). */
  autoReconnect?: boolean;
  /** Base reconnect delay in milliseconds (default: 500). */
  reconnectBaseMs?: number;
  /** Max reconnect delay in milliseconds (default: 10000). */
  reconnectMaxMs?: number;
  /** Optional logger (never receives handshake tokens). */
  onLog?: (level: "INFO" | "WARN" | "ERROR", message: string) => void;
  /** Optional custom RPC handler fallback for test/extension methods. */
  onCustomRpc?: (
    req: DaemonRpcRequest,
    body: Buffer,
  ) => Promise<{ result?: unknown; body?: Buffer; fileRef?: DaemonFileRef }> | { result?: unknown; body?: Buffer; fileRef?: DaemonFileRef };
}

export interface DaemonBridgeConnectResult {
  connected: boolean;
  pipePath?: string;
  fallbackReason?: string;
}

export interface DaemonBridge {
  readonly instanceId: string;
  readonly connected: boolean;
  readonly bufferedEventCount: number;
  readonly droppedEventCount: number;
  connect(): Promise<DaemonBridgeConnectResult>;
  emitEvent(event: string, payload?: unknown, options?: { body?: Buffer | Uint8Array; fileRef?: DaemonFileRef }): boolean;
  updateIdentity(identity: { uin?: string; uid?: string; services?: string[] }): Promise<boolean>;
  disconnect(): void;
  dispose(): void;
}

interface BufferedFrame {
  type: DaemonFrameType;
  meta: Record<string, unknown>;
  body?: Buffer | Uint8Array;
}

/**
 * Creates a thin in-QQ daemon bridge client with bounded event buffering and
 * fail-soft connection semantics.
 */
export function createDaemonBridge(options: DaemonBridgeOptions): DaemonBridge {
  const instanceId =
    options.instanceId ?? `qq-${options.pid ?? process.pid}-${randomBytes(4).toString("hex")}`;
  const pid = options.pid ?? process.pid;
  const mode: RuntimeMode = options.mode ?? "gui";
  const maxBufferedEvents = options.maxBufferedEvents ?? 512;
  const maxFrameBytes = options.maxFrameBytes ?? DAEMON_DEFAULT_MAX_FRAME_BYTES;
  const connectTimeoutMs = options.connectTimeoutMs ?? 2_000;
  const autoReconnect = options.autoReconnect !== false;
  const reconnectBaseMs = options.reconnectBaseMs ?? 500;
  const reconnectMaxMs = options.reconnectMaxMs ?? 10_000;
  const capabilities = options.capabilities ?? ["native", "ipc", "binary", "file-ref"];

  const ringBuffer: BufferedFrame[] = [];
  let droppedEventCount = 0;
  let socket: Socket | undefined;
  let connected = false;
  let disposed = false;
  let manuallyDisconnected = false;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let nextIdentitySeq = 1;
  let currentIdentity: { uin?: string; uid?: string } = {
    uin: options.native?.currentAccount?.uin,
    uid: options.native?.currentAccount?.uid,
  };

  const log = (level: "INFO" | "WARN" | "ERROR", msg: string) => {
    options.onLog?.(level, msg);
  };

  function resolveConnectionTarget(): { pipePath: string; token: string } | undefined {
    const statePath = join(resolve(options.profileRoot), "configs", DAEMON_STATE_FILENAME);
    const state = readBridgeDaemonState(statePath);
    const pipePath =
      options.pipePath ?? state?.pipePath ?? resolveDefaultBridgePipePath(options.profileRoot);
    const token = options.token ?? state?.token;
    if (!token) return undefined;
    return { pipePath, token };
  }

  function writeRaw(sock: Socket | undefined, buf: Buffer): boolean {
    if (!sock || sock.destroyed || !sock.writable) return false;
    try {
      sock.write(buf);
      return true;
    } catch {
      return false;
    }
  }

  function enqueueFrame(frame: BufferedFrame): void {
    if (maxBufferedEvents <= 0) {
      droppedEventCount++;
      return;
    }
    if (ringBuffer.length >= maxBufferedEvents) {
      ringBuffer.shift();
      droppedEventCount++;
    }
    ringBuffer.push(frame);
  }

  function flushBufferedEvents(): void {
    if (!connected || !socket) return;
    while (ringBuffer.length > 0 && connected && socket) {
      const item = ringBuffer.shift()!;
      const encoded = encodeBridgeFrame(item.type, item.meta, item.body, maxFrameBytes);
      if (!writeRaw(socket, encoded)) {
        ringBuffer.unshift(item);
        break;
      }
    }
  }

  function sendRpcResponse(
    sock: Socket,
    response: DaemonRpcResponse,
    opts?: { body?: Buffer | Uint8Array; fileRef?: DaemonFileRef },
  ): void {
    const meta: Record<string, unknown> = opts?.fileRef
      ? { kind: "rpc_response", response, fileRef: opts.fileRef }
      : { kind: "rpc_response", response };
    const type: DaemonFrameType = opts?.fileRef
      ? FRAME_FILE_REF
      : opts?.body && opts.body.byteLength > 0
        ? FRAME_BINARY
        : FRAME_JSON;
    writeRaw(sock, encodeBridgeFrame(type, meta, opts?.body, maxFrameBytes));
  }

  async function handleRpcRequest(
    sock: Socket,
    req: DaemonRpcRequest,
    body: Buffer,
  ): Promise<void> {
    const params = req.params ?? {};
    try {
      switch (req.method) {
        case "bridge.ping": {
          sendRpcResponse(sock, {
            id: req.id,
            ok: true,
            result: {
              pong: true,
              instanceId,
              pid,
              uin: options.native?.currentAccount?.uin ?? currentIdentity.uin,
              uid: options.native?.currentAccount?.uid ?? currentIdentity.uid,
              timestamp: Date.now(),
            },
          });
          return;
        }
        case "native.getLoginInfo": {
          const acct = options.native?.currentAccount;
          sendRpcResponse(sock, {
            id: req.id,
            ok: true,
            result: {
              instanceId,
              uin: acct?.uin ?? currentIdentity.uin ?? "",
              uid: acct?.uid ?? currentIdentity.uid ?? "",
              loggedIn: Boolean(
                options.native?.isLoggedIn() || currentIdentity.uin || currentIdentity.uid,
              ),
            },
          });
          return;
        }
        case "native.invoke": {
          if (!options.native) {
            throw new Error("NativeKernelApi not attached to this bridge");
          }
          const serviceName = typeof params.service === "string" ? params.service : "";
          const methodName = typeof params.method === "string" ? params.method : "";
          const args = Array.isArray(params.args) ? params.args : [];
          const origin = (typeof params.origin === "string" ? params.origin : "bot") as KernelOrigin;
          if (!serviceName || !methodName) {
            throw new Error('native.invoke requires "service" and "method"');
          }
          const svc = options.native.getService(serviceName);
          if (!svc) {
            throw new Error(`Kernel service "${serviceName}" is unavailable`);
          }
          const rawResult = await svc.call(methodName, args, { origin });
          if (Buffer.isBuffer(rawResult) || rawResult instanceof Uint8Array) {
            sendRpcResponse(
              sock,
              { id: req.id, ok: true, result: { binaryLength: rawResult.byteLength } },
              { body: rawResult },
            );
          } else {
            sendRpcResponse(sock, { id: req.id, ok: true, result: rawResult });
          }
          return;
        }
        case "ipc.emit": {
          if (!options.electron) {
            throw new Error("ElectronHostApi not attached to this bridge");
          }
          const channel = typeof params.channel === "string" ? params.channel : "";
          const args = Array.isArray(params.args) ? params.args : [];
          if (!channel) {
            throw new Error('ipc.emit requires "channel"');
          }
          const direction = params.direction === "up" ? "up" : "down";
          const res = await options.electron.ipc.emit({
            channel,
            direction,
            args,
            origin: typeof params.origin === "string" ? params.origin : "daemon",
            timestamp: Date.now(),
          });
          sendRpcResponse(sock, { id: req.id, ok: true, result: res });
          return;
        }
        case "binary.echo": {
          sendRpcResponse(
            sock,
            { id: req.id, ok: true, result: { byteLength: body.length } },
            { body },
          );
          return;
        }
        default: {
          if (options.onCustomRpc) {
            const out = await options.onCustomRpc(req, body);
            sendRpcResponse(
              sock,
              { id: req.id, ok: true, result: out.result },
              { body: out.body, fileRef: out.fileRef },
            );
            return;
          }
          sendRpcResponse(sock, {
            id: req.id,
            ok: false,
            error: { code: -32601, message: `Unsupported bridge RPC "${req.method}"` },
          });
        }
      }
    } catch (err) {
      sendRpcResponse(sock, {
        id: req.id,
        ok: false,
        error: {
          code: -32000,
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }

  function scheduleReconnect(): void {
    if (!autoReconnect || disposed || manuallyDisconnected || reconnectTimer) return;
    const delay = Math.min(reconnectMaxMs, reconnectBaseMs * 2 ** reconnectAttempt);
    reconnectAttempt++;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      if (!disposed && !manuallyDisconnected) {
        void connect();
      }
    }, delay);
    reconnectTimer.unref?.();
  }

  function attachActiveSocket(sock: Socket, decoder: BridgeFrameDecoder): void {
    socket = sock;
    connected = true;
    reconnectAttempt = 0;

    sock.on("data", (chunk: Buffer) => {
      let frames: BridgeDecodedFrame[];
      try {
        frames = decoder.push(chunk);
      } catch (err) {
        log("WARN", `Bridge frame decode error: ${err instanceof Error ? err.message : String(err)}`);
        sock.destroy();
        return;
      }
      for (const frame of frames) {
        const kind = frame.meta.kind;
        if (kind === "ping") {
          writeRaw(
            sock,
            encodeBridgeFrame(FRAME_JSON, { kind: "pong", timestamp: Date.now() }, undefined, maxFrameBytes),
          );
          continue;
        }
        if (kind === "rpc_request") {
          const req = frame.meta.request as DaemonRpcRequest | undefined;
          if (req && typeof req.id === "string" && typeof req.method === "string") {
            void handleRpcRequest(sock, req, frame.body);
          }
        }
      }
    });

    const handleDisconnect = () => {
      if (socket === sock) {
        socket = undefined;
      }
      const wasConnected = connected;
      connected = false;
      if (wasConnected && !disposed && !manuallyDisconnected) {
        scheduleReconnect();
      }
    };
    sock.once("close", handleDisconnect);
    sock.on("error", () => {
      // Close handler manages state transition and reconnect.
    });

    flushBufferedEvents();
  }

  function connect(): Promise<DaemonBridgeConnectResult> {
    if (disposed) {
      return Promise.resolve({ connected: false, fallbackReason: "Bridge is disposed" });
    }
    if (connected) {
      return Promise.resolve({ connected: true });
    }
    manuallyDisconnected = false;
    const target = resolveConnectionTarget();
    if (!target) {
      const reason = `Daemon state file (${DAEMON_STATE_FILENAME}) not found or missing token`;
      return Promise.resolve({ connected: false, fallbackReason: reason });
    }

    return new Promise((resolveConn) => {
      let settled = false;
      const sock = net.createConnection(target.pipePath);
      const decoder = new BridgeFrameDecoder(maxFrameBytes);

      const fail = (reason: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        sock.removeAllListeners();
        try {
          sock.destroy();
        } catch {
          // Ignore
        }
        resolveConn({ connected: false, pipePath: target.pipePath, fallbackReason: reason });
      };

      const timer = setTimeout(() => {
        fail(`Timed out connecting to daemon pipe ${target.pipePath}`);
      }, connectTimeoutMs);
      timer.unref?.();

      const onData = (chunk: Buffer) => {
        let frames: BridgeDecodedFrame[];
        try {
          frames = decoder.push(chunk);
        } catch (err) {
          fail(err instanceof Error ? err.message : String(err));
          return;
        }
        const ack = frames[0];
        if (!ack) return;
        if (ack.meta.kind !== "handshake_ack" || ack.meta.ok !== true) {
          fail(
            typeof ack.meta.error === "string"
              ? `Handshake rejected: ${ack.meta.error}`
              : "Handshake rejected",
          );
          return;
        }
        settled = true;
        clearTimeout(timer);
        sock.removeListener("data", onData);
        sock.removeListener("error", onError);
        sock.removeListener("close", onClose);
        attachActiveSocket(sock, decoder);
        // Handle any trailing frames received in the same chunk as handshake_ack.
        for (let i = 1; i < frames.length; i++) {
          const f = frames[i]!;
          if (f.meta.kind === "rpc_request") {
            const req = f.meta.request as DaemonRpcRequest | undefined;
            if (req && typeof req.id === "string" && typeof req.method === "string") {
              void handleRpcRequest(sock, req, f.body);
            }
          }
        }
        log("INFO", `Connected thin bridge (${instanceId}) to daemon pipe ${target.pipePath}`);
        resolveConn({ connected: true, pipePath: target.pipePath });
      };

      const onError = (err: Error) => fail(err.message);
      const onClose = () => fail("Daemon closed connection during handshake");

      sock.on("data", onData);
      sock.once("error", onError);
      sock.once("close", onClose);
      sock.once("connect", () => {
        const uin = options.native?.currentAccount?.uin ?? currentIdentity.uin;
        const uid = options.native?.currentAccount?.uid ?? currentIdentity.uid;
        const hs = encodeBridgeFrame(
          FRAME_JSON,
          {
            kind: "handshake",
            role: "bridge",
            token: target.token,
            instanceId,
            pid,
            mode,
            ...(uin ? { uin } : {}),
            ...(uid ? { uid } : {}),
            capabilities,
            ...(options.native ? { services: options.native.listServices() } : {}),
          },
          undefined,
          maxFrameBytes,
        );
        if (!writeRaw(sock, hs)) {
          fail("Failed to send bridge handshake frame");
        }
      });
    });
  }

  function emitEvent(
    event: string,
    payload?: unknown,
    opts?: { body?: Buffer | Uint8Array; fileRef?: DaemonFileRef },
  ): boolean {
    const type: DaemonFrameType = opts?.fileRef
      ? FRAME_FILE_REF
      : opts?.body
        ? FRAME_BINARY
        : FRAME_JSON;
    const meta: Record<string, unknown> = {
      kind: "event",
      event,
      instanceId,
      timestamp: Date.now(),
      ...(payload !== undefined ? { payload } : {}),
      ...(opts?.fileRef ? { fileRef: opts.fileRef } : {}),
    };
    if (connected && socket) {
      const encoded = encodeBridgeFrame(type, meta, opts?.body, maxFrameBytes);
      if (writeRaw(socket, encoded)) return true;
    }
    enqueueFrame({ type, meta, body: opts?.body });
    return false;
  }

  async function updateIdentity(identity: {
    uin?: string;
    uid?: string;
    services?: string[];
  }): Promise<boolean> {
    if (identity.uin !== undefined) currentIdentity.uin = identity.uin;
    if (identity.uid !== undefined) currentIdentity.uid = identity.uid;
    if (!connected || !socket) {
      if (identity.uin || identity.uid) {
        emitEvent("native.login", { uin: identity.uin, uid: identity.uid });
      }
      return false;
    }
    const req: DaemonRpcRequest = {
      id: `bi-${nextIdentitySeq++}`,
      method: "bridge.updateIdentity",
      params: identity,
    };
    return writeRaw(
      socket,
      encodeBridgeFrame(FRAME_JSON, { kind: "rpc_request", request: req }, undefined, maxFrameBytes),
    );
  }

  function disconnect(): void {
    manuallyDisconnected = true;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
    connected = false;
    const sock = socket;
    socket = undefined;
    if (sock && !sock.destroyed) {
      try {
        sock.destroy();
      } catch {
        // Ignore
      }
    }
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    disconnect();
    ringBuffer.length = 0;
  }

  return {
    instanceId,
    get connected() {
      return connected;
    },
    get bufferedEventCount() {
      return ringBuffer.length;
    },
    get droppedEventCount() {
      return droppedEventCount;
    },
    connect,
    emitEvent,
    updateIdentity,
    disconnect,
    dispose,
  };
}

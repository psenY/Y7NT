/**
 * Named-Pipe / Unix Domain Socket transport & binary framing codec for `@y7nt/daemon`.
 *
 * Wire frame format:
 *   [1B type][4B uint32BE metaLen][4B uint32BE bodyLen][metaUTF8][rawBinaryBody]
 *
 * Frame types:
 *   - FRAME_JSON (0x01): UTF-8 JSON control/RPC/event envelope, empty body.
 *   - FRAME_BINARY (0x02): UTF-8 JSON metadata + raw binary Buffer/Uint8Array (zero Base64!).
 *   - FRAME_FILE_REF (0x03): UTF-8 JSON metadata carrying a `DaemonFileRef` descriptor.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import net, { type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  DAEMON_DEFAULT_MAX_FRAME_BYTES,
  DAEMON_FRAME_HEADER_SIZE,
  DAEMON_STATE_FILENAME,
  FRAME_BINARY,
  FRAME_FILE_REF,
  FRAME_JSON,
  type DaemonEndpoint,
  type DaemonFileRef,
  type DaemonFrameType,
  type DaemonRpcRequest,
  type DaemonRpcResponse,
  type DaemonStateFile,
} from "@y7nt/sdk";

export {
  DAEMON_DEFAULT_MAX_FRAME_BYTES,
  DAEMON_FRAME_HEADER_SIZE,
  DAEMON_STATE_FILENAME,
  FRAME_BINARY,
  FRAME_FILE_REF,
  FRAME_JSON,
};

/** Computes a stable 12-hex-char SHA-256 fingerprint for a profile root path. */
export function hashProfileRoot(
  profileRoot: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const slashed = resolve(profileRoot).replace(/\\/g, "/");
  const normalized = platform === "win32" ? slashed.toLowerCase() : slashed;
  return createHash("sha256").update(normalized, "utf8").digest("hex").slice(0, 12);
}

/**
 * Resolves the OS-appropriate local IPC endpoint for a given profile root.
 * - Windows: `\\.\pipe\y7nt-daemon-<sha256-12>`
 * - POSIX: `<profile>/.cache/y7nt-daemon.sock` (falls back to `<tmpdir>/y7nt-daemon-<sha256-12>.sock` if >100 bytes)
 */
export function resolveDaemonPipePath(
  profileRoot: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const absProfile = resolve(profileRoot);
  const digest = hashProfileRoot(absProfile, platform);
  if (platform === "win32") {
    return `\\\\.\\pipe\\y7nt-daemon-${digest}`;
  }
  const preferred = join(absProfile, ".cache", "y7nt-daemon.sock");
  if (Buffer.byteLength(preferred, "utf8") <= 100) {
    return preferred;
  }
  return join(tmpdir(), `y7nt-daemon-${digest}.sock`);
}

/** Resolves full endpoint descriptor including state file location. */
export function resolveDaemonEndpoint(
  profileRoot: string,
  options: { pipePath?: string; statePath?: string; platform?: NodeJS.Platform } = {},
): DaemonEndpoint {
  const absProfile = resolve(profileRoot);
  const platform = options.platform ?? process.platform;
  const pipePath = options.pipePath ?? resolveDaemonPipePath(absProfile, platform);
  const statePath =
    options.statePath ?? join(absProfile, "configs", DAEMON_STATE_FILENAME);
  const transport: "pipe" | "unix" =
    pipePath.startsWith("\\\\.\\pipe\\") || platform === "win32" ? "pipe" : "unix";
  return {
    transport,
    path: pipePath,
    profileRoot: absProfile,
    statePath,
  };
}

/** Generates a 256-bit CSPRNG handshake token (base64url). */
export function generateHandshakeToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** Constant-time token verification via `crypto.timingSafeEqual`. */
export function verifyHandshakeToken(expected: string, actual: unknown): boolean {
  if (!expected || typeof actual !== "string" || actual.length === 0) {
    return false;
  }
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export const DAEMON_DEFAULT_MAX_META_BYTES = 1024 * 1024; // 1 MiB

function assertPositiveFiniteInt(value: number, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a finite number > 0, got ${String(value)}`);
  }
  return Math.trunc(value);
}

/** Validates a `DaemonFileRef` descriptor, rejecting NUL bytes and path traversal. */
export function isValidFileRef(value: unknown): value is DaemonFileRef {
  if (!value || typeof value !== "object") return false;
  const ref = value as Record<string, unknown>;
  if (typeof ref.path !== "string" || ref.path.length === 0) return false;
  if (ref.path.includes("\0")) return false;
  if (ref.path.split(/[\\/]+/).some((seg) => seg === "..")) return false;
  if (typeof ref.size !== "number" || !Number.isFinite(ref.size) || ref.size < 0) return false;
  if (ref.mime !== undefined && typeof ref.mime !== "string") return false;
  if (ref.sha256 !== undefined && (typeof ref.sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(ref.sha256))) {
    return false;
  }
  return true;
}

export class FrameDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FrameDecodeError";
  }
}

export interface DecodedFrame {
  readonly type: DaemonFrameType;
  readonly meta: Record<string, unknown>;
  readonly body: Buffer;
  readonly byteLength: number;
}

function isValidFrameType(value: number): value is DaemonFrameType {
  return value === FRAME_JSON || value === FRAME_BINARY || value === FRAME_FILE_REF;
}

function toZeroCopyBuffer(data: Buffer | Uint8Array | undefined): Buffer {
  if (!data || data.byteLength === 0) return Buffer.alloc(0);
  if (Buffer.isBuffer(data)) return data;
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

/**
 * Encodes a length-prefixed binary frame:
 *   `[1B type][4B uint32BE metaLen][4B uint32BE bodyLen][metaUTF8][rawBinaryBody]`
 */
export function encodeFrame(
  type: DaemonFrameType,
  meta: Record<string, unknown>,
  body?: Buffer | Uint8Array,
  maxFrameBytes: number = DAEMON_DEFAULT_MAX_FRAME_BYTES,
): Buffer {
  const limit = assertPositiveFiniteInt(maxFrameBytes, "maxFrameBytes");
  if (!isValidFrameType(type)) {
    throw new FrameDecodeError(`Invalid daemon frame type: 0x${Number(type).toString(16)}`);
  }
  const metaBuf = Buffer.from(JSON.stringify(meta), "utf8");
  const bodyBuf = toZeroCopyBuffer(body);
  const payloadBytes = metaBuf.length + bodyBuf.length;
  if (payloadBytes > limit) {
    throw new FrameDecodeError(
      `Frame payload size ${payloadBytes} exceeds maxFrameBytes ${limit}`,
    );
  }
  const header = Buffer.allocUnsafe(DAEMON_FRAME_HEADER_SIZE);
  header[0] = type;
  header.writeUInt32BE(metaBuf.length, 1);
  header.writeUInt32BE(bodyBuf.length, 5);
  return bodyBuf.length > 0
    ? Buffer.concat([header, metaBuf, bodyBuf], DAEMON_FRAME_HEADER_SIZE + payloadBytes)
    : Buffer.concat([header, metaBuf], DAEMON_FRAME_HEADER_SIZE + metaBuf.length);
}

/**
 * Writes a frame using `socket.cork()` + vectored writes to avoid copying
 * large binary payloads with `Buffer.concat`.
 */
export function writeFrameVectored(
  socket: Socket,
  type: DaemonFrameType,
  meta: Record<string, unknown>,
  body?: Buffer | Uint8Array,
  maxFrameBytes: number = DAEMON_DEFAULT_MAX_FRAME_BYTES,
): boolean {
  if (socket.destroyed || !socket.writable) return false;
  const limit = assertPositiveFiniteInt(maxFrameBytes, "maxFrameBytes");
  if (!isValidFrameType(type)) {
    throw new FrameDecodeError(`Invalid daemon frame type: 0x${Number(type).toString(16)}`);
  }
  const metaBuf = Buffer.from(JSON.stringify(meta), "utf8");
  const bodyBuf = toZeroCopyBuffer(body);
  const payloadBytes = metaBuf.length + bodyBuf.length;
  if (payloadBytes > limit) {
    throw new FrameDecodeError(
      `Frame payload size ${payloadBytes} exceeds maxFrameBytes ${limit}`,
    );
  }
  const header = Buffer.allocUnsafe(DAEMON_FRAME_HEADER_SIZE);
  header[0] = type;
  header.writeUInt32BE(metaBuf.length, 1);
  header.writeUInt32BE(bodyBuf.length, 5);
  try {
    socket.cork();
    socket.write(header);
    if (metaBuf.length > 0) socket.write(metaBuf);
    if (bodyBuf.length > 0) socket.write(bodyBuf);
    return true;
  } catch {
    return false;
  } finally {
    try {
      socket.uncork();
    } catch {
      // Ignore uncork failures on closing socket.
    }
  }
}

/** Convenience helper for `FRAME_JSON`. */
export function encodeJsonFrame(
  meta: Record<string, unknown>,
  maxFrameBytes?: number,
): Buffer {
  return encodeFrame(FRAME_JSON, meta, undefined, maxFrameBytes);
}

/** Convenience helper for raw zero-Base64 `FRAME_BINARY`. */
export function encodeBinaryFrame(
  meta: Record<string, unknown>,
  body: Buffer | Uint8Array,
  maxFrameBytes?: number,
): Buffer {
  return encodeFrame(FRAME_BINARY, meta, body, maxFrameBytes);
}

/** Convenience helper for `FRAME_FILE_REF`. */
export function encodeFileRefFrame(
  fileRef: DaemonFileRef,
  meta: Record<string, unknown> = {},
  maxFrameBytes?: number,
): Buffer {
  if (!isValidFileRef(fileRef)) {
    throw new FrameDecodeError("Invalid DaemonFileRef descriptor");
  }
  return encodeFrame(
    FRAME_FILE_REF,
    { ...meta, fileRef },
    undefined,
    maxFrameBytes,
  );
}

/**
 * Streaming binary frame decoder that handles arbitrary TCP/pipe chunk splits
 * (including byte-by-byte headers) and multiple coalesced frames per chunk.
 * Enforces `maxFrameBytes` before attempting full frame allocation.
 */
export class FrameDecoder {
  public readonly maxFrameBytes: number;
  public readonly maxMetaBytes: number;
  private chunks: Buffer[] = [];
  private bufferedLength = 0;

  constructor(
    maxFrameBytes: number = DAEMON_DEFAULT_MAX_FRAME_BYTES,
    maxMetaBytes: number = DAEMON_DEFAULT_MAX_META_BYTES,
  ) {
    this.maxFrameBytes = assertPositiveFiniteInt(maxFrameBytes, "maxFrameBytes");
    const validatedMeta = assertPositiveFiniteInt(maxMetaBytes, "maxMetaBytes");
    this.maxMetaBytes = Math.min(validatedMeta, this.maxFrameBytes);
  }

  /** Resets internal stream buffer (e.g. after fatal error). */
  reset(): void {
    this.chunks = [];
    this.bufferedLength = 0;
  }

  /** Returns and clears any unconsumed buffered bytes (e.g. after handshake upgrade). */
  drainRemainder(): Buffer {
    if (this.bufferedLength === 0) return Buffer.alloc(0);
    const out =
      this.chunks.length === 1
        ? this.chunks[0]!
        : Buffer.concat(this.chunks, this.bufferedLength);
    this.reset();
    return out;
  }

  private peekHeader(): Buffer {
    const first = this.chunks[0]!;
    if (first.length >= DAEMON_FRAME_HEADER_SIZE) {
      return first;
    }
    const header = Buffer.allocUnsafe(DAEMON_FRAME_HEADER_SIZE);
    let offset = 0;
    for (const chunk of this.chunks) {
      const need = DAEMON_FRAME_HEADER_SIZE - offset;
      const take = Math.min(need, chunk.length);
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
      if (take === head.length) {
        this.chunks.shift();
      } else {
        this.chunks[0] = head.subarray(take);
      }
    }
    this.bufferedLength -= length;
    return out;
  }

  /** Pushes a raw chunk from a stream/socket and returns all completed frames. */
  push(chunk: Buffer | Uint8Array): DecodedFrame[] {
    const buf = toZeroCopyBuffer(chunk);
    if (buf.length === 0) return [];
    this.chunks.push(buf);
    this.bufferedLength += buf.length;

    const frames: DecodedFrame[] = [];
    while (this.bufferedLength >= DAEMON_FRAME_HEADER_SIZE) {
      const header = this.peekHeader();
      const rawType = header[0]!;
      if (!isValidFrameType(rawType)) {
        this.reset();
        throw new FrameDecodeError(`Unknown daemon frame type: 0x${rawType.toString(16)}`);
      }
      const metaLen = header.readUInt32BE(1);
      const bodyLen = header.readUInt32BE(5);
      const payloadBytes = metaLen + bodyLen;
      if (metaLen > this.maxMetaBytes) {
        this.reset();
        throw new FrameDecodeError(
          `Incoming frame metadata (${metaLen} bytes) exceeds maxMetaBytes (${this.maxMetaBytes})`,
        );
      }
      if (
        !Number.isSafeInteger(payloadBytes) ||
        metaLen > this.maxFrameBytes ||
        bodyLen > this.maxFrameBytes ||
        payloadBytes > this.maxFrameBytes
      ) {
        this.reset();
        throw new FrameDecodeError(
          `Incoming frame payload (${payloadBytes} bytes) exceeds maxFrameBytes (${this.maxFrameBytes})`,
        );
      }
      const totalLen = DAEMON_FRAME_HEADER_SIZE + payloadBytes;
      if (this.bufferedLength < totalLen) {
        break;
      }

      this.consume(DAEMON_FRAME_HEADER_SIZE);
      const metaBuf = this.consume(metaLen);
      const bodyBuf = this.consume(bodyLen);

      let parsedMeta: unknown;
      try {
        parsedMeta = JSON.parse(metaBuf.toString("utf8"));
      } catch (err) {
        this.reset();
        throw new FrameDecodeError(
          `Malformed JSON frame metadata: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      if (!parsedMeta || typeof parsedMeta !== "object" || Array.isArray(parsedMeta)) {
        this.reset();
        throw new FrameDecodeError("Frame metadata must be a JSON object");
      }
      const meta = parsedMeta as Record<string, unknown>;
      if (rawType === FRAME_FILE_REF && !isValidFileRef(meta.fileRef)) {
        this.reset();
        throw new FrameDecodeError("FRAME_FILE_REF missing valid meta.fileRef descriptor");
      }

      frames.push({
        type: rawType,
        meta,
        body: bodyBuf,
        byteLength: totalLen,
      });
    }
    return frames;
  }
}

/** Atomically persists `y7nt-daemon.json` with POSIX `0o600` permissions. */
export function writeDaemonStateAtomic(statePath: string, state: DaemonStateFile): void {
  const dir = dirname(statePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(
    dir,
    `.y7nt-daemon.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    writeFileSync(tmpPath, JSON.stringify(state, null, 2), { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(tmpPath, 0o600);
    } catch {
      // Windows ACLs govern file access; ignore chmod failures.
    }
    renameSync(tmpPath, statePath);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error.
    }
    throw err;
  }
}

/** Reads `y7nt-daemon.json` if present and syntactically valid. */
export function readDaemonState(statePath: string): DaemonStateFile | undefined {
  try {
    if (!existsSync(statePath)) return undefined;
    const raw = JSON.parse(readFileSync(statePath, "utf8")) as Partial<DaemonStateFile>;
    if (
      typeof raw.pipePath !== "string" ||
      typeof raw.token !== "string" ||
      typeof raw.pid !== "number"
    ) {
      return undefined;
    }
    return raw as DaemonStateFile;
  } catch {
    return undefined;
  }
}

/** Removes `y7nt-daemon.json`, optionally guarding on matching PID. */
export function removeDaemonState(statePath: string, expectedPid?: number): boolean {
  try {
    if (!existsSync(statePath)) return false;
    if (expectedPid !== undefined) {
      const current = readDaemonState(statePath);
      if (current && current.pid !== expectedPid) return false;
    }
    unlinkSync(statePath);
    return true;
  } catch {
    return false;
  }
}

/** Checks whether a PID appears alive using signal 0. */
export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === "EPERM";
  }
}

/** Safely writes an encoded frame to a socket if writable. */
export function writeFrame(socket: Socket, frame: Buffer): boolean {
  if (socket.destroyed || !socket.writable) return false;
  try {
    socket.write(frame);
    return true;
  } catch {
    return false;
  }
}

export interface DaemonClientOptions {
  pipePath: string;
  token: string;
  role?: "client" | "bridge";
  instanceId?: string;
  pid?: number;
  uin?: string;
  uid?: string;
  mode?: "gui" | "headless";
  capabilities?: string[];
  services?: string[];
  maxFrameBytes?: number;
  connectTimeoutMs?: number;
}

export interface DaemonClientFrameEvent {
  type: DaemonFrameType;
  meta: Record<string, unknown>;
  body: Buffer;
}

interface PendingRpc {
  resolve: (value: { response: DaemonRpcResponse; body: Buffer }) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Framed Named-Pipe / UDS client speaking the Y7NT daemon protocol.
 * Used by `@y7nt/cli` and daemon integration tests.
 */
export class DaemonPipeClient {
  public readonly pipePath: string;
  public readonly maxFrameBytes: number;
  private readonly socket: Socket;
  private readonly decoder: FrameDecoder;
  private readonly pending = new Map<string, PendingRpc>();
  private readonly eventListeners = new Set<(frame: DaemonClientFrameEvent) => void>();
  private readonly requestHandlers = new Set<
    (req: DaemonRpcRequest, frame: DaemonClientFrameEvent) => Promise<{ result?: unknown; body?: Buffer; fileRef?: DaemonFileRef }> | { result?: unknown; body?: Buffer; fileRef?: DaemonFileRef }
  >();
  private nextReqSeq = 1;
  private closed = false;

  private constructor(socket: Socket, pipePath: string, maxFrameBytes: number) {
    this.socket = socket;
    this.pipePath = pipePath;
    this.maxFrameBytes = maxFrameBytes;
    this.decoder = new FrameDecoder(maxFrameBytes);
    this.attachListeners();
  }

  get isConnected(): boolean {
    return !this.closed && !this.socket.destroyed;
  }

  private attachListeners(): void {
    this.socket.on("data", (chunk: Buffer) => {
      let frames: DecodedFrame[];
      try {
        frames = this.decoder.push(chunk);
      } catch (err) {
        this.failAll(err instanceof Error ? err : new Error(String(err)));
        this.close();
        return;
      }
      for (const frame of frames) {
        this.handleFrame(frame);
      }
    });

    this.socket.on("close", () => {
      this.closed = true;
      this.failAll(new Error("Daemon pipe connection closed"));
    });

    this.socket.on("error", (err) => {
      this.failAll(err instanceof Error ? err : new Error(String(err)));
    });
  }

  private handleFrame(frame: DecodedFrame): void {
    const kind = frame.meta.kind;
    if (kind === "ping") {
      writeFrame(
        this.socket,
        encodeJsonFrame({ kind: "pong", timestamp: Date.now() }, this.maxFrameBytes),
      );
      return;
    }
    if (kind === "rpc_response") {
      const response = frame.meta.response as DaemonRpcResponse | undefined;
      if (response && typeof response.id === "string") {
        const entry = this.pending.get(response.id);
        if (entry) {
          this.pending.delete(response.id);
          clearTimeout(entry.timer);
          entry.resolve({ response, body: frame.body });
        }
      }
      return;
    }
    if (kind === "rpc_request") {
      const req = frame.meta.request as DaemonRpcRequest | undefined;
      if (req && typeof req.id === "string" && typeof req.method === "string") {
        void this.dispatchIncomingRpc(req, frame);
      }
      return;
    }
    for (const listener of this.eventListeners) {
      try {
        listener({ type: frame.type, meta: frame.meta, body: frame.body });
      } catch {
        // Isolate listener error
      }
    }
  }

  private async dispatchIncomingRpc(
    req: DaemonRpcRequest,
    frame: DecodedFrame,
  ): Promise<void> {
    const handlers = [...this.requestHandlers];
    if (handlers.length === 0) {
      writeFrame(
        this.socket,
        encodeJsonFrame(
          {
            kind: "rpc_response",
            response: {
              id: req.id,
              ok: false,
              error: { code: -32601, message: `No handler for method "${req.method}"` },
            },
          },
          this.maxFrameBytes,
        ),
      );
      return;
    }
    const handler = handlers[handlers.length - 1]!;
    try {
      const out = await handler(req, { type: frame.type, meta: frame.meta, body: frame.body });
      if (out.fileRef) {
        writeFrame(
          this.socket,
          encodeFileRefFrame(
            out.fileRef,
            {
              kind: "rpc_response",
              response: { id: req.id, ok: true, result: out.result ?? { fileRef: out.fileRef } },
            },
            this.maxFrameBytes,
          ),
        );
      } else if (out.body && out.body.length > 0) {
        writeFrameVectored(
          this.socket,
          FRAME_BINARY,
          {
            kind: "rpc_response",
            response: { id: req.id, ok: true, result: out.result },
          },
          out.body,
          this.maxFrameBytes,
        );
      } else {
        writeFrame(
          this.socket,
          encodeJsonFrame(
            {
              kind: "rpc_response",
              response: { id: req.id, ok: true, result: out.result },
            },
            this.maxFrameBytes,
          ),
        );
      }
    } catch (err) {
      try {
        writeFrame(
          this.socket,
          encodeJsonFrame(
            {
              kind: "rpc_response",
              response: {
                id: req.id,
                ok: false,
                error: {
                  code: -32000,
                  message: err instanceof Error ? err.message : String(err),
                },
              },
            },
            this.maxFrameBytes,
          ),
        );
      } catch {
        // Ignore encoding error on closing/oversized response.
      }
    }
  }

  private failAll(err: Error): void {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(err);
    }
  }

  onEvent(listener: (frame: DaemonClientFrameEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  /**
   * Registers an RPC request handler. If multiple handlers are registered,
   * the most recently registered handler takes precedence (restoring the prior
   * handler when its disposer is called).
   */
  onRequest(
    handler: (
      req: DaemonRpcRequest,
      frame: DaemonClientFrameEvent,
    ) =>
      | Promise<{ result?: unknown; body?: Buffer; fileRef?: DaemonFileRef }>
      | { result?: unknown; body?: Buffer; fileRef?: DaemonFileRef },
  ): () => void {
    this.requestHandlers.add(handler);
    return () => {
      this.requestHandlers.delete(handler);
    };
  }

  sendEvent(
    event: string,
    payload?: unknown,
    options?: { body?: Buffer | Uint8Array; fileRef?: DaemonFileRef; meta?: Record<string, unknown> },
  ): boolean {
    const baseMeta: Record<string, unknown> = {
      ...options?.meta,
      kind: "event",
      event,
      timestamp: Date.now(),
      ...(payload !== undefined ? { payload } : {}),
    };
    if (options?.fileRef) {
      return writeFrame(this.socket, encodeFileRefFrame(options.fileRef, baseMeta, this.maxFrameBytes));
    }
    if (options?.body) {
      return writeFrame(this.socket, encodeBinaryFrame(baseMeta, options.body, this.maxFrameBytes));
    }
    return writeFrame(this.socket, encodeJsonFrame(baseMeta, this.maxFrameBytes));
  }

  callRaw<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    options?: {
      targetInstanceId?: string;
      targetUin?: string;
      timeoutMs?: number;
      body?: Buffer | Uint8Array;
      fileRef?: DaemonFileRef;
    },
  ): Promise<{ result: T; body: Buffer }> {
    if (!this.isConnected) {
      return Promise.reject(new Error("Daemon pipe client is not connected"));
    }
    const id = `c-${this.nextReqSeq++}`;
    const timeoutMs = options?.timeoutMs ?? 10_000;
    const request: DaemonRpcRequest = {
      id,
      method,
      ...(params !== undefined ? { params } : {}),
      ...(options?.targetInstanceId ? { targetInstanceId: options.targetInstanceId } : {}),
      ...(options?.targetUin ? { targetUin: options.targetUin } : {}),
      timeoutMs,
    };

    const meta: Record<string, unknown> = { kind: "rpc_request", request };
    let frame: Buffer;
    if (options?.fileRef) {
      frame = encodeFileRefFrame(options.fileRef, meta, this.maxFrameBytes);
    } else if (options?.body) {
      frame = encodeBinaryFrame(meta, options.body, this.maxFrameBytes);
    } else {
      frame = encodeJsonFrame(meta, this.maxFrameBytes);
    }

    return new Promise((resolveCall, rejectCall) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectCall(new Error(`Daemon RPC "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();

      this.pending.set(id, {
        resolve: ({ response, body }) => {
          if (!response.ok) {
            rejectCall(
              new Error(
                response.error?.message ?? `Daemon RPC "${method}" failed`,
              ),
            );
            return;
          }
          resolveCall({ result: response.result as T, body });
        },
        reject: rejectCall,
        timer,
      });

      if (!writeFrame(this.socket, frame)) {
        this.pending.delete(id);
        clearTimeout(timer);
        rejectCall(new Error("Failed to write RPC frame to daemon pipe"));
      }
    });
  }

  async call<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    options?: {
      targetInstanceId?: string;
      targetUin?: string;
      timeoutMs?: number;
      body?: Buffer | Uint8Array;
      fileRef?: DaemonFileRef;
    },
  ): Promise<T> {
    const out = await this.callRaw<T>(method, params, options);
    return out.result;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.failAll(new Error("Daemon pipe client closed"));
    try {
      this.socket.destroy();
    } catch {
      // Ignore
    }
  }

  /** Connects to the daemon pipe and completes the CSPRNG handshake. */
  static connect(options: DaemonClientOptions): Promise<DaemonPipeClient> {
    const maxFrameBytes = options.maxFrameBytes ?? DAEMON_DEFAULT_MAX_FRAME_BYTES;
    const connectTimeoutMs = options.connectTimeoutMs ?? 5_000;

    return new Promise((resolveConn, rejectConn) => {
      let settled = false;
      const socket = net.createConnection(options.pipePath);
      const handshakeDecoder = new FrameDecoder(maxFrameBytes);

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.removeAllListeners();
        try {
          socket.destroy();
        } catch {
          // Ignore
        }
        rejectConn(err);
      };

      const timer = setTimeout(() => {
        fail(new Error(`Timed out connecting to daemon pipe ${options.pipePath}`));
      }, connectTimeoutMs);
      timer.unref?.();

      const onData = (chunk: Buffer) => {
        let frames: DecodedFrame[];
        try {
          frames = handshakeDecoder.push(chunk);
        } catch (err) {
          fail(err instanceof Error ? err : new Error(String(err)));
          return;
        }
        const ack = frames[0];
        if (!ack) return;
        if (ack.meta.kind !== "handshake_ack" || ack.meta.ok !== true) {
          fail(
            new Error(
              typeof ack.meta.error === "string"
                ? `Daemon handshake rejected: ${ack.meta.error}`
                : "Daemon handshake rejected",
            ),
          );
          return;
        }
        settled = true;
        clearTimeout(timer);
        socket.removeListener("data", onData);
        socket.removeListener("error", onError);
        socket.removeListener("close", onClose);
        const client = new DaemonPipeClient(socket, options.pipePath, maxFrameBytes);
        // Process any trailing frames received in the same chunk as handshake_ack.
        for (let i = 1; i < frames.length; i++) {
          client.handleFrame(frames[i]!);
        }
        resolveConn(client);
      };

      const onError = (err: Error) => fail(err);
      const onClose = () => fail(new Error("Daemon closed connection during handshake"));

      socket.on("data", onData);
      socket.once("error", onError);
      socket.once("close", onClose);
      socket.once("connect", () => {
        const hs = encodeJsonFrame(
          {
            kind: "handshake",
            token: options.token,
            role: options.role ?? "client",
            ...(options.instanceId ? { instanceId: options.instanceId } : {}),
            pid: options.pid ?? process.pid,
            ...(options.uin ? { uin: options.uin } : {}),
            ...(options.uid ? { uid: options.uid } : {}),
            mode: options.mode ?? "headless",
            capabilities: options.capabilities ?? ["native", "ipc", "binary", "file-ref"],
            ...(options.services ? { services: options.services } : {}),
          },
          maxFrameBytes,
        );
        if (!writeFrame(socket, hs)) {
          fail(new Error("Failed to send handshake frame"));
        }
      });
    });
  }
}

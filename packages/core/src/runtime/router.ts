/**
 * Pure Node (`node:http`) unified local host router for Y7NT plugins.
 *
 * Security invariants:
 * - Defaults strictly to `127.0.0.1` loopback binding.
 * - CSPRNG Bearer token authentication verified with `crypto.timingSafeEqual`.
 * - Path-traversal-safe static file serving (normalizes + realpath containment).
 * - Pure Node RFC 6455 WebSocket upgrade & framing (text/binary/ping/pong/close).
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { realpathSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { extname, isAbsolute, normalize, relative, resolve, sep } from "node:path";
import type {
  EffectDisposer,
  HttpMethod,
  PluginRouter,
  RouteHandler,
  RouteOptions,
  RouterRequest,
  RouterResponse,
  WsConnection,
  WsHandler,
} from "@y7nt/sdk";

// ---------------------------------------------------------------------------
// Token & Auth helpers
// ---------------------------------------------------------------------------

export function generateBearerToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function timingSafeEqualToken(expected: string, actual: string): boolean {
  if (!expected || !actual) return false;
  // Hash both values to fixed-size 32-byte digests so length mismatch never early-returns.
  const a = createHash("sha256").update(expected, "utf8").digest();
  const b = createHash("sha256").update(actual, "utf8").digest();
  return timingSafeEqual(a, b);
}

export function extractBearerToken(
  authHeader: string | string[] | undefined,
): string | undefined {
  const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (!raw) return undefined;
  const match = /^Bearer\s+(\S+)$/i.exec(raw.trim());
  return match?.[1];
}

// ---------------------------------------------------------------------------
// Pure Node RFC 6455 WebSocket Helpers
// ---------------------------------------------------------------------------

export const WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export const WS_OPCODE = {
  CONTINUATION: 0x0,
  TEXT: 0x1,
  BINARY: 0x2,
  CLOSE: 0x8,
  PING: 0x9,
  PONG: 0xa,
} as const;

export function computeWebSocketAccept(clientKey: string): string {
  return createHash("sha1")
    .update(clientKey.trim() + WS_MAGIC_GUID, "utf8")
    .digest("base64");
}

export function encodeWsFrame(
  payload: Uint8Array | string,
  opcode: number = WS_OPCODE.TEXT,
): Buffer {
  const data = typeof payload === "string" ? Buffer.from(payload, "utf8") : Buffer.from(payload);
  const len = data.length;

  let header: Buffer;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, data]);
}

export function encodeWsCloseFrame(code = 1000, reason = ""): Buffer {
  const reasonBuf = Buffer.from(reason, "utf8");
  const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
  payload.writeUInt16BE(code, 0);
  reasonBuf.copy(payload, 2);
  return encodeWsFrame(payload, WS_OPCODE.CLOSE);
}

export interface DecodedWsFrame {
  fin: boolean;
  opcode: number;
  payload: Buffer;
}

export class WsFrameDecoder {
  private buffer: Buffer = Buffer.alloc(0);
  private readonly maxPayloadBytes: number;

  constructor(maxPayloadBytes = 16 * 1024 * 1024) {
    this.maxPayloadBytes = maxPayloadBytes;
  }

  push(chunk: Buffer): DecodedWsFrame[] {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const frames: DecodedWsFrame[] = [];

    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0]!;
      const b1 = this.buffer[1]!;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) break;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) break;
        const bigLen = this.buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(this.maxPayloadBytes)) {
          throw new Error(`WebSocket frame exceeds max payload size (${this.maxPayloadBytes})`);
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > this.maxPayloadBytes) {
        throw new Error(`WebSocket frame exceeds max payload size (${this.maxPayloadBytes})`);
      }

      const maskLen = masked ? 4 : 0;
      const totalLen = offset + maskLen + payloadLen;
      if (this.buffer.length < totalLen) break;

      const payload = Buffer.allocUnsafe(payloadLen);
      if (masked) {
        const maskOffset = offset;
        const dataOffset = offset + 4;
        for (let i = 0; i < payloadLen; i++) {
          payload[i] = this.buffer[dataOffset + i]! ^ this.buffer[maskOffset + (i & 3)]!;
        }
      } else {
        this.buffer.copy(payload, 0, offset, offset + payloadLen);
      }

      this.buffer = this.buffer.subarray(totalLen);
      frames.push({ fin, opcode, payload });
    }

    return frames;
  }
}

export const WS_MAX_CONTROL_PAYLOAD_BYTES = 125;

export function attachWsConnection(
  socket: Duplex,
  meta: {
    id: string;
    path: string;
    query: Record<string, string | string[]>;
    headers: Record<string, string | string[] | undefined>;
    authenticated: boolean;
    maxPayloadBytes?: number;
  },
): WsConnection {
  const messageHandlers = new Set<(data: string | Uint8Array, isBinary: boolean) => void>();
  const closeHandlers = new Set<(code: number, reason: string) => void>();
  const errorHandlers = new Set<(err: Error) => void>();
  const pongHandlers = new Set<(data: Uint8Array) => void>();
  const decoder = new WsFrameDecoder(meta.maxPayloadBytes);
  let closed = false;
  let closing = false;
  let fragOpcode = 0;
  let fragChunks: Buffer[] = [];

  const emitError = (err: Error): void => {
    for (const h of [...errorHandlers]) {
      try {
        h(err);
      } catch {
        // Isolate subscriber faults
      }
    }
  };

  const toControlPayload = (data?: Uint8Array | string): Buffer => {
    if (data === undefined) return Buffer.alloc(0);
    const buf = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
    if (buf.length > WS_MAX_CONTROL_PAYLOAD_BYTES) {
      throw new RangeError(
        `WebSocket control frame payload must not exceed ${WS_MAX_CONTROL_PAYLOAD_BYTES} bytes`,
      );
    }
    return buf;
  };

  const onData = (chunk: Buffer): void => {
    if (closed) return;
    let frames: DecodedWsFrame[];
    try {
      frames = decoder.push(chunk);
    } catch (err) {
      emitError(err instanceof Error ? err : new Error(String(err)));
      conn.close(1009, "Message too big");
      return;
    }

    for (const frame of frames) {
      switch (frame.opcode) {
        case WS_OPCODE.PING: {
          if (!socket.destroyed) {
            socket.write(encodeWsFrame(frame.payload, WS_OPCODE.PONG));
          }
          break;
        }
        case WS_OPCODE.PONG: {
          for (const h of [...pongHandlers]) {
            try {
              h(frame.payload);
            } catch (err) {
              emitError(err instanceof Error ? err : new Error(String(err)));
            }
          }
          break;
        }
        case WS_OPCODE.CLOSE: {
          const code = frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 1000;
          const reason =
            frame.payload.length > 2 ? frame.payload.subarray(2).toString("utf8") : "";
          closing = true;
          if (!socket.destroyed) {
            socket.write(encodeWsCloseFrame(code, reason));
            socket.end();
          }
          finalizeClose(code, reason);
          return;
        }
        case WS_OPCODE.TEXT:
        case WS_OPCODE.BINARY: {
          if (frame.fin) {
            const isBinary = frame.opcode === WS_OPCODE.BINARY;
            const value: string | Uint8Array = isBinary
              ? frame.payload
              : frame.payload.toString("utf8");
            for (const h of [...messageHandlers]) {
              try {
                h(value, isBinary);
              } catch (err) {
                emitError(err instanceof Error ? err : new Error(String(err)));
              }
            }
          } else {
            fragOpcode = frame.opcode;
            fragChunks = [frame.payload];
          }
          break;
        }
        case WS_OPCODE.CONTINUATION: {
          if (fragOpcode === 0) break;
          fragChunks.push(frame.payload);
          if (frame.fin) {
            const combined = Buffer.concat(fragChunks);
            const isBinary = fragOpcode === WS_OPCODE.BINARY;
            fragOpcode = 0;
            fragChunks = [];
            const value: string | Uint8Array = isBinary ? combined : combined.toString("utf8");
            for (const h of [...messageHandlers]) {
              try {
                h(value, isBinary);
              } catch (err) {
                emitError(err instanceof Error ? err : new Error(String(err)));
              }
            }
          }
          break;
        }
        default: {
          conn.close(1002, "Unsupported opcode");
          return;
        }
      }
    }
  };

  const onSocketError = (err: Error): void => {
    if (closed) return;
    emitError(err);
    finalizeClose(1006, err.message);
  };

  const onSocketClose = (): void => {
    socket.removeListener("error", onSocketError);
    finalizeClose(1006, "");
  };

  const finalizeClose = (code: number, reason: string): void => {
    if (closed) return;
    closed = true;
    closing = false;
    socket.removeListener("data", onData);
    socket.removeListener("close", onSocketClose);
    if (socket.destroyed) {
      socket.removeListener("error", onSocketError);
    }
    for (const h of [...closeHandlers]) {
      try {
        h(code, reason);
      } catch {
        // Isolate subscriber faults
      }
    }
    messageHandlers.clear();
    closeHandlers.clear();
    errorHandlers.clear();
    pongHandlers.clear();
    fragChunks = [];
  };

  const conn: WsConnection = {
    id: meta.id,
    path: meta.path,
    query: meta.query,
    headers: meta.headers,
    authenticated: meta.authenticated,
    get bufferedAmount(): number {
      return typeof socket.writableLength === "number" ? socket.writableLength : 0;
    },
    get readyState(): number {
      if (closed || socket.destroyed) return 3; // CLOSED
      if (closing || socket.writableEnded) return 2; // CLOSING
      return 1; // OPEN
    },
    send(data) {
      if (closed || closing || socket.destroyed) return;
      const isStr = typeof data === "string";
      const frame = encodeWsFrame(data, isStr ? WS_OPCODE.TEXT : WS_OPCODE.BINARY);
      socket.write(frame);
    },
    ping(data) {
      if (closed || closing || socket.destroyed) return;
      socket.write(encodeWsFrame(toControlPayload(data), WS_OPCODE.PING));
    },
    pong(data) {
      if (closed || closing || socket.destroyed) return;
      socket.write(encodeWsFrame(toControlPayload(data), WS_OPCODE.PONG));
    },
    close(code = 1000, reason = "") {
      if (closed) return;
      closing = true;
      if (!socket.destroyed) {
        socket.write(encodeWsCloseFrame(code, reason));
        socket.end();
      }
      finalizeClose(code, reason);
    },
    onMessage(handler) {
      messageHandlers.add(handler);
      return () => {
        messageHandlers.delete(handler);
      };
    },
    onClose(handler) {
      closeHandlers.add(handler);
      return () => {
        closeHandlers.delete(handler);
      };
    },
    onError(handler) {
      errorHandlers.add(handler);
      return () => {
        errorHandlers.delete(handler);
      };
    },
    onPong(handler) {
      pongHandlers.add(handler);
      return () => {
        pongHandlers.delete(handler);
      };
    },
  };

  socket.on("data", onData);
  socket.on("error", onSocketError);
  socket.on("close", onSocketClose);

  return conn;
}

// ---------------------------------------------------------------------------
// Path matching & safe static serving helpers
// ---------------------------------------------------------------------------

interface CompiledPattern {
  regex: RegExp;
  paramNames: string[];
}

function normalizeRoutePath(path: string): string {
  if (!path || path === "/") return "/";
  const withSlash = path.startsWith("/") ? path : `/${path}`;
  return withSlash.length > 1 && withSlash.endsWith("/")
    ? withSlash.slice(0, -1)
    : withSlash;
}

function compileRoutePattern(pattern: string): CompiledPattern {
  const norm = normalizeRoutePath(pattern);
  const paramNames: string[] = [];
  if (norm === "/") {
    return { regex: /^\/$/, paramNames };
  }
  const segments = norm.slice(1).split("/");
  const regexParts = segments.map((seg) => {
    if (seg === "*") {
      paramNames.push("wildcard");
      return "(.*)";
    }
    if (seg.startsWith(":") && seg.length > 1) {
      paramNames.push(seg.slice(1));
      return "([^/]+)";
    }
    return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  });
  return {
    regex: new RegExp(`^/${regexParts.join("/")}$`),
    paramNames,
  };
}

function matchRoute(
  compiled: CompiledPattern,
  actualPath: string,
): Record<string, string> | undefined {
  const norm = normalizeRoutePath(actualPath);
  const match = compiled.regex.exec(norm);
  if (!match) return undefined;
  const params: Record<string, string> = {};
  compiled.paramNames.forEach((name, idx) => {
    const val = match[idx + 1] ?? "";
    try {
      params[name] = decodeURIComponent(val);
    } catch {
      params[name] = val;
    }
  });
  return params;
}

function parseQuery(searchParams: URLSearchParams): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = {};
  for (const [key, value] of searchParams.entries()) {
    const existing = query[key];
    if (existing === undefined) {
      query[key] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      query[key] = [existing, value];
    }
  }
  return query;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".cjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
};

function safeDecodePath(rawPath: string): string | undefined {
  try {
    const decoded = decodeURIComponent(rawPath);
    if (decoded.includes("\0")) return undefined;
    return decoded;
  } catch {
    return undefined;
  }
}

function resolveSafeStaticFile(
  rootDir: string,
  requestedSubPath: string,
): { status: 200; filePath: string } | { status: 403 | 404 } {
  const decoded = safeDecodePath(requestedSubPath);
  if (decoded === undefined) return { status: 403 };

  // Block explicit traversal segments even before normalization.
  const rawSegments = decoded.replace(/\\/g, "/").split("/");
  if (rawSegments.some((seg) => seg === "..")) {
    return { status: 403 };
  }

  const rootResolved = resolve(rootDir);
  const relCandidate = decoded.replace(/\\/g, "/").replace(/^\/+/, "");
  const normalizedRel = normalize(relCandidate || "index.html");
  if (normalizedRel.startsWith("..") || isAbsolute(normalizedRel)) {
    return { status: 403 };
  }

  let target = resolve(rootResolved, normalizedRel);
  const relToRoot = relative(rootResolved, target);
  if (relToRoot.startsWith("..") || isAbsolute(relToRoot)) {
    return { status: 403 };
  }

  let stats: ReturnType<typeof statSync>;
  try {
    stats = statSync(target);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return { status: 404 };
    throw err;
  }
  if (stats.isDirectory()) {
    const indexCandidate = resolve(target, "index.html");
    target = indexCandidate;
    try {
      stats = statSync(target);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") return { status: 404 };
      throw err;
    }
  }
  if (!stats.isFile()) return { status: 404 };

  // Realpath containment check blocks symlink escape attacks.
  let realRoot: string;
  let realTarget: string;
  try {
    realRoot = realpathSync(rootResolved);
    realTarget = realpathSync(target);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return { status: 404 };
    throw err;
  }
  const cmpRoot = process.platform === "win32" ? realRoot.toLowerCase() : realRoot;
  const cmpTarget = process.platform === "win32" ? realTarget.toLowerCase() : realTarget;
  const rootPrefix = cmpRoot.endsWith(sep) ? cmpRoot : cmpRoot + sep;
  if (cmpTarget !== cmpRoot && !cmpTarget.startsWith(rootPrefix)) {
    return { status: 403 };
  }

  return { status: 200, filePath: realTarget };
}

// ---------------------------------------------------------------------------
// HostRouter
// ---------------------------------------------------------------------------

export interface SseConnection {
  readonly id: string;
  readonly path: string;
  readonly query: Record<string, string | string[]>;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly authenticated: boolean;
  readonly closed: boolean;
  readonly bufferedAmount: number;
  send(event: string, data: unknown, id?: string): boolean;
  comment(text?: string): boolean;
  close(): void;
  onClose(handler: () => void): EffectDisposer;
}

export type SseHandler = (conn: SseConnection) => void | Promise<void>;

export interface ExtendedPluginRouter extends PluginRouter {
  /** Registers an SSE (`text/event-stream`) GET route under this plugin's namespace. */
  sse(path: string, handler: SseHandler, options?: RouteOptions): EffectDisposer;
}

interface SseRouteRecord {
  owner: string;
  basePath: string;
  compiled: CompiledPattern;
  requireAuth: boolean;
  handler: SseHandler;
}

interface HttpRouteRecord {
  owner: string;
  method: HttpMethod;
  basePath: string;
  compiled: CompiledPattern;
  requireAuth: boolean;
  handler: RouteHandler;
}

interface WsRouteRecord {
  owner: string;
  fullPath: string;
  compiled: CompiledPattern;
  requireAuth: boolean;
  handler: WsHandler;
}

interface StaticRouteRecord {
  owner: string;
  fullPrefix: string;
  directory: string;
  requireAuth: boolean;
}

export interface HostRouterOptions {
  /** Bind address (defaults strictly to "127.0.0.1"). */
  host?: string;
  /** Port to listen on (0 for ephemeral). */
  port?: number;
  /** Optional explicit Bearer token; auto-generated CSPRNG token if omitted. */
  token?: string;
  /** Maximum HTTP request body size in bytes (default: 10 MiB). */
  maxBodyBytes?: number;
  /** Maximum WebSocket frame payload size in bytes (default: 16 MiB). */
  maxWsPayloadBytes?: number;
  /** HTTP header receive timeout in ms (default: 30_000). */
  headersTimeoutMs?: number;
  /** HTTP request receive timeout in ms (default: 60_000). */
  requestTimeoutMs?: number;
  /** HTTP keep-alive idle timeout in ms (default: 5_000). */
  keepAliveTimeoutMs?: number;
}

function createRouterResponse(res: ServerResponse): RouterResponse {
  let sent = false;
  const wrapper: RouterResponse = {
    get sent() {
      return sent;
    },
    status(code) {
      if (!sent) res.statusCode = code;
      return wrapper;
    },
    header(name, value) {
      if (!sent) res.setHeader(name, value);
      return wrapper;
    },
    json(data) {
      if (sent) return;
      sent = true;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify(data));
    },
    text(content, contentType = "text/plain; charset=utf-8") {
      if (sent) return;
      sent = true;
      res.setHeader("Content-Type", contentType);
      res.end(content);
    },
    send(body, contentType) {
      if (sent) return;
      sent = true;
      if (contentType) res.setHeader("Content-Type", contentType);
      res.end(body);
    },
    empty(code = 204) {
      if (sent) return;
      sent = true;
      res.statusCode = code;
      res.end();
    },
  };
  return wrapper;
}

function readRequestBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const contentLengthRaw = req.headers["content-length"];
  const declaredLen =
    typeof contentLengthRaw === "string" ? Number.parseInt(contentLengthRaw, 10) : NaN;
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    req.resume();
    return Promise.reject(Object.assign(new Error("Payload too large"), { statusCode: 413 }));
  }

  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const cleanup = (): void => {
      req.removeListener("data", onData);
      req.removeListener("end", onEnd);
      req.removeListener("error", onError);
    };

    const onData = (chunk: Buffer): void => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        cleanup();
        req.resume();
        rejectBody(Object.assign(new Error("Payload too large"), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    };

    const onEnd = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveBody(Buffer.concat(chunks));
    };

    const onError = (err: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectBody(err);
    };

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
  });
}

function parseBody(raw: Buffer, contentType: string | undefined): unknown {
  if (raw.length === 0) return undefined;
  const ct = (contentType ?? "").toLowerCase();
  if (ct.includes("application/json")) {
    try {
      return JSON.parse(raw.toString("utf8"));
    } catch {
      return undefined;
    }
  }
  if (ct.startsWith("text/")) {
    return raw.toString("utf8");
  }
  return undefined;
}

interface ActiveWsEntry {
  socket: Duplex;
  conn: WsConnection;
  owner: string;
}

interface ActiveSseEntry {
  close: () => void;
  owner: string;
}

export class HostRouter {
  public readonly host: string;
  public readonly token: string;
  private readonly requestedPort: number;
  private readonly maxBodyBytes: number;
  private readonly maxWsPayloadBytes: number;
  private readonly headersTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly keepAliveTimeoutMs: number;
  private readonly httpRoutes: HttpRouteRecord[] = [];
  private readonly sseRoutes: SseRouteRecord[] = [];
  private readonly wsRoutes: WsRouteRecord[] = [];
  private readonly staticRoutes: StaticRouteRecord[] = [];
  private readonly activeSockets = new Set<ActiveWsEntry>();
  private readonly activeSseClosers = new Set<ActiveSseEntry>();
  private server?: Server;
  private boundPort = 0;
  private nextWsId = 1;
  private nextSseId = 1;

  constructor(options: HostRouterOptions = {}) {
    this.host = options.host ?? "127.0.0.1";
    this.requestedPort = options.port ?? 0;
    this.token = options.token ?? generateBearerToken();
    this.maxBodyBytes = options.maxBodyBytes ?? 10 * 1024 * 1024;
    this.maxWsPayloadBytes = options.maxWsPayloadBytes ?? 16 * 1024 * 1024;
    this.headersTimeoutMs = options.headersTimeoutMs ?? 30_000;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 60_000;
    this.keepAliveTimeoutMs = options.keepAliveTimeoutMs ?? 5_000;
  }

  get port(): number {
    return this.boundPort || this.requestedPort;
  }

  get url(): string {
    const h = this.host.includes(":") ? `[${this.host}]` : this.host;
    return `http://${h}:${this.port}`;
  }

  verifyToken(candidate: string | undefined): boolean {
    if (!candidate) return false;
    return timingSafeEqualToken(this.token, candidate);
  }

  private isAuthenticated(
    req: IncomingMessage,
    parsedUrl: URL,
    allowQueryToken: boolean,
  ): boolean {
    const headerToken = extractBearerToken(req.headers.authorization);
    if (this.verifyToken(headerToken)) return true;
    if (allowQueryToken) {
      const qToken = parsedUrl.searchParams.get("token") ?? undefined;
      if (this.verifyToken(qToken)) return true;
    }
    return false;
  }

  registerHostRoute(
    method: HttpMethod,
    path: string,
    handler: RouteHandler,
    options: RouteOptions = {},
  ): EffectDisposer {
    const rec: HttpRouteRecord = {
      owner: "__host__",
      method,
      basePath: "",
      compiled: compileRoutePattern(path),
      requireAuth: options.auth !== false,
      handler,
    };
    this.httpRoutes.push(rec);
    return () => {
      const idx = this.httpRoutes.indexOf(rec);
      if (idx >= 0) this.httpRoutes.splice(idx, 1);
    };
  }

  registerHostWs(
    path: string,
    handler: WsHandler,
    options: RouteOptions = {},
  ): EffectDisposer {
    const fullPath = normalizeRoutePath(path);
    const rec: WsRouteRecord = {
      owner: "__host__",
      fullPath,
      compiled: compileRoutePattern(fullPath),
      requireAuth: options.auth !== false,
      handler,
    };
    this.wsRoutes.push(rec);
    return () => {
      const idx = this.wsRoutes.indexOf(rec);
      if (idx >= 0) this.wsRoutes.splice(idx, 1);
    };
  }

  createPluginRouter(pluginId: string): ExtendedPluginRouter {
    const authBasePath = `/api/plugins/${pluginId}`;
    const publicBasePath = `/plugins/${pluginId}/api`;
    const pageBasePath = `/plugins/${pluginId}/page`;
    const wsBasePath = `/ws/plugins/${pluginId}`;

    const addRoute = (
      method: HttpMethod,
      path: string,
      handler: RouteHandler,
      routeOpts?: RouteOptions,
    ): EffectDisposer => {
      const requireAuth = routeOpts?.auth !== false;
      const basePath = requireAuth ? authBasePath : publicBasePath;
      const rec: HttpRouteRecord = {
        owner: pluginId,
        method,
        basePath,
        compiled: compileRoutePattern(path),
        requireAuth,
        handler,
      };
      this.httpRoutes.push(rec);
      return () => {
        const idx = this.httpRoutes.indexOf(rec);
        if (idx >= 0) this.httpRoutes.splice(idx, 1);
      };
    };

    return {
      authBasePath,
      publicBasePath,
      pageBasePath,
      get: (p, h, o) => addRoute("GET", p, h, o),
      post: (p, h, o) => addRoute("POST", p, h, o),
      put: (p, h, o) => addRoute("PUT", p, h, o),
      patch: (p, h, o) => addRoute("PATCH", p, h, o),
      delete: (p, h, o) => addRoute("DELETE", p, h, o),
      route: addRoute,
      sse: (path, handler, routeOpts) => {
        const requireAuth = routeOpts?.auth !== false;
        const basePath = requireAuth ? authBasePath : publicBasePath;
        const rec: SseRouteRecord = {
          owner: pluginId,
          basePath,
          compiled: compileRoutePattern(path),
          requireAuth,
          handler,
        };
        this.sseRoutes.push(rec);
        return () => {
          const idx = this.sseRoutes.indexOf(rec);
          if (idx >= 0) this.sseRoutes.splice(idx, 1);
        };
      },
      ws: (path, handler, routeOpts) => {
        const rel = normalizeRoutePath(path);
        const fullPath = rel === "/" ? wsBasePath : `${wsBasePath}${rel}`;
        const rec: WsRouteRecord = {
          owner: pluginId,
          fullPath,
          compiled: compileRoutePattern(fullPath),
          requireAuth: routeOpts?.auth !== false,
          handler,
        };
        this.wsRoutes.push(rec);
        return () => {
          const idx = this.wsRoutes.indexOf(rec);
          if (idx >= 0) this.wsRoutes.splice(idx, 1);
        };
      },
      static: (prefix, directory, routeOpts) => {
        const normPrefix = normalizeRoutePath(prefix);
        const fullPrefix = normPrefix === "/" ? pageBasePath : `${pageBasePath}${normPrefix}`;
        const rec: StaticRouteRecord = {
          owner: pluginId,
          fullPrefix,
          directory: resolve(directory),
          requireAuth: routeOpts?.auth === true,
        };
        this.staticRoutes.push(rec);
        return () => {
          const idx = this.staticRoutes.indexOf(rec);
          if (idx >= 0) this.staticRoutes.splice(idx, 1);
        };
      },
    };
  }

  /**
   * Closes all active WebSocket and SSE connections owned by `pluginId`.
   * WebSocket clients receive an RFC 6455 close frame (default: `1012 Service Restart`).
   */
  closePluginConnections(
    pluginId: string,
    opts: { code?: number; reason?: string } = {},
  ): number {
    const code = opts.code ?? 1012;
    const reason = opts.reason ?? "plugin reload";
    let closedCount = 0;

    for (const entry of [...this.activeSockets]) {
      if (entry.owner !== pluginId) continue;
      this.activeSockets.delete(entry);
      closedCount++;
      try {
        entry.conn.close(code, reason);
      } catch {
        try {
          entry.socket.destroy();
        } catch {
          // Ignore teardown error
        }
      }
    }

    for (const entry of [...this.activeSseClosers]) {
      if (entry.owner !== pluginId) continue;
      this.activeSseClosers.delete(entry);
      closedCount++;
      try {
        entry.close();
      } catch {
        // Ignore teardown error
      }
    }

    return closedCount;
  }

  removePluginRoutes(pluginId: string): void {
    this.closePluginConnections(pluginId, { code: 1012, reason: "plugin unloaded" });
    for (let i = this.httpRoutes.length - 1; i >= 0; i--) {
      if (this.httpRoutes[i]!.owner === pluginId) this.httpRoutes.splice(i, 1);
    }
    for (let i = this.sseRoutes.length - 1; i >= 0; i--) {
      if (this.sseRoutes[i]!.owner === pluginId) this.sseRoutes.splice(i, 1);
    }
    for (let i = this.wsRoutes.length - 1; i >= 0; i--) {
      if (this.wsRoutes[i]!.owner === pluginId) this.wsRoutes.splice(i, 1);
    }
    for (let i = this.staticRoutes.length - 1; i >= 0; i--) {
      if (this.staticRoutes[i]!.owner === pluginId) this.staticRoutes.splice(i, 1);
    }
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const out = createRouterResponse(res);
    const rawUrl = req.url ?? "/";
    const method = (req.method ?? "GET").toUpperCase() as HttpMethod;

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl, `http://${this.host}:${this.port || 80}`);
    } catch {
      out.status(400).json({ error: "Invalid URL" });
      return;
    }

    const pathname = parsedUrl.pathname;
    const authenticated = this.isAuthenticated(req, parsedUrl, false);

    // 1. Check static routes first (check rawUrl for unnormalized traversal like `/../`)
    for (const s of this.staticRoutes) {
      const rawPathOnly = rawUrl.split("?")[0] ?? "/";
      const matchRaw =
        rawPathOnly === s.fullPrefix || rawPathOnly.startsWith(`${s.fullPrefix}/`);
      const matchNorm = pathname === s.fullPrefix || pathname.startsWith(`${s.fullPrefix}/`);
      if (!matchRaw && !matchNorm) continue;

      if (s.requireAuth && !authenticated) {
        out.status(401).json({ error: "Unauthorized" });
        return;
      }

      if (method !== "GET" && method !== "HEAD") {
        out.status(405).json({ error: "Method Not Allowed" });
        return;
      }

      const subPath = matchRaw
        ? rawPathOnly.slice(s.fullPrefix.length) || "/index.html"
        : pathname.slice(s.fullPrefix.length) || "/index.html";

      const resolved = resolveSafeStaticFile(s.directory, subPath);
      if (resolved.status !== 200) {
        out
          .status(resolved.status)
          .json({ error: resolved.status === 403 ? "Forbidden" : "Not Found" });
        return;
      }

      const ext = extname(resolved.filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
      if (method === "HEAD") {
        out.status(200).header("Content-Type", contentType).empty(200);
        return;
      }
      const data = readFileSync(resolved.filePath);
      out.status(200).send(data, contentType);
      return;
    }

    // 2. Match SSE routes
    let pathMatchedWrongMethod = false;
    for (const route of this.sseRoutes) {
      let relPath: string | undefined;
      if (!route.basePath) {
        relPath = pathname;
      } else if (pathname === route.basePath) {
        relPath = "/";
      } else if (pathname.startsWith(`${route.basePath}/`)) {
        relPath = pathname.slice(route.basePath.length);
      } else {
        continue;
      }

      if (!matchRoute(route.compiled, relPath)) continue;

      if (method !== "GET") {
        pathMatchedWrongMethod = true;
        continue;
      }

      const sseAuthed = this.isAuthenticated(req, parsedUrl, true);
      if (route.requireAuth && !sseAuthed) {
        out.status(401).json({ error: "Unauthorized" });
        return;
      }

      res.statusCode = 200;
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();

      const closeHandlers = new Set<() => void>();
      let closed = false;

      const sanitizeHeaderLine = (val: string): string => val.replace(/[\r\n]+/g, " ");
      const onDisconnect = (): void => {
        close();
      };
      let sseEntry: ActiveSseEntry;
      const close = (): void => {
        if (closed) return;
        closed = true;
        this.activeSseClosers.delete(sseEntry);
        req.removeListener("close", onDisconnect);
        req.removeListener("error", onDisconnect);
        res.removeListener("close", onDisconnect);
        res.removeListener("error", onDisconnect);
        if (!res.writableEnded && !res.destroyed) {
          try {
            res.end();
          } catch {
            // Ignore teardown write errors
          }
        }
        for (const h of [...closeHandlers]) {
          try {
            h();
          } catch {
            // Isolate subscriber faults
          }
        }
        closeHandlers.clear();
      };

      sseEntry = { close, owner: route.owner };
      this.activeSseClosers.add(sseEntry);
      req.once("close", onDisconnect);
      req.once("error", onDisconnect);
      res.once("close", onDisconnect);
      res.once("error", onDisconnect);

      const conn: SseConnection = {
        id: `sse-${this.nextSseId++}`,
        path: relPath,
        query: parseQuery(parsedUrl.searchParams),
        headers: req.headers,
        authenticated: sseAuthed,
        get closed(): boolean {
          return closed;
        },
        get bufferedAmount(): number {
          return typeof res.writableLength === "number" ? res.writableLength : 0;
        },
        send(event, data, id) {
          if (closed || res.writableEnded || res.destroyed) return false;
          const safeEvent = sanitizeHeaderLine(event);
          let chunk = `event: ${safeEvent}\n`;
          if (id !== undefined) {
            chunk += `id: ${sanitizeHeaderLine(id)}\n`;
          }
          const serialized =
            typeof data === "string" ? data : JSON.stringify(data);
          for (const line of String(serialized ?? "").split(/\r?\n/)) {
            chunk += `data: ${line}\n`;
          }
          chunk += "\n";
          return res.write(chunk);
        },
        comment(text = "ping") {
          if (closed || res.writableEnded || res.destroyed) return false;
          return res.write(`: ${sanitizeHeaderLine(text)}\n\n`);
        },
        close,
        onClose(handler) {
          if (closed) {
            try {
              handler();
            } catch {
              // Isolate subscriber faults
            }
            return () => {};
          }
          closeHandlers.add(handler);
          return () => {
            closeHandlers.delete(handler);
          };
        },
      };

      try {
        await route.handler(conn);
      } catch {
        close();
      }
      return;
    }

    // 3. Match HTTP API routes
    for (const route of this.httpRoutes) {
      let relPath: string | undefined;
      if (!route.basePath) {
        relPath = pathname;
      } else if (pathname === route.basePath) {
        relPath = "/";
      } else if (pathname.startsWith(`${route.basePath}/`)) {
        relPath = pathname.slice(route.basePath.length);
      } else {
        continue;
      }

      const params = matchRoute(route.compiled, relPath);
      if (!params) continue;

      if (route.method !== method) {
        pathMatchedWrongMethod = true;
        continue;
      }

      if (route.requireAuth && !authenticated) {
        out.status(401).json({ error: "Unauthorized" });
        return;
      }

      let rawBody: Buffer | undefined;
      if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
        try {
          rawBody = await readRequestBody(req, this.maxBodyBytes);
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode ?? 400;
          if (status === 413) {
            out.header("Connection", "close");
          }
          out.status(status).json({ error: err instanceof Error ? err.message : "Body read error" });
          return;
        }
      }

      const routerReq: RouterRequest = {
        method,
        path: relPath,
        rawUrl,
        params,
        query: parseQuery(parsedUrl.searchParams),
        headers: req.headers,
        rawBody: rawBody && rawBody.length > 0 ? rawBody : undefined,
        body: rawBody ? parseBody(rawBody, req.headers["content-type"]) : undefined,
        authenticated,
      };

      try {
        await route.handler(routerReq, out);
        if (!out.sent) {
          out.empty(204);
        }
      } catch (err) {
        if (!out.sent) {
          out
            .status(500)
            .json({ error: err instanceof Error ? err.message : "Internal Server Error" });
        }
      }
      return;
    }

    if (pathMatchedWrongMethod) {
      out.status(405).json({ error: "Method Not Allowed" });
      return;
    }

    out.status(404).json({ error: "Not Found" });
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, _head: Buffer): void {
    const rawUrl = req.url ?? "/";
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl, `http://${this.host}:${this.port || 80}`);
    } catch {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const pathname = parsedUrl.pathname;
    const upgradeHeader = String(req.headers.upgrade ?? "").toLowerCase();
    const wsKey = req.headers["sec-websocket-key"];
    if (upgradeHeader !== "websocket" || typeof wsKey !== "string" || !wsKey.trim()) {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    let matched: WsRouteRecord | undefined;
    for (const rec of this.wsRoutes) {
      if (matchRoute(rec.compiled, pathname)) {
        matched = rec;
        break;
      }
    }

    if (!matched) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const authenticated = this.isAuthenticated(req, parsedUrl, true);
    if (matched.requireAuth && !authenticated) {
      socket.write(
        "HTTP/1.1 401 Unauthorized\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nUnauthorized",
      );
      socket.destroy();
      return;
    }

    const accept = computeWebSocketAccept(wsKey);
    const responseHeaders = [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "",
      "",
    ].join("\r\n");
    socket.write(responseHeaders);

    const conn = attachWsConnection(socket, {
      id: `ws-${this.nextWsId++}`,
      path: pathname,
      query: parseQuery(parsedUrl.searchParams),
      headers: req.headers,
      authenticated,
      maxPayloadBytes: this.maxWsPayloadBytes,
    });

    const wsEntry: ActiveWsEntry = { socket, conn, owner: matched.owner };
    this.activeSockets.add(wsEntry);
    const removeEntry = (): void => {
      this.activeSockets.delete(wsEntry);
    };
    socket.once("close", removeEntry);
    conn.onClose(removeEntry);

    Promise.resolve()
      .then(() => matched!.handler(conn))
      .catch(() => {
        conn.close(1011, "Internal handler error");
      });
  }

  listen(port?: number, host?: string): Promise<{
    host: string;
    port: number;
    url: string;
    token: string;
  }> {
    if (this.server?.listening) {
      return Promise.resolve({
        host: this.host,
        port: this.port,
        url: this.url,
        token: this.token,
      });
    }

    const listenHost = host ?? this.host;
    const listenPort = port ?? this.requestedPort;

    return new Promise((resolveListen, rejectListen) => {
      const server = createServer((req, res) => {
        void this.handleHttp(req, res);
      });
      server.headersTimeout = this.headersTimeoutMs;
      server.requestTimeout = this.requestTimeoutMs;
      server.keepAliveTimeout = this.keepAliveTimeoutMs;
      server.on("upgrade", (req, socket, head) => {
        this.handleUpgrade(req, socket, head);
      });
      server.once("error", rejectListen);
      server.listen(listenPort, listenHost, () => {
        server.removeListener("error", rejectListen);
        const addr = server.address();
        this.server = server;
        if (addr && typeof addr === "object") {
          this.boundPort = addr.port;
        }
        resolveListen({
          host: listenHost,
          port: this.port,
          url: this.url,
          token: this.token,
        });
      });
    });
  }

  close(): Promise<void> {
    for (const entry of [...this.activeSseClosers]) {
      try {
        entry.close();
      } catch {
        // Ignore
      }
    }
    this.activeSseClosers.clear();

    for (const entry of [...this.activeSockets]) {
      try {
        entry.socket.destroy();
      } catch {
        // Ignore
      }
    }
    this.activeSockets.clear();

    const server = this.server;
    this.server = undefined;
    if (!server) return Promise.resolve();

    server.removeAllListeners("request");
    server.removeAllListeners("upgrade");
    server.removeAllListeners("error");

    return new Promise((resolveClose) => {
      server.close(() => resolveClose());
    });
  }
}

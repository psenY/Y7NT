/**
 * `y7nt plugin reload` & `y7nt dev --watch` helpers.
 *
 * Security & reliability invariants:
 * - Zero external runtime dependencies (uses Node built-ins only).
 * - Default reload transport uses `@y7nt/daemon` Named Pipe / UDS IPC.
 * - Opt-in `--hmr-url` + `--token` transport binds strictly to loopback and
 *   sends credentials via `Authorization: Bearer <token>` header ONLY (rejects
 *   `?token=` query parameters).
 * - Build-ready settle probe checks valid `manifest.json`, entry `size > 0`,
 *   and `mtimeMs + size` stability across `settleMs` (default 120 ms) with
 *   `EBUSY` / `EACCES` retry backoff (`100 / 250 / 500 ms`).
 */

import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  watch,
  type FSWatcher,
} from "node:fs";
import http from "node:http";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { resolveProfile } from "@y7nt/core";
import {
  DaemonPipeClient,
  isPidAlive,
  readDaemonState,
  resolveDaemonEndpoint,
} from "@y7nt/daemon";
import { isSafePluginSlug } from "./plugin";

export const WATCH_IGNORE_DIRS = new Set(["node_modules", ".git"]);
export const WATCH_IGNORE_EXTENSIONS = [".tmp", ".swp", ".bak"] as const;
export const DEFAULT_DEBOUNCE_MS = 250;
export const DEFAULT_SETTLE_MS = 120;
export const DEFAULT_RETRY_BACKOFFS_MS: readonly number[] = [100, 250, 500];
export const MJS_RELOAD_HINT_THRESHOLD = 50;

const WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export type ReloadStatus = "reloaded" | "pending_restart" | "failed";

export interface ReloadPluginCliResult {
  ok: boolean;
  id: string;
  status: ReloadStatus;
  reason?: string;
  durationMs?: number;
  error?: string;
}

export interface ReloadPluginCliOptions {
  profile?: string;
  hmrUrl?: string;
  token?: string;
  timeoutMs?: number;
}

export interface FileStamp {
  path: string;
  mtimeMs: number;
  size: number;
}

export interface BuildReadyProbeResult {
  ready: boolean;
  id?: string;
  hasMjsEntry?: boolean;
  files?: FileStamp[];
  reason?: string;
  code?: string;
}

export interface DevWatchOptions {
  pluginDir: string;
  profile?: string;
  hmrUrl?: string;
  token?: string;
  debounceMs?: number;
  settleMs?: number;
  backoffsMs?: readonly number[];
  timeoutMs?: number;
  platform?: NodeJS.Platform;
  mjsHintThreshold?: number;
  onLog?: (level: "INFO" | "WARN" | "ERROR", message: string) => void;
  onReload?: (result: ReloadPluginCliResult) => void;
  reloadFn?: (
    id: string,
    opts: ReloadPluginCliOptions,
  ) => Promise<ReloadPluginCliResult>;
  sleepFn?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
}

export interface DevWatchHandle {
  id: string;
  pluginDir: string;
  close(): void;
  getReloadCount(): number;
  getMjsReloadCount(): number;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((r) => {
    setTimeout(r, ms);
  });
}

function isRetryableFsCode(err: unknown): string | undefined {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (code === "EBUSY" || code === "EACCES") return code;
  return undefined;
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "127.0.0.1" || h === "localhost" || h === "::1";
}

export function getReloadExitCode(result: ReloadPluginCliResult): 0 | 1 | 2 {
  if (result.status === "reloaded") return 0;
  if (result.status === "pending_restart") return 2;
  return 1;
}

export function formatReloadResult(result: ReloadPluginCliResult): string {
  const dur =
    typeof result.durationMs === "number" ? `（${result.durationMs}ms）` : "";
  if (result.status === "reloaded") {
    return `[已热重载] ${result.id}${dur}`;
  }
  if (result.status === "pending_restart") {
    const why = result.reason ? `，原因：${result.reason}` : "";
    return `[待重启] ${result.id}${why}${dur}`;
  }
  const err = result.error ? `：${result.error}` : "";
  return `[热重载失败] ${result.id}${err}${dur}`;
}

export function shouldIgnoreWatchPath(rawPath: string): boolean {
  if (!rawPath) return true;
  const norm = rawPath.replace(/\\/g, "/");
  const segments = norm.split("/").filter(Boolean);
  if (segments.length === 0) return true;
  for (const seg of segments) {
    if (WATCH_IGNORE_DIRS.has(seg)) return true;
  }
  const base = segments[segments.length - 1]!.toLowerCase();
  for (const ext of WATCH_IGNORE_EXTENSIONS) {
    if (base.endsWith(ext)) return true;
  }
  return false;
}

export async function withFsRetry<T>(
  fn: () => Promise<T> | T,
  options: {
    backoffsMs?: readonly number[];
    sleepFn?: (ms: number) => Promise<void>;
  } = {},
): Promise<T> {
  const backoffs = options.backoffsMs ?? DEFAULT_RETRY_BACKOFFS_MS;
  const sleep = options.sleepFn ?? defaultSleep;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= backoffs.length; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const code = isRetryableFsCode(err);
      if (!code || attempt >= backoffs.length) {
        throw err;
      }
      await sleep(backoffs[attempt]!);
    }
  }
  throw lastErr;
}

function isInsideDir(parentDir: string, candidatePath: string): boolean {
  const p = resolve(parentDir);
  const c = resolve(candidatePath);
  const rel = relative(
    process.platform === "win32" ? p.toLowerCase() : p,
    process.platform === "win32" ? c.toLowerCase() : c,
  );
  return Boolean(rel && rel !== "." && !rel.startsWith("..") && !isAbsolute(rel));
}

function collectEntryRelativePaths(manifest: Record<string, unknown>): string[] {
  const out: string[] = [];
  const entry = manifest.entry;
  if (entry && typeof entry === "object" && !Array.isArray(entry)) {
    const rec = entry as Record<string, unknown>;
    if (typeof rec.main === "string" && rec.main.trim()) out.push(rec.main.trim());
    if (typeof rec.renderer === "string" && rec.renderer.trim()) {
      out.push(rec.renderer.trim());
    }
  }
  if (out.length === 0 && typeof manifest.main === "string" && manifest.main.trim()) {
    out.push(manifest.main.trim());
  }
  if (out.length === 0) {
    const injects = manifest.injects;
    if (injects && typeof injects === "object" && !Array.isArray(injects)) {
      const rec = injects as Record<string, unknown>;
      if (typeof rec.main === "string" && rec.main.trim()) out.push(rec.main.trim());
      if (typeof rec.renderer === "string" && rec.renderer.trim()) {
        out.push(rec.renderer.trim());
      }
    }
  }
  return out;
}

function stampFiles(paths: readonly string[]): FileStamp[] {
  return paths.map((filePath) => {
    const st = statSync(filePath);
    return { path: filePath, mtimeMs: st.mtimeMs, size: st.size };
  });
}

function stampsEqual(a: readonly FileStamp[], b: readonly FileStamp[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i]!.path !== b[i]!.path ||
      a[i]!.mtimeMs !== b[i]!.mtimeMs ||
      a[i]!.size !== b[i]!.size
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Verifies a plugin build is complete before triggering hot reload:
 * 1. `manifest.json` exists and parses as a valid JSON object
 * 2. Every declared entry file exists inside `pluginDir` with `size > 0`
 * 3. `mtimeMs` + `size` remain unchanged across `settleMs` (default 120 ms)
 */
export async function probePluginBuildReady(
  pluginDir: string,
  options: {
    settleMs?: number;
    backoffsMs?: readonly number[];
    sleepFn?: (ms: number) => Promise<void>;
  } = {},
): Promise<BuildReadyProbeResult> {
  const root = resolve(pluginDir);
  const manifestPath = join(root, "manifest.json");
  const settleMs = options.settleMs ?? DEFAULT_SETTLE_MS;
  const sleep = options.sleepFn ?? defaultSleep;
  const backoffs = options.backoffsMs ?? DEFAULT_RETRY_BACKOFFS_MS;

  let rawManifest: string;
  try {
    rawManifest = await withFsRetry(() => readFileSync(manifestPath, "utf8"), {
      backoffsMs: backoffs,
      sleepFn: sleep,
    });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    return {
      ready: false,
      reason: `无法读取 manifest.json: ${err instanceof Error ? err.message : String(err)}`,
      ...(code ? { code } : {}),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawManifest);
  } catch (err) {
    return {
      ready: false,
      reason: `manifest.json JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ready: false, reason: "manifest.json 必须是 JSON 对象" };
  }

  const manifest = parsed as Record<string, unknown>;
  const id =
    (typeof manifest.id === "string" && manifest.id.trim()) ||
    (typeof manifest.slug === "string" && manifest.slug.trim()) ||
    basename(root);

  const entryRels = collectEntryRelativePaths(manifest);
  if (entryRels.length === 0) {
    return {
      ready: false,
      id,
      reason: "manifest.json 未声明入口文件",
    };
  }

  const entryPaths: string[] = [];
  let hasMjsEntry = false;
  for (const rel of entryRels) {
    const full = resolve(root, rel);
    if (!isInsideDir(root, full)) {
      return {
        ready: false,
        id,
        reason: `入口文件路径越界: ${rel}`,
      };
    }
    entryPaths.push(full);
    if (full.toLowerCase().endsWith(".mjs")) {
      hasMjsEntry = true;
    }
  }

  const trackedPaths = [manifestPath, ...entryPaths];
  let first: FileStamp[];
  try {
    first = await withFsRetry(() => stampFiles(trackedPaths), {
      backoffsMs: backoffs,
      sleepFn: sleep,
    });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    return {
      ready: false,
      id,
      reason: `读取入口文件状态失败: ${err instanceof Error ? err.message : String(err)}`,
      ...(code ? { code } : {}),
    };
  }

  for (let i = 1; i < first.length; i++) {
    if (first[i]!.size <= 0) {
      return {
        ready: false,
        id,
        reason: `入口文件为空 (size=0): ${relative(root, first[i]!.path)}`,
      };
    }
  }

  if (settleMs > 0) {
    await sleep(settleMs);
  }

  let second: FileStamp[];
  try {
    second = await withFsRetry(() => stampFiles(trackedPaths), {
      backoffsMs: backoffs,
      sleepFn: sleep,
    });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    return {
      ready: false,
      id,
      reason: `稳定探测读取失败: ${err instanceof Error ? err.message : String(err)}`,
      ...(code ? { code } : {}),
    };
  }

  if (!stampsEqual(first, second)) {
    return {
      ready: false,
      id,
      reason: "构建文件仍在写入中（mtime/size 未稳定）",
    };
  }

  return {
    ready: true,
    id,
    hasMjsEntry,
    files: second,
  };
}

function normalizeReloadPayload(
  id: string,
  raw: unknown,
  fallbackDurationMs: number,
): ReloadPluginCliResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ok: true,
      id,
      status: "reloaded",
      durationMs: fallbackDurationMs,
    };
  }
  const obj = raw as Record<string, unknown>;
  const durationMs =
    typeof obj.durationMs === "number" && Number.isFinite(obj.durationMs)
      ? obj.durationMs
      : fallbackDurationMs;
  const reason =
    typeof obj.reason === "string"
      ? obj.reason
      : typeof obj.restartReason === "string"
        ? obj.restartReason
        : undefined;
  const error = typeof obj.error === "string" ? obj.error : undefined;

  if (
    obj.status === "reloaded" ||
    obj.status === "pending_restart" ||
    obj.status === "failed"
  ) {
    return {
      ok: typeof obj.ok === "boolean" ? obj.ok : obj.status !== "failed",
      id: typeof obj.id === "string" && obj.id ? obj.id : id,
      status: obj.status,
      ...(reason ? { reason } : {}),
      durationMs,
      ...(error ? { error } : {}),
    };
  }

  if (obj.ok === false) {
    return {
      ok: false,
      id,
      status: "failed",
      ...(reason ? { reason } : {}),
      durationMs,
      ...(error ? { error } : {}),
    };
  }

  const state = typeof obj.state === "string" ? obj.state : undefined;
  const pending =
    Boolean(obj.restartRequired) ||
    Boolean(obj.requiresRestart) ||
    Boolean(obj.pendingApproval) ||
    Boolean(obj.pendingReapproval) ||
    state === "pending-approval" ||
    state === "pending-reapproval";

  return {
    ok: true,
    id,
    status: pending ? "pending_restart" : "reloaded",
    ...(reason ? { reason } : pending && state ? { reason: state } : {}),
    durationMs,
  };
}

function encodeWsClientFrame(opcode: number, payload: Buffer): Buffer {
  const mask = randomBytes(4);
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(6);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | len;
    mask.copy(header, 2);
  } else if (len < 65536) {
    header = Buffer.alloc(8);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
    mask.copy(header, 4);
  } else {
    header = Buffer.alloc(14);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
    mask.copy(header, 10);
  }
  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payload[i]! ^ mask[i % 4]!;
  }
  return Buffer.concat([header, masked]);
}

function tryDecodeWsFrame(
  buf: Buffer,
): { opcode: number; payload: Buffer; rest: Buffer } | null {
  if (buf.length < 2) return null;
  const opcode = buf[0]! & 0x0f;
  const masked = (buf[1]! & 0x80) !== 0;
  let len = buf[1]! & 0x7f;
  let offset = 2;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = buf.readUInt16BE(2);
    offset = 4;
  } else if (len === 127) {
    if (buf.length < 10) return null;
    const big = buf.readBigUInt64BE(2);
    if (big > BigInt(16 * 1024 * 1024)) {
      throw new Error("WebSocket frame too large");
    }
    len = Number(big);
    offset = 10;
  }
  const maskOffset = masked ? offset : 0;
  if (masked) offset += 4;
  if (buf.length < offset + len) return null;
  const payload = Buffer.from(buf.subarray(offset, offset + len));
  if (masked) {
    for (let i = 0; i < len; i++) {
      payload[i] = payload[i]! ^ buf[maskOffset + (i % 4)]!;
    }
  }
  return { opcode, payload, rest: buf.subarray(offset + len) };
}

/**
 * Calls `plugin.reload` over loopback WebSocket JSON-RPC 2.0 using
 * `Authorization: Bearer <token>` header ONLY (never `?token=` query param).
 */
export async function reloadViaHmrWebSocket(
  id: string,
  hmrUrl: string,
  token: string,
  timeoutMs = 5_000,
): Promise<ReloadPluginCliResult> {
  const startedAt = Date.now();
  let parsed: URL;
  try {
    parsed = new URL(hmrUrl);
  } catch {
    return {
      ok: false,
      id,
      status: "failed",
      durationMs: 0,
      error: `无效的 --hmr-url: ${hmrUrl}`,
    };
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "http:") {
    return {
      ok: false,
      id,
      status: "failed",
      durationMs: 0,
      error: `--hmr-url 仅支持 loopback ws:// 协议（当前: ${parsed.protocol}）`,
    };
  }
  if (parsed.searchParams.has("token")) {
    return {
      ok: false,
      id,
      status: "failed",
      durationMs: 0,
      error: "出于安全原因，禁止在 URL 中使用 ?token=；请改用 --token（Authorization: Bearer 请求头）",
    };
  }
  if (!isLoopbackHost(parsed.hostname)) {
    return {
      ok: false,
      id,
      status: "failed",
      durationMs: 0,
      error: `--hmr-url 仅允许连接本机回环地址（当前: ${parsed.hostname}）`,
    };
  }
  if (!token) {
    return {
      ok: false,
      id,
      status: "failed",
      durationMs: 0,
      error: "使用 --hmr-url 时必须提供 --token",
    };
  }

  const wsKey = randomBytes(16).toString("base64");
  const expectedAccept = createHash("sha1")
    .update(wsKey + WS_MAGIC_GUID)
    .digest("base64");
  const requestId = 1;
  const reqPath = `${parsed.pathname || "/hmr"}${parsed.search}`;

  return new Promise<ReloadPluginCliResult>((resolveResult) => {
    let settled = false;
    let sockRef: import("node:stream").Duplex | undefined;
    const finish = (res: ReloadPluginCliResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        sockRef?.destroy();
      } catch {
        // Ignore close error
      }
      try {
        req.destroy();
      } catch {
        // Ignore abort error
      }
      resolveResult(res);
    };

    const timer = setTimeout(() => {
      finish({
        ok: false,
        id,
        status: "failed",
        durationMs: Math.max(0, Date.now() - startedAt),
        error: `HMR reload 超时（${timeoutMs}ms）`,
      });
    }, timeoutMs);
    timer.unref?.();

    const req = http.request({
      hostname: parsed.hostname.replace(/^\[|\]$/g, ""),
      port: parsed.port ? Number(parsed.port) : 80,
      path: reqPath,
      method: "GET",
      headers: {
        Upgrade: "websocket",
        Connection: "Upgrade",
        "Sec-WebSocket-Key": wsKey,
        "Sec-WebSocket-Version": "13",
        Authorization: `Bearer ${token}`,
      },
    });

    req.on("response", (res) => {
      res.resume();
      finish({
        ok: false,
        id,
        status: "failed",
        durationMs: Math.max(0, Date.now() - startedAt),
        error: `HMR 握手被拒绝（HTTP ${res.statusCode ?? 0}）`,
      });
    });

    req.on("upgrade", (res, socket, head) => {
      sockRef = socket;
      const accept = String(res.headers["sec-websocket-accept"] ?? "");
      if (accept !== expectedAccept) {
        finish({
          ok: false,
          id,
          status: "failed",
          durationMs: Math.max(0, Date.now() - startedAt),
          error: "HMR Sec-WebSocket-Accept 校验失败",
        });
        return;
      }

      const rpcPayload = JSON.stringify({
        jsonrpc: "2.0",
        id: requestId,
        method: "plugin.reload",
        params: { id },
      });
      socket.write(encodeWsClientFrame(0x1, Buffer.from(rpcPayload, "utf8")));

      let buffer: Buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
      const handleData = (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        try {
          let decoded = tryDecodeWsFrame(buffer);
          while (decoded) {
            buffer = decoded.rest;
            if (decoded.opcode === 0x9) {
              socket.write(encodeWsClientFrame(0x0a, decoded.payload));
            } else if (decoded.opcode === 0x8) {
              finish({
                ok: false,
                id,
                status: "failed",
                durationMs: Math.max(0, Date.now() - startedAt),
                error: "HMR 连接在收到响应前已关闭",
              });
              return;
            } else if (decoded.opcode === 0x1) {
              const msg = JSON.parse(decoded.payload.toString("utf8")) as {
                id?: number | string | null;
                result?: unknown;
                error?: { message?: string };
              };
              if (msg.id === requestId) {
                const dur = Math.max(0, Date.now() - startedAt);
                if (msg.error) {
                  finish({
                    ok: false,
                    id,
                    status: "failed",
                    durationMs: dur,
                    error: msg.error.message ?? "HMR RPC error",
                  });
                } else {
                  finish(normalizeReloadPayload(id, msg.result, dur));
                }
                return;
              }
            }
            decoded = tryDecodeWsFrame(buffer);
          }
        } catch (err) {
          finish({
            ok: false,
            id,
            status: "failed",
            durationMs: Math.max(0, Date.now() - startedAt),
            error: err instanceof Error ? err.message : String(err),
          });
        }
      };

      socket.on("data", handleData);
      socket.once("close", () => {
        finish({
          ok: false,
          id,
          status: "failed",
          durationMs: Math.max(0, Date.now() - startedAt),
          error: "HMR 连接已断开",
        });
      });
      socket.on("error", (err) => {
        finish({
          ok: false,
          id,
          status: "failed",
          durationMs: Math.max(0, Date.now() - startedAt),
          error: err.message,
        });
      });
      if (buffer.length > 0) {
        const initial = buffer;
        buffer = Buffer.alloc(0);
        handleData(initial);
      }
    });

    req.on("error", (err) => {
      finish({
        ok: false,
        id,
        status: "failed",
        durationMs: Math.max(0, Date.now() - startedAt),
        error: err.message,
      });
    });

    req.end();
  });
}

export async function reloadPluginCli(
  id: string,
  options: ReloadPluginCliOptions = {},
): Promise<ReloadPluginCliResult> {
  const safeId = String(id ?? "").trim();
  if (!isSafePluginSlug(safeId)) {
    return {
      ok: false,
      id: safeId,
      status: "failed",
      durationMs: 0,
      error: `非法插件 ID: "${id}"`,
    };
  }

  const timeoutMs = options.timeoutMs ?? 5_000;
  if (options.hmrUrl) {
    return reloadViaHmrWebSocket(
      safeId,
      options.hmrUrl,
      options.token ?? "",
      timeoutMs,
    );
  }

  const profile = resolveProfile({ overrideRoot: options.profile });
  const endpoint = resolveDaemonEndpoint(profile.root);
  const state = readDaemonState(endpoint.statePath);
  if (!state) {
    return {
      ok: false,
      id: safeId,
      status: "failed",
      durationMs: 0,
      error: `未找到运行中的 Y7NT daemon 状态文件（${endpoint.statePath}）`,
    };
  }
  if (!isPidAlive(state.pid)) {
    return {
      ok: false,
      id: safeId,
      status: "failed",
      durationMs: 0,
      error: `Y7NT daemon 状态已过期（pid ${state.pid} 未运行）`,
    };
  }

  const startedAt = Date.now();
  let client: DaemonPipeClient | undefined;
  try {
    client = await DaemonPipeClient.connect({
      pipePath: state.pipePath,
      token: state.token,
      role: "client",
      connectTimeoutMs: timeoutMs,
    });
    const raw = await client.call<unknown>(
      "daemon.reloadPlugin",
      { id: safeId },
      { timeoutMs },
    );
    return normalizeReloadPayload(
      safeId,
      raw,
      Math.max(0, Date.now() - startedAt),
    );
  } catch (err) {
    return {
      ok: false,
      id: safeId,
      status: "failed",
      reason: "reload_failed",
      durationMs: Math.max(0, Date.now() - startedAt),
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    client?.close();
  }
}

function collectSubdirs(rootDir: string): string[] {
  const dirs: string[] = [rootDir];
  const walk = (dir: string) => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (WATCH_IGNORE_DIRS.has(ent.name)) continue;
      const full = join(dir, ent.name);
      dirs.push(full);
      walk(full);
    }
  };
  walk(rootDir);
  return dirs;
}

export async function watchPluginDev(
  options: DevWatchOptions,
): Promise<DevWatchHandle> {
  const pluginDir = resolve(options.pluginDir);
  if (!existsSync(pluginDir)) {
    throw new Error(`插件目录不存在: ${pluginDir}`);
  }
  const debounceMs =
    typeof options.debounceMs === "number" && Number.isFinite(options.debounceMs) && options.debounceMs >= 0
      ? Math.floor(options.debounceMs)
      : DEFAULT_DEBOUNCE_MS;
  const settleMs =
    typeof options.settleMs === "number" && Number.isFinite(options.settleMs) && options.settleMs >= 0
      ? Math.floor(options.settleMs)
      : DEFAULT_SETTLE_MS;
  const backoffsMs = options.backoffsMs ?? DEFAULT_RETRY_BACKOFFS_MS;
  const mjsHintThreshold = options.mjsHintThreshold ?? MJS_RELOAD_HINT_THRESHOLD;
  const platform = options.platform ?? process.platform;
  const log =
    options.onLog ??
    ((level, msg) => {
      if (level === "INFO") console.log(msg);
      else console.error(msg);
    });
  const doReload = options.reloadFn ?? reloadPluginCli;

  let pluginId = basename(pluginDir);
  const manifestPath = join(pluginDir, "manifest.json");
  if (existsSync(manifestPath)) {
    try {
      const m = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
      if (typeof m.id === "string" && m.id.trim()) pluginId = m.id.trim();
      else if (typeof m.slug === "string" && m.slug.trim()) pluginId = m.slug.trim();
    } catch {
      // Non-fatal: settle probe will validate when edited
    }
  }

  let closed = false;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let reloadInFlight = false;
  let pendingTrigger = false;
  let reloadCount = 0;
  let mjsReloadCount = 0;
  let mjsHintShown = false;
  const watchers = new Map<string, FSWatcher>();

  const triggerReload = async (): Promise<void> => {
    if (closed) return;
    if (reloadInFlight) {
      pendingTrigger = true;
      return;
    }
    reloadInFlight = true;
    try {
      const probe = await probePluginBuildReady(pluginDir, {
        settleMs,
        backoffsMs,
        sleepFn: options.sleepFn,
      });
      if (closed) return;
      if (!probe.ready) {
        log("WARN", `[dev] 跳过重载（构建未就绪）：${probe.reason ?? "unknown"}`);
        return;
      }
      if (probe.id) pluginId = probe.id;
      const res = await doReload(pluginId, {
        profile: options.profile,
        hmrUrl: options.hmrUrl,
        token: options.token,
        timeoutMs: options.timeoutMs,
      });
      reloadCount += 1;
      if (probe.hasMjsEntry && res.status === "reloaded") {
        mjsReloadCount += 1;
        if (!mjsHintShown && mjsReloadCount >= mjsHintThreshold) {
          mjsHintShown = true;
          log(
            "WARN",
            `[dev] 本次会话已重载 .mjs 模块 ${mjsReloadCount} 次，建议适时刷新窗口或重启进程以释放 V8 ESM 模块缓存。`,
          );
        }
      }
      options.onReload?.(res);
      if (res.status === "failed") {
        log("ERROR", formatReloadResult(res));
      } else if (res.status === "pending_restart") {
        log("WARN", formatReloadResult(res));
      } else {
        log("INFO", formatReloadResult(res));
      }
    } catch (err) {
      log(
        "ERROR",
        `[dev] 热重载异常（已隔离，继续监听）：${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      reloadInFlight = false;
      if (pendingTrigger && !closed) {
        pendingTrigger = false;
        scheduleDebounce();
      }
    }
  };

  const scheduleDebounce = () => {
    if (closed) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      void triggerReload();
    }, debounceMs);
    debounceTimer.unref?.();
  };

  const handleWatchEvent = (baseDir: string, filename: string | Buffer | null) => {
    if (closed) return;
    const raw = filename == null ? "" : String(filename);
    const full = raw ? join(baseDir, raw) : baseDir;
    const rel = relative(pluginDir, full).split(sep).join("/");
    if (rel && shouldIgnoreWatchPath(rel)) return;
    if (raw && !rel && shouldIgnoreWatchPath(raw)) return;
    if (platform === "linux" && rel) {
      try {
        if (existsSync(full) && statSync(full).isDirectory() && !watchers.has(full)) {
          attachSubdirWatcher(full);
        }
      } catch {
        // Ignore transient directory errors
      }
    }
    scheduleDebounce();
  };

  const attachSubdirWatcher = (dir: string) => {
    if (closed || watchers.has(dir)) return;
    try {
      const w = watch(dir, { recursive: false }, (_ev, filename) => {
        handleWatchEvent(dir, filename);
      });
      w.on("error", (err) => {
        log("WARN", `[dev] 监听目录异常 ${dir}: ${err.message}`);
      });
      watchers.set(dir, w);
    } catch (err) {
      log(
        "WARN",
        `[dev] 无法监听目录 ${dir}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const useRecursive = platform === "win32" || platform === "darwin";
  let recursiveAttached = false;
  if (useRecursive) {
    try {
      const w = watch(pluginDir, { recursive: true }, (_ev, filename) => {
        handleWatchEvent(pluginDir, filename);
      });
      w.on("error", (err) => {
        log("WARN", `[dev] 文件监听异常: ${err.message}`);
      });
      watchers.set(pluginDir, w);
      recursiveAttached = true;
    } catch {
      recursiveAttached = false;
    }
  }
  if (!recursiveAttached) {
    for (const dir of collectSubdirs(pluginDir)) {
      attachSubdirWatcher(dir);
    }
  }

  const close = () => {
    if (closed) return;
    closed = true;
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = undefined;
    }
    for (const w of watchers.values()) {
      try {
        w.close();
      } catch {
        // Ignore close error
      }
    }
    watchers.clear();
  };

  if (options.signal) {
    if (options.signal.aborted) close();
    else options.signal.addEventListener("abort", close, { once: true });
  }

  log(
    "INFO",
    `[dev] 正在监听 ${pluginDir}（id=${pluginId}，debounce=${debounceMs}ms，settle=${settleMs}ms，模式=${recursiveAttached ? "recursive" : "subdir"}）`,
  );

  return {
    id: pluginId,
    pluginDir,
    close,
    getReloadCount: () => reloadCount,
    getMjsReloadCount: () => mjsReloadCount,
  };
}

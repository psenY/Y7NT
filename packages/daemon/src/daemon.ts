/**
 * Y7NT Split-Process Out-of-Process Named-Pipe / UDS Daemon (`@y7nt/daemon`).
 *
 * Hosts Layer 3 runtime (`HostRouter`, `PluginManager`, `HmrBridge`, `LogStore`,
 * `PluginWatchdog`) and `@y7nt/bot-milky` outside `QQ.exe`, multiplexing multiple
 * simultaneous QQ bridge connections over a length-prefixed binary Named Pipe
 * (Windows) or Unix Domain Socket (POSIX) authenticated with a CSPRNG token.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { chmodSync, existsSync, mkdirSync, unlinkSync } from "node:fs";
import net, { type Server, type Socket } from "node:net";
import { dirname } from "node:path";
import type {
  AccountIdentity,
  BridgeInstanceInfo,
  DaemonConfig,
  DaemonEndpoint,
  DaemonEvent,
  DaemonFileRef,
  DaemonRpcRequest,
  DaemonRpcResponse,
  DaemonStateFile,
  DaemonStatus,
  EffectDisposer,
  KernelEventMeta,
  KernelOrigin,
  KernelServiceProxy,
  MulticastHub,
  NativeKernelApi,
  PluginLifecycleHooks,
  RuntimeMode,
  SessionLifecycleEvents,
} from "@y7nt/sdk";
import {
  DAEMON_DEFAULT_MAX_FRAME_BYTES,
  DAEMON_PROTOCOL_VERSION,
  FRAME_BINARY,
  FRAME_FILE_REF,
  FRAME_JSON,
} from "@y7nt/sdk";
import {
  createRuntimeHost,
  NativeMulticastHub,
  normalizeServiceName,
  resolveProfile,
  Y7NT_VERSION,
  type RuntimeHost,
} from "@y7nt/core";
import {
  attachMilkyPlugin,
  MILKY_PROTOCOL_VERSION,
  type MilkyPluginInstance,
} from "@y7nt/bot-milky";
import {
  DAEMON_DEFAULT_MAX_META_BYTES,
  encodeBinaryFrame,
  encodeFileRefFrame,
  encodeJsonFrame,
  FrameDecoder,
  generateHandshakeToken,
  isPidAlive,
  isValidFileRef,
  readDaemonState,
  removeDaemonState,
  resolveDaemonEndpoint,
  verifyHandshakeToken,
  writeDaemonStateAtomic,
  writeFrame,
  writeFrameVectored,
  type DecodedFrame,
} from "./transport";

interface TargetRoutingContext {
  instanceId?: string;
  uin?: string;
}

interface PendingBridgeRpc {
  resolve: (value: { response: DaemonRpcResponse; body: Buffer; fileRef?: DaemonFileRef }) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ConnectedPeer {
  id: string;
  role: "bridge" | "client";
  socket: Socket;
  decoder: FrameDecoder;
  authenticated: boolean;
  lastHeartbeat: number;
  info?: BridgeInstanceInfo;
  pending: Map<string, PendingBridgeRpc>;
  handshakeTimer?: ReturnType<typeof setTimeout>;
}

export interface Y7NTDaemonStartResult {
  endpoint: DaemonEndpoint;
  status: DaemonStatus;
  router?: { host: string; port: number; url: string; token: string };
  hmr?: { host: string; port: number; url: string; token: string };
}

export interface Y7NTDaemon {
  readonly endpoint: DaemonEndpoint;
  readonly token: string;
  readonly runtime: RuntimeHost;
  readonly nativeProxy: NativeKernelApi;
  readonly running: boolean;
  start(): Promise<Y7NTDaemonStartResult>;
  stop(): Promise<void>;
  getStatus(): DaemonStatus;
  listInstances(): BridgeInstanceInfo[];
  reloadDaemonPlugin(id: string): Promise<unknown>;
  invokeBridge<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    options?: {
      targetInstanceId?: string;
      targetUin?: string;
      timeoutMs?: number;
      body?: Buffer | Uint8Array;
      fileRef?: DaemonFileRef;
    },
  ): Promise<{ result: T; body: Buffer; fileRef?: DaemonFileRef }>;
  withTargetInstance<T>(target: TargetRoutingContext, fn: () => T): T;
  onEvent(
    listener: (
      event: Omit<DaemonEvent, "body"> & { body?: Buffer; fileRef?: DaemonFileRef },
    ) => void,
  ): () => void;
  onBinaryEvent(
    listener: (meta: Record<string, unknown>, body: Buffer) => void,
  ): () => void;
  onFileRef(
    listener: (fileRef: DaemonFileRef, meta: Record<string, unknown>) => void,
  ): () => void;
}

const DEFAULT_HEARTBEAT_INTERVAL_MS = 10_000;
const DEFAULT_HEARTBEAT_TIMEOUT_MS = 30_000;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 5_000;
const DEFAULT_IDLE_EXIT_MS = 5_000;
const DEFAULT_MAX_CONNECTIONS = 64;
const PRE_AUTH_MAX_FRAME_BYTES = 64 * 1024;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5_000;

type ExtendedDaemonConfig = DaemonConfig & {
  maxConnections?: number;
  maxMetaBytes?: number;
  shutdownTimeoutMs?: number;
};

function withTimeout(promise: Promise<void>, timeoutMs: number): Promise<void> {
  if (timeoutMs <= 0) return promise;
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    timer.unref?.();
    promise.finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function probeUnixSocketAlive(sockPath: string, timeoutMs = 400): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (alive: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        sock.destroy();
      } catch {
        // Ignore
      }
      resolve(alive);
    };
    const sock = net.createConnection(sockPath);
    const timer = setTimeout(() => done(false), timeoutMs);
    timer.unref?.();
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
  });
}

function redactToken(text: string, token: string): string {
  if (!token) return text;
  return text.split(token).join("[REDACTED]");
}

/**
 * Creates a Y7NT out-of-process daemon instance.
 */
export function createY7NTDaemon(config: DaemonConfig = {}): Y7NTDaemon {
  const extConfig = config as ExtendedDaemonConfig;
  const profile = resolveProfile({ overrideRoot: config.profileRoot });
  const endpoint = resolveDaemonEndpoint(profile.root, {
    pipePath: config.pipePath,
    statePath: config.statePath,
  });
  const token = config.authToken ?? generateHandshakeToken();
  const maxFrameBytes = config.maxFrameBytes ?? DAEMON_DEFAULT_MAX_FRAME_BYTES;
  const maxMetaBytes = extConfig.maxMetaBytes ?? DAEMON_DEFAULT_MAX_META_BYTES;
  const maxConnections = extConfig.maxConnections ?? DEFAULT_MAX_CONNECTIONS;
  const shutdownTimeoutMs = extConfig.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  const standalone = Boolean(config.standalone);
  const idleExit = Boolean(config.idleExit) && !standalone;
  const idleExitMs = config.idleExitMs ?? DEFAULT_IDLE_EXIT_MS;
  const heartbeatIntervalMs = config.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  const heartbeatTimeoutMs = config.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS;
  const enableMilky = config.enableMilky !== false;
  const autoLoadPlugins = Boolean(config.autoLoadPlugins);

  const log = (level: "INFO" | "WARN" | "ERROR", message: string): void => {
    const safe = redactToken(message, token);
    config.onLog?.(level, safe);
  };

  const targetAls = new AsyncLocalStorage<TargetRoutingContext>();
  const peers = new Set<ConnectedPeer>();
  const bridges = new Map<string, ConnectedPeer>();
  let primaryInstanceId: string | undefined;
  let nextPeerSeq = 1;
  let nextRpcSeq = 1;

  const eventListeners = new Set<
    (event: Omit<DaemonEvent, "body"> & { body?: Buffer; fileRef?: DaemonFileRef }) => void
  >();
  const binaryListeners = new Set<
    (meta: Record<string, unknown>, body: Buffer) => void
  >();
  const fileRefListeners = new Set<
    (fileRef: DaemonFileRef, meta: Record<string, unknown>) => void
  >();
  const lifecycleListeners = new Map<
    keyof SessionLifecycleEvents,
    Set<(...args: unknown[]) => unknown>
  >();

  let server: Server | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let started = false;
  let stopped = false;
  let startedAt = "";
  let startedAtMs = 0;
  let routerInfo: { host: string; port: number; url: string; token: string } | undefined;
  let hmrInfo: { host: string; port: number; url: string; token: string } | undefined;
  let milkyInstance: MilkyPluginInstance | undefined;
  let milkyLoaded = false;

  const multicastHub = new NativeMulticastHub({
    contextProvider: () => {
      const alsCtx = targetAls.getStore();
      return {
        uin: alsCtx?.uin,
        sessionId: alsCtx?.instanceId,
      };
    },
    onError: (err, ctx) => {
      log(
        "ERROR",
        `Multicast subscriber error (${ctx.service}.${ctx.event}): ${err instanceof Error ? err.message : String(err)}`,
      );
    },
  });

  function emitLifecycle<K extends keyof SessionLifecycleEvents>(
    event: K,
    ...args: unknown[]
  ): void {
    const set = lifecycleListeners.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(...args);
      } catch (err) {
        log(
          "ERROR",
          `Lifecycle listener "${String(event)}" failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  function resolveTargetBridge(
    explicitInstanceId?: string,
    explicitUin?: string,
  ): ConnectedPeer | undefined {
    const alsCtx = targetAls.getStore();
    const wantedId = explicitInstanceId ?? alsCtx?.instanceId;
    const wantedUin = explicitUin ?? alsCtx?.uin;

    if (wantedId) {
      return bridges.get(wantedId);
    }
    if (wantedUin) {
      let best: ConnectedPeer | undefined;
      for (const peer of bridges.values()) {
        if (peer.info?.uin === wantedUin) {
          if (!best || peer.lastHeartbeat > best.lastHeartbeat) {
            best = peer;
          }
        }
      }
      return best;
    }
    if (primaryInstanceId) {
      const primary = bridges.get(primaryInstanceId);
      if (primary) return primary;
    }
    return bridges.values().next().value;
  }

  function sendRpcToPeer(
    peer: ConnectedPeer,
    method: string,
    params?: Record<string, unknown>,
    options?: {
      targetInstanceId?: string;
      targetUin?: string;
      timeoutMs?: number;
      body?: Buffer | Uint8Array;
      fileRef?: DaemonFileRef;
    },
  ): Promise<{ response: DaemonRpcResponse; body: Buffer; fileRef?: DaemonFileRef }> {
    if (peer.socket.destroyed || !peer.socket.writable) {
      return Promise.reject(new Error(`Bridge "${peer.id}" is disconnected`));
    }
    const id = `d-${nextRpcSeq++}`;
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
      frame = encodeFileRefFrame(options.fileRef, meta, maxFrameBytes);
    } else if (options?.body) {
      frame = encodeBinaryFrame(meta, options.body, maxFrameBytes);
    } else {
      frame = encodeJsonFrame(meta, maxFrameBytes);
    }

    return new Promise((resolveCall, rejectCall) => {
      const timer = setTimeout(() => {
        peer.pending.delete(id);
        rejectCall(new Error(`Bridge RPC "${method}" to "${peer.info?.instanceId ?? peer.id}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();

      peer.pending.set(id, { resolve: resolveCall, reject: rejectCall, timer });
      if (!writeFrame(peer.socket, frame)) {
        peer.pending.delete(id);
        clearTimeout(timer);
        rejectCall(new Error(`Failed to write RPC frame to bridge "${peer.info?.instanceId ?? peer.id}"`));
      }
    });
  }

  async function invokeBridge<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    options?: {
      targetInstanceId?: string;
      targetUin?: string;
      timeoutMs?: number;
      body?: Buffer | Uint8Array;
      fileRef?: DaemonFileRef;
    },
  ): Promise<{ result: T; body: Buffer; fileRef?: DaemonFileRef }> {
    const peer = resolveTargetBridge(options?.targetInstanceId, options?.targetUin);
    if (!peer) {
      const targetDesc = options?.targetInstanceId
        ? `instanceId="${options.targetInstanceId}"`
        : options?.targetUin
          ? `uin="${options.targetUin}"`
          : "any active instance";
      throw new Error(`No connected QQ bridge matching ${targetDesc}`);
    }
    const res = await sendRpcToPeer(peer, method, params, options);
    if (!res.response.ok) {
      throw new Error(res.response.error?.message ?? `Bridge RPC "${method}" failed`);
    }
    return {
      result: res.response.result as T,
      body: res.body,
      ...(res.fileRef ? { fileRef: res.fileRef } : {}),
    };
  }

  // Proxy `NativeKernelApi` routing Layer 3 / Milky calls to the active QQ bridge.
  const serviceProxyCache = new Map<string, KernelServiceProxy>();
  function getRemoteServiceProxy<TService = Record<string, unknown>>(
    rawServiceName: string,
  ): KernelServiceProxy<TService> | undefined {
    const bridge = resolveTargetBridge();
    if (!bridge) return undefined;
    const serviceName = normalizeServiceName(rawServiceName);
    let cached = serviceProxyCache.get(serviceName);
    if (!cached) {
      const callRemote = (
        method: string,
        args: readonly unknown[] = [],
        opts?: { origin?: KernelOrigin },
      ): Promise<unknown> =>
        invokeBridge("native.invoke", {
          service: serviceName,
          method,
          args: [...args],
          origin: opts?.origin ?? "bot",
        }).then((out) => out.result);

      const rawProxy = new Proxy<Record<string, unknown>>(
        {},
        {
          get(_target, prop) {
            if (typeof prop !== "string") return undefined;
            if (prop === "then") return undefined;
            return (...args: unknown[]) => callRemote(prop, args, { origin: "bot" });
          },
        },
      );

      cached = {
        name: serviceName,
        raw: rawProxy,
        call<TResult = unknown>(
          method: string,
          args?: readonly unknown[],
          opts?: { origin?: KernelOrigin },
        ): TResult {
          return callRemote(method, args ?? [], opts) as TResult;
        },
      };
      serviceProxyCache.set(serviceName, cached);
    }
    return cached as KernelServiceProxy<TService>;
  }

  const nativeProxy: NativeKernelApi = {
    get wrapper() {
      return undefined;
    },
    get engine() {
      return undefined;
    },
    get session() {
      return undefined;
    },
    get currentAccount(): AccountIdentity | undefined {
      const bridge = resolveTargetBridge();
      if (!bridge?.info) return undefined;
      if (!bridge.info.uin && !bridge.info.uid) return undefined;
      return {
        uin: bridge.info.uin ?? "",
        ...(bridge.info.uid ? { uid: bridge.info.uid } : {}),
        sessionId: bridge.info.instanceId,
      };
    },
    hub: multicastHub as unknown as MulticastHub,
    getService: getRemoteServiceProxy,
    onLifecycle<K extends keyof SessionLifecycleEvents>(
      event: K,
      handler: NonNullable<SessionLifecycleEvents[K]>,
    ): EffectDisposer {
      let set = lifecycleListeners.get(event);
      if (!set) {
        set = new Set();
        lifecycleListeners.set(event, set);
      }
      set.add(handler as (...args: unknown[]) => unknown);
      return () => {
        set?.delete(handler as (...args: unknown[]) => unknown);
      };
    },
    isLoggedIn(): boolean {
      const bridge = resolveTargetBridge();
      return Boolean(bridge?.info?.uin || bridge?.info?.uid);
    },
    listServices(): string[] {
      const bridge = resolveTargetBridge();
      return bridge?.info?.services ? [...bridge.info.services] : [];
    },
  };

  // Layer 3 runtime hosted INSIDE the daemon process.
  const runtime = createRuntimeHost({
    profile,
    mode: "headless",
    router: {
      host: config.routerHost ?? "127.0.0.1",
      port: config.routerPort ?? 0,
    },
    hmr: config.enableHmr ? { port: config.hmrPort ?? 0 } : false,
    native: nativeProxy,
  });

  function broadcastEvent(
    event: string,
    payload?: unknown,
    options?: {
      instanceId?: string;
      uin?: string;
      body?: Buffer;
      fileRef?: DaemonFileRef;
      meta?: Record<string, unknown>;
    },
  ): void {
    const evt: Omit<DaemonEvent, "body"> = {
      event,
      ...(options?.instanceId ? { instanceId: options.instanceId } : {}),
      ...(options?.uin ? { uin: options.uin } : {}),
      timestamp: Date.now(),
      ...(payload !== undefined ? { payload } : {}),
    };
    for (const listener of eventListeners) {
      try {
        listener({
          ...evt,
          ...(options?.body ? { body: options.body } : {}),
          ...(options?.fileRef ? { fileRef: options.fileRef } : {}),
        });
      } catch {
        // Isolate listener error
      }
    }
    const baseMeta: Record<string, unknown> = {
      ...options?.meta,
      kind: "event",
      ...evt,
    };
    let encoded: Buffer;
    try {
      if (options?.fileRef) {
        encoded = encodeFileRefFrame(options.fileRef, baseMeta, maxFrameBytes);
      } else if (options?.body) {
        encoded = encodeBinaryFrame(baseMeta, options.body, maxFrameBytes);
      } else {
        encoded = encodeJsonFrame(baseMeta, maxFrameBytes);
      }
    } catch (err) {
      log(
        "WARN",
        `Failed to encode broadcast event "${event}": ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }
    for (const peer of peers) {
      if (!peer.authenticated) continue;
      writeFrame(peer.socket, encoded);
    }
  }

  function listInstances(): BridgeInstanceInfo[] {
    return [...bridges.values()]
      .map((peer) => peer.info)
      .filter((info): info is BridgeInstanceInfo => Boolean(info))
      .map((info) => ({
        ...info,
        capabilities: [...info.capabilities],
        ...(info.services ? { services: [...info.services] } : {}),
      }));
  }

  function getStatus(): DaemonStatus {
    const loadedPlugins = runtime.plugins
      .list()
      .filter((p) => p.state === "active")
      .map((p) => p.id);
    return {
      running: started && !stopped,
      version: Y7NT_VERSION,
      pid: process.pid,
      startedAt,
      uptimeMs: startedAtMs > 0 ? Math.max(0, Date.now() - startedAtMs) : 0,
      endpoint: endpoint.path,
      standalone,
      ...(routerInfo
        ? {
            router: {
              host: routerInfo.host,
              port: routerInfo.port,
              url: routerInfo.url,
            },
          }
        : {}),
      ...(hmrInfo
        ? {
            hmr: {
              host: hmrInfo.host,
              port: hmrInfo.port,
              url: hmrInfo.url,
            },
          }
        : {}),
      instances: listInstances(),
      loadedPlugins,
      milkyLoaded,
    };
  }

  async function reloadDaemonPlugin(id: string): Promise<{
    ok: boolean;
    id: string;
    status: "reloaded" | "pending_restart" | "failed";
    reason?: string;
    durationMs: number;
    error?: string;
    reloaded?: string;
    state?: string;
    restoredDependents?: string[];
  }> {
    const startedAt = Date.now();
    try {
      const res = await runtime.plugins.reloadPlugin(id);
      const durationMs = Math.max(0, Date.now() - startedAt);
      if (id === "bot-milky") {
        milkyLoaded = runtime.plugins.getStatus("bot-milky")?.state === "active";
      }
      const needsRestart =
        res.state === "pending-approval" || res.state === "pending-reapproval";
      const structured = {
        ok: true,
        id,
        status: needsRestart ? ("pending_restart" as const) : ("reloaded" as const),
        ...(needsRestart ? { reason: res.state } : {}),
        durationMs,
        reloaded: res.reloaded,
        state: res.state,
        restoredDependents: res.restoredDependents,
      };
      broadcastEvent("daemon.pluginReloaded", { id, result: structured });
      log(
        "INFO",
        `Reloaded daemon plugin "${id}" in ${durationMs}ms (status=${structured.status}, connected bridges=${bridges.size} unaffected)`,
      );
      return structured;
    } catch (err) {
      const durationMs = Math.max(0, Date.now() - startedAt);
      const error = err instanceof Error ? err.message : String(err);
      const structured = {
        ok: false,
        id,
        status: "failed" as const,
        reason: "reload_failed",
        durationMs,
        error,
      };
      log("WARN", `Failed to reload daemon plugin "${id}": ${error}`);
      return structured;
    }
  }

  function cancelIdleExit(): void {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  }

  function maybeScheduleIdleExit(): void {
    if (!idleExit || stopped || bridges.size > 0 || idleTimer) return;
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      if (bridges.size === 0 && !stopped) {
        log("INFO", `No bridges connected for ${idleExitMs}ms; exiting idle daemon`);
        void stop().then(() => config.onShutdownRequested?.("idle"));
      }
    }, idleExitMs);
    idleTimer.unref?.();
  }

  function disconnectPeer(peer: ConnectedPeer, reason: string): void {
    if (peer.handshakeTimer) {
      clearTimeout(peer.handshakeTimer);
      peer.handshakeTimer = undefined;
    }
    for (const [id, pending] of peer.pending) {
      peer.pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(new Error(`Peer "${peer.id}" disconnected: ${reason}`));
    }
    peers.delete(peer);

    if (peer.info && bridges.get(peer.info.instanceId) === peer) {
      const removedInfo = peer.info;
      bridges.delete(removedInfo.instanceId);
      serviceProxyCache.clear();
      if (primaryInstanceId === removedInfo.instanceId) {
        primaryInstanceId = bridges.keys().next().value;
      }
      log("INFO", `Bridge disconnected: instanceId=${removedInfo.instanceId} (${reason})`);
      emitLifecycle("onLogout", {
        uin: removedInfo.uin,
        uid: removedInfo.uid,
        reason,
      });
      broadcastEvent("bridge.disconnected", {
        instanceId: removedInfo.instanceId,
        uin: removedInfo.uin,
        reason,
      });
      maybeScheduleIdleExit();
    }

    if (!peer.socket.destroyed) {
      try {
        peer.socket.destroy();
      } catch {
        // Ignore
      }
    }
  }

  function sendRpcResponse(
    peer: ConnectedPeer,
    response: DaemonRpcResponse,
    options?: { body?: Buffer; fileRef?: DaemonFileRef },
  ): void {
    const meta: Record<string, unknown> = { kind: "rpc_response", response };
    try {
      if (options?.fileRef) {
        writeFrame(peer.socket, encodeFileRefFrame(options.fileRef, meta, maxFrameBytes));
      } else if (options?.body && options.body.length > 0) {
        writeFrameVectored(peer.socket, FRAME_BINARY, meta, options.body, maxFrameBytes);
      } else {
        writeFrame(peer.socket, encodeJsonFrame(meta, maxFrameBytes));
      }
    } catch (err) {
      log(
        "WARN",
        `Failed to encode RPC response for "${response.id}": ${err instanceof Error ? err.message : String(err)}`,
      );
      try {
        writeFrame(
          peer.socket,
          encodeJsonFrame(
            {
              kind: "rpc_response",
              response: {
                id: response.id,
                ok: false,
                error: {
                  code: -32000,
                  message: `Response encoding failed: ${err instanceof Error ? err.message : String(err)}`,
                },
              },
            },
            maxFrameBytes,
          ),
        );
      } catch {
        // Ignore fallback error
      }
    }
  }

  async function handleRpcRequest(
    peer: ConnectedPeer,
    req: DaemonRpcRequest,
    frame: DecodedFrame,
  ): Promise<void> {
    const params = req.params ?? {};
    const targetInstanceId =
      req.targetInstanceId ??
      (typeof params.targetInstanceId === "string" ? params.targetInstanceId : undefined);
    const targetUin =
      req.targetUin ??
      (typeof params.targetUin === "string" ? params.targetUin : undefined);
    const fileRef =
      frame.type === FRAME_FILE_REF && isValidFileRef(frame.meta.fileRef)
        ? frame.meta.fileRef
        : undefined;

    try {
      switch (req.method) {
        case "daemon.ping": {
          sendRpcResponse(peer, {
            id: req.id,
            ok: true,
            result: { pong: true, timestamp: Date.now(), version: Y7NT_VERSION },
          });
          return;
        }
        case "daemon.status": {
          sendRpcResponse(peer, {
            id: req.id,
            ok: true,
            result: getStatus(),
          });
          return;
        }
        case "daemon.listInstances": {
          sendRpcResponse(peer, {
            id: req.id,
            ok: true,
            result: listInstances(),
          });
          return;
        }
        case "daemon.reloadPlugin": {
          const pluginId = typeof params.id === "string" ? params.id : "";
          if (!pluginId) {
            sendRpcResponse(peer, {
              id: req.id,
              ok: false,
              error: { code: -32602, message: 'Missing required string param "id"' },
            });
            return;
          }
          const result = await reloadDaemonPlugin(pluginId);
          sendRpcResponse(peer, { id: req.id, ok: true, result });
          return;
        }
        case "daemon.shutdown": {
          sendRpcResponse(peer, {
            id: req.id,
            ok: true,
            result: { shuttingDown: true },
          });
          setImmediate(() => {
            void stop().then(() => config.onShutdownRequested?.("rpc"));
          });
          return;
        }
        case "bridge.updateIdentity": {
          if (peer.info) {
            const hasUin = params.uin !== undefined;
            const newUin = typeof params.uin === "string" ? params.uin.trim() : "";
            const newUid = typeof params.uid === "string" ? params.uid.trim() : undefined;
            if (hasUin && newUin.length === 0) {
              sendRpcResponse(peer, {
                id: req.id,
                ok: false,
                error: { code: -32602, message: 'Parameter "uin" must be a non-empty string' },
              });
              return;
            }
            const prevUin = peer.info.uin;
            const prevUid = peer.info.uid;
            if (newUin) peer.info.uin = newUin;
            if (newUid !== undefined && newUid.length > 0) peer.info.uid = newUid;
            if (Array.isArray(params.services)) {
              peer.info.services = params.services.filter(
                (s): s is string => typeof s === "string",
              );
            }
            if (prevUin && newUin && prevUin !== newUin) {
              serviceProxyCache.clear();
              emitLifecycle("onLogout", {
                uin: prevUin,
                uid: prevUid,
                reason: "account-switch",
              });
            }
            if (peer.info.uin || peer.info.uid) {
              emitLifecycle("onLogin", {
                uin: peer.info.uin ?? "",
                uid: peer.info.uid,
                sessionId: peer.info.instanceId,
              });
            }
            broadcastEvent("bridge.identityUpdated", peer.info, {
              instanceId: peer.info.instanceId,
              uin: peer.info.uin,
            });
          }
          sendRpcResponse(peer, { id: req.id, ok: true, result: peer.info ?? null });
          return;
        }
        case "milky.execute": {
          const action = typeof params.action === "string" ? params.action : "";
          const actionParams =
            params.params && typeof params.params === "object" && !Array.isArray(params.params)
              ? (params.params as Record<string, unknown>)
              : {};
          if (!action) {
            sendRpcResponse(peer, {
              id: req.id,
              ok: false,
              error: { code: -32602, message: 'Missing required string param "action"' },
            });
            return;
          }
          if (!milkyInstance) {
            sendRpcResponse(peer, {
              id: req.id,
              ok: false,
              error: { code: -501, message: "Milky plugin is not loaded in daemon" },
            });
            return;
          }
          const result = await targetAls.run(
            { instanceId: targetInstanceId, uin: targetUin },
            () => milkyInstance!.actions.execute(action, actionParams),
          );
          sendRpcResponse(peer, { id: req.id, ok: true, result });
          return;
        }
        case "native.getLoginInfo":
        case "native.invoke":
        case "ipc.emit":
        case "bridge.ping":
        case "binary.echo":
        case "file.forward": {
          const forwardRes = await invokeBridge(req.method, params, {
            targetInstanceId,
            targetUin,
            timeoutMs: req.timeoutMs,
            body: frame.type === FRAME_BINARY ? frame.body : undefined,
            fileRef,
          });
          sendRpcResponse(
            peer,
            { id: req.id, ok: true, result: forwardRes.result },
            {
              body: forwardRes.body.length > 0 ? forwardRes.body : undefined,
              fileRef: forwardRes.fileRef,
            },
          );
          return;
        }
        default: {
          // Allow forwarding arbitrary custom RPCs when an explicit target bridge is given.
          if (targetInstanceId || targetUin) {
            const forwardRes = await invokeBridge(req.method, params, {
              targetInstanceId,
              targetUin,
              timeoutMs: req.timeoutMs,
              body: frame.type === FRAME_BINARY ? frame.body : undefined,
              fileRef,
            });
            sendRpcResponse(
              peer,
              { id: req.id, ok: true, result: forwardRes.result },
              {
                body: forwardRes.body.length > 0 ? forwardRes.body : undefined,
                fileRef: forwardRes.fileRef,
              },
            );
            return;
          }
          sendRpcResponse(peer, {
            id: req.id,
            ok: false,
            error: { code: -32601, message: `Method not found: "${req.method}"` },
          });
        }
      }
    } catch (err) {
      sendRpcResponse(peer, {
        id: req.id,
        ok: false,
        error: {
          code: -32000,
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }

  function handleAuthenticatedFrame(peer: ConnectedPeer, frame: DecodedFrame): void {
    const kind = frame.meta.kind;
    if (kind === "ping" || kind === "pong" || kind === "heartbeat") {
      peer.lastHeartbeat = Date.now();
      if (peer.info) {
        peer.info.lastHeartbeat = peer.lastHeartbeat;
      }
    }
    if (kind === "ping") {
      writeFrame(
        peer.socket,
        encodeJsonFrame({ kind: "pong", timestamp: Date.now() }, maxFrameBytes),
      );
      return;
    }
    if (kind === "pong" || kind === "heartbeat") {
      return;
    }
    if (kind === "rpc_response") {
      const response = frame.meta.response as DaemonRpcResponse | undefined;
      if (response && typeof response.id === "string") {
        const entry = peer.pending.get(response.id);
        if (entry) {
          peer.pending.delete(response.id);
          clearTimeout(entry.timer);
          const fileRef =
            frame.type === FRAME_FILE_REF && isValidFileRef(frame.meta.fileRef)
              ? frame.meta.fileRef
              : undefined;
          entry.resolve({ response, body: frame.body, fileRef });
        }
      }
      return;
    }
    if (kind === "rpc_request") {
      const req = frame.meta.request as DaemonRpcRequest | undefined;
      if (req && typeof req.id === "string" && typeof req.method === "string") {
        void handleRpcRequest(peer, req, frame);
      }
      return;
    }

    // One-way event / binary / file_ref frame
    if (frame.type === FRAME_FILE_REF && isValidFileRef(frame.meta.fileRef)) {
      const fileRef = frame.meta.fileRef;
      for (const listener of fileRefListeners) {
        try {
          listener(fileRef, frame.meta);
        } catch {
          // Isolate listener error
        }
      }
      const targetId =
        typeof frame.meta.targetInstanceId === "string"
          ? frame.meta.targetInstanceId
          : undefined;
      const targetUin =
        typeof frame.meta.targetUin === "string"
          ? frame.meta.targetUin
          : undefined;
      if (targetId || targetUin) {
        const target = resolveTargetBridge(targetId, targetUin);
        if (target) {
          writeFrame(
            target.socket,
            encodeFileRefFrame(fileRef, frame.meta, maxFrameBytes),
          );
        }
      }
      return;
    }

    if (frame.type === FRAME_BINARY) {
      for (const listener of binaryListeners) {
        try {
          listener(frame.meta, frame.body);
        } catch {
          // Isolate listener error
        }
      }
      const targetId =
        typeof frame.meta.targetInstanceId === "string"
          ? frame.meta.targetInstanceId
          : undefined;
      const targetUin =
        typeof frame.meta.targetUin === "string"
          ? frame.meta.targetUin
          : undefined;
      if (targetId || targetUin) {
        const target = resolveTargetBridge(targetId, targetUin);
        if (target) {
          writeFrame(
            target.socket,
            encodeBinaryFrame(frame.meta, frame.body, maxFrameBytes),
          );
        }
      }
      return;
    }

    if (kind === "event" && typeof frame.meta.event === "string") {
      const eventName = frame.meta.event;
      const payload = frame.meta.payload as Record<string, unknown> | undefined;
      if (eventName === "native.event" && payload) {
        const service = typeof payload.service === "string" ? payload.service : "";
        const ev = typeof payload.event === "string" ? payload.event : "";
        const args = Array.isArray(payload.args) ? payload.args : [];
        const origin = (typeof payload.origin === "string" ? payload.origin : "kernel") as KernelOrigin;
        if (service && ev) {
          targetAls.run(
            { instanceId: peer.info?.instanceId, uin: peer.info?.uin },
            () => {
              multicastHub.dispatchWithResult(service, ev, args, {
                origin,
                mirrored: true,
                source: peer.info?.instanceId,
              });
            },
          );
        }
      } else if (eventName === "native.login" && peer.info && payload) {
        if (typeof payload.uin === "string") peer.info.uin = payload.uin;
        if (typeof payload.uid === "string") peer.info.uid = payload.uid;
        emitLifecycle("onLogin", {
          uin: peer.info.uin ?? "",
          uid: peer.info.uid,
          sessionId: peer.info.instanceId,
        });
      } else if (eventName === "native.logout" && peer.info) {
        emitLifecycle("onLogout", {
          uin: peer.info.uin,
          uid: peer.info.uid,
          reason: typeof payload?.reason === "string" ? payload.reason : "logout",
        });
      }

      const evt: Omit<DaemonEvent, "body"> = {
        event: eventName,
        instanceId: peer.info?.instanceId,
        uin: peer.info?.uin,
        timestamp:
          typeof frame.meta.timestamp === "number" ? frame.meta.timestamp : Date.now(),
        ...(payload !== undefined ? { payload } : {}),
      };
      for (const listener of eventListeners) {
        try {
          listener(evt);
        } catch {
          // Isolate listener error
        }
      }
    }
  }

  function handleHandshake(peer: ConnectedPeer, frame: DecodedFrame): void {
    if (frame.type !== FRAME_JSON || frame.meta.kind !== "handshake") {
      writeFrame(
        peer.socket,
        encodeJsonFrame(
          { kind: "handshake_ack", ok: false, error: "Expected handshake frame" },
          maxFrameBytes,
        ),
      );
      disconnectPeer(peer, "invalid handshake");
      return;
    }

    if (!verifyHandshakeToken(token, frame.meta.token)) {
      writeFrame(
        peer.socket,
        encodeJsonFrame(
          { kind: "handshake_ack", ok: false, error: "Unauthorized" },
          maxFrameBytes,
        ),
      );
      log("WARN", `Rejected unauthorized pipe connection (${peer.id})`);
      disconnectPeer(peer, "unauthorized");
      return;
    }

    if (peer.handshakeTimer) {
      clearTimeout(peer.handshakeTimer);
      peer.handshakeTimer = undefined;
    }

    peer.authenticated = true;
    peer.lastHeartbeat = Date.now();
    peer.role = frame.meta.role === "bridge" ? "bridge" : "client";

    if (peer.role === "bridge") {
      const requestedId =
        typeof frame.meta.instanceId === "string" && frame.meta.instanceId.length > 0
          ? frame.meta.instanceId
          : `qq-${peer.id}`;
      const existing = bridges.get(requestedId);
      const mode: RuntimeMode = frame.meta.mode === "gui" ? "gui" : "headless";
      const info: BridgeInstanceInfo = {
        instanceId: requestedId,
        pid: typeof frame.meta.pid === "number" ? frame.meta.pid : 0,
        ...(typeof frame.meta.uin === "string" && frame.meta.uin ? { uin: frame.meta.uin } : {}),
        ...(typeof frame.meta.uid === "string" && frame.meta.uid ? { uid: frame.meta.uid } : {}),
        mode,
        connectedAt: new Date().toISOString(),
        lastHeartbeat: peer.lastHeartbeat,
        capabilities: Array.isArray(frame.meta.capabilities)
          ? frame.meta.capabilities.filter((c): c is string => typeof c === "string")
          : ["native", "ipc", "binary", "file-ref"],
        ...(Array.isArray(frame.meta.services)
          ? {
              services: frame.meta.services.filter(
                (s): s is string => typeof s === "string",
              ),
            }
          : {}),
      };
      peer.info = info;
      bridges.set(info.instanceId, peer);
      serviceProxyCache.clear();
      if (!primaryInstanceId) {
        primaryInstanceId = info.instanceId;
      }
      if (existing && existing !== peer) {
        const replacedInfo = existing.info;
        // Disconnect stale duplicate AFTER registering replacement so primaryInstanceId stays put.
        disconnectPeer(existing, "replaced by duplicate instanceId");
        if (replacedInfo) {
          emitLifecycle("onLogout", {
            uin: replacedInfo.uin,
            uid: replacedInfo.uid,
            reason: "replaced by duplicate instanceId",
          });
        }
      }
      cancelIdleExit();
      log(
        "INFO",
        `Bridge connected: instanceId=${info.instanceId} pid=${info.pid}${info.uin ? ` uin=${info.uin}` : ""} mode=${info.mode}`,
      );
    }

    writeFrame(
      peer.socket,
      encodeJsonFrame(
        {
          kind: "handshake_ack",
          ok: true,
          protocolVersion: DAEMON_PROTOCOL_VERSION,
          version: Y7NT_VERSION,
          peerId: peer.id,
          ...(peer.info ? { instanceId: peer.info.instanceId } : {}),
        },
        maxFrameBytes,
      ),
    );

    if (peer.info) {
      broadcastEvent("bridge.connected", peer.info, {
        instanceId: peer.info.instanceId,
        uin: peer.info.uin,
      });
    }
  }

  function onConnection(socket: Socket): void {
    if (peers.size >= maxConnections) {
      log("WARN", `Rejecting connection: maxConnections (${maxConnections}) reached`);
      try {
        socket.destroy();
      } catch {
        // Ignore
      }
      return;
    }

    const preAuthLimit = Math.min(maxFrameBytes, PRE_AUTH_MAX_FRAME_BYTES);
    const peer: ConnectedPeer = {
      id: `p-${nextPeerSeq++}`,
      role: "client",
      socket,
      decoder: new FrameDecoder(preAuthLimit, Math.min(maxMetaBytes, preAuthLimit)),
      authenticated: false,
      lastHeartbeat: Date.now(),
      pending: new Map(),
    };
    peers.add(peer);

    peer.handshakeTimer = setTimeout(() => {
      if (!peer.authenticated) {
        disconnectPeer(peer, "handshake timeout");
      }
    }, DEFAULT_HANDSHAKE_TIMEOUT_MS);
    peer.handshakeTimer.unref?.();

    socket.on("data", (chunk: Buffer) => {
      let frames: DecodedFrame[];
      try {
        frames = peer.decoder.push(chunk);
      } catch (err) {
        log(
          "WARN",
          `Closing peer ${peer.id} due to frame error: ${err instanceof Error ? err.message : String(err)}`,
        );
        disconnectPeer(peer, "frame decode error");
        return;
      }
      for (const frame of frames) {
        if (!peer.authenticated) {
          const remainder = peer.decoder.drainRemainder();
          handleHandshake(peer, frame);
          if (!peer.authenticated) return;
          // Upgrade to full frame/meta limits after successful authentication.
          peer.decoder = new FrameDecoder(maxFrameBytes, maxMetaBytes);
          if (remainder.length > 0) {
            try {
              const trailing = peer.decoder.push(remainder);
              for (const tf of trailing) {
                handleAuthenticatedFrame(peer, tf);
              }
            } catch (err) {
              log(
                "WARN",
                `Closing peer ${peer.id} due to trailing frame error: ${err instanceof Error ? err.message : String(err)}`,
              );
              disconnectPeer(peer, "frame decode error");
              return;
            }
          }
        } else {
          handleAuthenticatedFrame(peer, frame);
        }
      }
    });

    socket.once("close", () => {
      disconnectPeer(peer, "socket closed");
    });

    socket.on("error", () => {
      disconnectPeer(peer, "socket error");
    });
  }

  async function mountBuiltInMilky(): Promise<void> {
    const hooks: PluginLifecycleHooks = {
      activate(ctx) {
        milkyInstance = attachMilkyPlugin(ctx);
      },
      deactivate() {
        milkyInstance?.dispose();
        milkyInstance = undefined;
      },
    };
    runtime.plugins.registerPlugin(
      {
        manifestVersion: 2,
        id: "bot-milky",
        name: "Bot Milky",
        version: MILKY_PROTOCOL_VERSION,
        engines: { y7nt: ">=0.1.0" },
        mode: ["gui", "headless"],
        platforms: ["win32", "linux", "darwin"],
        entry: { main: "./index.cjs" },
      },
      hooks,
    );
    await runtime.plugins.loadPlugin("bot-milky");
    milkyLoaded = runtime.plugins.getStatus("bot-milky")?.state === "active";
  }

  function startHeartbeatLoop(): void {
    if (heartbeatIntervalMs <= 0) return;
    const sweepMs = Math.max(25, Math.min(heartbeatIntervalMs, Math.floor(heartbeatTimeoutMs / 2) || 25));
    let lastPingSentAt = 0;

    heartbeatTimer = setInterval(() => {
      const now = Date.now();
      const shouldPing = now - lastPingSentAt >= heartbeatIntervalMs;
      if (shouldPing) lastPingSentAt = now;

      const pingFrame = shouldPing
        ? encodeJsonFrame({ kind: "ping", timestamp: now }, maxFrameBytes)
        : undefined;

      for (const peer of [...peers]) {
        if (!peer.authenticated) continue;
        if (now - peer.lastHeartbeat > heartbeatTimeoutMs) {
          log("WARN", `Evicting stale peer ${peer.info?.instanceId ?? peer.id} (heartbeat timeout)`);
          disconnectPeer(peer, "heartbeat timeout");
          continue;
        }
        if (pingFrame) {
          writeFrame(peer.socket, pingFrame);
        }
      }
    }, sweepMs);
    heartbeatTimer.unref?.();
  }

  async function start(): Promise<Y7NTDaemonStartResult> {
    if (started && !stopped) {
      return {
        endpoint,
        status: getStatus(),
        ...(routerInfo ? { router: routerInfo } : {}),
        ...(hmrInfo ? { hmr: hmrInfo } : {}),
      };
    }

    stopped = false;
    startedAtMs = Date.now();
    startedAt = new Date(startedAtMs).toISOString();

    // Protect live POSIX daemons from socket hijacking; prepare socket directory with 0o700.
    if (endpoint.transport === "unix") {
      const existingState = readDaemonState(endpoint.statePath);
      if (
        existingState &&
        existingState.pid !== process.pid &&
        existingState.pipePath === endpoint.path &&
        isPidAlive(existingState.pid)
      ) {
        throw new Error(
          `Another live Y7NT daemon (pid=${existingState.pid}) already owns ${endpoint.path}`,
        );
      }
      if (existsSync(endpoint.path)) {
        const alive = await probeUnixSocketAlive(endpoint.path);
        if (alive) {
          throw new Error(
            `Refusing to hijack active Unix domain socket at ${endpoint.path}`,
          );
        }
        try {
          unlinkSync(endpoint.path);
        } catch {
          // Ignore stale unlink failure
        }
      }
      mkdirSync(dirname(endpoint.path), { recursive: true, mode: 0o700 });
    }

    // Start Layer 3 runtime inside the daemon process.
    const runtimeStarted = await runtime.start();
    routerInfo = runtimeStarted.router;
    hmrInfo = runtimeStarted.hmr;

    if (autoLoadPlugins) {
      runtime.plugins.discover();
      await runtime.plugins.loadAll();
    }
    if (enableMilky) {
      await mountBuiltInMilky();
    }

    // Start Named-Pipe / UDS server.
    await new Promise<void>((resolveListen, rejectListen) => {
      const srv = net.createServer(onConnection);
      srv.once("error", rejectListen);
      srv.listen(endpoint.path, () => {
        srv.removeListener("error", rejectListen);
        if (endpoint.transport === "unix") {
          try {
            chmodSync(endpoint.path, 0o600);
          } catch {
            // Ignore chmod errors on filesystems that disallow it
          }
        }
        server = srv;
        resolveListen();
      });
    });

    started = true;
    startHeartbeatLoop();

    // Persist atomic state file (contains handshake token; never log it).
    const stateFile: DaemonStateFile = {
      version: Y7NT_VERSION,
      protocolVersion: DAEMON_PROTOCOL_VERSION,
      pid: process.pid,
      startedAt,
      pipePath: endpoint.path,
      transport: endpoint.transport,
      token,
      standalone,
      ...(routerInfo
        ? {
            router: {
              host: routerInfo.host,
              port: routerInfo.port,
              url: routerInfo.url,
            },
          }
        : {}),
      ...(hmrInfo
        ? {
            hmr: {
              host: hmrInfo.host,
              port: hmrInfo.port,
              url: hmrInfo.url,
            },
          }
        : {}),
    };
    writeDaemonStateAtomic(endpoint.statePath, stateFile);

    log(
      "INFO",
      `Y7NT daemon started (v${Y7NT_VERSION}, pid=${process.pid}, endpoint=${endpoint.path}, router=${routerInfo?.url ?? "none"}, standalone=${standalone})`,
    );

    if (idleExit) {
      maybeScheduleIdleExit();
    }

    return {
      endpoint,
      status: getStatus(),
      ...(routerInfo ? { router: routerInfo } : {}),
      ...(hmrInfo ? { hmr: hmrInfo } : {}),
    };
  }

  async function stop(): Promise<void> {
    if (stopped) return;
    stopped = true;
    cancelIdleExit();

    // Remove state file BEFORE closing server so new clients stop discovering a dying daemon.
    removeDaemonState(endpoint.statePath, process.pid);

    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = undefined;
    }

    for (const peer of [...peers]) {
      disconnectPeer(peer, "daemon stopping");
    }

    const srv = server;
    server = undefined;
    if (srv) {
      await withTimeout(
        new Promise<void>((resolveClose) => {
          srv.close(() => resolveClose());
        }),
        shutdownTimeoutMs,
      );
    }

    if (endpoint.transport === "unix" && existsSync(endpoint.path)) {
      try {
        unlinkSync(endpoint.path);
      } catch {
        // Ignore
      }
    }

    serviceProxyCache.clear();
    milkyInstance = undefined;
    milkyLoaded = false;
    multicastHub.dispose();
    await withTimeout(runtime.stop(), shutdownTimeoutMs);
    started = false;
    log("INFO", "Y7NT daemon stopped cleanly");
  }

  return {
    endpoint,
    token,
    runtime,
    nativeProxy,
    get running() {
      return started && !stopped;
    },
    start,
    stop,
    getStatus,
    listInstances,
    reloadDaemonPlugin,
    invokeBridge,
    withTargetInstance<T>(target: TargetRoutingContext, fn: () => T): T {
      return targetAls.run(target, fn);
    },
    onEvent(listener) {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
    onBinaryEvent(listener) {
      binaryListeners.add(listener);
      return () => binaryListeners.delete(listener);
    },
    onFileRef(listener) {
      fileRefListeners.add(listener);
      return () => fileRefListeners.delete(listener);
    },
  };
}

// Unused type guard helper reference kept clean
export type { KernelEventMeta };

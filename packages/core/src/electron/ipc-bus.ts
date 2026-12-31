/**
 * Non-stacking IPC observe/transform bus.
 *
 * Features:
 * - `AsyncLocalStorage` reentry guard and `correlationId` propagation
 * - Double-wrap-guarded hooks for `webContents.send`, `webContents.emit`, and
 *   `session.emit('-ipc-message', ...)`
 * - Supports Node `EventEmitter` array listeners (fixes QwQNT single-listener bug)
 * - Supports Electron 40 dual IPC arg layouts and `RM_IPC*` / `IPC_UP_` / `IPC_DOWN_` families
 * - Strict separation between read-only `observe()` taps and ordered `transform()` chains
 * - Audit trail recording `transformedBy`, `blockedBy`, and observer errors
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type {
  EffectDisposer,
  IpcBus,
  IpcDirection,
  IpcObserveHandler,
  IpcPacket,
  IpcTransformHandler,
  IpcTransformResult,
} from "@y7nt/sdk";

export type IpcChannelFamily = "rm-ipc" | "ipc-up" | "ipc-down" | "custom";

export interface IpcAsyncContext {
  correlationId: string;
  depth: number;
  activeKeys: Set<string>;
  origin?: string;
}

export interface IpcAuditRecord {
  correlationId: string;
  channel: string;
  family: IpcChannelFamily;
  direction: IpcDirection;
  webContentsId?: number;
  timestamp: number;
  outcome: "pass" | "replace" | "drop";
  transformedBy: string[];
  blockedBy?: string;
  dropReason?: string;
  observerErrors: Array<{ pluginId?: string; message: string }>;
  transformErrors: Array<{ pluginId?: string; message: string }>;
  reentryGuarded?: boolean;
}

export interface IpcWebContentsLike {
  readonly id?: number;
  send(channel: string, ...args: unknown[]): void;
  emit?(event: string, ...args: unknown[]): boolean | void;
  _events?: Record<string, unknown>;
}

export interface IpcSessionLike {
  emit(event: string, ...args: unknown[]): boolean | void;
  _events?: Record<string, unknown>;
}

export interface IpcBusLogger {
  debug?(message: string, meta?: unknown): void;
  warn?(message: string, meta?: unknown): void;
  error?(message: string, meta?: unknown): void;
}

export type IpcSnapshotMode = "shallow" | "deep-clone";

export interface IpcObserveOptions {
  direction?: IpcDirection;
  pluginId?: string;
  /**
   * Snapshot isolation mode for read-only observers.
   * - `"shallow"`: freezes only the outer packet & args array (zero-copy for `Uint8Array`/`Buffer`).
   * - `"deep-clone"`: recursively clones and freezes payload arguments.
   * Defaults to `"shallow"` for wildcard `"*"` observers and `"deep-clone"` otherwise (unless overridden on `IpcBusOptions`).
   */
  snapshotMode?: IpcSnapshotMode;
}

export interface IpcBusOptions {
  logger?: IpcBusLogger;
  observeTimeoutMs?: number;
  transformTimeoutMs?: number;
  maxAuditEntries?: number;
  maxReentryDepth?: number;
  /** Default snapshot mode for `observe()` taps when not specified per observer. */
  snapshotMode?: IpcSnapshotMode;
}

export interface ExtendedIpcBus extends IpcBus {
  /** Registers a read-only observer tap on a channel or "*" wildcard. */
  observe<TPayload = unknown>(
    channel: string,
    handler: IpcObserveHandler<TPayload>,
    options?: IpcObserveOptions,
  ): EffectDisposer;
  /** Hooks `webContents.send` and `webContents.emit` (double-wrap guarded via WeakSet). */
  attachWebContents(wc: IpcWebContentsLike): boolean;
  /** Hooks `session.emit('-ipc-message', ...)` with array-listener support (WeakSet guarded). */
  attachSession(session: IpcSessionLike): boolean;
  /** Runs `fn` inside a propagated `correlationId` context. */
  withCorrelationId<T>(correlationId: string, fn: () => T): T;
  /** Returns the current `AsyncLocalStorage` context frame if inside a dispatch. */
  getCurrentContext(): IpcAsyncContext | undefined;
  /** Returns recent IPC audit records (newest last). */
  getAuditLog(limit?: number): IpcAuditRecord[];
  /** Clears the in-memory audit ring buffer. */
  clearAuditLog(): void;
  /** Removes all observers and transforms. */
  dispose(): void;
}

const hookedWebContents = new WeakSet<object>();
const hookedIpcSessions = new WeakSet<object>();

export function classifyIpcChannel(channel: string): IpcChannelFamily {
  if (channel.startsWith("RM_IPC")) return "rm-ipc";
  if (channel.startsWith("IPC_UP_")) return "ipc-up";
  if (channel.startsWith("IPC_DOWN_")) return "ipc-down";
  return "custom";
}

export function inferIpcDirection(
  channel: string,
  fallback: IpcDirection = "up",
): IpcDirection {
  if (channel.startsWith("IPC_UP_")) return "up";
  if (channel.startsWith("IPC_DOWN_")) return "down";
  return fallback;
}

/**
 * Safely returns all listeners for an EventEmitter event whether stored as a
 * single function or an array of functions.
 */
export function getEmitterListeners(
  emitter: { _events?: Record<string, unknown> },
  event: string,
): Array<(...args: unknown[]) => unknown> {
  const entry = emitter._events?.[event];
  if (typeof entry === "function") {
    return [entry as (...args: unknown[]) => unknown];
  }
  if (Array.isArray(entry)) {
    return entry.filter(
      (item): item is (...args: unknown[]) => unknown => typeof item === "function",
    );
  }
  return [];
}

/**
 * Deeply clones and freezes a value for read-only observer isolation.
 * Falls back cleanly on non-cloneable objects (functions, symbols, circular refs).
 */
function cloneAndFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (seen.has(value as object)) {
    return value;
  }
  if (value instanceof Uint8Array) {
    const copy = new Uint8Array(value);
    return copy as unknown as T;
  }
  if (value instanceof Date) {
    return new Date(value.getTime()) as unknown as T;
  }
  seen.add(value as object);
  if (Array.isArray(value)) {
    const out = value.map((item) => cloneAndFreeze(item, seen));
    return Object.freeze(out) as unknown as T;
  }
  const copy: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    copy[key] = cloneAndFreeze(val, seen);
  }
  return Object.freeze(copy) as T;
}

async function runWithTimeout<T>(
  work: () => T | Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  if (timeoutMs <= 0 || !Number.isFinite(timeoutMs)) {
    return await work();
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(work),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Timeout after ${timeoutMs}ms in ${label}`));
        }, timeoutMs);
        if (typeof timer.unref === "function") {
          timer.unref();
        }
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

interface ParsedIpcEmitArgs {
  channel: string;
  payloadArgs: unknown[];
  rebuildEmitArgs: (nextArgs: unknown[]) => unknown[];
  webContentsId?: number;
}

/**
 * Parses both legacy and Electron 40 dual IPC emit argument layouts:
 * - Electron 40 internal: `(event, internal, channel, argsArray)`
 * - Standard/legacy: `(event, channel, ...payload)`
 */
function parseIpcEmitArgs(rawArgs: unknown[]): ParsedIpcEmitArgs | undefined {
  if (rawArgs.length < 2) {
    return undefined;
  }
  const maybeEvent = rawArgs[0] as
    | { sender?: { id?: number } }
    | undefined;
  const webContentsId =
    maybeEvent && typeof maybeEvent === "object" && maybeEvent.sender && typeof maybeEvent.sender.id === "number"
      ? maybeEvent.sender.id
      : undefined;

  // Electron 40 layout: (event, internal:boolean, channel:string, args:unknown[])
  if (typeof rawArgs[1] === "boolean" && typeof rawArgs[2] === "string") {
    const channel = rawArgs[2];
    const third = rawArgs[3];
    const hasArgsArray = Array.isArray(third);
    const payloadArgs = hasArgsArray ? [...third] : rawArgs.slice(3);
    return {
      channel,
      payloadArgs,
      webContentsId,
      rebuildEmitArgs: (nextArgs) =>
        hasArgsArray
          ? [rawArgs[0], rawArgs[1], channel, nextArgs]
          : [rawArgs[0], rawArgs[1], channel, ...nextArgs],
    };
  }

  // Standard layout: (event, channel:string, ...payload)
  if (typeof rawArgs[1] === "string") {
    const channel = rawArgs[1];
    const payloadArgs = rawArgs.slice(2);
    return {
      channel,
      payloadArgs,
      webContentsId,
      rebuildEmitArgs: (nextArgs) => [rawArgs[0], channel, ...nextArgs],
    };
  }

  return undefined;
}

interface ObserverRecord {
  handler: IpcObserveHandler;
  direction?: IpcDirection;
  pluginId?: string;
  snapshotMode: IpcSnapshotMode;
}

interface TransformRecord {
  handler: IpcTransformHandler;
  direction?: IpcDirection;
  priority: number;
  order: number;
  pluginId?: string;
}

/**
 * Normalizes SDK transform results (`drop`/`args`) as well as compatibility
 * results (`block`/`payload`).
 */
function normalizeTransformResult<TPayload>(
  raw: unknown,
): IpcTransformResult<TPayload> {
  if (!raw || typeof raw !== "object") {
    return { action: "pass" };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.action === "pass") {
    return { action: "pass" };
  }
  if (obj.action === "drop" || obj.action === "block") {
    return {
      action: "drop",
      reason: typeof obj.reason === "string" ? obj.reason : undefined,
    };
  }
  if (obj.action === "replace") {
    if (Array.isArray(obj.args)) {
      return { action: "replace", args: obj.args as TPayload[] };
    }
    if ("payload" in obj) {
      const payload = obj.payload;
      return {
        action: "replace",
        args: (Array.isArray(payload) ? payload : [payload]) as TPayload[],
      };
    }
  }
  return { action: "pass" };
}

export function createIpcBus(options?: IpcBusOptions): ExtendedIpcBus {
  const logger = options?.logger;
  const observeTimeoutMs = options?.observeTimeoutMs ?? 2000;
  const transformTimeoutMs = options?.transformTimeoutMs ?? 2000;
  const maxAuditEntries = options?.maxAuditEntries ?? 500;
  const maxReentryDepth = options?.maxReentryDepth ?? 8;

  const als = new AsyncLocalStorage<IpcAsyncContext>();
  const observers = new Map<string, Set<ObserverRecord>>();
  const transforms = new Map<string, TransformRecord[]>();
  const auditLog: IpcAuditRecord[] = [];
  let nextOrder = 1;

  const pushAudit = (record: IpcAuditRecord): void => {
    auditLog.push(record);
    if (auditLog.length > maxAuditEntries) {
      auditLog.splice(0, auditLog.length - maxAuditEntries);
    }
  };

  const observe: ExtendedIpcBus["observe"] = (channel, handler, opts) => {
    let set = observers.get(channel);
    if (!set) {
      set = new Set();
      observers.set(channel, set);
    }
    const snapshotMode: IpcSnapshotMode =
      opts?.snapshotMode ??
      options?.snapshotMode ??
      (channel === "*" ? "shallow" : "deep-clone");
    const record: ObserverRecord = {
      handler: handler as IpcObserveHandler,
      direction: opts?.direction,
      pluginId: opts?.pluginId,
      snapshotMode,
    };
    set.add(record);
    return () => {
      set?.delete(record);
      if (set && set.size === 0) {
        observers.delete(channel);
      }
    };
  };

  const transform: IpcBus["transform"] = (channel, handler, opts) => {
    let list = transforms.get(channel);
    if (!list) {
      list = [];
      transforms.set(channel, list);
    }
    const record: TransformRecord = {
      handler: handler as IpcTransformHandler,
      direction: opts?.direction,
      priority: opts?.priority ?? 0,
      order: nextOrder++,
      pluginId: opts?.pluginId,
    };
    list.push(record);
    list.sort((a, b) => b.priority - a.priority || a.order - b.order);
    return () => {
      const cur = transforms.get(channel);
      if (!cur) return;
      const idx = cur.indexOf(record);
      if (idx >= 0) cur.splice(idx, 1);
      if (cur.length === 0) {
        transforms.delete(channel);
      }
    };
  };

  const collectObservers = (packet: IpcPacket<unknown>): ObserverRecord[] => {
    const out: ObserverRecord[] = [];
    for (const key of [packet.channel, "*"]) {
      const set = observers.get(key);
      if (!set) continue;
      for (const rec of set) {
        if (rec.direction && rec.direction !== packet.direction) continue;
        out.push(rec);
      }
    }
    return out;
  };

  const collectTransforms = (packet: IpcPacket<unknown>): TransformRecord[] => {
    const out: TransformRecord[] = [];
    for (const key of [packet.channel, "*"]) {
      const list = transforms.get(key);
      if (!list) continue;
      for (const rec of list) {
        if (rec.direction && rec.direction !== packet.direction) continue;
        out.push(rec);
      }
    }
    out.sort((a, b) => b.priority - a.priority || a.order - b.order);
    return out;
  };

  const runSyncSnapshot = (packet: IpcPacket<unknown>): IpcTransformResult<unknown> => {
    const parentCtx = als.getStore();
    const correlationId = parentCtx?.correlationId ?? randomUUID();
    const key = `${packet.direction}:${packet.channel}`;
    const audit: IpcAuditRecord = {
      correlationId,
      channel: packet.channel,
      family: classifyIpcChannel(packet.channel),
      direction: packet.direction,
      webContentsId: packet.webContentsId,
      timestamp: packet.timestamp,
      outcome: "pass",
      transformedBy: [],
      observerErrors: [],
      transformErrors: [],
    };

    if (
      parentCtx &&
      (parentCtx.activeKeys.has(key) || parentCtx.depth >= maxReentryDepth)
    ) {
      audit.reentryGuarded = true;
      pushAudit(audit);
      return { action: "pass" };
    }

    const activeKeys = new Set(parentCtx?.activeKeys ?? []);
    activeKeys.add(key);
    const nextCtx: IpcAsyncContext = {
      correlationId,
      depth: (parentCtx?.depth ?? 0) + 1,
      activeKeys,
      origin: packet.origin ?? parentCtx?.origin,
    };

    return als.run(nextCtx, () => {
      // 1. Read-only observers (fire-and-forget isolated if async, caught if sync)
      const matchedObservers = collectObservers(packet);
      let cachedShallowSnapshot: Readonly<IpcPacket<unknown>> | undefined;
      for (const obs of matchedObservers) {
        let snapshot: Readonly<IpcPacket<unknown>>;
        if (obs.snapshotMode === "shallow") {
          if (!cachedShallowSnapshot) {
            cachedShallowSnapshot = Object.freeze({
              ...packet,
              args: Object.freeze(packet.args.slice()) as unknown[],
            });
          }
          snapshot = cachedShallowSnapshot;
        } else {
          snapshot = Object.freeze({
            ...packet,
            args: cloneAndFreeze(packet.args),
          });
        }
        try {
          const maybePromise = obs.handler(snapshot);
          if (maybePromise && typeof (maybePromise as Promise<void>).then === "function") {
            void runWithTimeout(() => maybePromise, observeTimeoutMs, `observe:${packet.channel}`).catch(
              (err: unknown) => {
                const msg = err instanceof Error ? err.message : String(err);
                audit.observerErrors.push({ pluginId: obs.pluginId, message: msg });
                logger?.warn?.("Async IPC observer error", {
                  channel: packet.channel,
                  pluginId: obs.pluginId,
                  error: msg,
                });
              },
            );
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          audit.observerErrors.push({ pluginId: obs.pluginId, message: msg });
          logger?.warn?.("Sync IPC observer error", {
            channel: packet.channel,
            pluginId: obs.pluginId,
            error: msg,
          });
        }
      }

      // 2. Sync transform chain (for synchronous Electron send/emit hooks)
      let currentArgs = [...packet.args];
      let replaced = false;
      const matchedTransforms = collectTransforms(packet);
      for (const tr of matchedTransforms) {
        try {
          const raw = tr.handler({
            ...packet,
            args: [...currentArgs],
          });
          if (raw && typeof (raw as Promise<unknown>).then === "function") {
            // Cannot await inside synchronous Electron send/emit; ignore async result safely.
            logger?.warn?.("Async transform ignored in synchronous IPC hook", {
              channel: packet.channel,
              pluginId: tr.pluginId,
            });
            continue;
          }
          const res = normalizeTransformResult(raw);
          if (res.action === "drop") {
            audit.outcome = "drop";
            audit.blockedBy = tr.pluginId ?? "anonymous";
            audit.dropReason = res.reason;
            pushAudit(audit);
            return res;
          }
          if (res.action === "replace") {
            currentArgs = [...res.args];
            replaced = true;
            audit.transformedBy.push(tr.pluginId ?? "anonymous");
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          audit.transformErrors.push({ pluginId: tr.pluginId, message: msg });
          logger?.warn?.("Sync IPC transform error", {
            channel: packet.channel,
            pluginId: tr.pluginId,
            error: msg,
          });
        }
      }

      audit.outcome = replaced ? "replace" : "pass";
      pushAudit(audit);
      return replaced ? { action: "replace", args: currentArgs } : { action: "pass" };
    });
  };

  const emit: IpcBus["emit"] = async <TPayload = unknown>(
    packet: IpcPacket<TPayload>,
  ): Promise<IpcTransformResult<TPayload>> => {
    const parentCtx = als.getStore();
    const correlationId = parentCtx?.correlationId ?? randomUUID();
    const key = `${packet.direction}:${packet.channel}`;
    const audit: IpcAuditRecord = {
      correlationId,
      channel: packet.channel,
      family: classifyIpcChannel(packet.channel),
      direction: packet.direction,
      webContentsId: packet.webContentsId,
      timestamp: packet.timestamp,
      outcome: "pass",
      transformedBy: [],
      observerErrors: [],
      transformErrors: [],
    };

    if (
      parentCtx &&
      (parentCtx.activeKeys.has(key) || parentCtx.depth >= maxReentryDepth)
    ) {
      audit.reentryGuarded = true;
      pushAudit(audit);
      return { action: "pass" };
    }

    const activeKeys = new Set(parentCtx?.activeKeys ?? []);
    activeKeys.add(key);
    const nextCtx: IpcAsyncContext = {
      correlationId,
      depth: (parentCtx?.depth ?? 0) + 1,
      activeKeys,
      origin: packet.origin ?? parentCtx?.origin,
    };

    return await als.run(nextCtx, async () => {
      // 1. Read-only observers (isolated with shallow/deep-clone snapshot, try/catch, and timeout)
      const matchedObservers = collectObservers(packet as IpcPacket<unknown>);
      let cachedShallowSnapshot: Readonly<IpcPacket<unknown>> | undefined;
      for (const obs of matchedObservers) {
        let snapshot: Readonly<IpcPacket<unknown>>;
        if (obs.snapshotMode === "shallow") {
          if (!cachedShallowSnapshot) {
            cachedShallowSnapshot = Object.freeze({
              ...packet,
              args: Object.freeze(packet.args.slice()) as TPayload[],
            }) as Readonly<IpcPacket<unknown>>;
          }
          snapshot = cachedShallowSnapshot;
        } else {
          snapshot = Object.freeze({
            ...packet,
            args: cloneAndFreeze(packet.args),
          }) as Readonly<IpcPacket<unknown>>;
        }
        try {
          await runWithTimeout(
            () => obs.handler(snapshot),
            observeTimeoutMs,
            `observe:${packet.channel}`,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          audit.observerErrors.push({ pluginId: obs.pluginId, message: msg });
          logger?.warn?.("IPC observer error", {
            channel: packet.channel,
            pluginId: obs.pluginId,
            error: msg,
          });
        }
      }

      // 2. Priority-ordered transform chain
      let currentArgs: unknown[] = [...packet.args];
      let replaced = false;
      const matchedTransforms = collectTransforms(packet as IpcPacket<unknown>);
      for (const tr of matchedTransforms) {
        try {
          const raw = await runWithTimeout(
            () =>
              tr.handler({
                ...packet,
                args: [...currentArgs],
              }),
            transformTimeoutMs,
            `transform:${packet.channel}`,
          );
          const res = normalizeTransformResult<TPayload>(raw);
          if (res.action === "drop") {
            audit.outcome = "drop";
            audit.blockedBy = tr.pluginId ?? "anonymous";
            audit.dropReason = res.reason;
            pushAudit(audit);
            return res;
          }
          if (res.action === "replace") {
            currentArgs = [...res.args];
            replaced = true;
            audit.transformedBy.push(tr.pluginId ?? "anonymous");
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          audit.transformErrors.push({ pluginId: tr.pluginId, message: msg });
          logger?.warn?.("IPC transform error", {
            channel: packet.channel,
            pluginId: tr.pluginId,
            error: msg,
          });
        }
      }

      audit.outcome = replaced ? "replace" : "pass";
      pushAudit(audit);
      return replaced
        ? { action: "replace", args: currentArgs as TPayload[] }
        : { action: "pass" };
    });
  };

  const attachWebContents = (wc: IpcWebContentsLike): boolean => {
    if (hookedWebContents.has(wc)) {
      return false;
    }

    const originalSend = wc.send.bind(wc);
    wc.send = (channel: string, ...args: unknown[]) => {
      const res = runSyncSnapshot({
        channel,
        direction: inferIpcDirection(channel, "down"),
        args,
        webContentsId: wc.id,
        origin: "webContents.send",
        timestamp: Date.now(),
      });
      if (res.action === "drop") {
        return;
      }
      const nextArgs = res.action === "replace" ? res.args : args;
      originalSend(channel, ...nextArgs);
    };

    if (typeof wc.emit === "function") {
      const originalEmit = wc.emit.bind(wc);
      wc.emit = (event: string, ...rawArgs: unknown[]) => {
        if (event === "ipc-message" || event === "-ipc-message") {
          const parsed = parseIpcEmitArgs(rawArgs);
          if (parsed) {
            const res = runSyncSnapshot({
              channel: parsed.channel,
              direction: inferIpcDirection(parsed.channel, "up"),
              args: parsed.payloadArgs,
              webContentsId: parsed.webContentsId ?? wc.id,
              origin: `webContents.emit:${event}`,
              timestamp: Date.now(),
            });
            if (res.action === "drop") {
              return false;
            }
            const finalRaw =
              res.action === "replace"
                ? parsed.rebuildEmitArgs(res.args)
                : rawArgs;
            return originalEmit(event, ...finalRaw);
          }
        }
        return originalEmit(event, ...rawArgs);
      };
    }

    hookedWebContents.add(wc);
    return true;
  };

  const attachSession = (session: IpcSessionLike): boolean => {
    if (hookedIpcSessions.has(session)) {
      return false;
    }

    const originalEmit = session.emit.bind(session);
    session.emit = (event: string, ...rawArgs: unknown[]) => {
      if (event !== "-ipc-message") {
        return originalEmit(event, ...rawArgs);
      }

      const parsed = parseIpcEmitArgs(rawArgs);
      if (!parsed) {
        return originalEmit(event, ...rawArgs);
      }

      const res = runSyncSnapshot({
        channel: parsed.channel,
        direction: inferIpcDirection(parsed.channel, "up"),
        args: parsed.payloadArgs,
        webContentsId: parsed.webContentsId,
        origin: "session.emit:-ipc-message",
        timestamp: Date.now(),
      });

      if (res.action === "drop") {
        return false;
      }

      const finalRaw =
        res.action === "replace"
          ? parsed.rebuildEmitArgs(res.args)
          : rawArgs;

      // Support both single-function and array listeners on `_events['-ipc-message']`
      // (fixes QwQNT's bug where array listeners were dropped or broken).
      const listeners = getEmitterListeners(session, event);
      if (listeners.length > 1) {
        for (const listener of listeners) {
          listener(...finalRaw);
        }
        return true;
      }

      return originalEmit(event, ...finalRaw);
    };

    hookedIpcSessions.add(session);
    return true;
  };

  return {
    observe,
    transform,
    emit,
    attachWebContents,
    attachSession,
    withCorrelationId: <T>(correlationId: string, fn: () => T): T => {
      const parent = als.getStore();
      return als.run(
        {
          correlationId,
          depth: parent?.depth ?? 0,
          activeKeys: new Set(parent?.activeKeys ?? []),
          origin: parent?.origin,
        },
        fn,
      );
    },
    getCurrentContext: () => als.getStore(),
    getAuditLog: (limit = 100) => auditLog.slice(-limit).map((r) => ({ ...r })),
    clearAuditLog: () => {
      auditLog.length = 0;
    },
    dispose: () => {
      observers.clear();
      transforms.clear();
      auditLog.length = 0;
    },
  };
}

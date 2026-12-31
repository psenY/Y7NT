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

/**
 * Optional zero-allocation pre-filter evaluated before `AsyncLocalStorage.run`,
 * `Date.now()`, argument slicing, or freezing on hot IPC paths.
 */
export type IpcPacketPredicate = (
  channel: string,
  args: readonly unknown[],
  argsStart?: number,
) => boolean;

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
  /** Optional zero-allocation predicate to skip unmatched packets before snapshotting. */
  predicate?: IpcPacketPredicate;
}

export interface IpcBusOptions {
  logger?: IpcBusLogger;
  observeTimeoutMs?: number;
  transformTimeoutMs?: number;
  maxAuditEntries?: number;
  maxReentryDepth?: number;
  /** Default snapshot mode for `observe()` taps when not specified per observer. */
  snapshotMode?: IpcSnapshotMode;
  /**
   * Whether unmodified pass-through packets (no replace/drop/error/reentry) are
   * recorded in the in-memory audit ring buffer. Defaults to `true` for backward
   * compatibility; pass `false` in production for zero-allocation fast-path dispatch.
   */
  auditPassThrough?: boolean;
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
  /** Returns `true` if at least one observer or transform matches `(channel, direction)`. */
  hasMatchedListeners(channel: string, direction: IpcDirection): boolean;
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
 * Zero-allocation peek of the IPC channel name from `emit` arguments.
 */
function peekIpcChannel(rawArgs: unknown[]): string | undefined {
  if (rawArgs.length < 2) {
    return undefined;
  }
  if (typeof rawArgs[1] === "boolean" && typeof rawArgs[2] === "string") {
    return rawArgs[2];
  }
  if (typeof rawArgs[1] === "string") {
    return rawArgs[1];
  }
  return undefined;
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
  predicate?: IpcPacketPredicate;
}

interface TransformRecord {
  handler: IpcTransformHandler;
  direction?: IpcDirection;
  priority: number;
  order: number;
  pluginId?: string;
  predicate?: IpcPacketPredicate;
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
  const auditPassThrough = options?.auditPassThrough ?? true;

  const als = new AsyncLocalStorage<IpcAsyncContext>();
  const observers = new Map<string, Set<ObserverRecord>>();
  const transforms = new Map<string, TransformRecord[]>();

  // O(1) circular ring buffer for audit records
  let auditRing: Array<IpcAuditRecord | undefined> =
    maxAuditEntries > 0 ? new Array<IpcAuditRecord | undefined>(maxAuditEntries) : [];
  let auditHead = 0;
  let auditSize = 0;

  // Fast listener counters for zero-allocation unmatched fast paths
  let totalObservers = 0;
  let totalTransforms = 0;
  let wildcardObsUp = 0;
  let wildcardObsDown = 0;
  let wildcardTrUp = 0;
  let wildcardTrDown = 0;
  let wildcardObsUpUnfiltered = 0;
  let wildcardObsDownUnfiltered = 0;
  let wildcardTrUpUnfiltered = 0;
  let wildcardTrDownUnfiltered = 0;

  let nextOrder = 1;
  let correlationSeq = 0;

  const nextCorrelationId = (): string => `ipc-${++correlationSeq}`;

  const pushAudit = (record: IpcAuditRecord): void => {
    if (maxAuditEntries <= 0 || auditRing.length === 0) return;
    auditRing[auditHead] = record;
    auditHead = (auditHead + 1) % maxAuditEntries;
    if (auditSize < maxAuditEntries) {
      auditSize += 1;
    }
  };

  const buildAuditRecord = (
    correlationId: string,
    packet: IpcPacket<unknown>,
    outcome: "pass" | "replace" | "drop",
    transformedBy?: string[],
    observerErrors?: Array<{ pluginId?: string; message: string }>,
    transformErrors?: Array<{ pluginId?: string; message: string }>,
    blockedBy?: string,
    dropReason?: string,
    reentryGuarded?: boolean,
  ): IpcAuditRecord => {
    const rec: IpcAuditRecord = {
      correlationId,
      channel: packet.channel,
      family: classifyIpcChannel(packet.channel),
      direction: packet.direction,
      webContentsId: packet.webContentsId,
      timestamp: packet.timestamp,
      outcome,
      transformedBy: transformedBy ?? [],
      observerErrors: observerErrors ?? [],
      transformErrors: transformErrors ?? [],
    };
    if (blockedBy !== undefined) rec.blockedBy = blockedBy;
    if (dropReason !== undefined) rec.dropReason = dropReason;
    if (reentryGuarded) rec.reentryGuarded = true;
    return rec;
  };

  const hasMatchedListeners = (channel: string, direction: IpcDirection): boolean => {
    if (totalObservers === 0 && totalTransforms === 0) return false;
    if (direction === "down") {
      if (wildcardObsDown > 0 || wildcardTrDown > 0) return true;
    } else if (wildcardObsUp > 0 || wildcardTrUp > 0) {
      return true;
    }
    const obsSet = observers.get(channel);
    if (obsSet && obsSet.size > 0) {
      for (const rec of obsSet) {
        if (!rec.direction || rec.direction === direction) return true;
      }
    }
    const trList = transforms.get(channel);
    if (trList && trList.length > 0) {
      for (let i = 0; i < trList.length; i++) {
        const dir = trList[i]!.direction;
        if (!dir || dir === direction) return true;
      }
    }
    return false;
  };

  const hasMatchedListenersForArgs = (
    channel: string,
    direction: IpcDirection,
    args: readonly unknown[],
    argsStart = 0,
  ): boolean => {
    if (totalObservers === 0 && totalTransforms === 0) return false;
    if (direction === "down") {
      if (wildcardObsDownUnfiltered > 0 || wildcardTrDownUnfiltered > 0) return true;
    } else if (wildcardObsUpUnfiltered > 0 || wildcardTrUpUnfiltered > 0) {
      return true;
    }
    const obsSet = observers.get(channel);
    if (obsSet && obsSet.size > 0) {
      for (const rec of obsSet) {
        if (rec.direction && rec.direction !== direction) continue;
        if (!rec.predicate || rec.predicate(channel, args, argsStart)) return true;
      }
    }
    const trList = transforms.get(channel);
    if (trList && trList.length > 0) {
      for (let i = 0; i < trList.length; i++) {
        const rec = trList[i]!;
        if (rec.direction && rec.direction !== direction) continue;
        if (!rec.predicate || rec.predicate(channel, args, argsStart)) return true;
      }
    }
    if (direction === "down" ? wildcardObsDown > 0 : wildcardObsUp > 0) {
      const wildcardObs = observers.get("*");
      if (wildcardObs && wildcardObs.size > 0) {
        for (const rec of wildcardObs) {
          if (rec.direction && rec.direction !== direction) continue;
          if (!rec.predicate || rec.predicate(channel, args, argsStart)) return true;
        }
      }
    }
    if (direction === "down" ? wildcardTrDown > 0 : wildcardTrUp > 0) {
      const wildcardTr = transforms.get("*");
      if (wildcardTr && wildcardTr.length > 0) {
        for (let i = 0; i < wildcardTr.length; i++) {
          const rec = wildcardTr[i]!;
          if (rec.direction && rec.direction !== direction) continue;
          if (!rec.predicate || rec.predicate(channel, args, argsStart)) return true;
        }
      }
    }
    return false;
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
    const direction = opts?.direction;
    const predicate = opts?.predicate;
    const record: ObserverRecord = {
      handler: handler as IpcObserveHandler,
      direction,
      pluginId: opts?.pluginId,
      snapshotMode,
      predicate,
    };
    set.add(record);
    totalObservers += 1;
    if (channel === "*") {
      if (!direction || direction === "up") {
        wildcardObsUp += 1;
        if (!predicate) wildcardObsUpUnfiltered += 1;
      }
      if (!direction || direction === "down") {
        wildcardObsDown += 1;
        if (!predicate) wildcardObsDownUnfiltered += 1;
      }
    }
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      if (set!.delete(record)) {
        totalObservers -= 1;
        if (channel === "*") {
          if (!direction || direction === "up") {
            wildcardObsUp -= 1;
            if (!predicate) wildcardObsUpUnfiltered -= 1;
          }
          if (!direction || direction === "down") {
            wildcardObsDown -= 1;
            if (!predicate) wildcardObsDownUnfiltered -= 1;
          }
        }
        if (set!.size === 0) {
          observers.delete(channel);
        }
      }
    };
  };

  const transform: IpcBus["transform"] = (channel, handler, opts) => {
    let list = transforms.get(channel);
    if (!list) {
      list = [];
      transforms.set(channel, list);
    }
    const direction = opts?.direction;
    const predicate = (opts as { predicate?: IpcPacketPredicate } | undefined)?.predicate;
    const record: TransformRecord = {
      handler: handler as IpcTransformHandler,
      direction,
      priority: opts?.priority ?? 0,
      order: nextOrder++,
      pluginId: opts?.pluginId,
      predicate,
    };
    list.push(record);
    list.sort((a, b) => b.priority - a.priority || a.order - b.order);
    totalTransforms += 1;
    if (channel === "*") {
      if (!direction || direction === "up") {
        wildcardTrUp += 1;
        if (!predicate) wildcardTrUpUnfiltered += 1;
      }
      if (!direction || direction === "down") {
        wildcardTrDown += 1;
        if (!predicate) wildcardTrDownUnfiltered += 1;
      }
    }
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      const cur = transforms.get(channel);
      if (!cur) return;
      const idx = cur.indexOf(record);
      if (idx >= 0) {
        cur.splice(idx, 1);
        totalTransforms -= 1;
        if (channel === "*") {
          if (!direction || direction === "up") {
            wildcardTrUp -= 1;
            if (!predicate) wildcardTrUpUnfiltered -= 1;
          }
          if (!direction || direction === "down") {
            wildcardTrDown -= 1;
            if (!predicate) wildcardTrDownUnfiltered -= 1;
          }
        }
        if (cur.length === 0) {
          transforms.delete(channel);
        }
      }
    };
  };

  const collectObservers = (packet: IpcPacket<unknown>): ObserverRecord[] | undefined => {
    if (totalObservers === 0) return undefined;
    const channelSet = observers.get(packet.channel);
    const wildcardSet = observers.get("*");
    if (!channelSet && !wildcardSet) return undefined;
    let out: ObserverRecord[] | undefined;
    if (channelSet) {
      for (const rec of channelSet) {
        if (rec.direction && rec.direction !== packet.direction) continue;
        if (rec.predicate && !rec.predicate(packet.channel, packet.args, 0)) continue;
        if (!out) out = [];
        out.push(rec);
      }
    }
    if (wildcardSet) {
      for (const rec of wildcardSet) {
        if (rec.direction && rec.direction !== packet.direction) continue;
        if (rec.predicate && !rec.predicate(packet.channel, packet.args, 0)) continue;
        if (!out) out = [];
        out.push(rec);
      }
    }
    return out;
  };

  const collectTransforms = (packet: IpcPacket<unknown>): TransformRecord[] | undefined => {
    if (totalTransforms === 0) return undefined;
    const channelList = transforms.get(packet.channel);
    const wildcardList = transforms.get("*");
    if (!channelList && !wildcardList) return undefined;
    let out: TransformRecord[] | undefined;
    if (channelList) {
      for (let i = 0; i < channelList.length; i++) {
        const rec = channelList[i]!;
        if (rec.direction && rec.direction !== packet.direction) continue;
        if (rec.predicate && !rec.predicate(packet.channel, packet.args, 0)) continue;
        if (!out) out = [];
        out.push(rec);
      }
    }
    if (wildcardList) {
      for (let i = 0; i < wildcardList.length; i++) {
        const rec = wildcardList[i]!;
        if (rec.direction && rec.direction !== packet.direction) continue;
        if (rec.predicate && !rec.predicate(packet.channel, packet.args, 0)) continue;
        if (!out) out = [];
        out.push(rec);
      }
    }
    if (out && out.length > 1) {
      out.sort((a, b) => b.priority - a.priority || a.order - b.order);
    }
    return out;
  };

  const runSyncSnapshot = (packet: IpcPacket<unknown>): IpcTransformResult<unknown> => {
    const parentCtx = als.getStore();
    if (
      !auditPassThrough &&
      !parentCtx &&
      !hasMatchedListenersForArgs(packet.channel, packet.direction, packet.args, 0)
    ) {
      return { action: "pass" };
    }
    const correlationId = parentCtx?.correlationId ?? nextCorrelationId();
    const key = `${packet.direction}:${packet.channel}`;

    if (
      parentCtx &&
      (parentCtx.activeKeys.has(key) || parentCtx.depth >= maxReentryDepth)
    ) {
      pushAudit(
        buildAuditRecord(
          correlationId,
          packet,
          "pass",
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          true,
        ),
      );
      return { action: "pass" };
    }

    const activeKeys = parentCtx ? new Set(parentCtx.activeKeys) : new Set<string>();
    activeKeys.add(key);
    const nextCtx: IpcAsyncContext = {
      correlationId,
      depth: (parentCtx?.depth ?? 0) + 1,
      activeKeys,
      origin: packet.origin ?? parentCtx?.origin,
    };

    return als.run(nextCtx, () => {
      let audit: IpcAuditRecord | undefined = auditPassThrough
        ? buildAuditRecord(correlationId, packet, "pass")
        : undefined;
      let transformedBy: string[] | undefined = audit?.transformedBy;
      let observerErrors: Array<{ pluginId?: string; message: string }> | undefined =
        audit?.observerErrors;
      let transformErrors: Array<{ pluginId?: string; message: string }> | undefined =
        audit?.transformErrors;

      // 1. Read-only observers (fire-and-forget isolated if async, caught if sync)
      const matchedObservers = collectObservers(packet);
      if (matchedObservers) {
        let cachedShallowSnapshot: Readonly<IpcPacket<unknown>> | undefined;
        for (let i = 0; i < matchedObservers.length; i++) {
          const obs = matchedObservers[i]!;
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
                  if (audit) {
                    audit.observerErrors.push({ pluginId: obs.pluginId, message: msg });
                  } else {
                    audit = buildAuditRecord(
                      correlationId,
                      packet,
                      "pass",
                      transformedBy,
                      [{ pluginId: obs.pluginId, message: msg }],
                      transformErrors,
                    );
                    pushAudit(audit);
                  }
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
            if (!observerErrors) observerErrors = [];
            observerErrors.push({ pluginId: obs.pluginId, message: msg });
            logger?.warn?.("Sync IPC observer error", {
              channel: packet.channel,
              pluginId: obs.pluginId,
              error: msg,
            });
          }
        }
      }

      // 2. Sync transform chain (for synchronous Electron send/emit hooks)
      let currentArgs = packet.args;
      let replaced = false;
      const matchedTransforms = collectTransforms(packet);
      if (matchedTransforms) {
        const singleTransform = matchedTransforms.length === 1;
        for (let i = 0; i < matchedTransforms.length; i++) {
          const tr = matchedTransforms[i]!;
          try {
            const trPacket =
              singleTransform && !replaced
                ? packet
                : { ...packet, args: [...currentArgs] };
            const raw = tr.handler(trPacket);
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
              if (!audit) {
                audit = buildAuditRecord(
                  correlationId,
                  packet,
                  "drop",
                  transformedBy,
                  observerErrors,
                  transformErrors,
                  tr.pluginId ?? "anonymous",
                  res.reason,
                );
              } else {
                audit.outcome = "drop";
                audit.blockedBy = tr.pluginId ?? "anonymous";
                audit.dropReason = res.reason;
              }
              pushAudit(audit);
              return res;
            }
            if (res.action === "replace") {
              currentArgs = singleTransform ? res.args : [...res.args];
              replaced = true;
              if (!transformedBy) transformedBy = [];
              transformedBy.push(tr.pluginId ?? "anonymous");
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (!transformErrors) transformErrors = [];
            transformErrors.push({ pluginId: tr.pluginId, message: msg });
            logger?.warn?.("Sync IPC transform error", {
              channel: packet.channel,
              pluginId: tr.pluginId,
              error: msg,
            });
          }
        }
      }

      const outcome = replaced ? "replace" : "pass";
      if (
        audit ||
        replaced ||
        (observerErrors && observerErrors.length > 0) ||
        (transformErrors && transformErrors.length > 0)
      ) {
        if (!audit) {
          audit = buildAuditRecord(
            correlationId,
            packet,
            outcome,
            transformedBy,
            observerErrors,
            transformErrors,
          );
        } else {
          audit.outcome = outcome;
        }
        pushAudit(audit);
      }
      return replaced ? { action: "replace", args: currentArgs } : { action: "pass" };
    });
  };

  const emit: IpcBus["emit"] = async <TPayload = unknown>(
    packet: IpcPacket<TPayload>,
  ): Promise<IpcTransformResult<TPayload>> => {
    const parentCtx = als.getStore();
    if (
      !auditPassThrough &&
      !parentCtx &&
      !hasMatchedListenersForArgs(packet.channel, packet.direction, packet.args, 0)
    ) {
      return { action: "pass" };
    }
    const correlationId = parentCtx?.correlationId ?? nextCorrelationId();
    const key = `${packet.direction}:${packet.channel}`;

    if (
      parentCtx &&
      (parentCtx.activeKeys.has(key) || parentCtx.depth >= maxReentryDepth)
    ) {
      pushAudit(
        buildAuditRecord(
          correlationId,
          packet as IpcPacket<unknown>,
          "pass",
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          true,
        ),
      );
      return { action: "pass" };
    }

    const activeKeys = parentCtx ? new Set(parentCtx.activeKeys) : new Set<string>();
    activeKeys.add(key);
    const nextCtx: IpcAsyncContext = {
      correlationId,
      depth: (parentCtx?.depth ?? 0) + 1,
      activeKeys,
      origin: packet.origin ?? parentCtx?.origin,
    };

    return await als.run(nextCtx, async () => {
      let audit: IpcAuditRecord | undefined = auditPassThrough
        ? buildAuditRecord(correlationId, packet as IpcPacket<unknown>, "pass")
        : undefined;
      let transformedBy: string[] | undefined = audit?.transformedBy;
      let observerErrors: Array<{ pluginId?: string; message: string }> | undefined =
        audit?.observerErrors;
      let transformErrors: Array<{ pluginId?: string; message: string }> | undefined =
        audit?.transformErrors;

      // 1. Read-only observers (isolated with shallow/deep-clone snapshot, try/catch, and timeout)
      const matchedObservers = collectObservers(packet as IpcPacket<unknown>);
      if (matchedObservers) {
        let cachedShallowSnapshot: Readonly<IpcPacket<unknown>> | undefined;
        for (let i = 0; i < matchedObservers.length; i++) {
          const obs = matchedObservers[i]!;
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
            if (!observerErrors) observerErrors = [];
            observerErrors.push({ pluginId: obs.pluginId, message: msg });
            logger?.warn?.("IPC observer error", {
              channel: packet.channel,
              pluginId: obs.pluginId,
              error: msg,
            });
          }
        }
      }

      // 2. Priority-ordered transform chain
      let currentArgs: unknown[] = packet.args;
      let replaced = false;
      const matchedTransforms = collectTransforms(packet as IpcPacket<unknown>);
      if (matchedTransforms) {
        for (let i = 0; i < matchedTransforms.length; i++) {
          const tr = matchedTransforms[i]!;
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
              if (!audit) {
                audit = buildAuditRecord(
                  correlationId,
                  packet as IpcPacket<unknown>,
                  "drop",
                  transformedBy,
                  observerErrors,
                  transformErrors,
                  tr.pluginId ?? "anonymous",
                  res.reason,
                );
              } else {
                audit.outcome = "drop";
                audit.blockedBy = tr.pluginId ?? "anonymous";
                audit.dropReason = res.reason;
              }
              pushAudit(audit);
              return res;
            }
            if (res.action === "replace") {
              currentArgs = [...res.args];
              replaced = true;
              if (!transformedBy) transformedBy = [];
              transformedBy.push(tr.pluginId ?? "anonymous");
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (!transformErrors) transformErrors = [];
            transformErrors.push({ pluginId: tr.pluginId, message: msg });
            logger?.warn?.("IPC transform error", {
              channel: packet.channel,
              pluginId: tr.pluginId,
              error: msg,
            });
          }
        }
      }

      const outcome = replaced ? "replace" : "pass";
      if (
        audit ||
        replaced ||
        (observerErrors && observerErrors.length > 0) ||
        (transformErrors && transformErrors.length > 0)
      ) {
        if (!audit) {
          audit = buildAuditRecord(
            correlationId,
            packet as IpcPacket<unknown>,
            outcome,
            transformedBy,
            observerErrors,
            transformErrors,
          );
        } else {
          audit.outcome = outcome;
        }
        pushAudit(audit);
      }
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
      if (!auditPassThrough && totalObservers === 0 && totalTransforms === 0) {
        originalSend(channel, ...args);
        return;
      }
      const direction = inferIpcDirection(channel, "down");
      if (!auditPassThrough && !hasMatchedListenersForArgs(channel, direction, args, 0)) {
        originalSend(channel, ...args);
        return;
      }
      const res = runSyncSnapshot({
        channel,
        direction,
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
        if (event !== "ipc-message" && event !== "-ipc-message") {
          return originalEmit(event, ...rawArgs);
        }
        if (!auditPassThrough && totalObservers === 0 && totalTransforms === 0) {
          return originalEmit(event, ...rawArgs);
        }
        const peekedChannel = peekIpcChannel(rawArgs);
        if (!peekedChannel) {
          return originalEmit(event, ...rawArgs);
        }
        const direction = inferIpcDirection(peekedChannel, "up");
        if (!auditPassThrough) {
          const isE40 = typeof rawArgs[1] === "boolean";
          const checkArgs =
            isE40 && Array.isArray(rawArgs[3]) ? rawArgs[3] : rawArgs;
          const checkStart = isE40 ? (Array.isArray(rawArgs[3]) ? 0 : 3) : 2;
          if (!hasMatchedListenersForArgs(peekedChannel, direction, checkArgs, checkStart)) {
            return originalEmit(event, ...rawArgs);
          }
        }
        const parsed = parseIpcEmitArgs(rawArgs);
        if (!parsed) {
          return originalEmit(event, ...rawArgs);
        }
        const res = runSyncSnapshot({
          channel: parsed.channel,
          direction,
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

      if (!auditPassThrough && totalObservers === 0 && totalTransforms === 0) {
        return originalEmit(event, ...rawArgs);
      }

      const peekedChannel = peekIpcChannel(rawArgs);
      if (!peekedChannel) {
        return originalEmit(event, ...rawArgs);
      }

      const direction = inferIpcDirection(peekedChannel, "up");
      if (!auditPassThrough) {
        const isE40 = typeof rawArgs[1] === "boolean";
        const checkArgs =
          isE40 && Array.isArray(rawArgs[3]) ? rawArgs[3] : rawArgs;
        const checkStart = isE40 ? (Array.isArray(rawArgs[3]) ? 0 : 3) : 2;
        if (!hasMatchedListenersForArgs(peekedChannel, direction, checkArgs, checkStart)) {
          return originalEmit(event, ...rawArgs);
        }
      }

      const parsed = parseIpcEmitArgs(rawArgs);
      if (!parsed) {
        return originalEmit(event, ...rawArgs);
      }

      const res = runSyncSnapshot({
        channel: parsed.channel,
        direction,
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
      // without allocating a wrapper array on the common single-function fast path.
      const rawEntry = session._events?.[event];
      if (Array.isArray(rawEntry)) {
        const listeners = getEmitterListeners(session, event);
        if (listeners.length > 1) {
          for (let i = 0; i < listeners.length; i++) {
            listeners[i]!(...finalRaw);
          }
          return true;
        }
      }

      return originalEmit(event, ...finalRaw);
    };

    hookedIpcSessions.add(session);
    return true;
  };

  const getAuditLog = (limit = 100): IpcAuditRecord[] => {
    if (auditSize === 0 || limit <= 0 || maxAuditEntries <= 0 || auditRing.length === 0) {
      return [];
    }
    const count = Math.min(limit, auditSize);
    const out: IpcAuditRecord[] = new Array<IpcAuditRecord>(count);
    const start = (auditHead - count + maxAuditEntries) % maxAuditEntries;
    for (let i = 0; i < count; i++) {
      out[i] = { ...auditRing[(start + i) % maxAuditEntries]! };
    }
    return out;
  };

  const clearAuditLog = (): void => {
    if (auditRing.length > 0) {
      auditRing.fill(undefined);
    }
    auditHead = 0;
    auditSize = 0;
  };

  return {
    observe,
    transform,
    emit,
    attachWebContents,
    attachSession,
    hasMatchedListeners,
    withCorrelationId: <T>(correlationId: string, fn: () => T): T => {
      const parent = als.getStore();
      return als.run(
        {
          correlationId,
          depth: parent?.depth ?? 0,
          activeKeys: parent ? new Set(parent.activeKeys) : new Set<string>(),
          origin: parent?.origin,
        },
        fn,
      );
    },
    getCurrentContext: () => als.getStore(),
    getAuditLog,
    clearAuditLog,
    dispose: () => {
      observers.clear();
      transforms.clear();
      totalObservers = 0;
      totalTransforms = 0;
      wildcardObsUp = 0;
      wildcardObsDown = 0;
      wildcardTrUp = 0;
      wildcardTrDown = 0;
      wildcardObsUpUnfiltered = 0;
      wildcardObsDownUnfiltered = 0;
      wildcardTrUpUnfiltered = 0;
      wildcardTrDownUnfiltered = 0;
      auditRing = [];
      auditHead = 0;
      auditSize = 0;
    },
  };
}

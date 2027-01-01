/**
 * Clean-room MIT synchronous `globalThis.IpcInterceptor` backed by `ExtendedIpcBus`.
 *
 * Uses fast zero-copy `"shallow"` observe mode when supported by the bus so
 * high-frequency wildcard `"*"` observers avoid recursive `Uint8Array`/`Buffer`
 * cloning on QQ's main thread.
 */

import type { EffectDisposer, IpcPacket } from "@y7nt/sdk";
import type { ExtendedIpcBus } from "../electron/ipc-bus";

export interface LiveIpcPerfHooks {
  onCallbackTiming?: (pluginId: string, durationMs: number, channel: string) => void;
  shouldSkipPlugin?: (pluginId: string) => boolean;
}

export interface LiveIpcInterceptorOptions {
  webContentsId?: number;
  priority?: number;
  timeoutMs?: number;
  onTimeout?: () => void;
  pluginId?: string;
}

export type LiveIpcCallback = (...args: unknown[]) => unknown;
export type LiveIpcCallbackInput = LiveIpcCallback | readonly LiveIpcCallback[];
export type LiveIpcTargetInput = string | readonly string[];

export interface LiveIpcInterceptor {
  interceptIpcSend(
    channelOrCallback: LiveIpcTargetInput | LiveIpcCallbackInput,
    callbacksOrOptions?: LiveIpcCallbackInput | LiveIpcInterceptorOptions,
    options?: LiveIpcInterceptorOptions,
  ): () => void;
  interceptIpcReceive(
    channelOrCallback: LiveIpcTargetInput | LiveIpcCallbackInput,
    callbacksOrOptions?: LiveIpcCallbackInput | LiveIpcInterceptorOptions,
    options?: LiveIpcInterceptorOptions,
  ): () => void;
  interceptIpcSendEvents(
    cmdName: LiveIpcTargetInput,
    callbacks: LiveIpcCallbackInput,
    options?: LiveIpcInterceptorOptions,
  ): () => void;
  interceptIpcReceiveEvents(
    cmdName: LiveIpcTargetInput,
    callbacks: LiveIpcCallbackInput,
    options?: LiveIpcInterceptorOptions,
  ): () => void;
  onIpcSend(
    channelOrCallback: LiveIpcTargetInput | LiveIpcCallbackInput,
    callbacksOrOptions?: LiveIpcCallbackInput | LiveIpcInterceptorOptions,
    options?: LiveIpcInterceptorOptions,
  ): () => void;
  onIpcReceive(
    channelOrCallback: LiveIpcTargetInput | LiveIpcCallbackInput,
    callbacksOrOptions?: LiveIpcCallbackInput | LiveIpcInterceptorOptions,
    options?: LiveIpcInterceptorOptions,
  ): () => void;
  onIpcSendEvents(
    cmdNameOrCallback: LiveIpcTargetInput | LiveIpcCallbackInput,
    callbacksOrOptions?: LiveIpcCallbackInput | LiveIpcInterceptorOptions,
    options?: LiveIpcInterceptorOptions,
  ): () => void;
  onIpcReceiveEvents(
    cmdNameOrCallback: LiveIpcTargetInput | LiveIpcCallbackInput,
    callbacksOrOptions?: LiveIpcCallbackInput | LiveIpcInterceptorOptions,
    options?: LiveIpcInterceptorOptions,
  ): () => void;
  interceptWindowSession(webContentsId: number): {
    webContentsId: number;
    proxied: boolean;
  };
  cleanupWindow(webContentsId: number): void;
  getWindowState(webContentsId: number): Record<string, unknown> | undefined;
  getListenerCount(filter?: { webContentsId?: number; channel?: string }): number;
  dispose(): void;
}

type PacketPredicate = (
  channel: string,
  args: readonly unknown[],
  argsStart?: number,
) => boolean;

type ShallowObserveOptions = {
  direction: "up" | "down";
  pluginId?: string;
  snapshotMode?: "shallow" | "deep-clone";
  predicate?: PacketPredicate;
};

type PredicatedTransformOptions = {
  direction: "up" | "down";
  pluginId?: string;
  predicate?: PacketPredicate;
};

export function extractCmdName(
  args: readonly unknown[],
  startIndex = 0,
): string | undefined {
  const len = args.length;
  const idx1 = startIndex + 1;
  if (idx1 < len) {
    const item = args[idx1];
    if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      if (typeof rec.cmdName === "string") return rec.cmdName;
      if (typeof rec.eventName === "string") return rec.eventName;
    }
  }
  if (startIndex < len) {
    const item = args[startIndex];
    if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      if (typeof rec.cmdName === "string") return rec.cmdName;
      if (typeof rec.eventName === "string") return rec.eventName;
    }
  }
  for (let i = startIndex + 2; i < len; i++) {
    const item = args[i];
    if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      if (typeof rec.cmdName === "string") return rec.cmdName;
      if (typeof rec.eventName === "string") return rec.eventName;
    }
  }
  return undefined;
}

export function matchesCmdName(target: string, actual: string | undefined): boolean {
  if (!actual) return false;
  return actual === target;
}

function toCallbackArray(input: LiveIpcCallbackInput): LiveIpcCallback[] {
  return Array.isArray(input) ? [...input] : [input as LiveIpcCallback];
}

function interpretLegacyDecision(
  decision: unknown,
):
  | { action: "pass" }
  | { action: "drop"; reason: string }
  | { action: "replace"; args: unknown[] } {
  if (decision === false) {
    return { action: "drop", reason: "Blocked by IpcInterceptor callback" };
  }
  if (decision && typeof decision === "object") {
    if (Array.isArray(decision)) {
      return { action: "replace", args: decision };
    }
    const obj = decision as {
      action?: string;
      cancel?: boolean;
      reason?: string;
      args?: unknown[];
    };
    if (obj.action === "block" || obj.cancel === true) {
      return {
        action: "drop",
        reason: obj.reason ?? "Blocked by IpcInterceptor callback",
      };
    }
    if (Array.isArray(obj.args)) {
      return { action: "replace", args: obj.args };
    }
  }
  return { action: "pass" };
}

function normalizeLegacyReplacedArgs(
  direction: "down" | "up",
  channel: string,
  replacedArgs: unknown[],
): unknown[] {
  if (direction === "down") {
    // Upstream qwqnt-ipc-interceptor / lite-tools@4.1.0 returns full
    // webContents.send args `[channel, ...payload]`; strip leading channel so
    // ipc-bus does not emit `(channel, channel, ...payload)`.
    if (replacedArgs.length > 0 && replacedArgs[0] === channel) {
      return replacedArgs.slice(1);
    }
    return replacedArgs;
  }
  if (
    replacedArgs.length === 4 &&
    typeof replacedArgs[1] === "boolean" &&
    replacedArgs[2] === channel &&
    Array.isArray(replacedArgs[3])
  ) {
    return replacedArgs[3] as unknown[];
  }
  if (
    replacedArgs.length === 3 &&
    replacedArgs[1] === channel &&
    Array.isArray(replacedArgs[2])
  ) {
    return replacedArgs[2] as unknown[];
  }
  return replacedArgs;
}

export function createLiveIpcInterceptor(
  ipcBus: ExtendedIpcBus,
  onError?: (err: unknown, context: string) => void,
  perfHooks?: LiveIpcPerfHooks,
): LiveIpcInterceptor {
  type Direction = "down" | "up";
  type Mode = "transform" | "observe";
  type MatchKind = "channel" | "cmdName" | "any";

  interface ListenerEntry {
    id: number;
    direction: Direction;
    mode: Mode;
    matchKind: MatchKind;
    filter: string | undefined;
    channelLabel: string;
    fns: LiveIpcCallback[];
    webContentsId?: number;
    priority: number;
    pluginId: string;
    timer?: ReturnType<typeof setTimeout>;
    disposed: boolean;
  }

  interface DirectionBucket {
    channelMap: Map<string, ListenerEntry[]>;
    cmdMap: Map<string, ListenerEntry[]>;
    anyList: ListenerEntry[];
    count: number;
    busDisposer?: EffectDisposer;
    channelDisposers: Map<string, EffectDisposer>;
    predicate: PacketPredicate;
  }

  const createBucket = (): DirectionBucket => {
    const bucket: DirectionBucket = {
      channelMap: new Map(),
      cmdMap: new Map(),
      anyList: [],
      count: 0,
      channelDisposers: new Map(),
      predicate: (channel, args, argsStart = 0) => {
        if (bucket.anyList.length > 0) return true;
        if (bucket.channelMap.size > 0 && bucket.channelMap.has(channel)) return true;
        if (bucket.cmdMap.size > 0) {
          const cmd = extractCmdName(args, argsStart);
          if (cmd !== undefined && bucket.cmdMap.has(cmd)) return true;
        }
        return false;
      },
    };
    return bucket;
  };

  const buckets: Record<Mode, Record<Direction, DirectionBucket>> = {
    transform: {
      down: createBucket(),
      up: createBucket(),
    },
    observe: {
      down: createBucket(),
      up: createBucket(),
    },
  };

  let nextId = 1;
  const entries = new Map<number, ListenerEntry>();
  const windowStates = new Map<
    number,
    {
      webContentsId: number;
      proxied: boolean;
      attachedAt: number;
      sendCount: number;
      receiveCount: number;
      droppedCount: number;
    }
  >();

  const onCallbackTiming = perfHooks?.onCallbackTiming;
  const shouldSkipPlugin = perfHooks?.shouldSkipPlugin;

  const ensureState = (wcId: number) => {
    let st = windowStates.get(wcId);
    if (!st) {
      st = {
        webContentsId: wcId,
        proxied: false,
        attachedAt: Date.now(),
        sendCount: 0,
        receiveCount: 0,
        droppedCount: 0,
      };
      windowStates.set(wcId, st);
    }
    return st;
  };

  const sortEntries = (list: ListenerEntry[]): ListenerEntry[] =>
    list.slice().sort((a, b) => b.priority - a.priority || a.id - b.id);

  /**
   * Collects matching listener entries with zero allocations for 0-match and
   * single-bucket fast paths, preserving `(priority desc, registration asc)` order.
   */
  const collectMatched = (
    bucket: DirectionBucket,
    packet: Readonly<IpcPacket>,
  ): readonly ListenerEntry[] | undefined => {
    const chList =
      bucket.channelMap.size > 0 ? bucket.channelMap.get(packet.channel) : undefined;
    let cmdList: ListenerEntry[] | undefined;
    if (bucket.cmdMap.size > 0) {
      const cmdName = extractCmdName(packet.args);
      if (cmdName) {
        cmdList = bucket.cmdMap.get(cmdName);
      }
    }
    const anyList = bucket.anyList;
    const hasCh = chList !== undefined && chList.length > 0;
    const hasCmd = cmdList !== undefined && cmdList.length > 0;
    const hasAny = anyList.length > 0;

    if (!hasCh && !hasCmd && !hasAny) {
      return undefined;
    }
    if (hasCh && !hasCmd && !hasAny) return chList;
    if (!hasCh && hasCmd && !hasAny) return cmdList;
    if (!hasCh && !hasCmd && hasAny) return anyList;

    const merged: ListenerEntry[] = [];
    if (chList && chList.length > 0) {
      for (let i = 0; i < chList.length; i++) merged.push(chList[i]!);
    }
    if (cmdList && cmdList.length > 0) {
      for (let i = 0; i < cmdList.length; i++) merged.push(cmdList[i]!);
    }
    if (anyList.length > 0) {
      for (let i = 0; i < anyList.length; i++) merged.push(anyList[i]!);
    }
    merged.sort((a, b) => b.priority - a.priority || a.id - b.id);
    return merged;
  };

  const dispatchTransform = (
    direction: Direction,
    bucket: DirectionBucket,
    packet: IpcPacket,
  ):
    | { action: "pass" }
    | { action: "drop"; reason: string }
    | { action: "replace"; args: unknown[] } => {
    const matched = collectMatched(bucket, packet);
    if (!matched) {
      return { action: "pass" };
    }

    const st =
      packet.webContentsId !== undefined
        ? windowStates.get(packet.webContentsId)
        : undefined;
    let countedWindow = false;
    let fakeEvent: { sender: { id: number } | undefined } | undefined;
    let workingArgs = packet.args;
    let replaced = false;
    const errPrefix = direction === "down" ? "send" : "receive";

    for (let i = 0; i < matched.length; i++) {
      const entry = matched[i]!;
      if (entry.disposed) continue;
      if (
        entry.webContentsId !== undefined &&
        packet.webContentsId !== entry.webContentsId
      ) {
        continue;
      }
      if (shouldSkipPlugin && shouldSkipPlugin(entry.pluginId)) {
        continue;
      }
      if (st && !countedWindow) {
        countedWindow = true;
        if (direction === "down") st.sendCount += 1;
        else st.receiveCount += 1;
      }
      if (direction === "up" && !fakeEvent) {
        fakeEvent = {
          sender:
            packet.webContentsId !== undefined
              ? { id: packet.webContentsId }
              : undefined,
        };
      }
      const fns = entry.fns;
      for (let j = 0; j < fns.length; j++) {
        const fn = fns[j]!;
        const t0 = onCallbackTiming ? performance.now() : 0;
        try {
          const decision =
            direction === "down"
              ? fn(packet.channel, ...workingArgs)
              : fn(fakeEvent, false, packet.channel, workingArgs);
          const interpreted = interpretLegacyDecision(decision);
          if (interpreted.action === "drop") {
            if (st) st.droppedCount += 1;
            return interpreted;
          }
          if (interpreted.action === "replace") {
            workingArgs = normalizeLegacyReplacedArgs(
              direction,
              packet.channel,
              interpreted.args,
            );
            replaced = true;
          }
        } catch (err) {
          onError?.(err, `IpcInterceptor.${errPrefix}:${entry.channelLabel}`);
        } finally {
          if (onCallbackTiming) {
            onCallbackTiming(entry.pluginId, performance.now() - t0, packet.channel);
          }
        }
      }
    }
    return replaced ? { action: "replace", args: workingArgs } : { action: "pass" };
  };

  const dispatchObserve = (
    direction: Direction,
    bucket: DirectionBucket,
    packet: Readonly<IpcPacket>,
  ): void => {
    const matched = collectMatched(bucket, packet);
    if (!matched) {
      return;
    }

    let fakeEvent: { sender: { id: number } | undefined } | undefined;
    const errPrefix = direction === "down" ? "onSend" : "onReceive";

    for (let i = 0; i < matched.length; i++) {
      const entry = matched[i]!;
      if (entry.disposed) continue;
      if (
        entry.webContentsId !== undefined &&
        packet.webContentsId !== entry.webContentsId
      ) {
        continue;
      }
      if (shouldSkipPlugin && shouldSkipPlugin(entry.pluginId)) {
        continue;
      }
      if (direction === "up" && !fakeEvent) {
        fakeEvent = {
          sender:
            packet.webContentsId !== undefined
              ? { id: packet.webContentsId }
              : undefined,
        };
      }
      const fns = entry.fns;
      for (let j = 0; j < fns.length; j++) {
        const fn = fns[j]!;
        const t0 = onCallbackTiming ? performance.now() : 0;
        try {
          if (direction === "down") {
            fn(packet.channel, ...packet.args);
          } else {
            fn(fakeEvent, false, packet.channel, packet.args);
          }
        } catch (err) {
          onError?.(err, `IpcInterceptor.${errPrefix}:${entry.channelLabel}`);
        } finally {
          if (onCallbackTiming) {
            onCallbackTiming(entry.pluginId, performance.now() - t0, packet.channel);
          }
        }
      }
    }
  };

  const detachWildcardHook = (bucket: DirectionBucket): void => {
    if (!bucket.busDisposer) return;
    const disposer = bucket.busDisposer;
    bucket.busDisposer = undefined;
    void disposer();
  };

  const detachChannelHooks = (bucket: DirectionBucket): void => {
    if (bucket.channelDisposers.size === 0) return;
    for (const disposer of bucket.channelDisposers.values()) {
      void disposer();
    }
    bucket.channelDisposers.clear();
  };

  const attachBusHook = (
    mode: Mode,
    direction: Direction,
    channel: string,
    bucket: DirectionBucket,
    predicate?: PacketPredicate,
  ): EffectDisposer => {
    if (mode === "transform") {
      const transformOpts: PredicatedTransformOptions = predicate
        ? { direction, pluginId: "compat-ipc", predicate }
        : { direction, pluginId: "compat-ipc" };
      return ipcBus.transform(
        channel,
        (packet: IpcPacket) => dispatchTransform(direction, bucket, packet),
        transformOpts as Parameters<ExtendedIpcBus["transform"]>[2],
      );
    }
    const observeOpts: ShallowObserveOptions = predicate
      ? { direction, pluginId: "compat-ipc", snapshotMode: "shallow", predicate }
      : { direction, pluginId: "compat-ipc", snapshotMode: "shallow" };
    return ipcBus.observe(
      channel,
      (packet: Readonly<IpcPacket>) => dispatchObserve(direction, bucket, packet),
      observeOpts as Parameters<ExtendedIpcBus["observe"]>[2],
    );
  };

  /**
   * Keeps `ipcBus` registrations minimal:
   * - 0 listeners: zero hooks on `ipcBus`.
   * - channel-only listeners (`anyList` & `cmdMap` empty): targeted per-channel
   *   hooks ONLY — zero wildcard `"*"` observer on `ipcBus`.
   * - `anyList` or `cmdMap` present: single shared `"*"` hook with a zero-alloc
   *   predicate so non-matching packets skip ALS/Date.now/slice/freeze.
   */
  const syncBucketHook = (
    mode: Mode,
    direction: Direction,
    bucket: DirectionBucket,
  ): void => {
    if (bucket.count === 0) {
      detachWildcardHook(bucket);
      detachChannelHooks(bucket);
      return;
    }

    if (bucket.anyList.length > 0 || bucket.cmdMap.size > 0) {
      detachChannelHooks(bucket);
      if (!bucket.busDisposer) {
        bucket.busDisposer = attachBusHook(
          mode,
          direction,
          "*",
          bucket,
          bucket.predicate,
        );
      }
      return;
    }

    // Channel-only mode: never keep a wildcard "*" listener attached.
    detachWildcardHook(bucket);
    for (const [ch, disposer] of bucket.channelDisposers) {
      if (!bucket.channelMap.has(ch)) {
        bucket.channelDisposers.delete(ch);
        void disposer();
      }
    }
    for (const ch of bucket.channelMap.keys()) {
      if (!bucket.channelDisposers.has(ch)) {
        bucket.channelDisposers.set(
          ch,
          attachBusHook(mode, direction, ch, bucket),
        );
      }
    }
  };

  // Copy-on-write index mutations so iterating buckets during dispatch is safe
  // against listeners that unregister themselves inside callbacks.
  const insertIntoBucket = (bucket: DirectionBucket, rec: ListenerEntry): void => {
    if (rec.matchKind === "channel" && rec.filter !== undefined) {
      const existing = bucket.channelMap.get(rec.filter);
      bucket.channelMap.set(
        rec.filter,
        existing ? sortEntries([...existing, rec]) : [rec],
      );
    } else if (rec.matchKind === "cmdName" && rec.filter !== undefined) {
      const existing = bucket.cmdMap.get(rec.filter);
      bucket.cmdMap.set(
        rec.filter,
        existing ? sortEntries([...existing, rec]) : [rec],
      );
    } else {
      bucket.anyList = sortEntries([...bucket.anyList, rec]);
    }
    bucket.count += 1;
  };

  const removeFromBucket = (bucket: DirectionBucket, rec: ListenerEntry): void => {
    if (rec.matchKind === "channel" && rec.filter !== undefined) {
      const existing = bucket.channelMap.get(rec.filter);
      if (existing) {
        const next = existing.filter((e) => e !== rec);
        if (next.length === 0) bucket.channelMap.delete(rec.filter);
        else bucket.channelMap.set(rec.filter, next);
      }
    } else if (rec.matchKind === "cmdName" && rec.filter !== undefined) {
      const existing = bucket.cmdMap.get(rec.filter);
      if (existing) {
        const next = existing.filter((e) => e !== rec);
        if (next.length === 0) bucket.cmdMap.delete(rec.filter);
        else bucket.cmdMap.set(rec.filter, next);
      }
    } else {
      bucket.anyList = bucket.anyList.filter((e) => e !== rec);
    }
    bucket.count = Math.max(0, bucket.count - 1);
  };

  const disposeEntry = (id: number): void => {
    const rec = entries.get(id);
    if (!rec || rec.disposed) return;
    rec.disposed = true;
    entries.delete(id);
    if (rec.timer !== undefined) {
      clearTimeout(rec.timer);
      rec.timer = undefined;
    }
    const bucket = buckets[rec.mode][rec.direction];
    removeFromBucket(bucket, rec);
    syncBucketHook(rec.mode, rec.direction, bucket);
  };

  const isTargetArray = (value: unknown): value is readonly string[] =>
    Array.isArray(value) && value.every((item) => typeof item === "string");

  const splitOverload = (
    channelOrCallback: LiveIpcTargetInput | LiveIpcCallbackInput,
    callbacksOrOptions?: LiveIpcCallbackInput | LiveIpcInterceptorOptions,
    options?: LiveIpcInterceptorOptions,
  ): {
    filters: string[] | undefined;
    fns: LiveIpcCallback[];
    opts: LiveIpcInterceptorOptions | undefined;
  } => {
    if (typeof channelOrCallback === "string") {
      return {
        filters: [channelOrCallback],
        fns: toCallbackArray(callbacksOrOptions as LiveIpcCallbackInput),
        opts: options,
      };
    }
    if (isTargetArray(channelOrCallback)) {
      const unique = [...new Set(channelOrCallback.filter((s) => s.length > 0))];
      return {
        filters: unique,
        fns: toCallbackArray(callbacksOrOptions as LiveIpcCallbackInput),
        opts: options,
      };
    }
    return {
      filters: undefined,
      fns: toCallbackArray(channelOrCallback),
      opts: callbacksOrOptions as LiveIpcInterceptorOptions | undefined,
    };
  };

  const registerMulti = (
    mode: Mode,
    direction: Direction,
    filters: string[] | undefined,
    matchKind: MatchKind,
    fns: LiveIpcCallback[],
    opts?: LiveIpcInterceptorOptions,
  ): (() => void) => {
    if (fns.length === 0) return () => {};
    if (!filters) {
      return registerEntry(mode, direction, undefined, "any", fns, opts);
    }
    if (filters.length === 0) return () => {};
    if (filters.length === 1) {
      return registerEntry(mode, direction, filters[0], matchKind, fns, opts);
    }
    const disposers = filters.map((filter) =>
      registerEntry(mode, direction, filter, matchKind, fns, opts),
    );
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      for (const off of disposers) off();
    };
  };

  const registerEntry = (
    mode: Mode,
    direction: Direction,
    filter: string | undefined,
    matchKind: MatchKind,
    fns: LiveIpcCallback[],
    opts?: LiveIpcInterceptorOptions,
  ): (() => void) => {
    if (fns.length === 0) return () => {};
    const id = nextId++;
    const rec: ListenerEntry = {
      id,
      direction,
      mode,
      matchKind,
      filter,
      channelLabel: filter ?? "*",
      fns,
      webContentsId: opts?.webContentsId,
      priority: opts?.priority ?? 0,
      pluginId: opts?.pluginId ?? "compat-ipc",
      disposed: false,
    };
    if (
      typeof opts?.timeoutMs === "number" &&
      opts.timeoutMs > 0 &&
      Number.isFinite(opts.timeoutMs)
    ) {
      rec.timer = setTimeout(() => {
        if (rec.disposed) return;
        disposeEntry(id);
        opts.onTimeout?.();
      }, opts.timeoutMs);
      if (typeof rec.timer.unref === "function") {
        rec.timer.unref();
      }
    }
    entries.set(id, rec);
    const bucket = buckets[mode][direction];
    insertIntoBucket(bucket, rec);
    syncBucketHook(mode, direction, bucket);
    return () => disposeEntry(id);
  };

  return {
    interceptIpcSend(channelOrCallback, callbacksOrOptions, options) {
      const { filters, fns, opts } = splitOverload(
        channelOrCallback,
        callbacksOrOptions,
        options,
      );
      return registerMulti("transform", "down", filters, "channel", fns, opts);
    },
    interceptIpcReceive(channelOrCallback, callbacksOrOptions, options) {
      const { filters, fns, opts } = splitOverload(
        channelOrCallback,
        callbacksOrOptions,
        options,
      );
      return registerMulti("transform", "up", filters, "channel", fns, opts);
    },
    interceptIpcSendEvents(cmdName, callbacks, options) {
      const filters = Array.isArray(cmdName)
        ? [...new Set(cmdName.filter((s) => typeof s === "string" && s.length > 0))]
        : [cmdName];
      return registerMulti("transform", "down", filters, "cmdName", toCallbackArray(callbacks), options);
    },
    interceptIpcReceiveEvents(cmdName, callbacks, options) {
      const filters = Array.isArray(cmdName)
        ? [...new Set(cmdName.filter((s) => typeof s === "string" && s.length > 0))]
        : [cmdName];
      return registerMulti("transform", "up", filters, "cmdName", toCallbackArray(callbacks), options);
    },
    onIpcSend(channelOrCallback, callbacksOrOptions, options) {
      const { filters, fns, opts } = splitOverload(
        channelOrCallback,
        callbacksOrOptions,
        options,
      );
      return registerMulti("observe", "down", filters, "channel", fns, opts);
    },
    onIpcReceive(channelOrCallback, callbacksOrOptions, options) {
      const { filters, fns, opts } = splitOverload(
        channelOrCallback,
        callbacksOrOptions,
        options,
      );
      return registerMulti("observe", "up", filters, "channel", fns, opts);
    },
    onIpcSendEvents(cmdNameOrCallback, callbacksOrOptions, options) {
      const { filters, fns, opts } = splitOverload(
        cmdNameOrCallback,
        callbacksOrOptions,
        options,
      );
      return registerMulti("observe", "down", filters, "cmdName", fns, opts);
    },
    onIpcReceiveEvents(cmdNameOrCallback, callbacksOrOptions, options) {
      const { filters, fns, opts } = splitOverload(
        cmdNameOrCallback,
        callbacksOrOptions,
        options,
      );
      return registerMulti("observe", "up", filters, "cmdName", fns, opts);
    },
    interceptWindowSession(webContentsId) {
      const st = ensureState(webContentsId);
      st.proxied = true;
      return { webContentsId: st.webContentsId, proxied: st.proxied };
    },
    cleanupWindow(webContentsId) {
      for (const [id, rec] of entries) {
        if (rec.webContentsId === webContentsId) {
          disposeEntry(id);
        }
      }
      windowStates.delete(webContentsId);
    },
    getWindowState(webContentsId) {
      const st = windowStates.get(webContentsId);
      return st ? { ...st } : undefined;
    },
    getListenerCount(filter) {
      let count = 0;
      for (const rec of entries.values()) {
        if (
          filter?.webContentsId !== undefined &&
          rec.webContentsId !== filter.webContentsId
        ) {
          continue;
        }
        if (filter?.channel !== undefined && rec.channelLabel !== filter.channel) {
          continue;
        }
        count += 1;
      }
      return count;
    },
    dispose() {
      for (const id of entries.keys()) {
        disposeEntry(id);
      }
      windowStates.clear();
    },
  };
}

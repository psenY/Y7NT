/**
 * Clean-room MIT `IpcInterceptor`-compatible shim wired directly to
 * `@y7nt/sdk`'s non-stacking `IpcBus`.
 *
 * Key design fixes over legacy QQNT IPC interceptors:
 * - Per-window session state (`Map<number, WindowIpcSessionState>`) — eliminates
 *   the global `isProxySession` flag bug where concurrent windows clobbered state.
 * - Supports both single callbacks and arrays of callbacks.
 * - Optional `timeoutMs` on listeners so dangling request/reply interceptors
 *   (e.g. `lite-tools`-style leaks) automatically expire and release memory.
 * - Clean `EffectDisposer` teardown on every registration and window destroy.
 *
 * Zero code copied from any GPL/AGPL/LGPL project.
 */

import type { EffectDisposer, IpcBus, IpcDirection, IpcPacket } from "@y7nt/sdk";

export type IpcInterceptorContext = {
  readonly webContentsId?: number;
  readonly channel: string;
  readonly direction: IpcDirection;
  readonly timestamp: number;
};

/**
 * Interceptor callback:
 * - Return `false` to drop the packet.
 * - Return an array to replace `args`.
 * - Return `{ cancel: true, reason?: string }` to drop with reason.
 * - Return `{ args: unknown[] }` to replace `args`.
 * - Mutate the provided cloned `args` array directly or return `undefined`/`true` to continue.
 */
export type IpcInterceptorDecision =
  | void
  | boolean
  | unknown[]
  | { cancel?: boolean; reason?: string; args?: unknown[] };

export type IpcInterceptorCallback = (
  args: unknown[],
  ctx: IpcInterceptorContext,
) => IpcInterceptorDecision | Promise<IpcInterceptorDecision>;

export type IpcEventCallback = (
  args: readonly unknown[],
  ctx: IpcInterceptorContext,
) => void | Promise<void>;

export type IpcCallbackInput<T> = T | readonly T[];

export interface IpcInterceptorListenerOptions {
  /** Optional window/webContents filter. When set, only intercepts matching window traffic. */
  webContentsId?: number;
  /** Optional priority (higher runs earlier). */
  priority?: number;
  /** Optional TTL in ms after which the listener auto-disposes to prevent leaks. */
  timeoutMs?: number;
  /** Optional callback fired if the listener expires due to `timeoutMs`. */
  onTimeout?: () => void;
  /** Optional owner plugin tag for diagnostics. */
  pluginId?: string;
}

export interface WindowIpcSessionState {
  readonly webContentsId: number;
  proxied: boolean;
  attachedAt: number;
  activeSendCount: number;
  activeReceiveCount: number;
  interceptedSendPackets: number;
  interceptedReceivePackets: number;
  droppedPackets: number;
}

export interface IpcInterceptorShimOptions {
  /** Default TTL (ms) for registered listeners when caller omits `timeoutMs`. */
  defaultTimeoutMs?: number;
  /** Optional callback invoked when a listener is auto-cleaned by timeout. */
  onListenerTimeout?: (info: { kind: "send" | "receive" | "send-event" | "receive-event"; channel: string; id: number }) => void;
}

interface ListenerRecord {
  id: number;
  kind: "send" | "receive" | "send-event" | "receive-event";
  channel: string;
  webContentsId?: number;
  busDisposer: EffectDisposer;
  timer?: ReturnType<typeof setTimeout>;
  disposed: boolean;
}

export interface IpcInterceptorShim {
  /** Intercept outgoing (main -> renderer / `down`) IPC traffic. */
  interceptIpcSend(
    channel: string,
    callbacks: IpcCallbackInput<IpcInterceptorCallback>,
    options?: IpcInterceptorListenerOptions,
  ): EffectDisposer;

  /** Intercept incoming (renderer -> main / `up`) IPC traffic. */
  interceptIpcReceive(
    channel: string,
    callbacks: IpcCallbackInput<IpcInterceptorCallback>,
    options?: IpcInterceptorListenerOptions,
  ): EffectDisposer;

  /** Read-only observer for outgoing (main -> renderer / `down`) IPC traffic. */
  onIpcSendEvents(
    channel: string,
    callbacks: IpcCallbackInput<IpcEventCallback>,
    options?: IpcInterceptorListenerOptions,
  ): EffectDisposer;

  /** Read-only observer for incoming (renderer -> main / `up`) IPC traffic. */
  onIpcReceiveEvents(
    channel: string,
    callbacks: IpcCallbackInput<IpcEventCallback>,
    options?: IpcInterceptorListenerOptions,
  ): EffectDisposer;

  /** Marks a specific window session as proxied independently of other windows. */
  interceptWindowSession(webContentsId: number): WindowIpcSessionState;

  /** Cleans up state and window-scoped listeners for a destroyed window. */
  cleanupWindow(webContentsId: number): void;

  /** Returns the isolated per-window session state, if tracked. */
  getWindowState(webContentsId: number): Readonly<WindowIpcSessionState> | undefined;

  /** Returns count of currently active registered listeners. */
  getListenerCount(filter?: { webContentsId?: number; channel?: string }): number;

  /** Disposes all active listeners, timers, and window session states. */
  dispose(): void;
}

function toArray<T>(input: IpcCallbackInput<T>): T[] {
  return Array.isArray(input) ? [...input] : [input as T];
}

function cloneArgsSnapshot(args: readonly unknown[]): unknown[] {
  return args.map((item) => {
    if (ArrayBuffer.isView(item) || item instanceof ArrayBuffer) {
      return item;
    }
    if (typeof item === "object" && item !== null) {
      try {
        return structuredClone(item);
      } catch {
        return item;
      }
    }
    return item;
  });
}

function argsChanged(before: readonly unknown[], after: readonly unknown[]): boolean {
  if (before.length !== after.length) return true;
  for (let i = 0; i < before.length; i++) {
    if (!Object.is(before[i], after[i])) return true;
  }
  return false;
}

/**
 * Creates a clean-room `IpcInterceptor` shim backed by a Y7NT `IpcBus`.
 */
export function createIpcInterceptorShim(
  ipcBus: IpcBus,
  shimOptions?: IpcInterceptorShimOptions,
): IpcInterceptorShim {
  let nextId = 1;
  const records = new Map<number, ListenerRecord>();
  const windowStates = new Map<number, WindowIpcSessionState>();

  const ensureWindowState = (webContentsId: number): WindowIpcSessionState => {
    let state = windowStates.get(webContentsId);
    if (!state) {
      state = {
        webContentsId,
        proxied: false,
        attachedAt: Date.now(),
        activeSendCount: 0,
        activeReceiveCount: 0,
        interceptedSendPackets: 0,
        interceptedReceivePackets: 0,
        droppedPackets: 0,
      };
      windowStates.set(webContentsId, state);
    }
    return state;
  };

  const disposeRecord = (id: number): void => {
    const rec = records.get(id);
    if (!rec || rec.disposed) return;
    rec.disposed = true;
    records.delete(id);
    if (rec.timer !== undefined) {
      clearTimeout(rec.timer);
      rec.timer = undefined;
    }
    if (rec.webContentsId !== undefined) {
      const state = windowStates.get(rec.webContentsId);
      if (state) {
        if (rec.kind === "send" || rec.kind === "send-event") {
          state.activeSendCount = Math.max(0, state.activeSendCount - 1);
        } else {
          state.activeReceiveCount = Math.max(0, state.activeReceiveCount - 1);
        }
      }
    }
    void rec.busDisposer();
  };

  const trackRecord = (
    kind: ListenerRecord["kind"],
    channel: string,
    busDisposer: EffectDisposer,
    options?: IpcInterceptorListenerOptions,
  ): EffectDisposer => {
    const id = nextId++;
    const rec: ListenerRecord = {
      id,
      kind,
      channel,
      webContentsId: options?.webContentsId,
      busDisposer,
      disposed: false,
    };

    if (options?.webContentsId !== undefined) {
      const state = ensureWindowState(options.webContentsId);
      if (kind === "send" || kind === "send-event") {
        state.activeSendCount++;
      } else {
        state.activeReceiveCount++;
      }
    }

    const ttl = options?.timeoutMs ?? shimOptions?.defaultTimeoutMs;
    if (typeof ttl === "number" && ttl > 0 && Number.isFinite(ttl)) {
      rec.timer = setTimeout(() => {
        if (rec.disposed) return;
        disposeRecord(id);
        options?.onTimeout?.();
        shimOptions?.onListenerTimeout?.({ kind, channel, id });
      }, ttl);
      if (typeof rec.timer.unref === "function") {
        rec.timer.unref();
      }
    }

    records.set(id, rec);
    return () => disposeRecord(id);
  };

  const registerTransform = (
    kind: "send" | "receive",
    direction: IpcDirection,
    channel: string,
    callbacks: IpcCallbackInput<IpcInterceptorCallback>,
    options?: IpcInterceptorListenerOptions,
  ): EffectDisposer => {
    const fns = toArray(callbacks);
    if (fns.length === 0) return () => {};

    const busDisposer = ipcBus.transform(
      channel,
      async (packet: IpcPacket) => {
        if (
          options?.webContentsId !== undefined &&
          packet.webContentsId !== options.webContentsId
        ) {
          return { action: "pass" };
        }

        const state =
          packet.webContentsId !== undefined
            ? windowStates.get(packet.webContentsId)
            : undefined;
        if (state) {
          if (direction === "down") state.interceptedSendPackets++;
          else state.interceptedReceivePackets++;
        }

        const ctx: IpcInterceptorContext = {
          webContentsId: packet.webContentsId,
          channel: packet.channel,
          direction: packet.direction,
          timestamp: packet.timestamp,
        };

        const originalArgs = packet.args;
        let workingArgs = cloneArgsSnapshot(originalArgs);
        let modified = false;

        for (const fn of fns) {
          const snapshotBefore = [...workingArgs];
          const decision = await fn(workingArgs, ctx);

          if (decision === false) {
            if (state) state.droppedPackets++;
            return { action: "drop", reason: "Dropped by IpcInterceptor callback" };
          }
          if (Array.isArray(decision)) {
            workingArgs = [...decision];
            modified = true;
            continue;
          }
          if (decision && typeof decision === "object") {
            const obj = decision as { cancel?: boolean; reason?: string; args?: unknown[] };
            if (obj.cancel) {
              if (state) state.droppedPackets++;
              return { action: "drop", reason: obj.reason ?? "Cancelled by IpcInterceptor callback" };
            }
            if (Array.isArray(obj.args)) {
              workingArgs = [...obj.args];
              modified = true;
              continue;
            }
          }
          if (argsChanged(snapshotBefore, workingArgs)) {
            modified = true;
          }
        }

        if (modified) {
          return { action: "replace", args: workingArgs };
        }
        return { action: "pass" };
      },
      {
        direction,
        priority: options?.priority,
        pluginId: options?.pluginId,
      },
    );

    return trackRecord(kind, channel, busDisposer, options);
  };

  const registerObserver = (
    kind: "send-event" | "receive-event",
    direction: IpcDirection,
    channel: string,
    callbacks: IpcCallbackInput<IpcEventCallback>,
    options?: IpcInterceptorListenerOptions,
  ): EffectDisposer => {
    const fns = toArray(callbacks);
    if (fns.length === 0) return () => {};

    const busDisposer = ipcBus.observe(
      channel,
      async (packet: Readonly<IpcPacket>) => {
        if (
          options?.webContentsId !== undefined &&
          packet.webContentsId !== options.webContentsId
        ) {
          return;
        }
        const ctx: IpcInterceptorContext = {
          webContentsId: packet.webContentsId,
          channel: packet.channel,
          direction: packet.direction,
          timestamp: packet.timestamp,
        };
        const frozenArgs = Object.freeze(cloneArgsSnapshot(packet.args));
        for (const fn of fns) {
          await fn(frozenArgs, ctx);
        }
      },
      {
        direction,
        pluginId: options?.pluginId,
      },
    );

    return trackRecord(kind, channel, busDisposer, options);
  };

  return {
    interceptIpcSend(channel, callbacks, options) {
      return registerTransform("send", "down", channel, callbacks, options);
    },
    interceptIpcReceive(channel, callbacks, options) {
      return registerTransform("receive", "up", channel, callbacks, options);
    },
    onIpcSendEvents(channel, callbacks, options) {
      return registerObserver("send-event", "down", channel, callbacks, options);
    },
    onIpcReceiveEvents(channel, callbacks, options) {
      return registerObserver("receive-event", "up", channel, callbacks, options);
    },
    interceptWindowSession(webContentsId) {
      const state = ensureWindowState(webContentsId);
      state.proxied = true;
      return state;
    },
    cleanupWindow(webContentsId) {
      const toRemove: number[] = [];
      for (const [id, rec] of records) {
        if (rec.webContentsId === webContentsId) {
          toRemove.push(id);
        }
      }
      for (const id of toRemove) {
        disposeRecord(id);
      }
      windowStates.delete(webContentsId);
    },
    getWindowState(webContentsId) {
      const state = windowStates.get(webContentsId);
      return state ? { ...state } : undefined;
    },
    getListenerCount(filter) {
      let count = 0;
      for (const rec of records.values()) {
        if (filter?.webContentsId !== undefined && rec.webContentsId !== filter.webContentsId) {
          continue;
        }
        if (filter?.channel !== undefined && rec.channel !== filter.channel) {
          continue;
        }
        count++;
      }
      return count;
    },
    dispose() {
      for (const id of [...records.keys()]) {
        disposeRecord(id);
      }
      windowStates.clear();
    },
  };
}

/**
 * Clean-room MIT synchronous `globalThis.IpcInterceptor` backed by `ExtendedIpcBus`.
 *
 * Uses fast zero-copy `"shallow"` observe mode when supported by the bus so
 * high-frequency wildcard `"*"` observers avoid recursive `Uint8Array`/`Buffer`
 * cloning on QQ's main thread.
 */

import type { EffectDisposer, IpcPacket } from "@y7nt/sdk";
import type { ExtendedIpcBus } from "../electron/ipc-bus";

export interface LiveIpcInterceptorOptions {
  webContentsId?: number;
  priority?: number;
  timeoutMs?: number;
  onTimeout?: () => void;
  pluginId?: string;
}

export type LiveIpcCallback = (...args: unknown[]) => unknown;
export type LiveIpcCallbackInput = LiveIpcCallback | readonly LiveIpcCallback[];

export interface LiveIpcInterceptor {
  interceptIpcSend(
    channelOrCallback: string | LiveIpcCallbackInput,
    callbacksOrOptions?: LiveIpcCallbackInput | LiveIpcInterceptorOptions,
    options?: LiveIpcInterceptorOptions,
  ): () => void;
  interceptIpcReceive(
    channelOrCallback: string | LiveIpcCallbackInput,
    callbacksOrOptions?: LiveIpcCallbackInput | LiveIpcInterceptorOptions,
    options?: LiveIpcInterceptorOptions,
  ): () => void;
  interceptIpcSendEvents(
    cmdName: string,
    callbacks: LiveIpcCallbackInput,
    options?: LiveIpcInterceptorOptions,
  ): () => void;
  interceptIpcReceiveEvents(
    cmdName: string,
    callbacks: LiveIpcCallbackInput,
    options?: LiveIpcInterceptorOptions,
  ): () => void;
  onIpcSendEvents(
    cmdNameOrCallback: string | LiveIpcCallbackInput,
    callbacksOrOptions?: LiveIpcCallbackInput | LiveIpcInterceptorOptions,
    options?: LiveIpcInterceptorOptions,
  ): () => void;
  onIpcReceiveEvents(
    cmdNameOrCallback: string | LiveIpcCallbackInput,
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

type ShallowObserveOptions = {
  direction: "up" | "down";
  pluginId?: string;
  snapshotMode?: "shallow" | "deep-clone";
};

export function extractCmdName(args: readonly unknown[]): string | undefined {
  for (let i = 1; i >= 0; i--) {
    const item = args[i];
    if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      if (typeof rec.cmdName === "string") return rec.cmdName;
      if (typeof rec.eventName === "string") return rec.eventName;
    }
  }
  for (const item of args) {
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

export function createLiveIpcInterceptor(
  ipcBus: ExtendedIpcBus,
  onError?: (err: unknown, context: string) => void,
): LiveIpcInterceptor {
  interface ListenerEntry {
    id: number;
    channel: string;
    webContentsId?: number;
    timer?: ReturnType<typeof setTimeout>;
    disposed: boolean;
    busDisposer: EffectDisposer;
  }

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

  const disposeEntry = (id: number): void => {
    const rec = entries.get(id);
    if (!rec || rec.disposed) return;
    rec.disposed = true;
    entries.delete(id);
    if (rec.timer !== undefined) {
      clearTimeout(rec.timer);
      rec.timer = undefined;
    }
    void rec.busDisposer();
  };

  const track = (
    channel: string,
    busDisposer: EffectDisposer,
    opts?: LiveIpcInterceptorOptions,
  ): (() => void) => {
    const id = nextId++;
    const rec: ListenerEntry = {
      id,
      channel,
      webContentsId: opts?.webContentsId,
      disposed: false,
      busDisposer,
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
    return () => disposeEntry(id);
  };

  const splitOverload = (
    channelOrCallback: string | LiveIpcCallbackInput,
    callbacksOrOptions?: LiveIpcCallbackInput | LiveIpcInterceptorOptions,
    options?: LiveIpcInterceptorOptions,
  ): {
    filter: string | undefined;
    fns: LiveIpcCallback[];
    opts: LiveIpcInterceptorOptions | undefined;
  } => {
    if (typeof channelOrCallback === "string") {
      return {
        filter: channelOrCallback,
        fns: toCallbackArray(callbacksOrOptions as LiveIpcCallbackInput),
        opts: options,
      };
    }
    return {
      filter: undefined,
      fns: toCallbackArray(channelOrCallback),
      opts: callbacksOrOptions as LiveIpcInterceptorOptions | undefined,
    };
  };

  const registerTransform = (
    direction: "down" | "up",
    filter: string | undefined,
    matchKind: "channel" | "cmdName" | "any",
    fns: LiveIpcCallback[],
    opts?: LiveIpcInterceptorOptions,
  ): (() => void) => {
    if (fns.length === 0) return () => {};
    const busChannel = matchKind === "channel" && filter ? filter : "*";
    const disposer = ipcBus.transform(
      busChannel,
      (packet: IpcPacket) => {
        if (
          opts?.webContentsId !== undefined &&
          packet.webContentsId !== opts.webContentsId
        ) {
          return { action: "pass" };
        }
        if (matchKind === "cmdName" && filter) {
          if (!matchesCmdName(filter, extractCmdName(packet.args))) {
            return { action: "pass" };
          }
        }
        const st =
          packet.webContentsId !== undefined
            ? windowStates.get(packet.webContentsId)
            : undefined;
        if (st) {
          if (direction === "down") st.sendCount += 1;
          else st.receiveCount += 1;
        }

        const fakeEvent =
          direction === "up"
            ? {
                sender:
                  packet.webContentsId !== undefined
                    ? { id: packet.webContentsId }
                    : undefined,
              }
            : undefined;
        let workingArgs = packet.args;
        let replaced = false;
        for (const fn of fns) {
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
              workingArgs = interpreted.args;
              replaced = true;
            }
          } catch (err) {
            onError?.(
              err,
              `IpcInterceptor.${direction === "down" ? "send" : "receive"}:${filter ?? "*"}`,
            );
          }
        }
        return replaced ? { action: "replace", args: workingArgs } : { action: "pass" };
      },
      { direction, priority: opts?.priority, pluginId: opts?.pluginId },
    );
    return track(filter ?? "*", disposer, opts);
  };

  const registerObserver = (
    direction: "down" | "up",
    filter: string | undefined,
    matchKind: "cmdName" | "any",
    fns: LiveIpcCallback[],
    opts?: LiveIpcInterceptorOptions,
  ): (() => void) => {
    if (fns.length === 0) return () => {};
    const observeOpts: ShallowObserveOptions = {
      direction,
      pluginId: opts?.pluginId,
      snapshotMode: "shallow",
    };
    const disposer = ipcBus.observe(
      "*",
      (packet: Readonly<IpcPacket>) => {
        if (
          opts?.webContentsId !== undefined &&
          packet.webContentsId !== opts.webContentsId
        ) {
          return;
        }
        if (matchKind === "cmdName" && filter) {
          if (!matchesCmdName(filter, extractCmdName(packet.args))) {
            return;
          }
        }
        const fakeEvent =
          direction === "up"
            ? {
                sender:
                  packet.webContentsId !== undefined
                    ? { id: packet.webContentsId }
                    : undefined,
              }
            : undefined;
        for (const fn of fns) {
          try {
            if (direction === "down") {
              fn(packet.channel, ...packet.args);
            } else {
              fn(fakeEvent, false, packet.channel, packet.args);
            }
          } catch (err) {
            onError?.(
              err,
              `IpcInterceptor.${direction === "down" ? "onSend" : "onReceive"}:${filter ?? "*"}`,
            );
          }
        }
      },
      observeOpts as Parameters<ExtendedIpcBus["observe"]>[2],
    );
    return track(filter ?? "*", disposer, opts);
  };

  return {
    interceptIpcSend(channelOrCallback, callbacksOrOptions, options) {
      const { filter, fns, opts } = splitOverload(
        channelOrCallback,
        callbacksOrOptions,
        options,
      );
      return registerTransform("down", filter, filter ? "channel" : "any", fns, opts);
    },
    interceptIpcReceive(channelOrCallback, callbacksOrOptions, options) {
      const { filter, fns, opts } = splitOverload(
        channelOrCallback,
        callbacksOrOptions,
        options,
      );
      return registerTransform("up", filter, filter ? "channel" : "any", fns, opts);
    },
    interceptIpcSendEvents(cmdName, callbacks, options) {
      return registerTransform("down", cmdName, "cmdName", toCallbackArray(callbacks), options);
    },
    interceptIpcReceiveEvents(cmdName, callbacks, options) {
      return registerTransform("up", cmdName, "cmdName", toCallbackArray(callbacks), options);
    },
    onIpcSendEvents(cmdNameOrCallback, callbacksOrOptions, options) {
      const { filter, fns, opts } = splitOverload(
        cmdNameOrCallback,
        callbacksOrOptions,
        options,
      );
      return registerObserver("down", filter, filter ? "cmdName" : "any", fns, opts);
    },
    onIpcReceiveEvents(cmdNameOrCallback, callbacksOrOptions, options) {
      const { filter, fns, opts } = splitOverload(
        cmdNameOrCallback,
        callbacksOrOptions,
        options,
      );
      return registerObserver("up", filter, filter ? "cmdName" : "any", fns, opts);
    },
    interceptWindowSession(webContentsId) {
      const st = ensureState(webContentsId);
      st.proxied = true;
      return { webContentsId: st.webContentsId, proxied: st.proxied };
    },
    cleanupWindow(webContentsId) {
      for (const [id, rec] of [...entries.entries()]) {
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
        if (filter?.channel !== undefined && rec.channel !== filter.channel) {
          continue;
        }
        count += 1;
      }
      return count;
    },
    dispose() {
      for (const id of [...entries.keys()]) {
        disposeEntry(id);
      }
      windowStates.clear();
    },
  };
}

/**
 * Pure-JS `process.dlopen` interceptor for `wrapper.node`.
 *
 * Matches strictly by basename (`wrapper.node`, case-insensitive) — zero
 * SHA256 hashes, RVAs, or version-pinned binary signatures. Ignores all
 * unrelated `.node` addons and is HMR-safe via the global `NativeRelay`.
 */

import path from "node:path";
import type { EffectDisposer, WrapperExports } from "@y7nt/sdk";
import {
  getNativeRelay,
  type DlopenBinding,
  type DlopenHookEvent,
  type DlopenListener,
  type InstalledDlopenState,
  type NativeRelay,
} from "./relay";

export const WRAPPER_NODE_BASENAME = "wrapper.node";

/**
 * Returns true if `filename` refers to `wrapper.node` (case-insensitive
 * basename check across both Windows and POSIX separators).
 */
export function isWrapperNodeFilename(filename: string): boolean {
  if (typeof filename !== "string" || filename.length === 0) {
    return false;
  }
  // `path.win32.basename` recognizes both `\` and `/` separators on every OS.
  return path.win32.basename(filename).toLowerCase() === WRAPPER_NODE_BASENAME;
}

export interface InstallDlopenHookOptions {
  /** Invoked whenever `wrapper.node` finishes loading via `dlopen`. */
  onWrapperLoaded?: DlopenListener;
  /** Invoked if an `onWrapperLoaded` listener throws (never breaks `dlopen`). */
  onError?: (error: unknown, filename: string) => void;
  /** Custom `dlopen` host object (defaults to Node `process`). */
  target?: DlopenBinding;
  /** Custom relay instance (defaults to global HMR-safe relay). */
  relay?: NativeRelay;
  /**
   * When true and `relay.activeWrapper` was already captured before this hook
   * registered (e.g. after HMR reload), invokes `onWrapperLoaded` immediately
   * with `alreadySeen: true`.
   */
  replayExisting?: boolean;
}

export type DlopenHookDisposer = EffectDisposer & {
  readonly isActive: () => boolean;
};

/**
 * Installs an idempotent `process.dlopen` hook that intercepts `wrapper.node`
 * loads by basename and leaves unrelated `.node` modules untouched.
 *
 * Returns an `EffectDisposer` that unsubscribes this listener and restores the
 * original `dlopen` when no listeners remain on the target.
 */
export function installDlopenHook(
  options: InstallDlopenHookOptions = {},
): DlopenHookDisposer {
  const relay = options.relay ?? getNativeRelay();
  const target: DlopenBinding = options.target ?? process;
  const listener: DlopenListener = (event) => {
    options.onWrapperLoaded?.(event);
  };

  let installed = relay.dlopenHooks.get(target);
  if (!installed) {
    const originalDlopen = target.dlopen;
    const listeners = new Set<DlopenListener>();

    const wrappedDlopen: DlopenBinding["dlopen"] = function y7ntDlopenWrapper(
      this: unknown,
      mod: object,
      filename: string,
      flags?: number,
    ): void {
      if (arguments.length >= 3) {
        originalDlopen.call(this, mod, filename, flags);
      } else {
        originalDlopen.call(this, mod, filename);
      }

      if (!isWrapperNodeFilename(filename)) {
        return;
      }

      const modRecord = mod as { exports?: unknown };
      const exportsObj = modRecord?.exports;
      if (!exportsObj || typeof exportsObj !== "object") {
        return;
      }

      const alreadySeen = relay.seenWrappers.has(exportsObj);
      relay.seenWrappers.add(exportsObj);
      relay.activeWrapper = exportsObj as WrapperExports;

      const event: DlopenHookEvent = {
        module: modRecord,
        filename,
        flags,
        exports: exportsObj as WrapperExports,
        alreadySeen,
      };

      for (const cb of [...listeners]) {
        try {
          cb(event);
        } catch (err) {
          options.onError?.(err, filename);
        }
      }
    };

    installed = {
      target,
      originalDlopen,
      wrappedDlopen,
      listeners,
    };

    target.dlopen = wrappedDlopen;
    relay.dlopenHooks.set(target, installed);
  }

  installed.listeners.add(listener);

  if (options.replayExisting && relay.activeWrapper) {
    try {
      listener({
        module: { exports: relay.activeWrapper },
        filename: WRAPPER_NODE_BASENAME,
        exports: relay.activeWrapper,
        alreadySeen: true,
      });
    } catch (err) {
      options.onError?.(err, WRAPPER_NODE_BASENAME);
    }
  }

  let disposed = false;

  const dispose: DlopenHookDisposer = Object.assign(
    () => {
      if (disposed) {
        return;
      }
      disposed = true;

      const current: InstalledDlopenState | undefined =
        relay.dlopenHooks.get(target);
      if (!current) {
        return;
      }

      current.listeners.delete(listener);
      if (current.listeners.size === 0) {
        if (target.dlopen === current.wrappedDlopen) {
          target.dlopen = current.originalDlopen;
        }
        relay.dlopenHooks.delete(target);
      }
    },
    {
      isActive: () => !disposed,
    },
  );

  return dispose;
}

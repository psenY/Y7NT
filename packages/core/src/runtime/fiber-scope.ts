/**
 * Cordis-style FiberScope for deterministic LIFO async/sync teardown.
 *
 * Supports nested child scopes, idempotent disposal, unregister handles,
 * and error-safe cleanup (all disposers execute even if one throws).
 */

import type { EffectDisposer } from "@y7nt/sdk";

export interface FiberScopeOptions {
  /** Optional debug name for diagnostics. */
  name?: string;
  /** Optional error callback invoked when a disposer throws during teardown. */
  onError?: (err: unknown) => void;
}

interface ScopeEntry {
  kind: "effect" | "child";
  dispose: EffectDisposer;
  child?: FiberScope;
}

export class FiberScope {
  public readonly name: string;
  private parent?: FiberScope;
  private readonly onError?: (err: unknown) => void;
  private readonly entries: ScopeEntry[] = [];
  private disposedFlag = false;
  private disposingPromise?: Promise<Error[]>;

  constructor(options: FiberScopeOptions | string = {}, parent?: FiberScope) {
    if (typeof options === "string") {
      this.name = options;
      this.onError = undefined;
    } else {
      this.name = options.name ?? "anonymous";
      this.onError = options.onError;
    }
    this.parent = parent;
  }

  get disposed(): boolean {
    return this.disposedFlag;
  }

  get size(): number {
    return this.entries.length;
  }

  /**
   * Registers a cleanup disposer. Returns an idempotent cancel handle that
   * removes the disposer without running it. If the scope is already disposed,
   * the disposer is invoked immediately (error-safe).
   */
  effect(dispose: EffectDisposer): EffectDisposer {
    if (this.disposedFlag) {
      try {
        const res = dispose();
        if (res && typeof (res as Promise<void>).then === "function") {
          void (res as Promise<void>).catch((err) => this.handleError(err));
        }
      } catch (err) {
        this.handleError(err);
      }
      return () => {};
    }

    const entry: ScopeEntry = { kind: "effect", dispose };
    this.entries.push(entry);

    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      const idx = this.entries.indexOf(entry);
      if (idx >= 0) this.entries.splice(idx, 1);
    };
  }

  /**
   * Creates a nested child FiberScope automatically disposed when this scope
   * tears down (preserving LIFO order relative to sibling effects).
   */
  fork(options?: FiberScopeOptions | string): FiberScope {
    const opts: FiberScopeOptions =
      typeof options === "string"
        ? { name: options, onError: this.onError }
        : { name: options?.name ?? `${this.name}:child`, onError: options?.onError ?? this.onError };

    const child = new FiberScope(opts, this);
    if (this.disposedFlag) {
      void child.dispose();
      return child;
    }

    const entry: ScopeEntry = {
      kind: "child",
      child,
      dispose: () => child.dispose().then(() => undefined),
    };
    this.entries.push(entry);
    return child;
  }

  /**
   * Detaches a child scope entry from its parent without running it.
   */
  private detachChild(child: FiberScope): void {
    const idx = this.entries.findIndex((e) => e.kind === "child" && e.child === child);
    if (idx >= 0) this.entries.splice(idx, 1);
  }

  /**
   * Disposes this scope and all child scopes strictly in LIFO order.
   * Always executes every remaining disposer even if earlier ones throw.
   * Idempotent: concurrent or repeat calls share the same completion promise.
   */
  dispose(): Promise<Error[]> {
    if (this.disposingPromise) return this.disposingPromise;
    this.disposedFlag = true;
    this.parent?.detachChild(this);
    this.parent = undefined;

    this.disposingPromise = this.runTeardown();
    return this.disposingPromise;
  }

  private async runTeardown(): Promise<Error[]> {
    const errors: Error[] = [];
    while (this.entries.length > 0) {
      const entry = this.entries.pop()!;
      try {
        if (entry.kind === "child" && entry.child) {
          const childErrors = await entry.child.dispose();
          for (const ce of childErrors) {
            errors.push(ce);
          }
        } else {
          await entry.dispose();
        }
      } catch (err) {
        const errorObj = err instanceof Error ? err : new Error(String(err));
        errors.push(errorObj);
        this.handleError(errorObj);
      }
    }
    return errors;
  }

  private handleError(err: unknown): void {
    if (this.onError) {
      try {
        this.onError(err);
      } catch {
        // Never allow error reporter to break teardown.
      }
    }
  }
}

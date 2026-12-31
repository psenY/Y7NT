/**
 * Per-plugin watchdog: circuit breaker (`closed` / `open` / `half-open`),
 * timeout enforcement, p50/p95/max latency stats, listener-growth warnings,
 * and IPC reentry-depth warnings.
 */

import type { WatchdogMetrics } from "@y7nt/sdk";

export type CircuitState = "closed" | "open" | "half-open";

export type WatchdogWarningKind =
  | "circuit-open"
  | "circuit-half-open"
  | "circuit-closed"
  | "timeout"
  | "listener-growth"
  | "ipc-reentry";

export interface WatchdogWarning {
  kind: WatchdogWarningKind;
  pluginId: string;
  message: string;
  timestamp: number;
  value?: number;
  threshold?: number;
}

export interface WatchdogOptions {
  /** Consecutive errors before tripping circuit to open (default: 5). */
  errorThreshold?: number;
  /** Cooldown (ms) before open circuit transitions to half-open (default: 30_000). */
  cooldownMs?: number;
  /** Default execution timeout (ms) for guarded async calls (default: 5_000). */
  timeoutMs?: number;
  /** Rolling sample count for p50/p95 computation (default: 200). */
  maxLatencySamples?: number;
  /** Listener count growth above baseline that triggers warning (default: 20). */
  listenerGrowthThreshold?: number;
  /** Max allowed IPC reentry depth before warning (default: 8). */
  maxReentryDepth?: number;
  /** Maximum distinct plugin states retained (default: 256). */
  maxPlugins?: number;
  /** Optional warning sink callback. */
  onWarning?: (warning: WatchdogWarning) => void;
  /** Optional clock override (ms) for deterministic tests. */
  now?: () => number;
}

export interface WatchdogDetailedStats extends WatchdogMetrics {
  state: CircuitState;
  p50Ms: number;
  p95Ms: number;
  listenerCount: number;
  reentryDepth: number;
  maxReentryDepthObserved: number;
}

export class CircuitOpenError extends Error {
  public readonly pluginId: string;
  public readonly openedAt: number;
  public readonly retryAfterMs: number;

  constructor(pluginId: string, openedAt: number, retryAfterMs: number) {
    super(
      `Circuit breaker is open for plugin "${pluginId}" (retry in ${Math.max(0, Math.ceil(retryAfterMs))}ms)`,
    );
    this.name = "CircuitOpenError";
    this.pluginId = pluginId;
    this.openedAt = openedAt;
    this.retryAfterMs = Math.max(0, retryAfterMs);
  }
}

export class WatchdogTimeoutError extends Error {
  public readonly pluginId: string;
  public readonly timeoutMs: number;

  constructor(pluginId: string, timeoutMs: number, label?: string) {
    super(
      `Plugin "${pluginId}"${label ? ` (${label})` : ""} exceeded timeout budget of ${timeoutMs}ms`,
    );
    this.name = "WatchdogTimeoutError";
    this.pluginId = pluginId;
    this.timeoutMs = timeoutMs;
  }
}

interface PluginWatchdogState {
  pluginId: string;
  state: CircuitState;
  invocations: number;
  errors: number;
  timeouts: number;
  consecutiveErrors: number;
  circuitOpenedAt?: number;
  lastDurationMs: number;
  maxDurationMs: number;
  avgDurationMs: number;
  samples: number[];
  sampleHead: number;
  sampleCount: number;
  baselineListenerCount?: number;
  listenerCount: number;
  lastWarnedListenerCount: number;
  reentryDepth: number;
  maxReentryDepthObserved: number;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

export class PluginWatchdog {
  private readonly errorThreshold: number;
  private readonly cooldownMs: number;
  private readonly timeoutMs: number;
  private readonly maxLatencySamples: number;
  private readonly listenerGrowthThreshold: number;
  private readonly maxReentryDepth: number;
  private readonly maxPlugins: number;
  private readonly onWarning?: (warning: WatchdogWarning) => void;
  private readonly now: () => number;
  private readonly states = new Map<string, PluginWatchdogState>();

  constructor(options: WatchdogOptions = {}) {
    this.errorThreshold = Math.max(1, options.errorThreshold ?? 5);
    this.cooldownMs = Math.max(0, options.cooldownMs ?? 30_000);
    this.timeoutMs = Math.max(1, options.timeoutMs ?? 5_000);
    this.maxLatencySamples = Math.max(1, options.maxLatencySamples ?? 200);
    this.listenerGrowthThreshold = Math.max(1, options.listenerGrowthThreshold ?? 20);
    this.maxReentryDepth = Math.max(1, options.maxReentryDepth ?? 8);
    this.maxPlugins = Math.max(16, options.maxPlugins ?? 256);
    this.onWarning = options.onWarning;
    this.now = options.now ?? Date.now;
  }

  private getOrCreate(pluginId: string): PluginWatchdogState {
    let state = this.states.get(pluginId);
    if (!state) {
      if (this.states.size >= this.maxPlugins) {
        const oldestKey = this.states.keys().next().value;
        if (oldestKey !== undefined) {
          this.states.delete(oldestKey);
        }
      }
      state = {
        pluginId,
        state: "closed",
        invocations: 0,
        errors: 0,
        timeouts: 0,
        consecutiveErrors: 0,
        lastDurationMs: 0,
        maxDurationMs: 0,
        avgDurationMs: 0,
        samples: new Array<number>(this.maxLatencySamples),
        sampleHead: 0,
        sampleCount: 0,
        listenerCount: 0,
        lastWarnedListenerCount: 0,
        reentryDepth: 0,
        maxReentryDepthObserved: 0,
      };
      this.states.set(pluginId, state);
    }
    return state;
  }

  private emitWarning(warning: WatchdogWarning): void {
    if (!this.onWarning) return;
    try {
      this.onWarning(warning);
    } catch {
      // Never let warning sink disturb watchdog execution.
    }
  }

  private checkGate(state: PluginWatchdogState): void {
    if (state.state !== "open") return;
    const openedAt = state.circuitOpenedAt ?? 0;
    const elapsed = this.now() - openedAt;
    if (elapsed >= this.cooldownMs) {
      state.state = "half-open";
      this.emitWarning({
        kind: "circuit-half-open",
        pluginId: state.pluginId,
        message: `Circuit breaker for "${state.pluginId}" entered half-open probe state`,
        timestamp: this.now(),
      });
      return;
    }
    throw new CircuitOpenError(state.pluginId, openedAt, this.cooldownMs - elapsed);
  }

  private recordDuration(state: PluginWatchdogState, durationMs: number): void {
    const d = Math.max(0, durationMs);
    state.lastDurationMs = d;
    if (d > state.maxDurationMs) state.maxDurationMs = d;
    state.samples[state.sampleHead] = d;
    state.sampleHead = (state.sampleHead + 1) % this.maxLatencySamples;
    if (state.sampleCount < this.maxLatencySamples) {
      state.sampleCount += 1;
    }
    const alpha = 0.2;
    state.avgDurationMs =
      state.invocations <= 1 ? d : state.avgDurationMs * (1 - alpha) + d * alpha;
  }

  private recordSuccess(state: PluginWatchdogState, durationMs: number): void {
    this.recordDuration(state, durationMs);
    state.consecutiveErrors = 0;
    if (state.state === "half-open") {
      state.state = "closed";
      state.circuitOpenedAt = undefined;
      this.emitWarning({
        kind: "circuit-closed",
        pluginId: state.pluginId,
        message: `Circuit breaker for "${state.pluginId}" recovered and closed`,
        timestamp: this.now(),
      });
    }
  }

  private recordFailure(state: PluginWatchdogState, durationMs: number, isTimeout: boolean): void {
    this.recordDuration(state, durationMs);
    state.errors++;
    state.consecutiveErrors++;
    if (isTimeout) state.timeouts++;

    if (state.state === "half-open" || state.consecutiveErrors >= this.errorThreshold) {
      const openedAt = this.now();
      const wasOpen = state.state === "open";
      state.state = "open";
      state.circuitOpenedAt = openedAt;
      if (!wasOpen) {
        this.emitWarning({
          kind: "circuit-open",
          pluginId: state.pluginId,
          message: `Circuit breaker tripped OPEN for "${state.pluginId}" after ${state.consecutiveErrors} consecutive errors`,
          timestamp: openedAt,
          value: state.consecutiveErrors,
          threshold: this.errorThreshold,
        });
      }
    }
  }

  /**
   * Executes an async or sync callback behind the plugin's circuit breaker and
   * timeout budget.
   */
  async guard<T>(
    pluginId: string,
    fn: () => T | Promise<T>,
    options: { timeoutMs?: number; label?: string } = {},
  ): Promise<T> {
    const state = this.getOrCreate(pluginId);
    this.checkGate(state);

    const budget = options.timeoutMs ?? this.timeoutMs;
    const start = performance.now();
    state.invocations++;

    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;

    try {
      const task = Promise.resolve().then(fn);
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          const err = new WatchdogTimeoutError(pluginId, budget, options.label);
          this.emitWarning({
            kind: "timeout",
            pluginId,
            message: err.message,
            timestamp: this.now(),
            value: budget,
            threshold: budget,
          });
          reject(err);
        }, budget);
        // Never keep the Node event loop alive just for a watchdog timer.
        timer.unref?.();
      });

      const result = await Promise.race([task, timeoutPromise]);
      // Ensure late rejection on losing task does not become unhandledRejection.
      void task.catch(() => {});
      this.recordSuccess(state, performance.now() - start);
      return result;
    } catch (err) {
      this.recordFailure(state, performance.now() - start, timedOut);
      throw err;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /**
   * Executes a synchronous callback behind the plugin's circuit breaker.
   */
  guardSync<T>(pluginId: string, fn: () => T): T {
    const state = this.getOrCreate(pluginId);
    this.checkGate(state);
    const start = performance.now();
    state.invocations++;
    try {
      const result = fn();
      this.recordSuccess(state, performance.now() - start);
      return result;
    } catch (err) {
      this.recordFailure(state, performance.now() - start, false);
      throw err;
    }
  }

  /**
   * Tracks listener counts for a plugin and emits a warning on unbounded growth.
   */
  recordListenerCount(pluginId: string, count: number): void {
    const state = this.getOrCreate(pluginId);
    state.listenerCount = count;
    if (state.baselineListenerCount === undefined) {
      state.baselineListenerCount = count;
      return;
    }
    const growth = count - state.baselineListenerCount;
    if (growth >= this.listenerGrowthThreshold && count > state.lastWarnedListenerCount) {
      state.lastWarnedListenerCount = count;
      this.emitWarning({
        kind: "listener-growth",
        pluginId,
        message: `Plugin "${pluginId}" listener count grew from ${state.baselineListenerCount} to ${count} (+${growth})`,
        timestamp: this.now(),
        value: count,
        threshold: state.baselineListenerCount + this.listenerGrowthThreshold,
      });
    }
  }

  /**
   * Enters an IPC reentry guard scope for a plugin; returns an exit function.
   */
  enterIpc(pluginId: string, channel?: string): () => void {
    const state = this.getOrCreate(pluginId);
    state.reentryDepth++;
    if (state.reentryDepth > state.maxReentryDepthObserved) {
      state.maxReentryDepthObserved = state.reentryDepth;
    }
    if (state.reentryDepth > this.maxReentryDepth) {
      this.emitWarning({
        kind: "ipc-reentry",
        pluginId,
        message: `IPC reentry depth ${state.reentryDepth} exceeded limit ${this.maxReentryDepth} for "${pluginId}"${channel ? ` on ${channel}` : ""}`,
        timestamp: this.now(),
        value: state.reentryDepth,
        threshold: this.maxReentryDepth,
      });
    }
    let exited = false;
    return () => {
      if (exited) return;
      exited = true;
      state.reentryDepth = Math.max(0, state.reentryDepth - 1);
    };
  }

  getMetrics(pluginId: string): WatchdogMetrics {
    const s = this.states.get(pluginId);
    if (!s) {
      return {
        pluginId,
        invocations: 0,
        errors: 0,
        timeouts: 0,
        consecutiveErrors: 0,
        circuitOpen: false,
        lastDurationMs: 0,
        maxDurationMs: 0,
        avgDurationMs: 0,
      };
    }
    return {
      pluginId: s.pluginId,
      invocations: s.invocations,
      errors: s.errors,
      timeouts: s.timeouts,
      consecutiveErrors: s.consecutiveErrors,
      circuitOpen: s.state === "open",
      ...(s.circuitOpenedAt !== undefined ? { circuitOpenedAt: s.circuitOpenedAt } : {}),
      lastDurationMs: s.lastDurationMs,
      maxDurationMs: s.maxDurationMs,
      avgDurationMs: s.avgDurationMs,
    };
  }

  getStats(pluginId: string): WatchdogDetailedStats {
    const s = this.states.get(pluginId);
    if (!s) {
      return {
        ...this.getMetrics(pluginId),
        state: "closed",
        p50Ms: 0,
        p95Ms: 0,
        listenerCount: 0,
        reentryDepth: 0,
        maxReentryDepthObserved: 0,
      };
    }
    const activeSamples =
      s.sampleCount === this.maxLatencySamples
        ? s.samples.slice()
        : s.samples.slice(0, s.sampleCount);
    activeSamples.sort((a, b) => a - b);
    return {
      ...this.getMetrics(pluginId),
      state: s.state,
      p50Ms: percentile(activeSamples, 50),
      p95Ms: percentile(activeSamples, 95),
      listenerCount: s.listenerCount,
      reentryDepth: s.reentryDepth,
      maxReentryDepthObserved: s.maxReentryDepthObserved,
    };
  }

  /**
   * Forces the plugin's circuit breaker into the OPEN state (e.g. after
   * repeated auto-reload crash-loop failures inside the rolling window).
   */
  tripCircuit(pluginId: string, reason?: string): void {
    const state = this.getOrCreate(pluginId);
    const openedAt = this.now();
    const wasOpen = state.state === "open";
    state.state = "open";
    state.circuitOpenedAt = openedAt;
    if (!wasOpen) {
      this.emitWarning({
        kind: "circuit-open",
        pluginId: state.pluginId,
        message:
          reason ??
          `Circuit breaker tripped OPEN for "${state.pluginId}"`,
        timestamp: openedAt,
        value: state.consecutiveErrors,
        threshold: this.errorThreshold,
      });
    }
  }

  reset(pluginId: string): void {
    this.states.delete(pluginId);
  }

  listPluginIds(): string[] {
    return [...this.states.keys()];
  }
}

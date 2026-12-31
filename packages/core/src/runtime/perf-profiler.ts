/**
 * Lightweight zero-dependency Event-Loop delay & per-plugin timing profiler
 * with consecutive-slow-call circuit breaker and cooldown auto-recovery.
 *
 * Uses `node:perf_hooks`'s `monitorEventLoopDelay({ resolution: 20 })` so no
 * external runtime dependencies or native binaries are required.
 */

import { monitorEventLoopDelay } from "node:perf_hooks";

type EventLoopHistogram = ReturnType<typeof monitorEventLoopDelay>;

export interface PerfProfilerOptions {
  /** Event loop delay histogram resolution in ms (default: 20). */
  resolutionMs?: number;
  /** Threshold above which a single plugin callback is counted as slow (default: 25 ms). */
  slowThresholdMs?: number;
  /** Consecutive slow calls required to trip auto-throttle (default: 5). */
  consecutiveSlowLimit?: number;
  /** Cooldown period before a throttled plugin auto-recovers (default: 30_000 ms). */
  cooldownMs?: number;
  /** Initial auto-throttle state (default: true). */
  autoThrottleSlowPlugins?: boolean;
  /** Whether to enable `monitorEventLoopDelay` (default: true). */
  enableEventLoopMonitor?: boolean;
  /** Maximum distinct plugin entries tracked (default: 256). */
  maxPlugins?: number;
  /** Rolling window duration in ms for event-loop histogram rotation (default: 60_000). */
  windowMs?: number;
  /** Injectable clock in ms for deterministic testing. */
  now?: () => number;
}

export interface EventLoopLagSnapshot {
  p50: number;
  p95: number;
  max: number;
  bootMax?: number;
  samples: number;
}

export interface PluginPerfStats {
  slug: string;
  pluginId: string;
  calls: number;
  avgMs: number;
  maxMs: number;
  totalMs: number;
  slowCalls: number;
  consecutiveSlowCalls: number;
  throttled: boolean;
  status: string;
  lastScope?: string;
}

export interface PerfSnapshot {
  eventLoopLag: EventLoopLagSnapshot;
  preloadBundleBytes?: number;
  preloadBundleKb?: number;
  settingsUiLazy?: boolean;
  autoThrottleSlowPlugins: boolean;
  slowThresholdMs: number;
  consecutiveSlowLimit: number;
  plugins: PluginPerfStats[];
}

export interface PerfProfiler {
  recordPluginTiming(pluginId: string, durationMs: number, scope?: string): void;
  shouldSkipPlugin(pluginId: string): boolean;
  getSnapshot(extra?: {
    preloadBundleBytes?: number;
    settingsUiLazy?: boolean;
  }): PerfSnapshot;
  setAutoThrottle(enabled: boolean): void;
  isAutoThrottleEnabled(): boolean;
  /** Rotates the rolling event-loop histogram while preserving `bootMax`. */
  resetWindow(): void;
  reset(): void;
  dispose(): void;
}

interface InternalPluginRecord {
  pluginId: string;
  calls: number;
  totalMs: number;
  maxMs: number;
  slowCalls: number;
  consecutiveSlowCalls: number;
  throttled: boolean;
  throttledUntilMs: number;
  lastScope?: string;
}

function nsToMs(ns: number): number {
  if (!Number.isFinite(ns) || ns <= 0) return 0;
  return Number((ns / 1e6).toFixed(3));
}

export function createPerfProfiler(options: PerfProfilerOptions = {}): PerfProfiler {
  const resolutionMs = Math.max(10, options.resolutionMs ?? 20);
  const slowThresholdMs = Math.max(1, options.slowThresholdMs ?? 25);
  const consecutiveSlowLimit = Math.max(1, options.consecutiveSlowLimit ?? 5);
  const cooldownMs = Math.max(100, options.cooldownMs ?? 30_000);
  const maxPlugins = Math.max(16, options.maxPlugins ?? 256);
  const windowMs = Math.max(1_000, options.windowMs ?? 60_000);
  const now = options.now ?? (() => Date.now());

  let autoThrottle = options.autoThrottleSlowPlugins !== false;
  let disposed = false;
  let windowStartedAt = now();
  let bootMaxMs = 0;
  let hasRecordedBootWindow = false;
  const pluginStats = new Map<string, InternalPluginRecord>();

  let histogram: EventLoopHistogram | undefined;
  if (options.enableEventLoopMonitor !== false && typeof monitorEventLoopDelay === "function") {
    try {
      const h = monitorEventLoopDelay({ resolution: resolutionMs });
      h.enable();
      (h as { unref?: () => void }).unref?.();
      histogram = h;
    } catch {
      histogram = undefined;
    }
  }

  const recoverIfExpired = (rec: InternalPluginRecord, ts: number): void => {
    if (rec.throttled && ts >= rec.throttledUntilMs) {
      rec.throttled = false;
      rec.throttledUntilMs = 0;
      rec.consecutiveSlowCalls = 0;
    }
  };

  const getOrCreateRecord = (pluginId: string): InternalPluginRecord | undefined => {
    const existing = pluginStats.get(pluginId);
    if (existing) return existing;
    if (pluginStats.size >= maxPlugins) {
      return undefined;
    }
    const created: InternalPluginRecord = {
      pluginId,
      calls: 0,
      totalMs: 0,
      maxMs: 0,
      slowCalls: 0,
      consecutiveSlowCalls: 0,
      throttled: false,
      throttledUntilMs: 0,
    };
    pluginStats.set(pluginId, created);
    return created;
  };

  const rotateWindow = (ts: number): void => {
    if (histogram) {
      if (histogram.count > 0) {
        const curMax = nsToMs(histogram.max);
        if (!hasRecordedBootWindow || curMax > bootMaxMs) {
          bootMaxMs = curMax;
          hasRecordedBootWindow = true;
        }
      }
      try {
        histogram.reset();
      } catch {
        // Ignore reset error
      }
    }
    windowStartedAt = ts;
  };

  return {
    recordPluginTiming(pluginId, durationMs, scope) {
      if (disposed || !pluginId || typeof pluginId !== "string") return;
      if (!Number.isFinite(durationMs)) return;
      const clampedMs = Math.max(0, durationMs);
      const rec = getOrCreateRecord(pluginId);
      if (!rec) return;

      let ts: number | undefined;
      if (rec.throttled) {
        ts = now();
        recoverIfExpired(rec, ts);
      }

      rec.calls += 1;
      rec.totalMs += clampedMs;
      if (clampedMs > rec.maxMs) rec.maxMs = clampedMs;
      if (scope !== undefined) rec.lastScope = scope;

      if (clampedMs > slowThresholdMs) {
        rec.slowCalls += 1;
        rec.consecutiveSlowCalls += 1;
        if (autoThrottle && rec.consecutiveSlowCalls >= consecutiveSlowLimit) {
          rec.throttled = true;
          rec.throttledUntilMs = (ts ?? now()) + cooldownMs;
        }
      } else {
        rec.consecutiveSlowCalls = 0;
      }
    },

    shouldSkipPlugin(pluginId) {
      if (disposed || !autoThrottle || !pluginId) return false;
      const rec = pluginStats.get(pluginId);
      if (!rec || !rec.throttled) return false;
      const ts = now();
      if (ts >= rec.throttledUntilMs) {
        recoverIfExpired(rec, ts);
        return false;
      }
      return true;
    },

    getSnapshot(extra) {
      const ts = now();
      let eventLoopLag: EventLoopLagSnapshot = {
        p50: 0,
        p95: 0,
        max: 0,
        ...(hasRecordedBootWindow ? { bootMax: bootMaxMs } : {}),
        samples: 0,
      };
      if (histogram) {
        const samples = histogram.count;
        if (samples > 0) {
          const curMax = nsToMs(histogram.max);
          const effectiveBootMax = hasRecordedBootWindow
            ? Math.max(bootMaxMs, curMax)
            : curMax;
          eventLoopLag = {
            p50: nsToMs(histogram.percentile(50)),
            p95: nsToMs(histogram.percentile(95)),
            max: curMax,
            bootMax: effectiveBootMax,
            samples,
          };
          if (ts - windowStartedAt >= windowMs) {
            rotateWindow(ts);
          }
        } else if (ts - windowStartedAt >= windowMs) {
          windowStartedAt = ts;
        }
      }

      const plugins: PluginPerfStats[] = [];
      for (const rec of pluginStats.values()) {
        recoverIfExpired(rec, ts);
        const avgMs = rec.calls > 0 ? Number((rec.totalMs / rec.calls).toFixed(3)) : 0;
        plugins.push({
          slug: rec.pluginId,
          pluginId: rec.pluginId,
          calls: rec.calls,
          avgMs,
          maxMs: Number(rec.maxMs.toFixed(3)),
          totalMs: Number(rec.totalMs.toFixed(3)),
          slowCalls: rec.slowCalls,
          consecutiveSlowCalls: rec.consecutiveSlowCalls,
          throttled: rec.throttled,
          status: rec.throttled ? "已熔断" : rec.slowCalls > 0 ? "偶发慢调用" : "正常",
          ...(rec.lastScope !== undefined ? { lastScope: rec.lastScope } : {}),
        });
      }

      plugins.sort((a, b) => b.maxMs - a.maxMs || b.calls - a.calls);

      const snapshot: PerfSnapshot = {
        eventLoopLag,
        autoThrottleSlowPlugins: autoThrottle,
        slowThresholdMs,
        consecutiveSlowLimit,
        plugins,
      };

      if (extra?.preloadBundleBytes !== undefined && Number.isFinite(extra.preloadBundleBytes)) {
        snapshot.preloadBundleBytes = extra.preloadBundleBytes;
        snapshot.preloadBundleKb = Number((extra.preloadBundleBytes / 1024).toFixed(1));
      }
      if (extra?.settingsUiLazy !== undefined) {
        snapshot.settingsUiLazy = Boolean(extra.settingsUiLazy);
      }

      return snapshot;
    },

    setAutoThrottle(enabled) {
      autoThrottle = Boolean(enabled);
      if (!autoThrottle) {
        for (const rec of pluginStats.values()) {
          rec.throttled = false;
          rec.throttledUntilMs = 0;
          rec.consecutiveSlowCalls = 0;
        }
      }
    },

    isAutoThrottleEnabled() {
      return autoThrottle;
    },

    resetWindow() {
      rotateWindow(now());
    },

    reset() {
      pluginStats.clear();
      bootMaxMs = 0;
      hasRecordedBootWindow = false;
      windowStartedAt = now();
      try {
        histogram?.reset();
      } catch {
        // Ignore reset error
      }
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      try {
        histogram?.disable();
      } catch {
        // Ignore disable error
      }
      histogram = undefined;
      pluginStats.clear();
    },
  };
}

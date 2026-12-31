/**
 * Prefixed ScopedLogger + bounded ring-buffer LogStore for Y7NT runtime.
 */

import type { EffectDisposer, LogEntry, LogLevel, ScopedLogger } from "@y7nt/sdk";

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export interface LogQuery {
  scope?: string;
  scopePrefix?: string;
  level?: LogLevel;
  minLevel?: LogLevel;
  since?: number;
  until?: number;
  search?: string;
  limit?: number;
}

export class LogStore {
  public readonly capacity: number;
  private readonly buffer: Array<LogEntry | undefined>;
  private head = 0;
  private count = 0;
  private readonly listeners = new Set<(entry: LogEntry) => void>();

  constructor(capacity = 1000) {
    this.capacity = Math.max(1, Math.floor(capacity));
    this.buffer = new Array<LogEntry | undefined>(this.capacity);
  }

  get size(): number {
    return this.count;
  }

  append(entry: LogEntry): void {
    this.buffer[this.head] = entry;
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) {
      this.count += 1;
    }
    if (this.listeners.size === 0) return;
    for (const listener of this.listeners) {
      try {
        listener(entry);
      } catch {
        // Isolate subscriber faults from logging path.
      }
    }
  }

  recent(limit = 50): LogEntry[] {
    if (limit <= 0 || this.count === 0) return [];
    const n = Math.min(limit, this.count);
    const out: LogEntry[] = new Array<LogEntry>(n);
    const start = (this.head - n + this.capacity) % this.capacity;
    for (let i = 0; i < n; i++) {
      out[i] = this.buffer[(start + i) % this.capacity]!;
    }
    return out;
  }

  query(filter: LogQuery = {}): LogEntry[] {
    if (this.count === 0) return [];
    const minRank = filter.minLevel ? LEVEL_RANK[filter.minLevel] : undefined;
    const searchLower = filter.search?.toLowerCase();
    const start = (this.head - this.count + this.capacity) % this.capacity;
    let result: LogEntry[] = [];

    for (let i = 0; i < this.count; i++) {
      const entry = this.buffer[(start + i) % this.capacity]!;
      if (filter.scope && entry.scope !== filter.scope) continue;
      if (filter.scopePrefix && !entry.scope.startsWith(filter.scopePrefix)) continue;
      if (filter.level && entry.level !== filter.level) continue;
      if (minRank !== undefined && LEVEL_RANK[entry.level] < minRank) continue;
      if (filter.since !== undefined && entry.timestamp < filter.since) continue;
      if (filter.until !== undefined && entry.timestamp > filter.until) continue;
      if (searchLower && !entry.message.toLowerCase().includes(searchLower)) continue;
      result.push(entry);
    }

    if (filter.limit !== undefined && filter.limit >= 0) {
      result = result.slice(-filter.limit);
    }
    return result;
  }

  clear(): void {
    this.buffer.fill(undefined);
    this.head = 0;
    this.count = 0;
  }

  onEntry(listener: (entry: LogEntry) => void): EffectDisposer {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

export interface ScopedLoggerOptions {
  minLevel?: LogLevel;
  sink?: (entry: LogEntry) => void;
  now?: () => number;
}

export function createScopedLogger(
  scope: string,
  store: LogStore,
  options: ScopedLoggerOptions = {},
): ScopedLogger {
  const minRank = options.minLevel ? LEVEL_RANK[options.minLevel] : LEVEL_RANK.debug;
  const now = options.now ?? Date.now;

  const emit = (level: LogLevel, message: string, meta?: unknown): void => {
    if (LEVEL_RANK[level] < minRank) return;
    const entry: LogEntry = {
      timestamp: now(),
      level,
      scope,
      message,
      ...(meta !== undefined ? { meta } : {}),
    };
    store.append(entry);
    if (options.sink) {
      try {
        options.sink(entry);
      } catch {
        // Sink failures must never break caller execution.
      }
    }
  };

  return {
    debug: (message, meta) => emit("debug", message, meta),
    info: (message, meta) => emit("info", message, meta),
    warn: (message, meta) => emit("warn", message, meta),
    error: (message, meta) => emit("error", message, meta),
    child: (subScope) => createScopedLogger(`${scope}:${subScope}`, store, options),
    recent: (limit = 50) => store.query({ scopePrefix: scope, limit }),
  };
}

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
  private readonly buffer: LogEntry[] = [];
  private readonly listeners = new Set<(entry: LogEntry) => void>();

  constructor(capacity = 1000) {
    this.capacity = Math.max(1, Math.floor(capacity));
  }

  get size(): number {
    return this.buffer.length;
  }

  append(entry: LogEntry): void {
    this.buffer.push(entry);
    if (this.buffer.length > this.capacity) {
      this.buffer.splice(0, this.buffer.length - this.capacity);
    }
    for (const listener of [...this.listeners]) {
      try {
        listener(entry);
      } catch {
        // Isolate subscriber faults from logging path.
      }
    }
  }

  recent(limit = 50): LogEntry[] {
    if (limit <= 0) return [];
    return this.buffer.slice(-limit);
  }

  query(filter: LogQuery = {}): LogEntry[] {
    const minRank = filter.minLevel ? LEVEL_RANK[filter.minLevel] : undefined;
    const searchLower = filter.search?.toLowerCase();

    let result = this.buffer.filter((entry) => {
      if (filter.scope && entry.scope !== filter.scope) return false;
      if (filter.scopePrefix && !entry.scope.startsWith(filter.scopePrefix)) return false;
      if (filter.level && entry.level !== filter.level) return false;
      if (minRank !== undefined && LEVEL_RANK[entry.level] < minRank) return false;
      if (filter.since !== undefined && entry.timestamp < filter.since) return false;
      if (filter.until !== undefined && entry.timestamp > filter.until) return false;
      if (searchLower && !entry.message.toLowerCase().includes(searchLower)) return false;
      return true;
    });

    if (filter.limit !== undefined && filter.limit >= 0) {
      result = result.slice(-filter.limit);
    }
    return result;
  }

  clear(): void {
    this.buffer.length = 0;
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

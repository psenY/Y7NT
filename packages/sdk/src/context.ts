/**
 * Plugin context, lifecycle effects, logging, storage isolation, and
 * watchdog telemetry contracts for Y7NT.
 */

import type { ManifestVNext, PluginMode } from "./manifest";
import type { ElectronHostApi } from "./electron";
import type { NativeKernelApi } from "./native";
import type { PluginRouter } from "./router";

export type RuntimeMode = PluginMode;

export type PluginLifecycleReason = "reload" | "disable" | "uninstall" | "shutdown";

export type RestartReasonCode =
  | "v4_compat"
  | "preload_changed"
  | "tier2_first_activation"
  | "reload_failed";

export type EffectDisposer = () => void | Promise<void>;

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEntry {
  timestamp: number;
  level: LogLevel;
  scope: string;
  message: string;
  meta?: unknown;
}

export interface ScopedLogger {
  debug(message: string, meta?: unknown): void;
  info(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
  error(message: string, meta?: unknown): void;
  child(subScope: string): ScopedLogger;
  /** Returns recent structured log entries from the host ring buffer. */
  recent(limit?: number): LogEntry[];
}

export interface PluginPaths {
  /** Absolute directory containing the plugin package. */
  pluginDir: string;
  /** Persistent global data directory for this plugin. */
  dataDir: string;
  /** Persistent configuration directory for this plugin. */
  configDir: string;
  /** Ephemeral cache directory for this plugin. */
  cacheDir: string;
  /** Log directory assigned to this plugin. */
  logsDir: string;
  /** Base directory for per-account isolated stores. */
  accountsDir: string;
}

export interface AccountIsolateStore {
  /** Account identifier owning this isolated store (e.g. UIN). */
  readonly accountId: string;
  /** Optional UID associated with the account. */
  readonly uid?: string;
  /** Absolute path to the account-scoped plugin data directory. */
  readonly dataDir: string;
  get<T = unknown>(key: string): T | undefined;
  set<T = unknown>(key: string, value: T): void;
  delete(key: string): boolean;
  has(key: string): boolean;
  keys(): string[];
  /** Clears in-memory entries (does not delete persisted disk files unless specified). */
  clear(options?: { removeFiles?: boolean }): void;
  /** Persists current state to disk. */
  flush(): Promise<void>;
  /** Registers a disposer automatically executed when this account logs out or unloads. */
  effect(dispose: EffectDisposer): EffectDisposer;
  /** Creates (or returns) a strictly contained child namespace store. */
  namespace?(name: string): AccountIsolateStore;
  /** Runs all registered effect disposers for this account isolate. */
  dispose?(): void | Promise<void>;
}

export interface WatchdogMetrics {
  /** Plugin identifier owning these metrics. */
  pluginId: string;
  /** Total hook/listener invocations observed. */
  invocations: number;
  /** Total thrown errors or rejected promises caught by the boundary. */
  errors: number;
  /** Total invocations terminated or flagged for exceeding timeout budget. */
  timeouts: number;
  /** Consecutive error count used by the circuit breaker. */
  consecutiveErrors: number;
  /** Whether the circuit breaker is currently open (plugin temporarily tripped). */
  circuitOpen: boolean;
  /** Timestamp (ms) when the circuit breaker opened, if tripped. */
  circuitOpenedAt?: number;
  /** Most recent invocation latency in milliseconds. */
  lastDurationMs: number;
  /** Maximum single invocation latency observed in milliseconds. */
  maxDurationMs: number;
  /** Exponentially weighted moving average or rolling average latency (ms). */
  avgDurationMs: number;
}

export interface PluginServiceRegistry {
  register<T>(serviceId: string, impl: T): EffectDisposer;
  get<T>(serviceId: string): T | undefined;
  has(serviceId: string): boolean;
  list(): string[];
}

export interface PluginConfigApi<TConfig extends Record<string, unknown> = Record<string, unknown>> {
  get(): TConfig;
  set(next: TConfig): Promise<void>;
  patch(partial: Partial<TConfig>): Promise<TConfig>;
  onChange(handler: (next: TConfig, prev: TConfig) => void): EffectDisposer;
}

export interface PluginContext<TConfig extends Record<string, unknown> = Record<string, unknown>> {
  /** Validated Manifest vNext descriptor for this plugin. */
  readonly manifest: ManifestVNext;
  /** Current host runtime mode ("gui" or "headless"). */
  readonly mode: RuntimeMode;
  /** Reason supplied during plugin deactivation/reload lifecycle teardown. */
  lifecycleReason?: PluginLifecycleReason;
  /** Absolute filesystem directories assigned to this plugin. */
  readonly paths: PluginPaths;
  /** Scoped structured logger backed by the host ring buffer. */
  readonly logger: ScopedLogger;
  /** Plugin configuration store backed by isolated config files. */
  readonly config: PluginConfigApi<TConfig>;
  /** Service registry for declaring and consuming peer plugin services. */
  readonly services: PluginServiceRegistry;
  /** Electron 40 host APIs (unified preloads, schemes, IPC bus, windows, settings). */
  readonly electron: ElectronHostApi;
  /** Direct NTQQ wrapper.node & multicast kernel listener APIs. */
  readonly native: NativeKernelApi;
  /** Namespaced local HTTP/WS router mounted on the host server. */
  readonly router: PluginRouter;
  /** Per-account isolated storage factory; disposed automatically on logout/unload. */
  isolate(accountId: string, uid?: string): AccountIsolateStore;
  /**
   * Registers a cleanup callback invoked automatically on plugin deactivation,
   * hot-reload, or host shutdown (LIFO order).
   */
  effect(dispose: EffectDisposer): EffectDisposer;
  /** Returns current watchdog/circuit-breaker telemetry for this plugin. */
  getMetrics(): WatchdogMetrics;
}

export interface PluginLifecycleHooks<TConfig extends Record<string, unknown> = Record<string, unknown>> {
  activate?(ctx: PluginContext<TConfig>): void | Promise<void>;
  deactivate?(ctx: PluginContext<TConfig>): void | Promise<void>;
}

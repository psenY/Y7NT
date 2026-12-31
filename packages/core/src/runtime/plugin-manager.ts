/**
 * PluginManager: discovers plugins from profile directory (or programmatic
 * registrations), validates Manifest vNext, resolves Kahn topological order,
 * builds isolated PluginContexts, activates in topo order, unloads in reverse
 * topo order, cascades dependent suspension on disable, and supports hot reload.
 */

import { randomUUID } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type {
  AccountIsolateStore,
  EffectDisposer,
  ElectronHostApi,
  ManifestVNext,
  NativeKernelApi,
  PluginCategory,
  PluginConfigApi,
  PluginContext,
  PluginLifecycleHooks,
  PluginPaths,
  PluginPlatform,
  PluginSecurityProfile,
  PluginServiceRegistry,
  RuntimeMode,
  WatchdogMetrics,
} from "@y7nt/sdk";
import type { ResolvedProfile } from "../boot/profile";
import { FiberScope } from "./fiber-scope";
import { createScopedLogger, LogStore, type LogQuery } from "./logger";
import {
  getTransitiveDependents,
  resolveDependencyGraph,
  validateManifest,
  type DependencyGraphResult,
  type ManifestValidationError,
} from "./manifest-validator";
import type { PermissionEvaluation, PermissionManager } from "./permission-manager";
import { HostRouter } from "./router";
import { PluginWatchdog, type WatchdogDetailedStats } from "./watchdog";

export type PluginState =
  | "discovered"
  | "active"
  | "disabled"
  | "suspended"
  | "pending-approval"
  | "pending-reapproval"
  | "error";

export interface PluginStatusSnapshot {
  id: string;
  name: string;
  version: string;
  state: PluginState;
  mode: RuntimeMode;
  pluginDir: string;
  dependsOn: string[];
  dependents: string[];
  provides: string[];
  suspendedBy?: string;
  error?: string;
  permissionEvaluation?: PermissionEvaluation;
  replaces?: string[];
  category?: PluginCategory;
  securityProfile?: PluginSecurityProfile;
  metrics: WatchdogDetailedStats;
}

export interface PluginDiscoveryError {
  dir: string;
  pluginId?: string;
  errors: ManifestValidationError[];
}

export interface PluginManagerOptions {
  profile: ResolvedProfile;
  mode?: RuntimeMode;
  hostVersion?: string;
  electronVersion?: string;
  platform?: PluginPlatform;
  router?: HostRouter;
  watchdog?: PluginWatchdog;
  logs?: LogStore;
  electron?: ElectronHostApi;
  native?: NativeKernelApi;
  /** Optional permission gate manager. When omitted, all plugins load without approval checks. */
  permissionManager?: PermissionManager;
  /** Optional custom module loader for testing. */
  moduleLoader?: (entryPath: string, manifest: ManifestVNext) => Promise<PluginLifecycleHooks>;
}

interface ManagedPluginRecord {
  manifest: ManifestVNext;
  pluginDir: string;
  entryPath?: string;
  state: PluginState;
  disabled: boolean;
  suspendedBy?: string;
  lastError?: string;
  hooks?: PluginLifecycleHooks;
  programmaticHooks?: PluginLifecycleHooks;
  scope?: FiberScope;
  context?: PluginContext;
  syncConfig?: (next: Record<string, unknown>) => void;
  isolates: Map<string, AccountIsolateStore>;
}

function createNoopElectronApi(): ElectronHostApi {
  const noop = (): EffectDisposer => () => {};
  return {
    preloads: {
      register: noop,
      list: () => [],
      unregister: () => false,
      sync: () => {},
    },
    ipc: {
      observe: noop,
      transform: noop,
      emit: async () => ({ action: "pass" }),
    },
    registerScheme: noop,
    listSchemes: () => [],
    listWindows: () => [],
    getWindowsByRole: () => [],
    onWindowCreated: noop,
    onWindowDestroyed: noop,
    registerSettingsPage: noop,
  };
}

function createNoopNativeApi(): NativeKernelApi {
  const noop = (): EffectDisposer => () => {};
  return {
    wrapper: undefined,
    engine: undefined,
    session: undefined,
    currentAccount: undefined,
    hub: {
      subscribe: noop,
      subscribeService: noop,
      dispatch: () => {},
      getSubscriberCount: () => 0,
      dispose: () => {},
    },
    getService: () => undefined,
    onLifecycle: noop,
    isLoggedIn: () => false,
    listServices: () => [],
  };
}

async function atomicWriteJsonAsync(
  dir: string,
  filePath: string,
  payload: unknown,
): Promise<void> {
  await mkdir(dir, { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${randomUUID()}`;
  const content = JSON.stringify(payload, null, 2);
  try {
    await writeFile(tmp, content, "utf8");
    try {
      await rename(tmp, filePath);
    } catch {
      await rm(filePath, { force: true }).catch(() => {});
      await rename(tmp, filePath);
    }
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

interface ManagedConfigApi {
  api: PluginConfigApi;
  syncFromHost(next: Record<string, unknown>): void;
}

function createFileConfigApi(configDir: string, manifest: ManifestVNext): ManagedConfigApi {
  const filePath = join(configDir, "config.json");
  const listeners = new Set<(next: Record<string, unknown>, prev: Record<string, unknown>) => void>();

  const defaults: Record<string, unknown> = {};
  if (manifest.configSchema) {
    for (const [key, schema] of Object.entries(manifest.configSchema)) {
      if (schema.default !== undefined) defaults[key] = schema.default;
    }
  }

  let data: Record<string, unknown> = { ...defaults };
  if (existsSync(filePath)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        data = { ...defaults, ...(parsed as Record<string, unknown>) };
      }
    } catch {
      data = { ...defaults };
    }
  }

  const persist = async (): Promise<void> => {
    await atomicWriteJsonAsync(configDir, filePath, data);
  };

  const notifyListeners = (prev: Record<string, unknown>): void => {
    for (const listener of [...listeners]) {
      try {
        listener({ ...data }, { ...prev });
      } catch {
        // Isolate listener error so one plugin cannot break config updates.
      }
    }
  };

  const api: PluginConfigApi = {
    get: () => ({ ...data }),
    async set(next) {
      const prev = data;
      data = { ...next };
      await persist();
      notifyListeners(prev);
    },
    async patch(partial) {
      const prev = data;
      data = { ...data, ...partial };
      await persist();
      notifyListeners(prev);
      return { ...data };
    },
    onChange(handler) {
      listeners.add(handler);
      return () => {
        listeners.delete(handler);
      };
    },
  };

  return {
    api,
    syncFromHost(next) {
      const prev = data;
      data = { ...defaults, ...next };
      notifyListeners(prev);
    },
  };
}

function createAccountIsolateStore(
  baseAccountsDir: string,
  accountId: string,
  uid: string | undefined,
  parentScope: FiberScope,
): AccountIsolateStore {
  const safeId = accountId.replace(/[^a-zA-Z0-9._-]/g, "_");
  const dataDir = join(baseAccountsDir, safeId);
  const storeFile = join(dataDir, "store.json");
  const kv = new Map<string, unknown>();
  const scope = parentScope.fork({ name: `account:${safeId}` });

  if (existsSync(storeFile)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(storeFile, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          kv.set(k, v);
        }
      }
    } catch {
      // Ignore malformed store
    }
  }

  return {
    accountId,
    uid,
    dataDir,
    get: <T>(key: string) => kv.get(key) as T | undefined,
    set: (key, value) => {
      kv.set(key, value);
    },
    delete: (key) => kv.delete(key),
    has: (key) => kv.has(key),
    keys: () => [...kv.keys()],
    clear(options) {
      kv.clear();
      if (options?.removeFiles) {
        rmSync(dataDir, { recursive: true, force: true });
      }
      void scope.dispose();
    },
    async flush() {
      const obj: Record<string, unknown> = {};
      for (const [k, v] of kv) obj[k] = v;
      await atomicWriteJsonAsync(dataDir, storeFile, obj);
    },
    effect: (dispose) => scope.effect(dispose),
  };
}

export class PluginManager {
  public readonly profile: ResolvedProfile;
  public readonly mode: RuntimeMode;
  public readonly logs: LogStore;
  public readonly watchdog: PluginWatchdog;
  public readonly router: HostRouter;
  private readonly hostVersion: string;
  private readonly electronVersion?: string;
  private readonly platform: PluginPlatform;
  private readonly electronApi: ElectronHostApi;
  private readonly nativeApi: NativeKernelApi;
  private readonly permissionManager?: PermissionManager;
  private readonly moduleLoader?: PluginManagerOptions["moduleLoader"];
  private readonly sharedServices = new Map<string, { owner: string; impl: unknown }>();
  private readonly plugins = new Map<string, ManagedPluginRecord>();
  private readonly discoveryErrors: PluginDiscoveryError[] = [];
  private lastGraph?: DependencyGraphResult;
  private reloadCounter = 0;

  constructor(options: PluginManagerOptions) {
    this.profile = options.profile;
    this.mode = options.mode ?? "headless";
    this.hostVersion = options.hostVersion ?? "0.1.0";
    this.electronVersion = options.electronVersion;
    this.platform =
      options.platform ??
      (process.platform === "win32" || process.platform === "darwin"
        ? process.platform
        : "linux");
    this.logs = options.logs ?? new LogStore(1000);
    this.watchdog = options.watchdog ?? new PluginWatchdog();
    this.router = options.router ?? new HostRouter();
    this.electronApi = options.electron ?? createNoopElectronApi();
    this.nativeApi = options.native ?? createNoopNativeApi();
    this.permissionManager = options.permissionManager;
    this.moduleLoader = options.moduleLoader;
  }

  getPermissionManager(): PermissionManager | undefined {
    return this.permissionManager;
  }

  /**
   * Registers a host-owned shared service accessible to plugins via `ctx.services.get(serviceId)`.
   * Host services persist across individual plugin unloads until the returned disposer runs.
   */
  registerHostService<T>(serviceId: string, impl: T): EffectDisposer {
    this.sharedServices.set(serviceId, { owner: "y7nt-host", impl });
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      const cur = this.sharedServices.get(serviceId);
      if (cur && cur.owner === "y7nt-host" && cur.impl === impl) {
        this.sharedServices.delete(serviceId);
      }
    };
  }

  queryLogs(filter?: LogQuery) {
    return this.logs.query(filter);
  }

  getDiscoveryErrors(): PluginDiscoveryError[] {
    return [...this.discoveryErrors];
  }

  getDependencyGraph(): DependencyGraphResult {
    const manifests = [...this.plugins.values()].map((p) => p.manifest);
    this.lastGraph = resolveDependencyGraph(manifests);
    return this.lastGraph;
  }

  /**
   * Registers an in-memory plugin (used for embedded plugins and tests).
   */
  registerPlugin(
    manifest: ManifestVNext,
    hooks: PluginLifecycleHooks,
    pluginDir?: string,
  ): void {
    const validation = validateManifest(manifest, {
      hostVersion: this.hostVersion,
      nodeVersion: process.versions.node,
      electronVersion: this.electronVersion,
      mode: this.mode,
      platform: this.platform,
    });
    if (!validation.valid || !validation.manifest) {
      throw new Error(
        `Invalid manifest for "${manifest.id}": ${validation.errors.map((e) => `${e.field}: ${e.message}`).join("; ")}`,
      );
    }
    const dir = pluginDir ?? join(this.profile.plugins, manifest.id);
    this.plugins.set(manifest.id, {
      manifest: validation.manifest,
      pluginDir: dir,
      entryPath: manifest.entry.main ? resolve(dir, manifest.entry.main) : undefined,
      state: "discovered",
      disabled: false,
      programmaticHooks: hooks,
      isolates: new Map(),
    });
  }

  /**
   * Scans `profile.plugins` for directories containing `manifest.json`.
   */
  discover(): { discovered: string[]; errors: PluginDiscoveryError[] } {
    this.discoveryErrors.length = 0;
    const discovered: string[] = [];

    if (!existsSync(this.profile.plugins)) {
      return { discovered, errors: [] };
    }

    const entries = readdirSync(this.profile.plugins, { withFileTypes: true });
    for (const dirent of entries) {
      if (!dirent.isDirectory()) continue;
      const pluginDir = join(this.profile.plugins, dirent.name);
      const manifestPath = join(pluginDir, "manifest.json");
      if (!existsSync(manifestPath)) continue;

      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
      } catch (err) {
        this.discoveryErrors.push({
          dir: pluginDir,
          errors: [
            {
              field: "manifest.json",
              message: err instanceof Error ? err.message : "Invalid JSON",
            },
          ],
        });
        continue;
      }

      const validation = validateManifest(parsed, {
        hostVersion: this.hostVersion,
        nodeVersion: process.versions.node,
        electronVersion: this.electronVersion,
        mode: this.mode,
        platform: this.platform,
      });

      if (!validation.valid || !validation.manifest) {
        this.discoveryErrors.push({
          dir: pluginDir,
          pluginId:
            parsed && typeof parsed === "object" && "id" in parsed
              ? String((parsed as Record<string, unknown>).id)
              : undefined,
          errors: validation.errors,
        });
        continue;
      }

      const m = validation.manifest;
      const existing = this.plugins.get(m.id);
      if (existing) {
        existing.manifest = m;
        existing.pluginDir = pluginDir;
        existing.entryPath = m.entry.main ? resolve(pluginDir, m.entry.main) : undefined;
      } else {
        this.plugins.set(m.id, {
          manifest: m,
          pluginDir,
          entryPath: m.entry.main ? resolve(pluginDir, m.entry.main) : undefined,
          state: "discovered",
          disabled: false,
          isolates: new Map(),
        });
      }
      discovered.push(m.id);
    }

    return { discovered, errors: [...this.discoveryErrors] };
  }

  private createPaths(pluginId: string, pluginDir: string): PluginPaths {
    return {
      pluginDir,
      dataDir: join(this.profile.data, pluginId),
      configDir: join(this.profile.configs, pluginId),
      cacheDir: join(this.profile.cache, pluginId),
      logsDir: join(this.profile.logs, pluginId),
      accountsDir: join(this.profile.accounts, pluginId),
    };
  }

  private buildContext(record: ManagedPluginRecord, scope: FiberScope): PluginContext {
    const pluginId = record.manifest.id;
    const paths = this.createPaths(pluginId, record.pluginDir);
    const logger = createScopedLogger(pluginId, this.logs);
    const managedConfig = createFileConfigApi(paths.configDir, record.manifest);
    record.syncConfig = managedConfig.syncFromHost;
    const config = managedConfig.api;
    const pluginRouter = this.router.createPluginRouter(pluginId);

    const services: PluginServiceRegistry = {
      register: <T>(serviceId: string, impl: T): EffectDisposer => {
        this.sharedServices.set(serviceId, { owner: pluginId, impl });
        const off = (): void => {
          const cur = this.sharedServices.get(serviceId);
          if (cur && cur.owner === pluginId && cur.impl === impl) {
            this.sharedServices.delete(serviceId);
          }
        };
        scope.effect(off);
        return off;
      },
      get: <T>(serviceId: string) => this.sharedServices.get(serviceId)?.impl as T | undefined,
      has: (serviceId) => this.sharedServices.has(serviceId),
      list: () => [...this.sharedServices.keys()],
    };

    const isolate = (accountId: string, uid?: string): AccountIsolateStore => {
      const existing = record.isolates.get(accountId);
      if (existing) return existing;
      const store = createAccountIsolateStore(paths.accountsDir, accountId, uid, scope);
      record.isolates.set(accountId, store);
      return store;
    };

    // Ensure route cleanup happens on scope teardown.
    scope.effect(() => {
      this.router.removePluginRoutes(pluginId);
    });

    const ctx: PluginContext = {
      manifest: record.manifest,
      mode: this.mode,
      paths,
      logger,
      config,
      services,
      electron: this.electronApi,
      native: this.nativeApi,
      router: pluginRouter,
      isolate,
      effect: (dispose) => scope.effect(dispose),
      getMetrics: (): WatchdogMetrics => this.watchdog.getMetrics(pluginId),
    };

    return ctx;
  }

  private async importPluginHooks(record: ManagedPluginRecord): Promise<PluginLifecycleHooks> {
    if (record.programmaticHooks) return record.programmaticHooks;
    if (!record.entryPath) return {};
    if (this.moduleLoader) {
      return this.moduleLoader(record.entryPath, record.manifest);
    }

    const entryPath = record.entryPath;
    if (!existsSync(entryPath)) {
      throw new Error(`Entrypoint not found: ${entryPath}`);
    }

    let mod: Record<string, unknown>;
    if (entryPath.endsWith(".cjs")) {
      const req = createRequire(entryPath);
      const resolved = req.resolve(entryPath);
      delete req.cache[resolved];
      mod = req(resolved) as Record<string, unknown>;
    } else {
      const url = `${pathToFileURL(entryPath).href}?y7nt_reload=${++this.reloadCounter}`;
      mod = (await import(url)) as Record<string, unknown>;
    }

    if (mod.default && typeof mod.default === "object") {
      return mod.default as PluginLifecycleHooks;
    }
    return {
      activate: typeof mod.activate === "function" ? (mod.activate as PluginLifecycleHooks["activate"]) : undefined,
      deactivate:
        typeof mod.deactivate === "function" ? (mod.deactivate as PluginLifecycleHooks["deactivate"]) : undefined,
    };
  }

  private async activateRecord(record: ManagedPluginRecord): Promise<PluginState> {
    const logger = createScopedLogger(record.manifest.id, this.logs);

    if (this.permissionManager) {
      const evaluation = this.permissionManager.evaluate(record.manifest);
      if (evaluation.status !== "approved") {
        record.scope = undefined;
        record.context = undefined;
        record.hooks = undefined;
        record.suspendedBy = undefined;
        record.lastError = undefined;
        record.state = evaluation.status;
        const pendingPerms =
          evaluation.addedSinceGrant.length > 0
            ? evaluation.addedSinceGrant
            : evaluation.missing;
        logger.info(
          `Blocked plugin "${record.manifest.id}@${record.manifest.version}" (${evaluation.status}, tier=${evaluation.tier}): awaiting approval for [${pendingPerms.join(", ")}]`,
        );
        return record.state;
      }
    }

    const scope = new FiberScope({
      name: `plugin:${record.manifest.id}`,
      onError: (err) => {
        logger.error("Disposer error during plugin teardown", err);
      },
    });
    const ctx = this.buildContext(record, scope);

    try {
      const hooks = await this.importPluginHooks(record);
      record.hooks = hooks;
      record.scope = scope;
      record.context = ctx;
      record.lastError = undefined;
      record.suspendedBy = undefined;

      if (hooks.activate) {
        await this.watchdog.guard(record.manifest.id, () => hooks.activate!(ctx), {
          label: "activate",
        });
      }
      record.state = "active";
      logger.info(`Activated plugin ${record.manifest.id}@${record.manifest.version}`);
      return record.state;
    } catch (err) {
      await scope.dispose();
      record.scope = undefined;
      record.context = undefined;
      record.hooks = undefined;
      record.state = "error";
      record.lastError = err instanceof Error ? err.message : String(err);
      logger.error(`Failed to activate plugin "${record.manifest.id}": ${record.lastError}`);
      throw err;
    }
  }

  private async deactivateRecord(
    record: ManagedPluginRecord,
    nextState: PluginState,
    suspendedBy?: string,
  ): Promise<void> {
    const logger = createScopedLogger(record.manifest.id, this.logs);
    const hooks = record.hooks;
    const ctx = record.context;
    const scope = record.scope;

    try {
      if (hooks?.deactivate && ctx) {
        await this.watchdog.guard(record.manifest.id, () => hooks.deactivate!(ctx), {
          label: "deactivate",
        });
      }
    } catch (err) {
      logger.warn(
        `Error in deactivate() for "${record.manifest.id}": ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      record.isolates.clear();
      if (scope) {
        await scope.dispose();
      }
      // Ensure any services owned by this plugin are removed even if registered manually.
      for (const [svcId, info] of this.sharedServices) {
        if (info.owner === record.manifest.id) {
          this.sharedServices.delete(svcId);
        }
      }
      record.hooks = undefined;
      record.context = undefined;
      record.scope = undefined;
      record.syncConfig = undefined;
      record.state = nextState;
      record.suspendedBy = suspendedBy;
      logger.info(`Unloaded plugin "${record.manifest.id}" -> ${nextState}`);
    }
  }

  async loadAll(): Promise<{ graph: DependencyGraphResult; loaded: string[]; failed: string[] }> {
    const graph = this.getDependencyGraph();
    if (!graph.ok) {
      return { graph, loaded: [], failed: [] };
    }

    const loaded: string[] = [];
    const failed: string[] = [];

    for (const manifest of graph.order) {
      const record = this.plugins.get(manifest.id);
      if (!record || record.disabled || record.state === "active") continue;
      try {
        const nextState = await this.activateRecord(record);
        if (nextState === "active") {
          loaded.push(manifest.id);
        }
      } catch {
        failed.push(manifest.id);
      }
    }

    return { graph, loaded, failed };
  }

  async loadPlugin(pluginId: string): Promise<void> {
    const record = this.plugins.get(pluginId);
    if (!record) throw new Error(`Plugin "${pluginId}" not found`);
    if (record.state === "active") return;
    record.disabled = false;
    await this.activateRecord(record);
  }

  async unloadPlugin(pluginId: string): Promise<void> {
    const record = this.plugins.get(pluginId);
    if (!record) throw new Error(`Plugin "${pluginId}" not found`);
    if (record.state !== "active") return;
    await this.deactivateRecord(record, "discovered");
  }

  async unloadAll(): Promise<string[]> {
    const graph = this.getDependencyGraph();
    const orderedIds =
      graph.order.length > 0
        ? graph.order.map((m) => m.id)
        : [...this.plugins.keys()];

    // Strict reverse topological order for unloading.
    const unloaded: string[] = [];
    for (let i = orderedIds.length - 1; i >= 0; i--) {
      const id = orderedIds[i]!;
      const record = this.plugins.get(id);
      if (record && record.state === "active") {
        await this.deactivateRecord(record, "discovered");
        unloaded.push(id);
      }
    }
    return unloaded;
  }

  /**
   * Disables a plugin and optionally cascades suspension to all transitive
   * dependents in reverse topological order.
   */
  async disablePlugin(
    pluginId: string,
    options: { suspendDependents?: boolean } = {},
  ): Promise<{ disabled: string; suspended: string[] }> {
    const record = this.plugins.get(pluginId);
    if (!record) throw new Error(`Plugin "${pluginId}" not found`);

    const suspendDependents = options.suspendDependents !== false;
    const graph = this.getDependencyGraph();
    const suspended: string[] = [];

    if (suspendDependents) {
      const depSet = new Set(getTransitiveDependents(pluginId, graph.dependents));
      const reverseOrder = [...graph.order].reverse();
      for (const m of reverseOrder) {
        if (!depSet.has(m.id)) continue;
        const depRecord = this.plugins.get(m.id);
        if (!depRecord || depRecord.state !== "active") continue;
        await this.deactivateRecord(depRecord, "suspended", pluginId);
        suspended.push(m.id);
      }
    }

    record.disabled = true;
    if (record.state === "active") {
      await this.deactivateRecord(record, "disabled");
    } else {
      record.state = "disabled";
    }

    return { disabled: pluginId, suspended };
  }

  /**
   * Synchronizes an externally updated config.json object into a running
   * plugin's in-memory cache and fires its `ctx.config.onChange` listeners.
   */
  notifyConfigChange(pluginId: string, next: Record<string, unknown>): boolean {
    const record = this.plugins.get(pluginId);
    if (!record || !record.syncConfig) return false;
    record.syncConfig(next);
    return true;
  }

  /**
   * Restores any dependents that were suspended when `pluginId` stopped,
   * provided `pluginId` is currently active.
   */
  async restoreSuspendedDependents(pluginId: string): Promise<string[]> {
    const record = this.plugins.get(pluginId);
    if (!record || record.state !== "active") return [];
    const restored: string[] = [];
    const graph = this.getDependencyGraph();
    for (const m of graph.order) {
      const depRecord = this.plugins.get(m.id);
      if (!depRecord || depRecord.disabled || depRecord.state !== "suspended") continue;
      if (depRecord.suspendedBy !== pluginId) continue;
      const depState = await this.activateRecord(depRecord);
      if (depState === "active") {
        restored.push(m.id);
      }
    }
    return restored;
  }

  /**
   * Re-enables a disabled plugin and restores any dependents suspended by it
   * in topological order.
   */
  async enablePlugin(pluginId: string): Promise<{ enabled: string; restored: string[] }> {
    const record = this.plugins.get(pluginId);
    if (!record) throw new Error(`Plugin "${pluginId}" not found`);

    record.disabled = false;
    const nextState = await this.activateRecord(record);

    const restored = nextState === "active"
      ? await this.restoreSuspendedDependents(pluginId)
      : [];

    return { enabled: pluginId, restored };
  }

  /**
   * Hot-reloads a plugin (and temporarily suspends/restores active dependents).
   */
  async reloadPlugin(pluginId: string): Promise<{
    reloaded: string;
    restoredDependents: string[];
    state: PluginState;
  }> {
    const record = this.plugins.get(pluginId);
    if (!record) throw new Error(`Plugin "${pluginId}" not found`);
    if (record.disabled) {
      return { reloaded: pluginId, restoredDependents: [], state: record.state };
    }

    // Read, parse, and validate manifest.json before deactivating the running plugin.
    let nextManifest: ManifestVNext | undefined;
    let nextEntryPath: string | undefined;
    const manifestPath = join(record.pluginDir, "manifest.json");
    let rawManifest: string | undefined;
    try {
      rawManifest = readFileSync(manifestPath, "utf8");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== "ENOENT") {
        const message = err instanceof Error ? err.message : String(err);
        record.lastError = `manifest.json read error: ${message}`;
        if (record.state !== "active") {
          record.state = "error";
        }
        throw new Error(`Reload manifest read failed for "${pluginId}": ${record.lastError}`);
      }
    }
    if (rawManifest !== undefined) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawManifest);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        record.lastError = `manifest.json parse error: ${message}`;
        if (record.state !== "active") {
          record.state = "error";
        }
        throw new Error(`Reload manifest JSON parse failed for "${pluginId}": ${record.lastError}`);
      }
      const validation = validateManifest(parsed, {
        hostVersion: this.hostVersion,
        nodeVersion: process.versions.node,
        electronVersion: this.electronVersion,
        mode: this.mode,
        platform: this.platform,
      });
      if (!validation.valid || !validation.manifest) {
        record.lastError = validation.errors.map((e) => `${e.field}: ${e.message}`).join("; ");
        if (record.state !== "active") {
          record.state = "error";
        }
        throw new Error(`Reload manifest validation failed for "${pluginId}": ${record.lastError}`);
      }
      nextManifest = validation.manifest;
      nextEntryPath = validation.manifest.entry.main
        ? resolve(record.pluginDir, validation.manifest.entry.main)
        : undefined;
    }

    const graph = this.getDependencyGraph();
    const depSet = new Set(getTransitiveDependents(pluginId, graph.dependents));
    const activeDepsInOrder = graph.order
      .map((m) => m.id)
      .filter((id) => depSet.has(id) && this.plugins.get(id)?.state === "active");

    // Suspend dependents in reverse topo order.
    for (let i = activeDepsInOrder.length - 1; i >= 0; i--) {
      const depRecord = this.plugins.get(activeDepsInOrder[i]!);
      if (depRecord && depRecord.state === "active") {
        await this.deactivateRecord(depRecord, "suspended", pluginId);
      }
    }

    // Unload target plugin.
    if (record.state === "active") {
      await this.deactivateRecord(record, "discovered");
    }

    if (nextManifest) {
      record.manifest = nextManifest;
      record.entryPath = nextEntryPath;
    }

    this.watchdog.reset(pluginId);
    let nextState: PluginState;
    try {
      nextState = await this.activateRecord(record);
    } catch (err) {
      // If reactivation throws, keep dependents suspended with a clear pointer to `pluginId`
      // and surface the error without losing state consistency.
      for (const depId of activeDepsInOrder) {
        const depRecord = this.plugins.get(depId);
        if (depRecord && !depRecord.disabled && depRecord.state === "suspended") {
          depRecord.suspendedBy = pluginId;
        }
      }
      throw err;
    }

    const restoredDependents: string[] = [];
    if (nextState === "active") {
      for (const depId of activeDepsInOrder) {
        const depRecord = this.plugins.get(depId);
        if (depRecord && !depRecord.disabled && depRecord.state === "suspended") {
          const depState = await this.activateRecord(depRecord);
          if (depState === "active") {
            restoredDependents.push(depId);
          }
        }
      }
    }

    return { reloaded: pluginId, restoredDependents, state: nextState };
  }

  /**
   * Disposes all account-scoped isolate stores across every loaded plugin.
   */
  onAccountLogout(accountId: string): void {
    for (const record of this.plugins.values()) {
      const store = record.isolates.get(accountId);
      if (store) {
        store.clear();
        record.isolates.delete(accountId);
      }
    }
  }

  getStatus(pluginId: string): PluginStatusSnapshot | undefined {
    const record = this.plugins.get(pluginId);
    if (!record) return undefined;
    const graph = this.lastGraph ?? this.getDependencyGraph();
    const permissionEvaluation = this.permissionManager
      ? this.permissionManager.evaluate(record.manifest)
      : undefined;
    return {
      id: record.manifest.id,
      name: record.manifest.name,
      version: record.manifest.version,
      state: record.state,
      mode: this.mode,
      pluginDir: record.pluginDir,
      dependsOn: [...(graph.dependencies.get(pluginId) ?? [])],
      dependents: [...(graph.dependents.get(pluginId) ?? [])],
      provides: [...(record.manifest.services?.provides ?? [])],
      ...(record.suspendedBy ? { suspendedBy: record.suspendedBy } : {}),
      ...(record.lastError ? { error: record.lastError } : {}),
      ...(permissionEvaluation ? { permissionEvaluation } : {}),
      ...(record.manifest.replaces ? { replaces: [...record.manifest.replaces] } : {}),
      ...(record.manifest.category ? { category: record.manifest.category } : {}),
      ...(record.manifest.securityProfile
        ? { securityProfile: record.manifest.securityProfile }
        : {}),
      metrics: this.watchdog.getStats(pluginId),
    };
  }

  list(): PluginStatusSnapshot[] {
    return [...this.plugins.keys()]
      .map((id) => this.getStatus(id))
      .filter((s): s is PluginStatusSnapshot => s !== undefined);
  }
}

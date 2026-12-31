/**
 * @y7nt/compat-liteloader-v4
 *
 * Clean-room MIT compatibility adapter for LiteLoaderQQNT manifest v4 plugins
 * running on Y7NT.
 */

import type {
  AccountIdentity,
  EffectDisposer,
  IpcBus,
  PluginContext,
  TrackedWindow,
} from "@y7nt/sdk";
import {
  discoverLiteLoaderPlugins,
  type DisabledDependencyEntry,
  type DiscoverPluginsOptions,
  type DuplicatePluginEntry,
  type LiteLoaderPluginRecord,
  type MissingDependencyEntry,
  type PluginDiscoveryWarning,
} from "./manifest-v4";
import {
  createLiteLoaderSnapshot,
  generatePreloadShimSource,
  type CreateLiteLoaderSnapshotOptions,
  type LiteLoaderHostPaths,
  type LiteLoaderSnapshot,
  type LiteLoaderVersions,
} from "./preload-shim";
import {
  createIpcInterceptorShim,
  type IpcInterceptorShim,
  type IpcInterceptorShimOptions,
} from "./ipc-interceptor-shim";
import {
  createLocalProtocolHandler,
  resolveLocalProtocolUrl,
  type LocalProtocolOptions,
} from "./local-protocol";

export * from "./manifest-v4";
export * from "./preload-shim";
export * from "./ipc-interceptor-shim";
export * from "./local-protocol";

export interface LiteLoaderMainModuleHooks {
  onBrowserWindowCreated?: (window: TrackedWindow) => void | Promise<void>;
  onSettingWindowCreated?: (window: TrackedWindow) => void | Promise<void>;
  onLogin?: (uid: string) => void | Promise<void>;
}

export interface LiteLoaderCompatAdapterOptions {
  /** Optional Y7NT plugin context. When supplied, wires `ipc_interceptor` service & disposers automatically. */
  ctx?: PluginContext;
  /** Optional IpcBus override (falls back to `ctx.electron.ipc`). */
  ipcBus?: IpcBus;
  /** Directories for LiteLoader plugin discovery and metadata snapshot. */
  paths: LiteLoaderHostPaths;
  /** Optional pre-loaded plugin records instead of scanning `paths.plugins`. */
  plugins?: readonly LiteLoaderPluginRecord[];
  /** Options forwarded to plugin discovery. */
  discoveryOptions?: DiscoverPluginsOptions;
  /** Version metadata exposed on `LiteLoader.versions`. */
  versions?: Partial<LiteLoaderVersions>;
  /** Options forwarded to the clean-room `ipc_interceptor` shim. */
  ipcInterceptorOptions?: IpcInterceptorShimOptions;
  /** Extra allowed root directories for `local:///` protocol resolution. */
  extraLocalRoots?: readonly string[];
  /** Optional async bridge invoke function for snapshot APIs. */
  invoke?: CreateLiteLoaderSnapshotOptions["invoke"];
  /** Optional platform override (for tests). */
  platform?: NodeJS.Platform;
  /** Optional error sink for plugin hook exceptions (defaults to logger or noop). */
  onHookError?: (slug: string, hook: string, error: unknown) => void;
}

export interface LiteLoaderCompatAdapter {
  /** Discovered/registered LiteLoader v4 plugin records (dependency-sorted). */
  readonly plugins: readonly LiteLoaderPluginRecord[];
  /** Warnings emitted during plugin discovery. */
  readonly warnings: readonly PluginDiscoveryWarning[];
  /** Dependency cycles detected during discovery. */
  readonly cycles: readonly string[][];
  /** Duplicate slug collisions resolved during discovery. */
  readonly duplicates: readonly DuplicatePluginEntry[];
  /** Missing required dependencies detected during discovery. */
  readonly missingDependencies: readonly MissingDependencyEntry[];
  /** Disabled or incompatible dependencies detected during discovery. */
  readonly disabledDependencies: readonly DisabledDependencyEntry[];
  /** Clean-room `ipc_interceptor` service instance. */
  readonly ipcInterceptor: IpcInterceptorShim;
  /** Safe `local:///` protocol options. */
  readonly localProtocolOptions: LocalProtocolOptions;
  /** Fetch-compatible `local:///` protocol handler. */
  readonly handleLocalRequest: (req: Request) => Promise<Response>;

  /** Registers main-process lifecycle hooks for a loaded LiteLoader plugin slug. */
  registerPluginHooks(slug: string, hooks: LiteLoaderMainModuleHooks): EffectDisposer;

  /** Dispatches `onBrowserWindowCreated` to all enabled plugin hooks. */
  onBrowserWindowCreated(window: TrackedWindow): Promise<void>;

  /** Dispatches `onSettingWindowCreated` to all enabled plugin hooks. */
  onSettingWindowCreated(window: TrackedWindow): Promise<void>;

  /** Dispatches `onLogin(uid)` to all enabled plugin hooks. */
  onLogin(identityOrUid: string | AccountIdentity): Promise<void>;

  /** Resolves a `local:///` URL safely within allowed plugin/data roots. */
  resolveLocalUrl(rawUrl: string): string;

  /** Produces a deeply frozen `LiteLoader` metadata snapshot (0 sync XHR / 0 sendSync). */
  getLiteLoaderSnapshot(): LiteLoaderSnapshot;

  /** Generates an inline sandbox-safe Electron 40 preload snippet. */
  generatePreloadSource(): string;

  /** Tears down all hooks, IPC interceptors, window listeners, and registered services. */
  dispose(): void;
}

function createNoopIpcBus(): IpcBus {
  return {
    observe: () => () => {},
    transform: () => () => {},
    emit: async () => ({ action: "pass" }),
  };
}

/**
 * Creates a Y7NT compatibility adapter hosting LiteLoaderQQNT manifest v4 plugins.
 */
export function createLiteLoaderCompatAdapter(
  options: LiteLoaderCompatAdapterOptions,
): LiteLoaderCompatAdapter {
  const { ctx } = options;
  const discovery = options.plugins
    ? {
        plugins: [...options.plugins],
        warnings: [] as PluginDiscoveryWarning[],
        cycles: [] as string[][],
        duplicates: [] as DuplicatePluginEntry[],
        missingDependencies: [] as MissingDependencyEntry[],
        disabledDependencies: [] as DisabledDependencyEntry[],
      }
    : discoverLiteLoaderPlugins(
        options.paths.plugins,
        options.paths.data,
        options.discoveryOptions,
      );

  const ipcBus = options.ipcBus ?? ctx?.electron.ipc ?? createNoopIpcBus();
  const ipcInterceptor = createIpcInterceptorShim(ipcBus, options.ipcInterceptorOptions);

  const localProtocolOptions: LocalProtocolOptions = {
    allowedRoots: [
      options.paths.root,
      options.paths.profile,
      options.paths.data,
      options.paths.plugins,
      ...(options.extraLocalRoots ?? []),
    ],
    platform: options.platform,
  };
  const handleLocalRequest = createLocalProtocolHandler(localProtocolOptions);

  const pluginHooks = new Map<string, LiteLoaderMainModuleHooks>();
  const disposers: EffectDisposer[] = [];
  const enabledBySlug = new Map<string, boolean>();
  for (const rec of discovery.plugins) {
    enabledBySlug.set(rec.manifest.slug, !rec.disabled && !rec.incompatible);
  }

  let disposed = false;

  const reportError = (slug: string, hook: string, error: unknown): void => {
    if (options.onHookError) {
      options.onHookError(slug, hook, error);
      return;
    }
    ctx?.logger.error(`LiteLoader v4 plugin "${slug}" threw in ${hook}`, {
      error: error instanceof Error ? error.message : String(error),
    });
  };

  const runHook = async (
    hookName: keyof LiteLoaderMainModuleHooks,
    arg: unknown,
  ): Promise<void> => {
    if (disposed) return;
    for (const [slug, hooks] of pluginHooks) {
      if (enabledBySlug.get(slug) === false) continue;
      const fn = hooks[hookName];
      if (typeof fn !== "function") continue;
      try {
        await (fn as (value: unknown) => void | Promise<void>)(arg);
      } catch (err) {
        reportError(slug, hookName, err);
      }
    }
  };

  // Register virtual `ipc_interceptor` service on the host context if provided
  if (ctx) {
    disposers.push(ctx.services.register("ipc_interceptor", ipcInterceptor));

    // Automatically clean up per-window IPC state when windows are destroyed
    disposers.push(
      ctx.electron.onWindowDestroyed((windowId) => {
        ipcInterceptor.cleanupWindow(windowId);
      }),
    );

    // Wire host teardown
    ctx.effect(() => {
      adapter.dispose();
    });
  }

  const adapter: LiteLoaderCompatAdapter = {
    plugins: discovery.plugins,
    warnings: discovery.warnings,
    cycles: discovery.cycles,
    duplicates: discovery.duplicates,
    missingDependencies: discovery.missingDependencies,
    disabledDependencies: discovery.disabledDependencies,
    ipcInterceptor,
    localProtocolOptions,
    handleLocalRequest,

    registerPluginHooks(slug, hooks) {
      pluginHooks.set(slug, hooks);
      return () => {
        if (pluginHooks.get(slug) === hooks) {
          pluginHooks.delete(slug);
        }
      };
    },

    async onBrowserWindowCreated(window) {
      ipcInterceptor.interceptWindowSession(window.webContentsId);
      await runHook("onBrowserWindowCreated", window);
    },

    async onSettingWindowCreated(window) {
      await runHook("onSettingWindowCreated", window);
    },

    async onLogin(identityOrUid) {
      const uid = typeof identityOrUid === "string" ? identityOrUid : identityOrUid.uid ?? identityOrUid.uin;
      await runHook("onLogin", uid);
    },

    resolveLocalUrl(rawUrl) {
      return resolveLocalProtocolUrl(rawUrl, localProtocolOptions);
    },

    getLiteLoaderSnapshot() {
      return createLiteLoaderSnapshot({
        versions: options.versions,
        platform: options.platform,
        paths: options.paths,
        plugins: discovery.plugins,
        invoke: options.invoke,
      });
    },

    generatePreloadSource() {
      return generatePreloadShimSource({
        versions: options.versions,
        platform: options.platform,
        paths: options.paths,
        plugins: discovery.plugins,
      });
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      pluginHooks.clear();
      ipcInterceptor.dispose();
      while (disposers.length > 0) {
        const d = disposers.pop();
        if (d) void d();
      }
    },
  };

  return adapter;
}

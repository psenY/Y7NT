/**
 * Layer 3 barrel export & `createRuntimeHost()` factory.
 */

import type { ElectronHostApi, NativeKernelApi, PluginPlatform, RuntimeMode } from "@y7nt/sdk";
import { resolveProfile, type ResolvedProfile } from "../boot/profile";
import { HmrBridge, type HmrBridgeOptions } from "./hmr-bridge";
import { LogStore } from "./logger";
import type { PermissionManager } from "./permission-manager";
import { PluginManager } from "./plugin-manager";
import { HostRouter, type HostRouterOptions } from "./router";
import { PluginWatchdog, type WatchdogOptions } from "./watchdog";

export {
  parseSemver,
  compareSemver,
  satisfiesSemver,
  validateManifest,
  resolveDependencyGraph,
  normalizeServiceDep,
  getTransitiveDependents,
  type ParsedSemver,
  type ManifestValidationError,
  type ManifestValidationOptions,
  type ManifestValidationResult,
  type MissingServiceError,
  type DependencyGraphResult,
} from "./manifest-validator";

export { FiberScope, type FiberScopeOptions } from "./fiber-scope";

export {
  LogStore,
  createScopedLogger,
  type LogQuery,
  type ScopedLoggerOptions,
} from "./logger";

export {
  PluginWatchdog,
  CircuitOpenError,
  WatchdogTimeoutError,
  type CircuitState,
  type WatchdogWarningKind,
  type WatchdogWarning,
  type WatchdogOptions,
  type WatchdogDetailedStats,
} from "./watchdog";

export {
  HostRouter,
  generateBearerToken,
  timingSafeEqualToken,
  extractBearerToken,
  computeWebSocketAccept,
  encodeWsFrame,
  encodeWsCloseFrame,
  WsFrameDecoder,
  attachWsConnection,
  WS_MAGIC_GUID,
  WS_OPCODE,
  type DecodedWsFrame,
  type HostRouterOptions,
} from "./router";

export {
  HmrBridge,
  type HmrBridgeOptions,
  type HmrPluginController,
} from "./hmr-bridge";

export {
  PermissionManager,
  createPermissionManager,
  assertSafePluginId,
  type PermissionApprovalStatus,
  type PermissionEvaluation,
  type PermissionGrantRecord,
  type PermissionManagerOptions,
  type PermissionsFileSchema,
} from "./permission-manager";

export {
  PluginManager,
  type PluginLifecycleReason,
  type PluginState,
  type PluginStatusSnapshot,
  type PluginDiscoveryError,
  type PluginManagerOptions,
} from "./plugin-manager";

export {
  createPerfProfiler,
  type EventLoopLagSnapshot,
  type PerfProfiler,
  type PerfProfilerOptions,
  type PerfSnapshot,
  type PluginPerfStats,
} from "./perf-profiler";

export interface RuntimeHostOptions {
  profile?: ResolvedProfile;
  profileOverride?: string;
  mode?: RuntimeMode;
  hostVersion?: string;
  electronVersion?: string;
  platform?: PluginPlatform;
  logCapacity?: number;
  /** Whether `start()` binds the local HTTP/WS router socket (default: true). */
  startRouter?: boolean;
  router?: HostRouterOptions;
  watchdog?: WatchdogOptions;
  hmr?: Omit<HmrBridgeOptions, "controller"> | boolean;
  electron?: ElectronHostApi;
  native?: NativeKernelApi;
  permissionManager?: PermissionManager;
}

export interface RuntimeHost {
  readonly profile: ResolvedProfile;
  readonly mode: RuntimeMode;
  readonly logs: LogStore;
  readonly watchdog: PluginWatchdog;
  readonly router: HostRouter;
  readonly plugins: PluginManager;
  readonly hmr?: HmrBridge;
  start(): Promise<{
    router: { host: string; port: number; url: string; token: string };
    hmr?: { host: string; port: number; url: string; token: string };
  }>;
  stop(): Promise<void>;
}

export function createRuntimeHost(options: RuntimeHostOptions = {}): RuntimeHost {
  const profile =
    options.profile ?? resolveProfile({ overrideRoot: options.profileOverride });
  const mode: RuntimeMode = options.mode ?? "headless";
  const logs = new LogStore(options.logCapacity ?? 1000);
  const watchdog = new PluginWatchdog(options.watchdog);
  const router = new HostRouter(options.router);
  const plugins = new PluginManager({
    profile,
    mode,
    hostVersion: options.hostVersion,
    electronVersion: options.electronVersion,
    platform: options.platform,
    logs,
    watchdog,
    router,
    electron: options.electron,
    native: options.native,
    permissionManager: options.permissionManager,
  });

  const hmr =
    options.hmr === true
      ? new HmrBridge({ controller: plugins })
      : options.hmr
        ? new HmrBridge({ ...options.hmr, controller: plugins })
        : undefined;

  return {
    profile,
    mode,
    logs,
    watchdog,
    router,
    plugins,
    hmr,
    async start() {
      const shouldStartRouter = options.startRouter !== false;
      const routerInfo = shouldStartRouter
        ? await router.listen()
        : {
            host: options.router?.host ?? "127.0.0.1",
            port: 0,
            url: "",
            token: "",
          };
      const hmrInfo = hmr ? await hmr.start() : undefined;
      return { router: routerInfo, ...(hmrInfo ? { hmr: hmrInfo } : {}) };
    },
    async stop() {
      await plugins.unloadAll();
      if (hmr) await hmr.stop();
      await router.close();
    },
  };
}

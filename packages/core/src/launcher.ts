/**
 * Y7NT live Electron/QQNT bootstrap entrypoint (`packages/core/dist/launcher.cjs`).
 *
 * Thin orchestrator composing the focused launcher submodules under `./launcher/`:
 *   - `runtime-state.ts`: structured `y7nt-boot.log`, truthful `y7nt-runtime.json`, Milky mount helper
 *   - `compat-ipc.ts`: clean-room MIT synchronous `globalThis.IpcInterceptor` (shallow zero-copy observe)
 *   - `compat-loader.ts`: LLQQNT v4 discovery, `globalThis.LiteLoader`, safe installer, `ipcMain` handlers
 *   - `electron-bridge.ts`: frozen/getter-only safe Electron 40 proxy (`Module._load`, `BrowserWindow`, `protocol`)
 *   - `preload-bundle.ts`: 0-sync-XHR / 0-sendSync inline preload bundle with `__y7ntBootMeta`
 */

import { existsSync, appendFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  classifyPermissionTier,
  type ManifestVNext,
  type PluginPlatform,
  type RuntimeMode,
} from "@y7nt/sdk";

import {
  FRAMEWORK_BUNDLE_PRELOAD_ID,
  HmrBridge,
  canAssignExports,
  compareVersionsConfig,
  createCrossVersionMigrator,
  createDaemonBridge,
  createPerfProfiler,
  createPermissionManager,
  createY7NTHost,
  inspectMiniAsar,
  resolveProfile,
  serializeSettingsUiSource,
  shouldActivateHost,
  validateManifest,
  type CrossVersionMigrator,
  type DaemonBridge,
  type DlopenBinding,
  type PerfProfiler,
  type ProcessGuardInput,
  type ProcessGuardResult,
  type ResolvedProfile,
  type VersionsConfigSnapshot,
  type Y7NTHost,
  type Y7NTHostOptions,
} from "./index";
import { clearSafeAssetCache } from "./electron/scheme-registry";
import { serializeVueHookSource } from "./electron/vue-hook";
import {
  createLiveIpcInterceptor,
  extractCmdName,
  type LiveIpcInterceptor,
} from "./launcher/compat-ipc";
import {
  discoverCompatPlugins,
  installCompatLoaderBridge,
  isPathWithinRoots,
  isVNextManifestObject,
  loadCompatMainPlugins,
  pathToLocalUrl,
  readSanitizedQqPackage,
  validateConfigSchemaValue,
  type CompatModuleExports,
  type CompatPluginHooks,
  type CompatPluginRecord,
  type LiteLoaderConfigFile,
  type MarketIpcBridge,
  type PendingRestartPluginEntry,
  type SettingsPermissionGrantSummary,
  type SettingsPermissionStatus,
  type SettingsPermissionTier,
  type SettingsVNextPluginEntry,
} from "./launcher/compat-loader";
import {
  installElectronBridge,
  type LauncherElectronModuleLike,
} from "./launcher/electron-bridge";
import {
  createHotReloadCoordinator,
  type HotReloadCoordinator,
  type RendererWindowLike,
  type RestartReasonCode,
} from "./launcher/hot-reload";
import { buildLivePreloadBundleCode } from "./launcher/preload-bundle";
import {
  AUTO_BOOT_SYMBOL,
  DEFAULT_QQ_MAIN_ENTRY,
  TESTING_SYMBOL,
  Y7NT_VERSION,
  atomicWriteFile,
  atomicWriteFileAsync,
  chainToQQApp,
  createBootLogger,
  createRuntimeStateController,
  formatErrorDetail,
  getDefaultRequire,
  loadSiblingWorkspaceModule,
  loadUserConfig,
  mountMilkyPlugin,
  parseNumericUin,
  readJsonFile,
  resolveSecurityProfile,
  type MilkyMountStatus,
  type NativeFlagSource,
  type RuntimeMetadataSnapshot,
  type Y7NTSecurityProfile,
  type Y7NTUserConfig,
} from "./launcher/runtime-state";

export { Y7NT_VERSION, buildLivePreloadBundleCode };
export {
  createRuntimeStateController,
  mountMilkyPlugin,
} from "./launcher/runtime-state";
export {
  executePendingPluginDeletions,
  parseDeleteFlags,
  sanitizeSettingsPages,
} from "./launcher/compat-loader";
export {
  HotReloadCoordinator,
  createHotReloadCoordinator,
  buildRelaunchCommand,
  isHostIpcSenderAllowed,
  diffEntryHashes,
  computePluginEntryHashes,
  computeFileSha256,
  buildRendererUrl,
  renameWithRetry,
  rmWithRetry,
  type HotReloadCoordinatorOptions,
  type HotReloadResult,
  type RestartReasonCode,
  type RendererManifestEntry,
  type RendererLifecycleEvent,
  type RendererAckPayload,
  type RelaunchOptions,
  type RelaunchCommandSpec,
  type PluginEntryHashes,
  type EntryHashDiff,
  type SwapHooks,
} from "./launcher/hot-reload";
export type {
  LiveIpcCallback,
  LiveIpcCallbackInput,
  LiveIpcInterceptor,
  LiveIpcInterceptorOptions,
} from "./launcher/compat-ipc";
export type {
  CompatPluginHooks,
  CompatPluginRecord,
  LiteLoaderConfigFile,
} from "./launcher/compat-loader";
export type {
  LauncherAppLike,
  LauncherBrowserWindowCtorLike,
  LauncherBrowserWindowLike,
  LauncherElectronModuleLike,
  LauncherIpcMainLike,
  LauncherProtocolHandleLike,
  LauncherSessionLike,
  LauncherWebContentsLike,
} from "./launcher/electron-bridge";
export type {
  RuntimeMetadataSnapshot,
  TruthfulNativeFlags,
  Y7NTSecurityProfile,
  Y7NTUserConfig,
} from "./launcher/runtime-state";

export interface LiveLauncherOptions {
  process?: Partial<ProcessGuardInput>;
  env?: Readonly<Record<string, string | undefined>>;
  profileOverride?: string;
  mode?: RuntimeMode;
  securityProfile?: Y7NTSecurityProfile;
  resourcesPath?: string;
  qqAppEntryPath?: string;
  chainToQQ?: boolean;
  requireFn?: NodeRequire;
  electronModule?: LauncherElectronModuleLike;
  dlopenTarget?: DlopenBinding;
  port?: number;
  enableMilky?: boolean;
  extraLocalRoots?: readonly string[];
  liteLoaderRoot?: string;
}

export interface LiveLauncherReadyState {
  router?: { host: string; port: number; url: string; token: string };
  milkyLoaded: boolean;
  runtimePath: string;
  runtime: RuntimeMetadataSnapshot;
}

export interface LiveLauncherHandle {
  readonly activated: boolean;
  readonly guard: ProcessGuardResult;
  readonly profile: ResolvedProfile;
  readonly securityProfile?: Y7NTSecurityProfile;
  readonly bundlePath?: string;
  readonly settingsUiPath?: string;
  readonly preloadBundleBytes?: number;
  readonly bootLogPath?: string;
  readonly runtimePath?: string;
  readonly loadedCompatPlugins: string[];
  readonly loadedVNextPlugins: string[];
  readonly skippedPlugins: string[];
  readonly kernelGrantsActive?: boolean;
  readonly wrapperLoaded: () => boolean;
  readonly engineAttached: () => boolean;
  readonly sessionAttached: () => boolean;
  readonly wrapperHooked: () => boolean;
  readonly host?: Y7NTHost;
  readonly liteLoader?: Record<string, unknown>;
  readonly ipcInterceptor?: LiveIpcInterceptor;
  readonly perfProfiler?: PerfProfiler;
  readonly ready: Promise<LiveLauncherReadyState | undefined>;
  emitLogin(uid: string, uin?: string | number): Promise<void>;
  dispose(): Promise<void>;
}

function describeNativePropFlags(obj: unknown, key: string): string {
  if (!obj || (typeof obj !== "object" && typeof obj !== "function")) {
    return `${key}=missing`;
  }
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  if (!desc) {
    return `${key}=absent`;
  }
  return `${key}(w=${desc.writable ? "1" : "0"},c=${desc.configurable ? "1" : "0"})`;
}

interface DiscoveredVNextPlugin {
  manifest: ManifestVNext;
  pluginDir: string;
}

function scanVNextPlugins(
  pluginsDir: string,
  options: {
    hostVersion: string;
    mode: RuntimeMode;
    platform: PluginPlatform;
  },
): DiscoveredVNextPlugin[] {
  const results: DiscoveredVNextPlugin[] = [];
  if (!existsSync(pluginsDir)) return results;
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(pluginsDir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
  } catch {
    return results;
  }
  const seenIds = new Set<string>();
  for (const dirent of entries) {
    if (!dirent.isDirectory()) continue;
    const pluginDir = join(pluginsDir, dirent.name);
    const manifestPath = join(pluginDir, "manifest.json");
    if (!existsSync(manifestPath)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
    } catch {
      continue;
    }
    if (!isVNextManifestObject(parsed)) continue;
    const validation = validateManifest(parsed, {
      hostVersion: options.hostVersion,
      nodeVersion: process.versions.node,
      electronVersion: process.versions.electron,
      mode: options.mode,
      platform: options.platform,
    });
    if (!validation.valid || !validation.manifest) continue;
    if (seenIds.has(validation.manifest.id)) continue;
    seenIds.add(validation.manifest.id);
    results.push({ manifest: validation.manifest, pluginDir });
  }
  return results;
}

function highestPermissionTier(permissions: readonly string[]): SettingsPermissionTier {
  let highest: SettingsPermissionTier = "safe";
  for (const perm of permissions) {
    const tier = classifyPermissionTier(perm);
    if (tier === "kernel") return "kernel";
    if (tier === "elevated") highest = "elevated";
  }
  return highest;
}

function readVNextConfigValues(
  configsDir: string,
  manifest: ManifestVNext,
): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  if (manifest.configSchema) {
    for (const [key, field] of Object.entries(manifest.configSchema)) {
      if (field.default !== undefined) defaults[key] = field.default;
    }
  }
  const configPath = join(configsDir, manifest.id, "config.json");
  const persisted = readJsonFile<unknown>(configPath, {});
  if (persisted && typeof persisted === "object" && !Array.isArray(persisted)) {
    return { ...defaults, ...(persisted as Record<string, unknown>) };
  }
  return defaults;
}

interface MarketInstalledPluginInfo {
  id: string;
  version: string;
  source?: "official" | "community-v4";
  permissions?: string[];
  name?: string;
  dir?: string;
  disabled?: boolean;
}

interface MarketScheduleOptions {
  initialDelayMs?: number;
  onError?: (err: unknown) => void;
}

interface MarketModuleExports {
  createMarketService?: (options: {
    profileDir: string;
    getInstalledPlugins?: () => MarketInstalledPluginInfo[];
  }) => MarketIpcBridge & {
    scheduleDailyCheck?: (options?: MarketScheduleOptions) => (() => void) | void;
    dispose?: () => void;
  };
}

function resolveElectronModule(
  reqFn: NodeRequire | undefined,
  allowLoad: boolean,
): LauncherElectronModuleLike | undefined {
  if (!reqFn) return undefined;
  try {
    const key = reqFn.resolve("electron");
    const cached = reqFn.cache?.[key];
    if (cached) {
      return cached.exports as LauncherElectronModuleLike;
    }
    if (!allowLoad) return undefined;
    return reqFn("electron") as LauncherElectronModuleLike;
  } catch {
    return undefined;
  }
}

function ensureElectronAppPath(
  rawElectron: LauncherElectronModuleLike | undefined,
  resourcesPath: string,
  log?: (level: "INFO" | "WARN" | "ERROR", msg: string) => void,
): void {
  if (!resourcesPath || !rawElectron?.app) return;
  try {
    const app = rawElectron.app as { setAppPath?: (p: string) => unknown };
    if (typeof app.setAppPath === "function") {
      app.setAppPath(join(resourcesPath, "app"));
    }
  } catch (err) {
    log?.(
      "WARN",
      `Failed to set Electron appPath: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function detectBootstrapMode(
  rawElectron: LauncherElectronModuleLike | undefined,
  resourcesPath: string,
  env?: Readonly<Record<string, string | undefined>>,
): "app-asar" | "app-launcher" {
  if (env?.Y7NT_BOOTSTRAP_MODE === "app-asar") {
    return "app-asar";
  }
  try {
    const app = rawElectron?.app as { getAppPath?: () => unknown } | undefined;
    if (typeof app?.getAppPath === "function") {
      const appPath = app.getAppPath();
      if (
        typeof appPath === "string" &&
        appPath.trim().toLowerCase().endsWith("app.asar")
      ) {
        return "app-asar";
      }
    }
  } catch {
    // Ignore getAppPath failure
  }
  if (resourcesPath) {
    const info = inspectMiniAsar(join(resourcesPath, "app.asar"));
    if (info.isY7ntManaged) {
      return "app-asar";
    }
  }
  return "app-launcher";
}

function resolveVersionsConfigPath(resourcesPath: string): string | undefined {
  if (!resourcesPath) return undefined;
  const candidates = [
    resolve(resourcesPath, "..", "..", "config.json"),
    resolve(resourcesPath, "..", "versions", "config.json"),
    resolve(resourcesPath, "versions", "config.json"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export function startLiveLauncher(
  options: LiveLauncherOptions = {},
): LiveLauncherHandle {
  const env = options.env ?? process.env;
  const reqFn = options.requireFn ?? getDefaultRequire();
  const resourcesPath =
    options.resourcesPath ??
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ??
    "";
  const qqAppEntryPath =
    options.qqAppEntryPath ??
    (resourcesPath
      ? join(resourcesPath, "app", DEFAULT_QQ_MAIN_ENTRY)
      : DEFAULT_QQ_MAIN_ENTRY);
  const shouldChain = options.chainToQQ !== false;
  const procType =
    options.process?.processType ??
    (process as NodeJS.Process & { type?: string }).type;
  const guardInput: ProcessGuardInput = {
    execPath: options.process?.execPath ?? process.execPath,
    argv: options.process?.argv ?? process.argv,
    processType: procType,
    env,
  };
  const requestedPort =
    options.port ??
    (env.Y7NT_PORT && Number.isFinite(Number(env.Y7NT_PORT))
      ? Number(env.Y7NT_PORT)
      : 0);

  let capturedSessionIdentity: { uin: string; uid?: string } | undefined;
  let emitLoginRef: ((uid: string, uin?: string | number) => Promise<void>) | undefined;
  let runtimeStateRef: ReturnType<typeof createRuntimeStateController> | undefined;

  const nativeOptions = {
    onSessionInitObserved: (info: { uin?: string | number; uid?: string }) => {
      const numericUin = parseNumericUin(info?.uin);
      const uid = typeof info?.uid === "string" && info.uid.length > 0 ? info.uid : undefined;
      if (numericUin) {
        capturedSessionIdentity = { uin: numericUin, uid };
      }
      runtimeStateRef?.refresh();
      if (uid) void emitLoginRef?.(uid, numericUin || undefined);
    },
  };

  const guardPreview = shouldActivateHost(guardInput);
  const previewMode: RuntimeMode = options.mode ?? guardPreview.mode;
  const previewProfile = resolveProfile({ env, overrideRoot: options.profileOverride });
  const userConfigPath = join(previewProfile.configs, "y7nt-config.json");
  const savedUserConfig = loadUserConfig(userConfigPath, env);
  const securityProfile = resolveSecurityProfile({
    explicit: options.securityProfile,
    env,
    mode: previewMode,
    enableMilky: options.enableMilky,
    dlopenTarget: options.dlopenTarget,
    saved: savedUserConfig.securityProfile,
  });
  const effectiveUserConfig: Y7NTUserConfig = {
    ...savedUserConfig,
    securityProfile,
  };
  const isSafeMode = securityProfile === "safe";
  const hostPlatform: PluginPlatform =
    process.platform === "win32" || process.platform === "darwin"
      ? process.platform
      : "linux";

  const permissionManager = createPermissionManager(previewProfile);
  const llConfigPreviewPath = join(previewProfile.data, "LiteLoader", "config.json");
  const llConfigPreview = readJsonFile<LiteLoaderConfigFile>(llConfigPreviewPath, {
    enable_plugins: true,
    disabled_plugins: [],
    deleting_plugins: {},
  });
  const enablePluginsPreview = llConfigPreview.enable_plugins !== false;
  const disabledSetPreview = new Set<string>(
    Array.isArray(llConfigPreview.disabled_plugins)
      ? llConfigPreview.disabled_plugins
      : [],
  );
  const discoveredVNext = scanVNextPlugins(previewProfile.plugins, {
    hostVersion: Y7NT_VERSION,
    mode: previewMode,
    platform: hostPlatform,
  });
  const enabledVNextIds = enablePluginsPreview
    ? discoveredVNext
        .map((entry) => entry.manifest.id)
        .filter((id) => !disabledSetPreview.has(id))
    : [];
  const kernelGrantPluginIds = enabledVNextIds.filter((id) =>
    permissionManager.hasKernelGrants([id]),
  );
  const kernelGrantsActive = isSafeMode && kernelGrantPluginIds.length > 0;
  const activateKernel = !isSafeMode || kernelGrantsActive;
  const versionsConfigPath = resolveVersionsConfigPath(resourcesPath);

  const host = createY7NTHost({
    process: guardInput,
    env,
    profileOverride: options.profileOverride,
    mode: options.mode,
    hostVersion: Y7NT_VERSION,
    platform: hostPlatform,
    versionsConfigPath,
    installDlopenHook: false,
    autoLoadPlugins: false,
    native: nativeOptions as Y7NTHostOptions["native"],
    electron: { ipc: { auditPassThrough: false } },
    runtime: {
      permissionManager,
      startRouter: activateKernel,
      router: { host: "127.0.0.1", port: requestedPort },
    },
  });

  if (!host.activated) {
    if (resourcesPath) {
      const inactiveElectron =
        options.electronModule ??
        resolveElectronModule(reqFn, typeof process.versions.electron === "string");
      ensureElectronAppPath(inactiveElectron, resourcesPath);
    }
    chainToQQApp(qqAppEntryPath, reqFn, shouldChain);
    return {
      activated: false,
      guard: host.guard,
      profile: host.profile,
      loadedCompatPlugins: [],
      loadedVNextPlugins: [],
      skippedPlugins: [],
      wrapperLoaded: () => false,
      engineAttached: () => false,
      sessionAttached: () => false,
      wrapperHooked: () => false,
      ready: Promise.resolve(undefined),
      async emitLogin() {},
      async dispose() {
        await host.dispose();
      },
    };
  }

  let currentRouterToken: string | undefined;
  const bootLogPath = join(host.profile.logs, "y7nt-boot.log");
  const logBoot = createBootLogger(bootLogPath, () => currentRouterToken);
  const runtimePath = join(host.profile.configs, "y7nt-runtime.json");
  const startedAt = new Date().toISOString();
  const prevVersionsConfig: VersionsConfigSnapshot | undefined = readJsonFile<{
    versionsConfigSnapshot?: VersionsConfigSnapshot;
  }>(runtimePath, {}).versionsConfigSnapshot;

  const runtimeState = createRuntimeStateController({
    runtimePath,
    getNative: () => host.native as NativeFlagSource | undefined,
    log: logBoot,
  });
  runtimeStateRef = runtimeState;

  if (host.versionsConfig) {
    const versionReport = compareVersionsConfig(prevVersionsConfig, host.versionsConfig);
    for (const notice of versionReport.notices) {
      logBoot(
        notice.severity === "warn" ? "WARN" : "INFO",
        `[updater-watch] ${notice.message}`,
      );
    }
  }

  logBoot(
    "INFO",
    `Y7NT live launcher starting (v${Y7NT_VERSION}, mode=${host.mode}, securityProfile=${securityProfile}, kernelGrantsActive=${kernelGrantsActive}, profile=${host.profile.root}, pid=${process.pid})`,
  );
  if (isSafeMode && !kernelGrantsActive) {
    logBoot(
      "INFO",
      "Security profile: safe (zero wrapper.node hook, zero local TCP port, zero protocol touch)",
    );
  } else if (kernelGrantsActive) {
    logBoot(
      "INFO",
      `Selective kernel activation enabled for authorized vNext plugin(s): ${kernelGrantPluginIds.join(", ")}`,
    );
  }

  const milkyStatus: MilkyMountStatus = { loaded: false, version: "1.3.0", actionsCount: 0 };
  const loadedCompatPlugins: string[] = [];
  const loadedVNextPlugins: string[] = [];
  let skippedPlugins: string[] = [];
  const compatHooks = new Map<string, CompatPluginHooks>();
  const loginEmittedUids = new Set<string>();
  const cleanupCallbacks: Array<() => void> = [];
  const addCleanup = (fn: () => void) => {
    cleanupCallbacks.push(fn);
  };

  const onUncaughtExceptionMonitor = (err: Error, origin: string) => {
    logBoot("ERROR", `Uncaught exception monitor (${origin}): ${formatErrorDetail(err)}`);
  };
  if (typeof process.on === "function") {
    try {
      process.on("uncaughtExceptionMonitor", onUncaughtExceptionMonitor);
      addCleanup(() => {
        process.removeListener?.("uncaughtExceptionMonitor", onUncaughtExceptionMonitor);
      });
    } catch {
      // Ignore if host process disallows monitor listeners.
    }
  }

  let bundlePath: string | undefined;
  let settingsUiPath: string | undefined;
  let preloadBundleBytes: number | undefined;
  let settingsUiLazy = false;
  let settingsUiWritePromise: Promise<void> | undefined;
  let ipcInterceptor: LiveIpcInterceptor | undefined;
  let offSessionInit: (() => unknown) | undefined;
  let liteLoaderGlobal: Record<string, unknown> | undefined;
  let daemonBridge: DaemonBridge | undefined;
  let coordinator: HotReloadCoordinator | undefined;
  let hmrInfo: { host: string; port: number; url: string; token: string } | undefined;
  let rawElectron: LauncherElectronModuleLike | undefined = options.electronModule;
  let bootstrapMode: "app-asar" | "app-launcher" = "app-launcher";
  let crossVersionMigrator: CrossVersionMigrator | undefined;
  let migratorElectronRef: LauncherElectronModuleLike | undefined;
  let migratorQuitListenersBound = false;
  let migratorDisposed = false;
  const stopCrossVersionMigrator = (logDisabled: boolean): void => {
    if (!crossVersionMigrator) return;
    const migrator = crossVersionMigrator;
    crossVersionMigrator = undefined;
    try {
      migrator.dispose();
    } catch {
      // Ignore teardown error
    }
    if (logDisabled) {
      logBoot("INFO", "[cross-version] Auto-migrate disabled; stopped watching QQNT versions");
    }
  };
  const bindCrossVersionQuitListeners = (
    electronMod: LauncherElectronModuleLike | undefined,
  ): void => {
    if (migratorQuitListenersBound) return;
    const appWithEvents = electronMod?.app as
      | {
          on?: (event: string, listener: () => void) => unknown;
          removeListener?: (event: string, listener: () => void) => unknown;
        }
      | undefined;
    if (typeof appWithEvents?.on !== "function") return;
    migratorQuitListenersBound = true;
    const onQuitFlush = () => {
      try {
        crossVersionMigrator?.flushSync();
      } catch {
        // Never block Electron shutdown
      }
    };
    appWithEvents.on("before-quit", onQuitFlush);
    appWithEvents.on("will-quit", onQuitFlush);
    addCleanup(() => {
      appWithEvents.removeListener?.("before-quit", onQuitFlush);
      appWithEvents.removeListener?.("will-quit", onQuitFlush);
    });
  };
  const syncCrossVersionMigrator = (
    enabled: boolean,
    electronMod?: LauncherElectronModuleLike,
    isToggle = false,
  ): void => {
    if (migratorDisposed) return;
    if (electronMod) {
      migratorElectronRef = electronMod;
    }
    if (!enabled) {
      stopCrossVersionMigrator(isToggle);
      return;
    }
    if (crossVersionMigrator) return;
    if (!versionsConfigPath) {
      if (isToggle) {
        logBoot("WARN", "[cross-version] Cannot enable auto-migrate: versions/config.json not found");
      }
      return;
    }
    const entryPath =
      env.Y7NT_ENTRY_PATH || (typeof __filename === "string" ? __filename : "");
    if (!entryPath || !existsSync(entryPath)) {
      if (isToggle) {
        logBoot("WARN", "[cross-version] Cannot enable auto-migrate: launcher entryPath missing");
      }
      return;
    }
    let created: CrossVersionMigrator | undefined;
    try {
      created = createCrossVersionMigrator({
        qqVersionsDir: dirname(versionsConfigPath),
        entryPath,
        profilePath: host.profile.root,
        enabled: true,
        log: (level, msg) => logBoot(level, `[cross-version] ${msg}`),
      });
      created.startWatching();
      crossVersionMigrator = created;
      bindCrossVersionQuitListeners(
        electronMod ??
          migratorElectronRef ??
          rawElectron ??
          resolveElectronModule(reqFn, typeof process.versions.electron === "string"),
      );
      if (isToggle) {
        logBoot("INFO", "[cross-version] Auto-migrate enabled; watching QQNT versions");
      }
    } catch (err) {
      if (created) {
        try {
          created.dispose();
        } catch {
          // Ignore teardown error
        }
      }
      crossVersionMigrator = undefined;
      logBoot(
        "WARN",
        `[cross-version] Failed to initialize migrator: ${formatErrorDetail(err)}`,
      );
    }
  };
  addCleanup(() => {
    migratorDisposed = true;
    stopCrossVersionMigrator(false);
  });
  let marketServiceCache:
    | (MarketIpcBridge & {
        scheduleDailyCheck?: (options?: MarketScheduleOptions) => (() => void) | void;
        dispose?: () => void;
      })
    | null
    | undefined;
  const vnextById = new Map<string, DiscoveredVNextPlugin>(
    discoveredVNext.map((entry) => [entry.manifest.id, entry]),
  );
  const pendingRestartVNextIds = new Set<string>();
  interface PendingRestartV4Record {
    record: CompatPluginRecord;
    category?: string;
    replaces?: string[];
    rawPermissions: string[];
  }
  const pendingRestartV4 = new Map<string, PendingRestartV4Record>();
  const bundledVNextIds = new Set<string>();
  let compatPluginsRef: readonly CompatPluginRecord[] = [];

  const findInstalledPluginDir = (
    pluginId: string,
    installDirHint?: string,
  ): string | undefined => {
    if (
      installDirHint &&
      existsSync(join(installDirHint, "manifest.json")) &&
      isPathWithinRoots(installDirHint, [host.profile.plugins])
    ) {
      return resolve(installDirHint);
    }
    const directDir = join(host.profile.plugins, pluginId);
    if (
      existsSync(join(directDir, "manifest.json")) &&
      isPathWithinRoots(directDir, [host.profile.plugins])
    ) {
      return resolve(directDir);
    }
    if (!existsSync(host.profile.plugins)) return undefined;
    const targetLower = pluginId.toLowerCase();
    try {
      for (const dirent of readdirSync(host.profile.plugins, { withFileTypes: true })) {
        if (!dirent.isDirectory()) continue;
        const candidateDir = join(host.profile.plugins, dirent.name);
        const manifestPath = join(candidateDir, "manifest.json");
        if (!existsSync(manifestPath)) continue;
        try {
          const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
          const candidateId =
            typeof parsed.id === "string"
              ? parsed.id.trim()
              : typeof parsed.slug === "string"
                ? parsed.slug.trim()
                : "";
          if (candidateId.toLowerCase() === targetLower) {
            return resolve(candidateDir);
          }
        } catch {
          // Ignore malformed manifest while scanning
        }
      }
    } catch {
      return undefined;
    }
    return undefined;
  };

  const registerPendingRestartPlugin = (info: {
    id: string;
    installDir?: string;
    source?: string;
    format?: "vnext" | "v4";
  }): void => {
    const pluginDir = findInstalledPluginDir(info.id, info.installDir);
    if (!pluginDir) {
      logBoot(
        "WARN",
        `Installed plugin "${info.id}" manifest.json not found in plugins dir`,
      );
      return;
    }
    const manifestPath = join(pluginDir, "manifest.json");
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
    } catch (err) {
      logBoot(
        "WARN",
        `Failed to parse manifest.json for newly installed plugin "${info.id}": ${formatErrorDetail(err)}`,
      );
      return;
    }
    if (isVNextManifestObject(parsed)) {
      const validation = validateManifest(parsed, {
        hostVersion: Y7NT_VERSION,
        nodeVersion: process.versions.node,
        electronVersion: process.versions.electron,
        mode: host.mode,
        platform: hostPlatform,
      });
      if (!validation.valid || !validation.manifest) {
        logBoot(
          "WARN",
          `Newly installed vNext plugin "${info.id}" failed manifest validation: ${validation.errors.join("; ")}`,
        );
        return;
      }
      const nextEntry: DiscoveredVNextPlugin = {
        manifest: validation.manifest,
        pluginDir,
      };
      vnextById.set(validation.manifest.id, nextEntry);
      pendingRestartVNextIds.add(validation.manifest.id);
      pendingRestartV4.delete(validation.manifest.id);
      host.runtime?.plugins.discover();
      logBoot(
        "INFO",
        `Registered pending-restart vNext plugin "${validation.manifest.id}@${validation.manifest.version}"`,
      );
      return;
    }

    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>;
      const slug =
        typeof rec.slug === "string" && rec.slug.trim().length > 0
          ? rec.slug.trim()
          : info.id;
      const name =
        typeof rec.name === "string" && rec.name.trim().length > 0
          ? rec.name.trim()
          : slug;
      const version =
        typeof rec.version === "string" && rec.version.trim().length > 0
          ? rec.version.trim()
          : "0.0.0";
      const type =
        typeof rec.type === "string" && rec.type.trim().length > 0
          ? rec.type.trim()
          : "extension";
      const description =
        typeof rec.description === "string" ? rec.description : undefined;
      const rawPermissions = Array.isArray(rec.permissions)
        ? rec.permissions.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
        : [];
      const replaces = Array.isArray(rec.replaces)
        ? rec.replaces.filter((r): r is string => typeof r === "string" && r.trim().length > 0)
        : undefined;
      const category =
        typeof rec.category === "string" && rec.category.trim().length > 0
          ? rec.category.trim()
          : undefined;
      const platform = Array.isArray(rec.platform)
        ? rec.platform.filter((p): p is string => typeof p === "string")
        : [hostPlatform];
      const authors = Array.isArray(rec.authors)
        ? (rec.authors as Array<{ name: string; link?: string }>)
        : undefined;
      const repository =
        rec.repository && typeof rec.repository === "object" && !Array.isArray(rec.repository)
          ? (rec.repository as { repo?: string; branch?: string })
          : undefined;
      const dependencies = Array.isArray(rec.dependencies)
        ? rec.dependencies.filter((d): d is string => typeof d === "string")
        : undefined;
      const injects =
        rec.injects && typeof rec.injects === "object" && !Array.isArray(rec.injects)
          ? (rec.injects as { main?: string; preload?: string; renderer?: string })
          : undefined;
      const resolveInj = (rel?: string): string | null =>
        rel ? resolve(pluginDir, rel) : null;

      pendingRestartV4.set(slug, {
        record: {
          manifest: {
            manifest_version: 4,
            type,
            name,
            slug,
            version,
            platform,
            ...(description !== undefined ? { description } : {}),
            ...(typeof rec.thumb === "string" || rec.thumb === null ? { thumb: rec.thumb } : {}),
            ...(typeof rec.thumbnail === "string" || rec.thumbnail === null
              ? { thumbnail: rec.thumbnail }
              : {}),
            ...(authors ? { authors } : {}),
            ...(repository ? { repository } : {}),
            ...(dependencies ? { dependencies } : {}),
            ...(rawPermissions.length > 0 ? { permissions: rawPermissions } : {}),
            ...(injects ? { injects } : {}),
          },
          path: {
            plugin: pluginDir,
            data: join(host.profile.data, slug),
            injects: {
              main: resolveInj(injects?.main),
              preload: resolveInj(injects?.preload),
              renderer: resolveInj(injects?.renderer),
            },
          },
          disabled: false,
          incompatible: false,
        },
        ...(category ? { category } : {}),
        ...(replaces && replaces.length > 0 ? { replaces } : {}),
        rawPermissions,
      });
      logBoot(
        "INFO",
        `Registered pending-restart v4 plugin "${slug}@${version}"`,
      );
    }
  };

  let getLiveDisabledSlugs: (() => ReadonlySet<string>) | undefined;
  const readLiveDisabledSlugs = (): ReadonlySet<string> => {
    if (getLiveDisabledSlugs) return getLiveDisabledSlugs();
    const cfg = readJsonFile<LiteLoaderConfigFile>(
      join(host.profile.data, "LiteLoader", "config.json"),
      {
        enable_plugins: true,
        disabled_plugins: [],
        deleting_plugins: {},
      },
    );
    return new Set<string>(
      Array.isArray(cfg.disabled_plugins) ? cfg.disabled_plugins : [],
    );
  };

  const resolveMarketBridge = (): MarketIpcBridge | undefined => {
    if (marketServiceCache !== undefined) {
      return marketServiceCache ?? undefined;
    }
    try {
      const marketMod = loadSiblingWorkspaceModule<MarketModuleExports>(
        "@y7nt/plugin-market",
        "../../plugin-market/dist/index.cjs",
        reqFn,
      );
      if (typeof marketMod?.createMarketService !== "function") {
        marketServiceCache = null;
        return undefined;
      }
      const svc = marketMod.createMarketService({
        profileDir: host.profile.root,
        getInstalledPlugins: () => {
          const disabledSet = readLiveDisabledSlugs();
          const out: MarketInstalledPluginInfo[] = [];
          const seenIds = new Set<string>();
          for (const entry of vnextById.values()) {
            seenIds.add(entry.manifest.id);
            out.push({
              id: entry.manifest.id,
              version: entry.manifest.version,
              source: "official",
              permissions: entry.manifest.permissions
                ? [...entry.manifest.permissions]
                : [],
              name: entry.manifest.name,
              dir: entry.pluginDir,
              disabled: disabledSet.has(entry.manifest.id),
            });
          }
          for (const pending of pendingRestartV4.values()) {
            const rec = pending.record;
            if (seenIds.has(rec.manifest.slug)) continue;
            seenIds.add(rec.manifest.slug);
            out.push({
              id: rec.manifest.slug,
              version: rec.manifest.version,
              source: "community-v4",
              permissions: [...pending.rawPermissions],
              name: rec.manifest.name,
              dir: rec.path.plugin,
              disabled: disabledSet.has(rec.manifest.slug),
            });
          }
          for (const rec of compatPluginsRef) {
            if (seenIds.has(rec.manifest.slug)) continue;
            seenIds.add(rec.manifest.slug);
            out.push({
              id: rec.manifest.slug,
              version: rec.manifest.version,
              source: "community-v4",
              permissions: rec.manifest.permissions
                ? [...rec.manifest.permissions]
                : [],
              name: rec.manifest.name,
              dir: rec.path.plugin,
              disabled: disabledSet.has(rec.manifest.slug),
            });
          }
          return out;
        },
      });
      marketServiceCache = svc;
      if (typeof svc.dispose === "function") {
        addCleanup(() => {
          try {
            svc.dispose?.();
          } catch {
            // Ignore market teardown error
          }
        });
      }
      return svc;
    } catch {
      marketServiceCache = null;
      return undefined;
    }
  };

  const perfProfiler = createPerfProfiler({
    autoThrottleSlowPlugins: effectiveUserConfig.autoThrottleSlowPlugins,
  });
  addCleanup(() => {
    perfProfiler.dispose();
  });

  if (host.runtime) {
    const buildEventLoopPayload = () => {
      const snap = perfProfiler.getSnapshot({ preloadBundleBytes, settingsUiLazy });
      const lag = snap.eventLoopLag;
      return {
        p50Ms: lag.p50,
        p95Ms: lag.p95,
        maxMs: lag.max,
        sampleCount: lag.samples,
        sampledAt: Date.now(),
        p50: lag.p50,
        p95: lag.p95,
        max: lag.max,
        count: lag.samples,
      };
    };
    const buildMergedPluginMetrics = () => {
      const snap = perfProfiler.getSnapshot({ preloadBundleBytes, settingsUiLazy });
      const watchdog = host.runtime!.watchdog;
      const perfById = new Map(snap.plugins.map((p) => [p.pluginId, p]));
      const ids = new Set<string>([
        ...perfById.keys(),
        ...watchdog.listPluginIds(),
      ]);
      const rows = [];
      for (const pluginId of ids) {
        const perf = perfById.get(pluginId);
        const wd = watchdog.getMetrics(pluginId);
        const calls = perf?.calls ?? 0;
        const invocations = wd.invocations > 0 ? wd.invocations : calls;
        const maxMs = Math.max(perf?.maxMs ?? 0, wd.maxDurationMs);
        const avgMs = (perf?.avgMs ?? 0) > 0 ? perf!.avgMs : wd.avgDurationMs;
        const avgDurationMs = wd.avgDurationMs > 0 ? wd.avgDurationMs : (perf?.avgMs ?? 0);
        rows.push({
          pluginId,
          invocations,
          calls,
          errors: wd.errors,
          timeouts: wd.timeouts,
          consecutiveErrors: wd.consecutiveErrors,
          circuitOpen: wd.circuitOpen,
          lastDurationMs: wd.lastDurationMs,
          maxDurationMs: maxMs,
          maxMs,
          avgDurationMs,
          avgMs,
          slowCalls: perf?.slowCalls ?? 0,
          throttled: perf?.throttled ?? false,
        });
      }
      return rows;
    };
    const disposePerfService = host.runtime.plugins.registerHostService("y7nt:perf", {
      getSnapshot: () => perfProfiler.getSnapshot({ preloadBundleBytes, settingsUiLazy }),
      getEventLoopSnapshot: buildEventLoopPayload,
      getEventLoopStats: buildEventLoopPayload,
      listPluginMetrics: buildMergedPluginMetrics,
      getAllPluginMetrics: buildMergedPluginMetrics,
      getWatchdogMetrics: buildMergedPluginMetrics,
    });
    addCleanup(disposePerfService);
  }

  const emitLogin = async (uid: string, uinOverride?: string | number): Promise<void> => {
    if (!uid || loginEmittedUids.has(uid)) return;
    loginEmittedUids.add(uid);
    if (offSessionInit) {
      const detach = offSessionInit;
      offSessionInit = undefined;
      void detach();
    }
    const sameCapturedUid =
      !capturedSessionIdentity?.uid || capturedSessionIdentity.uid === uid;
    const sameCurrentUid =
      !host.native?.api.currentAccount?.uid ||
      host.native.api.currentAccount.uid === uid;
    let resolvedUin =
      parseNumericUin(uinOverride) ||
      (sameCapturedUid ? parseNumericUin(capturedSessionIdentity?.uin) : "") ||
      (sameCurrentUid ? parseNumericUin(host.native?.api.currentAccount?.uin) : "") ||
      "";

    if (!host.native?.isEngineAttached || !host.native?.isSessionAttached) {
      try {
        const attached = host.native?.tryAttachExistingSingletons({
          sessionId: "nt_1",
          uin: resolvedUin || undefined,
          uid,
        });
        if (attached && (attached.engineAttached || attached.sessionAttached)) {
          logBoot(
            "INFO",
            `Layer 1 singleton fallback attached (engine=${attached.engineAttached}, session=${attached.sessionAttached})`,
          );
          runtimeState.refresh();
        }
      } catch (err) {
        logBoot(
          "WARN",
          `Layer 1 singleton fallback error: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (!resolvedUin && host.native?.api.session) {
      try {
        const uixSvc = host.native.api.getService("UixConvert");
        if (uixSvc && typeof uixSvc.raw.getUin === "function") {
          const uinRes = await uixSvc.call<unknown>("getUin", [[uid]]);
          let candidate: unknown;
          if (uinRes instanceof Map) {
            candidate = uinRes.get(uid);
          } else if (uinRes && typeof uinRes === "object") {
            const rec = uinRes as Record<string, unknown>;
            if (rec.uinInfo instanceof Map) {
              candidate = rec.uinInfo.get(uid);
            } else if (rec.uinInfo && typeof rec.uinInfo === "object") {
              candidate = (rec.uinInfo as Record<string, unknown>)[uid];
            } else {
              candidate = rec[uid];
            }
          }
          resolvedUin = parseNumericUin(candidate);
          if (resolvedUin) {
            capturedSessionIdentity = { uin: resolvedUin, uid };
            logBoot(
              "INFO",
              `Resolved numeric uin=${resolvedUin} for uid=${uid} via UixConvert.getUin`,
            );
          }
        }
      } catch (err) {
        logBoot(
          "WARN",
          `Failed to resolve uin via UixConvert.getUin: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    logBoot(
      "INFO",
      `Detected login session for uid=${uid}${resolvedUin ? ` uin=${resolvedUin}` : ""}`,
    );
    try {
      const activeSession = host.native?.api.session;
      if (activeSession) {
        host.native?.lifecycle.onLogin({ uin: resolvedUin, uid, session: activeSession });
      }
    } catch (err) {
      logBoot("WARN", `Layer 1 onLogin error: ${err instanceof Error ? err.message : String(err)}`);
    }
    runtimeState.refresh();
    await runtimeState.flush();
    if (daemonBridge) {
      void daemonBridge.updateIdentity({
        uin: resolvedUin || undefined,
        uid,
        services: host.native?.api.listServices(),
      });
    }
    for (const [slug, hooks] of compatHooks) {
      if (typeof hooks.onLogin !== "function") continue;
      try {
        await hooks.onLogin(uid);
      } catch (err) {
        logBoot(
          "ERROR",
          `Compat plugin "${slug}" threw in onLogin: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  };
  emitLoginRef = emitLogin;

  try {
    if (activateKernel) {
      if (host.native) {
        const offEngineInit = host.native.api.onLifecycle(
          "onWrapperEngineInit",
          () => {
            logBoot("INFO", "Layer 1 attached NodeIQQNTWrapperEngine");
            runtimeState.refresh();
          },
        );
        const offSessionCreated = host.native.api.onLifecycle(
          "onSessionCreated",
          () => {
            logBoot(
              "INFO",
              `Layer 1 attached NodeIQQNTWrapperSession (services=${host.native?.api.listServices().length ?? 0})`,
            );
            runtimeState.refresh();
          },
        );
        addCleanup(() => {
          void offEngineInit();
          void offSessionCreated();
        });
      }

      const dlopenDisposer = host.native!.installDlopenHook({
        target: options.dlopenTarget ?? process,
        onWrapperLoaded: (event) => {
          runtimeState.markWrapperLoaded();
          const rawExports = host.native?.relay.activeWrapper ?? event.exports;
          const flags = [
            describeNativePropFlags(rawExports, "NodeIQQNTWrapperEngine"),
            describeNativePropFlags(rawExports, "NodeIQQNTWrapperSession"),
            describeNativePropFlags(rawExports?.NodeIQQNTWrapperEngine, "get"),
            describeNativePropFlags(
              rawExports?.NodeIQQNTWrapperSession,
              "getNTWrapperSession",
            ),
          ].join(", ");
          logBoot(
            "INFO",
            `Layer 1 captured wrapper.node via dlopen (${event.filename}, canAssignExports=${canAssignExports(event.module)}, ${flags})`,
          );
        },
        onError: (err, file) => {
          logBoot("ERROR", `Layer 1 dlopen listener error (${file}): ${formatErrorDetail(err)}`);
        },
      });
      addCleanup(() => {
        void dlopenDisposer();
      });
    }

    let compatMod: (CompatModuleExports & { clearLocalProtocolCache?: (prefix?: string) => unknown }) | undefined;
    try {
      compatMod = loadSiblingWorkspaceModule<
        CompatModuleExports & { clearLocalProtocolCache?: (prefix?: string) => unknown }
      >(
        "@y7nt/compat-liteloader-v4",
        "../../compat-liteloader-v4/dist/index.cjs",
        reqFn,
      );
    } catch (err) {
      logBoot(
        "ERROR",
        `Failed to load @y7nt/compat-liteloader-v4: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const qqPkgPath = resourcesPath ? join(resourcesPath, "app", "package.json") : "";
    const qqPackage = qqPkgPath
      ? readSanitizedQqPackage(qqPkgPath, "0.0.0")
      : { version: "0.0.0" };
    const qqVersion = qqPackage.version;
    const liteLoaderRoot = options.liteLoaderRoot ?? host.profile.root;
    const compat = discoverCompatPlugins({
      compatMod,
      profileRoot: host.profile.root,
      pluginsDir: host.profile.plugins,
      dataDir: host.profile.data,
      liteLoaderRoot,
      qqVersion,
      qqPackage,
      logBoot,
      onRevokePermissions: (slug) => {
        permissionManager.revoke(slug);
      },
    });
    skippedPlugins = compat.loadedSkipped.skippedPlugins;
    compatPluginsRef = compat.discovery.plugins;

    let electronCacheKey: string | undefined;
    if (!rawElectron && reqFn) {
      try {
        electronCacheKey = reqFn.resolve("electron");
        const cached = reqFn.cache?.[electronCacheKey];
        rawElectron = cached
          ? (cached.exports as LauncherElectronModuleLike)
          : (reqFn("electron") as LauncherElectronModuleLike);
      } catch (err) {
        logBoot("WARN", `Electron module not available in this process: ${formatErrorDetail(err)}`);
      }
    }

    if (host.electron) {
      ipcInterceptor = createLiveIpcInterceptor(
        host.electron.ipc,
        (err, ctx) => {
          logBoot("ERROR", `IpcInterceptor error (${ctx}): ${err instanceof Error ? err.message : String(err)}`);
        },
        {
          onCallbackTiming: (pluginId, durationMs, channel) => {
            perfProfiler.recordPluginTiming(pluginId, durationMs, channel);
          },
          shouldSkipPlugin: (pluginId) => perfProfiler.shouldSkipPlugin(pluginId),
        },
      );
      const prevIpcInterceptor = (globalThis as Record<string, unknown>).IpcInterceptor;
      (globalThis as Record<string, unknown>).IpcInterceptor = ipcInterceptor;
      addCleanup(() => {
        ipcInterceptor?.dispose();
        const g = globalThis as Record<string, unknown>;
        if (prevIpcInterceptor === undefined) delete g.IpcInterceptor;
        else g.IpcInterceptor = prevIpcInterceptor;
      });

      if (activateKernel) {
        const observeOpts = {
          direction: "down" as const,
          pluginId: "y7nt-host",
          snapshotMode: "shallow" as const,
          predicate: (channel: string, args: readonly unknown[], argsStart = 0) =>
            channel.startsWith("RM_IPCFROM_") &&
            extractCmdName(args, argsStart) === "nodeIKernelSessionListener/onSessionInitComplete",
        };
        offSessionInit = host.electron.ipc.observe(
          "*",
          (packet) => {
            if (!packet.channel.startsWith("RM_IPCFROM_")) return;
            if (extractCmdName(packet.args) !== "nodeIKernelSessionListener/onSessionInitComplete") return;
            for (const arg of packet.args) {
              if (!arg || typeof arg !== "object") continue;
              const payload = (arg as { payload?: { uid?: unknown; uin?: unknown } }).payload;
              if (payload && typeof payload.uid === "string" && payload.uid.length > 0) {
                void emitLogin(payload.uid, parseNumericUin(payload.uin) || undefined);
                break;
              }
            }
          },
          observeOpts as Parameters<typeof host.electron.ipc.observe>[2],
        );
        addCleanup(() => {
          if (offSessionInit) {
            const detach = offSessionInit;
            offSessionInit = undefined;
            void detach();
          }
        });
      }
    }

    const buildVNextSettingsEntries = (
      disabledSlugs: ReadonlySet<string>,
    ): SettingsVNextPluginEntry[] => {
      const statusById = new Map(
        (host.runtime?.plugins.list() ?? []).map((s) => [s.id, s]),
      );
      const out: SettingsVNextPluginEntry[] = [];
      for (const entry of vnextById.values()) {
        const { manifest, pluginDir } = entry;
        const evalRes = permissionManager.evaluate(manifest);
        const runtimeSnap = statusById.get(manifest.id);
        const isPendingRestart = pendingRestartVNextIds.has(manifest.id);
        let thumbUrl: string | undefined;
        if (manifest.icon) {
          const candidateThumb = resolve(pluginDir, manifest.icon);
          if (
            existsSync(candidateThumb) &&
            isPathWithinRoots(candidateThumb, [pluginDir])
          ) {
            thumbUrl = pathToLocalUrl(candidateThumb);
          }
        }
        out.push({
          id: manifest.id,
          name: manifest.name,
          version: manifest.version,
          ...(manifest.description ? { description: manifest.description } : {}),
          disabled: disabledSlugs.has(manifest.id),
          pluginPath: pluginDir,
          installed: true,
          pendingRestart: isPendingRestart,
          ...(manifest.category ? { category: manifest.category } : {}),
          ...(manifest.replaces && manifest.replaces.length > 0
            ? { replaces: [...manifest.replaces] }
            : {}),
          ...(thumbUrl ? { thumb: thumbUrl } : {}),
          permissionTier: evalRes.tier,
          permissionStatus: evalRes.status,
          requestedPermissions: evalRes.required,
          grantedPermissions: evalRes.granted,
          missingPermissions: evalRes.missing,
          addedPermissions: evalRes.addedSinceGrant,
          ...(manifest.configSchema
            ? {
                configSchema: manifest.configSchema as unknown as Record<string, unknown>,
                configValues: readVNextConfigValues(host.profile.configs, manifest),
              }
            : {}),
          ...(manifest.author ? { author: manifest.author } : {}),
          ...(manifest.homepage ? { homepage: manifest.homepage } : {}),
          ...(runtimeSnap?.error ? { error: runtimeSnap.error } : {}),
        });
      }
      return out;
    };

    const buildPendingRestartV4Entries = (
      disabledSlugs: ReadonlySet<string>,
    ): PendingRestartPluginEntry[] => {
      const out: PendingRestartPluginEntry[] = [];
      for (const pending of pendingRestartV4.values()) {
        const rec = pending.record;
        const slug = rec.manifest.slug;
        const grantRec = permissionManager.getGrant(slug);
        const grantedList = grantRec ? [...grantRec.granted] : [];
        const grantedSet = new Set(grantedList);
        const requested = [...pending.rawPermissions];
        const missing = requested.filter((p) => !grantedSet.has(p));
        const tier = highestPermissionTier(requested);
        let status: SettingsPermissionStatus = "approved";
        if (tier !== "safe" && missing.length > 0) {
          status = grantedList.length > 0 ? "pending-reapproval" : "pending-approval";
        }
        const rawThumb =
          typeof rec.manifest.thumb === "string" && rec.manifest.thumb.length > 0
            ? rec.manifest.thumb
            : typeof rec.manifest.thumbnail === "string" && rec.manifest.thumbnail.length > 0
              ? rec.manifest.thumbnail
              : undefined;
        let thumbUrl: string | undefined;
        if (rawThumb) {
          const candidateThumb = resolve(rec.path.plugin, rawThumb);
          if (
            existsSync(candidateThumb) &&
            isPathWithinRoots(candidateThumb, [rec.path.plugin])
          ) {
            thumbUrl = pathToLocalUrl(candidateThumb);
          }
        }
        out.push({
          id: slug,
          slug,
          name: rec.manifest.name,
          version: rec.manifest.version,
          description: rec.manifest.description ?? "",
          type: rec.manifest.type,
          disabled: disabledSlugs.has(slug),
          incompatible: false,
          replacedByShim: false,
          virtual: false,
          pendingDelete: false,
          pluginPath: rec.path.plugin,
          pluginFormat: "v4",
          installed: true,
          pendingRestart: true,
          permissionTier: tier,
          permissionStatus: status,
          requestedPermissions: requested,
          grantedPermissions: grantedList,
          missingPermissions: missing,
          addedPermissions: [],
          ...(pending.category ? { category: pending.category } : {}),
          ...(pending.replaces && pending.replaces.length > 0
            ? { replaces: [...pending.replaces] }
            : {}),
          ...(rec.manifest.authors ? { authors: rec.manifest.authors } : {}),
          ...(rec.manifest.repository ? { repository: rec.manifest.repository } : {}),
          ...(rec.manifest.dependencies ? { dependencies: rec.manifest.dependencies } : {}),
          ...(thumbUrl ? { thumb: thumbUrl } : {}),
        });
      }
      return out;
    };

    const buildPermissionsSummary = (
      v4Plugins: readonly CompatPluginRecord[],
    ): { kernelGrantsActive: boolean; grants: SettingsPermissionGrantSummary[] } => {
      const grantsMap = permissionManager.listGrants();
      const v4NameBySlug = new Map(
        v4Plugins.map((rec) => [rec.manifest.slug, rec.manifest.name]),
      );
      const grants: SettingsPermissionGrantSummary[] = [];
      for (const [id, rec] of Object.entries(grantsMap)) {
        if (!rec.granted || rec.granted.length === 0) continue;
        const vnextName = vnextById.get(id)?.manifest.name;
        const pendingV4Name = pendingRestartV4.get(id)?.record.manifest.name;
        const name = vnextName ?? pendingV4Name ?? v4NameBySlug.get(id) ?? id;
        grants.push({
          id,
          name,
          tier: highestPermissionTier(rec.granted),
          granted: [...rec.granted],
          version: rec.grantedVersion,
        });
      }
      return { kernelGrantsActive, grants };
    };

    const collectLiveWindows = (): RendererWindowLike[] => {
      const byId = new Map<number, RendererWindowLike>();
      if (host.electron) {
        for (const win of host.electron.windows.listWindows()) {
          if (win.isDestroyed()) continue;
          byId.set(win.id, {
            id: win.id,
            isDestroyed: () => win.isDestroyed(),
            webContents: {
              id: win.id,
              isDestroyed: () => win.isDestroyed(),
              getURL: () => win.url ?? "",
              send: (channel: string, payload: unknown) => {
                win.send(channel, payload);
              },
            },
          });
        }
      }
      const rawWins = rawElectron?.BrowserWindow?.getAllWindows?.() ?? [];
      for (const win of rawWins) {
        if (!win || byId.has(win.id) || win.isDestroyed()) continue;
        byId.set(win.id, {
          id: win.id,
          isDestroyed: () => win.isDestroyed(),
          webContents: win.webContents,
        });
      }
      return [...byId.values()];
    };

    const getDisabledSlugsSafe = (): Set<string> => {
      const cfg = readJsonFile<LiteLoaderConfigFile>(compat.llConfigPath, {
        enable_plugins: true,
        disabled_plugins: [],
        deleting_plugins: {},
      });
      return new Set<string>(
        Array.isArray(cfg.disabled_plugins) ? cfg.disabled_plugins : [],
      );
    };

    const isEnablePluginsLive = (): boolean => {
      const cfg = readJsonFile<LiteLoaderConfigFile>(compat.llConfigPath, {
        enable_plugins: true,
      });
      return cfg.enable_plugins !== false;
    };

    const coordinatorInstance: HotReloadCoordinator = createHotReloadCoordinator({
      profile: host.profile,
      mode: host.mode,
      hostVersion: Y7NT_VERSION,
      platform: hostPlatform,
      isSafeMode: () => isSafeMode,
      isKernelActivated: () => activateKernel,
      vnextById,
      loadedVNextPlugins,
      pendingRestartVNextIds,
      permissionManager,
      plugins: host.runtime?.plugins,
      router: host.runtime?.router,
      getWindows: collectLiveWindows,
      getDisabledSlugs: () =>
        compatBridgeRef ? compatBridgeRef.getDisabledSlugs() : getDisabledSlugsSafe(),
      setPluginDisabled: (id, disabled, notifyDisable) =>
        compatBridgeRef
          ? compatBridgeRef.setPluginDisabled(id, disabled, notifyDisable)
          : false,
      isEnablePlugins: isEnablePluginsLive,
      isV4Plugin: (id) =>
        compatPluginsRef.some((rec) => rec.manifest.slug === id) ||
        pendingRestartV4.has(id),
      flushConfigsSync: () => {
        compatBridgeRef?.flushConfigsSync();
      },
      persistRuntimeSnapshot: () => {
        runtimeState.updateLoadedVNextPlugins(loadedVNextPlugins);
      },
      stopManagedDaemon: async () => {
        if (daemonBridge && env.Y7NT_DAEMON_STANDALONE !== "1") {
          daemonBridge.dispose();
          daemonBridge = undefined;
        }
      },
      exitApp: (code) => {
        const appExit = (rawElectron?.app as { exit?: (c: number) => void } | undefined)?.exit;
        if (typeof appExit === "function") {
          appExit(code);
        } else {
          process.exit(code);
        }
      },
      clearSafeAssetCache: (prefix) => clearSafeAssetCache(prefix),
      clearLocalProtocolCache: (prefix) => compatMod?.clearLocalProtocolCache?.(prefix),
      log: logBoot,
      queueDeferredDeletion: (id, entry) => {
        const cfg = readJsonFile<LiteLoaderConfigFile>(compat.llConfigPath, {
          enable_plugins: true,
          disabled_plugins: [],
          deleting_plugins: {},
        });
        const nextDeleting =
          cfg.deleting_plugins && typeof cfg.deleting_plugins === "object"
            ? { ...cfg.deleting_plugins }
            : {};
        nextDeleting[id] = entry;
        cfg.deleting_plugins = nextDeleting;
        atomicWriteFile(compat.llConfigPath, JSON.stringify(cfg, null, 2));
      },
      removeDisabledEntry: (id) => {
        const cfg = readJsonFile<LiteLoaderConfigFile>(compat.llConfigPath, {
          enable_plugins: true,
          disabled_plugins: [],
          deleting_plugins: {},
        });
        const nextDisabled = (Array.isArray(cfg.disabled_plugins) ? cfg.disabled_plugins : []).filter(
          (slug) => slug !== id,
        );
        cfg.disabled_plugins = nextDisabled;
        atomicWriteFile(compat.llConfigPath, JSON.stringify(cfg, null, 2));
      },
    });
    coordinator = coordinatorInstance;
    addCleanup(() => {
      coordinatorInstance.dispose();
    });

    let compatBridgeRef: ReturnType<typeof installCompatLoaderBridge> | undefined;
    getLiveDisabledSlugs = () =>
      compatBridgeRef ? compatBridgeRef.getDisabledSlugs() : getDisabledSlugsSafe();
    const compatBridge = installCompatLoaderBridge({
      profile: host.profile,
      bootLogPath,
      llConfigPath: compat.llConfigPath,
      userConfigPath,
      initialUserConfig: effectiveUserConfig,
      onUserConfigUpdated: (nextCfg) => {
        perfProfiler.setAutoThrottle(nextCfg.autoThrottleSlowPlugins);
        syncCrossVersionMigrator(nextCfg.autoMigrateOnUpdate !== false, undefined, true);
      },
      getPerfSnapshot: () =>
        perfProfiler.getSnapshot({
          preloadBundleBytes,
          settingsUiLazy,
        }),
      discoveryPlugins: compat.discovery.plugins,
      liteLoaderData: compat.liteLoaderData,
      mode: host.mode,
      qqVersion,
      extraLocalRoots: options.extraLocalRoots,
      rawElectron,
      reqFn,
      runtimeState,
      logBoot,
      getRouterToken: () => currentRouterToken,
      getMilkyStatus: () => milkyStatus,
      addCleanup,
      getVNextPlugins: () =>
        buildVNextSettingsEntries(compatBridge.getDisabledSlugs()),
      getPendingRestartV4Plugins: () =>
        buildPendingRestartV4Entries(compatBridge.getDisabledSlugs()),
      getSettingsPages: () => host.electron?.settings.listPages() ?? [],
      onDisablePlugin: async (id) => {
        const status = host.runtime?.plugins.getStatus(id);
        if (status && status.state === "active") {
          try {
            await host.runtime!.plugins.disablePlugin(id, { suspendDependents: true });
            const idx = loadedVNextPlugins.indexOf(id);
            if (idx >= 0) loadedVNextPlugins.splice(idx, 1);
            runtimeState.updateLoadedVNextPlugins(loadedVNextPlugins);
          } catch (err) {
            logBoot(
              "WARN",
              `Failed to hot-disable vNext plugin "${id}": ${formatErrorDetail(err)}`,
            );
          }
        }
      },
      onTogglePlugin: (id, enabled) => coordinatorInstance.togglePlugin(id, enabled),
      onReloadPlugin: (id) => coordinatorInstance.reloadPlugin(id, { autoReload: false }),
      onDeletePlugin: (id, opts) => coordinatorInstance.deletePlugin(id, opts),
      onRelaunchQQ: () => coordinatorInstance.relaunchQQ(),
      getRendererManifest: () => coordinatorInstance.getRendererManifest(),
      onRendererAck: (payload) => coordinatorInstance.handleRendererAck(payload),
      createMarketSwapHooks: (pluginId) => coordinatorInstance.createSwapHooks(pluginId),
      onDeleteGrant: (id) => permissionManager.deleteGrant(id),
      onPluginInstalled: registerPendingRestartPlugin,
      getPermissionsSummary: buildPermissionsSummary,
      onGrantPermissions: async (id, permissions, version) => {
        const entry = vnextById.get(id);
        const pendingV4 = pendingRestartV4.get(id);
        const isPendingRestart = pendingRestartVNextIds.has(id) || Boolean(pendingV4);
        const targetVersion =
          version ?? entry?.manifest.version ?? pendingV4?.record.manifest.version ?? "0.0.0";
        const record = permissionManager.grant(id, permissions, targetVersion);
        const grantsKernel = permissions.some(
          (p) => classifyPermissionTier(p) === "kernel",
        );
        const isV4 = Boolean(pendingV4) || (!entry && compatPluginsRef.some((r) => r.manifest.slug === id));
        const needsPreloadRestart = Boolean(
          entry?.manifest.entry.preload && !bundledVNextIds.has(id),
        );
        const canActivateMain = activateKernel || !grantsKernel;
        const requiresRestart = isV4 || !canActivateMain || needsPreloadRestart;
        let restartReason: RestartReasonCode | undefined;
        if (isV4) restartReason = "v4_compat";
        else if (!canActivateMain) restartReason = "tier2_first_activation";
        else if (needsPreloadRestart) restartReason = "preload_changed";

        let finalRequiresRestart = requiresRestart;
        let finalRestartReason = restartReason;

        if (canActivateMain && !isV4 && entry && host.runtime?.plugins) {
          const disabledSlugs = compatBridge.getDisabledSlugs();
          if (!disabledSlugs.has(id)) {
            const evalRes = permissionManager.evaluate(entry.manifest);
            if (evalRes.status === "approved") {
              if (isPendingRestart) {
                const reloadRes = await coordinatorInstance.reloadPlugin(id, {
                  autoReload: false,
                });
                if (!reloadRes.ok) {
                  const errMsg = reloadRes.error ?? `Failed to reload plugin "${id}"`;
                  logBoot(
                    "ERROR",
                    `Failed to activate pending-restart vNext plugin "${id}" after grant: ${errMsg}`,
                  );
                  return {
                    ok: false,
                    requiresRestart: true,
                    restartRequired: true,
                    restartReason: reloadRes.restartReason ?? "reload_failed",
                    error: errMsg,
                    record,
                  };
                }
                if (reloadRes.restartRequired) {
                  finalRequiresRestart = true;
                  if (!finalRestartReason) {
                    finalRestartReason = reloadRes.restartReason;
                  }
                }
                if (needsPreloadRestart) {
                  pendingRestartVNextIds.add(id);
                }
              } else {
                try {
                  await host.runtime.plugins.loadPlugin(id);
                  if (!loadedVNextPlugins.includes(id)) {
                    loadedVNextPlugins.push(id);
                  }
                  await host.runtime.plugins.restoreSuspendedDependents(id);
                  if (entry.manifest.entry.renderer) {
                    const reloadRes = await coordinatorInstance.reloadPlugin(id, {
                      autoReload: false,
                    });
                    if (!reloadRes.ok) {
                      const errMsg =
                        reloadRes.error ??
                        `Failed to reload renderer for plugin "${id}"`;
                      logBoot(
                        "ERROR",
                        `Failed to activate renderer for vNext plugin "${id}" after grant: ${errMsg}`,
                      );
                      return {
                        ok: false,
                        requiresRestart: true,
                        restartRequired: true,
                        restartReason: reloadRes.restartReason ?? "reload_failed",
                        error: errMsg,
                        record,
                      };
                    }
                    if (reloadRes.restartRequired) {
                      finalRequiresRestart = true;
                      if (!finalRestartReason) {
                        finalRestartReason = reloadRes.restartReason;
                      }
                    }
                  }
                  runtimeState.updateLoadedVNextPlugins(loadedVNextPlugins);
                } catch (err) {
                  const errMsg = formatErrorDetail(err);
                  logBoot(
                    "ERROR",
                    `Failed to activate vNext plugin "${id}" after grant: ${errMsg}`,
                  );
                  return {
                    ok: false,
                    requiresRestart: true,
                    restartRequired: true,
                    restartReason: "reload_failed",
                    error: errMsg,
                    record,
                  };
                }
              }
            }
          }
        }
        logBoot(
          "INFO",
          `Granted permissions for "${id}" (${permissions.join(", ")}, requiresRestart=${finalRequiresRestart}${finalRestartReason ? `, reason=${finalRestartReason}` : ""})`,
        );
        return {
          ok: true,
          requiresRestart: finalRequiresRestart,
          restartRequired: finalRequiresRestart,
          ...(finalRestartReason ? { restartReason: finalRestartReason } : {}),
          record,
        };
      },
      onRevokePermissions: async (id, permissions) => {
        const prior = permissionManager.getGrant(id);
        const revokedSet =
          permissions === undefined ? prior?.granted ?? [] : permissions;
        const revokedKernel = revokedSet.some(
          (p) => classifyPermissionTier(p) === "kernel",
        );
        const record = permissionManager.revoke(id, permissions);
        const requiresRestart = revokedKernel && kernelGrantsActive;
        const restartReason: RestartReasonCode | undefined = requiresRestart
          ? "tier2_first_activation"
          : undefined;
        const status = host.runtime?.plugins.getStatus(id);
        if (status && status.state === "active") {
          try {
            await host.runtime!.plugins.disablePlugin(id, { suspendDependents: true });
            const idx = loadedVNextPlugins.indexOf(id);
            if (idx >= 0) loadedVNextPlugins.splice(idx, 1);
            runtimeState.updateLoadedVNextPlugins(loadedVNextPlugins);
          } catch (err) {
            logBoot(
              "WARN",
              `Failed to deactivate plugin "${id}" on permission revoke: ${formatErrorDetail(err)}`,
            );
          }
        }
        logBoot(
          "INFO",
          `Revoked permissions for "${id}" (${permissions ? permissions.join(", ") : "ALL"}, requiresRestart=${requiresRestart})`,
        );
        return {
          ok: true,
          requiresRestart,
          restartRequired: requiresRestart,
          ...(restartReason ? { restartReason } : {}),
          record,
        };
      },
      onSetPluginConfig: async (id, key, value) => {
        const entry = vnextById.get(id);
        const schema = entry?.manifest.configSchema as
          | Record<string, unknown>
          | undefined;
        const validation = validateConfigSchemaValue(schema, key, value);
        if (!validation.ok) {
          return { ok: false, error: validation.error };
        }
        const configPath = join(host.profile.configs, id, "config.json");
        const existing = readJsonFile<Record<string, unknown>>(configPath, {});
        const base =
          existing && typeof existing === "object" && !Array.isArray(existing)
            ? { ...existing }
            : {};
        base[key] = value;
        await atomicWriteFileAsync(configPath, JSON.stringify(base, null, 2));
        host.runtime?.plugins.notifyConfigChange(id, base);
        return { ok: true, id, key, value, config: base };
      },
      getMarketBridge: resolveMarketBridge,
    });
    compatBridgeRef = compatBridge;
    liteLoaderGlobal = compatBridge.liteLoaderGlobal;

    // Register enabled & permission-approved vNext plugins' preload/renderer entries into the preload bundle.
    if (enablePluginsPreview) {
      for (const entry of discoveredVNext) {
        const { manifest, pluginDir } = entry;
        if (disabledSetPreview.has(manifest.id)) continue;
        const evalRes = permissionManager.evaluate(manifest);
        if (evalRes.status !== "approved") continue;
        coordinatorInstance.recordInitialHashes(manifest.id, manifest, pluginDir);
        let preloadSource: string | undefined;
        let preloadAbs: string | undefined;
        if (manifest.entry.preload) {
          const candidatePreload = resolve(pluginDir, manifest.entry.preload);
          if (
            existsSync(candidatePreload) &&
            isPathWithinRoots(candidatePreload, [pluginDir])
          ) {
            try {
              preloadAbs = candidatePreload;
              preloadSource = readFileSync(candidatePreload, "utf8");
            } catch (err) {
              logBoot(
                "WARN",
                `Failed to read preload for vNext plugin "${manifest.id}": ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }
        }
        let rendererUrl: string | undefined;
        if (manifest.entry.renderer) {
          const candidateRenderer = resolve(pluginDir, manifest.entry.renderer);
          if (
            existsSync(candidateRenderer) &&
            isPathWithinRoots(candidateRenderer, [pluginDir])
          ) {
            rendererUrl = pathToLocalUrl(candidateRenderer);
            if (!compat.installVueHelper) {
              try {
                const rendererText = readFileSync(candidateRenderer, "utf8");
                if (
                  rendererText.includes("__VUE__") ||
                  rendererText.includes("onVueComponentMount") ||
                  rendererText.includes("onVueComponentUnmount")
                ) {
                  compat.installVueHelper = true;
                }
              } catch {
                // Ignore renderer scan failure
              }
            }
          }
        }
        if (preloadSource !== undefined || rendererUrl !== undefined) {
          bundledVNextIds.add(manifest.id);
          if (manifest.entry.renderer) {
            coordinatorInstance.registerInitialRenderer(manifest.id, manifest, pluginDir);
          }
          let thumbUrl: string | undefined;
          if (manifest.icon) {
            const candidateThumb = resolve(pluginDir, manifest.icon);
            if (
              existsSync(candidateThumb) &&
              isPathWithinRoots(candidateThumb, [pluginDir])
            ) {
              thumbUrl = pathToLocalUrl(candidateThumb);
            }
          }
          compat.bundlePluginEntries.push({
            slug: manifest.id,
            name: manifest.name,
            thumb: thumbUrl,
            pluginPath: pluginDir,
            filename: preloadAbs,
            dirname: preloadAbs ? dirname(preloadAbs) : undefined,
            preloadSource,
            rendererUrl: manifest.entry.renderer ? undefined : rendererUrl,
          });
        }
      }
    }

    let lazyVirtualAssets:
      | Map<string, () => Promise<{ body: string; contentType: string }>>
      | undefined;
    let localVirtualAssets:
      | Map<string, { body: string | Uint8Array; contentType: string }>
      | undefined;
    if (host.electron) {
      settingsUiPath = join(host.profile.root, ".cache", "y7nt-settings-ui.js");
      const targetSettingsUiPath = settingsUiPath;
      settingsUiWritePromise = atomicWriteFileAsync(
        targetSettingsUiPath,
        serializeSettingsUiSource(),
      ).then(
        () => undefined,
        (err) => {
          logBoot("WARN", `Failed to write lazy settings UI cache: ${formatErrorDetail(err)}`);
        },
      );
      lazyVirtualAssets = new Map([
        [
          "internal/settings-ui.js",
          async () => {
            if (settingsUiWritePromise) {
              await settingsUiWritePromise;
            }
            let body: string;
            try {
              body = await readFile(targetSettingsUiPath, "utf8");
            } catch {
              body = serializeSettingsUiSource();
            }
            return {
              body,
              contentType: "application/javascript; charset=utf-8",
            };
          },
        ],
      ]);
      // Minimal valid 1x1 transparent PNG fallback for `local://root/src/common/static/default.png`
      const defaultPng = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
        "base64",
      );
      localVirtualAssets = new Map([
        [
          "root/src/common/static/default.png",
          {
            body: defaultPng,
            contentType: "image/png",
          },
        ],
      ]);

      const bundleCode = buildLivePreloadBundleCode({
        liteLoaderData: compat.liteLoaderData,
        mode: host.mode,
        y7ntVersion: Y7NT_VERSION,
        plugins: compat.bundlePluginEntries,
        installVueHelper: compat.installVueHelper,
        vueHookSource: compat.installVueHelper ? serializeVueHookSource() : undefined,
        settingsUiUrl: "y7nt://internal/settings-ui.js",
        perfBoost: effectiveUserConfig.perfBoost,
      });
      bundlePath = join(host.profile.root, ".cache", "y7nt-preload-bundle.js");
      const bundleBuf = Buffer.from(bundleCode, "utf8");
      preloadBundleBytes = bundleBuf.byteLength;
      settingsUiLazy = true;
      let skippedBundleWrite = false;
      try {
        const existingBuf = readFileSync(bundlePath);
        if (existingBuf.equals(bundleBuf)) {
          skippedBundleWrite = true;
        }
      } catch {
        // Missing or unreadable cache file: write fresh bundle below.
      }
      if (!skippedBundleWrite) {
        atomicWriteFile(bundlePath, bundleCode);
      }
      host.electron.preloads.register({
        id: FRAMEWORK_BUNDLE_PRELOAD_ID,
        type: "frame",
        filePath: bundlePath,
        ownerId: "y7nt-host",
      });
      logBoot(
        "INFO",
        `${skippedBundleWrite ? "Reused unchanged" : "Wrote"} lazy preload bundle (${bundlePath}, bytes=${preloadBundleBytes}, plugins=${compat.bundlePluginEntries.length}, vueHelper=${compat.installVueHelper}, perfBoost=${effectiveUserConfig.perfBoost})`,
      );
    }

    if (rawElectron && host.electron) {
      installElectronBridge({
        rawElectron,
        electronHost: host.electron,
        electronCacheKey,
        reqFn,
        allowedRoots: [
          host.profile.root,
          host.profile.plugins,
          host.profile.data,
          host.profile.cache,
          ...(options.extraLocalRoots ?? []),
        ],
        rootDir: liteLoaderRoot,
        profileDir: host.profile.root,
        allowMediaOutsideRoots: true,
        lazyVirtualAssets,
        localVirtualAssets,
        resolveVNextPluginDir: (pluginId) => coordinatorInstance.resolveVNextPluginDir(pluginId),
        isPluginSwapping: (pluginId) => coordinatorInstance.isSwapping(pluginId),
        perfBoost: effectiveUserConfig.perfBoost,
        rendererCssBoost: effectiveUserConfig.rendererCssBoost,
        perfProfiler,
        createLocalHandler: compatMod?.createLocalProtocolHandler,
        compatHooks,
        ipcInterceptor,
        logBoot,
        addCleanup,
      });
    }

    loadCompatMainPlugins({
      enabledCompatRecords: compat.enabledCompatRecords,
      compatHooks,
      loadedCompatPlugins,
      reqFn,
      logBoot,
    });

    // In `safe` mode without selective kernel activation, avoid attaching a permanent wildcard "*" IPC observer.
    // Only register a targeted O(1) cmdName observer when at least one loaded
    // compat plugin defines `onLogin(uid)`.
    if (isSafeMode && !kernelGrantsActive && ipcInterceptor) {
      const hasOnLoginPlugin = Array.from(compatHooks.values()).some(
        (h) => typeof h.onLogin === "function",
      );
      if (hasOnLoginPlugin) {
        const offSafeLogin = ipcInterceptor.onIpcSendEvents(
          "nodeIKernelSessionListener/onSessionInitComplete",
          (channel, ...args) => {
            if (typeof channel !== "string" || !channel.startsWith("RM_IPCFROM_")) return;
            for (const arg of args) {
              if (!arg || typeof arg !== "object") continue;
              const payload = (arg as { payload?: { uid?: unknown; uin?: unknown } }).payload;
              if (payload && typeof payload.uid === "string" && payload.uid.length > 0) {
                void emitLogin(payload.uid, parseNumericUin(payload.uin) || undefined);
                break;
              }
            }
          },
          { pluginId: "y7nt-host" },
        );
        addCleanup(() => {
          offSafeLogin();
        });
      }
    }
  } catch (err) {
    logBoot("ERROR", `Non-fatal Y7NT setup failure (continuing to chainToQQApp): ${formatErrorDetail(err)}`);
  }

  const electronForBoot =
    rawElectron ??
    resolveElectronModule(reqFn, typeof process.versions.electron === "string");
  bootstrapMode = detectBootstrapMode(electronForBoot, resourcesPath, env);
  migratorElectronRef = electronForBoot;
  if (resourcesPath) {
    ensureElectronAppPath(electronForBoot, resourcesPath, logBoot);
  }

  syncCrossVersionMigrator(
    effectiveUserConfig.autoMigrateOnUpdate !== false,
    electronForBoot,
    false,
  );

  chainToQQApp(qqAppEntryPath, reqFn, shouldChain, logBoot);

  let disposed = false;
  const ready: Promise<LiveLauncherReadyState | undefined> = (async () => {
    try {
      if (settingsUiWritePromise) {
        await settingsUiWritePromise;
      }
      if (disposed) return undefined;
      const startResult = await host.start();
      if (disposed) {
        await host.dispose();
        return undefined;
      }
      currentRouterToken = startResult.router?.token || undefined;

      let daemonModeActive = false;
      if (activateKernel && env.Y7NT_DAEMON === "1") {
        const bridge = createDaemonBridge({
          profileRoot: host.profile.root,
          mode: host.mode,
          native: host.native?.api,
          electron: host.electron,
          onLog: (lvl, msg) => logBoot(lvl, `[daemon-bridge] ${msg}`),
        });
        const connRes = await bridge.connect();
        if (connRes.connected) {
          daemonBridge = bridge;
          daemonModeActive = true;
          addCleanup(() => {
            bridge.dispose();
          });
          logBoot("INFO", `Split-process daemon mode active via ${connRes.pipePath ?? "pipe"}`);
        } else {
          bridge.dispose();
          logBoot(
            "WARN",
            `Y7NT_DAEMON=1 requested but daemon unreachable (${connRes.fallbackReason ?? "unknown"}); falling back to in-process mode`,
          );
        }
      }

      // Discover & load enabled vNext plugins (PermissionManager gates Tier 1/2 automatically).
      if (host.runtime && discoveredVNext.length > 0) {
        host.runtime.plugins.discover();
        for (const entry of discoveredVNext) {
          const id = entry.manifest.id;
          if (!enablePluginsPreview || disabledSetPreview.has(id)) {
            await host.runtime.plugins.disablePlugin(id, { suspendDependents: false });
          }
        }
        if (enablePluginsPreview) {
          const loadRes = await host.runtime.plugins.loadAll();
          for (const id of loadRes.loaded) {
            const snap = host.runtime.plugins.getStatus(id);
            if (snap?.state === "active") {
              loadedVNextPlugins.push(id);
            }
          }
          for (const entry of discoveredVNext) {
            const snap = host.runtime.plugins.getStatus(entry.manifest.id);
            if (snap?.state === "pending-approval" || snap?.state === "pending-reapproval") {
              logBoot(
                "INFO",
                `vNext plugin "${entry.manifest.id}" skipped (${snap.state}); awaiting user permission approval`,
              );
            }
          }
          for (const id of loadRes.failed) {
            const snap = host.runtime.plugins.getStatus(id);
            logBoot(
              "ERROR",
              `Failed to load vNext plugin "${id}": ${snap?.error ?? "unknown error"}`,
            );
          }
        }
      }

      if (!disposed && !daemonModeActive && host.mode === "gui") {
        try {
          const marketSvc = resolveMarketBridge() as
            | (MarketIpcBridge & {
                scheduleDailyCheck?: (options?: MarketScheduleOptions) => (() => void) | void;
              })
            | undefined;
          if (typeof marketSvc?.scheduleDailyCheck === "function") {
            const disposeDailyCheck = marketSvc.scheduleDailyCheck({
              initialDelayMs: 15_000,
              onError: (err) =>
                logBoot(
                  "WARN",
                  `Market daily update check failed: ${formatErrorDetail(err)}`,
                ),
            });
            if (typeof disposeDailyCheck === "function") {
              addCleanup(disposeDailyCheck);
            }
          }
        } catch (err) {
          logBoot(
            "WARN",
            `Failed to schedule market daily update check: ${formatErrorDetail(err)}`,
          );
        }
      }

      // Strictly opt-in HMR WebSocket bridge: OFF in default safe GUI mode (0 TCP ports).
      if (env.Y7NT_HMR === "1" && host.runtime && coordinator) {
        const activeCoordinator = coordinator;
        const hmrPort =
          env.Y7NT_HMR_PORT && Number.isFinite(Number(env.Y7NT_HMR_PORT))
            ? Number(env.Y7NT_HMR_PORT)
            : 0;
        const bridge = new HmrBridge({
          host: "127.0.0.1",
          port: hmrPort,
          token: env.Y7NT_HMR_TOKEN || undefined,
          controller: {
            list: () => host.runtime!.plugins.list(),
            getStatus: (id) => host.runtime!.plugins.getStatus(id),
            reloadPlugin: (id) => activeCoordinator.reloadPlugin(id, { autoReload: true }),
          },
        });
        hmrInfo = await bridge.start();
        addCleanup(() => {
          void bridge.stop();
        });
        logBoot("INFO", `Opt-in HMR bridge listening at ${hmrInfo.url}`);
      }

      const milkyLoaded =
        !isSafeMode && !daemonModeActive && options.enableMilky !== false && host.runtime
          ? await mountMilkyPlugin({
              runtime: host.runtime,
              router: startResult.router,
              reqFn,
              status: milkyStatus,
              logBoot,
            })
          : false;

      const lastSync = crossVersionMigrator?.getLastResult();
      const currentVer = lastSync?.curVersion ?? host.versionsConfig?.curVersion;
      const runtimeSnapshot = runtimeState.writeSnapshot({
        pid: process.pid,
        startedAt,
        mode: host.mode,
        securityProfile,
        preloadBundleBytes,
        settingsUiLazy,
        profile: host.profile.root,
        router: {
          url: startResult.router?.url ?? "",
          port: startResult.router?.port ?? 0,
          token: startResult.router?.token ?? "",
        },
        ...(hmrInfo ? { hmr: { url: hmrInfo.url, port: hmrInfo.port } } : {}),
        loadedCompatPlugins: [...loadedCompatPlugins],
        loadedVNextPlugins: [...loadedVNextPlugins],
        skippedPlugins: [...skippedPlugins],
        kernelGrantsActive,
        bootstrapMode,
        crossVersion: {
          enabled: Boolean(crossVersionMigrator),
          ...(currentVer ? { currentVersion: currentVer } : {}),
          migratedVersions: lastSync ? [...lastSync.migrated] : [],
          ...(lastSync?.lastSyncAt ? { lastSyncAt: lastSync.lastSyncAt } : {}),
        },
        ...(host.versionsConfig
          ? { versionsConfigSnapshot: host.versionsConfig }
          : prevVersionsConfig
            ? { versionsConfigSnapshot: prevVersionsConfig }
            : {}),
      });
      logBoot(
        "INFO",
        `Y7NT ready (securityProfile=${securityProfile}, routerPort=${runtimeSnapshot.router.port}, compat=${loadedCompatPlugins.length}, vnext=${loadedVNextPlugins.length}, kernelGrantsActive=${kernelGrantsActive}, skipped=${skippedPlugins.length}, wrapperLoaded=${runtimeSnapshot.wrapperLoaded}, engineAttached=${runtimeSnapshot.engineAttached}, sessionAttached=${runtimeSnapshot.sessionAttached}, wrapperHooked=${runtimeSnapshot.wrapperHooked})`,
      );

      return { router: startResult.router, milkyLoaded, runtimePath, runtime: runtimeSnapshot };
    } catch (err) {
      logBoot("ERROR", `Y7NT async startup failed: ${formatErrorDetail(err)}`);
      return undefined;
    }
  })();

  return {
    activated: true,
    guard: host.guard,
    profile: host.profile,
    securityProfile,
    bundlePath,
    settingsUiPath,
    preloadBundleBytes,
    bootLogPath,
    runtimePath,
    loadedCompatPlugins,
    loadedVNextPlugins,
    skippedPlugins,
    kernelGrantsActive,
    wrapperLoaded: () => runtimeState.getFlags().wrapperLoaded,
    engineAttached: () => runtimeState.getFlags().engineAttached,
    sessionAttached: () => runtimeState.getFlags().sessionAttached,
    wrapperHooked: () => runtimeState.getFlags().wrapperHooked,
    host,
    liteLoader: liteLoaderGlobal,
    ipcInterceptor,
    perfProfiler,
    ready,
    emitLogin,
    async dispose() {
      if (disposed) return;
      disposed = true;
      await ready.catch(() => undefined);
      loginEmittedUids.clear();
      compatHooks.clear();
      while (cleanupCallbacks.length > 0) {
        try {
          cleanupCallbacks.pop()?.();
        } catch {
          // Ignore teardown error
        }
      }
      await host.dispose();
      await runtimeState.flush();
      runtimeState.flushSync();
      delete (globalThis as Record<symbol, unknown>)[AUTO_BOOT_SYMBOL];
      logBoot("INFO", "Y7NT live launcher disposed cleanly");
      logBoot.dispose?.();
    },
  };
}

const _global = globalThis as Record<symbol, unknown>;
if (
  !_global[TESTING_SYMBOL] &&
  !process.env.Y7NT_LAUNCHER_LIBRARY_MODE &&
  Boolean((process as NodeJS.Process & { resourcesPath?: string }).resourcesPath) &&
  typeof process.versions.electron === "string" &&
  !_global[AUTO_BOOT_SYMBOL]
) {
  _global[AUTO_BOOT_SYMBOL] = true;
  try {
    startLiveLauncher();
  } catch (err) {
    try {
      const profileRoot = process.env.Y7NT_PROFILE || join(process.cwd(), ".y7nt");
      const emergencyLog = join(profileRoot, "logs", "y7nt-boot.log");
      mkdirSync(dirname(emergencyLog), { recursive: true });
      appendFileSync(
        emergencyLog,
        `${new Date().toISOString()} [ERROR] Fatal auto-boot failure: ${formatErrorDetail(err)}\n`,
        "utf8",
      );
    } catch {
      // Ignore emergency log failure
    }
    throw err;
  }
}

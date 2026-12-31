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

import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { RuntimeMode } from "@y7nt/sdk";

import {
  FRAMEWORK_BUNDLE_PRELOAD_ID,
  canAssignExports,
  createDaemonBridge,
  createPerfProfiler,
  createY7NTHost,
  resolveProfile,
  serializeSettingsUiSource,
  shouldActivateHost,
  type DaemonBridge,
  type DlopenBinding,
  type PerfProfiler,
  type ProcessGuardInput,
  type ProcessGuardResult,
  type ResolvedProfile,
  type Y7NTHost,
  type Y7NTHostOptions,
} from "./index";
import { serializeVueHookSource } from "./electron/vue-hook";
import {
  createLiveIpcInterceptor,
  extractCmdName,
  type LiveIpcInterceptor,
} from "./launcher/compat-ipc";
import {
  discoverCompatPlugins,
  installCompatLoaderBridge,
  loadCompatMainPlugins,
  readSanitizedQqPackage,
  type CompatModuleExports,
  type CompatPluginHooks,
} from "./launcher/compat-loader";
import {
  installElectronBridge,
  type LauncherElectronModuleLike,
} from "./launcher/electron-bridge";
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
  resolveSecurityProfile,
  type MilkyMountStatus,
  type NativeFlagSource,
  type RuntimeMetadataSnapshot,
  type Y7NTSecurityProfile,
  type Y7NTUserConfig,
} from "./launcher/runtime-state";

export { Y7NT_VERSION, buildLivePreloadBundleCode };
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
  readonly skippedPlugins: string[];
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

  const host = createY7NTHost({
    process: guardInput,
    env,
    profileOverride: options.profileOverride,
    mode: options.mode,
    installDlopenHook: false,
    autoLoadPlugins: false,
    native: nativeOptions as Y7NTHostOptions["native"],
    electron: { ipc: { auditPassThrough: false } },
    runtime: {
      startRouter: !isSafeMode,
      router: { host: "127.0.0.1", port: requestedPort },
    },
  });

  if (!host.activated) {
    chainToQQApp(qqAppEntryPath, reqFn, shouldChain);
    return {
      activated: false,
      guard: host.guard,
      profile: host.profile,
      loadedCompatPlugins: [],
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

  const runtimeState = createRuntimeStateController({
    runtimePath,
    getNative: () => host.native as NativeFlagSource | undefined,
    log: logBoot,
  });
  runtimeStateRef = runtimeState;

  logBoot(
    "INFO",
    `Y7NT live launcher starting (v${Y7NT_VERSION}, mode=${host.mode}, securityProfile=${securityProfile}, profile=${host.profile.root}, pid=${process.pid})`,
  );
  if (isSafeMode) {
    logBoot(
      "INFO",
      "Security profile: safe (zero wrapper.node hook, zero local TCP port, zero protocol touch)",
    );
  }

  const milkyStatus: MilkyMountStatus = { loaded: false, version: "1.3.0", actionsCount: 0 };
  const loadedCompatPlugins: string[] = [];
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

  const perfProfiler = createPerfProfiler({
    autoThrottleSlowPlugins: effectiveUserConfig.autoThrottleSlowPlugins,
  });
  addCleanup(() => {
    perfProfiler.dispose();
  });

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
    if (!isSafeMode) {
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

    let compatMod: CompatModuleExports | undefined;
    try {
      compatMod = loadSiblingWorkspaceModule<CompatModuleExports>(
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
    });
    skippedPlugins = compat.loadedSkipped.skippedPlugins;

    let rawElectron: LauncherElectronModuleLike | undefined = options.electronModule;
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

      if (!isSafeMode) {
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

    const compatBridge = installCompatLoaderBridge({
      profile: host.profile,
      bootLogPath,
      llConfigPath: compat.llConfigPath,
      userConfigPath,
      initialUserConfig: effectiveUserConfig,
      onUserConfigUpdated: (nextCfg) => {
        perfProfiler.setAutoThrottle(nextCfg.autoThrottleSlowPlugins);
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
      getRouterToken: () => currentRouterToken,
      getMilkyStatus: () => milkyStatus,
      addCleanup,
    });
    liteLoaderGlobal = compatBridge.liteLoaderGlobal;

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
      ).catch((err) => {
        logBoot("WARN", `Failed to write lazy settings UI cache: ${formatErrorDetail(err)}`);
      });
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

    // In `safe` mode, avoid attaching a permanent wildcard `"*"` IPC observer.
    // Only register a targeted O(1) cmdName observer when at least one loaded
    // compat plugin defines `onLogin(uid)`.
    if (isSafeMode && ipcInterceptor) {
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
      if (!isSafeMode && env.Y7NT_DAEMON === "1") {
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
        loadedCompatPlugins: [...loadedCompatPlugins],
        skippedPlugins: [...skippedPlugins],
      });
      logBoot(
        "INFO",
        `Y7NT ready (securityProfile=${securityProfile}, routerPort=${runtimeSnapshot.router.port}, compat=${loadedCompatPlugins.length}, skipped=${skippedPlugins.length}, wrapperLoaded=${runtimeSnapshot.wrapperLoaded}, engineAttached=${runtimeSnapshot.engineAttached}, sessionAttached=${runtimeSnapshot.sessionAttached}, wrapperHooked=${runtimeSnapshot.wrapperHooked})`,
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
    skippedPlugins,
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

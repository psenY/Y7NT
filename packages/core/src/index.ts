/**
 * `@y7nt/core` unified entrypoint.
 *
 * Re-exports Layers 0–3 cleanly and provides `createY7NTHost(options)` to
 * orchestrate process guarding, profile resolution, native kernel hooking,
 * Electron 40+ arbitration (GUI mode only), plugin lifecycle, router, watchdog,
 * and HMR bridge with deterministic LIFO teardown.
 */

import type { PluginPlatform, RuntimeMode } from "@y7nt/sdk";

import {
  AppLauncherBootstrapAdapter,
  readVersionsConfig,
  resolveProfile,
  shouldActivateHost,
  type BootstrapAdapter,
  type BootstrapStatus,
  type ProcessGuardInput,
  type ProcessGuardResult,
  type ResolvedProfile,
  type VersionsConfigSnapshot,
} from "./boot/index";

import {
  createNativeKernelHost,
  type NativeKernelHost,
  type NativeKernelHostOptions,
} from "./native/index";

import {
  createElectronHost,
  type ElectronHostInstance,
  type ElectronHostOptions,
} from "./electron/index";

import {
  createRuntimeHost,
  FiberScope,
  type RuntimeHost,
  type RuntimeHostOptions,
} from "./runtime/index";

export * from "./boot/index";
export * from "./native/index";
export * from "./electron/index";
export * from "./runtime/index";
export * from "./bridge/index";
export { Y7NT_VERSION } from "./launcher/runtime-state";
export type {
  Y7NTSecurityProfile,
  Y7NTUserConfig,
} from "./launcher/runtime-state";

export interface Y7NTHostOptions {
  /** Process guard inputs (defaults to current Node/Electron process). */
  process?: Partial<ProcessGuardInput>;
  /** Explicit profile directory override. */
  profileOverride?: string;
  /** Explicit runtime mode override ("gui" | "headless"). */
  mode?: RuntimeMode;
  /** Environment variables map for profile/mode resolution. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Optional QQNT `versions/config.json` path for read-only inspection. */
  versionsConfigPath?: string;
  /** Optional QQNT `resources/app` path for read-only bootstrap inspection. */
  appResourcesDir?: string;
  /** Layer 1 native kernel host options. */
  native?: Omit<NativeKernelHostOptions, "profileDir" | "accountsDir">;
  /** Whether `start()` installs the `process.dlopen` hook (default: true). */
  installDlopenHook?: boolean;
  /** Layer 2 Electron host options (skipped entirely when `mode === "headless"`). */
  electron?: ElectronHostOptions;
  /** Layer 3 runtime host options. */
  runtime?: Omit<
    RuntimeHostOptions,
    "profile" | "profileOverride" | "mode" | "electron" | "native"
  >;
  /** Host semver version used during plugin manifest engine checks. */
  hostVersion?: string;
  /** Electron semver version used during plugin manifest engine checks. */
  electronVersion?: string;
  /** Platform override for manifest compatibility checks. */
  platform?: PluginPlatform;
  /** Automatically discover and activate plugins from profile on `start()` (default: true). */
  autoLoadPlugins?: boolean;
}

export interface Y7NTHostStartResult {
  activated: boolean;
  mode: RuntimeMode;
  router?: { host: string; port: number; url: string; token: string };
  hmr?: { host: string; port: number; url: string; token: string };
  loadedPlugins: string[];
  failedPlugins: string[];
}

export interface Y7NTHost {
  /** False when Layer 0 process guard skipped this process (e.g. QQEX / subprocess). */
  readonly activated: boolean;
  readonly guard: ProcessGuardResult;
  readonly mode: RuntimeMode;
  readonly profile: ResolvedProfile;
  readonly bootstrap: BootstrapAdapter;
  readonly bootstrapStatus?: BootstrapStatus;
  readonly versionsConfig?: VersionsConfigSnapshot;
  readonly native?: NativeKernelHost;
  /** Present only when activated AND running in "gui" mode. */
  readonly electron?: ElectronHostInstance;
  readonly runtime?: RuntimeHost;
  start(): Promise<Y7NTHostStartResult>;
  dispose(): Promise<void>;
}

export function createY7NTHost(options: Y7NTHostOptions = {}): Y7NTHost {
  const env = options.env ?? process.env;
  const procType =
    options.process?.processType ??
    (process as NodeJS.Process & { type?: string }).type;

  const guard = shouldActivateHost({
    execPath: options.process?.execPath ?? process.execPath,
    argv: options.process?.argv ?? process.argv,
    processType: procType,
    env,
  });

  const mode: RuntimeMode = options.mode ?? guard.mode;
  const profile = resolveProfile({
    env,
    overrideRoot: options.profileOverride,
  });

  const bootstrap = new AppLauncherBootstrapAdapter();
  const bootstrapStatus = options.appResourcesDir
    ? bootstrap.inspect({ appResourcesDir: options.appResourcesDir })
    : undefined;

  let versionsConfig: VersionsConfigSnapshot | undefined;
  if (options.versionsConfigPath) {
    try {
      versionsConfig = readVersionsConfig(options.versionsConfigPath);
    } catch {
      versionsConfig = undefined;
    }
  }

  // Inert no-op handle when Layer 0 rejects this process (QQEX.exe, --loadapp=exApp*, subprocess).
  if (!guard.activate) {
    return {
      activated: false,
      guard,
      mode,
      profile,
      bootstrap,
      bootstrapStatus,
      versionsConfig,
      async start() {
        return {
          activated: false,
          mode,
          loadedPlugins: [],
          failedPlugins: [],
        };
      },
      async dispose() {
        // Nothing installed; strict no-op.
      },
    };
  }

  const scope = new FiberScope({ name: "y7nt-host" });

  // Layer 1: Native kernel host (`wrapper.node` dlopen hook, relay, multicast hub, isolate).
  const native = createNativeKernelHost({
    ...options.native,
    profileDir: profile.root,
    accountsDir: profile.accounts,
  });
  scope.effect(() => {
    native.dispose();
  });

  // Layer 2: Electron 40+ arbitration (strictly skipped in headless mode).
  const electron =
    mode === "gui" ? createElectronHost(options.electron) : undefined;
  if (electron) {
    scope.effect(() => {
      electron.dispose();
    });
  }

  // Layer 3: Plugin runtime, router, watchdog, logs, HMR bridge.
  const runtime = createRuntimeHost({
    ...options.runtime,
    profile,
    mode,
    hostVersion: options.hostVersion,
    electronVersion: options.electronVersion,
    platform: options.platform,
    electron,
    native: native.api,
  });
  scope.effect(async () => {
    await runtime.stop();
  });

  // Propagate native logout events into Layer 3 account isolate teardown.
  const offLogout = native.api.onLifecycle("onLogout", (identity) => {
    if (identity.uin) {
      runtime.plugins.onAccountLogout(identity.uin);
    }
  });
  scope.effect(offLogout);

  const shouldInstallDlopen = options.installDlopenHook !== false;
  const shouldAutoLoadPlugins = options.autoLoadPlugins !== false;
  let started = false;
  let startResult: Y7NTHostStartResult | undefined;

  return {
    activated: true,
    guard,
    mode,
    profile,
    bootstrap,
    bootstrapStatus,
    versionsConfig,
    native,
    electron,
    runtime,
    async start() {
      if (started && startResult) return startResult;
      started = true;

      if (shouldInstallDlopen) {
        const offDlopen = native.installDlopenHook();
        scope.effect(offDlopen);
      }

      const startedServers = await runtime.start();
      let loadedPlugins: string[] = [];
      let failedPlugins: string[] = [];

      if (shouldAutoLoadPlugins) {
        runtime.plugins.discover();
        const loadRes = await runtime.plugins.loadAll();
        loadedPlugins = loadRes.loaded;
        failedPlugins = loadRes.failed;
      }

      startResult = {
        activated: true,
        mode,
        router: startedServers.router,
        ...(startedServers.hmr ? { hmr: startedServers.hmr } : {}),
        loadedPlugins,
        failedPlugins,
      };
      return startResult;
    },
    async dispose() {
      await scope.dispose();
    },
  };
}

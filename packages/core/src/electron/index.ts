/**
 * Electron 40+ Host layer barrel export & `createElectronHost` factory.
 */

import type { ElectronHostApi } from "@y7nt/sdk";
import {
  createUnifiedPreloadRegistry,
  type ExtendedUnifiedPreloadRegistry,
  type PreloadRegistryLogger,
} from "./preload-registry";
import {
  createSchemeRegistry,
  type SchemeRegistry,
  type SchemeRegistryLogger,
} from "./scheme-registry";
import {
  createIpcBus,
  type ExtendedIpcBus,
  type IpcBusLogger,
  type IpcBusOptions,
} from "./ipc-bus";
import {
  createWindowTracker,
  type WindowTracker,
} from "./window-tracker";
import {
  createSettingsRegistry,
  type SettingsRegistry,
} from "./settings-registry";

export {
  FRAMEWORK_BUNDLE_PRELOAD_ID,
  FRAMEWORK_PRELOAD_PREFIX,
  DEFAULT_SESSION_PARTITION,
  normalizePreloadPath,
  createSyntheticPreloadId,
  isFrameworkPreloadId,
  isSessionHooked,
  getCachedElectronProxy,
  getCachedWindowProxy,
  createUnifiedPreloadRegistry,
  type Electron40PreloadScriptLike,
  type Electron40SessionLike,
  type PreloadRegistryLogger,
  type UnifiedPreloadRegistryOptions,
  type ExtendedUnifiedPreloadRegistry,
} from "./preload-registry";

export {
  PRELOAD_GUARD_SYMBOL_KEY,
  DEFAULT_PRELOAD_BUNDLE_FILENAME,
  auditPreloadSource,
  buildPreloadBundleCode,
  writePreloadBundle,
  type PreloadBundleEntryInput,
  type PreloadBundleMetadata,
  type BuildPreloadBundleOptions,
  type WritePreloadBundleOptions,
  type PreloadBundleResult,
  type PreloadSourceAuditFinding,
} from "./preload-bundler";

export {
  createSchemeRegistry,
  resolveSafeAssetPath,
  createSafeAssetHandler,
  type ElectronProtocolLike,
  type ElectronAppReadyLike,
  type SchemeRegistryLogger,
  type SchemeRegistryOptions,
  type SchemeRegistry,
  type SafeAssetResolution,
  type SafeAssetHandlerOptions,
} from "./scheme-registry";

export {
  classifyIpcChannel,
  inferIpcDirection,
  getEmitterListeners,
  createIpcBus,
  type IpcChannelFamily,
  type IpcAsyncContext,
  type IpcAuditRecord,
  type IpcWebContentsLike,
  type IpcSessionLike,
  type IpcBusLogger,
  type IpcBusOptions,
  type ExtendedIpcBus,
} from "./ipc-bus";

export {
  classifyDetailedWindowRole,
  mapDetailedRoleToSdkRole,
  classifyWindowRole,
  createWindowTracker,
  type DetailedWindowRole,
  type ExtendedTrackedWindow,
  type WebContentsLike,
  type BrowserWindowLike,
  type ElectronAppWindowEventsLike,
  type WindowTracker,
} from "./window-tracker";

export {
  findNearestHtmlElement,
  createVueMountRegistry,
  observeMutations,
  getCombinedRoute,
  matchesRoute,
  watchRoute,
  mountIdempotent,
  serializeRendererToolkitSource,
  type VueHostElementLike,
  type VueMountRecord,
  type VueMountRegistry,
  type MutationObserverLike,
  type ObserveMutationsOptions,
  type RouteLocationLike,
  type RouteEventTargetLike,
  type RouteWatcherOptions,
  type IdempotentContainerLike,
  type IdempotentElementLike,
} from "./renderer-toolkit";

export {
  resolvePathForFile,
  validateSettingsFieldValue,
  createSettingsRegistry,
  type SettingsViewSlot,
  type WebUtilsLike,
  type FieldValidationResult,
  type SettingsRegistry,
} from "./settings-registry";

export {
  Y7NT_UI_VERSION,
  SETTING_ELEMENT_TAGS,
  serializeSettingsUiSource,
  type SettingElementTag,
} from "./settings-ui";

export {
  serializeVueHookSource,
} from "./vue-hook";

export interface ElectronHostOptions {
  logger?: PreloadRegistryLogger & SchemeRegistryLogger & IpcBusLogger;
  ipc?: Omit<IpcBusOptions, "logger">;
  caseInsensitivePaths?: boolean;
}

export interface ElectronHostInstance extends ElectronHostApi {
  readonly preloads: ExtendedUnifiedPreloadRegistry;
  readonly ipc: ExtendedIpcBus;
  readonly schemes: SchemeRegistry;
  readonly windows: WindowTracker;
  readonly settings: SettingsRegistry;
  dispose(): void;
}

export function createElectronHost(
  options?: ElectronHostOptions,
): ElectronHostInstance {
  const preloads = createUnifiedPreloadRegistry({ logger: options?.logger });
  const schemes = createSchemeRegistry({
    logger: options?.logger,
    caseInsensitivePaths: options?.caseInsensitivePaths,
  });
  const ipc = createIpcBus({ ...options?.ipc, logger: options?.logger });
  const windows = createWindowTracker();
  const settings = createSettingsRegistry();

  return {
    preloads,
    ipc,
    schemes,
    windows,
    settings,
    registerScheme: (definition) => schemes.registerScheme(definition),
    listSchemes: () => schemes.listSchemes(),
    listWindows: () => windows.listWindows(),
    getWindowsByRole: (role) => windows.getWindowsByRole(role),
    onWindowCreated: (handler) => windows.onWindowCreated(handler),
    onWindowDestroyed: (handler) => windows.onWindowDestroyed(handler),
    registerSettingsPage: (page) => settings.registerPage(page),
    dispose() {
      preloads.dispose();
      ipc.dispose();
      windows.dispose();
      settings.dispose();
    },
  };
}

/**
 * @y7nt/plugin-market
 *
 * Dual-source plugin market (official Y7NT + LiteLoaderQQNT v4 community),
 * mirror prefix rewriter, ETag/TTL disk cache, daily silent official updater,
 * and safe pure-Node ZIP installer.
 */

import type { ManifestVNext, PluginContext } from "@y7nt/sdk";
import {
  DEFAULT_DOWNLOAD_TIMEOUT_MS,
  MAX_REDIRECTS,
  MAX_UNCOMPRESSED_BYTES,
  MAX_UNWRAP_LEVELS,
  MAX_ZIP_BYTES,
  MAX_ZIP_ENTRIES,
  PLUGIN_ID_RE,
  assertValidPluginId,
  computeSha256Hex,
  downloadZipBuffer,
  extractZipSafely,
  installPluginPackage,
  isValidPluginId,
  verifySha256,
  type DownloadZipOptions,
  type ExtractZipOptions,
  type ExtractZipResult,
  type InstallPluginPackageOptions,
} from "./installer";
import {
  DEFAULT_CACHE_TTL_MS,
  DEFAULT_COMMUNITY_REGISTRY_URL,
  DEFAULT_FETCH_TIMEOUT_MS,
  DEFAULT_OFFICIAL_REGISTRY_URL,
  MARKET_CACHE_FILENAME,
  MAX_REGISTRY_REDIRECTS,
  applyMirrorPrefix,
  atomicWriteJson,
  checkReplacesConflicts,
  fetchDualRegistry,
  fetchRegistrySource,
  filterRegistryEntries,
  getCacheFilePath,
  isLoopbackHostname,
  mergeRegistryEntries,
  normalizeRegistryEntry,
  parseRegistryPayload,
  readJsonFile,
  validateHttpUrl,
  type FetchDualRegistryOptions,
  type FetchRegistrySourceOptions,
} from "./registry";
import {
  DAILY_CHECK_INTERVAL_MS,
  MARKET_CONFIG_FILENAME,
  compareSemver,
  computeOfficialUpdates,
  createMarketUpdater,
  diffPermissions,
  getDefaultMarketSettings,
  getStateFilePath,
  readMarketState,
  writeMarketState,
  type CheckUpdatesOptions,
  type MarketUpdater,
  type MarketUpdaterOptions,
  type ScheduleDailyCheckOptions,
} from "./updater";
import type {
  InstalledPluginInfo,
  MarketCheckUpdatesResult,
  MarketInstallResult,
  MarketListFilter,
  MarketListResult,
  MarketRegistryEntry,
  MarketSettings,
  MarketUpdateInfo,
  ReplacesConflict,
} from "./types";

export * from "./types";

export {
  DEFAULT_OFFICIAL_REGISTRY_URL,
  DEFAULT_COMMUNITY_REGISTRY_URL,
  DEFAULT_CACHE_TTL_MS,
  DEFAULT_FETCH_TIMEOUT_MS,
  MAX_REGISTRY_REDIRECTS,
  MARKET_CACHE_FILENAME,
  applyMirrorPrefix,
  atomicWriteJson,
  checkReplacesConflicts,
  fetchDualRegistry,
  fetchRegistrySource,
  filterRegistryEntries,
  getCacheFilePath,
  isLoopbackHostname,
  mergeRegistryEntries,
  normalizeRegistryEntry,
  parseRegistryPayload,
  readJsonFile,
  validateHttpUrl,
  DAILY_CHECK_INTERVAL_MS,
  MARKET_CONFIG_FILENAME,
  compareSemver,
  computeOfficialUpdates,
  createMarketUpdater,
  diffPermissions,
  getDefaultMarketSettings,
  getStateFilePath,
  readMarketState,
  writeMarketState,
  PLUGIN_ID_RE,
  MAX_ZIP_BYTES,
  MAX_ZIP_ENTRIES,
  MAX_UNCOMPRESSED_BYTES,
  MAX_REDIRECTS,
  DEFAULT_DOWNLOAD_TIMEOUT_MS,
  MAX_UNWRAP_LEVELS,
  isValidPluginId,
  assertValidPluginId,
  computeSha256Hex,
  verifySha256,
  downloadZipBuffer,
  extractZipSafely,
  installPluginPackage,
};

export type {
  FetchRegistrySourceOptions,
  FetchDualRegistryOptions,
  MarketUpdaterOptions,
  CheckUpdatesOptions,
  ScheduleDailyCheckOptions,
  MarketUpdater,
  DownloadZipOptions,
  ExtractZipOptions,
  ExtractZipResult,
  InstallPluginPackageOptions,
};

export interface MarketServiceOptions {
  profileDir: string;
  getInstalledPlugins?: () => InstalledPluginInfo[] | Promise<InstalledPluginInfo[]>;
  timeoutMs?: number;
  downloadTimeoutMs?: number;
  allowInsecureHttp?: boolean;
  now?: () => number;
  fetchImpl?: typeof fetch;
}

export interface MarketInstallOptions {
  installedPlugins?: InstalledPluginInfo[];
  allowReplaceConflicts?: boolean;
  mirrorPrefix?: string;
  maxZipBytes?: number;
  maxEntries?: number;
  maxUncompressedBytes?: number;
  maxUnwrapLevels?: number;
  onBeforeSwap?: InstallPluginPackageOptions["onBeforeSwap"];
  onAfterSwap?: InstallPluginPackageOptions["onAfterSwap"];
}

export interface MarketService {
  list(filter?: MarketListFilter): Promise<MarketListResult>;
  refresh(filter?: Omit<MarketListFilter, "force">): Promise<MarketListResult>;
  install(
    entryOrId: string | MarketRegistryEntry,
    options?: MarketInstallOptions,
  ): Promise<MarketInstallResult>;
  checkUpdates(options?: CheckUpdatesOptions): Promise<MarketCheckUpdatesResult>;
  scheduleDailyCheck(options?: ScheduleDailyCheckOptions): () => void;
  getSettings(): MarketSettings;
  setSettings(patch: Partial<MarketSettings>): MarketSettings;
  getCachedUpdates(): MarketUpdateInfo[];
  checkReplacesConflicts(
    entry: Pick<MarketRegistryEntry, "id" | "name" | "replaces">,
    installedPlugins?: InstalledPluginInfo[],
  ): Promise<ReplacesConflict[]>;
}

/**
 * Creates a unified plugin market service backed by `<profileDir>/cache` and
 * `<profileDir>/configs/y7nt-market.json`.
 */
export function createMarketService(options: MarketServiceOptions): MarketService {
  const updater = createMarketUpdater({
    profileDir: options.profileDir,
    getInstalledPlugins: options.getInstalledPlugins,
    timeoutMs: options.timeoutMs,
    allowInsecureHttp: options.allowInsecureHttp,
    now: options.now,
    fetchImpl: options.fetchImpl,
  });

  async function list(filter?: MarketListFilter): Promise<MarketListResult> {
    const settings = updater.getSettings();
    const raw = await fetchDualRegistry({
      profileDir: options.profileDir,
      settings,
      force: filter?.force,
      timeoutMs: options.timeoutMs,
      allowInsecureHttp: options.allowInsecureHttp,
      now: options.now,
      fetchImpl: options.fetchImpl,
    });
    return {
      ...raw,
      entries: filterRegistryEntries(raw.entries, filter),
    };
  }

  async function refresh(
    filter?: Omit<MarketListFilter, "force">,
  ): Promise<MarketListResult> {
    return list({ ...filter, force: true });
  }

  async function resolveConflicts(
    entry: Pick<MarketRegistryEntry, "id" | "name" | "replaces">,
    installedPlugins?: InstalledPluginInfo[],
  ): Promise<ReplacesConflict[]> {
    const installed =
      installedPlugins ??
      (options.getInstalledPlugins ? await options.getInstalledPlugins() : []);
    return checkReplacesConflicts(entry, installed);
  }

  async function install(
    entryOrId: string | MarketRegistryEntry,
    installOptions?: MarketInstallOptions,
  ): Promise<MarketInstallResult> {
    let entry: MarketRegistryEntry | undefined;
    if (typeof entryOrId === "string") {
      const catalog = await list();
      entry = catalog.entries.find(
        (item) => item.id.toLowerCase() === entryOrId.trim().toLowerCase(),
      );
      if (!entry) {
        throw new Error(`Plugin "${entryOrId}" was not found in market registries.`);
      }
    } else {
      entry = entryOrId;
    }

    const installed =
      installOptions?.installedPlugins ??
      (options.getInstalledPlugins ? await options.getInstalledPlugins() : []);
    const conflicts = checkReplacesConflicts(entry, installed);
    if (conflicts.length > 0 && !installOptions?.allowReplaceConflicts) {
      const names = conflicts.map((c) => `${c.targetId}@${c.installedVersion}`).join(", ");
      throw new Error(
        `Installing "${entry.id}" replaces currently installed plugin(s): ${names}.`,
      );
    }

    const existing = installed.find(
      (p) => p.id.toLowerCase() === entry.id.toLowerCase(),
    );
    const settings = updater.getSettings();
    const result = await installPluginPackage({
      profileDir: options.profileDir,
      entry,
      mirrorPrefix: installOptions?.mirrorPrefix ?? settings.mirrorPrefix,
      maxZipBytes: installOptions?.maxZipBytes,
      maxEntries: installOptions?.maxEntries,
      maxUncompressedBytes: installOptions?.maxUncompressedBytes,
      maxUnwrapLevels: installOptions?.maxUnwrapLevels,
      timeoutMs: options.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS,
      allowInsecureHttp: options.allowInsecureHttp,
      previousVersion: existing?.version,
      fetchImpl: options.fetchImpl,
      onBeforeSwap: installOptions?.onBeforeSwap,
      onAfterSwap: installOptions?.onAfterSwap,
    });

    if (conflicts.length > 0) {
      result.replacedPlugins = conflicts.map((c) => c.targetId);
    }
    return result;
  }

  return {
    list,
    refresh,
    install,
    checkUpdates: (opts) => updater.checkUpdates(opts),
    scheduleDailyCheck: (opts) => updater.scheduleDailyCheck(opts),
    getSettings: () => updater.getSettings(),
    setSettings: (patch) => updater.setSettings(patch),
    getCachedUpdates: () => updater.getCachedUpdates(),
    checkReplacesConflicts: resolveConflicts,
  };
}

export const manifest: ManifestVNext = {
  manifestVersion: 2,
  id: "y7nt.plugin-market",
  name: "Y7NT Plugin Market",
  version: "0.10.0",
  description:
    "Dual-source plugin market with ETag caching, mirror proxy support, daily official update checks, and safe ZIP installation.",
  license: "MIT",
  engines: {
    y7nt: ">=0.10.0",
    node: ">=22.0.0",
  },
  mode: ["gui", "headless"],
  platforms: ["win32", "linux", "darwin"],
  entry: {
    main: "./dist/index.mjs",
  },
  permissions: ["network:external", "fs:plugin-data", "router:http"],
  services: {
    provides: ["y7nt.market"],
  },
  configSchema: {
    autoCheckUpdates: {
      type: "boolean",
      title: "Auto Check Updates",
      description: "Silently check for official plugin updates once every 24 hours.",
      default: true,
    },
    mirrorPrefix: {
      type: "string",
      title: "Mirror Prefix",
      description: "Optional HTTPS proxy prefix prepended to GitHub registry and archive URLs.",
      default: "",
    },
    officialRegistryUrl: {
      type: "string",
      title: "Official Registry URL",
      default: DEFAULT_OFFICIAL_REGISTRY_URL,
    },
    communityRegistryUrl: {
      type: "string",
      title: "Community Registry URL",
      default: DEFAULT_COMMUNITY_REGISTRY_URL,
    },
  },
};

export function activate(ctx: PluginContext<Partial<MarketSettings>>): void {
  const profileDir = ctx.paths.dataDir;
  const service = createMarketService({ profileDir });

  const cfg = ctx.config.get();
  if (cfg && Object.keys(cfg).length > 0) {
    service.setSettings(cfg);
  }

  const unregisterService = ctx.services.register("y7nt.market", service);
  const stopDailyCheck = service.scheduleDailyCheck({
    initialDelayMs: 15_000,
    onUpdates: (result) => {
      if (result.updates.length > 0) {
        ctx.logger.info("Official plugin updates available", {
          count: result.updates.length,
          ids: result.updates.map((u) => u.id),
        });
      }
    },
    onError: (err) => {
      ctx.logger.warn("Daily plugin market update check failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    },
  });

  const offConfigChange = ctx.config.onChange((next) => {
    service.setSettings(next);
  });

  ctx.effect(() => {
    stopDailyCheck();
    offConfigChange();
    unregisterService();
  });
}

export function deactivate(): void {
  // All timers, listeners, and service registrations are disposed via ctx.effect.
}

export default {
  manifest,
  activate,
  deactivate,
};

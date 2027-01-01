/**
 * @y7nt/plugin-market
 *
 * Dual-source plugin market (official Y7NT + LiteLoaderQQNT v4 community),
 * mirror prefix rewriter, ETag/TTL disk cache, daily silent official updater,
 * and safe pure-Node ZIP installer.
 */

import { resolve } from "node:path";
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
  validateStagedManifest,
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
  HttpStatusError,
  MarketError,
  MARKET_CACHE_FILENAME,
  MAX_REGISTRY_JSON_BYTES,
  MAX_REGISTRY_REDIRECTS,
  MIRROR_PRESETS,
  MIRROR_PRESET_ORDER,
  applyMirrorPrefix,
  atomicWriteJson,
  buildMirrorCandidates,
  checkReplacesConflicts,
  classifyMarketErrorCode,
  detectMirrorPreset,
  fetchDualRegistry,
  fetchRegistrySource,
  filterRegistryEntries,
  getCacheFilePath,
  isFallbackEligibleError,
  isLoopbackHostname,
  mergeRegistryEntries,
  normalizeRegistryEntry,
  parseRegistryPayload,
  readJsonFile,
  resolveMirrorPrefix,
  validateHttpUrl,
  type DualRegistryResult,
  type FetchDualRegistryOptions,
  type FetchRegistrySourceOptions,
  type MirrorCandidate,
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
  MAX_REGISTRY_JSON_BYTES,
  MARKET_CACHE_FILENAME,
  MIRROR_PRESETS,
  MIRROR_PRESET_ORDER,
  MarketError,
  HttpStatusError,
  classifyMarketErrorCode,
  resolveMirrorPrefix,
  detectMirrorPreset,
  buildMirrorCandidates,
  isFallbackEligibleError,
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
  validateStagedManifest,
  installPluginPackage,
};

export type {
  DualRegistryResult,
  FetchRegistrySourceOptions,
  FetchDualRegistryOptions,
  MirrorCandidate,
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
  autoFallbackMirror?: boolean;
  fallbackMirrors?: readonly string[];
  maxZipBytes?: number;
  maxEntries?: number;
  maxUncompressedBytes?: number;
  maxUnwrapLevels?: number;
  onBeforeSwap?: InstallPluginPackageOptions["onBeforeSwap"];
  onAfterSwap?: InstallPluginPackageOptions["onAfterSwap"];
  onRollback?: InstallPluginPackageOptions["onRollback"];
}

export interface MarketService {
  list(filter?: MarketListFilter): Promise<DualRegistryResult>;
  refresh(filter?: Omit<MarketListFilter, "force">): Promise<DualRegistryResult>;
  install(
    entryOrId: string | MarketRegistryEntry,
    options?: MarketInstallOptions,
  ): Promise<MarketInstallResult>;
  installById(
    id: string,
    options?: MarketInstallOptions,
  ): Promise<MarketInstallResult>;
  checkUpdates(options?: CheckUpdatesOptions): Promise<MarketCheckUpdatesResult>;
  scheduleDailyCheck(options?: ScheduleDailyCheckOptions): () => void;
  dispose(): void;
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

  const activeDailyCheckDisposers = new Set<() => void>();
  let disposed = false;

  function scheduleDailyCheck(opts?: ScheduleDailyCheckOptions): () => void {
    if (disposed) {
      return () => {};
    }
    const stop = updater.scheduleDailyCheck(opts);
    const wrapped = (): void => {
      activeDailyCheckDisposers.delete(wrapped);
      stop();
    };
    activeDailyCheckDisposers.add(wrapped);
    return wrapped;
  }

  function dispose(): void {
    disposed = true;
    for (const stop of [...activeDailyCheckDisposers]) {
      stop();
    }
    activeDailyCheckDisposers.clear();
  }

  async function list(filter?: MarketListFilter): Promise<DualRegistryResult> {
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
  ): Promise<DualRegistryResult> {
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

  async function resolveOfficialRegistry(
    installOptions?: MarketInstallOptions,
  ): Promise<{ entries: MarketRegistryEntry[]; error?: string }> {
    const settings = updater.getSettings();
    const res = await fetchRegistrySource({
      profileDir: options.profileDir,
      source: "official",
      url: settings.officialRegistryUrl,
      mirrorPrefix: installOptions?.mirrorPrefix ?? settings.mirrorPrefix,
      autoFallbackMirror:
        installOptions?.autoFallbackMirror ?? settings.autoFallbackMirror,
      fallbackMirrors: installOptions?.fallbackMirrors,
      ttlMs: settings.cacheTtlMs,
      timeoutMs: options.timeoutMs,
      allowInsecureHttp: options.allowInsecureHttp,
      now: options.now,
      fetchImpl: options.fetchImpl,
    });
    return { entries: res.entries, error: res.error };
  }

  async function installResolved(
    entry: MarketRegistryEntry,
    installOptions?: MarketInstallOptions,
  ): Promise<MarketInstallResult> {
    const installed =
      installOptions?.installedPlugins ??
      (options.getInstalledPlugins ? await options.getInstalledPlugins() : []);
    const conflicts = checkReplacesConflicts(entry, installed);
    if (conflicts.length > 0 && !installOptions?.allowReplaceConflicts) {
      const names = conflicts.map((c) => `${c.targetId}@${c.installedVersion}`).join(", ");
      throw new MarketError(
        "ERR_REPLACES_CONFLICT",
        `检测到与已启用的同功能旧插件冲突：${names}（停用旧插件后即可安装）`,
        { conflicts },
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
      autoFallbackMirror:
        installOptions?.autoFallbackMirror ?? settings.autoFallbackMirror,
      fallbackMirrors: installOptions?.fallbackMirrors,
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
      onRollback: installOptions?.onRollback,
    });

    if (conflicts.length > 0) {
      result.replacedPlugins = conflicts.map((c) => c.targetId);
    }
    return result;
  }

  async function installById(
    rawId: string,
    installOptions?: MarketInstallOptions,
  ): Promise<MarketInstallResult> {
    const trimmed = rawId.trim();
    if (!trimmed) {
      throw new Error("Plugin id must be a non-empty string.");
    }
    const officialOnly = trimmed.toLowerCase().startsWith("official/");
    const targetId = officialOnly ? trimmed.slice("official/".length).trim() : trimmed;
    if (!targetId) {
      throw new Error(`Invalid official plugin id "${rawId}".`);
    }

    if (officialOnly) {
      const officialRes = await resolveOfficialRegistry(installOptions);
      if (officialRes.error && officialRes.entries.length === 0) {
        throw new Error(
          `Unable to verify official plugin "${targetId}" against official registry: ${officialRes.error}`,
        );
      }
      const match = officialRes.entries.find(
        (item) => item.id.toLowerCase() === targetId.toLowerCase(),
      );
      if (!match) {
        throw new Error(`Official plugin "${targetId}" was not found in official registry.`);
      }
      return installResolved(match, installOptions);
    }

    const catalog = await list();
    const match = catalog.entries.find(
      (item) => item.id.toLowerCase() === targetId.toLowerCase(),
    );
    if (!match) {
      throw new Error(`Plugin "${targetId}" was not found in market registries.`);
    }
    return installResolved(match, installOptions);
  }

  async function install(
    entryOrId: string | MarketRegistryEntry,
    installOptions?: MarketInstallOptions,
  ): Promise<MarketInstallResult> {
    if (typeof entryOrId === "string") {
      return installById(entryOrId, installOptions);
    }

    // Anti-spoofing: official entries are ALWAYS resolved from the authoritative
    // official registry by ID so callers cannot supply a fake zipUrl/sha256.
    const officialRes = await resolveOfficialRegistry(installOptions);
    const officialMatch = officialRes.entries.find(
      (item) => item.id.toLowerCase() === entryOrId.id.trim().toLowerCase(),
    );

    if (entryOrId.source === "official") {
      if (!officialMatch) {
        const reason =
          officialRes.error && officialRes.entries.length === 0
            ? `: ${officialRes.error}`
            : ".";
        throw new Error(
          `Official plugin "${entryOrId.id}" could not be verified in the official registry${reason}`,
        );
      }
      if (
        entryOrId.zipUrl &&
        entryOrId.zipUrl.trim() !== (officialMatch.zipUrl ?? "").trim()
      ) {
        throw new Error(
          `Refusing to install official plugin "${entryOrId.id}": zipUrl does not match official registry.`,
        );
      }
      if (
        entryOrId.sha256 &&
        entryOrId.sha256.trim().toLowerCase() !==
          (officialMatch.sha256 ?? "").trim().toLowerCase()
      ) {
        throw new Error(
          `Refusing to install official plugin "${entryOrId.id}": sha256 does not match official registry.`,
        );
      }
      return installResolved(officialMatch, installOptions);
    }

    // Prevent downgrading an official plugin ID by spoofing source: "community-v4".
    if (officialMatch) {
      throw new Error(
        `Refusing to install "${entryOrId.id}" as "${entryOrId.source}": plugin ID belongs to the official registry.`,
      );
    }

    return installResolved(entryOrId, installOptions);
  }

  return {
    list,
    refresh,
    install,
    installById,
    checkUpdates: (opts) => updater.checkUpdates(opts),
    scheduleDailyCheck,
    dispose,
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
  version: "1.2.0",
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
      description:
        "Optional mirror preset (direct, gh-proxy, ghfast, ghproxy-net) or HTTPS proxy prefix prepended to GitHub URLs.",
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

export interface ActivateOptions {
  profileDir?: string;
}

export function activate(
  ctx: PluginContext<Partial<MarketSettings>>,
  options?: ActivateOptions,
): void {
  const profileDir =
    options?.profileDir ?? resolve(ctx.paths.pluginDir, "..", "..");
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
    service.dispose();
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

/**
 * Settings persistence and daily silent official update checker for @y7nt/plugin-market.
 * Uses unref'd single-shot setTimeout scheduling for optional background checks.
 */

import { join } from "node:path";
import {
  DEFAULT_COMMUNITY_REGISTRY_URL,
  DEFAULT_OFFICIAL_REGISTRY_URL,
  MIRROR_PRESETS,
  atomicWriteJson,
  detectMirrorPreset,
  fetchRegistrySource,
  readJsonFile,
  resolveMirrorPrefix,
} from "./registry";
import type {
  InstalledPluginInfo,
  MarketCheckUpdatesResult,
  MarketMirrorPreset,
  MarketRegistryEntry,
  MarketSettings,
  MarketStateFile,
  MarketUpdateInfo,
  MirrorPresetKey,
} from "./types";

export const DAILY_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const MARKET_CONFIG_FILENAME = "y7nt-market.json";

const SEMVER_RE =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

function parseSemver(raw: string): ParsedSemver | null {
  const match = SEMVER_RE.exec(raw.trim());
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const prerelease = match[4] ? match[4].split(".") : [];
  return { major, minor, patch, prerelease };
}

function compareIdentifiers(a: string, b: string): number {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) {
    const diff = Number(a) - Number(b);
    return diff === 0 ? 0 : diff < 0 ? -1 : 1;
  }
  if (aNum && !bNum) return -1;
  if (!aNum && bNum) return 1;
  return a === b ? 0 : a < b ? -1 : 1;
}

/**
 * Compares two SemVer 2.0.0 version strings.
 * Returns `-1` if `a < b`, `0` if equal, `1` if `a > b`, or `null` if either is invalid.
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 | null {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;

  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const ia = pa.prerelease[i];
    const ib = pb.prerelease[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    const cmp = compareIdentifiers(ia, ib);
    if (cmp !== 0) return cmp < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * Returns permissions requested by `latestPermissions` that are not already in
 * `installedPermissions` (deduplicated, sorted).
 */
export function diffPermissions(
  installedPermissions: readonly string[] = [],
  latestPermissions: readonly string[] = [],
): string[] {
  const existing = new Set(installedPermissions.map((p) => p.trim()).filter(Boolean));
  const added = new Set<string>();
  for (const perm of latestPermissions) {
    const trimmed = perm.trim();
    if (trimmed && !existing.has(trimmed)) {
      added.add(trimmed);
    }
  }
  return [...added].sort();
}

export function getDefaultMarketSettings(): MarketSettings {
  return {
    autoCheckUpdates: true,
    mirrorPrefix: "",
    mirrorPreset: "direct",
    autoFallbackMirror: true,
    officialRegistryUrl: DEFAULT_OFFICIAL_REGISTRY_URL,
    communityRegistryUrl: DEFAULT_COMMUNITY_REGISTRY_URL,
  };
}

export function getStateFilePath(profileDir: string): string {
  return join(profileDir, "configs", MARKET_CONFIG_FILENAME);
}

function isPresetKey(value: unknown): value is MirrorPresetKey {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(MIRROR_PRESETS, value)
  );
}

function normalizeSettings(
  raw?: Partial<MarketSettings>,
  options?: { strict?: boolean },
): MarketSettings {
  const defaults = getDefaultMarketSettings();
  const strict = Boolean(options?.strict);

  let mirrorPrefix = defaults.mirrorPrefix;
  let mirrorPreset: MarketMirrorPreset = defaults.mirrorPreset ?? "direct";

  if (typeof raw?.mirrorPrefix === "string") {
    try {
      mirrorPrefix = resolveMirrorPrefix(raw.mirrorPrefix);
      mirrorPreset = detectMirrorPreset(mirrorPrefix);
    } catch (err) {
      if (strict) throw err;
      mirrorPrefix = defaults.mirrorPrefix;
      mirrorPreset = "direct";
    }
  } else if (isPresetKey(raw?.mirrorPreset)) {
    mirrorPreset = raw.mirrorPreset;
    mirrorPrefix = MIRROR_PRESETS[mirrorPreset];
  } else if (raw?.mirrorPreset === "custom") {
    mirrorPreset = "custom";
  }

  return {
    autoCheckUpdates:
      typeof raw?.autoCheckUpdates === "boolean"
        ? raw.autoCheckUpdates
        : defaults.autoCheckUpdates,
    mirrorPrefix,
    mirrorPreset,
    autoFallbackMirror:
      typeof raw?.autoFallbackMirror === "boolean"
        ? raw.autoFallbackMirror
        : defaults.autoFallbackMirror,
    officialRegistryUrl:
      typeof raw?.officialRegistryUrl === "string" && raw.officialRegistryUrl.trim().length > 0
        ? raw.officialRegistryUrl.trim()
        : defaults.officialRegistryUrl,
    communityRegistryUrl:
      typeof raw?.communityRegistryUrl === "string" && raw.communityRegistryUrl.trim().length > 0
        ? raw.communityRegistryUrl.trim()
        : defaults.communityRegistryUrl,
    ...(typeof raw?.cacheTtlMs === "number" && Number.isFinite(raw.cacheTtlMs) && raw.cacheTtlMs >= 0
      ? { cacheTtlMs: raw.cacheTtlMs }
      : {}),
  };
}

export function readMarketState(profileDir: string): MarketStateFile {
  const raw = readJsonFile<Partial<MarketStateFile>>(getStateFilePath(profileDir));
  return {
    schemaVersion: 1,
    settings: normalizeSettings(raw?.settings),
    lastCheckedAt:
      typeof raw?.lastCheckedAt === "number" && Number.isFinite(raw.lastCheckedAt)
        ? raw.lastCheckedAt
        : undefined,
    cachedUpdates: Array.isArray(raw?.cachedUpdates)
      ? (raw.cachedUpdates as MarketUpdateInfo[])
      : [],
  };
}

export function writeMarketState(profileDir: string, state: MarketStateFile): void {
  atomicWriteJson(getStateFilePath(profileDir), state);
}

export function computeOfficialUpdates(
  installedPlugins: readonly InstalledPluginInfo[],
  officialEntries: readonly MarketRegistryEntry[],
): MarketUpdateInfo[] {
  const byId = new Map<string, MarketRegistryEntry>();
  for (const entry of officialEntries) {
    if (entry.source === "official") {
      byId.set(entry.id.toLowerCase(), entry);
    }
  }

  const updates: MarketUpdateInfo[] = [];
  for (const plugin of installedPlugins) {
    if (plugin.source === "community-v4") continue;
    const latest = byId.get(plugin.id.toLowerCase());
    if (!latest) continue;

    const cmp = compareSemver(latest.version, plugin.version);
    if (cmp !== 1) continue;

    const addedPermissions = diffPermissions(plugin.permissions, latest.permissions);
    updates.push({
      id: plugin.id,
      installedVersion: plugin.version,
      latestVersion: latest.version,
      requiresReapproval: addedPermissions.length > 0,
      addedPermissions,
      sha256: latest.sha256,
      zipUrl: latest.zipUrl,
      name: latest.name,
      source: latest.source,
      securityProfile: latest.securityProfile,
    });
  }

  return updates;
}

export interface MarketUpdaterOptions {
  profileDir: string;
  getInstalledPlugins?: () => InstalledPluginInfo[] | Promise<InstalledPluginInfo[]>;
  timeoutMs?: number;
  allowInsecureHttp?: boolean;
  now?: () => number;
  fetchImpl?: typeof fetch;
}

export interface CheckUpdatesOptions {
  force?: boolean;
  installedPlugins?: InstalledPluginInfo[];
  now?: number;
}

export interface ScheduleDailyCheckOptions {
  initialDelayMs?: number;
  installedPlugins?: InstalledPluginInfo[];
  onUpdates?: (result: MarketCheckUpdatesResult) => void;
  onError?: (error: unknown) => void;
}

export interface MarketUpdater {
  getSettings(): MarketSettings;
  setSettings(patch: Partial<MarketSettings>): MarketSettings;
  getCachedUpdates(): MarketUpdateInfo[];
  getLastCheckedAt(): number | undefined;
  checkUpdates(options?: CheckUpdatesOptions): Promise<MarketCheckUpdatesResult>;
  scheduleDailyCheck(options?: ScheduleDailyCheckOptions): () => void;
}

export function createMarketUpdater(options: MarketUpdaterOptions): MarketUpdater {
  const defaultNow = options.now ?? Date.now;

  function getSettings(): MarketSettings {
    return readMarketState(options.profileDir).settings;
  }

  function setSettings(patch: Partial<MarketSettings>): MarketSettings {
    const state = readMarketState(options.profileDir);
    const merged: Partial<MarketSettings> = { ...state.settings, ...patch };
    if (patch.mirrorPreset !== undefined && patch.mirrorPrefix === undefined) {
      if (isPresetKey(patch.mirrorPreset)) {
        merged.mirrorPrefix = MIRROR_PRESETS[patch.mirrorPreset];
      }
    } else if (patch.mirrorPrefix !== undefined && patch.mirrorPreset === undefined) {
      delete merged.mirrorPreset;
    }
    const nextSettings = normalizeSettings(merged, { strict: true });
    writeMarketState(options.profileDir, {
      ...state,
      settings: nextSettings,
    });
    return nextSettings;
  }

  function getCachedUpdates(): MarketUpdateInfo[] {
    return readMarketState(options.profileDir).cachedUpdates;
  }

  function getLastCheckedAt(): number | undefined {
    return readMarketState(options.profileDir).lastCheckedAt;
  }

  async function checkUpdates(
    checkOptions?: CheckUpdatesOptions,
  ): Promise<MarketCheckUpdatesResult> {
    const now = checkOptions?.now ?? defaultNow();
    const state = readMarketState(options.profileDir);
    const force = Boolean(checkOptions?.force);

    if (!force && !state.settings.autoCheckUpdates) {
      return {
        checked: false,
        reason: "disabled",
        updates: state.cachedUpdates,
        lastCheckedAt: state.lastCheckedAt,
      };
    }

    if (
      !force &&
      typeof state.lastCheckedAt === "number" &&
      now >= state.lastCheckedAt &&
      now - state.lastCheckedAt < DAILY_CHECK_INTERVAL_MS
    ) {
      return {
        checked: false,
        reason: "throttled",
        updates: state.cachedUpdates,
        lastCheckedAt: state.lastCheckedAt,
      };
    }

    const official = await fetchRegistrySource({
      profileDir: options.profileDir,
      source: "official",
      url: state.settings.officialRegistryUrl,
      mirrorPrefix: state.settings.mirrorPrefix,
      autoFallbackMirror: state.settings.autoFallbackMirror,
      ttlMs: force ? 0 : state.settings.cacheTtlMs,
      force,
      timeoutMs: options.timeoutMs,
      allowInsecureHttp: options.allowInsecureHttp,
      now: () => now,
      fetchImpl: options.fetchImpl,
    });

    if (official.offlineFallback) {
      return {
        checked: false,
        updates: state.cachedUpdates,
        lastCheckedAt: state.lastCheckedAt,
        offlineFallback: true,
        usedMirror: official.usedMirror,
        error: official.error,
      };
    }

    if (official.error && official.entries.length === 0) {
      return {
        checked: false,
        updates: state.cachedUpdates,
        lastCheckedAt: state.lastCheckedAt,
        offlineFallback: false,
        usedMirror: official.usedMirror,
        error: official.error,
      };
    }

    const installed =
      checkOptions?.installedPlugins ??
      (options.getInstalledPlugins ? await options.getInstalledPlugins() : []);
    const updates = computeOfficialUpdates(installed, official.entries);

    const nextState: MarketStateFile = {
      ...state,
      lastCheckedAt: now,
      cachedUpdates: updates,
    };
    writeMarketState(options.profileDir, nextState);

    return {
      checked: true,
      updates,
      lastCheckedAt: now,
      offlineFallback: false,
      usedMirror: official.usedMirror,
      error: official.error,
    };
  }

  function scheduleDailyCheck(scheduleOptions?: ScheduleDailyCheckOptions): () => void {
    const state = readMarketState(options.profileDir);
    if (!state.settings.autoCheckUpdates) {
      return () => {};
    }

    let disposed = false;
    let activeTimer: ReturnType<typeof setTimeout> | undefined;

    const scheduleNext = (delayMs: number): void => {
      if (disposed) return;
      const clampedDelay = Math.max(0, Math.min(delayMs, 2_147_483_647));
      activeTimer = setTimeout(() => {
        activeTimer = undefined;
        if (disposed) return;

        void checkUpdates({ installedPlugins: scheduleOptions?.installedPlugins })
          .then((result) => {
            if (disposed) return;
            if (result.checked && !result.offlineFallback) {
              scheduleOptions?.onUpdates?.(result);
            }
            const refreshed = readMarketState(options.profileDir);
            if (!refreshed.settings.autoCheckUpdates) return;
            const last = refreshed.lastCheckedAt ?? defaultNow();
            const remaining = DAILY_CHECK_INTERVAL_MS - (defaultNow() - last);
            scheduleNext(remaining > 0 ? remaining : DAILY_CHECK_INTERVAL_MS);
          })
          .catch((err) => {
            if (!disposed) {
              scheduleOptions?.onError?.(err);
              scheduleNext(DAILY_CHECK_INTERVAL_MS);
            }
          });
      }, clampedDelay);
      activeTimer.unref?.();
    };

    const now = defaultNow();
    const last = state.lastCheckedAt;
    const dueIn =
      typeof last === "number" && now >= last
        ? Math.max(0, DAILY_CHECK_INTERVAL_MS - (now - last))
        : 0;
    const initialDelay =
      scheduleOptions?.initialDelayMs !== undefined
        ? Math.max(dueIn, scheduleOptions.initialDelayMs)
        : dueIn;

    scheduleNext(initialDelay);

    return () => {
      disposed = true;
      if (activeTimer !== undefined) {
        clearTimeout(activeTimer);
        activeTimer = undefined;
      }
    };
  }

  return {
    getSettings,
    setSettings,
    getCachedUpdates,
    getLastCheckedAt,
    checkUpdates,
    scheduleDailyCheck,
  };
}

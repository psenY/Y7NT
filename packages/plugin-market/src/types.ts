/**
 * @y7nt/plugin-market type contracts.
 */

export type MarketSource = "official" | "community-v4";

export type MarketPermissionTier = "safe" | "elevated" | "kernel";

export type MarketSecurityProfile = "safe" | "bot" | "elevated" | "kernel";

export type MirrorPresetKey = "direct" | "gh-proxy" | "ghfast" | "ghproxy-net";

export type MarketMirrorPreset = MirrorPresetKey | "custom";

export type MarketErrorCode =
  | "ERR_HTTP_404"
  | "ERR_HTTP_STATUS"
  | "ERR_SHA256_MISMATCH"
  | "ERR_SHA256_MISSING"
  | "ERR_INVALID_MANIFEST"
  | "ERR_INVALID_PLUGIN_ID"
  | "ERR_NETWORK"
  | "ERR_NOT_ZIP"
  | "ERR_TIMEOUT"
  | "ERR_INVALID_PAYLOAD"
  | "ERR_SIZE_LIMIT"
  | "ERR_REDIRECT_LIMIT"
  | "ERR_INVALID_URL"
  | "ERR_REPLACES_CONFLICT";

export interface MarketFetchAttempt {
  mirror: string;
  url: string;
  status?: number;
  error: string;
  errorCode?: MarketErrorCode;
  durationMs: number;
}

export interface MarketRegistryEntry {
  source: MarketSource;
  id: string;
  name: string;
  version: string;
  description?: string;
  category?: string;
  securityProfile?: MarketSecurityProfile;
  tier?: MarketPermissionTier;
  permissions?: string[];
  replaces?: string[];
  zipUrl?: string;
  fallbackZipUrls?: string[];
  sha256?: string;
  repo?: string;
  archived?: boolean;
  risks?: string[];
  author?: string;
  license?: string;
  homepage?: string;
  updatedAt?: string;
  badges?: string[];
}

export interface MarketSettings {
  autoCheckUpdates: boolean;
  mirrorPrefix: string;
  mirrorPreset?: MarketMirrorPreset;
  autoFallbackMirror: boolean;
  officialRegistryUrl: string;
  communityRegistryUrl: string;
  cacheTtlMs?: number;
}

export interface MarketUpdateInfo {
  id: string;
  installedVersion: string;
  latestVersion: string;
  requiresReapproval: boolean;
  addedPermissions: string[];
  sha256?: string;
  zipUrl?: string;
  name?: string;
  source?: MarketSource;
  securityProfile?: MarketSecurityProfile;
}

export interface MarketInstallResult {
  ok: boolean;
  id: string;
  version: string;
  source: MarketSource;
  installDir: string;
  sha256: string;
  verified: boolean;
  extractedFiles: number;
  unwrappedLevels: number;
  replacedPlugins?: string[];
  previousVersion?: string;
  rolledBack?: boolean;
  usedMirror?: string;
  attempts?: MarketFetchAttempt[];
}

export interface InstalledPluginInfo {
  id: string;
  version: string;
  source?: MarketSource;
  permissions?: string[];
  name?: string;
  dir?: string;
  disabled?: boolean;
}

export interface ReplacesConflict {
  targetId: string;
  installedVersion: string;
  replacedBy: string;
  replacedByName: string;
}

export interface MarketSourceFetchResult {
  source: MarketSource;
  url: string;
  entries: MarketRegistryEntry[];
  etag?: string;
  fetchedAt: number;
  fromCache: boolean;
  notModified: boolean;
  offlineFallback: boolean;
  usedMirror?: string;
  error?: string;
  errorCode?: MarketErrorCode;
  attempts?: MarketFetchAttempt[];
}

export interface MarketListResult {
  entries: MarketRegistryEntry[];
  official: MarketSourceFetchResult;
  community: MarketSourceFetchResult;
  warnings: string[];
}

export interface MarketListFilter {
  source?: MarketSource;
  category?: string;
  query?: string;
  includeArchived?: boolean;
  securityProfile?: MarketSecurityProfile;
  force?: boolean;
}

export interface MarketCheckUpdatesResult {
  checked: boolean;
  reason?: "disabled" | "throttled";
  updates: MarketUpdateInfo[];
  lastCheckedAt?: number;
  offlineFallback?: boolean;
  usedMirror?: string;
  error?: string;
  errorCode?: MarketErrorCode;
  attempts?: MarketFetchAttempt[];
}

export interface MarketStateFile {
  schemaVersion: 1;
  settings: MarketSettings;
  lastCheckedAt?: number;
  cachedUpdates: MarketUpdateInfo[];
}

export interface MarketCacheSourceRecord {
  url: string;
  canonicalUrl?: string;
  etag?: string;
  etags?: Record<string, string>;
  fetchedAt: number;
  payload: unknown;
}

export interface MarketCacheFile {
  schemaVersion: 1;
  sources: Partial<Record<MarketSource, MarketCacheSourceRecord>>;
}

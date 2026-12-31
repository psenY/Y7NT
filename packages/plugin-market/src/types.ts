/**
 * @y7nt/plugin-market type contracts.
 */

export type MarketSource = "official" | "community-v4";

export type MarketSecurityProfile = "safe" | "elevated" | "kernel";

export interface MarketRegistryEntry {
  source: MarketSource;
  id: string;
  name: string;
  version: string;
  description?: string;
  category?: string;
  securityProfile?: MarketSecurityProfile;
  tier?: string;
  permissions?: string[];
  replaces?: string[];
  zipUrl?: string;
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
}

export interface InstalledPluginInfo {
  id: string;
  version: string;
  source?: MarketSource;
  permissions?: string[];
  name?: string;
  dir?: string;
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
  error?: string;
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
  error?: string;
}

export interface MarketStateFile {
  schemaVersion: 1;
  settings: MarketSettings;
  lastCheckedAt?: number;
  cachedUpdates: MarketUpdateInfo[];
}

export interface MarketCacheSourceRecord {
  url: string;
  etag?: string;
  fetchedAt: number;
  payload: unknown;
}

export interface MarketCacheFile {
  schemaVersion: 1;
  sources: Partial<Record<MarketSource, MarketCacheSourceRecord>>;
}

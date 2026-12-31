/**
 * Dual-source registry client, mirror prefix rewriter, ETag/TTL disk cache,
 * and `replaces` conflict detector for @y7nt/plugin-market.
 */

import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type {
  InstalledPluginInfo,
  MarketCacheFile,
  MarketCacheSourceRecord,
  MarketListFilter,
  MarketListResult,
  MarketRegistryEntry,
  MarketSecurityProfile,
  MarketSettings,
  MarketSource,
  MarketSourceFetchResult,
  ReplacesConflict,
} from "./types";

export const DEFAULT_OFFICIAL_REGISTRY_URL =
  "https://raw.githubusercontent.com/psenY/Y7NT-Plugins/main/registry.json";

export const DEFAULT_COMMUNITY_REGISTRY_URL =
  "https://raw.githubusercontent.com/LiteLoaderQQNT/LiteLoaderQQNT-Plugin-List/v4/plugins.json";

export const DEFAULT_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
export const DEFAULT_FETCH_TIMEOUT_MS = 15_000;
export const MAX_REGISTRY_REDIRECTS = 5;
export const MARKET_CACHE_FILENAME = "y7nt-market-cache.json";

const VALID_SECURITY_PROFILES = new Set<MarketSecurityProfile>([
  "safe",
  "elevated",
  "kernel",
]);

const GITHUB_RAW_PREFIX = "https://raw.githubusercontent.com/";
const GITHUB_WEB_PREFIX = "https://github.com/";

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1"
  );
}

/**
 * Validates that a URL uses http/https, requiring https for non-loopback hosts
 * unless `allowInsecureHttp` is explicitly enabled.
 */
export function validateHttpUrl(
  rawUrl: string,
  allowInsecureHttp = false,
): URL {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    throw new Error("URL must be a non-empty string.");
  }
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Unsupported URL scheme "${parsed.protocol}" (expected http: or https:).`);
  }
  if (
    parsed.protocol === "http:" &&
    !allowInsecureHttp &&
    !isLoopbackHostname(parsed.hostname)
  ) {
    throw new Error(
      `Insecure http:// URL rejected for non-loopback host "${parsed.hostname}". Use https://.`,
    );
  }
  return parsed;
}

/**
 * Applies a mirror/proxy prefix to GitHub / raw.githubusercontent URLs while
 * leaving localhost test URLs untouched and rejecting non-http/https schemes.
 */
export function applyMirrorPrefix(rawUrl: string, mirrorPrefix = ""): string {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Unsupported URL scheme "${parsed.protocol}" in applyMirrorPrefix.`);
  }

  const trimmedPrefix = mirrorPrefix.trim();
  if (trimmedPrefix.length === 0) {
    return rawUrl.trim();
  }

  const prefixUrl = new URL(trimmedPrefix);
  if (prefixUrl.protocol !== "https:" && prefixUrl.protocol !== "http:") {
    throw new Error(
      `Unsupported mirror prefix scheme "${prefixUrl.protocol}" (expected http: or https:).`,
    );
  }

  if (isLoopbackHostname(parsed.hostname)) {
    return rawUrl.trim();
  }

  const normalizedPrefix = trimmedPrefix.replace(/\/+$/, "");
  const normalizedUrl = rawUrl.trim();

  if (normalizedUrl.startsWith(`${normalizedPrefix}/`)) {
    return normalizedUrl;
  }

  if (
    normalizedUrl.startsWith(GITHUB_RAW_PREFIX) ||
    normalizedUrl.startsWith(GITHUB_WEB_PREFIX)
  ) {
    return `${normalizedPrefix}/${normalizedUrl}`;
  }

  return normalizedUrl;
}

export function atomicWriteJson(filePath: string, value: unknown): void {
  const parent = dirname(filePath);
  mkdirSync(parent, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const content = `${JSON.stringify(value, null, 2)}\n`;
  try {
    writeFileSync(tempPath, content, "utf8");
    renameSync(tempPath, filePath);
  } catch (err) {
    try {
      unlinkSync(tempPath);
    } catch {
      // Ignore cleanup errors for temp file
    }
    throw err;
  }
}

export function readJsonFile<T>(filePath: string): T | undefined {
  if (!existsSync(filePath)) return undefined;
  try {
    const raw = readFileSync(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

export function getCacheFilePath(profileDir: string): string {
  return join(profileDir, "cache", MARKET_CACHE_FILENAME);
}

function readCacheFile(profileDir: string): MarketCacheFile {
  const parsed = readJsonFile<Partial<MarketCacheFile>>(getCacheFilePath(profileDir));
  if (
    parsed &&
    typeof parsed === "object" &&
    parsed.sources &&
    typeof parsed.sources === "object"
  ) {
    return {
      schemaVersion: 1,
      sources: parsed.sources,
    };
  }
  return { schemaVersion: 1, sources: {} };
}

function writeCacheSource(
  profileDir: string,
  source: MarketSource,
  record: MarketCacheSourceRecord,
): void {
  const cache = readCacheFile(profileDir);
  cache.sources[source] = record;
  atomicWriteJson(getCacheFilePath(profileDir), cache);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim().length > 0) {
      const trimmed = item.trim();
      if (!out.includes(trimmed)) {
        out.push(trimmed);
      }
    }
  }
  return out;
}

function parseSecurityProfile(value: unknown): MarketSecurityProfile | undefined {
  if (typeof value !== "string") return undefined;
  const lower = value.trim().toLowerCase() as MarketSecurityProfile;
  return VALID_SECURITY_PROFILES.has(lower) ? lower : undefined;
}

function buildBadges(entry: {
  source: MarketSource;
  archived?: boolean;
  securityProfile?: MarketSecurityProfile;
  risks?: string[];
}): string[] {
  const badges: string[] = [entry.source];
  if (entry.archived) {
    badges.push("archived");
  }
  if (entry.securityProfile) {
    badges.push(entry.securityProfile);
  }
  if (entry.risks) {
    for (const risk of entry.risks) {
      if (!badges.includes(risk)) {
        badges.push(risk);
      }
    }
  }
  return badges;
}

function sanitizeCommunityId(raw: string): string {
  const sanitized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+/g, "-")
    .slice(0, 128);
  return sanitized.length > 0 ? sanitized : "community-plugin";
}

function extractRawEntries(payload: unknown): unknown[] {
  if (Array.isArray(payload)) {
    return payload;
  }
  if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    if (Array.isArray(obj.plugins)) return obj.plugins;
    if (Array.isArray(obj.entries)) return obj.entries;
    if (Array.isArray(obj.items)) return obj.items;
  }
  return [];
}

/**
 * Normalizes a single raw registry item into a strongly typed `MarketRegistryEntry`.
 */
export function normalizeRegistryEntry(
  raw: unknown,
  source: MarketSource,
): MarketRegistryEntry | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;

  const repo = asString(obj.repo) ?? asString(obj.repository);
  const rawId =
    asString(obj.id) ??
    asString(obj.slug) ??
    (source === "community-v4" && repo ? sanitizeCommunityId(repo) : undefined);
  if (!rawId) return undefined;

  const id = source === "community-v4" ? sanitizeCommunityId(rawId) : rawId;
  const fallbackName =
    repo && repo.includes("/") ? (repo.split("/").pop() ?? id) : id;
  const name = asString(obj.name) ?? fallbackName;
  const version = asString(obj.version) ?? "0.0.0";
  const description = asString(obj.description);
  const category = asString(obj.category) ?? asString(obj.type);
  const securityProfile = parseSecurityProfile(
    obj.securityProfile ?? obj.security_profile,
  );
  const tier = asString(obj.tier) ?? (source === "official" ? "official" : "community");
  const permissions = asStringArray(obj.permissions);
  const replaces = asStringArray(obj.replaces);

  let zipUrl =
    asString(obj.zipUrl) ??
    asString(obj.zip_url) ??
    asString(obj.downloadUrl) ??
    asString(obj.download_url);
  if (!zipUrl && source === "community-v4" && repo && /^[^/\s]+\/[^/\s]+$/.test(repo)) {
    const branch = asString(obj.branch) ?? "main";
    zipUrl = `https://github.com/${repo}/archive/refs/heads/${encodeURIComponent(branch)}.zip`;
  }

  const rawSha = asString(obj.sha256);
  const sha256 = rawSha ? rawSha.toLowerCase() : undefined;
  const archived = Boolean(obj.archived);
  const risks = asStringArray(obj.risks);
  const author =
    asString(obj.author) ??
    (obj.author && typeof obj.author === "object"
      ? asString((obj.author as Record<string, unknown>).name)
      : undefined);
  const license = asString(obj.license);
  const homepage = asString(obj.homepage) ?? (repo && /^[^/\s]+\/[^/\s]+$/.test(repo) ? `https://github.com/${repo}` : undefined);
  const updatedAt = asString(obj.updatedAt) ?? asString(obj.updated_at);

  const entry: MarketRegistryEntry = {
    source,
    id,
    name,
    version,
    description,
    category,
    securityProfile,
    tier,
    permissions,
    replaces,
    zipUrl,
    sha256,
    repo,
    archived,
    risks,
    author,
    license,
    homepage,
    updatedAt,
  };
  entry.badges = buildBadges(entry);
  return entry;
}

export function parseRegistryPayload(
  payload: unknown,
  source: MarketSource,
): MarketRegistryEntry[] {
  const rawItems = extractRawEntries(payload);
  const entries: MarketRegistryEntry[] = [];
  for (const raw of rawItems) {
    const normalized = normalizeRegistryEntry(raw, source);
    if (normalized) {
      entries.push(normalized);
    }
  }
  return entries;
}

/**
 * Merges official and community-v4 entries cleanly. Official entries take precedence
 * if a community entry shares the same `id`.
 */
export function mergeRegistryEntries(
  officialEntries: MarketRegistryEntry[],
  communityEntries: MarketRegistryEntry[],
): MarketRegistryEntry[] {
  const seen = new Set<string>();
  const merged: MarketRegistryEntry[] = [];

  for (const entry of officialEntries) {
    const key = entry.id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(entry);
  }

  for (const entry of communityEntries) {
    const key = entry.id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(entry);
  }

  return merged;
}

export interface FetchRegistrySourceOptions {
  profileDir: string;
  source: MarketSource;
  url: string;
  mirrorPrefix?: string;
  ttlMs?: number;
  force?: boolean;
  timeoutMs?: number;
  allowInsecureHttp?: boolean;
  now?: () => number;
  fetchImpl?: typeof fetch;
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

async function fetchJsonWithRedirects(
  initialUrl: string,
  headers: Record<string, string>,
  options: {
    timeoutMs: number;
    allowInsecureHttp: boolean;
    fetchImpl: typeof fetch;
  },
): Promise<Response> {
  let currentUrl = validateHttpUrl(initialUrl, options.allowInsecureHttp).toString();
  let redirects = 0;

  while (true) {
    const res = await options.fetchImpl(currentUrl, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs),
    });

    if (!isRedirectStatus(res.status)) {
      return res;
    }

    const location = res.headers.get("location");
    if (!location) {
      throw new Error(`HTTP ${res.status} redirect missing Location header for ${currentUrl}`);
    }
    redirects += 1;
    if (redirects > MAX_REGISTRY_REDIRECTS) {
      throw new Error(`Too many redirects (>${MAX_REGISTRY_REDIRECTS}) while fetching ${initialUrl}`);
    }
    const nextUrl = new URL(location, currentUrl).toString();
    currentUrl = validateHttpUrl(nextUrl, options.allowInsecureHttp).toString();
  }
}

export async function fetchRegistrySource(
  options: FetchRegistrySourceOptions,
): Promise<MarketSourceFetchResult> {
  const now = (options.now ?? Date.now)();
  const ttlMs = options.ttlMs ?? DEFAULT_CACHE_TTL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const allowInsecureHttp = Boolean(options.allowInsecureHttp);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  const effectiveUrl = applyMirrorPrefix(options.url, options.mirrorPrefix ?? "");
  validateHttpUrl(effectiveUrl, allowInsecureHttp);

  const cache = readCacheFile(options.profileDir);
  const cached = cache.sources[options.source];
  const cacheMatchesUrl = cached !== undefined && cached.url === effectiveUrl;

  if (
    !options.force &&
    cacheMatchesUrl &&
    now - cached.fetchedAt < ttlMs &&
    now >= cached.fetchedAt
  ) {
    return {
      source: options.source,
      url: effectiveUrl,
      entries: parseRegistryPayload(cached.payload, options.source),
      etag: cached.etag,
      fetchedAt: cached.fetchedAt,
      fromCache: true,
      notModified: false,
      offlineFallback: false,
    };
  }

  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (cacheMatchesUrl && cached.etag) {
    headers["If-None-Match"] = cached.etag;
  }

  try {
    const response = await fetchJsonWithRedirects(effectiveUrl, headers, {
      timeoutMs,
      allowInsecureHttp,
      fetchImpl,
    });

    if (response.status === 304 && cacheMatchesUrl) {
      const refreshedRecord: MarketCacheSourceRecord = {
        url: effectiveUrl,
        etag: response.headers.get("etag") ?? cached.etag,
        fetchedAt: now,
        payload: cached.payload,
      };
      writeCacheSource(options.profileDir, options.source, refreshedRecord);
      return {
        source: options.source,
        url: effectiveUrl,
        entries: parseRegistryPayload(cached.payload, options.source),
        etag: refreshedRecord.etag,
        fetchedAt: now,
        fromCache: true,
        notModified: true,
        offlineFallback: false,
      };
    }

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} fetching ${options.source} registry`);
    }

    const payload: unknown = await response.json();
    const etag = response.headers.get("etag") ?? undefined;
    const record: MarketCacheSourceRecord = {
      url: effectiveUrl,
      etag,
      fetchedAt: now,
      payload,
    };
    writeCacheSource(options.profileDir, options.source, record);

    return {
      source: options.source,
      url: effectiveUrl,
      entries: parseRegistryPayload(payload, options.source),
      etag,
      fetchedAt: now,
      fromCache: false,
      notModified: false,
      offlineFallback: false,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (cacheMatchesUrl) {
      return {
        source: options.source,
        url: effectiveUrl,
        entries: parseRegistryPayload(cached.payload, options.source),
        etag: cached.etag,
        fetchedAt: cached.fetchedAt,
        fromCache: true,
        notModified: false,
        offlineFallback: true,
        error: message,
      };
    }
    return {
      source: options.source,
      url: effectiveUrl,
      entries: [],
      fetchedAt: now,
      fromCache: false,
      notModified: false,
      offlineFallback: false,
      error: message,
    };
  }
}

export interface FetchDualRegistryOptions {
  profileDir: string;
  settings: MarketSettings;
  force?: boolean;
  timeoutMs?: number;
  allowInsecureHttp?: boolean;
  now?: () => number;
  fetchImpl?: typeof fetch;
}

export async function fetchDualRegistry(
  options: FetchDualRegistryOptions,
): Promise<MarketListResult> {
  const [official, community] = await Promise.all([
    fetchRegistrySource({
      profileDir: options.profileDir,
      source: "official",
      url: options.settings.officialRegistryUrl,
      mirrorPrefix: options.settings.mirrorPrefix,
      ttlMs: options.settings.cacheTtlMs,
      force: options.force,
      timeoutMs: options.timeoutMs,
      allowInsecureHttp: options.allowInsecureHttp,
      now: options.now,
      fetchImpl: options.fetchImpl,
    }),
    fetchRegistrySource({
      profileDir: options.profileDir,
      source: "community-v4",
      url: options.settings.communityRegistryUrl,
      mirrorPrefix: options.settings.mirrorPrefix,
      ttlMs: options.settings.cacheTtlMs,
      force: options.force,
      timeoutMs: options.timeoutMs,
      allowInsecureHttp: options.allowInsecureHttp,
      now: options.now,
      fetchImpl: options.fetchImpl,
    }),
  ]);

  const warnings: string[] = [];
  if (official.error) {
    warnings.push(
      official.offlineFallback
        ? `official registry offline fallback: ${official.error}`
        : `official registry error: ${official.error}`,
    );
  }
  if (community.error) {
    warnings.push(
      community.offlineFallback
        ? `community-v4 registry offline fallback: ${community.error}`
        : `community-v4 registry error: ${community.error}`,
    );
  }

  return {
    entries: mergeRegistryEntries(official.entries, community.entries),
    official,
    community,
    warnings,
  };
}

export function filterRegistryEntries(
  entries: MarketRegistryEntry[],
  filter?: MarketListFilter,
): MarketRegistryEntry[] {
  if (!filter) return entries;
  const query = filter.query?.trim().toLowerCase();
  const category = filter.category?.trim().toLowerCase();
  const includeArchived = filter.includeArchived ?? true;

  return entries.filter((entry) => {
    if (filter.source && entry.source !== filter.source) return false;
    if (!includeArchived && entry.archived) return false;
    if (filter.securityProfile && entry.securityProfile !== filter.securityProfile) {
      return false;
    }
    if (category && (entry.category?.toLowerCase() ?? "") !== category) {
      return false;
    }
    if (query) {
      const haystack = [
        entry.id,
        entry.name,
        entry.description ?? "",
        entry.category ?? "",
        entry.repo ?? "",
        ...(entry.badges ?? []),
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

/**
 * Checks whether installing `entry` conflicts with any currently installed plugin
 * declared in `entry.replaces`.
 */
export function checkReplacesConflicts(
  entry: Pick<MarketRegistryEntry, "id" | "name" | "replaces">,
  installedPlugins: InstalledPluginInfo[],
): ReplacesConflict[] {
  const replaces = entry.replaces;
  if (!replaces || replaces.length === 0 || installedPlugins.length === 0) {
    return [];
  }

  const installedByLowerId = new Map<string, InstalledPluginInfo>();
  for (const plugin of installedPlugins) {
    installedByLowerId.set(plugin.id.toLowerCase(), plugin);
  }

  const conflicts: ReplacesConflict[] = [];
  const seen = new Set<string>();
  for (const target of replaces) {
    const key = target.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    const match = installedByLowerId.get(key);
    if (match) {
      seen.add(key);
      conflicts.push({
        targetId: match.id,
        installedVersion: match.version,
        replacedBy: entry.id,
        replacedByName: entry.name,
      });
    }
  }
  return conflicts;
}

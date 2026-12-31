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
import { classifyPermissionTier } from "@y7nt/sdk";
import type {
  InstalledPluginInfo,
  MarketCacheFile,
  MarketCacheSourceRecord,
  MarketErrorCode,
  MarketFetchAttempt,
  MarketListFilter,
  MarketListResult,
  MarketMirrorPreset,
  MarketPermissionTier,
  MarketRegistryEntry,
  MarketSecurityProfile,
  MarketSettings,
  MarketSource,
  MarketSourceFetchResult,
  MirrorPresetKey,
  ReplacesConflict,
} from "./types";

export const DEFAULT_OFFICIAL_REGISTRY_URL =
  "https://raw.githubusercontent.com/psenY/Y7NT-Plugins/main/registry.json";

export const DEFAULT_COMMUNITY_REGISTRY_URL =
  "https://raw.githubusercontent.com/LiteLoaderQQNT/LiteLoaderQQNT-Plugin-List/v4/plugins.json";

export const DEFAULT_CACHE_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_FETCH_TIMEOUT_MS = 15_000;
export const MAX_REGISTRY_REDIRECTS = 5;
export const MAX_REGISTRY_JSON_BYTES = 10 * 1024 * 1024;
export const MARKET_CACHE_FILENAME = "y7nt-market-cache.json";

export const MIRROR_PRESETS: Readonly<Record<MirrorPresetKey, string>> = {
  direct: "",
  "gh-proxy": "https://gh-proxy.com/",
  ghfast: "https://ghfast.top/",
  "ghproxy-net": "https://ghproxy.net/",
};

export const MIRROR_PRESET_ORDER: readonly MirrorPresetKey[] = [
  "direct",
  "gh-proxy",
  "ghfast",
  "ghproxy-net",
];

const MIRRORABLE_GITHUB_HOSTS = new Set<string>([
  "github.com",
  "raw.githubusercontent.com",
  "codeload.github.com",
  "objects.githubusercontent.com",
]);

const VALID_SECURITY_PROFILES = new Set<MarketSecurityProfile>([
  "safe",
  "bot",
  "elevated",
  "kernel",
]);

const VALID_PERMISSION_TIERS = new Set<MarketPermissionTier>([
  "safe",
  "elevated",
  "kernel",
]);

const TIER_RANK: Readonly<Record<MarketPermissionTier, number>> = {
  safe: 0,
  elevated: 1,
  kernel: 2,
};

export class MarketError extends Error {
  readonly code: MarketErrorCode;
  readonly status?: number;
  attempts?: MarketFetchAttempt[];
  rolledBack?: boolean;
  conflicts?: ReplacesConflict[];

  constructor(
    code: MarketErrorCode,
    message: string,
    options?: {
      status?: number;
      attempts?: MarketFetchAttempt[];
      rolledBack?: boolean;
      conflicts?: ReplacesConflict[];
    },
  ) {
    super(message);
    this.name = "MarketError";
    this.code = code;
    this.status = options?.status;
    this.attempts = options?.attempts;
    this.rolledBack = options?.rolledBack;
    this.conflicts = options?.conflicts;
  }
}

export class HttpStatusError extends MarketError {
  declare readonly status: number;

  constructor(status: number, message: string) {
    super(status === 404 ? "ERR_HTTP_404" : "ERR_HTTP_STATUS", message, { status });
    this.name = "HttpStatusError";
  }
}

export function classifyMarketErrorCode(err: unknown): MarketErrorCode {
  if (err instanceof HttpStatusError) {
    return err.status === 404 ? "ERR_HTTP_404" : "ERR_HTTP_STATUS";
  }
  if (err instanceof MarketError) {
    return err.code;
  }
  if (err && typeof err === "object" && "name" in err && (err as { name?: unknown }).name === "TimeoutError") {
    return "ERR_TIMEOUT";
  }
  if (err && typeof err === "object" && "name" in err && (err as { name?: unknown }).name === "AbortError") {
    return "ERR_TIMEOUT";
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/SHA-256 mismatch/i.test(msg)) return "ERR_SHA256_MISMATCH";
  if (/Missing required SHA-256|without a valid SHA-256|Invalid SHA-256/i.test(msg)) {
    return "ERR_SHA256_MISSING";
  }
  if (/manifest/i.test(msg)) return "ERR_INVALID_MANIFEST";
  if (/Invalid plugin id/i.test(msg)) return "ERR_INVALID_PLUGIN_ID";
  if (/not a valid ZIP/i.test(msg)) return "ERR_NOT_ZIP";
  if (/HTTP 404\b/i.test(msg)) return "ERR_HTTP_404";
  if (/^HTTP \d{3}\b/i.test(msg)) return "ERR_HTTP_STATUS";
  if (/timeout|timed out/i.test(msg)) return "ERR_TIMEOUT";
  if (/Invalid registry payload|Invalid JSON/i.test(msg)) return "ERR_INVALID_PAYLOAD";
  if (/exceeds maximum/i.test(msg)) return "ERR_SIZE_LIMIT";
  if (/Too many redirects/i.test(msg)) return "ERR_REDIRECT_LIMIT";
  if (/Unsupported URL scheme|Insecure http:\/\//i.test(msg)) return "ERR_INVALID_URL";
  return "ERR_NETWORK";
}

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
 * Resolves a mirror preset key (`direct`, `gh-proxy`, `ghfast`, `ghproxy-net`)
 * or validates a custom mirror URL (`https://`, or loopback `http://` for tests).
 */
export function resolveMirrorPrefix(input: string): string {
  const trimmed = typeof input === "string" ? input.trim() : "";
  if (trimmed.length === 0) {
    return "";
  }
  const lower = trimmed.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(MIRROR_PRESETS, lower)) {
    return MIRROR_PRESETS[lower as MirrorPresetKey];
  }
  const parsed = validateHttpUrl(trimmed, false);
  const clean = parsed.toString().replace(/\/+$/, "");
  return `${clean}/`;
}

export function detectMirrorPreset(mirrorPrefix: string): MarketMirrorPreset {
  const trimmed = mirrorPrefix.trim();
  if (trimmed.length === 0) {
    return "direct";
  }
  const normalized = `${trimmed.replace(/\/+$/, "")}/`;
  for (const key of MIRROR_PRESET_ORDER) {
    if (key === "direct") continue;
    if (MIRROR_PRESETS[key].toLowerCase() === normalized.toLowerCase()) {
      return key;
    }
  }
  return "custom";
}

export interface MirrorCandidate {
  label: string;
  prefix: string;
}

/**
 * Builds the ordered list of mirror candidates starting with the primary mirror.
 * When `autoFallback` is enabled, remaining presets (or custom `fallbackMirrors`) follow.
 */
export function buildMirrorCandidates(
  primaryInput: string,
  autoFallback: boolean,
  fallbackMirrors?: readonly string[],
): MirrorCandidate[] {
  const primaryPrefix = resolveMirrorPrefix(primaryInput);
  const primaryPreset = detectMirrorPreset(primaryPrefix);
  const candidates: MirrorCandidate[] = [
    {
      label: primaryPreset === "custom" ? primaryPrefix : primaryPreset,
      prefix: primaryPrefix,
    },
  ];
  const seen = new Set<string>([primaryPrefix.toLowerCase()]);

  if (!autoFallback) {
    return candidates;
  }

  const extras = fallbackMirrors ?? MIRROR_PRESET_ORDER;
  for (const raw of extras) {
    const prefix = resolveMirrorPrefix(raw);
    const key = prefix.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const preset = detectMirrorPreset(prefix);
    candidates.push({
      label: preset === "custom" ? prefix : preset,
      prefix,
    });
  }

  return candidates;
}

/**
 * Determines whether an error should trigger fallback to the next mirror candidate.
 * Never falls back on SHA-256 mismatch, URL/security validation failures, or 4xx
 * responses other than 408 (Request Timeout) and 429 (Too Many Requests).
 */
export function isFallbackEligibleError(err: unknown): boolean {
  if (err instanceof HttpStatusError) {
    return err.status >= 500 || err.status === 408 || err.status === 429;
  }
  if (err instanceof MarketError) {
    return (
      err.code === "ERR_NOT_ZIP" ||
      err.code === "ERR_NETWORK" ||
      err.code === "ERR_TIMEOUT"
    );
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (
    /SHA-256|Unsupported URL scheme|Insecure http:\/\/|Too many redirects|exceeds maximum|Invalid registry payload|Invalid JSON|Zip-Slip|symlink|Invalid plugin id/i.test(
      msg,
    )
  ) {
    return false;
  }
  const httpMatch = /^HTTP (\d{3})\b/.exec(msg);
  if (httpMatch) {
    const status = Number(httpMatch[1]);
    return status >= 500 || status === 408 || status === 429;
  }
  return true;
}

/**
 * Applies a mirror/proxy preset or custom URL prefix to GitHub download/raw URLs
 * (`github.com`, `raw.githubusercontent.com`, `codeload.github.com`,
 * `objects.githubusercontent.com`), preventing double-prefixing, leaving loopback
 * URLs untouched, and rejecting invalid schemes or public `http://` prefixes.
 */
export function applyMirrorPrefix(rawUrl: string, mirrorPrefix = ""): string {
  const normalizedUrl = rawUrl.trim();
  const parsed = new URL(normalizedUrl);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Unsupported URL scheme "${parsed.protocol}" in applyMirrorPrefix.`);
  }

  const resolvedPrefix = resolveMirrorPrefix(mirrorPrefix);
  if (resolvedPrefix.length === 0) {
    return normalizedUrl;
  }

  if (isLoopbackHostname(parsed.hostname)) {
    return normalizedUrl;
  }

  const prefixUrl = new URL(resolvedPrefix);
  const normalizedPrefix = resolvedPrefix.replace(/\/+$/, "");

  if (
    normalizedUrl.startsWith(`${normalizedPrefix}/`) ||
    (parsed.origin === prefixUrl.origin && /^\/https?:\/\//i.test(parsed.pathname))
  ) {
    return normalizedUrl;
  }

  if (MIRRORABLE_GITHUB_HOSTS.has(parsed.hostname.toLowerCase())) {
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

function parsePermissionTier(value: unknown): MarketPermissionTier | undefined {
  if (typeof value !== "string") return undefined;
  const lower = value.trim().toLowerCase() as MarketPermissionTier;
  return VALID_PERMISSION_TIERS.has(lower) ? lower : undefined;
}

function maxTier(
  a: MarketPermissionTier | undefined,
  b: MarketPermissionTier | undefined,
): MarketPermissionTier | undefined {
  if (!a) return b;
  if (!b) return a;
  return TIER_RANK[a] >= TIER_RANK[b] ? a : b;
}

function deriveOfficialTier(
  rawTier: unknown,
  securityProfile: MarketSecurityProfile | undefined,
  permissions: string[] | undefined,
): MarketPermissionTier | undefined {
  let tier = parsePermissionTier(rawTier);

  if (securityProfile === "bot" || securityProfile === "kernel") {
    tier = maxTier(tier, "kernel");
  } else if (securityProfile === "elevated") {
    tier = maxTier(tier, "elevated");
  } else if (securityProfile === "safe") {
    tier = maxTier(tier, "safe");
  }

  if (permissions && permissions.length > 0) {
    for (const perm of permissions) {
      tier = maxTier(tier, classifyPermissionTier(perm));
    }
  }

  return tier;
}

function buildBadges(entry: {
  source: MarketSource;
  archived?: boolean;
  tier?: MarketPermissionTier;
  securityProfile?: MarketSecurityProfile;
  risks?: string[];
}): string[] {
  const badges: string[] = [entry.source];
  if (entry.archived) {
    badges.push("archived");
  }
  if (
    entry.tier === "kernel" ||
    entry.securityProfile === "kernel" ||
    entry.securityProfile === "bot"
  ) {
    if (!badges.includes("kernel")) {
      badges.push("kernel");
    }
  } else if (
    entry.tier === "elevated" ||
    entry.securityProfile === "elevated"
  ) {
    if (!badges.includes("elevated")) {
      badges.push("elevated");
    }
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
  const permissions = asStringArray(obj.permissions);
  const replaces = asStringArray(obj.replaces);
  const tier =
    source === "official"
      ? deriveOfficialTier(obj.tier, securityProfile, permissions)
      : undefined;

  let zipUrl =
    asString(obj.zipUrl) ??
    asString(obj.zip_url) ??
    asString(obj.downloadUrl) ??
    asString(obj.download_url);
  let fallbackZipUrls: string[] | undefined;
  const explicitBranch = asString(obj.branch);
  if (!zipUrl && source === "community-v4" && repo && /^[^/\s]+\/[^/\s]+$/.test(repo)) {
    const branch = explicitBranch ?? "main";
    zipUrl = `https://github.com/${repo}/archive/refs/heads/${encodeURIComponent(branch)}.zip`;
    if (!explicitBranch) {
      fallbackZipUrls = [
        `https://github.com/${repo}/archive/refs/heads/master.zip`,
      ];
    }
  }
  if (!fallbackZipUrls) {
    const rawFallbacks = asStringArray(obj.fallbackZipUrls);
    if (rawFallbacks && rawFallbacks.length > 0) {
      fallbackZipUrls = rawFallbacks;
    }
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
    ...(fallbackZipUrls ? { fallbackZipUrls } : {}),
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
  autoFallbackMirror?: boolean;
  fallbackMirrors?: readonly string[];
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

function isValidRegistryPayload(payload: unknown): boolean {
  if (Array.isArray(payload)) {
    return true;
  }
  if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    return (
      Array.isArray(obj.plugins) ||
      Array.isArray(obj.entries) ||
      Array.isArray(obj.items)
    );
  }
  return false;
}

function stripIfNoneMatch(headers: Record<string, string>): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === "if-none-match") continue;
    next[k] = v;
  }
  return next;
}

async function readJsonResponseWithCap(
  response: Response,
  maxBytes: number,
  source: MarketSource,
): Promise<unknown> {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(
        `Registry response exceeds maximum allowed size (${declared} > ${maxBytes} bytes).`,
      );
    }
  }

  let buf: Buffer;
  if (!response.body) {
    const ab = await response.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw new Error(
        `Registry response exceeds maximum allowed size (${ab.byteLength} > ${maxBytes} bytes).`,
      );
    }
    buf = Buffer.from(ab);
  } else {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel("Registry response exceeded maximum size limit");
          throw new Error(
            `Registry response exceeds maximum allowed size (>${maxBytes} bytes).`,
          );
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    buf = Buffer.concat(chunks, total);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(buf.toString("utf8"));
  } catch (err) {
    throw new Error(
      `Invalid JSON in ${source} registry response: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!isValidRegistryPayload(payload)) {
    throw new Error(
      `Invalid registry payload for ${source}: expected array or object with plugins/entries/items array.`,
    );
  }

  return payload;
}

async function fetchJsonWithRedirects(
  initialUrl: string,
  headers: Record<string, string>,
  options: {
    timeoutMs: number;
    allowInsecureHttp: boolean;
    fetchImpl: typeof fetch;
    mirrorPrefix?: string;
    force?: boolean;
  },
): Promise<Response> {
  let currentUrl = validateHttpUrl(initialUrl, options.allowInsecureHttp).toString();
  let currentHeaders = headers;
  let redirects = 0;

  while (true) {
    const fetchInit: RequestInit = {
      method: "GET",
      headers: currentHeaders,
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs),
      ...(options.force ? { cache: "no-store" } : {}),
    };
    const res = await options.fetchImpl(currentUrl, fetchInit);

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
    const resolvedNext = new URL(location, currentUrl).toString();
    const rewrittenNext = options.mirrorPrefix
      ? applyMirrorPrefix(resolvedNext, options.mirrorPrefix)
      : resolvedNext;
    currentUrl = validateHttpUrl(rewrittenNext, options.allowInsecureHttp).toString();
    currentHeaders = stripIfNoneMatch(currentHeaders);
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
  const autoFallback = options.autoFallbackMirror ?? true;

  const canonicalUrl = options.url.trim();
  validateHttpUrl(canonicalUrl, allowInsecureHttp);

  const candidates = buildMirrorCandidates(
    options.mirrorPrefix ?? "",
    autoFallback,
    options.fallbackMirrors,
  );
  const primary = candidates[0] ?? { label: "direct", prefix: "" };
  const primaryEffectiveUrl = applyMirrorPrefix(canonicalUrl, primary.prefix);
  validateHttpUrl(primaryEffectiveUrl, allowInsecureHttp);

  const isForce = Boolean(options.force);
  const cache = isForce ? undefined : readCacheFile(options.profileDir);
  const cached = cache?.sources[options.source];
  const cacheMatchesCanonical =
    cached !== undefined &&
    ((cached.canonicalUrl ?? cached.url) === canonicalUrl ||
      cached.url === primaryEffectiveUrl);

  if (
    !isForce &&
    cacheMatchesCanonical &&
    now - cached.fetchedAt < ttlMs &&
    now >= cached.fetchedAt
  ) {
    return {
      source: options.source,
      url: primaryEffectiveUrl,
      entries: parseRegistryPayload(cached.payload, options.source),
      etag:
        cached.etags?.[primaryEffectiveUrl] ??
        (cached.url === primaryEffectiveUrl ? cached.etag : undefined),
      fetchedAt: cached.fetchedAt,
      fromCache: true,
      notModified: false,
      offlineFallback: false,
      usedMirror: primary.label,
    };
  }

  let lastError: string | undefined;
  let lastErrorCode: MarketErrorCode | undefined;
  let lastEffectiveUrl = primaryEffectiveUrl;
  let lastMirrorLabel = primary.label;
  const attempts: MarketFetchAttempt[] = [];

  const isTargetLoopback = isLoopbackHostname(new URL(canonicalUrl).hostname);
  const effectiveCandidates =
    isTargetLoopback && !options.fallbackMirrors ? [primary] : candidates;

  for (const candidate of effectiveCandidates) {
    const effectiveUrl = applyMirrorPrefix(canonicalUrl, candidate.prefix);
    validateHttpUrl(effectiveUrl, allowInsecureHttp);
    lastEffectiveUrl = effectiveUrl;
    lastMirrorLabel = candidate.label;

    const cachedEtag =
      !isForce && cacheMatchesCanonical
        ? (cached.etags?.[effectiveUrl] ??
          (cached.url === effectiveUrl ? cached.etag : undefined))
        : undefined;

    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (isForce) {
      headers["Cache-Control"] = "no-cache";
    } else if (cachedEtag) {
      headers["If-None-Match"] = cachedEtag;
    }

    const startMs = Date.now();
    try {
      const response = await fetchJsonWithRedirects(effectiveUrl, headers, {
        timeoutMs,
        allowInsecureHttp,
        fetchImpl,
        mirrorPrefix: candidate.prefix,
        force: isForce,
      });

      if (!isForce && response.status === 304 && cacheMatchesCanonical) {
        const nextEtag = response.headers.get("etag") ?? cachedEtag;
        const nextEtags: Record<string, string> = { ...(cached.etags ?? {}) };
        if (nextEtag) {
          nextEtags[effectiveUrl] = nextEtag;
        }
        const refreshedRecord: MarketCacheSourceRecord = {
          url: effectiveUrl,
          canonicalUrl,
          etag: nextEtag,
          etags: nextEtags,
          fetchedAt: now,
          payload: cached.payload,
        };
        writeCacheSource(options.profileDir, options.source, refreshedRecord);
        const result: MarketSourceFetchResult & { fallbackUsed?: boolean } = {
          source: options.source,
          url: effectiveUrl,
          entries: parseRegistryPayload(cached.payload, options.source),
          etag: nextEtag,
          fetchedAt: now,
          fromCache: true,
          notModified: true,
          offlineFallback: false,
          usedMirror: candidate.label,
          fallbackUsed: candidate.label !== primary.label,
          ...(attempts.length > 0 ? { attempts } : {}),
        };
        return result;
      }

      if (!response.ok) {
        throw new HttpStatusError(
          response.status,
          `HTTP ${response.status} fetching ${options.source} registry`,
        );
      }

      const payload = await readJsonResponseWithCap(
        response,
        MAX_REGISTRY_JSON_BYTES,
        options.source,
      );
      const etag = response.headers.get("etag") ?? undefined;
      const nextEtags: Record<string, string> =
        !isForce && cacheMatchesCanonical ? { ...(cached.etags ?? {}) } : {};
      if (etag) {
        nextEtags[effectiveUrl] = etag;
      }
      const record: MarketCacheSourceRecord = {
        url: effectiveUrl,
        canonicalUrl,
        etag,
        etags: nextEtags,
        fetchedAt: now,
        payload,
      };
      writeCacheSource(options.profileDir, options.source, record);

      const result: MarketSourceFetchResult & { fallbackUsed?: boolean } = {
        source: options.source,
        url: effectiveUrl,
        entries: parseRegistryPayload(payload, options.source),
        etag,
        fetchedAt: now,
        fromCache: false,
        notModified: false,
        offlineFallback: false,
        usedMirror: candidate.label,
        fallbackUsed: candidate.label !== primary.label,
        ...(attempts.length > 0 ? { attempts } : {}),
      };
      return result;
    } catch (err) {
      const durationMs = Math.max(0, Date.now() - startMs);
      const status = err instanceof HttpStatusError ? err.status : undefined;
      const errorCode = classifyMarketErrorCode(err);
      lastError = err instanceof Error ? err.message : String(err);
      lastErrorCode = errorCode;
      attempts.push({
        mirror: candidate.label,
        url: effectiveUrl,
        ...(status !== undefined ? { status } : {}),
        error: lastError,
        errorCode,
        durationMs,
      });
      if (!isFallbackEligibleError(err)) {
        break;
      }
    }
  }

  const fallbackCached = isForce
    ? readCacheFile(options.profileDir).sources[options.source]
    : cached;
  const fallbackMatchesCanonical =
    fallbackCached !== undefined &&
    ((fallbackCached.canonicalUrl ?? fallbackCached.url) === canonicalUrl ||
      fallbackCached.url === primaryEffectiveUrl);

  if (fallbackMatchesCanonical && fallbackCached) {
    const result: MarketSourceFetchResult & { fallbackUsed?: boolean } = {
      source: options.source,
      url: lastEffectiveUrl,
      entries: parseRegistryPayload(fallbackCached.payload, options.source),
      etag:
        fallbackCached.etags?.[primaryEffectiveUrl] ??
        (fallbackCached.url === primaryEffectiveUrl ? fallbackCached.etag : undefined),
      fetchedAt: fallbackCached.fetchedAt,
      fromCache: true,
      notModified: false,
      offlineFallback: true,
      usedMirror: lastMirrorLabel,
      fallbackUsed: lastMirrorLabel !== primary.label,
      error: lastError,
      errorCode: lastErrorCode,
      attempts,
    };
    return result;
  }
  const result: MarketSourceFetchResult & { fallbackUsed?: boolean } = {
    source: options.source,
    url: lastEffectiveUrl,
    entries: [],
    fetchedAt: now,
    fromCache: false,
    notModified: false,
    offlineFallback: false,
    usedMirror: lastMirrorLabel,
    fallbackUsed: lastMirrorLabel !== primary.label,
    error: lastError,
    errorCode: lastErrorCode,
    attempts,
  };
  return result;
}

export interface DualRegistryResult extends MarketListResult {
  usedMirror?: string;
  fallbackUsed?: boolean;
  checkedAt?: number;
  offlineFallback?: boolean;
}

export interface FetchDualRegistryOptions {
  profileDir: string;
  settings: MarketSettings;
  force?: boolean;
  timeoutMs?: number;
  allowInsecureHttp?: boolean;
  fallbackMirrors?: readonly string[];
  now?: () => number;
  fetchImpl?: typeof fetch;
}

export async function fetchDualRegistry(
  options: FetchDualRegistryOptions,
): Promise<DualRegistryResult> {
  const [official, community] = await Promise.all([
    fetchRegistrySource({
      profileDir: options.profileDir,
      source: "official",
      url: options.settings.officialRegistryUrl,
      mirrorPrefix: options.settings.mirrorPrefix,
      autoFallbackMirror: options.settings.autoFallbackMirror,
      fallbackMirrors: options.fallbackMirrors,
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
      autoFallbackMirror: options.settings.autoFallbackMirror,
      fallbackMirrors: options.fallbackMirrors,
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

  const officialMeta = official as MarketSourceFetchResult & { fallbackUsed?: boolean };
  const communityMeta = community as MarketSourceFetchResult & { fallbackUsed?: boolean };
  const officialSucceeded = !official.error && !official.offlineFallback;
  const communitySucceeded = !community.error && !community.offlineFallback;
  const usedMirror = officialSucceeded
    ? (officialMeta.usedMirror ?? "")
    : communitySucceeded
      ? (communityMeta.usedMirror ?? "")
      : (officialMeta.usedMirror ?? communityMeta.usedMirror ?? "");
  const fallbackUsed = Boolean(officialMeta.fallbackUsed || communityMeta.fallbackUsed);
  const checkedAt = Math.max(official.fetchedAt || 0, community.fetchedAt || 0);
  const offlineFallback = Boolean(official.offlineFallback || community.offlineFallback);

  return {
    entries: mergeRegistryEntries(official.entries, community.entries),
    official,
    community,
    warnings,
    usedMirror,
    fallbackUsed,
    checkedAt,
    offlineFallback,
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
    if (plugin.disabled === true) continue;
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

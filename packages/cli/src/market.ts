/**
 * `y7nt market list`: browse official (`psenY/Y7NT-Plugins`) or community
 * (`LiteLoaderQQNT-Plugin-List` v4) plugin registries with mirror presets and
 * automatic mirror fallback. Zero external runtime dependencies.
 */

import { classifyPermissionTier } from "./permissions";
import { DEFAULT_OFFICIAL_REGISTRY_URL, fetchWithMirrorFallback } from "./plugin";

export const DEFAULT_COMMUNITY_REGISTRY_URL =
  "https://raw.githubusercontent.com/LiteLoaderQQNT/LiteLoaderQQNT-Plugin-List/v4/plugins.json";

const MAX_REGISTRY_JSON_BYTES = 10 * 1024 * 1024; // 10 MiB

export type MarketCliSource = "official" | "community";
export type MarketNotableTier = "elevated" | "kernel";

export interface MarketListEntry {
  source: "official" | "community-v4";
  id: string;
  version: string;
  name: string;
  description?: string;
  category?: string;
  /**
   * Only populated for official plugins whose manifest requires elevated (Tier 1)
   * or kernel (Tier 2) approval. Tier 0 and community entries omit this field
   * (never emits a misleading "safe" badge).
   */
  tier?: MarketNotableTier;
  replaces: string[];
  archived?: boolean;
  author?: string;
  license?: string;
  repo?: string;
}

export interface MarketListOptions {
  source?: string;
  mirror?: string;
  autoFallbackMirror?: boolean;
  fallbackMirrors?: readonly string[];
  registry?: string;
  category?: string;
  allowInsecureHttp?: boolean;
}

export interface MarketListResult {
  source: MarketCliSource;
  registryUrl: string;
  usedMirror: string;
  category?: string;
  totalCount: number;
  entries: MarketListEntry[];
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const s = asNonEmptyString(item);
    if (s) out.push(s);
  }
  return out;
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

function deriveNotableOfficialTier(obj: Readonly<Record<string, unknown>>): MarketNotableTier | undefined {
  let rank = 0;
  const rawTier = asNonEmptyString(obj.tier)?.toLowerCase();
  if (rawTier === "kernel") rank = Math.max(rank, 2);
  else if (rawTier === "elevated") rank = Math.max(rank, 1);

  const rawProfile = asNonEmptyString(obj.securityProfile ?? obj.security_profile)?.toLowerCase();
  if (rawProfile === "kernel" || rawProfile === "bot") rank = Math.max(rank, 2);
  else if (rawProfile === "elevated") rank = Math.max(rank, 1);

  const perms = asStringArray(obj.permissions);
  for (const perm of perms) {
    const pt = classifyPermissionTier(perm);
    if (pt === "kernel") rank = Math.max(rank, 2);
    else if (pt === "elevated") rank = Math.max(rank, 1);
  }

  if (rank >= 2) return "kernel";
  if (rank === 1) return "elevated";
  return undefined;
}

function extractRawEntries(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    if (Array.isArray(obj.plugins)) return obj.plugins;
    if (Array.isArray(obj.entries)) return obj.entries;
    if (Array.isArray(obj.items)) return obj.items;
  }
  return [];
}

export function normalizeMarketSource(raw?: string): MarketCliSource {
  const normalized = (raw ?? "official").trim().toLowerCase();
  if (normalized === "" || normalized === "official") return "official";
  if (normalized === "community" || normalized === "community-v4") return "community";
  throw new Error(`Invalid --source value "${raw}". Expected "official" or "community".`);
}

export function parseMarketRegistryPayload(
  payload: unknown,
  source: MarketCliSource,
): MarketListEntry[] {
  const registrySource: "official" | "community-v4" =
    source === "official" ? "official" : "community-v4";
  const rawItems = extractRawEntries(payload);
  const entries: MarketListEntry[] = [];

  for (const raw of rawItems) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const obj = raw as Record<string, unknown>;
    const repo = asNonEmptyString(obj.repo) ?? asNonEmptyString(obj.repository);
    const rawId =
      asNonEmptyString(obj.id) ??
      asNonEmptyString(obj.slug) ??
      (registrySource === "community-v4" && repo ? sanitizeCommunityId(repo) : undefined);
    if (!rawId) continue;

    const id = registrySource === "community-v4" ? sanitizeCommunityId(rawId) : rawId;
    const fallbackName = repo && repo.includes("/") ? (repo.split("/").pop() ?? id) : id;
    const name = asNonEmptyString(obj.name) ?? fallbackName;
    const version = asNonEmptyString(obj.version) ?? "0.0.0";
    const description = asNonEmptyString(obj.description);
    const category = asNonEmptyString(obj.category) ?? asNonEmptyString(obj.type);
    const replaces = asStringArray(obj.replaces);
    const tier =
      registrySource === "official" ? deriveNotableOfficialTier(obj) : undefined;
    const author =
      asNonEmptyString(obj.author) ??
      (obj.author && typeof obj.author === "object"
        ? asNonEmptyString((obj.author as Record<string, unknown>).name)
        : undefined);
    const license = asNonEmptyString(obj.license);

    entries.push({
      source: registrySource,
      id,
      version,
      name,
      ...(description ? { description } : {}),
      ...(category ? { category } : {}),
      ...(tier ? { tier } : {}),
      replaces,
      ...(obj.archived ? { archived: true } : {}),
      ...(author ? { author } : {}),
      ...(license ? { license } : {}),
      ...(repo ? { repo } : {}),
    });
  }

  return entries;
}

export async function listMarketPlugins(
  options: MarketListOptions = {},
): Promise<MarketListResult> {
  const source = normalizeMarketSource(options.source);
  const registryUrl =
    options.registry?.trim() ||
    (source === "official" ? DEFAULT_OFFICIAL_REGISTRY_URL : DEFAULT_COMMUNITY_REGISTRY_URL);

  const { buffer, usedMirror } = await fetchWithMirrorFallback(registryUrl, {
    mirror: options.mirror,
    autoFallbackMirror: options.autoFallbackMirror,
    fallbackMirrors: options.fallbackMirrors,
    allowInsecureHttp: options.allowInsecureHttp,
    maxBytes: MAX_REGISTRY_JSON_BYTES,
  });

  let payload: unknown;
  try {
    payload = JSON.parse(buffer.toString("utf8")) as unknown;
  } catch (err) {
    throw new Error(
      `Invalid ${source} registry JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const allEntries = parseMarketRegistryPayload(payload, source);
  const categoryFilter = asNonEmptyString(options.category);
  const entries = categoryFilter
    ? allEntries.filter(
        (e) => e.category?.toLowerCase() === categoryFilter.toLowerCase(),
      )
    : allEntries;

  return {
    source,
    registryUrl,
    usedMirror,
    ...(categoryFilter ? { category: categoryFilter } : {}),
    totalCount: entries.length,
    entries,
  };
}

export function formatMarketList(result: MarketListResult): string {
  const sourceLabel =
    result.source === "official"
      ? "official (psenY/Y7NT-Plugins)"
      : "community (LiteLoaderQQNT-Plugin-List v4)";
  const lines = [
    `Y7NT Market — ${sourceLabel} (${result.totalCount})`,
    `Mirror : ${result.usedMirror}`,
    `Source : ${result.registryUrl}`,
  ];
  if (result.category) {
    lines.push(`Filter : category=${result.category}`);
  }
  if (result.entries.length === 0) {
    lines.push("  (no plugins matched)");
    return lines.join("\n");
  }
  for (const entry of result.entries) {
    const tags: string[] = [];
    if (entry.tier) {
      tags.push(`tier:${entry.tier}`);
    }
    if (entry.archived) {
      tags.push("archived");
    }
    const replacesNote =
      entry.replaces.length > 0 ? ` replaces=[${entry.replaces.join(", ")}]` : "";
    const tagText = tags.length > 0 ? ` [${tags.join(", ")}]` : "";
    lines.push(
      `  - ${entry.id} v${entry.version} — ${entry.name}${tagText}${replacesNote}`,
    );
  }
  return lines.join("\n");
}

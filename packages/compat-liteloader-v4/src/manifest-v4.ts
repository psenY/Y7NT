/**
 * LiteLoaderQQNT manifest v4 parser, validator, dependency sorter, and
 * converter to Y7NT Manifest vNext records.
 *
 * Clean-room MIT implementation.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type {
  ManifestVNext,
  PluginPlatform,
  PluginPermission,
} from "@y7nt/sdk";

export type LiteLoaderPluginType = "extension" | "theme" | "framework";

export type LiteLoaderPlatform =
  | "win32"
  | "windows"
  | "linux"
  | "darwin"
  | "macos";

export interface LiteLoaderInjects {
  main?: string;
  preload?: string;
  renderer?: string;
}

export interface LiteLoaderAuthor {
  name: string;
  link?: string;
}

export interface LiteLoaderRepository {
  repo?: string;
  branch?: string;
  release?: {
    tag?: string;
    name?: string;
  };
}

export interface LiteLoaderManifestV4 {
  manifest_version: 4;
  type: LiteLoaderPluginType;
  name: string;
  slug: string;
  description?: string;
  version: string;
  icon?: string | null;
  thumb?: string | null;
  thumbnail?: string | null;
  authors?: LiteLoaderAuthor[];
  dependencies?: string[];
  permissions?: string[];
  platform: LiteLoaderPlatform[];
  injects?: LiteLoaderInjects;
  repository?: LiteLoaderRepository;
}

export interface LiteLoaderPluginPaths {
  plugin: string;
  data: string;
  injects: {
    main: string | null;
    preload: string | null;
    renderer: string | null;
  };
}

export interface LiteLoaderPluginRecord {
  manifest: LiteLoaderManifestV4;
  path: LiteLoaderPluginPaths;
  disabled: boolean;
  incompatible: boolean;
  y7ntManifest: ManifestVNext;
}

export interface PluginDiscoveryWarning {
  dir: string;
  reason: string;
}

export interface DiscoverPluginsOptions {
  /** Override current Node platform (default: `process.platform`). */
  platform?: NodeJS.Platform;
  /** Slugs explicitly disabled by host configuration. */
  disabledSlugs?: ReadonlySet<string> | readonly string[];
  /** Slugs provided virtually by the host runtime (e.g. `ipc_interceptor`). */
  virtualDependencies?: ReadonlySet<string> | readonly string[];
}

export interface DiscoverPluginsResult {
  /** Valid discovered plugins sorted in topological dependency order. */
  plugins: LiteLoaderPluginRecord[];
  /** Non-fatal discovery or manifest warnings. */
  warnings: PluginDiscoveryWarning[];
  /** Slugs detected in dependency cycles (if any). */
  cycles: string[][];
}

export class LiteLoaderManifestError extends Error {
  public readonly sourcePath?: string;

  constructor(message: string, sourcePath?: string) {
    super(sourcePath ? `${message} (${sourcePath})` : message);
    this.name = "LiteLoaderManifestError";
    this.sourcePath = sourcePath;
  }
}

const VALID_TYPES = new Set<string>(["extension", "theme", "framework"]);
const VALID_PLATFORMS = new Set<string>([
  "win32",
  "windows",
  "linux",
  "darwin",
  "macos",
]);

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Normalizes a LiteLoader platform label into a Y7NT `PluginPlatform`.
 */
export function normalizePlatform(platform: LiteLoaderPlatform): PluginPlatform {
  switch (platform) {
    case "windows":
    case "win32":
      return "win32";
    case "macos":
    case "darwin":
      return "darwin";
    case "linux":
      return "linux";
  }
}

/**
 * Normalizes a LiteLoader slug into a valid Manifest vNext `id`.
 */
export function normalizeSlugToPluginId(slug: string): string {
  const lowered = slug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+/g, "-");
  return lowered.length > 0 ? lowered.slice(0, 128) : "llqqnt-plugin";
}

/**
 * Parses and validates an untrusted JSON object as a LiteLoaderQQNT v4 manifest.
 */
export function parseManifestV4(
  raw: unknown,
  sourcePath?: string,
): LiteLoaderManifestV4 {
  if (!isPlainObject(raw)) {
    throw new LiteLoaderManifestError("Manifest must be a JSON object", sourcePath);
  }

  if (raw.manifest_version !== 4) {
    throw new LiteLoaderManifestError(
      `Unsupported manifest_version: expected 4, received ${String(raw.manifest_version)}`,
      sourcePath,
    );
  }

  if (!isNonEmptyString(raw.slug)) {
    throw new LiteLoaderManifestError("Manifest missing non-empty string 'slug'", sourcePath);
  }

  if (!isNonEmptyString(raw.name)) {
    throw new LiteLoaderManifestError("Manifest missing non-empty string 'name'", sourcePath);
  }

  if (!isNonEmptyString(raw.version)) {
    throw new LiteLoaderManifestError("Manifest missing non-empty string 'version'", sourcePath);
  }

  const rawType = raw.type ?? "extension";
  if (typeof rawType !== "string" || !VALID_TYPES.has(rawType)) {
    throw new LiteLoaderManifestError(
      `Invalid plugin type "${String(rawType)}" (expected extension | theme | framework)`,
      sourcePath,
    );
  }

  if (!Array.isArray(raw.platform) || raw.platform.length === 0) {
    throw new LiteLoaderManifestError(
      "Manifest 'platform' must be a non-empty array",
      sourcePath,
    );
  }

  const platforms: LiteLoaderPlatform[] = [];
  for (const item of raw.platform) {
    if (typeof item !== "string" || !VALID_PLATFORMS.has(item)) {
      throw new LiteLoaderManifestError(
        `Unsupported platform entry "${String(item)}"`,
        sourcePath,
      );
    }
    platforms.push(item as LiteLoaderPlatform);
  }

  let dependencies: string[] | undefined;
  if (raw.dependencies !== undefined) {
    if (!Array.isArray(raw.dependencies)) {
      throw new LiteLoaderManifestError("Manifest 'dependencies' must be an array", sourcePath);
    }
    dependencies = [];
    for (const dep of raw.dependencies) {
      if (!isNonEmptyString(dep)) {
        throw new LiteLoaderManifestError(
          "Manifest 'dependencies' entries must be non-empty strings",
          sourcePath,
        );
      }
      dependencies.push(dep.trim());
    }
  }

  let permissions: string[] | undefined;
  if (Array.isArray(raw.permissions)) {
    permissions = [];
    for (const perm of raw.permissions) {
      if (isNonEmptyString(perm)) {
        permissions.push(perm.trim());
      }
    }
  }

  let injects: LiteLoaderInjects | undefined;
  if (raw.injects !== undefined) {
    if (!isPlainObject(raw.injects)) {
      throw new LiteLoaderManifestError("Manifest 'injects' must be an object", sourcePath);
    }
    injects = {};
    for (const key of ["main", "preload", "renderer"] as const) {
      const value = raw.injects[key];
      if (value === undefined || value === null || value === "") continue;
      if (typeof value !== "string") {
        throw new LiteLoaderManifestError(
          `Manifest 'injects.${key}' must be a string path`,
          sourcePath,
        );
      }
      injects[key] = value;
    }
  }

  let authors: LiteLoaderAuthor[] | undefined;
  if (Array.isArray(raw.authors)) {
    authors = [];
    for (const entry of raw.authors) {
      if (isPlainObject(entry) && isNonEmptyString(entry.name)) {
        authors.push({
          name: entry.name.trim(),
          ...(typeof entry.link === "string" ? { link: entry.link } : {}),
        });
      }
    }
  }

  let repository: LiteLoaderRepository | undefined;
  if (isPlainObject(raw.repository)) {
    repository = {
      ...(typeof raw.repository.repo === "string" ? { repo: raw.repository.repo } : {}),
      ...(typeof raw.repository.branch === "string" ? { branch: raw.repository.branch } : {}),
    };
  }

  return {
    manifest_version: 4,
    type: rawType as LiteLoaderPluginType,
    name: raw.name.trim(),
    slug: raw.slug.trim(),
    version: raw.version.trim(),
    platform: platforms,
    ...(typeof raw.description === "string" ? { description: raw.description } : {}),
    ...(raw.icon === null || typeof raw.icon === "string" ? { icon: raw.icon } : {}),
    ...(raw.thumb === null || typeof raw.thumb === "string" ? { thumb: raw.thumb } : {}),
    ...(raw.thumbnail === null || typeof raw.thumbnail === "string"
      ? { thumbnail: raw.thumbnail }
      : {}),
    ...(authors && authors.length > 0 ? { authors } : {}),
    ...(dependencies ? { dependencies } : {}),
    ...(permissions && permissions.length > 0 ? { permissions } : {}),
    ...(injects ? { injects } : {}),
    ...(repository ? { repository } : {}),
  };
}

/**
 * Reads and validates `manifest.json` from a plugin directory.
 */
export function readManifestV4(pluginDir: string): LiteLoaderManifestV4 {
  const manifestPath = join(pluginDir, "manifest.json");
  if (!existsSync(manifestPath)) {
    throw new LiteLoaderManifestError("Missing manifest.json", manifestPath);
  }
  const text = readFileSync(manifestPath, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new LiteLoaderManifestError(
      `Invalid JSON in manifest.json: ${err instanceof Error ? err.message : String(err)}`,
      manifestPath,
    );
  }
  return parseManifestV4(parsed, manifestPath);
}

/**
 * Converts a validated LiteLoader v4 manifest into a Y7NT `ManifestVNext` record.
 */
export function convertManifestV4ToVNext(
  manifest: LiteLoaderManifestV4,
  options?: { y7ntEngineRange?: string },
): ManifestVNext {
  const uniquePlatforms = Array.from(
    new Set(manifest.platform.map(normalizePlatform)),
  );

  const entry: ManifestVNext["entry"] = {};
  if (manifest.injects?.main) entry.main = manifest.injects.main;
  if (manifest.injects?.preload) entry.preload = manifest.injects.preload;
  if (manifest.injects?.renderer) entry.renderer = manifest.injects.renderer;
  if (Object.keys(entry).length === 0) {
    // Manifest vNext requires at least one entrypoint; themes may be renderer-less asset packs.
    entry.renderer = "./index.js";
  }

  const permissions = new Set<PluginPermission>([
    "fs:plugin-data",
    "storage:global",
  ]);
  if (manifest.injects?.main) {
    permissions.add("window:observe");
    permissions.add("ipc:observe");
  }
  if (manifest.injects?.preload) {
    permissions.add("preload:register");
  }
  if (manifest.dependencies?.includes("ipc_interceptor")) {
    permissions.add("ipc:transform");
  }

  const primaryAuthor = manifest.authors?.[0];
  const author = primaryAuthor
    ? {
        name: primaryAuthor.name,
        ...(primaryAuthor.link ? { url: primaryAuthor.link } : {}),
      }
    : undefined;

  return {
    manifestVersion: 2,
    id: normalizeSlugToPluginId(manifest.slug),
    name: manifest.name,
    version: manifest.version,
    ...(manifest.description ? { description: manifest.description } : {}),
    ...(author ? { author } : {}),
    ...(manifest.repository?.repo
      ? { homepage: `https://github.com/${manifest.repository.repo}` }
      : {}),
    engines: {
      y7nt: options?.y7ntEngineRange ?? ">=0.1.0",
    },
    mode: ["gui"],
    platforms: uniquePlatforms,
    entry,
    permissions: [...permissions],
    ...(manifest.dependencies && manifest.dependencies.length > 0
      ? {
          services: {
            required: [...manifest.dependencies],
          },
        }
      : {}),
  };
}

/**
 * Checks whether a manifest v4 declares compatibility with a given Node platform.
 */
export function isManifestCompatibleWithPlatform(
  manifest: LiteLoaderManifestV4,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return manifest.platform.some((p) => normalizePlatform(p) === platform);
}

/**
 * Builds a runtime `LiteLoaderPluginRecord` suitable for `LiteLoader.plugins[slug]`.
 */
export function toLiteLoaderPluginRecord(
  manifest: LiteLoaderManifestV4,
  pluginDir: string,
  dataDir: string,
  options?: {
    platform?: NodeJS.Platform;
    disabled?: boolean;
  },
): LiteLoaderPluginRecord {
  const absPlugin = resolve(pluginDir);
  const absData = resolve(dataDir);
  const incompatible = !isManifestCompatibleWithPlatform(
    manifest,
    options?.platform ?? process.platform,
  );
  const resolveInject = (rel?: string): string | null =>
    rel ? resolve(absPlugin, rel) : null;

  return {
    manifest,
    path: {
      plugin: absPlugin,
      data: absData,
      injects: {
        main: resolveInject(manifest.injects?.main),
        preload: resolveInject(manifest.injects?.preload),
        renderer: resolveInject(manifest.injects?.renderer),
      },
    },
    disabled: Boolean(options?.disabled),
    incompatible,
    y7ntManifest: convertManifestV4ToVNext(manifest),
  };
}

/**
 * Topologically sorts LiteLoader plugin records by `manifest.dependencies`.
 * Virtual dependencies (e.g. host-provided `ipc_interceptor`) are treated as satisfied.
 */
export function sortPluginsByDependencies(
  records: readonly LiteLoaderPluginRecord[],
  virtualDependencies: ReadonlySet<string> = new Set(["ipc_interceptor"]),
): { sorted: LiteLoaderPluginRecord[]; cycles: string[][] } {
  const bySlug = new Map<string, LiteLoaderPluginRecord>();
  for (const rec of records) {
    bySlug.set(rec.manifest.slug, rec);
  }

  const state = new Map<string, 0 | 1 | 2>(); // 0 unvisited, 1 visiting, 2 visited
  const sorted: LiteLoaderPluginRecord[] = [];
  const cycles: string[][] = [];
  const stack: string[] = [];

  const visit = (slug: string): void => {
    const st = state.get(slug) ?? 0;
    if (st === 2) return;
    if (st === 1) {
      const idx = stack.indexOf(slug);
      cycles.push(stack.slice(Math.max(0, idx)).concat(slug));
      return;
    }

    state.set(slug, 1);
    stack.push(slug);
    const rec = bySlug.get(slug);
    if (rec) {
      for (const dep of rec.manifest.dependencies ?? []) {
        if (virtualDependencies.has(dep)) continue;
        if (bySlug.has(dep)) {
          visit(dep);
        }
      }
      sorted.push(rec);
    }
    stack.pop();
    state.set(slug, 2);
  };

  for (const rec of records) {
    visit(rec.manifest.slug);
  }

  return { sorted, cycles };
}

/**
 * Scans a LiteLoader `plugins/` directory without touching deprecated `dirent.path`
 * (Node 24 DEP0178 safe).
 */
export function discoverLiteLoaderPlugins(
  pluginsDir: string,
  dataRootDir: string,
  options?: DiscoverPluginsOptions,
): DiscoverPluginsResult {
  const absPlugins = resolve(pluginsDir);
  const absDataRoot = resolve(dataRootDir);
  const warnings: PluginDiscoveryWarning[] = [];
  const rawRecords: LiteLoaderPluginRecord[] = [];

  if (!existsSync(absPlugins)) {
    return { plugins: [], warnings, cycles: [] };
  }

  const disabledSet = new Set<string>(options?.disabledSlugs ?? []);
  const virtualSet = new Set<string>(
    options?.virtualDependencies ?? ["ipc_interceptor"],
  );

  for (const entry of readdirSync(absPlugins, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(absPlugins, entry.name);
    try {
      const manifest = readManifestV4(dir);
      rawRecords.push(
        toLiteLoaderPluginRecord(
          manifest,
          dir,
          join(absDataRoot, manifest.slug),
          {
            platform: options?.platform,
            disabled: disabledSet.has(manifest.slug),
          },
        ),
      );
    } catch (err) {
      warnings.push({
        dir,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const { sorted, cycles } = sortPluginsByDependencies(rawRecords, virtualSet);
  return { plugins: sorted, warnings, cycles };
}

/**
 * `y7nt plugin list|enable|disable|install|remove`: safe plugin management
 * for a Y7NT/LiteLoaderQQNT profile.
 *
 * Security guarantees:
 * - Strict slug validation (rejects `..`, `/`, `\`, absolute paths, invalid chars)
 * - Path containment checks preventing escapes outside `<profile>/plugins/`
 * - Zip-Slip validation before extraction
 * - Atomic staged copy for `install` and atomic JSON writes for `config.json`
 * - Zero external runtime dependencies
 */

import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { resolveProfile } from "@y7nt/core/boot";
import {
  classifyManifestTier,
  classifyPermissionTier,
  countActivePermissionGrants,
  evaluateManifestPermissions,
  getRequiredApprovalPermissions,
  readPermissionsStore,
  type PermissionApprovalStatus,
  type PermissionGrantSummary,
  type PermissionTier,
} from "./permissions";

const SAFE_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const SAFE_OFFICIAL_ID_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/;
export const DEFAULT_OFFICIAL_REGISTRY_URL =
  "https://raw.githubusercontent.com/psenY/Y7NT-Plugins/main/registry.json";
const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024; // 64 MiB
const SEMVER_RE =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const MAX_REDIRECTS = 5;
const DOWNLOAD_TIMEOUT_MS = 30_000;
const MAX_ZIP_ENTRIES = 5000;
const MAX_ZIP_UNCOMPRESSED_BYTES = 256 * 1024 * 1024; // 256 MiB
const UNZIP_ZL_ENTRY_RE =
  /^([dlrwxstST-]{10})\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+\S+\s+\S+\s+(.*)$/;

export const MIRROR_PRESETS = {
  direct: "",
  "gh-proxy": "https://gh-proxy.com/",
  ghfast: "https://ghfast.top/",
  "ghproxy-net": "https://ghproxy.net/",
} as const;

export type CliMirrorPresetKey = keyof typeof MIRROR_PRESETS;

export const MIRROR_PRESET_ORDER: readonly CliMirrorPresetKey[] = [
  "direct",
  "gh-proxy",
  "ghfast",
  "ghproxy-net",
];

const MIRRORABLE_GITHUB_HOSTS = new Set([
  "github.com",
  "raw.githubusercontent.com",
  "codeload.github.com",
  "objects.githubusercontent.com",
]);

class CliHttpStatusError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "CliHttpStatusError";
    this.status = status;
  }
}

export interface LiteLoaderConfigShape {
  enable_plugins?: boolean;
  disabled_plugins?: string[];
  deleting_plugins?: Record<
    string,
    | { delete_self?: boolean; delete_data?: boolean; remove_data?: boolean; remove?: boolean }
    | boolean
  >;
  [key: string]: unknown;
}

export interface PluginListEntry {
  slug: string;
  name: string;
  version: string;
  type: string;
  pluginFormat: "vnext" | "v4" | "unknown";
  description: string;
  authors: string[];
  repository?: string;
  dependencies: string[];
  disabled: boolean;
  pendingDelete: boolean;
  valid: boolean;
  permissionTier?: PermissionTier;
  permissionStatus?: PermissionApprovalStatus;
  grantedPermissions?: string[];
  missingPermissions?: string[];
  replaces?: string[];
  category?: string;
  securityProfile?: "safe" | "bot";
  error?: string;
  dir: string;
}

export interface PluginListResult {
  profile: string;
  pluginsDir: string;
  configPath: string;
  enablePlugins: boolean;
  grants: PermissionGrantSummary;
  plugins: PluginListEntry[];
}

export interface PluginToggleResult {
  ok: true;
  action: "enabled" | "disabled";
  slug: string;
  disabled: boolean;
  changed: boolean;
  configPath: string;
}

export interface PluginInstallResult {
  ok: true;
  slug: string;
  name: string;
  version: string;
  destDir: string;
  replaced: boolean;
  restartRequired: true;
  source?: "local" | "official";
  sha256?: string;
  usedMirror?: string;
  pluginFormat?: "vnext" | "v4" | "unknown";
  permissionTier?: PermissionTier;
  requiredPermissions?: string[];
  permissionReminder?: string;
  replaces?: string[];
  replacesConflicts?: string[];
  replacesHint?: string;
}

export interface OfficialInstallOptions {
  profile?: string;
  env?: Readonly<Record<string, string | undefined>>;
  mirror?: string;
  autoFallbackMirror?: boolean;
  fallbackMirrors?: readonly string[];
  registry?: string;
  allowInsecureHttp?: boolean;
}

export interface PluginUpdateOptions extends OfficialInstallOptions {
  id?: string;
  all?: boolean;
}

export interface PluginUpdateItem {
  id: string;
  name: string;
  status: "updated" | "up-to-date" | "skipped-not-official" | "failed";
  previousVersion: string;
  targetVersion: string;
  sha256?: string;
  usedMirror?: string;
  permissionTier?: PermissionTier;
  addedPermissions: string[];
  requiresReapproval: boolean;
  escalationWarning?: string;
  error?: string;
}

export interface PluginUpdateResult {
  ok: boolean;
  registryUrl: string;
  usedMirror: string;
  checkedCount: number;
  updatedCount: number;
  upToDateCount: number;
  failedCount: number;
  items: PluginUpdateItem[];
}

export interface PluginRemoveResult {
  ok: true;
  action: "queued" | "removed";
  slug: string;
  deleteData: boolean;
  configPath: string;
  pluginDir: string;
}

export function isSafePluginSlug(slug: string): boolean {
  if (!slug || typeof slug !== "string") return false;
  if (!SAFE_SLUG_RE.test(slug)) return false;
  if (
    slug === "." ||
    slug === ".." ||
    slug.includes("..") ||
    slug.includes("/") ||
    slug.includes("\\")
  ) {
    return false;
  }
  return true;
}

function assertSafeSlug(slug: string): string {
  const trimmed = String(slug ?? "").trim();
  if (!isSafePluginSlug(trimmed)) {
    throw new Error(
      `Invalid or unsafe plugin slug "${slug}". Allowed: [a-zA-Z0-9][a-zA-Z0-9._-]{0,127} with no path separators or "..".`,
    );
  }
  return trimmed;
}

function resolveRealPathWithAncestors(targetPath: string): string {
  const resolved = resolve(targetPath);
  const missing: string[] = [];
  let current = resolved;
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) {
      return resolved;
    }
    missing.unshift(basename(current));
    current = parent;
  }
  const realBase = realpathSync(current);
  return missing.length > 0 ? join(realBase, ...missing) : realBase;
}

export function isStrictChildPath(parentDir: string, candidatePath: string): boolean {
  if (!parentDir || !candidatePath || parentDir.includes("\0") || candidatePath.includes("\0")) {
    return false;
  }
  const realParent = resolveRealPathWithAncestors(parentDir);
  const realCandidate = resolveRealPathWithAncestors(candidatePath);
  const cmpP = process.platform === "win32" ? realParent.toLowerCase() : realParent;
  const cmpC = process.platform === "win32" ? realCandidate.toLowerCase() : realCandidate;
  const rel = relative(cmpP, cmpC);
  return Boolean(rel && rel !== "." && !rel.startsWith("..") && !isAbsolute(rel));
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(
    dir,
    `.${basename(filePath)}.y7nt-tmp-${process.pid}-${randomBytes(4).toString("hex")}`,
  );
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  try {
    renameSync(tmpPath, filePath);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

function getLiteLoaderConfigPath(profileRoot: string): string {
  return join(profileRoot, "data", "LiteLoader", "config.json");
}

function readLiteLoaderConfig(configPath: string): LiteLoaderConfigShape {
  if (!existsSync(configPath)) {
    return {
      enable_plugins: true,
      disabled_plugins: [],
      deleting_plugins: {},
    };
  }
  try {
    const parsed = JSON.parse(readFileSync(configPath, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const cfg = parsed as LiteLoaderConfigShape;
      return {
        ...cfg,
        disabled_plugins: Array.isArray(cfg.disabled_plugins)
          ? cfg.disabled_plugins.filter((s): s is string => typeof s === "string")
          : [],
        deleting_plugins:
          cfg.deleting_plugins &&
          typeof cfg.deleting_plugins === "object" &&
          !Array.isArray(cfg.deleting_plugins)
            ? { ...cfg.deleting_plugins }
            : {},
      };
    }
  } catch {
    // Fall back to empty shape on unreadable config
  }
  return {
    enable_plugins: true,
    disabled_plugins: [],
    deleting_plugins: {},
  };
}

function normalizeAuthors(raw: unknown): string[] {
  if (typeof raw === "string" && raw.trim()) return [raw.trim()];
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim()) {
      out.push(item.trim());
    } else if (
      item &&
      typeof item === "object" &&
      typeof (item as { name?: unknown }).name === "string" &&
      (item as { name: string }).name.trim()
    ) {
      out.push((item as { name: string }).name.trim());
    }
  }
  return out;
}

function normalizeRepository(raw: unknown): string | undefined {
  const candidate =
    typeof raw === "string"
      ? raw.trim()
      : raw && typeof raw === "object" && typeof (raw as { repo?: unknown }).repo === "string"
        ? (raw as { repo: string }).repo.trim()
        : raw && typeof raw === "object" && typeof (raw as { url?: unknown }).url === "string"
          ? (raw as { url: string }).url.trim()
          : undefined;
  if (!candidate) return undefined;
  if (/^https?:\/\//i.test(candidate)) return candidate;
  if (/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(candidate)) {
    return `https://github.com/${candidate}`;
  }
  return undefined;
}

function normalizeDependencies(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((d): d is string => typeof d === "string" && d.trim().length > 0)
    .map((d) => d.trim());
}

export function listPlugins(options: {
  profile?: string;
  env?: Readonly<Record<string, string | undefined>>;
} = {}): PluginListResult {
  const profile = resolveProfile({
    env: options.env ?? process.env,
    overrideRoot: options.profile,
  });
  const configPath = getLiteLoaderConfigPath(profile.root);
  const cfg = readLiteLoaderConfig(configPath);
  const disabledSet = new Set<string>(cfg.disabled_plugins ?? []);
  const deletingObj = cfg.deleting_plugins ?? {};
  const permStore = readPermissionsStore(profile.root);
  const plugins: PluginListEntry[] = [];

  if (existsSync(profile.plugins)) {
    let entries: string[] = [];
    try {
      entries = readdirSync(profile.plugins).sort();
    } catch {
      entries = [];
    }

    for (const name of entries) {
      if (name.startsWith(".y7nt-")) continue;
      const dir = join(profile.plugins, name);
      let isDir = false;
      try {
        const lst = lstatSync(dir);
        if (lst.isSymbolicLink()) {
          // Ensure symlink target does not escape plugins dir
          if (!isStrictChildPath(profile.plugins, dir)) {
            plugins.push({
              slug: name,
              name,
              version: "0.0.0",
              type: "unknown",
              pluginFormat: "unknown",
              description: "",
              authors: [],
              dependencies: [],
              disabled: disabledSet.has(name),
              pendingDelete: Object.prototype.hasOwnProperty.call(deletingObj, name),
              valid: false,
              error: "Symlink escapes plugins directory",
              dir,
            });
            continue;
          }
          isDir = statSync(dir).isDirectory();
        } else {
          isDir = lst.isDirectory();
        }
      } catch {
        continue;
      }
      if (!isDir) continue;

      const manifestPath = join(dir, "manifest.json");
      if (!existsSync(manifestPath)) {
        plugins.push({
          slug: name,
          name,
          version: "0.0.0",
          type: "unknown",
          pluginFormat: "unknown",
          description: "",
          authors: [],
          dependencies: [],
          disabled: disabledSet.has(name),
          pendingDelete: Object.prototype.hasOwnProperty.call(deletingObj, name),
          valid: false,
          error: "Missing manifest.json",
          dir,
        });
        continue;
      }

      try {
        const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
        const pluginFormat: "vnext" | "v4" | "unknown" =
          raw.manifestVersion === 2
            ? "vnext"
            : raw.manifest_version === 4
              ? "v4"
              : "unknown";
        const slug =
          pluginFormat === "vnext" && typeof raw.id === "string" && raw.id.trim()
            ? raw.id.trim()
            : typeof raw.slug === "string" && raw.slug.trim()
              ? raw.slug.trim()
              : typeof raw.id === "string" && raw.id.trim()
                ? raw.id.trim()
                : name;
        const permEval =
          pluginFormat === "vnext"
            ? evaluateManifestPermissions(slug, raw, permStore)
            : undefined;
        const replaces = Array.isArray(raw.replaces)
          ? raw.replaces.filter((r): r is string => typeof r === "string" && r.trim().length > 0)
          : undefined;
        plugins.push({
          slug,
          name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : slug,
          version: typeof raw.version === "string" && raw.version.trim() ? raw.version.trim() : "0.0.0",
          type: typeof raw.type === "string" && raw.type.trim() ? raw.type.trim() : "extension",
          pluginFormat,
          description: typeof raw.description === "string" ? raw.description : "",
          authors: normalizeAuthors(raw.authors ?? raw.author),
          repository: normalizeRepository(raw.repository),
          dependencies: normalizeDependencies(raw.dependencies),
          disabled: disabledSet.has(slug),
          pendingDelete: Object.prototype.hasOwnProperty.call(deletingObj, slug),
          valid: isSafePluginSlug(slug),
          ...(permEval
            ? {
                permissionTier: permEval.tier,
                permissionStatus: permEval.status,
                grantedPermissions: permEval.granted,
                missingPermissions: permEval.missing,
              }
            : {}),
          ...(replaces && replaces.length > 0 ? { replaces } : {}),
          ...(typeof raw.category === "string" && raw.category.trim()
            ? { category: raw.category.trim() }
            : {}),
          ...(raw.securityProfile === "bot" || raw.securityProfile === "safe"
            ? { securityProfile: raw.securityProfile }
            : {}),
          ...(isSafePluginSlug(slug) ? {} : { error: `Unsafe slug "${slug}"` }),
          dir,
        });
      } catch (err) {
        plugins.push({
          slug: name,
          name,
          version: "0.0.0",
          type: "unknown",
          pluginFormat: "unknown",
          description: "",
          authors: [],
          dependencies: [],
          disabled: disabledSet.has(name),
          pendingDelete: Object.prototype.hasOwnProperty.call(deletingObj, name),
          valid: false,
          error: `Invalid manifest.json: ${err instanceof Error ? err.message : String(err)}`,
          dir,
        });
      }
    }
  }

  const enabledIds = new Set(
    plugins.filter((p) => !p.disabled && !p.pendingDelete && p.valid).map((p) => p.slug),
  );
  const grants = countActivePermissionGrants(profile.root, enabledIds);

  return {
    profile: profile.root,
    pluginsDir: profile.plugins,
    configPath,
    enablePlugins: cfg.enable_plugins !== false,
    grants,
    plugins,
  };
}

export function setPluginEnabled(
  slug: string,
  enabled: boolean,
  options: {
    profile?: string;
    env?: Readonly<Record<string, string | undefined>>;
  } = {},
): PluginToggleResult {
  const safeSlug = assertSafeSlug(slug);
  const profile = resolveProfile({
    env: options.env ?? process.env,
    overrideRoot: options.profile,
  });
  const configPath = getLiteLoaderConfigPath(profile.root);
  const cfg = readLiteLoaderConfig(configPath);
  const current = new Set<string>(cfg.disabled_plugins ?? []);
  const wasDisabled = current.has(safeSlug);

  if (enabled) {
    current.delete(safeSlug);
  } else {
    current.add(safeSlug);
  }

  const changed = wasDisabled !== !enabled;
  if (changed || !existsSync(configPath)) {
    cfg.disabled_plugins = [...current].sort();
    atomicWriteJson(configPath, cfg);
  }

  return {
    ok: true,
    action: enabled ? "enabled" : "disabled",
    slug: safeSlug,
    disabled: !enabled,
    changed,
    configPath,
  };
}

export function validateZipEntryName(entryName: string, destDir: string): void {
  if (!entryName || entryName.includes("\0")) {
    throw new Error(`Unsafe zip entry path rejected: ${JSON.stringify(entryName)}`);
  }
  const normalized = entryName.replace(/\\/g, "/");
  if (
    !normalized ||
    normalized.startsWith("/") ||
    /^[a-zA-Z]:/.test(normalized) ||
    normalized.split("/").some((seg) => seg === "..")
  ) {
    throw new Error(`Unsafe zip entry path rejected: ${entryName}`);
  }
  const resolvedDest = resolve(destDir);
  const target = resolve(resolvedDest, entryName);
  const cmpDest = process.platform === "win32" ? resolvedDest.toLowerCase() : resolvedDest;
  const cmpTarget = process.platform === "win32" ? target.toLowerCase() : target;
  const prefix = cmpDest.endsWith(sep) ? cmpDest : cmpDest + sep;
  if (cmpTarget !== cmpDest && !cmpTarget.startsWith(prefix)) {
    throw new Error(`Zip entry escapes destination: ${entryName}`);
  }
}

export function inspectUnzipListOutput(output: string, destDir: string): void {
  const normalizedDest = resolve(destDir);
  const lines = output.split(/\r?\n/);
  let entryCount = 0;
  let totalBytes = 0;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    // Skip standard `unzip -Z -l` header/footer summary lines
    if (
      /^Archive:/i.test(line) ||
      /^Zip file size:/i.test(line) ||
      /^\d+\s+file/i.test(line)
    ) {
      continue;
    }
    const m = UNZIP_ZL_ENTRY_RE.exec(line);
    if (!m) {
      throw new Error(`Unparseable unzip -Z -l entry line (fail-closed): ${line}`);
    }
    const perms = m[1]!;
    const size = Number(m[2]!);
    const entryName = m[3]!;
    if (perms.startsWith("l")) {
      throw new Error(`Unsafe zip symlink entry rejected: ${entryName}`);
    }
    if (!Number.isFinite(size) || size < 0) {
      throw new Error(`Invalid zip entry size for ${entryName}: ${m[2]}`);
    }
    entryCount += 1;
    if (entryCount > MAX_ZIP_ENTRIES) {
      throw new Error(`Zip archive exceeds maximum entry count (${MAX_ZIP_ENTRIES})`);
    }
    totalBytes += size;
    if (totalBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new Error(
        `Zip archive exceeds maximum uncompressed size (${MAX_ZIP_UNCOMPRESSED_BYTES} bytes)`,
      );
    }
    validateZipEntryName(entryName, normalizedDest);
  }
}

function safeExtractZipToDir(zipPath: string, destDir: string): void {
  mkdirSync(destDir, { recursive: true });
  const normalizedDest = resolve(destDir);

  if (process.platform === "win32") {
    const psScript = [
      "$ErrorActionPreference = 'Stop'",
      "Add-Type -AssemblyName System.IO.Compression.FileSystem",
      "$src = $env:Y7NT_ZIP_SRC",
      "$dest = [System.IO.Path]::GetFullPath($env:Y7NT_ZIP_DEST)",
      "$prefix = if ($dest.EndsWith([System.IO.Path]::DirectorySeparatorChar)) { $dest } else { $dest + [System.IO.Path]::DirectorySeparatorChar }",
      `$maxEntries = ${MAX_ZIP_ENTRIES}`,
      `$maxBytes = ${MAX_ZIP_UNCOMPRESSED_BYTES}`,
      "$zip = [System.IO.Compression.ZipFile]::OpenRead($src)",
      "try {",
      "  $count = 0",
      "  [long]$totalBytes = 0",
      "  foreach ($entry in $zip.Entries) {",
      "    $count++",
      "    if ($count -gt $maxEntries) { throw \"Zip archive exceeds maximum entry count ($maxEntries)\" }",
      "    $rawName = $entry.FullName",
      "    if ([string]::IsNullOrEmpty($rawName) -or $rawName.Contains([char]0)) { throw \"Unsafe zip entry path rejected: $rawName\" }",
      "    $unixMode = (($entry.ExternalAttributes -shr 16) -band 0xF000)",
      "    if ($unixMode -eq 0xA000) { throw \"Unsafe zip symlink entry rejected: $rawName\" }",
      "    $name = $rawName.Replace('\\', '/')",
      "    if ($name.StartsWith('/') -or $name -match '^[a-zA-Z]:' -or ($name.Split('/') -contains '..')) {",
      "      throw \"Unsafe zip entry path rejected: $name\"",
      "    }",
      "    $totalBytes += [long]$entry.Length",
      "    if ($totalBytes -gt $maxBytes) { throw \"Zip archive exceeds maximum uncompressed size ($maxBytes bytes)\" }",
      "    $target = [System.IO.Path]::GetFullPath((Join-Path $dest $rawName))",
      "    if ($target -ne $dest -and -not $target.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {",
      "      throw \"Zip entry escapes destination: $name\"",
      "    }",
      "  }",
      "  foreach ($entry in $zip.Entries) {",
      "    $target = [System.IO.Path]::GetFullPath((Join-Path $dest $entry.FullName))",
      "    if ($entry.FullName.EndsWith('/') -or $entry.FullName.EndsWith('\\')) {",
      "      [System.IO.Directory]::CreateDirectory($target) | Out-Null",
      "    } else {",
      "      $parent = [System.IO.Path]::GetDirectoryName($target)",
      "      if ($parent) { [System.IO.Directory]::CreateDirectory($parent) | Out-Null }",
      "      [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $true)",
      "    }",
      "  }",
      "} finally {",
      "  $zip.Dispose()",
      "}",
    ].join("\n");
    const res = spawnSync("powershell.exe", ["-NoProfile", "-Command", psScript], {
      env: { ...process.env, Y7NT_ZIP_SRC: zipPath, Y7NT_ZIP_DEST: normalizedDest },
      encoding: "utf8",
      timeout: 60_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    if (res.status !== 0) {
      const msg = (res.stderr || res.stdout || "Zip extraction failed").trim();
      throw new Error(msg);
    }
    return;
  }

  // POSIX: try python3 zipfile first (handles symlinks, NUL, caps, and extraction without shell)
  const pyScript = [
    "import os, stat, sys, zipfile",
    "src, dest = sys.argv[1], os.path.realpath(sys.argv[2])",
    `max_entries, max_bytes = ${MAX_ZIP_ENTRIES}, ${MAX_ZIP_UNCOMPRESSED_BYTES}`,
    "with zipfile.ZipFile(src, 'r') as zf:",
    "    infos = zf.infolist()",
    "    if len(infos) > max_entries:",
    "        raise SystemExit(f'Zip archive exceeds maximum entry count ({max_entries})')",
    "    total = 0",
    "    for info in infos:",
    "        name = info.filename",
    "        if not name or '\\x00' in name:",
    "            raise SystemExit(f'Unsafe zip entry path rejected: {name!r}')",
    "        mode = (info.external_attr >> 16) & 0o170000",
    "        if mode == stat.S_IFLNK:",
    "            raise SystemExit(f'Unsafe zip symlink entry rejected: {name}')",
    "        norm = name.replace('\\\\', '/')",
    "        if norm.startswith('/') or (len(norm) >= 2 and norm[1] == ':') or '..' in norm.split('/'):",
    "            raise SystemExit(f'Unsafe zip entry path rejected: {name}')",
    "        total += max(0, info.file_size)",
    "        if total > max_bytes:",
    "            raise SystemExit(f'Zip archive exceeds maximum uncompressed size ({max_bytes} bytes)')",
    "        target = os.path.realpath(os.path.join(dest, norm))",
    "        if target != dest and not target.startswith(dest + os.sep):",
    "            raise SystemExit(f'Zip entry escapes destination: {name}')",
    "    for info in infos:",
    "        norm = info.filename.replace('\\\\', '/')",
    "        target = os.path.join(dest, norm)",
    "        if norm.endswith('/'):",
    "            os.makedirs(target, exist_ok=True)",
    "        else:",
    "            os.makedirs(os.path.dirname(target), exist_ok=True)",
    "            with zf.open(info, 'r') as src_f, open(target, 'wb') as out_f:",
    "                out_f.write(src_f.read())",
  ].join("\n");
  const pyRes = spawnSync("python3", ["-c", pyScript, zipPath, normalizedDest], {
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (!pyRes.error) {
    if (pyRes.status !== 0) {
      throw new Error((pyRes.stderr || pyRes.stdout || "Zip extraction failed").trim());
    }
    return;
  }

  // POSIX fallback: `unzip -Z -l` with strict 9-column parser (fail-closed)
  const listRes = spawnSync("unzip", ["-Z", "-l", zipPath], {
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (listRes.status !== 0) {
    throw new Error((listRes.stderr || listRes.stdout || "Failed to inspect zip archive").trim());
  }
  inspectUnzipListOutput(listRes.stdout || "", normalizedDest);
  const extractRes = spawnSync("unzip", ["-o", "-q", zipPath, "-d", normalizedDest], {
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (extractRes.status !== 0) {
    throw new Error((extractRes.stderr || extractRes.stdout || "Zip extraction failed").trim());
  }
}

function findManifestRootDir(extractedRoot: string, maxDepth = 2): string | undefined {
  if (existsSync(join(extractedRoot, "manifest.json"))) return extractedRoot;
  if (maxDepth <= 0) return undefined;
  let entries: string[];
  try {
    entries = readdirSync(extractedRoot).filter((n) => n !== "__MACOSX").sort();
  } catch {
    return undefined;
  }
  for (const name of entries) {
    const child = join(extractedRoot, name);
    try {
      if (statSync(child).isDirectory()) {
        const found = findManifestRootDir(child, maxDepth - 1);
        if (found) return found;
      }
    } catch {
      // Skip unreadable entry
    }
  }
  return undefined;
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "127.0.0.1" || h === "localhost" || h === "::1";
}

export function resolveMirrorPrefix(input?: string): string {
  const trimmed = typeof input === "string" ? input.trim() : "";
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(MIRROR_PRESETS, lower)) {
    return MIRROR_PRESETS[lower as CliMirrorPresetKey];
  }
  const parsed = new URL(trimmed);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Unsupported mirror prefix scheme: ${parsed.protocol}`);
  }
  if (parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname)) {
    throw new Error(
      `Insecure http:// mirror prefix rejected for non-loopback host "${parsed.hostname}". Use https://.`,
    );
  }
  return `${parsed.toString().replace(/\/+$/, "")}/`;
}

function detectMirrorLabel(resolvedPrefix: string): string {
  if (!resolvedPrefix) return "direct";
  const normalized = `${resolvedPrefix.replace(/\/+$/, "")}/`.toLowerCase();
  for (const key of MIRROR_PRESET_ORDER) {
    if (key === "direct") continue;
    if (MIRROR_PRESETS[key].toLowerCase() === normalized) {
      return key;
    }
  }
  return resolvedPrefix;
}

function buildMirrorCandidates(
  primaryInput: string | undefined,
  autoFallback: boolean,
  fallbackMirrors?: readonly string[],
): Array<{ label: string; prefix: string }> {
  const primaryPrefix = resolveMirrorPrefix(primaryInput);
  const candidates = [{ label: detectMirrorLabel(primaryPrefix), prefix: primaryPrefix }];
  const seen = new Set<string>([primaryPrefix.toLowerCase()]);
  if (!autoFallback) return candidates;
  const list = fallbackMirrors ?? MIRROR_PRESET_ORDER;
  for (const raw of list) {
    const prefix = resolveMirrorPrefix(raw);
    const key = prefix.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({ label: detectMirrorLabel(prefix), prefix });
  }
  return candidates;
}

function isFallbackEligible(err: unknown): boolean {
  if (err instanceof CliHttpStatusError) {
    return err.status >= 500 || err.status === 408 || err.status === 429;
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (
    /SHA-256|Unsupported URL scheme|Refusing insecure HTTP|Exceeded maximum redirects|exceeds size cap/i.test(
      msg,
    )
  ) {
    return false;
  }
  return true;
}

export function applyMirrorPrefix(rawUrl: string, mirrorPrefix?: string): string {
  const url = String(rawUrl ?? "").trim();
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Unsupported URL scheme: ${parsed.protocol}`);
  }
  const resolvedPrefix = resolveMirrorPrefix(mirrorPrefix);
  if (!resolvedPrefix || isLoopbackHost(parsed.hostname)) {
    return url;
  }
  const prefixUrl = new URL(resolvedPrefix);
  const normalizedPrefix = resolvedPrefix.replace(/\/+$/, "");
  if (
    url.startsWith(`${normalizedPrefix}/`) ||
    (parsed.origin === prefixUrl.origin && /^\/https?:\/\//i.test(parsed.pathname))
  ) {
    return url;
  }
  if (MIRRORABLE_GITHUB_HOSTS.has(parsed.hostname.toLowerCase())) {
    return `${normalizedPrefix}/${url}`;
  }
  return url;
}

async function fetchWithSafety(
  initialUrl: string,
  options: { allowInsecureHttp?: boolean; maxBytes: number; timeoutMs?: number },
): Promise<Buffer> {
  let currentUrl = initialUrl;
  const timeoutMs = options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const parsed = new URL(currentUrl);
    if (parsed.protocol === "http:") {
      if (!isLoopbackHost(parsed.hostname) && !options.allowInsecureHttp) {
        throw new Error(`Refusing insecure HTTP download outside loopback: ${currentUrl}`);
      }
    } else if (parsed.protocol !== "https:") {
      throw new Error(`Unsupported URL scheme: ${parsed.protocol}`);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    let res: Response;
    try {
      res = await fetch(currentUrl, { redirect: "manual", signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) {
        throw new Error(`Redirect response (${res.status}) missing Location header`);
      }
      if (redirects === MAX_REDIRECTS) {
        throw new Error(`Exceeded maximum redirects (${MAX_REDIRECTS})`);
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    if (!res.ok) {
      throw new CliHttpStatusError(
        res.status,
        `HTTP ${res.status} downloading ${currentUrl}`,
      );
    }

    const contentLength = Number(res.headers.get("content-length") ?? "0");
    if (Number.isFinite(contentLength) && contentLength > options.maxBytes) {
      throw new Error(`Download exceeds size cap (${options.maxBytes} bytes)`);
    }

    const reader = res.body?.getReader();
    if (!reader) {
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength > options.maxBytes) {
        throw new Error(`Download exceeds size cap (${options.maxBytes} bytes)`);
      }
      return buf;
    }

    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > options.maxBytes) {
            await reader.cancel().catch(() => {});
            throw new Error(`Download exceeds size cap (${options.maxBytes} bytes)`);
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, total);
  }
  throw new Error(`Exceeded maximum redirects (${MAX_REDIRECTS})`);
}

function buildPermissionReminder(
  id: string,
  manifest: Readonly<Record<string, unknown>>,
): {
  pluginFormat: "vnext" | "v4" | "unknown";
  permissionTier?: PermissionTier;
  requiredPermissions?: string[];
  permissionReminder?: string;
} {
  const pluginFormat: "vnext" | "v4" | "unknown" =
    manifest.manifestVersion === 2
      ? "vnext"
      : manifest.manifest_version === 4
        ? "v4"
        : "unknown";
  if (pluginFormat !== "vnext") {
    return { pluginFormat };
  }
  const tier = classifyManifestTier(manifest);
  const required = getRequiredApprovalPermissions(manifest);
  if (tier === "safe" || required.length === 0) {
    return { pluginFormat, permissionTier: "safe", requiredPermissions: [] };
  }
  const tierText = tier === "kernel" ? "Tier 2 KERNEL" : "Tier 1 ELEVATED";
  return {
    pluginFormat,
    permissionTier: tier,
    requiredPermissions: required,
    permissionReminder: `Permission approval required (${tierText}: ${required.join(", ")}). Approve in Settings UI or run: y7nt plugin grant ${id} --all`,
  };
}

export async function fetchWithMirrorFallback(
  rawUrl: string,
  options: {
    mirror?: string;
    autoFallbackMirror?: boolean;
    fallbackMirrors?: readonly string[];
    allowInsecureHttp?: boolean;
    maxBytes: number;
    timeoutMs?: number;
  },
): Promise<{ buffer: Buffer; usedMirror: string }> {
  const parsed = new URL(rawUrl.trim());
  const candidates = buildMirrorCandidates(
    options.mirror,
    options.autoFallbackMirror ?? true,
    options.fallbackMirrors,
  );
  const primary = candidates[0] ?? { label: "direct", prefix: "" };
  const effectiveCandidates =
    isLoopbackHost(parsed.hostname) && !options.fallbackMirrors ? [primary] : candidates;

  let lastErr: unknown;
  for (const candidate of effectiveCandidates) {
    try {
      const targetUrl = applyMirrorPrefix(rawUrl, candidate.prefix);
      const buffer = await fetchWithSafety(targetUrl, {
        allowInsecureHttp: options.allowInsecureHttp,
        maxBytes: options.maxBytes,
        timeoutMs: options.timeoutMs,
      });
      return { buffer, usedMirror: candidate.label };
    } catch (err) {
      lastErr = err;
      if (!isFallbackEligible(err)) {
        throw err;
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

function compareSemverIdentifiers(a: string, b: string): number {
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
 * Returns `-1` if `a < b`, `0` if equal, `1` if `a > b`, or `null` if invalid.
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 | null {
  const ma = SEMVER_RE.exec(String(a ?? "").trim());
  const mb = SEMVER_RE.exec(String(b ?? "").trim());
  if (!ma || !mb) return null;

  const numsA = [Number(ma[1]), Number(ma[2]), Number(ma[3])];
  const numsB = [Number(mb[1]), Number(mb[2]), Number(mb[3])];
  for (let i = 0; i < 3; i++) {
    if (numsA[i]! < numsB[i]!) return -1;
    if (numsA[i]! > numsB[i]!) return 1;
  }

  const preA = ma[4] ? ma[4].split(".") : [];
  const preB = mb[4] ? mb[4].split(".") : [];
  if (preA.length === 0 && preB.length === 0) return 0;
  if (preA.length === 0) return 1;
  if (preB.length === 0) return -1;

  const len = Math.max(preA.length, preB.length);
  for (let i = 0; i < len; i++) {
    const ia = preA[i];
    const ib = preB[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    const cmp = compareSemverIdentifiers(ia, ib);
    if (cmp !== 0) return cmp < 0 ? -1 : 1;
  }
  return 0;
}

function readManifestObject(manifestPath: string): Record<string, unknown> | undefined {
  if (!existsSync(manifestPath)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function maxPermissionTier(a: PermissionTier, b: PermissionTier): PermissionTier {
  const rank = (t: PermissionTier): number =>
    t === "kernel" ? 2 : t === "elevated" ? 1 : 0;
  return rank(b) > rank(a) ? b : a;
}

function buildEscalationWarning(
  id: string,
  previousVersion: string,
  targetVersion: string,
  addedPermissions: readonly string[],
): string {
  let highestTier: PermissionTier = "elevated";
  for (const perm of addedPermissions) {
    highestTier = maxPermissionTier(highestTier, classifyPermissionTier(perm));
  }
  const tierLabel = highestTier === "kernel" ? "Tier 2 内核" : "Tier 1 扩展";
  return `警告：插件 ${id} (${previousVersion} -> ${targetVersion}) 新增了 ${tierLabel} 权限（${addedPermissions.join(", ")}），需重新授权后方可生效。请运行：y7nt plugin grant ${id} --all`;
}

export async function updatePlugins(
  options: PluginUpdateOptions = {},
): Promise<PluginUpdateResult> {
  const rawId = typeof options.id === "string" ? options.id.trim() : "";
  const hasTargetId = rawId.length > 0;
  const targetId = hasTargetId
    ? rawId.startsWith("official/")
      ? rawId.slice("official/".length)
      : rawId
    : undefined;

  if (
    targetId !== undefined &&
    (!SAFE_OFFICIAL_ID_RE.test(targetId) ||
      targetId.includes("..") ||
      targetId.includes("/") ||
      targetId.includes("\\"))
  ) {
    throw new Error(
      `Invalid official plugin id "${rawId}". Expected <id> or official/<id> matching [a-z0-9][a-z0-9._-]{0,127}.`,
    );
  }

  const profile = resolveProfile({
    env: options.env ?? process.env,
    overrideRoot: options.profile,
  });

  const installedList = listPlugins({ profile: profile.root, env: options.env });
  const installedVnext = installedList.plugins.filter(
    (p) => p.pluginFormat === "vnext" && p.valid,
  );

  let targets: PluginListEntry[];
  if (targetId !== undefined) {
    const match = installedList.plugins.find(
      (p) => p.slug.toLowerCase() === targetId.toLowerCase(),
    );
    if (!match) {
      throw new Error(`Plugin "${targetId}" is not installed in ${profile.plugins}`);
    }
    if (match.pluginFormat !== "vnext") {
      throw new Error(
        `Plugin "${match.slug}" is a legacy (${match.pluginFormat}) plugin; only vNext plugins can be updated from the official registry.`,
      );
    }
    targets = [match];
  } else {
    targets = installedVnext;
  }

  const baseRegistryUrl = options.registry?.trim() || DEFAULT_OFFICIAL_REGISTRY_URL;
  const { buffer: registryBuf, usedMirror: registryMirror } = await fetchWithMirrorFallback(
    baseRegistryUrl,
    {
      mirror: options.mirror,
      autoFallbackMirror: options.autoFallbackMirror,
      fallbackMirrors: options.fallbackMirrors,
      allowInsecureHttp: options.allowInsecureHttp,
      maxBytes: 10 * 1024 * 1024,
    },
  );

  let registryObj: { plugins?: unknown };
  try {
    registryObj = JSON.parse(registryBuf.toString("utf8")) as { plugins?: unknown };
  } catch (err) {
    throw new Error(
      `Invalid official registry JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const rawEntries = Array.isArray(registryObj.plugins) ? registryObj.plugins : [];
  const registryById = new Map<string, Record<string, unknown>>();
  for (const rawItem of rawEntries) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) continue;
    const item = rawItem as Record<string, unknown>;
    if (typeof item.id === "string" && item.id.trim()) {
      registryById.set(item.id.trim().toLowerCase(), item);
    }
  }

  const items: PluginUpdateItem[] = [];
  let updatedCount = 0;
  let upToDateCount = 0;
  let failedCount = 0;

  for (const installed of targets) {
    const entry = registryById.get(installed.slug.toLowerCase());
    if (!entry) {
      if (targetId !== undefined) {
        throw new Error(
          `Official plugin "${installed.slug}" not found in registry ${baseRegistryUrl}`,
        );
      }
      items.push({
        id: installed.slug,
        name: installed.name,
        status: "skipped-not-official",
        previousVersion: installed.version,
        targetVersion: installed.version,
        addedPermissions: [],
        requiresReapproval: false,
      });
      continue;
    }

    const latestVersion =
      typeof entry.version === "string" && entry.version.trim()
        ? entry.version.trim()
        : installed.version;
    const cmp = compareSemver(installed.version, latestVersion);
    const isUpToDate =
      cmp !== null ? cmp >= 0 : installed.version.trim() === latestVersion.trim();

    if (isUpToDate) {
      upToDateCount += 1;
      items.push({
        id: installed.slug,
        name: installed.name,
        status: "up-to-date",
        previousVersion: installed.version,
        targetVersion: latestVersion,
        usedMirror: registryMirror,
        permissionTier: installed.permissionTier,
        addedPermissions: [],
        requiresReapproval: false,
      });
      continue;
    }

    try {
      const expectedSha256 =
        typeof entry.sha256 === "string" ? entry.sha256.trim().toLowerCase() : "";
      if (!/^[a-f0-9]{64}$/.test(expectedSha256)) {
        throw new Error(
          `Official plugin "${installed.slug}" is missing a valid SHA-256 digest (fail-closed)`,
        );
      }
      const rawZipUrl = typeof entry.zipUrl === "string" ? entry.zipUrl.trim() : "";
      if (!rawZipUrl) {
        throw new Error(`Official plugin "${installed.slug}" is missing zipUrl in registry`);
      }

      const { buffer: zipBuf, usedMirror } = await fetchWithMirrorFallback(rawZipUrl, {
        mirror: options.mirror,
        autoFallbackMirror: options.autoFallbackMirror,
        fallbackMirrors: options.fallbackMirrors,
        allowInsecureHttp: options.allowInsecureHttp,
        maxBytes: MAX_DOWNLOAD_BYTES,
      });

      // Strict SHA-256 verification outside mirror fallback: fail closed immediately.
      const actualSha256 = createHash("sha256").update(zipBuf).digest("hex");
      if (actualSha256 !== expectedSha256) {
        throw new Error(
          `SHA-256 verification failed for "${installed.slug}": expected ${expectedSha256}, got ${actualSha256}`,
        );
      }

      const prevManifest = readManifestObject(join(installed.dir, "manifest.json"));
      const previousRequired = new Set<string>(
        prevManifest ? getRequiredApprovalPermissions(prevManifest) : [],
      );

      let tempZipPath: string | undefined;
      let installRes: PluginInstallResult;
      try {
        mkdirSync(profile.cache, { recursive: true });
        tempZipPath = join(
          profile.cache,
          `cli-update-${installed.slug}-${process.pid}-${randomBytes(6).toString("hex")}.zip`,
        );
        writeFileSync(tempZipPath, zipBuf);
        installRes = installPlugin(tempZipPath, {
          profile: profile.root,
          env: options.env,
        });
      } finally {
        if (tempZipPath && existsSync(tempZipPath)) {
          rmSync(tempZipPath, { force: true });
        }
      }

      const nextManifest = readManifestObject(join(installRes.destDir, "manifest.json"));
      const nextRequired = nextManifest ? getRequiredApprovalPermissions(nextManifest) : [];
      const addedPermissions = nextRequired.filter((p) => !previousRequired.has(p));
      const requiresReapproval = addedPermissions.length > 0;
      const escalationWarning = requiresReapproval
        ? buildEscalationWarning(
            installed.slug,
            installed.version,
            installRes.version,
            addedPermissions,
          )
        : undefined;

      updatedCount += 1;
      items.push({
        id: installed.slug,
        name: installRes.name,
        status: "updated",
        previousVersion: installed.version,
        targetVersion: installRes.version,
        sha256: actualSha256,
        usedMirror,
        permissionTier: installRes.permissionTier,
        addedPermissions,
        requiresReapproval,
        ...(escalationWarning ? { escalationWarning } : {}),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (targetId !== undefined) {
        throw err instanceof Error ? err : new Error(msg);
      }
      failedCount += 1;
      items.push({
        id: installed.slug,
        name: installed.name,
        status: "failed",
        previousVersion: installed.version,
        targetVersion: latestVersion,
        addedPermissions: [],
        requiresReapproval: false,
        error: msg,
      });
    }
  }

  return {
    ok: failedCount === 0,
    registryUrl: baseRegistryUrl,
    usedMirror: registryMirror,
    checkedCount: targets.length,
    updatedCount,
    upToDateCount,
    failedCount,
    items,
  };
}

export function formatPluginUpdateResult(result: PluginUpdateResult): string {
  const lines = [
    `Y7NT Plugin Update (mirror: ${result.usedMirror})`,
    `Checked : ${result.checkedCount} | Updated: ${result.updatedCount} | Up-to-date: ${result.upToDateCount}` +
      (result.failedCount > 0 ? ` | Failed: ${result.failedCount}` : ""),
  ];
  if (result.items.length === 0) {
    lines.push("All installed vNext plugins are already up to date (0 vNext plugins found).");
    return lines.join("\n");
  }
  if (result.updatedCount === 0 && result.failedCount === 0) {
    lines.push("All checked plugins are already up to date.");
  }
  for (const item of result.items) {
    if (item.status === "updated") {
      lines.push(
        `  - [updated] ${item.id} (${item.name}): ${item.previousVersion} -> ${item.targetVersion}` +
          (item.usedMirror ? ` [mirror: ${item.usedMirror}]` : "") +
          (item.sha256 ? ` (sha256 verified)` : ""),
      );
      if (item.requiresReapproval && item.escalationWarning) {
        lines.push(`      ! ${item.escalationWarning}`);
      }
    } else if (item.status === "up-to-date") {
      lines.push(`  - [up-to-date] ${item.id} v${item.previousVersion} (already up to date)`);
    } else if (item.status === "skipped-not-official") {
      lines.push(`  - [skipped] ${item.id} v${item.previousVersion} (not in official registry)`);
    } else {
      lines.push(
        `  - [failed] ${item.id} (${item.previousVersion} -> ${item.targetVersion}): ${item.error ?? "unknown error"}`,
      );
    }
  }
  return lines.join("\n");
}

export async function installOfficialPlugin(
  spec: string,
  options: OfficialInstallOptions = {},
): Promise<PluginInstallResult> {
  const trimmed = String(spec ?? "").trim();
  const id = trimmed.startsWith("official/") ? trimmed.slice("official/".length) : trimmed;
  if (!SAFE_OFFICIAL_ID_RE.test(id) || id.includes("..") || id.includes("/") || id.includes("\\")) {
    throw new Error(`Invalid official plugin id "${spec}". Expected official/<id> matching [a-z0-9][a-z0-9._-]{0,127}.`);
  }

  const profile = resolveProfile({
    env: options.env ?? process.env,
    overrideRoot: options.profile,
  });

  const baseRegistryUrl = options.registry?.trim() || DEFAULT_OFFICIAL_REGISTRY_URL;
  const { buffer: registryBuf } = await fetchWithMirrorFallback(baseRegistryUrl, {
    mirror: options.mirror,
    autoFallbackMirror: options.autoFallbackMirror,
    fallbackMirrors: options.fallbackMirrors,
    allowInsecureHttp: options.allowInsecureHttp,
    maxBytes: 10 * 1024 * 1024,
  });
  let registryObj: { plugins?: unknown };
  try {
    registryObj = JSON.parse(registryBuf.toString("utf8")) as { plugins?: unknown };
  } catch (err) {
    throw new Error(`Invalid official registry JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  const list = Array.isArray(registryObj.plugins) ? registryObj.plugins : [];
  const entry = list.find(
    (item): item is Record<string, unknown> =>
      Boolean(item && typeof item === "object" && (item as { id?: unknown }).id === id),
  );
  if (!entry) {
    throw new Error(`Official plugin "${id}" not found in registry ${baseRegistryUrl}`);
  }
  const expectedSha256 =
    typeof entry.sha256 === "string" ? entry.sha256.trim().toLowerCase() : "";
  if (!/^[a-f0-9]{64}$/.test(expectedSha256)) {
    throw new Error(`Official plugin "${id}" is missing a valid SHA-256 digest (fail-closed)`);
  }
  const rawZipUrl = typeof entry.zipUrl === "string" ? entry.zipUrl.trim() : "";
  if (!rawZipUrl) {
    throw new Error(`Official plugin "${id}" is missing zipUrl in registry`);
  }
  const { buffer: zipBuf, usedMirror } = await fetchWithMirrorFallback(rawZipUrl, {
    mirror: options.mirror,
    autoFallbackMirror: options.autoFallbackMirror,
    fallbackMirrors: options.fallbackMirrors,
    allowInsecureHttp: options.allowInsecureHttp,
    maxBytes: MAX_DOWNLOAD_BYTES,
  });
  // Strict SHA-256 verification happens outside mirror fallback: fail closed immediately.
  const actualSha256 = createHash("sha256").update(zipBuf).digest("hex");
  if (actualSha256 !== expectedSha256) {
    throw new Error(
      `SHA-256 verification failed for "${id}": expected ${expectedSha256}, got ${actualSha256}`,
    );
  }

  let tempZipPath: string | undefined;
  try {
    mkdirSync(profile.cache, { recursive: true });
    tempZipPath = join(
      profile.cache,
      `cli-official-${id}-${process.pid}-${randomBytes(6).toString("hex")}.zip`,
    );
    writeFileSync(tempZipPath, zipBuf);
    const localRes = installPlugin(tempZipPath, {
      profile: profile.root,
      env: options.env,
    });
    const entryReplaces = Array.isArray(entry.replaces)
      ? entry.replaces
          .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          .map((item) => item.trim())
      : [];
    let replacesConflicts: string[] | undefined;
    let replacesHint: string | undefined;
    if (entryReplaces.length > 0) {
      const targetKeys = new Set(entryReplaces.map((item) => item.toLowerCase()));
      const installed = listPlugins({ profile: profile.root, env: options.env });
      const matched = installed.plugins
        .filter(
          (p) =>
            p.slug.toLowerCase() !== localRes.slug.toLowerCase() &&
            !p.pendingDelete &&
            (targetKeys.has(p.slug.toLowerCase()) || targetKeys.has(p.name.toLowerCase())),
        )
        .map((p) => p.slug);
      if (matched.length > 0) {
        replacesConflicts = matched;
        replacesHint = `提示：官方插件仓库中的 ${localRes.slug} 可替代已安装插件（${matched.join(", ")}）。如功能重复，可运行 y7nt plugin disable ${matched[0]} 或 y7nt plugin remove ${matched[0]}。`;
      }
    }
    return {
      ...localRes,
      source: "official",
      sha256: actualSha256,
      usedMirror,
      ...(entryReplaces.length > 0 ? { replaces: entryReplaces } : {}),
      ...(replacesConflicts ? { replacesConflicts } : {}),
      ...(replacesHint ? { replacesHint } : {}),
    };
  } finally {
    if (tempZipPath && existsSync(tempZipPath)) {
      rmSync(tempZipPath, { force: true });
    }
  }
}

export function installPlugin(
  rawSourcePath: string,
  options: {
    profile?: string;
    env?: Readonly<Record<string, string | undefined>>;
  } = {},
): PluginInstallResult {
  if (!rawSourcePath || typeof rawSourcePath !== "string") {
    throw new Error("Missing plugin source path (.zip, manifest.json, or directory)");
  }
  const sourcePath = resolve(rawSourcePath);
  if (!existsSync(sourcePath)) {
    throw new Error(`Plugin source not found: ${sourcePath}`);
  }

  const profile = resolveProfile({
    env: options.env ?? process.env,
    overrideRoot: options.profile,
  });

  let tempExtractDir: string | undefined;
  let stageDir: string | undefined;
  let backupDir: string | undefined;
  try {
    let sourceRoot: string;
    const lower = sourcePath.toLowerCase();
    if (statSync(sourcePath).isDirectory()) {
      sourceRoot = sourcePath;
    } else if (lower.endsWith(".zip")) {
      tempExtractDir = join(
        profile.cache,
        `cli-plugin-extract-${process.pid}-${randomBytes(6).toString("hex")}`,
      );
      safeExtractZipToDir(sourcePath, tempExtractDir);
      const foundRoot = findManifestRootDir(tempExtractDir);
      if (!foundRoot) {
        throw new Error("manifest.json not found inside zip archive");
      }
      sourceRoot = foundRoot;
    } else if (basename(lower) === "manifest.json") {
      sourceRoot = dirname(sourcePath);
    } else {
      throw new Error("Only .zip archives, manifest.json, or plugin directories are supported");
    }

    const manifestPath = join(sourceRoot, "manifest.json");
    if (!existsSync(manifestPath)) {
      throw new Error(`manifest.json not found in ${sourceRoot}`);
    }
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
    const rawSlug =
      manifest.manifestVersion === 2 && typeof manifest.id === "string" && manifest.id.trim()
        ? manifest.id.trim()
        : typeof manifest.slug === "string" && manifest.slug.trim()
          ? manifest.slug.trim()
          : typeof manifest.id === "string" && manifest.id.trim()
            ? manifest.id.trim()
            : "";
    const slug = assertSafeSlug(rawSlug);
    const permMeta = buildPermissionReminder(slug, manifest);

    mkdirSync(profile.plugins, { recursive: true });
    const destDir = resolve(profile.plugins, slug);
    if (!isStrictChildPath(profile.plugins, destDir)) {
      throw new Error(`Target plugin path escapes plugins directory: ${destDir}`);
    }

    // Atomic staged copy -> swap
    const token = `${process.pid}-${randomBytes(6).toString("hex")}`;
    stageDir = join(profile.plugins, `.y7nt-stage-${slug}-${token}`);
    cpSync(sourceRoot, stageDir, { recursive: true, force: true });

    const replaced = existsSync(destDir);
    if (replaced) {
      backupDir = join(profile.plugins, `.y7nt-prev-${slug}-${token}`);
      renameSync(destDir, backupDir);
    }
    try {
      renameSync(stageDir, destDir);
      stageDir = undefined;
    } catch (swapErr) {
      if (backupDir && existsSync(backupDir) && !existsSync(destDir)) {
        renameSync(backupDir, destDir);
      }
      throw swapErr;
    }
    if (backupDir && existsSync(backupDir)) {
      rmSync(backupDir, { recursive: true, force: true });
      backupDir = undefined;
    }

    return {
      ok: true,
      slug,
      name: typeof manifest.name === "string" && manifest.name.trim() ? manifest.name.trim() : slug,
      version: typeof manifest.version === "string" && manifest.version.trim() ? manifest.version.trim() : "0.0.0",
      destDir,
      replaced,
      restartRequired: true,
      source: "local",
      ...permMeta,
    };
  } finally {
    if (tempExtractDir && existsSync(tempExtractDir)) {
      rmSync(tempExtractDir, { recursive: true, force: true });
    }
    if (stageDir && existsSync(stageDir)) {
      rmSync(stageDir, { recursive: true, force: true });
    }
    if (backupDir && existsSync(backupDir)) {
      rmSync(backupDir, { recursive: true, force: true });
    }
  }
}

export function removePlugin(
  slug: string,
  options: {
    profile?: string;
    deleteData?: boolean;
    immediate?: boolean;
    env?: Readonly<Record<string, string | undefined>>;
  } = {},
): PluginRemoveResult {
  const safeSlug = assertSafeSlug(slug);
  const profile = resolveProfile({
    env: options.env ?? process.env,
    overrideRoot: options.profile,
  });
  const pluginDir = resolve(profile.plugins, safeSlug);
  if (!isStrictChildPath(profile.plugins, pluginDir)) {
    throw new Error(`Refusing to remove path outside plugins directory: ${pluginDir}`);
  }

  const configPath = getLiteLoaderConfigPath(profile.root);
  const deleteData = Boolean(options.deleteData);

  if (options.immediate) {
    if (existsSync(pluginDir)) {
      rmSync(pluginDir, { recursive: true, force: true });
    }
    if (deleteData) {
      const dataDir = resolve(profile.data, safeSlug);
      if (isStrictChildPath(profile.data, dataDir) && existsSync(dataDir)) {
        rmSync(dataDir, { recursive: true, force: true });
      }
    }
    if (existsSync(configPath)) {
      const cfg = readLiteLoaderConfig(configPath);
      const deleting = { ...(cfg.deleting_plugins ?? {}) };
      delete deleting[safeSlug];
      cfg.deleting_plugins = deleting;
      cfg.disabled_plugins = (cfg.disabled_plugins ?? []).filter((s) => s !== safeSlug);
      atomicWriteJson(configPath, cfg);
    }
    return {
      ok: true,
      action: "removed",
      slug: safeSlug,
      deleteData,
      configPath,
      pluginDir,
    };
  }

  const cfg = readLiteLoaderConfig(configPath);
  const deleting = { ...(cfg.deleting_plugins ?? {}) };
  deleting[safeSlug] = {
    delete_self: true,
    delete_data: deleteData,
    remove_data: deleteData,
  };
  cfg.deleting_plugins = deleting;
  atomicWriteJson(configPath, cfg);

  return {
    ok: true,
    action: "queued",
    slug: safeSlug,
    deleteData,
    configPath,
    pluginDir,
  };
}

export function formatPluginList(result: PluginListResult): string {
  const vnextCount = result.plugins.filter((p) => p.pluginFormat === "vnext").length;
  const v4Count = result.plugins.filter((p) => p.pluginFormat === "v4").length;
  const lines = [
    `Y7NT Plugins (${result.plugins.length} — ${vnextCount} vNext, ${v4Count} v4)`,
    `Profile: ${result.profile}`,
    `Dir    : ${result.pluginsDir}`,
    `Grants : ${result.grants.elevatedGrants} elevated, ${result.grants.kernelGrants} kernel` +
      (result.grants.kernelGrantIds.length > 0
        ? ` (${result.grants.kernelGrantIds.join(", ")})`
        : ""),
  ];
  if (result.plugins.length === 0) {
    lines.push("  (no plugins installed)");
    return lines.join("\n");
  }
  for (const p of result.plugins) {
    const flags: string[] = [];
    if (p.pluginFormat === "vnext") flags.push("vNext");
    else if (p.pluginFormat === "v4") flags.push("v4");
    if (!p.valid) flags.push("INVALID");
    if (p.pendingDelete) flags.push("pending-delete");
    else if (p.disabled) flags.push("disabled");
    else flags.push("enabled");
    if (p.pluginFormat === "vnext" && p.permissionTier) {
      flags.push(`tier:${p.permissionTier}`);
      if (p.permissionStatus && p.permissionStatus !== "approved") {
        flags.push(p.permissionStatus);
      }
    }
    lines.push(
      `  - ${p.slug} (${p.name} v${p.version}, ${p.type}) [${flags.join(", ")}]` +
        (p.error ? ` — ${p.error}` : ""),
    );
  }
  return lines.join("\n");
}

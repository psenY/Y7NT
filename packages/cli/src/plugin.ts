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
import { randomBytes } from "node:crypto";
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

const SAFE_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const MAX_ZIP_ENTRIES = 5000;
const MAX_ZIP_UNCOMPRESSED_BYTES = 256 * 1024 * 1024; // 256 MiB
const UNZIP_ZL_ENTRY_RE =
  /^([dlrwxstST-]{10})\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+\S+\s+\S+\s+(.*)$/;

export interface LiteLoaderConfigShape {
  enable_plugins?: boolean;
  disabled_plugins?: string[];
  deleting_plugins?: Record<string, { remove_data?: boolean; remove?: boolean } | boolean>;
  [key: string]: unknown;
}

export interface PluginListEntry {
  slug: string;
  name: string;
  version: string;
  type: string;
  description: string;
  authors: string[];
  repository?: string;
  dependencies: string[];
  disabled: boolean;
  pendingDelete: boolean;
  valid: boolean;
  error?: string;
  dir: string;
}

export interface PluginListResult {
  profile: string;
  pluginsDir: string;
  configPath: string;
  enablePlugins: boolean;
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
        const slug =
          typeof raw.slug === "string" && raw.slug.trim()
            ? raw.slug.trim()
            : typeof raw.id === "string" && raw.id.trim()
              ? raw.id.trim()
              : name;
        plugins.push({
          slug,
          name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : slug,
          version: typeof raw.version === "string" && raw.version.trim() ? raw.version.trim() : "0.0.0",
          type: typeof raw.type === "string" && raw.type.trim() ? raw.type.trim() : "extension",
          description: typeof raw.description === "string" ? raw.description : "",
          authors: normalizeAuthors(raw.authors ?? raw.author),
          repository: normalizeRepository(raw.repository),
          dependencies: normalizeDependencies(raw.dependencies),
          disabled: disabledSet.has(slug),
          pendingDelete: Object.prototype.hasOwnProperty.call(deletingObj, slug),
          valid: isSafePluginSlug(slug),
          ...(isSafePluginSlug(slug) ? {} : { error: `Unsafe slug "${slug}"` }),
          dir,
        });
      } catch (err) {
        plugins.push({
          slug: name,
          name,
          version: "0.0.0",
          type: "unknown",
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

  return {
    profile: profile.root,
    pluginsDir: profile.plugins,
    configPath,
    enablePlugins: cfg.enable_plugins !== false,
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

function findManifestRootDir(extractedRoot: string): string | undefined {
  if (existsSync(join(extractedRoot, "manifest.json"))) return extractedRoot;
  let entries: string[];
  try {
    entries = readdirSync(extractedRoot);
  } catch {
    return undefined;
  }
  for (const name of entries) {
    const child = join(extractedRoot, name);
    try {
      if (statSync(child).isDirectory() && existsSync(join(child, "manifest.json"))) {
        return child;
      }
    } catch {
      // Skip unreadable entry
    }
  }
  return undefined;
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
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      slug?: unknown;
      id?: unknown;
      name?: unknown;
      version?: unknown;
    };
    const rawSlug =
      typeof manifest.slug === "string" && manifest.slug.trim()
        ? manifest.slug.trim()
        : typeof manifest.id === "string" && manifest.id.trim()
          ? manifest.id.trim()
          : "";
    const slug = assertSafeSlug(rawSlug);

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
  deleting[safeSlug] = { remove_data: deleteData };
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
  const lines = [
    `Y7NT Plugins (${result.plugins.length})`,
    `Profile: ${result.profile}`,
    `Dir    : ${result.pluginsDir}`,
  ];
  if (result.plugins.length === 0) {
    lines.push("  (no plugins installed)");
    return lines.join("\n");
  }
  for (const p of result.plugins) {
    const flags: string[] = [];
    if (!p.valid) flags.push("INVALID");
    if (p.pendingDelete) flags.push("pending-delete");
    else if (p.disabled) flags.push("disabled");
    else flags.push("enabled");
    lines.push(
      `  - ${p.slug} (${p.name} v${p.version}, ${p.type}) [${flags.join(", ")}]` +
        (p.error ? ` — ${p.error}` : ""),
    );
  }
  return lines.join("\n");
}

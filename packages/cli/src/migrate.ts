/**
 * `y7nt migrate`: non-destructive migration of an existing LLQQNT / Y7NT
 * profile directory into an independent Y7NT profile (default `~/.y7nt`).
 *
 * STRICT SAFETY:
 *   - NEVER modifies or deletes `--from`.
 *   - Skips `.cache/`, `logs/`, and `ll-perf-probe/perf.log*`.
 *   - Optional `--skip-redirect-pic` skips `redirect-pic` / `redirect_pic` paths.
 *   - Copies `plugins/`, `data/LiteLoader/config.json`, and enabled plugin `data/`.
 *   - Supports `--dry-run` with zero filesystem writes.
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

export interface MigrateOptions {
  /** Source LLQQNT or Y7NT profile directory (never modified or deleted). */
  from: string;
  /** Target Y7NT profile directory (defaults to `~/.y7nt`). */
  to?: string;
  /** Skip paths matching `redirect-pic` / `redirect_pic`. */
  skipRedirectPic?: boolean;
  /** Report planned copies and skips without writing any files. */
  dryRun?: boolean;
}

export interface MigrateSkippedEntry {
  sourcePath: string;
  reason: string;
}

export interface MigrateResult {
  from: string;
  to: string;
  dryRun: boolean;
  skipRedirectPic: boolean;
  disabledSlugs: string[];
  copiedFiles: string[];
  skipped: MigrateSkippedEntry[];
  totalBytes: number;
}

interface LiteLoaderConfigLike {
  disabled_plugins?: unknown;
}

function readDisabledSlugs(fromDir: string): Set<string> {
  const cfgPath = join(fromDir, "data", "LiteLoader", "config.json");
  if (!existsSync(cfgPath)) return new Set();
  try {
    const parsed = JSON.parse(readFileSync(cfgPath, "utf8")) as LiteLoaderConfigLike;
    if (!Array.isArray(parsed.disabled_plugins)) return new Set();
    return new Set(
      parsed.disabled_plugins.filter((s): s is string => typeof s === "string" && s.length > 0),
    );
  } catch {
    return new Set();
  }
}

function collectPluginFolderToSlug(pluginsDir: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!existsSync(pluginsDir)) return map;
  let entries: string[];
  try {
    entries = readdirSync(pluginsDir);
  } catch {
    return map;
  }
  for (const name of entries) {
    const manifestPath = join(pluginsDir, name, "manifest.json");
    if (!existsSync(manifestPath)) continue;
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { slug?: unknown };
      if (typeof manifest.slug === "string" && manifest.slug.trim()) {
        map.set(name.toLowerCase(), manifest.slug.trim());
      }
    } catch {
      // Ignore unreadable manifest
    }
  }
  return map;
}

function getSkipReason(
  relPath: string,
  skipRedirectPic: boolean,
): string | undefined {
  const normalized = relPath.replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);
  const lowerSegments = segments.map((s) => s.toLowerCase());

  if (lowerSegments.includes(".cache")) {
    return "cache-dir (.cache/)";
  }
  if (lowerSegments.includes("logs")) {
    return "logs-dir (logs/)";
  }
  for (let i = 0; i < lowerSegments.length - 1; i++) {
    if (
      lowerSegments[i] === "ll-perf-probe" &&
      lowerSegments[i + 1]!.startsWith("perf.log")
    ) {
      return "perf-log (ll-perf-probe/perf.log*)";
    }
  }
  if (skipRedirectPic) {
    const lowerPath = normalized.toLowerCase();
    if (
      lowerPath.includes("redirectpic") ||
      lowerPath.includes("redirect-pic") ||
      lowerPath.includes("redirect_pic")
    ) {
      return "redirect-pic (--skip-redirect-pic)";
    }
  }
  return undefined;
}

function isNestedWithin(parentDir: string, candidateDir: string): boolean {
  const rel = relative(parentDir, candidateDir);
  if (rel === "") return true;
  return !rel.startsWith("..") && !isAbsolute(rel);
}

function copyTreeFiltered(options: {
  sourceRoot: string;
  targetRoot: string;
  baseFrom: string;
  skipRedirectPic: boolean;
  dryRun: boolean;
  copiedFiles: string[];
  skipped: MigrateSkippedEntry[];
  onBytes: (n: number) => void;
}): void {
  const {
    sourceRoot,
    targetRoot,
    baseFrom,
    skipRedirectPic,
    dryRun,
    copiedFiles,
    skipped,
    onBytes,
  } = options;

  if (!existsSync(sourceRoot)) return;

  const walk = (srcDir: string, dstDir: string): void => {
    const entries = readdirSync(srcDir, { withFileTypes: true });
    for (const entry of entries) {
      const srcPath = join(srcDir, entry.name);
      const dstPath = join(dstDir, entry.name);
      const relFromRoot = relative(baseFrom, srcPath);
      const reason = getSkipReason(relFromRoot, skipRedirectPic);
      if (reason) {
        skipped.push({ sourcePath: srcPath, reason });
        continue;
      }
      if (entry.isDirectory()) {
        walk(srcPath, dstPath);
      } else if (entry.isFile()) {
        const size = statSync(srcPath).size;
        onBytes(size);
        copiedFiles.push(dstPath);
        if (!dryRun) {
          mkdirSync(dirname(dstPath), { recursive: true });
          copyFileSync(srcPath, dstPath);
        }
      }
    }
  };

  walk(sourceRoot, targetRoot);
}

/**
 * Safely copies `plugins/`, `data/LiteLoader/config.json`, and enabled plugin
 * `data/` directories from `--from` to `--to` without ever altering `--from`.
 */
export function migrateProfile(options: MigrateOptions): MigrateResult {
  if (!options.from || !options.from.trim()) {
    throw new Error("Missing required --from <dir> argument");
  }
  const from = resolve(options.from);
  if (!existsSync(from)) {
    throw new Error(`Source directory does not exist: ${from}`);
  }
  if (!statSync(from).isDirectory()) {
    throw new Error(`Source path is not a directory: ${from}`);
  }

  const to = resolve(options.to ?? join(homedir(), ".y7nt"));
  if (isNestedWithin(from, to)) {
    throw new Error(
      `Target directory "${to}" must not be equal to or nested inside source "${from}"`,
    );
  }

  const skipRedirectPic = Boolean(options.skipRedirectPic);
  const dryRun = Boolean(options.dryRun);
  const disabledSet = readDisabledSlugs(from);
  const copiedFiles: string[] = [];
  const skipped: MigrateSkippedEntry[] = [];
  let totalBytes = 0;
  const addBytes = (n: number) => {
    totalBytes += n;
  };

  // 1. Copy plugins/
  const pluginsFrom = join(from, "plugins");
  const pluginsTo = join(to, "plugins");
  const folderToSlug = collectPluginFolderToSlug(pluginsFrom);
  copyTreeFiltered({
    sourceRoot: pluginsFrom,
    targetRoot: pluginsTo,
    baseFrom: from,
    skipRedirectPic,
    dryRun,
    copiedFiles,
    skipped,
    onBytes: addBytes,
  });

  // 2. Copy data/LiteLoader/config.json (only config.json, never logs/cache)
  const llConfigFrom = join(from, "data", "LiteLoader", "config.json");
  if (existsSync(llConfigFrom) && statSync(llConfigFrom).isFile()) {
    const llConfigTo = join(to, "data", "LiteLoader", "config.json");
    addBytes(statSync(llConfigFrom).size);
    copiedFiles.push(llConfigTo);
    if (!dryRun) {
      mkdirSync(dirname(llConfigTo), { recursive: true });
      copyFileSync(llConfigFrom, llConfigTo);
    }
  }

  // 3. Copy enabled plugin data/ subdirectories
  const dataFrom = join(from, "data");
  if (existsSync(dataFrom) && statSync(dataFrom).isDirectory()) {
    const dataEntries = readdirSync(dataFrom, { withFileTypes: true });
    for (const entry of dataEntries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.toLowerCase() === "liteloader") continue;

      const srcSubdir = join(dataFrom, entry.name);
      const relFromRoot = relative(from, srcSubdir);
      const pathSkipReason = getSkipReason(relFromRoot, skipRedirectPic);
      if (pathSkipReason) {
        skipped.push({ sourcePath: srcSubdir, reason: pathSkipReason });
        continue;
      }

      const mappedSlug = folderToSlug.get(entry.name.toLowerCase());
      if (
        disabledSet.has(entry.name) ||
        (mappedSlug !== undefined && disabledSet.has(mappedSlug))
      ) {
        skipped.push({
          sourcePath: srcSubdir,
          reason: `disabled-plugin (${mappedSlug ?? entry.name})`,
        });
        continue;
      }

      copyTreeFiltered({
        sourceRoot: srcSubdir,
        targetRoot: join(to, "data", entry.name),
        baseFrom: from,
        skipRedirectPic,
        dryRun,
        copiedFiles,
        skipped,
        onBytes: addBytes,
      });
    }
  }

  return {
    from,
    to,
    dryRun,
    skipRedirectPic,
    disabledSlugs: [...disabledSet],
    copiedFiles,
    skipped,
    totalBytes,
  };
}

export function formatMigrateResult(res: MigrateResult): string {
  const modeLabel = res.dryRun ? "DRY RUN" : "COPIED";
  const lines = [
    `Y7NT Migrate (${modeLabel})`,
    "======================",
    `From         : ${res.from} (untouched)`,
    `To           : ${res.to}`,
    `Skip pic     : ${res.skipRedirectPic ? "yes" : "no"}`,
    `Files        : ${res.copiedFiles.length} (${res.totalBytes} bytes)`,
    `Skipped      : ${res.skipped.length}`,
  ];
  if (res.disabledSlugs.length > 0) {
    lines.push(`Disabled     : ${res.disabledSlugs.join(", ")}`);
  }
  return lines.join("\n");
}

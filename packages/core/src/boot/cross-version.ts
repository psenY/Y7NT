/**
 * Cross-version persistence migrator for QQNT `versions/` directories.
 *
 * Watches `versions/` for staged `readyVersion` / newly unpacked versions and
 * atomically provisions the signature-safe Y7NT `resources/app.asar` shim so
 * QQNT updates never silently strip Y7NT.
 */

import {
  existsSync,
  readdirSync,
  watch,
  type FSWatcher,
} from "node:fs";
import { join, resolve, sep } from "node:path";

import { getRawFs, writeAppAsarShimAtomic } from "./mini-asar";
import { readVersionsConfig, type VersionsConfigSnapshot } from "./updater-watch";

const VERSION_DIR_RE = /^\d+(?:\.\d+)+(?:[-._][0-9A-Za-z]+)*$/;
const DEFAULT_DEBOUNCE_MS = 800;
const DEFAULT_RETRY_COUNT = 3;

export interface CrossVersionSyncResult {
  curVersion?: string;
  readyVersion?: string;
  migrated: string[];
  unchanged: string[];
  skipped: Array<{ version: string; reason: string }>;
  errors: Array<{ version: string; error: string }>;
  permissionDenied: boolean;
  lastSyncAt: string;
}

export interface CrossVersionMigratorOptions {
  qqVersionsDir: string;
  entryPath: string;
  profilePath?: string;
  enabled?: boolean;
  log?: (level: "INFO" | "WARN" | "ERROR", msg: string) => void;
  debounceMs?: number;
  retryCount?: number;
}

export interface CrossVersionMigrator {
  syncAllVersions(): CrossVersionSyncResult;
  startWatching(): void;
  flushSync(): CrossVersionSyncResult | undefined;
  getLastResult(): CrossVersionSyncResult | undefined;
  dispose(): void;
}

function isSafeVersionSegment(version: string): boolean {
  if (!version || version === "." || version === "..") return false;
  if (version.includes("/") || version.includes("\\") || version.includes("\0")) {
    return false;
  }
  if (version.includes("..")) return false;
  return true;
}

function isStrictlyInsideDir(candidate: string, baseDir: string): boolean {
  const caseInsensitive = process.platform === "win32";
  const normBase = caseInsensitive ? resolve(baseDir).toLowerCase() : resolve(baseDir);
  const normCandidate = caseInsensitive ? resolve(candidate).toLowerCase() : resolve(candidate);
  const prefix = normBase.endsWith(sep) ? normBase : normBase + sep;
  return normCandidate.startsWith(prefix);
}

function isValidPackageJson(pkgJsonPath: string): boolean {
  try {
    const raw = getRawFs().readFileSync(pkgJsonPath, "utf8");
    const sanitized = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    const parsed = JSON.parse(sanitized) as unknown;
    return Boolean(parsed) && typeof parsed === "object" && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

function isExistingFile(filePath: string): boolean {
  try {
    return getRawFs().statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function sleepSyncShort(ms: number): void {
  if (ms <= 0) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // Environment may disallow Atomics.wait on main thread; skip busy wait.
  }
}

function isPermissionCode(code: string | undefined): boolean {
  return code === "EACCES" || code === "EPERM";
}

function isRetryableCode(code: string | undefined): boolean {
  return code === "EBUSY" || code === "EPERM";
}

export function createCrossVersionMigrator(
  options: CrossVersionMigratorOptions,
): CrossVersionMigrator {
  const enabled = options.enabled !== false;
  const debounceMs =
    typeof options.debounceMs === "number" && options.debounceMs >= 0
      ? options.debounceMs
      : DEFAULT_DEBOUNCE_MS;
  const retryCount =
    typeof options.retryCount === "number" && options.retryCount >= 1
      ? Math.trunc(options.retryCount)
      : DEFAULT_RETRY_COUNT;
  const log = options.log;
  const qqVersionsDir = options.qqVersionsDir;

  let watcher: FSWatcher | undefined;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let lastResult: CrossVersionSyncResult | undefined;
  let loggedPermissionDenied = false;
  const loggedNonY7ntVersions = new Set<string>();
  let disposed = false;

  const logPermissionDeniedOnce = (detail: string): void => {
    if (loggedPermissionDenied) return;
    loggedPermissionDenied = true;
    log?.("WARN", `Permission denied while syncing QQNT versions: ${detail}`);
  };

  const clearDebounce = (): void => {
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer);
      debounceTimer = undefined;
    }
  };

  const syncAllVersions = (): CrossVersionSyncResult => {
    const result: CrossVersionSyncResult = {
      migrated: [],
      unchanged: [],
      skipped: [],
      errors: [],
      permissionDenied: false,
      lastSyncAt: new Date().toISOString(),
    };

    if (!enabled) {
      lastResult = result;
      return result;
    }

    let cfg: VersionsConfigSnapshot | undefined;
    try {
      cfg = readVersionsConfig(join(qqVersionsDir, "config.json"));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      const msg = err instanceof Error ? err.message : String(err);
      if (isPermissionCode(code)) {
        result.permissionDenied = true;
        logPermissionDeniedOnce(msg);
      } else {
        result.errors.push({ version: "config.json", error: msg });
        log?.("WARN", `Failed to read versions/config.json: ${msg}`);
      }
    }

    if (cfg?.curVersion) result.curVersion = cfg.curVersion;
    if (cfg?.readyVersion) result.readyVersion = cfg.readyVersion;

    const errorVersions = new Set(cfg?.onErrorVersions ?? []);
    const candidates: string[] = [];
    const seen = new Set<string>();
    const addCandidate = (ver: string | undefined) => {
      if (!ver || seen.has(ver)) return;
      seen.add(ver);
      candidates.push(ver);
    };

    addCandidate(cfg?.readyVersion);
    addCandidate(cfg?.curVersion);

    try {
      const entries = readdirSync(qqVersionsDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && VERSION_DIR_RE.test(d.name))
        .map((d) => d.name)
        .sort();
      for (const name of entries) {
        addCandidate(name);
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      const msg = err instanceof Error ? err.message : String(err);
      if (isPermissionCode(code)) {
        result.permissionDenied = true;
        logPermissionDeniedOnce(msg);
        lastResult = result;
        return result;
      }
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        result.errors.push({ version: ".", error: msg });
      }
    }

    for (const version of candidates) {
      if (!isSafeVersionSegment(version)) {
        result.skipped.push({ version, reason: "unsafe-version-name" });
        continue;
      }
      if (errorVersions.has(version)) {
        result.skipped.push({ version, reason: "on-error-version" });
        continue;
      }

      const versionDir = join(qqVersionsDir, version);
      if (!isStrictlyInsideDir(versionDir, qqVersionsDir)) {
        result.skipped.push({ version, reason: "unsafe-version-name" });
        continue;
      }
      if (!existsSync(versionDir)) {
        result.skipped.push({ version, reason: "missing-version-dir" });
        continue;
      }

      const resourcesDir = join(versionDir, "resources");
      const versionAppDir = join(resourcesDir, "app");
      const pkgJsonPath = join(versionAppDir, "package.json");
      const applicationAsarPath = join(versionAppDir, "application.asar");

      if (!isExistingFile(applicationAsarPath) || !isValidPackageJson(pkgJsonPath)) {
        result.skipped.push({ version, reason: "incomplete-version" });
        continue;
      }

      let lastErr: unknown;
      let succeeded = false;
      for (let attempt = 1; attempt <= retryCount; attempt++) {
        try {
          const writeRes = writeAppAsarShimAtomic(resourcesDir, {
            versionAppDir,
            entryPath: options.entryPath,
            profilePath: options.profilePath,
          });
          if (writeRes.action === "unchanged") {
            result.unchanged.push(version);
          } else {
            result.migrated.push(version);
          }
          succeeded = true;
          break;
        } catch (err) {
          lastErr = err;
          const code = (err as NodeJS.ErrnoException | undefined)?.code;
          if (code === "ERR_NON_Y7NT_ASAR") {
            result.skipped.push({ version, reason: "existing-non-y7nt-app-asar" });
            if (!loggedNonY7ntVersions.has(version)) {
              loggedNonY7ntVersions.add(version);
              log?.(
                "WARN",
                `Skipped version ${version}: existing app.asar is not Y7NT-managed.`,
              );
            }
            succeeded = true;
            break;
          }
          if (attempt < retryCount && isRetryableCode(code)) {
            sleepSyncShort(20 * attempt);
            continue;
          }
          break;
        }
      }

      if (!succeeded && lastErr !== undefined) {
        const code = (lastErr as NodeJS.ErrnoException | undefined)?.code;
        const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
        if (isPermissionCode(code)) {
          result.permissionDenied = true;
          logPermissionDeniedOnce(`${version}: ${msg}`);
        } else {
          log?.("WARN", `Failed to sync version ${version}: ${msg}`);
        }
        result.errors.push({ version, error: msg });
      }
    }

    if (result.migrated.length > 0) {
      log?.(
        "INFO",
        `Synced Y7NT app.asar shim to version(s): ${result.migrated.join(", ")}`,
      );
    }

    lastResult = result;
    return result;
  };

  const scheduleSync = (): void => {
    if (disposed || !enabled) return;
    clearDebounce();
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      if (disposed || !enabled) return;
      syncAllVersions();
    }, debounceMs);
    debounceTimer.unref?.();
  };

  return {
    syncAllVersions,
    startWatching() {
      if (disposed || !enabled || watcher) return;
      const res = syncAllVersions();
      if (!res.permissionDenied) {
        log?.(
          "INFO",
          `Watching ${qqVersionsDir} (cur=${res.curVersion ?? "unknown"}, migrated=${res.migrated.length}, unchanged=${res.unchanged.length}, skipped=${res.skipped.length})`,
        );
      }
      try {
        watcher = watch(qqVersionsDir, { persistent: false }, () => {
          scheduleSync();
        });
        watcher.on("error", (err) => {
          const code = (err as NodeJS.ErrnoException | undefined)?.code;
          const msg = err instanceof Error ? err.message : String(err);
          if (isPermissionCode(code)) {
            logPermissionDeniedOnce(msg);
          } else {
            log?.("WARN", `Watcher error on ${qqVersionsDir}: ${msg}`);
          }
        });
        watcher.unref?.();
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code;
        const msg = err instanceof Error ? err.message : String(err);
        if (isPermissionCode(code)) {
          logPermissionDeniedOnce(msg);
        } else {
          log?.("WARN", `Failed to watch ${qqVersionsDir}: ${msg}`);
        }
      }
    },
    flushSync() {
      if (disposed || !enabled) return undefined;
      clearDebounce();
      return syncAllVersions();
    },
    getLastResult() {
      return lastResult;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearDebounce();
      if (watcher) {
        try {
          watcher.close();
        } catch {
          // Ignore close error
        }
        watcher = undefined;
      }
    },
  };
}

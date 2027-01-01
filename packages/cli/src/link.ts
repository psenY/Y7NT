/**
 * `y7nt link` / `y7nt unlink` / `syncAllQqVersions`:
 * Stock-safe cross-version linking for QQNT.
 *
 * STRICT COMPLIANCE:
 * ZERO binary patching (`QQNT.dll`, `WINMM.dll`, `.dll`, `.exe`, `.node`, `.asar`, etc.).
 * - In `"app-asar"` mode (default `"auto"` on stock QQNT installs), writes an
 *   isolated ~1KB pure-JS `versions/<ver>/resources/app.asar` shim via
 *   `@y7nt/core/boot` without modifying `QQ.exe`, `QQNT.dll`, `resources/app/package.json`,
 *   `application.asar`, `wrapper.node`, or `major.node`.
 * - In legacy `"app-launcher"` mode (when targeting an `app_launcher` directory or
 *   synthetic fixture without `application.asar` / stock `package.json`), manages
 *   plain JavaScript `app_launcher/index.js` atomically with a `.bak-y7nt` backup.
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import {
  createCrossVersionMigrator,
  inspectMiniAsar,
  readVersionsConfig,
  removeAppAsarShim,
  writeAppAsarShimAtomic,
} from "@y7nt/core/boot";

export const BACKUP_SUFFIX = ".bak-y7nt";
export const LAUNCHER_MARKER = "// y7nt-managed-launcher";

const FORBIDDEN_BINARY_EXTS = new Set([
  ".dll",
  ".exe",
  ".node",
  ".so",
  ".dylib",
  ".sys",
  ".asar",
]);

const FORBIDDEN_HOST_BASENAMES = new Set([
  "qqnt.dll",
  "winmm.dll",
  "dbghelp.dll",
  "version.dll",
  "application.asar",
  "wrapper.node",
  "major.node",
  "qq.exe",
  "qqex.exe",
]);

export type LinkMode = "auto" | "app-asar" | "app-launcher";

export interface LinkOptions {
  /** Allow linking even when `entryPath` does not yet exist on disk. */
  allowMissingEntry?: boolean;
  /** Linking strategy: `"auto"` selects `"app-asar"` on stock QQNT layouts. */
  mode?: LinkMode;
  /** Force overwriting an existing non-Y7NT-managed `app.asar` shim. */
  force?: boolean;
}

export interface UnlinkOptions {
  /** Force restoring `.bak-y7nt` or removing non-Y7NT-managed `app.asar`. */
  force?: boolean;
  /** Unlink strategy: `"auto"` detects Y7NT-managed `app.asar` and legacy backup. */
  mode?: LinkMode;
}

export interface LinkResult {
  action: "linked" | "updated" | "unchanged";
  mode: "app-asar" | "app-launcher";
  launcherPath: string;
  backupPath?: string;
  createdBackup: boolean;
  entryPath: string;
  profilePath?: string;
  qqVersion?: string;
  bytes?: number;
}

export interface UnlinkResult {
  action: "restored" | "removed" | "noop";
  mode: "app-asar" | "app-launcher";
  launcherPath: string;
  backupPath?: string;
  message: string;
}

export interface SyncVersionsOptions {
  enabled?: boolean;
  debounceMs?: number;
  retryCount?: number;
  log?: (level: "INFO" | "WARN" | "ERROR", message: string) => void;
}

export type SyncVersionsReport = ReturnType<
  ReturnType<typeof createCrossVersionMigrator>["syncAllVersions"]
>;

interface ResolvedTargetPaths {
  resolvedInput: string;
  isDirectAppLauncher: boolean;
  versionAppDir: string;
  versionResourcesDir: string;
  legacyLauncherPath: string;
  appAsarPath: string;
}

function assertNotBinaryPath(targetPath: string, label: string): void {
  const ext = extname(targetPath).toLowerCase();
  const base = basename(targetPath).toLowerCase();
  if (FORBIDDEN_BINARY_EXTS.has(ext) || FORBIDDEN_HOST_BASENAMES.has(base)) {
    throw new Error(
      `Refusing to touch binary/host file for ${label}: "${targetPath}". Y7NT never patches binaries (QQNT.dll / WINMM.dll / application.asar / etc.).`,
    );
  }
}

function isValidVersionSegment(ver: string | undefined): ver is string {
  return Boolean(
    ver && !ver.includes("..") && !ver.includes("/") && !ver.includes("\\"),
  );
}

function resolveTargetPaths(appDir: string): ResolvedTargetPaths {
  const resolved = resolve(appDir);
  assertNotBinaryPath(resolved, "appDir");

  if (basename(resolved).toLowerCase() === "app_launcher") {
    const versionAppDir = dirname(resolved);
    const versionResourcesDir = dirname(versionAppDir);
    return {
      resolvedInput: resolved,
      isDirectAppLauncher: true,
      versionAppDir,
      versionResourcesDir,
      legacyLauncherPath: join(resolved, "index.js"),
      appAsarPath: join(versionResourcesDir, "app.asar"),
    };
  }

  const versionsConfigPath = join(resolved, "versions", "config.json");
  if (existsSync(versionsConfigPath)) {
    let curVersion: string | undefined;
    try {
      curVersion = readVersionsConfig(versionsConfigPath)?.curVersion;
    } catch (err) {
      throw new Error(
        `无法读取 QQNT 版本配置 "${versionsConfigPath}"：${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!isValidVersionSegment(curVersion)) {
      throw new Error(`versions/config.json 中的 curVersion 无效："${String(curVersion)}"`);
    }
    const versionAppDir = join(resolved, "versions", curVersion, "resources", "app");
    const versionResourcesDir = dirname(versionAppDir);
    return {
      resolvedInput: resolved,
      isDirectAppLauncher: false,
      versionAppDir,
      versionResourcesDir,
      legacyLauncherPath: join(versionAppDir, "app_launcher", "index.js"),
      appAsarPath: join(versionResourcesDir, "app.asar"),
    };
  }

  const versionResourcesDir = dirname(resolved);
  return {
    resolvedInput: resolved,
    isDirectAppLauncher: false,
    versionAppDir: resolved,
    versionResourcesDir,
    legacyLauncherPath: join(resolved, "app_launcher", "index.js"),
    appAsarPath: join(versionResourcesDir, "app.asar"),
  };
}

export function isStockAppAsarLayout(versionAppDir: string): boolean {
  if (existsSync(join(versionAppDir, "application.asar"))) {
    return true;
  }
  const pkgPath = join(versionAppDir, "package.json");
  if (!existsSync(pkgPath)) {
    return false;
  }
  try {
    const raw = readFileSync(pkgPath, "utf8");
    const clean = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    const parsed = JSON.parse(clean) as { main?: unknown };
    return (
      Boolean(parsed) &&
      typeof parsed === "object" &&
      typeof parsed.main === "string" &&
      parsed.main.includes("application.asar")
    );
  } catch {
    return false;
  }
}

function resolveLinkMode(
  target: ResolvedTargetPaths,
  requested: LinkMode | undefined,
): "app-asar" | "app-launcher" {
  if (requested === "app-asar") return "app-asar";
  if (requested === "app-launcher") return "app-launcher";
  if (target.isDirectAppLauncher) return "app-launcher";
  return isStockAppAsarLayout(target.versionAppDir) ? "app-asar" : "app-launcher";
}

function atomicWriteFile(filePath: string, content: string): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(dir, `.${basename(filePath)}.y7nt-tmp-${process.pid}-${Date.now()}`);
  writeFileSync(tmpPath, content, "utf8");
  try {
    renameSync(tmpPath, filePath);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

function atomicCopyFile(srcPath: string, destPath: string): void {
  const dir = dirname(destPath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(dir, `.${basename(destPath)}.y7nt-bak-tmp-${process.pid}-${Date.now()}`);
  copyFileSync(srcPath, tmpPath);
  try {
    renameSync(tmpPath, destPath);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

function formatJsStringLiteral(value: string): string {
  return JSON.stringify(value);
}

function buildLauncherContent(entryPath: string, profilePath?: string): string {
  const lines = [LAUNCHER_MARKER];
  if (profilePath) {
    lines.push(`process.env.Y7NT_PROFILE = ${formatJsStringLiteral(profilePath)};`);
  }
  lines.push(`require(${formatJsStringLiteral(entryPath)});`);
  return `${lines.join("\n")}\n`;
}

function restoreLegacyBackup(
  launcherPath: string,
  force: boolean,
): UnlinkResult {
  const backupPath = `${launcherPath}${BACKUP_SUFFIX}`;
  if (!existsSync(backupPath)) {
    return {
      action: "noop",
      mode: "app-launcher",
      launcherPath,
      backupPath,
      message: `未找到备份文件 ${backupPath}，无需恢复。`,
    };
  }

  if (existsSync(launcherPath) && !force) {
    const currentContent = readFileSync(launcherPath, "utf8");
    if (!currentContent.includes(LAUNCHER_MARKER)) {
      throw new Error(
        `拒绝覆盖 "${launcherPath}"：当前文件不包含 "${LAUNCHER_MARKER}"，可能已被 QQNT 更新覆盖。如确认要从备份恢复，请添加 --force。`,
      );
    }
  }

  atomicCopyFile(backupPath, launcherPath);
  rmSync(backupPath, { force: true });

  return {
    action: "restored",
    mode: "app-launcher",
    launcherPath,
    backupPath,
    message: `已从 ${backupPath} 恢复 ${launcherPath}。`,
  };
}

/**
 * Links QQNT to load the specified Y7NT JS entry path.
 * - `"auto"` (default) uses stock-safe `resources/app.asar` on real QQNT layouts
 *   and never modifies `resources/app/package.json` or any Tencent binary.
 * - Falls back to legacy `app_launcher/index.js` (with `.bak-y7nt` backup) for
 *   direct `app_launcher` paths or synthetic unit-test fixtures without
 *   `application.asar` / stock `package.json`.
 */
export function linkLauncher(
  appDir: string,
  entryPath: string,
  profilePath?: string,
  options: LinkOptions = {},
): LinkResult {
  const target = resolveTargetPaths(appDir);
  const resolvedEntry = resolve(entryPath);
  const resolvedProfile = profilePath ? resolve(profilePath) : undefined;

  assertNotBinaryPath(resolvedEntry, "entryPath");
  if (resolvedProfile) {
    assertNotBinaryPath(resolvedProfile, "profilePath");
  }
  if (!options.allowMissingEntry && !existsSync(resolvedEntry)) {
    throw new Error(
      `入口文件不存在："${resolvedEntry}"。请先构建 Y7NT 或指定有效的 --entry 路径。`,
    );
  }

  const mode = resolveLinkMode(target, options.mode);

  if (mode === "app-asar") {
    const res = writeAppAsarShimAtomic(target.versionResourcesDir, {
      versionAppDir: target.versionAppDir,
      entryPath: resolvedEntry,
      profilePath: resolvedProfile,
      force: options.force,
    });
    const action: LinkResult["action"] =
      res.action === "created" ? "linked" : res.action;
    return {
      action,
      mode: "app-asar",
      launcherPath: res.asarPath,
      createdBackup: false,
      entryPath: res.entryPath,
      profilePath: res.profilePath,
      qqVersion: res.qqVersion,
      bytes: res.bytes,
    };
  }

  const launcherPath = target.legacyLauncherPath;
  const backupPath = `${launcherPath}${BACKUP_SUFFIX}`;
  const existed = existsSync(launcherPath);
  let createdBackup = false;

  if (existed && !existsSync(backupPath)) {
    atomicCopyFile(launcherPath, backupPath);
    createdBackup = true;
  }

  const content = buildLauncherContent(resolvedEntry, resolvedProfile);
  atomicWriteFile(launcherPath, content);

  return {
    action: existed ? "updated" : "linked",
    mode: "app-launcher",
    launcherPath,
    backupPath: existsSync(backupPath) ? backupPath : undefined,
    createdBackup,
    entryPath: resolvedEntry,
    profilePath: resolvedProfile,
  };
}

/**
 * Removes Y7NT's `resources/app.asar` shim and/or restores legacy
 * `app_launcher/index.js` cleanly from its `.bak-y7nt` backup.
 */
export function unlinkLauncher(
  appDir: string,
  options: UnlinkOptions = {},
): UnlinkResult {
  const target = resolveTargetPaths(appDir);
  const force = Boolean(options.force);
  const requestedMode = options.mode ?? "auto";

  const shouldUseAppAsar =
    requestedMode === "app-asar" ||
    (requestedMode !== "app-launcher" &&
      !target.isDirectAppLauncher &&
      inspectMiniAsar(target.appAsarPath).isY7ntManaged);

  if (shouldUseAppAsar) {
    const shimRes = removeAppAsarShim(target.versionResourcesDir, { force });
    let legacyNote = "";
    const legacyBackup = `${target.legacyLauncherPath}${BACKUP_SUFFIX}`;
    let restoredLegacyBackup: string | undefined;
    if (existsSync(legacyBackup)) {
      const legacyCurrent = existsSync(target.legacyLauncherPath)
        ? readFileSync(target.legacyLauncherPath, "utf8")
        : "";
      if (force || !legacyCurrent || legacyCurrent.includes(LAUNCHER_MARKER)) {
        const legacyRes = restoreLegacyBackup(target.legacyLauncherPath, force);
        if (legacyRes.action === "restored") {
          restoredLegacyBackup = legacyBackup;
          legacyNote = ` 同时${legacyRes.message}`;
        }
      }
    }
    return {
      action: shimRes.action,
      mode: "app-asar",
      launcherPath: shimRes.asarPath,
      ...(restoredLegacyBackup ? { backupPath: restoredLegacyBackup } : {}),
      message: `${shimRes.message}${legacyNote}`,
    };
  }

  return restoreLegacyBackup(target.legacyLauncherPath, force);
}

/**
 * Synchronizes Y7NT's stock-safe `resources/app.asar` shim across `curVersion`,
 * `readyVersion`, and valid sibling version directories under QQNT `versions/`.
 */
export function syncAllQqVersions(
  qqInstallDir: string,
  entryPath: string,
  profilePath?: string,
  options: SyncVersionsOptions = {},
): SyncVersionsReport {
  const resolvedRoot = resolve(qqInstallDir);
  assertNotBinaryPath(resolvedRoot, "qqInstallDir");
  const resolvedEntry = resolve(entryPath);
  assertNotBinaryPath(resolvedEntry, "entryPath");
  const resolvedProfile = profilePath ? resolve(profilePath) : undefined;
  if (resolvedProfile) {
    assertNotBinaryPath(resolvedProfile, "profilePath");
  }

  const versionsDir =
    basename(resolvedRoot).toLowerCase() === "versions"
      ? resolvedRoot
      : join(resolvedRoot, "versions");

  const migrator = createCrossVersionMigrator({
    qqVersionsDir: versionsDir,
    entryPath: resolvedEntry,
    profilePath: resolvedProfile,
    enabled: options.enabled,
    debounceMs: options.debounceMs,
    retryCount: options.retryCount,
    log: options.log,
  });
  return migrator.syncAllVersions();
}

/**
 * `y7nt link` / `y7nt unlink`: manages `app_launcher/index.js` atomically with
 * a `.bak-y7nt` backup.
 *
 * STRICT COMPLIANCE:
 * ZERO binary patching (`QQNT.dll`, `WINMM.dll`, `.dll`, `.exe`, `.node`, etc.).
 * Only operates on the plain JavaScript `app_launcher/index.js` entrypoint.
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";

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

export interface LinkResult {
  action: "linked" | "updated";
  launcherPath: string;
  backupPath?: string;
  createdBackup: boolean;
  entryPath: string;
  profilePath?: string;
}

export interface UnlinkResult {
  action: "restored" | "noop";
  launcherPath: string;
  backupPath: string;
  message: string;
}

function assertNotBinaryPath(targetPath: string, label: string): void {
  const ext = extname(targetPath).toLowerCase();
  if (FORBIDDEN_BINARY_EXTS.has(ext)) {
    throw new Error(
      `Refusing to touch binary file for ${label}: "${targetPath}". Y7NT never patches binaries (QQNT.dll / WINMM.dll / etc.).`,
    );
  }
}

function resolveLauncherPath(appDir: string): string {
  const resolved = resolve(appDir);
  assertNotBinaryPath(resolved, "appDir");
  if (basename(resolved).toLowerCase() === "app_launcher") {
    return join(resolved, "index.js");
  }
  return join(resolved, "app_launcher", "index.js");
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

/**
 * Links `app_launcher/index.js` to load the specified Y7NT JS entry path.
 * Creates an atomic `.bak-y7nt` backup before updating an existing launcher.
 */
export function linkLauncher(
  appDir: string,
  entryPath: string,
  profilePath?: string,
): LinkResult {
  const launcherPath = resolveLauncherPath(appDir);
  const resolvedEntry = resolve(entryPath);
  const resolvedProfile = profilePath ? resolve(profilePath) : undefined;

  assertNotBinaryPath(resolvedEntry, "entryPath");
  if (resolvedProfile) {
    assertNotBinaryPath(resolvedProfile, "profilePath");
  }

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
    launcherPath,
    backupPath: existsSync(backupPath) ? backupPath : undefined,
    createdBackup,
    entryPath: resolvedEntry,
    profilePath: resolvedProfile,
  };
}

/**
 * Restores `app_launcher/index.js` cleanly from its `.bak-y7nt` backup and
 * removes the backup file.
 */
export function unlinkLauncher(appDir: string): UnlinkResult {
  const launcherPath = resolveLauncherPath(appDir);
  const backupPath = `${launcherPath}${BACKUP_SUFFIX}`;

  if (!existsSync(backupPath)) {
    return {
      action: "noop",
      launcherPath,
      backupPath,
      message: `No backup found at ${backupPath}; nothing restored.`,
    };
  }

  atomicCopyFile(backupPath, launcherPath);
  rmSync(backupPath, { force: true });

  return {
    action: "restored",
    launcherPath,
    backupPath,
    message: `Restored ${launcherPath} from ${backupPath}.`,
  };
}

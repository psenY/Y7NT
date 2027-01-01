/**
 * `y7nt persist enable|status|disable`: self-healing cross-version persistence
 * guard for stock QQNT installs.
 *
 * Components written under `<profile>/configs/` (never modifies QQNT binaries,
 * `package.json`, `application.asar`, `wrapper.node`, or `major.node`):
 * - `y7nt-sync.cjs`: self-contained zero-dep Node script embedding a minimal
 *   ASAR v1 packer; supports `--sync-only` (~15ms) and `--launch [args...]`.
 * - `y7nt-launch.vbs` (Windows, silent window style 0) / `y7nt-launch.sh` (Unix).
 * - `y7nt-persist-shortcuts.json`: backup manifest of original `.lnk` targets.
 * - `y7nt-persist-state.json`: last sync result written by `y7nt-sync.cjs`.
 *
 * On Windows, optionally registers:
 * - `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\Y7NTAutoSync`
 * - User-writable Desktop & Start Menu `QQ.lnk` shortcuts (and if Public Desktop
 *   `QQ.lnk` is not writable without elevation, leaves it untouched and creates
 *   user-local `%USERPROFILE%\Desktop\QQ (Y7NT).lnk` marked `createdByY7nt: true`).
 */

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { resolveProfile } from "@y7nt/core/boot";
import { listConfig, setConfigValue } from "./config";
import { detectQqInstall, type WindowsRegistryReader } from "./doctor";
import { resolveDefaultLauncherEntry } from "./setup";

export const PERSIST_SYNC_SCRIPT_NAME = "y7nt-sync.cjs";
export const PERSIST_VBS_LAUNCHER_NAME = "y7nt-launch.vbs";
export const PERSIST_SH_LAUNCHER_NAME = "y7nt-launch.sh";
export const PERSIST_SHORTCUT_MANIFEST_NAME = "y7nt-persist-shortcuts.json";
export const PERSIST_STATE_NAME = "y7nt-persist-state.json";

export const WINDOWS_RUN_KEY =
  "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
export const WINDOWS_RUN_VALUE_NAME = "Y7NTAutoSync";

export interface PersistCommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

export type PersistCommandRunner = (
  command: string,
  args: readonly string[],
  env?: Readonly<Record<string, string | undefined>>,
) => PersistCommandResult;

export interface ShortcutMetadata {
  path: string;
  exists: boolean;
  writable: boolean;
  targetPath: string;
  arguments: string;
  workingDirectory: string;
  iconLocation: string;
}

export interface ShortcutWriteSpec {
  targetPath: string;
  arguments: string;
  workingDirectory: string;
  iconLocation: string;
}

export interface ShortcutAdapter {
  inspect(shortcutPath: string): ShortcutMetadata;
  write(shortcutPath: string, spec: ShortcutWriteSpec): void;
  remove(shortcutPath: string): void;
}

export interface ShortcutBackupEntry {
  shortcutPath: string;
  targetPath: string;
  arguments: string;
  workingDirectory: string;
  iconLocation: string;
  createdByY7nt: boolean;
  backedUpAt: string;
}

export interface ShortcutBackupManifest {
  schemaVersion: 1;
  entries: Record<string, ShortcutBackupEntry>;
}

export interface PersistSyncState {
  curVersion?: string;
  readyVersion?: string;
  migrated: string[];
  unchanged: string[];
  skipped: Array<{ version: string; reason: string }>;
  errors: Array<{ version: string; error: string }>;
  permissionDenied: boolean;
  lastSyncAt: string;
  qqInstallDir?: string;
  entryPath?: string;
  profilePath?: string;
  disabled?: boolean;
}

export interface SyncScriptOptions {
  qqInstallDir: string;
  entryPath: string;
  profilePath: string;
  nodeExecPath?: string;
}

export interface PersistCommonOptions {
  qqDir?: string;
  profile?: string;
  entry?: string;
  nodeExecPath?: string;
  dryRun?: boolean;
  env?: Readonly<Record<string, string | undefined>>;
  platform?: NodeJS.Platform;
  registryReader?: WindowsRegistryReader;
  commandRunner?: PersistCommandRunner;
  shortcutAdapter?: ShortcutAdapter;
}

export interface EnablePersistOptions extends PersistCommonOptions {
  autostart?: boolean;
  shortcuts?: boolean;
}

export interface PersistStatusResult {
  readOnly: true;
  platform: NodeJS.Platform;
  profile: string;
  enabled: boolean;
  autoMigrateOnUpdate: boolean;
  syncScriptPath: string;
  syncScriptPresent: boolean;
  launcherScriptPath: string;
  launcherScriptPresent: boolean;
  autostart: {
    supported: boolean;
    registered: boolean;
    value?: string;
    key: string;
    valueName: string;
  };
  shortcuts: {
    supported: boolean;
    manifestPath: string;
    manifestPresent: boolean;
    managedCount: number;
    createdCount: number;
    entries: ShortcutBackupEntry[];
  };
  statePath: string;
  state?: PersistSyncState;
}

export interface EnablePersistResult {
  ok: boolean;
  dryRun: boolean;
  platform: NodeJS.Platform;
  profile: string;
  qqInstallDir?: string;
  entryPath?: string;
  nodeExecPath: string;
  syncScriptPath: string;
  launcherScriptPath: string;
  autostart: {
    requested: boolean;
    configured: boolean;
    command?: string;
    message: string;
  };
  shortcuts: {
    requested: boolean;
    manifestPath: string;
    retargeted: string[];
    created: string[];
    skipped: Array<{ path: string; reason: string }>;
  };
  syncState?: PersistSyncState;
  warnings: string[];
}

export interface DisablePersistResult {
  ok: boolean;
  dryRun: boolean;
  platform: NodeJS.Platform;
  profile: string;
  autostartRemoved: boolean;
  shortcutsRestored: string[];
  shortcutsRemoved: string[];
  filesRemoved: string[];
  warnings: string[];
}

function defaultCommandRunner(
  command: string,
  args: readonly string[],
  env?: Readonly<Record<string, string | undefined>>,
): PersistCommandResult {
  try {
    const res = spawnSync(command, [...args], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 10_000,
      env: env ? ({ ...process.env, ...env } as NodeJS.ProcessEnv) : process.env,
    });
    return {
      status: res.status,
      stdout: res.stdout ?? "",
      stderr: res.stderr ?? "",
      error: res.error?.message,
    };
  } catch (err) {
    return {
      status: null,
      stdout: "",
      stderr: "",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function atomicWriteText(filePath: string, content: string): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(
    dir,
    `.${basename(filePath)}.y7nt-tmp-${process.pid}-${randomBytes(4).toString("hex")}`,
  );
  writeFileSync(tmpPath, content, "utf8");
  try {
    renameSync(tmpPath, filePath);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

function atomicWriteJson(filePath: string, data: unknown): void {
  atomicWriteText(filePath, `${JSON.stringify(data, null, 2)}\n`);
}

function assertNoControlNewlines(value: string, label: string): string {
  if (/[\r\n\0]/.test(value)) {
    throw new Error(`Invalid control character in ${label}: ${JSON.stringify(value)}`);
  }
  return value;
}

function vbscriptQuotedArg(raw: string): string {
  const clean = assertNoControlNewlines(raw, "VBScript argument");
  // Wrap the runtime arg in double quotes, then escape every `"` as `""` for VBScript string syntax.
  const runtimeQuoted = `"${clean}"`;
  return `"${runtimeQuoted.replace(/"/g, '""')}"`;
}

function posixSingleQuote(raw: string): string {
  const clean = assertNoControlNewlines(raw, "POSIX shell argument");
  return `'${clean.replace(/'/g, "'\\''")}'`;
}

/**
 * Generates Windows silent launcher (`y7nt-launch.vbs`) using `WScript.Shell.Run`
 * with window style `0` so zero console window flashes on login or shortcut launch.
 */
export function generateVbsLauncherSource(
  nodeExecPath: string,
  syncScriptPath: string,
): string {
  const nodeLit = vbscriptQuotedArg(nodeExecPath);
  const scriptLit = vbscriptQuotedArg(syncScriptPath);
  return [
    "Option Explicit",
    "Dim sh, cmd, i, arg",
    'Set sh = CreateObject("WScript.Shell")',
    `cmd = ${nodeLit} & " " & ${scriptLit}`,
    "For i = 0 To WScript.Arguments.Count - 1",
    '  arg = Replace(WScript.Arguments(i), """", """""")',
    '  cmd = cmd & " " & """" & arg & """"',
    "Next",
    "sh.Run cmd, 0, False",
    "",
  ].join("\r\n");
}

/**
 * Generates Unix executable wrapper (`y7nt-launch.sh`).
 */
export function generateShLauncherSource(
  nodeExecPath: string,
  syncScriptPath: string,
): string {
  return [
    "#!/bin/sh",
    `exec ${posixSingleQuote(nodeExecPath)} ${posixSingleQuote(syncScriptPath)} "$@"`,
    "",
  ].join("\n");
}

/**
 * Generates the self-contained zero-dependency `<profile>/configs/y7nt-sync.cjs`
 * script. Runs `--sync-only` in ~15ms and `--launch [args...]` to self-heal
 * before spawning genuine signed `QQ.exe` (or `qq`).
 */
export function generateSyncScriptSource(options: SyncScriptOptions): string {
  const configLiteral = JSON.stringify(
    {
      qqInstallDir: resolve(options.qqInstallDir),
      entryPath: resolve(options.entryPath),
      profilePath: resolve(options.profilePath),
      statePath: join(resolve(options.profilePath), "configs", PERSIST_STATE_NAME),
    },
    null,
    2,
  );

  return `#!/usr/bin/env node
"use strict";
// Auto-generated by Y7NT persist guard. Pure Node stdlib, zero external deps.
// NEVER modifies QQ.exe, QQNT.dll, resources/app/package.json, application.asar, wrapper.node, or major.node.

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const cp = require("node:child_process");

const CFG = ${configLiteral};
const SCHEMA_VERSION = 1;
const Y7NT_MARKER = "// y7nt-managed-asar-shim";
const MAX_HEADER_BYTES = 1024 * 1024;
const SAFE_PKG_FIELDS = [
  "name",
  "version",
  "productName",
  "description",
  "private",
  "buildVersion",
  "isPureShell",
  "isByteCodeShell",
  "platform",
  "eleArch",
  "author",
  "homepage",
  "sideEffects",
];

function packMiniAsar(files) {
  const names = Object.keys(files).sort();
  const headerFiles = Object.create(null);
  const chunks = [];
  let offset = 0;
  for (const name of names) {
    const buf = Buffer.isBuffer(files[name]) ? files[name] : Buffer.from(String(files[name]), "utf8");
    headerFiles[name] = { size: buf.length, offset: String(offset) };
    chunks.push(buf);
    offset += buf.length;
  }
  const jsonBuf = Buffer.from(JSON.stringify({ files: headerFiles }), "utf8");
  const alignedLen = (jsonBuf.length + 3) & ~3;
  const headerBuf = Buffer.alloc(16 + alignedLen);
  headerBuf.writeUInt32LE(4, 0);
  headerBuf.writeUInt32LE(8 + alignedLen, 4);
  headerBuf.writeUInt32LE(4 + alignedLen, 8);
  headerBuf.writeUInt32LE(jsonBuf.length, 12);
  jsonBuf.copy(headerBuf, 16);
  return Buffer.concat([headerBuf, ...chunks]);
}

function inspectMiniAsar(asarPath) {
  if (!fs.existsSync(asarPath)) {
    return { exists: false, valid: false, isY7ntManaged: false };
  }
  let fd;
  try {
    fd = fs.openSync(asarPath, "r");
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size < 16) {
      return { exists: true, valid: false, isY7ntManaged: false };
    }
    const prefix = Buffer.alloc(16);
    if (fs.readSync(fd, prefix, 0, 16, 0) !== 16) {
      return { exists: true, valid: false, isY7ntManaged: false };
    }
    const sizePayload = prefix.readUInt32LE(0);
    const headerPickleSize = prefix.readUInt32LE(4);
    const headerPicklePayload = prefix.readUInt32LE(8);
    const jsonLen = prefix.readUInt32LE(12);
    const alignedLen = (jsonLen + 3) & ~3;
    if (
      sizePayload !== 4 ||
      jsonLen === 0 ||
      jsonLen > MAX_HEADER_BYTES ||
      alignedLen > MAX_HEADER_BYTES ||
      headerPickleSize !== 8 + alignedLen ||
      headerPicklePayload !== 4 + alignedLen ||
      16 + alignedLen > st.size
    ) {
      return { exists: true, valid: false, isY7ntManaged: false };
    }
    const headerPayload = Buffer.alloc(alignedLen);
    if (fs.readSync(fd, headerPayload, 0, alignedLen, 16) !== alignedLen) {
      return { exists: true, valid: false, isY7ntManaged: false };
    }
    const header = JSON.parse(headerPayload.subarray(0, jsonLen).toString("utf8"));
    const pkgEntry = header && header.files && Object.hasOwn(header.files, "package.json") ? header.files["package.json"] : null;
    if (!pkgEntry || typeof pkgEntry.size !== "number" || typeof pkgEntry.offset !== "string" || !/^\\d+$/.test(pkgEntry.offset)) {
      return { exists: true, valid: true, isY7ntManaged: false };
    }
    const dataStart = 16 + alignedLen;
    const pkgOffset = Number(pkgEntry.offset);
    if (pkgEntry.size > MAX_HEADER_BYTES || dataStart + pkgOffset + pkgEntry.size > st.size) {
      return { exists: true, valid: false, isY7ntManaged: false };
    }
    const pkgBuf = Buffer.alloc(pkgEntry.size);
    if (fs.readSync(fd, pkgBuf, 0, pkgEntry.size, dataStart + pkgOffset) !== pkgEntry.size) {
      return { exists: true, valid: false, isY7ntManaged: false };
    }
    const rawPkg = pkgBuf.toString("utf8");
    const pkg = JSON.parse(rawPkg.charCodeAt(0) === 0xfeff ? rawPkg.slice(1) : rawPkg);
    const qqVersion = pkg && typeof pkg.version === "string" && pkg.version.trim() ? pkg.version.trim() : undefined;
    if (!pkg || pkg.y7ntManaged !== true) {
      return { exists: true, valid: true, isY7ntManaged: false, qqVersion };
    }
    const meta = pkg.y7ntShim && typeof pkg.y7ntShim === "object" ? pkg.y7ntShim : {};
    return {
      exists: true,
      valid: true,
      isY7ntManaged: true,
      schemaVersion: typeof meta.schemaVersion === "number" ? meta.schemaVersion : undefined,
      entryPath: typeof meta.entryPath === "string" ? meta.entryPath : undefined,
      profilePath: typeof meta.profilePath === "string" ? meta.profilePath : undefined,
      qqVersion,
    };
  } catch (err) {
    return {
      exists: true,
      valid: false,
      isY7ntManaged: false,
      error: err && err.message ? err.message : String(err),
    };
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return undefined;
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  } catch {
    return undefined;
  }
}

function isAutoMigrateEnabled(profilePath) {
  const candidates = [
    path.join(profilePath, "configs", "y7nt-config.json"),
    path.join(profilePath, "data", "y7nt-config.json"),
  ];
  for (const p of candidates) {
    const cfg = readJsonSafe(p);
    if (cfg && typeof cfg.autoMigrateOnUpdate === "boolean") {
      return cfg.autoMigrateOnUpdate;
    }
  }
  return true;
}

function isSafeVersionDir(ver) {
  return typeof ver === "string" && ver.length > 0 && !ver.includes("..") && !ver.includes("/") && !ver.includes("\\\\");
}

function getCandidateQqDirs(preferred) {
  const out = [];
  if (preferred) out.push(preferred);
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA;
    if (local) {
      out.push(path.join(local, "Tencent", "QQNT"));
      out.push(path.join(local, "Programs", "QQNT"));
    }
    if (process.env.ProgramFiles) out.push(path.join(process.env.ProgramFiles, "Tencent", "QQNT"));
    if (process.env["ProgramFiles(x86)"]) out.push(path.join(process.env["ProgramFiles(x86)"], "Tencent", "QQNT"));
    out.push("C:\\\\Program Files\\\\Tencent\\\\QQNT");
    out.push("C:\\\\Program Files (x86)\\\\Tencent\\\\QQNT");
  } else if (process.platform === "darwin") {
    const home = process.env.HOME || os.homedir();
    out.push("/Applications/QQ.app/Contents/Resources/app");
    out.push(path.join(home, "Applications", "QQ.app", "Contents", "Resources", "app"));
  } else {
    const home = process.env.HOME || os.homedir();
    out.push("/opt/QQ", "/usr/share/qq");
    out.push(path.join(home, ".local", "share", "flatpak", "app", "com.qq.QQ", "current", "active", "files", "extra", "QQ"));
  }
  return Array.from(new Set(out));
}

function resolveQqInstallDir(explicitDir) {
  const candidates = getCandidateQqDirs(explicitDir || CFG.qqInstallDir);
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, "versions", "config.json"))) {
        return dir;
      }
    } catch {}
  }
  return explicitDir || CFG.qqInstallDir;
}

function buildShimFiles(versionAppDir, entryPath, profilePath) {
  const srcPkg = readJsonSafe(path.join(versionAppDir, "package.json")) || {};
  const shimPkg = {};
  for (const field of SAFE_PKG_FIELDS) {
    if (Object.hasOwn(srcPkg, field) && srcPkg[field] !== undefined) {
      shimPkg[field] = srcPkg[field];
    }
  }
  const qqVersion = typeof shimPkg.version === "string" && shimPkg.version.trim() ? shimPkg.version.trim() : undefined;
  const y7ntShim = {
    schemaVersion: SCHEMA_VERSION,
    entryPath,
    ...(profilePath ? { profilePath } : {}),
  };
  shimPkg.main = "index.js";
  shimPkg.y7ntManaged = true;
  shimPkg.y7ntShim = y7ntShim;

  const lines = [
    Y7NT_MARKER,
    '"use strict";',
    "try {",
    '  const electron = require("electron");',
    "  if (",
    "    electron &&",
    "    electron.app &&",
    '    typeof electron.app.setAppPath === "function" &&',
    '    typeof process.resourcesPath === "string" &&',
    "    process.resourcesPath.length > 0",
    "  ) {",
    '    electron.app.setAppPath(require("node:path").join(process.resourcesPath, "app"));',
    "  }",
    "} catch {",
    "  // Ignore in non-Electron contexts",
    "}",
    profilePath ? ("if (!process.env.Y7NT_PROFILE) process.env.Y7NT_PROFILE = " + JSON.stringify(profilePath) + ";") : "",
    "process.env.Y7NT_ENTRY_PATH = " + JSON.stringify(entryPath) + ";",
    "require(" + JSON.stringify(entryPath) + ");",
  ].filter((l) => l !== "");
  return {
    files: {
      "package.json": JSON.stringify(shimPkg, null, 2) + "\\n",
      "index.js": lines.join("\\n") + "\\n",
    },
    qqVersion,
  };
}

function writeAtomicWithRetry(targetPath, buffer, retries) {
  const dir = path.dirname(targetPath);
  const tmpPath = path.join(dir, ".app.asar.y7nt-tmp-" + process.pid + "-" + Date.now() + "-" + Math.random().toString(16).slice(2, 8));
  fs.writeFileSync(tmpPath, buffer);
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try {
      fs.renameSync(tmpPath, targetPath);
      return;
    } catch (err) {
      lastErr = err;
      const code = err && err.code;
      if (code === "EACCES" || code === "EPERM") {
        try { fs.rmSync(tmpPath, { force: true }); } catch {}
        throw err;
      }
      if (i < retries && code === "EBUSY") {
        const end = Date.now() + 25 * (i + 1);
        while (Date.now() < end) {}
        continue;
      }
    }
  }
  try { fs.rmSync(tmpPath, { force: true }); } catch {}
  throw lastErr;
}

function writeStateAtomic(state) {
  try {
    const dir = path.dirname(CFG.statePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = path.join(dir, ".y7nt-persist-state.tmp-" + process.pid + "-" + Date.now());
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2) + "\\n", "utf8");
    try {
      fs.renameSync(tmpPath, CFG.statePath);
    } catch (err) {
      try { fs.rmSync(tmpPath, { force: true }); } catch {}
      throw err;
    }
  } catch {}
}

function syncAllVersions(qqInstallDir) {
  const state = {
    curVersion: undefined,
    readyVersion: undefined,
    migrated: [],
    unchanged: [],
    skipped: [],
    errors: [],
    permissionDenied: false,
    lastSyncAt: new Date().toISOString(),
    qqInstallDir,
    entryPath: CFG.entryPath,
    profilePath: CFG.profilePath,
  };

  if (!isAutoMigrateEnabled(CFG.profilePath)) {
    state.disabled = true;
    writeStateAtomic(state);
    return state;
  }

  const versionsDir = path.join(qqInstallDir, "versions");
  const configPath = path.join(versionsDir, "config.json");
  const cfg = readJsonSafe(configPath);
  if (!cfg || typeof cfg !== "object") {
    state.errors.push({ version: "(config)", error: "Missing or invalid versions/config.json at " + configPath });
    writeStateAtomic(state);
    return state;
  }

  state.curVersion = typeof cfg.curVersion === "string" ? cfg.curVersion.trim() : undefined;
  state.readyVersion = typeof cfg.readyVersion === "string" ? cfg.readyVersion.trim() : undefined;
  const errorVersions = new Set(Array.isArray(cfg.onErrorVersions) ? cfg.onErrorVersions : []);

  const candidates = new Set();
  if (isSafeVersionDir(state.curVersion)) candidates.add(state.curVersion);
  if (isSafeVersionDir(state.readyVersion)) candidates.add(state.readyVersion);
  try {
    for (const entry of fs.readdirSync(versionsDir, { withFileTypes: true })) {
      if (entry.isDirectory() && isSafeVersionDir(entry.name)) {
        candidates.add(entry.name);
      }
    }
  } catch {}

  for (const ver of candidates) {
    if (errorVersions.has(ver)) {
      state.skipped.push({ version: ver, reason: "on-error-version" });
      continue;
    }
    const verResources = path.join(versionsDir, ver, "resources");
    const verApp = path.join(verResources, "app");
    const stockPkgPath = path.join(verApp, "package.json");
    const stockAsarPath = path.join(verApp, "application.asar");
    if (!fs.existsSync(stockPkgPath) || !fs.existsSync(stockAsarPath)) {
      state.skipped.push({ version: ver, reason: "incomplete-version" });
      continue;
    }

    const built = buildShimFiles(verApp, CFG.entryPath, CFG.profilePath);
    const asarPath = path.join(verResources, "app.asar");
    const existing = inspectMiniAsar(asarPath);

    if (existing.exists && !existing.isY7ntManaged) {
      state.skipped.push({ version: ver, reason: "existing-non-y7nt-app-asar" });
      continue;
    }

    if (
      existing.exists &&
      existing.valid &&
      existing.isY7ntManaged &&
      existing.schemaVersion === SCHEMA_VERSION &&
      existing.entryPath === CFG.entryPath &&
      (existing.profilePath || undefined) === (CFG.profilePath || undefined) &&
      existing.qqVersion === built.qqVersion
    ) {
      state.unchanged.push(ver);
      continue;
    }

    try {
      const asarBuf = packMiniAsar(built.files);
      writeAtomicWithRetry(asarPath, asarBuf, 2);
      state.migrated.push(ver);
    } catch (err) {
      const code = err && err.code;
      if (code === "EACCES" || code === "EPERM") {
        state.permissionDenied = true;
      }
      state.errors.push({ version: ver, error: err && err.message ? err.message : String(err) });
    }
  }

  writeStateAtomic(state);
  return state;
}

function resolveQqBinary(qqInstallDir) {
  if (process.platform === "win32") {
    return path.join(qqInstallDir, "QQ.exe");
  }
  if (process.platform === "darwin") {
    const mac = path.join(qqInstallDir, "Contents", "MacOS", "QQ");
    if (fs.existsSync(mac)) return mac;
    return path.join(qqInstallDir, "QQ");
  }
  const linux = path.join(qqInstallDir, "qq");
  if (fs.existsSync(linux)) return linux;
  return path.join(qqInstallDir, "QQ");
}

function main() {
  const argv = process.argv.slice(2);
  let explicitQqDir;
  let mode = "sync-only";
  const forwardArgs = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--sync-only") {
      mode = "sync-only";
    } else if (arg === "--launch") {
      mode = "launch";
      forwardArgs.push(...argv.slice(i + 1));
      break;
    } else if (arg === "--qq-dir" && argv[i + 1]) {
      explicitQqDir = argv[++i];
    } else if (arg.startsWith("--qq-dir=")) {
      explicitQqDir = arg.slice("--qq-dir=".length);
    }
  }

  const qqInstallDir = resolveQqInstallDir(explicitQqDir);
  syncAllVersions(qqInstallDir);

  if (mode === "launch") {
    const bin = resolveQqBinary(qqInstallDir);
    if (fs.existsSync(bin)) {
      try {
        const child = cp.spawn(bin, forwardArgs, {
          cwd: qqInstallDir,
          detached: true,
          stdio: "ignore",
        });
        child.unref();
      } catch {}
    }
  }
}

main();
`;
}

function isFileWritableNonMutating(filePath: string): boolean {
  try {
    const fd = openSync(filePath, "r+");
    closeSync(fd);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") return false;
    return false;
  }
}

function createDefaultWindowsShortcutAdapter(
  runner: PersistCommandRunner,
): ShortcutAdapter {
  return {
    inspect(shortcutPath: string): ShortcutMetadata {
      if (!existsSync(shortcutPath)) {
        return {
          path: shortcutPath,
          exists: false,
          writable: false,
          targetPath: "",
          arguments: "",
          workingDirectory: "",
          iconLocation: "",
        };
      }
      const writable = isFileWritableNonMutating(shortcutPath);
      const ps = [
        "$ErrorActionPreference = 'Stop'",
        "$sh = New-Object -ComObject WScript.Shell",
        "$sc = $sh.CreateShortcut($env:Y7NT_SC_PATH)",
        "$obj = [pscustomobject]@{ targetPath = [string]$sc.TargetPath; arguments = [string]$sc.Arguments; workingDirectory = [string]$sc.WorkingDirectory; iconLocation = [string]$sc.IconLocation }",
        "$obj | ConvertTo-Json -Compress",
      ].join("; ");
      const res = runner(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", ps],
        { Y7NT_SC_PATH: shortcutPath },
      );
      if (res.status !== 0 || !res.stdout.trim()) {
        return {
          path: shortcutPath,
          exists: true,
          writable: false,
          targetPath: "",
          arguments: "",
          workingDirectory: "",
          iconLocation: "",
        };
      }
      try {
        const parsed = JSON.parse(res.stdout.trim()) as Partial<ShortcutMetadata>;
        return {
          path: shortcutPath,
          exists: true,
          writable,
          targetPath: parsed.targetPath ?? "",
          arguments: parsed.arguments ?? "",
          workingDirectory: parsed.workingDirectory ?? "",
          iconLocation: parsed.iconLocation ?? "",
        };
      } catch {
        return {
          path: shortcutPath,
          exists: true,
          writable,
          targetPath: "",
          arguments: "",
          workingDirectory: "",
          iconLocation: "",
        };
      }
    },

    write(shortcutPath: string, spec: ShortcutWriteSpec): void {
      mkdirSync(dirname(shortcutPath), { recursive: true });
      const ps = [
        "$ErrorActionPreference = 'Stop'",
        "$sh = New-Object -ComObject WScript.Shell",
        "$sc = $sh.CreateShortcut($env:Y7NT_SC_PATH)",
        "$sc.TargetPath = $env:Y7NT_SC_TARGET",
        "$sc.Arguments = $env:Y7NT_SC_ARGS",
        "$sc.WorkingDirectory = $env:Y7NT_SC_WORKDIR",
        "if ($env:Y7NT_SC_ICON) { $sc.IconLocation = $env:Y7NT_SC_ICON }",
        "$sc.Save()",
      ].join("; ");
      const res = runner(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", ps],
        {
          Y7NT_SC_PATH: shortcutPath,
          Y7NT_SC_TARGET: spec.targetPath,
          Y7NT_SC_ARGS: spec.arguments,
          Y7NT_SC_WORKDIR: spec.workingDirectory,
          Y7NT_SC_ICON: spec.iconLocation,
        },
      );
      if (res.status !== 0) {
        throw new Error(
          `Failed to update shortcut "${shortcutPath}": ${res.stderr.trim() || res.error || `exit ${String(res.status)}`}`,
        );
      }
    },

    remove(shortcutPath: string): void {
      if (existsSync(shortcutPath)) {
        rmSync(shortcutPath, { force: true });
      }
    },
  };
}

function parseRegQueryValue(output: string, valueName: string): string | undefined {
  const escaped = valueName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^\\s*${escaped}\\s+REG_(?:EXPAND_)?SZ\\s+(.+)$`, "im");
  const match = re.exec(output);
  return match?.[1]?.trim();
}

function readShortcutManifest(manifestPath: string): ShortcutBackupManifest {
  if (!existsSync(manifestPath)) {
    return { schemaVersion: 1, entries: {} };
  }
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { schemaVersion: 1, entries: {} };
    }
    const obj = parsed as { entries?: unknown };
    if (!obj.entries || typeof obj.entries !== "object" || Array.isArray(obj.entries)) {
      return { schemaVersion: 1, entries: {} };
    }
    return {
      schemaVersion: 1,
      entries: { ...(obj.entries as Record<string, ShortcutBackupEntry>) },
    };
  } catch {
    return { schemaVersion: 1, entries: {} };
  }
}

function readPersistState(statePath: string): PersistSyncState | undefined {
  if (!existsSync(statePath)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(statePath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return undefined;
    }
    return parsed as PersistSyncState;
  } catch {
    return undefined;
  }
}

function getPersistPaths(profileRoot: string, platform: NodeJS.Platform) {
  const configsDir = join(profileRoot, "configs");
  return {
    configsDir,
    syncScriptPath: join(configsDir, PERSIST_SYNC_SCRIPT_NAME),
    launcherScriptPath: join(
      configsDir,
      platform === "win32" ? PERSIST_VBS_LAUNCHER_NAME : PERSIST_SH_LAUNCHER_NAME,
    ),
    manifestPath: join(configsDir, PERSIST_SHORTCUT_MANIFEST_NAME),
    statePath: join(configsDir, PERSIST_STATE_NAME),
  };
}

function getWindowsShortcutTargets(
  env: Readonly<Record<string, string | undefined>>,
): {
  userShortcuts: string[];
  publicDesktopShortcut: string;
  userLocalFallbackShortcut: string;
} {
  const userProfile = env.USERPROFILE?.trim() || homedir();
  const appData = env.APPDATA?.trim() || join(userProfile, "AppData", "Roaming");
  const publicDir = env.PUBLIC?.trim() || "C:\\Users\\Public";
  return {
    userShortcuts: [
      join(userProfile, "Desktop", "QQ.lnk"),
      join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "QQ.lnk"),
    ],
    publicDesktopShortcut: join(publicDir, "Desktop", "QQ.lnk"),
    userLocalFallbackShortcut: join(userProfile, "Desktop", "QQ (Y7NT).lnk"),
  };
}

function buildRunValueData(vbsPath: string): string {
  return `wscript.exe //B "${assertNoControlNewlines(vbsPath, "vbsPath")}" --sync-only`;
}

/**
 * Enables Y7NT cross-version persistence guard (`y7nt persist enable`).
 */
export function enablePersist(
  options: EnablePersistOptions = {},
): EnablePersistResult {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const dryRun = Boolean(options.dryRun);
  const wantAutostart = options.autostart !== false;
  const wantShortcuts = options.shortcuts !== false;
  const runner = options.commandRunner ?? defaultCommandRunner;
  const shortcutAdapter =
    options.shortcutAdapter ??
    (platform === "win32" ? createDefaultWindowsShortcutAdapter(runner) : undefined);

  const profile = resolveProfile({ env, overrideRoot: options.profile });
  const paths = getPersistPaths(profile.root, platform);
  const nodeExecPath = options.nodeExecPath ?? process.execPath;
  const warnings: string[] = [];

  const detected = detectQqInstall(
    options.qqDir,
    platform,
    env,
    options.registryReader,
  );
  const qqInstallDir = detected.qqInstallDir;
  if (!qqInstallDir) {
    warnings.push("未检测到 QQNT 安装目录；请通过 --qq-dir <路径> 手动指定。");
  }

  const entryPath = options.entry ? resolve(options.entry) : resolveDefaultLauncherEntry();
  if (!entryPath) {
    warnings.push("未找到默认的 Y7NT launcher.cjs 入口文件；请通过 --entry <路径> 指定。");
  } else if (!existsSync(entryPath)) {
    warnings.push(`指定的入口文件不存在："${entryPath}"。`);
  }

  let syncState: PersistSyncState | undefined;
  if (!dryRun && qqInstallDir && entryPath) {
    mkdirSync(paths.configsDir, { recursive: true });
    const syncSource = generateSyncScriptSource({
      qqInstallDir,
      entryPath,
      profilePath: profile.root,
      nodeExecPath,
    });
    atomicWriteText(paths.syncScriptPath, syncSource);

    if (platform === "win32") {
      const vbs = generateVbsLauncherSource(nodeExecPath, paths.syncScriptPath);
      atomicWriteText(paths.launcherScriptPath, vbs);
    } else {
      const sh = generateShLauncherSource(nodeExecPath, paths.syncScriptPath);
      atomicWriteText(paths.launcherScriptPath, sh);
      try {
        chmodSync(paths.launcherScriptPath, 0o755);
      } catch {
        // Ignore chmod errors on restricted filesystems
      }
    }

    // Ensure autoMigrateOnUpdate is enabled in y7nt-config.json
    setConfigValue("autoMigrateOnUpdate", true, { profile: profile.root, env });

    // Run sync script immediately against current QQNT dir
    const syncRes = runner(
      nodeExecPath,
      [paths.syncScriptPath, "--sync-only", "--qq-dir", qqInstallDir],
      env,
    );
    if (syncRes.status !== 0) {
      warnings.push(
        `立即同步返回非零状态 (${String(syncRes.status)}): ${syncRes.stderr.trim() || syncRes.error || "unknown error"}`,
      );
    }
    syncState = readPersistState(paths.statePath);
  }

  // Autostart (Windows HKCU Run)
  const autostartCommand =
    platform === "win32" ? buildRunValueData(paths.launcherScriptPath) : undefined;
  let autostartConfigured = false;
  let autostartMessage = "";
  if (!wantAutostart) {
    autostartMessage = "已跳过开机自启注册（--no-autostart）。";
  } else if (platform !== "win32") {
    autostartMessage = "非 Windows 平台暂不自动写入登录启动项；请通过系统自启或 y7nt-launch.sh 调用。";
  } else if (dryRun) {
    autostartMessage = `[dry-run] 将写入 ${WINDOWS_RUN_KEY}\\${WINDOWS_RUN_VALUE_NAME} = ${autostartCommand}`;
  } else if (!qqInstallDir || !entryPath) {
    autostartMessage = "信息不足，未注册开机自启。";
  } else {
    const regRes = runner(
      "reg",
      [
        "add",
        WINDOWS_RUN_KEY,
        "/v",
        WINDOWS_RUN_VALUE_NAME,
        "/t",
        "REG_SZ",
        "/d",
        autostartCommand!,
        "/f",
      ],
      env,
    );
    if (regRes.status === 0) {
      autostartConfigured = true;
      autostartMessage = `已注册 ${WINDOWS_RUN_KEY}\\${WINDOWS_RUN_VALUE_NAME}`;
    } else {
      autostartMessage = `注册开机自启失败：${regRes.stderr.trim() || regRes.error || `exit ${String(regRes.status)}`}`;
      warnings.push(autostartMessage);
    }
  }

  // Shortcuts (Windows desktop & Start Menu)
  const retargeted: string[] = [];
  const created: string[] = [];
  const skipped: Array<{ path: string; reason: string }> = [];

  if (wantShortcuts && platform === "win32" && qqInstallDir && entryPath && shortcutAdapter) {
    const { userShortcuts, publicDesktopShortcut, userLocalFallbackShortcut } =
      getWindowsShortcutTargets(env);
    const manifest = readShortcutManifest(paths.manifestPath);
    const targetSpec: ShortcutWriteSpec = {
      targetPath: "wscript.exe",
      arguments: `//B "${assertNoControlNewlines(paths.launcherScriptPath, "vbsPath")}" --launch`,
      workingDirectory: qqInstallDir,
      iconLocation: `${join(qqInstallDir, "QQ.exe")},0`,
    };

    const backupAndRetarget = (shortcutPath: string) => {
      const info = shortcutAdapter.inspect(shortcutPath);
      if (!info.exists) {
        return;
      }
      if (!info.writable) {
        skipped.push({ path: shortcutPath, reason: "no-write-permission" });
        return;
      }
      // NEVER overwrite an existing original backup!
      if (!manifest.entries[shortcutPath]) {
        manifest.entries[shortcutPath] = {
          shortcutPath,
          targetPath: info.targetPath,
          arguments: info.arguments,
          workingDirectory: info.workingDirectory,
          iconLocation: info.iconLocation,
          createdByY7nt: false,
          backedUpAt: new Date().toISOString(),
        };
      }
      if (!dryRun) {
        shortcutAdapter.write(shortcutPath, targetSpec);
      }
      retargeted.push(shortcutPath);
    };

    for (const scPath of userShortcuts) {
      try {
        backupAndRetarget(scPath);
      } catch (err) {
        skipped.push({
          path: scPath,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // Check Public Desktop QQ.lnk
    try {
      const pubInfo = shortcutAdapter.inspect(publicDesktopShortcut);
      if (pubInfo.exists) {
        if (pubInfo.writable) {
          backupAndRetarget(publicDesktopShortcut);
        } else {
          // Leave Public Desktop untouched without elevation; create user-local QQ (Y7NT).lnk
          skipped.push({
            path: publicDesktopShortcut,
            reason: "public-desktop-not-writable",
          });
          if (!manifest.entries[userLocalFallbackShortcut]) {
            manifest.entries[userLocalFallbackShortcut] = {
              shortcutPath: userLocalFallbackShortcut,
              targetPath: pubInfo.targetPath,
              arguments: pubInfo.arguments,
              workingDirectory: pubInfo.workingDirectory,
              iconLocation: pubInfo.iconLocation,
              createdByY7nt: true,
              backedUpAt: new Date().toISOString(),
            };
          }
          if (!dryRun) {
            shortcutAdapter.write(userLocalFallbackShortcut, targetSpec);
          }
          created.push(userLocalFallbackShortcut);
        }
      }
    } catch (err) {
      skipped.push({
        path: publicDesktopShortcut,
        reason: err instanceof Error ? err.message : String(err),
      });
    }

    if (!dryRun && Object.keys(manifest.entries).length > 0) {
      atomicWriteJson(paths.manifestPath, manifest);
    }
  } else if (wantShortcuts && platform !== "win32") {
    skipped.push({ path: "(shortcuts)", reason: "non-windows-platform" });
  }

  const ok = Boolean(qqInstallDir && entryPath && (dryRun || existsSync(paths.syncScriptPath)));
  return {
    ok,
    dryRun,
    platform,
    profile: profile.root,
    qqInstallDir,
    entryPath,
    nodeExecPath,
    syncScriptPath: paths.syncScriptPath,
    launcherScriptPath: paths.launcherScriptPath,
    autostart: {
      requested: wantAutostart,
      configured: autostartConfigured,
      ...(autostartCommand ? { command: autostartCommand } : {}),
      message: autostartMessage,
    },
    shortcuts: {
      requested: wantShortcuts,
      manifestPath: paths.manifestPath,
      retargeted,
      created,
      skipped,
    },
    ...(syncState ? { syncState } : {}),
    warnings,
  };
}

/**
 * Strictly read-only inspection of persistence guard state (`y7nt persist status`).
 */
export function getPersistStatus(
  options: PersistCommonOptions = {},
): PersistStatusResult {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const runner = options.commandRunner ?? defaultCommandRunner;
  const profile = resolveProfile({ env, overrideRoot: options.profile });
  const paths = getPersistPaths(profile.root, platform);

  const cfg = listConfig({ profile: profile.root, env });
  const autoMigrateOnUpdate = cfg.values.autoMigrateOnUpdate;
  const syncScriptPresent = existsSync(paths.syncScriptPath);
  const launcherScriptPresent = existsSync(paths.launcherScriptPath);

  let registered = false;
  let regValue: string | undefined;
  if (platform === "win32") {
    const regRes = runner(
      "reg",
      ["query", WINDOWS_RUN_KEY, "/v", WINDOWS_RUN_VALUE_NAME],
      env,
    );
    if (regRes.status === 0 && regRes.stdout) {
      regValue = parseRegQueryValue(regRes.stdout, WINDOWS_RUN_VALUE_NAME);
      registered = Boolean(regValue);
    }
  }

  const manifestPresent = existsSync(paths.manifestPath);
  const manifest = readShortcutManifest(paths.manifestPath);
  const entries = Object.values(manifest.entries);
  const createdCount = entries.filter((e) => e.createdByY7nt).length;
  const state = readPersistState(paths.statePath);

  const enabled = syncScriptPresent && launcherScriptPresent && (platform !== "win32" || registered || entries.length > 0);

  return {
    readOnly: true,
    platform,
    profile: profile.root,
    enabled,
    autoMigrateOnUpdate,
    syncScriptPath: paths.syncScriptPath,
    syncScriptPresent,
    launcherScriptPath: paths.launcherScriptPath,
    launcherScriptPresent,
    autostart: {
      supported: platform === "win32",
      registered,
      ...(regValue ? { value: regValue } : {}),
      key: WINDOWS_RUN_KEY,
      valueName: WINDOWS_RUN_VALUE_NAME,
    },
    shortcuts: {
      supported: platform === "win32",
      manifestPath: paths.manifestPath,
      manifestPresent,
      managedCount: entries.length,
      createdCount,
      entries,
    },
    statePath: paths.statePath,
    ...(state ? { state } : {}),
  };
}

/**
 * Removes persistence guard scripts, registry autostart value, and restores/removes
 * managed shortcuts cleanly (`y7nt persist disable`).
 */
export function disablePersist(
  options: PersistCommonOptions = {},
): DisablePersistResult {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const dryRun = Boolean(options.dryRun);
  const runner = options.commandRunner ?? defaultCommandRunner;
  const shortcutAdapter =
    options.shortcutAdapter ??
    (platform === "win32" ? createDefaultWindowsShortcutAdapter(runner) : undefined);

  const profile = resolveProfile({ env, overrideRoot: options.profile });
  const paths = getPersistPaths(profile.root, platform);
  const warnings: string[] = [];

  // 1. Remove Windows Run key
  let autostartRemoved = false;
  if (platform === "win32") {
    if (dryRun) {
      autostartRemoved = true;
    } else {
      const regRes = runner(
        "reg",
        ["delete", WINDOWS_RUN_KEY, "/v", WINDOWS_RUN_VALUE_NAME, "/f"],
        env,
      );
      if (regRes.status === 0) {
        autostartRemoved = true;
      }
    }
  }

  // 2. Restore / delete shortcuts from backup manifest
  const shortcutsRestored: string[] = [];
  const shortcutsRemoved: string[] = [];
  if (existsSync(paths.manifestPath) && shortcutAdapter) {
    const manifest = readShortcutManifest(paths.manifestPath);
    for (const entry of Object.values(manifest.entries)) {
      try {
        if (entry.createdByY7nt) {
          if (!dryRun) shortcutAdapter.remove(entry.shortcutPath);
          shortcutsRemoved.push(entry.shortcutPath);
        } else {
          if (!dryRun) {
            shortcutAdapter.write(entry.shortcutPath, {
              targetPath: entry.targetPath,
              arguments: entry.arguments,
              workingDirectory: entry.workingDirectory,
              iconLocation: entry.iconLocation,
            });
          }
          shortcutsRestored.push(entry.shortcutPath);
        }
      } catch (err) {
        warnings.push(
          `恢复快捷方式失败 "${entry.shortcutPath}"：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  // 3. Remove generated scripts & state/manifest files
  const candidateFiles = [
    paths.syncScriptPath,
    paths.launcherScriptPath,
    paths.manifestPath,
    paths.statePath,
  ];
  const filesRemoved: string[] = [];
  for (const filePath of candidateFiles) {
    if (!existsSync(filePath)) continue;
    if (!dryRun) {
      rmSync(filePath, { force: true });
    }
    filesRemoved.push(filePath);
  }

  return {
    ok: warnings.length === 0,
    dryRun,
    platform,
    profile: profile.root,
    autostartRemoved,
    shortcutsRestored,
    shortcutsRemoved,
    filesRemoved,
    warnings,
  };
}

export function formatPersistStatus(status: PersistStatusResult): string {
  const lines = [
    "Y7NT 跨版本持久化守护状态（只读）",
    "==================================",
    `配置目录 (Profile) : ${status.profile}`,
    `守护状态           : ${status.enabled ? "已启用" : "未启用"}`,
    `自动跨版本迁移     : ${status.autoMigrateOnUpdate ? "开启" : "关闭"}`,
    `同步脚本           : ${status.syncScriptPresent ? "存在" : "缺失"} (${status.syncScriptPath})`,
    `静默启动器         : ${status.launcherScriptPresent ? "存在" : "缺失"} (${status.launcherScriptPath})`,
    `开机自启           : ${status.autostart.supported ? (status.autostart.registered ? `已注册 (${status.autostart.valueName})` : "未注册") : "当前平台不支持"}`,
    `快捷方式接管       : ${status.shortcuts.supported ? `${status.shortcuts.managedCount} 个（新建 ${status.shortcuts.createdCount} 个）` : "当前平台不支持"}`,
  ];
  if (status.state) {
    lines.push(
      `最近同步           : ${status.state.lastSyncAt} (migrated=${status.state.migrated.length}, unchanged=${status.state.unchanged.length}, skipped=${status.state.skipped.length}, errors=${status.state.errors.length})`,
    );
  }
  return lines.join("\n");
}

export function formatPersistEnableResult(res: EnablePersistResult): string {
  const lines = [
    `Y7NT 跨版本持久化守护启用${res.dryRun ? "（演练模式 --dry-run）" : ""}`,
    "==========================================",
    `配置目录 (Profile) : ${res.profile}`,
    `QQNT 安装目录      : ${res.qqInstallDir ?? "未检测到"}`,
    `启动入口 (Entry)   : ${res.entryPath ?? "未找到"}`,
    `同步脚本           : ${res.syncScriptPath}`,
    `静默启动器         : ${res.launcherScriptPath}`,
    `开机自启           : ${res.autostart.message}`,
    `快捷方式接管       : 改写 ${res.shortcuts.retargeted.length} 个，新建 ${res.shortcuts.created.length} 个，跳过 ${res.shortcuts.skipped.length} 个`,
  ];
  if (res.syncState) {
    lines.push(
      `立即同步结果       : migrated=${res.syncState.migrated.length}, unchanged=${res.syncState.unchanged.length}, skipped=${res.syncState.skipped.length}, permissionDenied=${res.syncState.permissionDenied ? "yes" : "no"}`,
    );
  }
  if (res.warnings.length > 0) {
    lines.push("");
    lines.push("提示 / 警告：");
    for (const w of res.warnings) {
      lines.push(`  - ${w}`);
    }
  }
  return lines.join("\n");
}

export function formatPersistDisableResult(res: DisablePersistResult): string {
  const lines = [
    `Y7NT 跨版本持久化守护禁用${res.dryRun ? "（演练模式 --dry-run）" : ""}`,
    "==========================================",
    `配置目录 (Profile) : ${res.profile}`,
    `开机自启移除       : ${res.autostartRemoved ? "已移除" : "无需移除"}`,
    `快捷方式恢复       : ${res.shortcutsRestored.length} 个`,
    `新建快捷方式删除   : ${res.shortcutsRemoved.length} 个`,
    `守护文件删除       : ${res.filesRemoved.length} 个`,
  ];
  if (res.warnings.length > 0) {
    lines.push("");
    lines.push("提示 / 警告：");
    for (const w of res.warnings) {
      lines.push(`  - ${w}`);
    }
  }
  return lines.join("\n");
}

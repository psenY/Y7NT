/**
 * `y7nt doctor`: strictly read-only environment & installation diagnostic.
 *
 * Inspects:
 * - Node.js runtime version (>= 22.0.0)
 * - Y7NT profile resolution (`Y7NT_PROFILE` / `LITELOADERQQNT_PROFILE` / default)
 * - QQNT install dir & `versions/config.json`
 * - `app_launcher/index.js` status & `.bak-y7nt` backup presence
 * - `QQEX.exe` process isolation policy note
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, resolve, win32 } from "node:path";
import {
  AppLauncherBootstrapAdapter,
  readVersionsConfig,
  resolveProfile,
  type BootstrapStatus,
  type ResolvedProfile,
  type VersionsConfigSnapshot,
} from "@y7nt/core/boot";
import { listConfig } from "./config";
import { BACKUP_SUFFIX } from "./link";
import { resolveProfileConfigFile, resolveProfileLogFile } from "./paths";
import {
  getPersistStatus,
  type PersistCommandRunner,
  type PersistStatusResult,
} from "./persist";

export type WindowsRegistryReader = (key: string) => string[];

export interface DoctorOptions {
  /** Optional explicit QQNT install root or `versions/<ver>/resources/app` dir. */
  qqDir?: string;
  /** Optional explicit Y7NT profile directory override. */
  profile?: string;
  /** Optional explicit env map (defaults to `process.env`). */
  env?: Readonly<Record<string, string | undefined>>;
  /** Optional Node version string override (for testing). */
  nodeVersion?: string;
  /** Optional platform override (for testing). */
  platform?: NodeJS.Platform;
  /** Optional read-only Windows registry reader override (for testing). */
  registryReader?: WindowsRegistryReader;
  /** Optional command runner override for read-only persist status checks (for testing). */
  commandRunner?: PersistCommandRunner;
}

export interface DetectedQqInstall {
  qqInstallDir?: string;
  versionsConfigPath?: string;
  versionsConfig?: VersionsConfigSnapshot;
  versionAppDir?: string;
}

export interface DoctorReport {
  readOnly: true;
  ok: boolean;
  nodeVersion: string;
  nodeOk: boolean;
  platform: NodeJS.Platform;
  profile: ResolvedProfile;
  qqInstallDir?: string;
  versionsConfigPath?: string;
  versionsConfig?: VersionsConfigSnapshot;
  versionAppDir?: string;
  launcherStatus: BootstrapStatus;
  launcherMode: "app-asar" | "app-launcher" | "none";
  backupPresent: boolean;
  autoMigrateOnUpdate: boolean;
  persist: PersistStatusResult;
  paths: {
    configPath: string;
    configSource: "configs" | "data" | "none";
    runtimePath: string;
    runtimeSource: "configs" | "data" | "none";
    bootLogPath: string;
    bootLogSource: "logs" | "data" | "none";
  };
  qqexIsolationNote: string;
  warnings: string[];
}

const WINDOWS_QQ_REGISTRY_KEYS = [
  "HKLM\\SOFTWARE\\Tencent\\QQNT",
  "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\QQ",
  "HKLM\\SOFTWARE\\WOW6432Node\\Tencent\\QQNT",
  "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\QQ",
];

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseWindowsRegistryPaths(output: string): string[] {
  const results: string[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const match = /^\s*(InstallPath|InstallLocation|DisplayIcon)\s+REG_(?:EXPAND_)?SZ\s+(.+)$/i.exec(
      rawLine,
    );
    if (!match) continue;
    const valueName = (match[1] ?? "").toLowerCase();
    let candidate = stripQuotes(match[2] ?? "");
    if (!candidate) continue;
    if (valueName === "displayicon") {
      // DisplayIcon often has ",0" suffix pointing at QQ.exe
      candidate = candidate.replace(/,-?\d+$/, "").trim();
      candidate = stripQuotes(candidate);
      if (/\.exe$/i.test(candidate)) {
        candidate = dirname(candidate);
      }
    }
    if (candidate) {
      results.push(candidate);
    }
  }
  return results;
}

function defaultWindowsRegistryReader(key: string): string[] {
  try {
    const res = spawnSync("reg", ["query", key], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 3_000,
    });
    if (res.status !== 0 || !res.stdout) return [];
    return parseWindowsRegistryPaths(res.stdout);
  } catch {
    return [];
  }
}

function dedupePaths(paths: readonly string[], platform: NodeJS.Platform): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of paths) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = platform === "win32" ? trimmed.toLowerCase() : trimmed;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export function getDefaultQqCandidates(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
  registryReader?: WindowsRegistryReader,
): string[] {
  if (platform === "win32") {
    const candidates: string[] = [];
    const reader =
      registryReader ?? (process.platform === "win32" ? defaultWindowsRegistryReader : undefined);
    if (reader) {
      for (const key of WINDOWS_QQ_REGISTRY_KEYS) {
        try {
          candidates.push(...reader(key));
        } catch {
          // Read-only lookup: ignore inaccessible keys
        }
      }
    }
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData) {
      candidates.push(win32.join(localAppData, "Tencent", "QQNT"));
      candidates.push(win32.join(localAppData, "Programs", "QQNT"));
    }
    const programFiles = env.ProgramFiles?.trim();
    if (programFiles) {
      candidates.push(win32.join(programFiles, "Tencent", "QQNT"));
    }
    const programFilesX86 = env["ProgramFiles(x86)"]?.trim();
    if (programFilesX86) {
      candidates.push(win32.join(programFilesX86, "Tencent", "QQNT"));
    }
    candidates.push("C:\\Program Files\\Tencent\\QQNT");
    candidates.push("C:\\Program Files (x86)\\Tencent\\QQNT");
    return dedupePaths(candidates, platform);
  }
  const home = (env.HOME?.trim() || homedir()).replace(/\\/g, "/");
  if (platform === "darwin") {
    return dedupePaths(
      [
        "/Applications/QQ.app/Contents/Resources/app",
        posix.join(home, "Applications", "QQ.app", "Contents", "Resources", "app"),
      ],
      platform,
    );
  }
  return dedupePaths(
    [
      "/opt/QQ",
      "/opt/QQ/resources/app",
      "/usr/share/qq",
      "/usr/share/qq/resources/app",
      "/var/lib/flatpak/app/com.qq.QQ/current/active/files/extra/QQ",
      posix.join(home, ".local", "share", "flatpak", "app", "com.qq.QQ", "current", "active", "files", "extra", "QQ"),
    ],
    platform,
  );
}

export function detectQqInstall(
  explicitDir: string | undefined,
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
  registryReader?: WindowsRegistryReader,
): DetectedQqInstall {
  const candidates = explicitDir
    ? [resolve(explicitDir)]
    : getDefaultQqCandidates(platform, env, registryReader);

  for (const dir of candidates) {
    if (!existsSync(dir)) continue;

    // Case 1: User passed `<ver>/resources/app` directly (legacy app_launcher or stock application.asar)
    if (
      existsSync(join(dir, "app_launcher")) ||
      existsSync(join(dir, "application.asar"))
    ) {
      return {
        qqInstallDir: dir,
        versionAppDir: dir,
      };
    }

    // Case 2: Standard QQNT install root containing `versions/config.json`
    const cfgPath = join(dir, "versions", "config.json");
    if (existsSync(cfgPath)) {
      let cfg: VersionsConfigSnapshot | undefined;
      try {
        cfg = readVersionsConfig(cfgPath);
      } catch {
        cfg = undefined;
      }
      const versionAppDir = cfg
        ? join(dir, "versions", cfg.curVersion, "resources", "app")
        : undefined;
      return {
        qqInstallDir: dir,
        versionsConfigPath: cfgPath,
        versionsConfig: cfg,
        versionAppDir: versionAppDir && existsSync(versionAppDir) ? versionAppDir : undefined,
      };
    }

    // Case 3: Linux/macOS `resources/app` nested under dir
    const nestedApp = join(dir, "resources", "app");
    if (existsSync(nestedApp)) {
      return {
        qqInstallDir: dir,
        versionAppDir: nestedApp,
      };
    }

    return { qqInstallDir: dir };
  }

  return {};
}

function isNodeSupported(version: string): boolean {
  const clean = version.replace(/^v/i, "");
  const major = Number(clean.split(".")[0] ?? "0");
  return Number.isFinite(major) && major >= 22;
}

export function runDoctor(options: DoctorOptions = {}): DoctorReport {
  const env = options.env ?? process.env;
  const nodeVersion = options.nodeVersion ?? process.versions.node;
  const platform = options.platform ?? process.platform;
  const nodeOk = isNodeSupported(nodeVersion);
  const warnings: string[] = [];

  if (!nodeOk) {
    warnings.push(`Node.js ${nodeVersion} is older than required >=22.0.0.`);
  }

  const profile = resolveProfile({ env, overrideRoot: options.profile });
  if (profile.source === "LITELOADERQQNT_PROFILE") {
    warnings.push(
      "Using legacy LITELOADERQQNT_PROFILE fallback; set Y7NT_PROFILE to migrate explicitly.",
    );
  }

  const detected = detectQqInstall(
    options.qqDir,
    platform,
    env,
    options.registryReader,
  );
  if (!detected.qqInstallDir) {
    warnings.push("QQNT installation directory not found; pass --qq-dir <path> to inspect.");
  }

  const adapter = new AppLauncherBootstrapAdapter();
  const launcherStatus = adapter.inspect({
    versionAppDir: detected.versionAppDir,
  });
  const launcherMode: "app-asar" | "app-launcher" | "none" =
    launcherStatus.mode ??
    (launcherStatus.adapterId === "app-asar"
      ? "app-asar"
      : launcherStatus.state === "active" || launcherStatus.state === "present-unconfigured"
        ? "app-launcher"
        : "none");

  const cfgList = listConfig({ profile: profile.root, env });
  const autoMigrateOnUpdate = cfgList.values.autoMigrateOnUpdate;
  const persist = getPersistStatus({
    profile: profile.root,
    env,
    platform,
    commandRunner: options.commandRunner,
  });

  const backupPath =
    launcherMode === "app-launcher" && launcherStatus.entryPath
      ? `${launcherStatus.entryPath}${BACKUP_SUFFIX}`
      : undefined;
  const backupPresent = Boolean(backupPath && existsSync(backupPath));

  if (detected.versionsConfig?.readyVersion) {
    warnings.push(
      autoMigrateOnUpdate
        ? `Staged QQNT update detected (${detected.versionsConfig.readyVersion}); autoMigrateOnUpdate is enabled (run y7nt doctor --fix or y7nt persist enable to protect immediately).`
        : `Staged QQNT update detected (${detected.versionsConfig.readyVersion}); re-verify launcher link after update applies.`,
    );
  }

  const configFile = resolveProfileConfigFile(profile, "y7nt-config.json");
  const runtimeFile = resolveProfileConfigFile(profile, "y7nt-runtime.json");
  const bootLogFile = resolveProfileLogFile(profile, "y7nt-boot.log");

  const qqexIsolationNote =
    "QQEX.exe and --loadapp=exApp* auxiliary processes are automatically skipped by Y7NT Layer 0 process-guard (QQEX is never hooked).";

  return {
    readOnly: true,
    ok: nodeOk,
    nodeVersion,
    nodeOk,
    platform,
    profile,
    qqInstallDir: detected.qqInstallDir,
    versionsConfigPath: detected.versionsConfigPath,
    versionsConfig: detected.versionsConfig,
    versionAppDir: detected.versionAppDir,
    launcherStatus,
    launcherMode,
    backupPresent,
    autoMigrateOnUpdate,
    persist,
    paths: {
      configPath: configFile.path,
      configSource:
        configFile.source === "configs" || configFile.source === "data"
          ? configFile.source
          : "none",
      runtimePath: runtimeFile.path,
      runtimeSource:
        runtimeFile.source === "configs" || runtimeFile.source === "data"
          ? runtimeFile.source
          : "none",
      bootLogPath: bootLogFile.path,
      bootLogSource:
        bootLogFile.source === "logs" || bootLogFile.source === "data"
          ? bootLogFile.source
          : "none",
    },
    qqexIsolationNote,
    warnings,
  };
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines: string[] = [
    "Y7NT Doctor (read-only)",
    "=======================",
    `Node.js      : v${report.nodeVersion.replace(/^v/i, "")} (${report.nodeOk ? "OK" : "UNSUPPORTED, requires >=22.0.0"})`,
    `Platform     : ${report.platform}`,
    `Profile      : ${report.profile.root} (source: ${report.profile.source})`,
    `QQNT Dir     : ${report.qqInstallDir ?? "not detected"}`,
  ];

  if (report.versionsConfig) {
    lines.push(
      `QQNT Version : ${report.versionsConfig.curVersion}` +
        (report.versionsConfig.prevVersion ? ` (prev: ${report.versionsConfig.prevVersion})` : "") +
        (report.versionsConfig.readyVersion ? ` (staged: ${report.versionsConfig.readyVersion})` : ""),
    );
  } else if (report.versionsConfigPath) {
    lines.push(`Versions Cfg : ${report.versionsConfigPath} (unreadable)`);
  }

  lines.push(
    `Launcher     : ${report.launcherStatus.state} — ${report.launcherStatus.summary}`,
  );
  lines.push(`Launcher Mode: ${report.launcherMode}`);
  if (report.launcherStatus.entryPath) {
    lines.push(`Entry Path   : ${report.launcherStatus.entryPath}`);
  }
  lines.push(`Backup       : ${report.backupPresent ? `present (${BACKUP_SUFFIX})` : "none"}`);
  lines.push(`Auto Migrate : ${report.autoMigrateOnUpdate ? "enabled" : "disabled"}`);
  lines.push(
    `Persist Guard: ${report.persist.enabled ? "enabled" : "disabled"}` +
      (report.persist.autostart.supported
        ? ` (autostart: ${report.persist.autostart.registered ? "yes" : "no"}, shortcuts: ${report.persist.shortcuts.managedCount})`
        : ""),
  );
  lines.push(
    `Config Path  : ${report.paths.configPath}` +
      (report.paths.configSource === "data"
        ? " (legacy data/ fallback)"
        : report.paths.configSource === "none"
          ? " (defaults)"
          : ""),
  );
  lines.push(
    `Boot Log     : ${report.paths.bootLogPath}` +
      (report.paths.bootLogSource === "data"
        ? " (legacy data/ fallback)"
        : report.paths.bootLogSource === "none"
          ? " (not present)"
          : ""),
  );
  lines.push(`QQEX Policy  : ${report.qqexIsolationNote}`);

  if (report.warnings.length > 0) {
    lines.push("");
    lines.push("Warnings:");
    for (const w of report.warnings) {
      lines.push(`  - ${w}`);
    }
  }

  return lines.join("\n");
}

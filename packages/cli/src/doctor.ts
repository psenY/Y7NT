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

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  AppLauncherBootstrapAdapter,
  readVersionsConfig,
  resolveProfile,
  type BootstrapStatus,
  type ResolvedProfile,
  type VersionsConfigSnapshot,
} from "@y7nt/core/boot";
import { BACKUP_SUFFIX } from "./link";
import { resolveProfileConfigFile, resolveProfileLogFile } from "./paths";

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
  backupPresent: boolean;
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

function getDefaultQqCandidates(platform: NodeJS.Platform): string[] {
  if (platform === "win32") {
    return [
      "C:\\Program Files\\Tencent\\QQNT",
      "C:\\Program Files (x86)\\Tencent\\QQNT",
    ];
  }
  if (platform === "darwin") {
    return ["/Applications/QQ.app/Contents/Resources/app"];
  }
  return ["/opt/QQ", "/opt/QQ/resources/app"];
}

function detectQqInstall(
  explicitDir: string | undefined,
  platform: NodeJS.Platform,
): {
  qqInstallDir?: string;
  versionsConfigPath?: string;
  versionsConfig?: VersionsConfigSnapshot;
  versionAppDir?: string;
} {
  const candidates = explicitDir
    ? [resolve(explicitDir)]
    : getDefaultQqCandidates(platform);

  for (const dir of candidates) {
    if (!existsSync(dir)) continue;

    // Case 1: User passed `<ver>/resources/app` directly
    if (existsSync(join(dir, "app_launcher"))) {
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

  const detected = detectQqInstall(options.qqDir, platform);
  if (!detected.qqInstallDir) {
    warnings.push("QQNT installation directory not found; pass --qq-dir <path> to inspect.");
  }

  const adapter = new AppLauncherBootstrapAdapter();
  const launcherStatus = adapter.inspect({
    versionAppDir: detected.versionAppDir,
  });

  const backupPath = launcherStatus.entryPath
    ? `${launcherStatus.entryPath}${BACKUP_SUFFIX}`
    : undefined;
  const backupPresent = Boolean(backupPath && existsSync(backupPath));

  if (detected.versionsConfig?.readyVersion) {
    warnings.push(
      `Staged QQNT update detected (${detected.versionsConfig.readyVersion}); re-verify launcher link after update applies.`,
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
    backupPresent,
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
  if (report.launcherStatus.entryPath) {
    lines.push(`Entry Path   : ${report.launcherStatus.entryPath}`);
  }
  lines.push(`Backup       : ${report.backupPresent ? `present (${BACKUP_SUFFIX})` : "none"}`);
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

/**
 * `y7nt launch`:
 * - Default smart self-healing mode: detects QQNT, runs `syncAllQqVersions`
 *   to ensure stock-safe `resources/app.asar` is synced across active/staged
 *   versions, then spawns genuine signed `QQ.exe` (or `qq`) with forwarded args.
 * - `--zero-disk` (EXPERIMENTAL, legacy): spawns QQNT with child-scoped
 *   `NODE_OPTIONS=--require <launcher.cjs>`. Note: packaged QQNT `QQNT.dll`
 *   blocks `NODE_OPTIONS=--require`, so prefer default smart launch or
 *   `y7nt setup --persist`.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { detectQqInstall, type WindowsRegistryReader } from "./doctor";
import { syncAllQqVersions, type SyncVersionsReport } from "./link";
import { resolveDefaultLauncherEntry } from "./setup";

export type LaunchMode = "gui" | "headless";

export interface LaunchOptions {
  /** Required opt-in flag confirming experimental zero-disk launch mode. */
  zeroDisk: boolean;
  /** Path to QQ executable (`QQ.exe` / `qq`). */
  qqPath: string;
  /** Optional profile directory passed via child-scoped `Y7NT_PROFILE`. */
  profile?: string;
  /** Optional runtime mode passed via child-scoped `Y7NT_MODE`. */
  mode?: LaunchMode;
  /** Optional explicit path to `launcher.cjs`. */
  entryPath?: string;
  /** Print plan and child-scoped env without spawning the process. */
  dryRun?: boolean;
  /** Base env snapshot (defaults to `process.env`; NEVER mutated). */
  baseEnv?: Readonly<Record<string, string | undefined>>;
}

export interface LaunchPlan {
  experimental: true;
  zeroDisk: true;
  qqPath: string;
  entryPath: string;
  profile: string;
  mode: LaunchMode;
  args: string[];
  envOverrides: Record<string, string>;
  childEnv: NodeJS.ProcessEnv;
  dryRun: boolean;
  warning: string;
}

export interface LaunchResult {
  plan: LaunchPlan;
  spawned: boolean;
  pid?: number;
}

export interface SmartLaunchOptions {
  /** Optional explicit QQNT install root dir. */
  qqDir?: string;
  /** Optional explicit path to QQ executable (`QQ.exe` / `qq`). */
  qqPath?: string;
  /** Optional Y7NT profile directory. */
  profile?: string;
  /** Optional explicit path to `launcher.cjs`. */
  entryPath?: string;
  /** Extra CLI arguments forwarded to genuine `QQ.exe`. */
  args?: readonly string[];
  /** Preview launch plan without syncing or spawning. */
  dryRun?: boolean;
  /** Optional env snapshot (defaults to `process.env`; NEVER mutated). */
  env?: Readonly<Record<string, string | undefined>>;
  /** Optional platform override (for testing). */
  platform?: NodeJS.Platform;
  /** Optional read-only Windows registry reader override (for testing). */
  registryReader?: WindowsRegistryReader;
}

export interface SmartLaunchPlan {
  zeroDisk: false;
  qqInstallDir?: string;
  qqPath: string;
  entryPath?: string;
  profile: string;
  args: string[];
  dryRun: boolean;
  syncReport?: SyncVersionsReport;
}

export interface SmartLaunchResult {
  plan: SmartLaunchPlan;
  spawned: boolean;
  pid?: number;
}

const ZERO_DISK_WARNING =
  "WARNING: Packaged QQNT QQNT.dll blocks NODE_OPTIONS=--require. Prefer smart launch (`y7nt launch`) or `y7nt setup --persist` using stock-safe resources/app.asar.";

function resolveQqBinaryFromInstall(
  qqInstallDir: string,
  platform: NodeJS.Platform,
): string {
  if (platform === "win32") {
    return join(qqInstallDir, "QQ.exe");
  }
  if (platform === "darwin") {
    const mac = join(qqInstallDir, "Contents", "MacOS", "QQ");
    if (existsSync(mac)) return mac;
    return join(qqInstallDir, "QQ");
  }
  const linux = join(qqInstallDir, "qq");
  if (existsSync(linux)) return linux;
  return join(qqInstallDir, "QQ");
}

function formatNodeRequireOption(entryPath: string): string {
  const escaped = entryPath.replace(/\\/g, "/");
  return escaped.includes(" ") ? `--require "${escaped}"` : `--require ${escaped}`;
}

export function buildZeroDiskLaunchPlan(options: LaunchOptions): LaunchPlan {
  if (!options.zeroDisk) {
    throw new Error(
      "Experimental zero-disk launcher requires --zero-disk. Usage: y7nt launch --zero-disk --qq <QQ.exe> [--profile <dir>] [--mode gui|headless] [--dry-run]",
    );
  }
  if (!options.qqPath || !options.qqPath.trim()) {
    throw new Error("Missing required --qq <QQ.exe> argument");
  }
  const qqPath = resolve(options.qqPath);
  const dryRun = Boolean(options.dryRun);
  if (!dryRun && !existsSync(qqPath)) {
    throw new Error(`QQ executable not found: ${qqPath}`);
  }

  const mode: LaunchMode = options.mode === "headless" ? "headless" : "gui";
  const baseEnv = options.baseEnv ?? process.env;
  const profile = resolve(
    options.profile ?? baseEnv.Y7NT_PROFILE ?? join(homedir(), ".y7nt"),
  );
  const entryPath = resolve(
    options.entryPath ??
      resolveDefaultLauncherEntry() ??
      resolve(
        typeof __dirname === "string" ? __dirname : process.cwd(),
        "../../core/dist/launcher.cjs",
      ),
  );

  const reqFlag = formatNodeRequireOption(entryPath);
  const existingNodeOptions = (baseEnv.NODE_OPTIONS ?? "").trim();
  const nodeOptions = existingNodeOptions.includes(entryPath.replace(/\\/g, "/"))
    ? existingNodeOptions
    : existingNodeOptions
      ? `${existingNodeOptions} ${reqFlag}`
      : reqFlag;

  const envOverrides: Record<string, string> = {
    NODE_OPTIONS: nodeOptions,
    Y7NT_PROFILE: profile,
    Y7NT_MODE: mode,
  };

  const childEnv: NodeJS.ProcessEnv = {
    ...baseEnv,
    ...envOverrides,
  };

  const args: string[] = [];
  if (mode === "headless") {
    args.push("--headless");
  }

  return {
    experimental: true,
    zeroDisk: true,
    qqPath,
    entryPath,
    profile,
    mode,
    args,
    envOverrides,
    childEnv,
    dryRun,
    warning: ZERO_DISK_WARNING,
  };
}

export function runZeroDiskLaunch(options: LaunchOptions): LaunchResult {
  const plan = buildZeroDiskLaunchPlan(options);
  if (plan.dryRun) {
    return { plan, spawned: false };
  }

  const child = spawn(plan.qqPath, plan.args, {
    env: plan.childEnv,
    detached: true,
    stdio: "ignore",
  });
  child.unref();

  return {
    plan,
    spawned: true,
    pid: child.pid,
  };
}

export function buildSmartLaunchPlan(
  options: SmartLaunchOptions = {},
): SmartLaunchPlan {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const dryRun = Boolean(options.dryRun);

  let qqInstallDir: string | undefined;
  let qqPath: string | undefined;

  if (options.qqPath && options.qqPath.trim()) {
    qqPath = resolve(options.qqPath);
    qqInstallDir = options.qqDir ? resolve(options.qqDir) : dirname(qqPath);
  } else {
    const detected = detectQqInstall(
      options.qqDir,
      platform,
      env,
      options.registryReader,
    );
    qqInstallDir = detected.qqInstallDir;
    if (qqInstallDir) {
      qqPath = resolveQqBinaryFromInstall(qqInstallDir, platform);
    }
  }

  if (!qqPath) {
    throw new Error(
      "未检测到 QQNT 安装目录或可执行文件；请通过 --qq <QQ.exe> 或 --qq-dir <目录> 指定。",
    );
  }
  if (!dryRun && !existsSync(qqPath)) {
    throw new Error(`QQ executable not found: ${qqPath}`);
  }

  const profile = resolve(
    options.profile ?? env.Y7NT_PROFILE ?? join(homedir(), ".y7nt"),
  );
  const entryPath = options.entryPath
    ? resolve(options.entryPath)
    : resolveDefaultLauncherEntry();

  return {
    zeroDisk: false,
    qqInstallDir,
    qqPath,
    entryPath,
    profile,
    args: [...(options.args ?? [])],
    dryRun,
  };
}

export function runSmartLaunch(
  options: SmartLaunchOptions = {},
): SmartLaunchResult {
  const plan = buildSmartLaunchPlan(options);
  if (plan.dryRun) {
    return { plan, spawned: false };
  }

  if (
    plan.qqInstallDir &&
    plan.entryPath &&
    existsSync(plan.entryPath) &&
    existsSync(join(plan.qqInstallDir, "versions", "config.json"))
  ) {
    plan.syncReport = syncAllQqVersions(
      plan.qqInstallDir,
      plan.entryPath,
      plan.profile,
    );
  }

  const child = spawn(plan.qqPath, plan.args, {
    cwd: plan.qqInstallDir ?? dirname(plan.qqPath),
    detached: true,
    stdio: "ignore",
  });
  child.unref();

  return {
    plan,
    spawned: true,
    pid: child.pid,
  };
}

export function formatLaunchPlan(plan: LaunchPlan, pid?: number): string {
  const lines = [
    `Y7NT Launch --zero-disk [EXPERIMENTAL]${plan.dryRun ? " (DRY RUN)" : ""}`,
    "==========================================",
    `Warning      : ${plan.warning}`,
    "Note         : Experimental child-scoped NODE_OPTIONS injection (global env and app_launcher/index.js are NOT modified).",
    `QQ           : ${plan.qqPath}`,
    `Args         : ${plan.args.length > 0 ? plan.args.join(" ") : "(none)"}`,
    `Entry        : ${plan.entryPath}`,
    `Profile      : ${plan.profile}`,
    `Mode         : ${plan.mode}`,
    `NODE_OPTIONS : ${plan.envOverrides.NODE_OPTIONS}`,
    `Y7NT_PROFILE : ${plan.envOverrides.Y7NT_PROFILE}`,
    `Y7NT_MODE    : ${plan.envOverrides.Y7NT_MODE}`,
  ];
  if (pid !== undefined) {
    lines.push(`Spawned PID  : ${pid}`);
  }
  return lines.join("\n");
}

export function formatSmartLaunchPlan(
  plan: SmartLaunchPlan,
  pid?: number,
): string {
  const lines = [
    `Y7NT 自愈启动${plan.dryRun ? "（演练模式 --dry-run）" : ""}`,
    "===============================",
    "Mode         : smart self-healing (stock-safe resources/app.asar)",
    `QQNT Dir     : ${plan.qqInstallDir ?? "(unknown)"}`,
    `QQ Binary    : ${plan.qqPath}`,
    `Args         : ${plan.args.length > 0 ? plan.args.join(" ") : "(none)"}`,
    `Entry        : ${plan.entryPath ?? "(not found)"}`,
    `Profile      : ${plan.profile}`,
  ];
  if (plan.syncReport) {
    lines.push(
      `Version Sync : migrated=${plan.syncReport.migrated.length}, unchanged=${plan.syncReport.unchanged.length}, skipped=${plan.syncReport.skipped.length}, errors=${plan.syncReport.errors.length}`,
    );
  }
  if (pid !== undefined) {
    lines.push(`Spawned PID  : ${pid}`);
  }
  return lines.join("\n");
}

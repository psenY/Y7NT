/**
 * `y7nt launch --zero-disk` (EXPERIMENTAL):
 *
 * Spawns QQNT with child-scoped `NODE_OPTIONS=--require <launcher.cjs>` so
 * neither the global environment nor `app_launcher/index.js` is modified.
 *
 * EXPERIMENTAL: Some Electron/QQNT builds may strip or disallow `NODE_OPTIONS`
 * inside packaged executables. Always verify with `--dry-run` first.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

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
}

export interface LaunchResult {
  plan: LaunchPlan;
  spawned: boolean;
  pid?: number;
}

function resolveDefaultLauncherEntry(): string {
  try {
    if (typeof require === "function" && typeof require.resolve === "function") {
      return require.resolve("@y7nt/core/launcher");
    }
  } catch {
    // Fallback to sibling dist path
  }
  const baseDir =
    typeof __dirname === "string" ? __dirname : process.cwd();
  return resolve(baseDir, "../../core/dist/launcher.cjs");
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
  const entryPath = resolve(options.entryPath ?? resolveDefaultLauncherEntry());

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

export function formatLaunchPlan(plan: LaunchPlan, pid?: number): string {
  const lines = [
    `Y7NT Launch --zero-disk [EXPERIMENTAL]${plan.dryRun ? " (DRY RUN)" : ""}`,
    "==========================================",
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

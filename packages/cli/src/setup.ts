/**
 * `y7nt setup`: one-step onboarding command that detects QQNT, initializes
 * `<profile>/{plugins,data,configs,logs}`, links stock-safe `resources/app.asar`
 * (or legacy `app_launcher/index.js`), optionally enables `y7nt persist`, and
 * runs read-only `doctor` verification.
 *
 * STRICT COMPLIANCE:
 * ZERO binary patching (`QQNT.dll` / `WINMM.dll` / `application.asar` / etc.).
 * Never modifies `resources/app/package.json`, `wrapper.node`, or `major.node`.
 */

import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolveProfile, type ResolvedProfile } from "@y7nt/core/boot";
import {
  detectQqInstall,
  runDoctor,
  type DoctorReport,
  type WindowsRegistryReader,
} from "./doctor";
import {
  isStockAppAsarLayout,
  linkLauncher,
  syncAllQqVersions,
  type LinkResult,
  type SyncVersionsReport,
} from "./link";
import {
  enablePersist,
  type EnablePersistResult,
  type PersistCommandRunner,
  type ShortcutAdapter,
} from "./persist";

export interface SetupOptions {
  /** Optional explicit QQNT install root or `versions/<ver>/resources/app` dir. */
  qqDir?: string;
  /** Optional explicit Y7NT profile directory override. */
  profile?: string;
  /** Optional explicit path to Y7NT launcher entrypoint (`.cjs` / `.js`). */
  entry?: string;
  /** Enable cross-version persistence guard (`y7nt persist enable`). */
  persist?: boolean;
  /** Configure Windows HKCU Run autostart when `--persist` is enabled (default true). */
  autostart?: boolean;
  /** Retarget user-writable QQ shortcuts when `--persist` is enabled (default true). */
  shortcuts?: boolean;
  /** Preview actions without creating directories or modifying files. */
  dryRun?: boolean;
  /** Optional env override (defaults to `process.env`). */
  env?: Readonly<Record<string, string | undefined>>;
  /** Optional platform override (for testing). */
  platform?: NodeJS.Platform;
  /** Optional Node version override (for testing). */
  nodeVersion?: string;
  /** Optional read-only Windows registry reader override (for testing). */
  registryReader?: WindowsRegistryReader;
  /** Optional command runner override for `--persist` (for testing). */
  commandRunner?: PersistCommandRunner;
  /** Optional shortcut adapter override for `--persist` (for testing). */
  shortcutAdapter?: ShortcutAdapter;
}

export interface SetupResult {
  ok: boolean;
  dryRun: boolean;
  profile: ResolvedProfile;
  qqInstallDir?: string;
  versionAppDir?: string;
  entryPath?: string;
  plannedMode?: "app-asar" | "app-launcher";
  createdDirs: string[];
  plannedDirs: string[];
  linkResult?: LinkResult;
  syncReport?: SyncVersionsReport;
  persistResult?: EnablePersistResult;
  doctor: DoctorReport;
  warnings: string[];
}

export function resolveDefaultLauncherEntry(): string | undefined {
  if (typeof require === "function" && typeof require.resolve === "function") {
    try {
      const resolved = require.resolve("@y7nt/core/launcher");
      if (existsSync(resolved)) return resolved;
    } catch {
      // Fallback to sibling/node_modules probe paths below
    }
  }
  const baseDir =
    typeof __dirname === "string"
      ? __dirname
      : resolve(process.cwd(), "packages", "cli", "dist");
  const candidates = [
    resolve(baseDir, "../../core/dist/launcher.cjs"),
    resolve(baseDir, "../../../@y7nt/core/dist/launcher.cjs"),
    join(process.cwd(), "packages", "core", "dist", "launcher.cjs"),
    join(process.cwd(), "node_modules", "@y7nt", "core", "dist", "launcher.cjs"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

export function ensureProfileDirs(
  profile: ResolvedProfile,
  dryRun: boolean,
): { createdDirs: string[]; plannedDirs: string[] } {
  const dirs = [
    profile.root,
    profile.plugins,
    profile.data,
    profile.configs,
    profile.logs,
  ];
  const createdDirs: string[] = [];
  const plannedDirs: string[] = [];
  for (const dir of dirs) {
    if (existsSync(dir)) continue;
    plannedDirs.push(dir);
    if (!dryRun) {
      mkdirSync(dir, { recursive: true });
      createdDirs.push(dir);
    }
  }
  return { createdDirs, plannedDirs };
}

export function runSetup(options: SetupOptions = {}): SetupResult {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const dryRun = Boolean(options.dryRun);
  const warnings: string[] = [];

  const profile = resolveProfile({ env, overrideRoot: options.profile });
  const { createdDirs, plannedDirs } = ensureProfileDirs(profile, dryRun);

  const detected = detectQqInstall(
    options.qqDir,
    platform,
    env,
    options.registryReader,
  );
  const targetAppDir = detected.versionAppDir;
  if (!detected.qqInstallDir) {
    warnings.push("未检测到 QQNT 安装目录；请通过 --qq-dir <路径> 手动指定。");
  } else if (!targetAppDir) {
    warnings.push(
      `已找到 QQNT 目录 "${detected.qqInstallDir}"，但未能定位 versions/<curVersion>/resources/app。`,
    );
  }

  const entryPath = options.entry ? resolve(options.entry) : resolveDefaultLauncherEntry();
  if (!entryPath) {
    warnings.push(
      "未找到默认的 Y7NT launcher.cjs 入口文件；请先构建项目或通过 --entry <路径> 指定。",
    );
  } else if (!existsSync(entryPath)) {
    warnings.push(`指定的入口文件不存在："${entryPath}"。`);
  }

  const plannedMode = targetAppDir
    ? isStockAppAsarLayout(targetAppDir)
      ? "app-asar"
      : "app-launcher"
    : undefined;

  let linkResult: LinkResult | undefined;
  let syncReport: SyncVersionsReport | undefined;
  if (targetAppDir && entryPath && existsSync(entryPath)) {
    if (!dryRun) {
      linkResult = linkLauncher(targetAppDir, entryPath, profile.root, {
        mode: "auto",
      });
      if (
        detected.qqInstallDir &&
        existsSync(join(detected.qqInstallDir, "versions", "config.json"))
      ) {
        syncReport = syncAllQqVersions(
          detected.qqInstallDir,
          entryPath,
          profile.root,
        );
      }
    }
  }

  let persistResult: EnablePersistResult | undefined;
  if (options.persist) {
    persistResult = enablePersist({
      qqDir: options.qqDir ?? detected.qqInstallDir,
      profile: profile.root,
      entry: entryPath,
      autostart: options.autostart,
      shortcuts: options.shortcuts,
      dryRun,
      env,
      platform,
      registryReader: options.registryReader,
      commandRunner: options.commandRunner,
      shortcutAdapter: options.shortcutAdapter,
    });
    warnings.push(...persistResult.warnings);
  }

  const doctor = runDoctor({
    qqDir: options.qqDir ?? detected.qqInstallDir,
    profile: profile.root,
    env,
    platform,
    nodeVersion: options.nodeVersion,
    registryReader: options.registryReader,
  });

  const ok = dryRun
    ? doctor.nodeOk && Boolean(targetAppDir) && Boolean(entryPath && existsSync(entryPath))
    : doctor.nodeOk && Boolean(linkResult) && doctor.launcherStatus.state === "active";

  return {
    ok,
    dryRun,
    profile,
    qqInstallDir: detected.qqInstallDir,
    versionAppDir: targetAppDir,
    entryPath,
    plannedMode,
    createdDirs,
    plannedDirs,
    linkResult,
    syncReport,
    persistResult,
    doctor,
    warnings: [...warnings, ...doctor.warnings],
  };
}

export function formatSetupReport(result: SetupResult): string {
  const effectiveMode = result.linkResult?.mode ?? result.plannedMode;
  const modeLabel =
    effectiveMode === "app-asar"
      ? "resources/app.asar 签名安全模式"
      : effectiveMode === "app-launcher"
        ? "app_launcher/index.js 兼容模式"
        : "未确定";
  const lines = [
    `Y7NT Setup 初始化${result.dryRun ? "（演练模式 --dry-run）" : ""}`,
    "===============================",
    `配置目录 (Profile) : ${result.profile.root} (来源: ${result.profile.source})`,
    `QQNT 安装目录      : ${result.qqInstallDir ?? "未检测到"}`,
    `QQNT 应用目录      : ${result.versionAppDir ?? "未定位"}`,
    `启动入口 (Entry)   : ${result.entryPath ?? "未找到"}`,
    `链接模式           : ${modeLabel}`,
  ];

  if (result.dryRun) {
    lines.push(
      `待创建目录         : ${result.plannedDirs.length > 0 ? result.plannedDirs.join(", ") : "（均已存在）"}`,
    );
    lines.push(
      `启动器链接         : ${
        result.versionAppDir && result.entryPath
          ? result.plannedMode === "app-asar"
            ? "演练模式未写入 resources/app.asar"
            : "演练模式未写入 app_launcher/index.js"
          : "信息不足，无法链接"
      }`,
    );
  } else {
    lines.push(
      `已创建目录         : ${result.createdDirs.length > 0 ? result.createdDirs.join(", ") : "（均已存在）"}`,
    );
    if (result.linkResult) {
      lines.push(
        `启动器链接         : [${result.linkResult.action}] ${result.linkResult.launcherPath}` +
          (result.linkResult.createdBackup && result.linkResult.backupPath
            ? `（已备份: ${result.linkResult.backupPath}）`
            : ""),
      );
    } else {
      lines.push("启动器链接         : 未执行");
    }
    if (result.syncReport) {
      lines.push(
        `跨版本同步保护     : migrated=${result.syncReport.migrated.length}, unchanged=${result.syncReport.unchanged.length}, skipped=${result.syncReport.skipped.length}, permissionDenied=${result.syncReport.permissionDenied ? "yes" : "no"}`,
      );
    }
  }

  if (result.persistResult) {
    lines.push(
      `持久化守护         : ${result.persistResult.dryRun ? "演练预览" : result.persistResult.ok ? "已启用" : "启用异常"}` +
        `（自启: ${result.persistResult.autostart.configured ? "已注册" : "未注册"}，快捷方式: 改写 ${result.persistResult.shortcuts.retargeted.length} / 新建 ${result.persistResult.shortcuts.created.length}）`,
    );
  }

  lines.push(`Doctor 状态        : ${result.doctor.launcherStatus.state} — ${result.doctor.launcherStatus.summary}`);
  lines.push(`结果               : ${result.ok ? "成功" : "需要处理"}`);

  if (result.warnings.length > 0) {
    lines.push("");
    lines.push("提示 / 警告：");
    for (const w of result.warnings) {
      lines.push(`  - ${w}`);
    }
  }

  return lines.join("\n");
}

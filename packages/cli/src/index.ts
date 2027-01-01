#!/usr/bin/env node
/**
 * `@y7nt/cli` dispatcher (`y7nt setup|init|doctor|status|config|logs|plugin|market|link|unlink|migrate|launch|daemon|help`).
 */

import { Y7NT_VERSION } from "@y7nt/core";
import { auditPlugins, formatPluginAuditReport } from "./audit";
import {
  formatConfigList,
  getConfigValue,
  listConfig,
  resetConfig,
  setConfigValue,
} from "./config";
import {
  formatDaemonStatus,
  getDaemonStatus,
  startDaemonCommand,
  stopDaemonCommand,
} from "./daemon";
import {
  DEFAULT_DEBOUNCE_MS,
  formatReloadResult,
  getReloadExitCode,
  reloadPluginCli,
  watchPluginDev,
} from "./dev";
import { formatDoctorReport, runDoctor } from "./doctor";
import { scaffoldPlugin, type PluginTemplate } from "./init";
import {
  formatLaunchPlan,
  formatSmartLaunchPlan,
  runSmartLaunch,
  runZeroDiskLaunch,
  type LaunchMode,
} from "./launch";
import { linkLauncher, syncAllQqVersions, unlinkLauncher, type LinkMode } from "./link";
import {
  disablePersist,
  enablePersist,
  formatPersistDisableResult,
  formatPersistEnableResult,
  formatPersistStatus,
  getPersistStatus,
} from "./persist";
import { ensureProfileDirs, formatSetupReport, resolveDefaultLauncherEntry, runSetup } from "./setup";
import { formatLogsReport, readBootLogs } from "./logs";
import { formatMigrateResult, migrateProfile } from "./migrate";
import {
  DEFAULT_COMMUNITY_REGISTRY_URL,
  formatMarketList,
  listMarketPlugins,
} from "./market";
import {
  DEFAULT_OFFICIAL_REGISTRY_URL,
  MIRROR_PRESETS,
  MIRROR_PRESET_ORDER,
  applyMirrorPrefix,
  compareSemver,
  formatPluginList,
  formatPluginUpdateResult,
  installOfficialPlugin,
  installPlugin,
  isSafePluginSlug,
  listPlugins,
  removePlugin,
  resolveMirrorPrefix,
  setPluginEnabled,
  updatePlugins,
} from "./plugin";
import {
  formatPluginPermissionsReport,
  getPluginPermissions,
  grantPluginPermissions,
  revokePluginPermissions,
} from "./permissions";
import {
  collectStatus,
  formatStatusReport,
  probeLoopbackRouter,
  readRuntimeSnapshot,
} from "./status";

import { existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";

export {
  DEFAULT_OFFICIAL_REGISTRY_URL,
  MIRROR_PRESETS,
  MIRROR_PRESET_ORDER,
  resolveMirrorPrefix,
  isSafePluginSlug,
  isStrictChildPath,
  validateZipEntryName,
  inspectUnzipListOutput,
  applyMirrorPrefix,
  compareSemver,
  listPlugins,
  setPluginEnabled,
  installPlugin,
  installOfficialPlugin,
  updatePlugins,
  formatPluginUpdateResult,
  removePlugin,
  formatPluginList,
  type CliMirrorPresetKey,
  type LiteLoaderConfigShape,
  type PluginListEntry,
  type PluginListResult,
  type PluginToggleResult,
  type PluginInstallResult,
  type OfficialInstallOptions,
  type PluginUpdateOptions,
  type PluginUpdateItem,
  type PluginUpdateResult,
  type PluginRemoveResult,
} from "./plugin";

export {
  DEFAULT_COMMUNITY_REGISTRY_URL,
  normalizeMarketSource,
  parseMarketRegistryPayload,
  listMarketPlugins,
  formatMarketList,
  type MarketCliSource,
  type MarketNotableTier,
  type MarketListEntry,
  type MarketListOptions,
  type MarketListResult,
} from "./market";

export {
  Y7NT_PERMISSIONS_FILENAME,
  SAFE_PERMISSIONS,
  ELEVATED_PERMISSIONS,
  KERNEL_PERMISSIONS,
  classifyPermissionTier,
  getPermissionDescription,
  getRequiredApprovalPermissions,
  classifyManifestTier,
  getPermissionsFilePath,
  readPermissionsStore,
  evaluateManifestPermissions,
  getPluginPermissions,
  grantPluginPermissions,
  revokePluginPermissions,
  countActivePermissionGrants,
  formatPluginPermissionsReport,
  type PermissionTier,
  type PermissionApprovalStatus,
  type PermissionGrantRecord,
  type PermissionsStoreFile,
  type PermissionEvaluation,
  type PluginPermissionsReport,
  type PermissionMutationResult,
  type PermissionGrantSummary,
} from "./permissions";

export {
  collectStatus,
  formatStatusReport,
  readRuntimeSnapshot,
  probeLoopbackRouter,
  type RuntimeSnapshotCheck,
  type RouterProbeResult,
  type StatusReport,
} from "./status";

export {
  scaffoldPlugin,
  sanitizePluginId,
  type InitOptions,
  type InitResult,
  type PluginTemplate,
} from "./init";

export {
  detectQqInstall,
  getDefaultQqCandidates,
  runDoctor,
  formatDoctorReport,
  type DetectedQqInstall,
  type DoctorOptions,
  type DoctorReport,
  type WindowsRegistryReader,
} from "./doctor";

export {
  ensureProfileDirs,
  formatSetupReport,
  resolveDefaultLauncherEntry,
  runSetup,
  type SetupOptions,
  type SetupResult,
} from "./setup";

export {
  linkLauncher,
  unlinkLauncher,
  syncAllQqVersions,
  isStockAppAsarLayout,
  BACKUP_SUFFIX,
  LAUNCHER_MARKER,
  type LinkMode,
  type LinkOptions,
  type LinkResult,
  type UnlinkOptions,
  type UnlinkResult,
  type SyncVersionsOptions,
  type SyncVersionsReport,
} from "./link";

export {
  PERSIST_SYNC_SCRIPT_NAME,
  PERSIST_VBS_LAUNCHER_NAME,
  PERSIST_SH_LAUNCHER_NAME,
  PERSIST_SHORTCUT_MANIFEST_NAME,
  PERSIST_STATE_NAME,
  WINDOWS_RUN_KEY,
  WINDOWS_RUN_VALUE_NAME,
  generateSyncScriptSource,
  generateVbsLauncherSource,
  generateShLauncherSource,
  enablePersist,
  getPersistStatus,
  disablePersist,
  formatPersistStatus,
  formatPersistEnableResult,
  formatPersistDisableResult,
  type PersistCommandResult,
  type PersistCommandRunner,
  type ShortcutMetadata,
  type ShortcutWriteSpec,
  type ShortcutAdapter,
  type ShortcutBackupEntry,
  type ShortcutBackupManifest,
  type PersistSyncState,
  type SyncScriptOptions,
  type PersistCommonOptions,
  type EnablePersistOptions,
  type PersistStatusResult,
  type EnablePersistResult,
  type DisablePersistResult,
} from "./persist";

export {
  migrateProfile,
  formatMigrateResult,
  type MigrateOptions,
  type MigrateResult,
  type MigrateSkippedEntry,
} from "./migrate";

export {
  buildZeroDiskLaunchPlan,
  runZeroDiskLaunch,
  buildSmartLaunchPlan,
  runSmartLaunch,
  formatLaunchPlan,
  formatSmartLaunchPlan,
  type LaunchMode,
  type LaunchOptions,
  type LaunchPlan,
  type LaunchResult,
  type SmartLaunchOptions,
  type SmartLaunchPlan,
  type SmartLaunchResult,
} from "./launch";

export {
  getDaemonStatus,
  formatDaemonStatus,
  startDaemonCommand,
  stopDaemonCommand,
  type DaemonCommandAction,
  type DaemonCommandOptions,
  type DaemonStatusOutput,
  type DaemonStoppedStatus,
} from "./daemon";

export {
  DEFAULT_DEBOUNCE_MS,
  DEFAULT_SETTLE_MS,
  DEFAULT_RETRY_BACKOFFS_MS,
  MJS_RELOAD_HINT_THRESHOLD,
  WATCH_IGNORE_DIRS,
  WATCH_IGNORE_EXTENSIONS,
  shouldIgnoreWatchPath,
  withFsRetry,
  probePluginBuildReady,
  reloadViaHmrWebSocket,
  reloadPluginCli,
  getReloadExitCode,
  formatReloadResult,
  watchPluginDev,
  type ReloadStatus,
  type ReloadPluginCliResult,
  type ReloadPluginCliOptions,
  type FileStamp,
  type BuildReadyProbeResult,
  type DevWatchOptions,
  type DevWatchHandle,
} from "./dev";

export {
  resolveProfileConfigFile,
  resolveProfileLogFile,
  type ResolvedProfileFile,
} from "./paths";

export {
  Y7NT_CONFIG_FILENAME,
  Y7NT_CONFIG_DEFAULTS,
  Y7NT_CONFIG_KEYS,
  isAllowedConfigKey,
  validateConfigValue,
  listConfig,
  getConfigValue,
  setConfigValue,
  resetConfig,
  formatConfigList,
  type Y7NTConfigKey,
  type Y7NTConfigValues,
  type ConfigEntryInfo,
  type ConfigListResult,
  type ConfigGetResult,
  type ConfigSetResult,
  type ConfigResetResult,
} from "./config";

export {
  Y7NT_BOOT_LOG_FILENAME,
  DEFAULT_LOG_LINES,
  MAX_LOG_LINES,
  redactLogLine,
  parseLogLevelFilter,
  parseLogLineLimit,
  parseLogLine,
  readBootLogs,
  formatLogsReport,
  type BootLogLevel,
  type ParsedLogEntry,
  type ReadLogsOptions,
  type ReadLogsResult,
} from "./logs";

export {
  auditPlugins,
  formatPluginAuditReport,
  type AuditSeverity,
  type AuditStatus,
  type AuditFinding,
  type PluginAuditEntry,
  type PluginAuditSummary,
  type PluginAuditReport,
} from "./audit";

export interface CliIO {
  stdout(line: string): void;
  stderr(line: string): void;
}

const DEFAULT_IO: CliIO = {
  stdout: (line) => console.log(line),
  stderr: (line) => console.error(line),
};

const GLOBAL_BOOLEAN_FLAGS = new Set(["help", "version"]);

const COMMAND_BOOLEAN_FLAGS: Readonly<Record<string, ReadonlySet<string>>> = {
  setup: new Set(["dry-run", "json", "persist", "autostart", "shortcuts"]),
  init: new Set(["bot", "ui", "force"]),
  doctor: new Set(["json", "fix", "strict"]),
  status: new Set(["json"]),
  config: new Set(["json"]),
  logs: new Set(["json"]),
  link: new Set(["force"]),
  unlink: new Set(["force"]),
  persist: new Set(["autostart", "shortcuts", "dry-run", "json"]),
  migrate: new Set(["skip-redirect-pic", "dry-run"]),
  launch: new Set(["zero-disk", "dry-run", "json"]),
  daemon: new Set(["standalone", "foreground", "hmr", "json"]),
  dev: new Set(["json"]),
  plugin: new Set([
    "json",
    "delete-data",
    "immediate",
    "all",
    "allow-insecure-http",
    "auto-fallback-mirror",
  ]),
  market: new Set([
    "json",
    "allow-insecure-http",
    "auto-fallback-mirror",
  ]),
};

function parseBooleanLiteral(flagName: string, raw: string): boolean {
  const lower = raw.trim().toLowerCase();
  if (lower === "true" || lower === "1" || lower === "yes") return true;
  if (lower === "false" || lower === "0" || lower === "no") return false;
  throw new Error(
    `Invalid boolean value "${raw}" for flag --${flagName} (expected true/false)`,
  );
}

function parseFlags(
  args: readonly string[],
  command?: string,
): {
  flags: Map<string, string | boolean>;
  positionals: string[];
} {
  const flags = new Map<string, string | boolean>();
  const positionals: string[] = [];
  const cmdBooleans = command ? COMMAND_BOOLEAN_FLAGS[command] : undefined;
  const isBoolFlag = (key: string): boolean =>
    GLOBAL_BOOLEAN_FLAGS.has(key) || Boolean(cmdBooleans?.has(key));

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq > 0) {
        const key = arg.slice(2, eq);
        const val = arg.slice(eq + 1);
        flags.set(key, isBoolFlag(key) ? parseBooleanLiteral(key, val) : val);
      } else {
        const key = arg.slice(2);
        if (key.startsWith("no-") && isBoolFlag(key.slice(3))) {
          flags.set(key.slice(3), false);
          continue;
        }
        const next = args[i + 1];
        if (next !== undefined && !next.startsWith("-") && !isBoolFlag(key)) {
          flags.set(key, next);
          i++;
        } else {
          flags.set(key, true);
        }
      }
      continue;
    }
    if (arg === "-h") {
      flags.set("help", true);
    } else if (arg === "-v") {
      flags.set("version", true);
    } else if (arg === "-f") {
      flags.set("force", true);
    }
  }

  return { flags, positionals };
}

function getHelpText(): string {
  return [
    `Y7NT CLI v${Y7NT_VERSION} — 面向 Electron 40+ / QQNT 宿主的安全插件与 Bot 工具链`,
    "",
    "用法：",
    "  y7nt --version | -v",
    "  y7nt setup [--qq-dir <dir>] [--profile <dir>] [--entry <path>] [--persist] [--no-autostart] [--no-shortcuts] [--dry-run] [--json]",
    "  y7nt persist enable|status|disable [--qq-dir <dir>] [--profile <dir>] [--entry <path>] [--no-autostart] [--no-shortcuts] [--dry-run] [--json]",
    "  y7nt init [dir] [--bot | --ui] [--id <id>] [--name <name>] [--force]",
    "  y7nt doctor [--qq-dir <dir>] [--profile <dir>] [--fix] [--strict] [--json]",
    "  y7nt status [--qq-dir <dir>] [--profile <dir>] [--json]",
    "  y7nt config list [--profile <dir>] [--json]",
    "  y7nt config get <key> [--profile <dir>] [--json]",
    "  y7nt config set <key> <value> [--profile <dir>] [--json]",
    "  y7nt config reset [key] [--profile <dir>] [--json]",
    "  y7nt logs [--profile <dir>] [--lines <N>] [--level INFO|WARN|ERROR] [--json]",
    "  y7nt plugin list [--profile <dir>] [--json]",
    "  y7nt plugin audit [--profile <dir>] [--json]",
    "  y7nt plugin permissions <id> [--profile <dir>] [--json]",
    "  y7nt plugin grant <id> [--all | --perm <p>] [--profile <dir>] [--json]",
    "  y7nt plugin revoke <id> [--all | --perm <p>] [--profile <dir>] [--json]",
    "  y7nt plugin enable <slug> [--profile <dir>] [--json]",
    "  y7nt plugin disable <slug> [--profile <dir>] [--json]",
    "  y7nt plugin install <path.zip|manifest.json|dir|official/<id>> [--mirror direct|gh-proxy|ghfast|ghproxy-net|<url>] [--no-auto-fallback-mirror] [--registry <url>] [--profile <dir>] [--json]",
    "  y7nt plugin update [<id>|--all] [--mirror direct|gh-proxy|ghfast|ghproxy-net|<url>] [--no-auto-fallback-mirror] [--registry <url>] [--profile <dir>] [--json]",
    "  y7nt plugin remove <slug> [--profile <dir>] [--delete-data] [--immediate] [--json]",
    "  y7nt plugin reload <id> [--profile <dir>] [--hmr-url <ws://127.0.0.1:...>] [--token <bearer>] [--json]",
    "  y7nt dev --watch <pluginDir> [--profile <dir>] [--debounce-ms 250] [--hmr-url <ws://...>] [--token <bearer>]",
    "  y7nt market list [--source official|community] [--mirror direct|gh-proxy|ghfast|ghproxy-net|<url>] [--no-auto-fallback-mirror] [--registry <url>] [--category <cat>] [--json]",
    "  y7nt link --app-dir <QQNT根目录或resources/app> --entry <entry.js> [--profile <dir>] [--mode auto|app-asar|app-launcher] [--force]",
    "  y7nt unlink --app-dir <QQNT根目录或resources/app> [--mode auto|app-asar|app-launcher] [--force]",
    "  y7nt migrate --from <dir> [--to <dir>] [--skip-redirect-pic] [--dry-run]",
    "  y7nt launch [--qq <QQ.exe> | --qq-dir <dir>] [--profile <dir>] [--entry <path>] [--dry-run] [--json] [-- <QQ参数...>]",
    "  y7nt launch --zero-disk --qq <QQ.exe> [--profile <dir>] [--mode gui|headless] [--dry-run]  (实验性，QQNT.dll 拦截 NODE_OPTIONS)",
    "  y7nt daemon start|status|stop [--profile <dir>] [--standalone[=false]] [--port <port>] [--foreground] [--json]",
    "  y7nt help",
    "",
    "说明：",
    "  - `setup` 一键检测 QQNT、初始化配置目录并优先采用签名安全的 resources/app.asar 链接（加 --persist 同时启用跨版本守护，可加 --dry-run 预览）。",
    "  - `persist enable|status|disable` 管理零依赖自愈同步脚本（y7nt-sync.cjs）、静默启动器（y7nt-launch.vbs/.sh）、Windows 登录自启及快捷方式备份接管，绝不修改 QQNT 二进制或 package.json。",
    "  - `doctor` 默认严格只读，不输出明文 Token；`--fix` 自动补齐目录、升级/重连启动器并同步所有有效 QQNT 版本；`--strict` 在检测异常时返回退出码 1。",
    "  - `status`、`logs`、`plugin audit` 均为只读诊断，`logs` 自动脱敏 Bearer/token/authorization 凭据。",
    "  - `plugin install official/<id>` 从官方插件仓库拉取并强制校验 SHA-256（校验失败绝不回退安装）。",
    "  - `plugin reload` 默认通过 Daemon Named Pipe / UDS 触发热重载（退出码：0 已热重载，2 待重启，1 失败）；`--hmr-url` 仅接受 loopback 并强制通过 Authorization: Bearer 头鉴权（禁止 `?token=`）。",
    "  - `dev --watch` 自动忽略 node_modules/.git/*.tmp/*.swp/*.bak，执行 250ms 防抖与构建就绪稳定探测（120ms），并对 EBUSY/EACCES 自动退避重试。",
    "  - `link`/`unlink` 默认对原版 QQNT 使用独立的 resources/app.asar 垫片（不修改 resources/app/package.json 或 application.asar）；对旧版 app_launcher 布局保留 .bak-y7nt 备份，拒绝覆盖已被 QQNT 更新覆盖的文件（除非加 --force）。",
    "  - `launch` 默认自愈同步所有版本后启动原版签名 QQ.exe；`--zero-disk` 为实验性模式（注：新版 QQNT.dll 会拦截 NODE_OPTIONS=--require）。",
    "  - 零二进制补丁（永不修改 QQNT.dll / WINMM.dll / application.asar 等任何二进制文件）。",
  ].join("\n");
}

export async function runCli(
  argv: readonly string[],
  io: CliIO = DEFAULT_IO,
): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === "help" || command === "--help" || command === "-h") {
    io.stdout(getHelpText());
    return 0;
  }
  if (command === "--version" || command === "-v" || command === "version") {
    io.stdout(Y7NT_VERSION);
    return 0;
  }

  let flags: Map<string, string | boolean>;
  let positionals: string[];
  try {
    ({ flags, positionals } = parseFlags(rest, command));
  } catch (err) {
    io.stderr(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
  if (flags.get("help")) {
    io.stdout(getHelpText());
    return 0;
  }
  if (flags.get("version")) {
    io.stdout(Y7NT_VERSION);
    return 0;
  }

  try {
    switch (command) {
      case "setup": {
        const qqDir =
          typeof flags.get("qq-dir") === "string"
            ? (flags.get("qq-dir") as string)
            : positionals[0];
        const profileDir =
          typeof flags.get("profile") === "string"
            ? (flags.get("profile") as string)
            : undefined;
        const entry =
          typeof flags.get("entry") === "string"
            ? (flags.get("entry") as string)
            : undefined;
        const res = runSetup({
          qqDir,
          profile: profileDir,
          entry,
          persist: Boolean(flags.get("persist")),
          autostart: flags.get("autostart") !== false,
          shortcuts: flags.get("shortcuts") !== false,
          dryRun: Boolean(flags.get("dry-run")),
        });
        if (flags.get("json")) {
          io.stdout(JSON.stringify(res, null, 2));
        } else {
          io.stdout(formatSetupReport(res));
        }
        return res.ok ? 0 : 1;
      }

      case "persist": {
        const sub = positionals[0] ?? "status";
        const qqDir =
          typeof flags.get("qq-dir") === "string"
            ? (flags.get("qq-dir") as string)
            : undefined;
        const profileDir =
          typeof flags.get("profile") === "string"
            ? (flags.get("profile") as string)
            : undefined;
        const entry =
          typeof flags.get("entry") === "string"
            ? (flags.get("entry") as string)
            : undefined;
        const dryRun = Boolean(flags.get("dry-run"));
        if (sub === "enable") {
          const res = enablePersist({
            qqDir,
            profile: profileDir,
            entry,
            autostart: flags.get("autostart") !== false,
            shortcuts: flags.get("shortcuts") !== false,
            dryRun,
          });
          if (flags.get("json")) {
            io.stdout(JSON.stringify(res, null, 2));
          } else {
            io.stdout(formatPersistEnableResult(res));
          }
          return res.ok ? 0 : 1;
        }
        if (sub === "status") {
          const res = getPersistStatus({
            qqDir,
            profile: profileDir,
          });
          if (flags.get("json")) {
            io.stdout(JSON.stringify(res, null, 2));
          } else {
            io.stdout(formatPersistStatus(res));
          }
          return 0;
        }
        if (sub === "disable") {
          const res = disablePersist({
            profile: profileDir,
            dryRun,
          });
          if (flags.get("json")) {
            io.stdout(JSON.stringify(res, null, 2));
          } else {
            io.stdout(formatPersistDisableResult(res));
          }
          return res.ok ? 0 : 1;
        }
        io.stderr(
          `Unknown persist subcommand: "${sub}". Expected enable, status, or disable.`,
        );
        return 1;
      }

      case "init": {
        const template: PluginTemplate = flags.get("ui") ? "ui" : "bot";
        const dir = positionals[0] ?? (typeof flags.get("dir") === "string" ? (flags.get("dir") as string) : ".");
        const res = scaffoldPlugin({
          dir,
          template,
          id: typeof flags.get("id") === "string" ? (flags.get("id") as string) : undefined,
          name: typeof flags.get("name") === "string" ? (flags.get("name") as string) : undefined,
          description:
            typeof flags.get("description") === "string"
              ? (flags.get("description") as string)
              : undefined,
          author:
            typeof flags.get("author") === "string" ? (flags.get("author") as string) : undefined,
          force: Boolean(flags.get("force")),
        });
        io.stdout(`Scaffolded ${res.template} plugin "${res.id}" in ${res.pluginDir}`);
        for (const f of res.filesCreated) {
          io.stdout(`  + ${f}`);
        }
        return 0;
      }

      case "doctor": {
        const qqDir =
          typeof flags.get("qq-dir") === "string"
            ? (flags.get("qq-dir") as string)
            : positionals[0];
        const profileDir =
          typeof flags.get("profile") === "string"
            ? (flags.get("profile") as string)
            : undefined;
        const fixMode = Boolean(flags.get("fix"));
        const strictMode = Boolean(flags.get("strict"));
        let report = runDoctor({ qqDir, profile: profileDir });
        const fixedActions: string[] = [];

        if (fixMode) {
          const { createdDirs } = ensureProfileDirs(report.profile, false);
          for (const dir of createdDirs) {
            fixedActions.push(`已创建配置子目录：${dir}`);
          }
          const entryPath =
            typeof flags.get("entry") === "string"
              ? resolve(flags.get("entry") as string)
              : resolveDefaultLauncherEntry();
          if (report.versionAppDir && report.launcherStatus.state !== "active") {
            if (entryPath && existsSync(entryPath)) {
              const linkRes = linkLauncher(report.versionAppDir, entryPath, report.profile.root, {
                mode: "auto",
              });
              fixedActions.push(
                `已重新链接启动器（${linkRes.mode}）：${linkRes.launcherPath} -> ${linkRes.entryPath}` +
                  (linkRes.createdBackup && linkRes.backupPath ? `（已备份: ${linkRes.backupPath}）` : ""),
              );
              report = runDoctor({ qqDir: qqDir ?? report.qqInstallDir, profile: report.profile.root });
            } else {
              fixedActions.push("未找到有效的 launcher.cjs，跳过自动重连（可通过 --entry 指定）。");
            }
          }
          if (
            report.qqInstallDir &&
            existsSync(join(report.qqInstallDir, "versions", "config.json")) &&
            entryPath &&
            existsSync(entryPath)
          ) {
            const syncRes = syncAllQqVersions(report.qqInstallDir, entryPath, report.profile.root);
            if (syncRes.migrated.length > 0) {
              fixedActions.push(`已同步跨版本 app.asar：${syncRes.migrated.join(", ")}`);
            }
            if (syncRes.permissionDenied) {
              fixedActions.push("权限不足，无法同步部分 QQNT 版本目录（请检查目录权限或以管理员权限运行）。");
            }
          }
        }

        // Read-only enrichment: runtime snapshot, daemon status, plugin health, router loopback check.
        const runtime = readRuntimeSnapshot(report);
        const pluginList = listPlugins({ profile: report.profile.root });
        const daemonStatus = await getDaemonStatus({
          profile: report.profile.root,
          timeoutMs: 1_200,
        });
        const routerUrl =
          (daemonStatus.running && daemonStatus.router?.url) || runtime.routerUrl || undefined;
        const hasRouterToken =
          (daemonStatus.running && Boolean(daemonStatus.router)) || runtime.hasRouterToken;
        const routerProbe = await probeLoopbackRouter(routerUrl, hasRouterToken, 1_000);

        const securityProfile = runtime.securityProfile ?? "safe";
        const preloadBundleBytes = runtime.preloadBundleBytes ?? null;
        const settingsUiLazy = runtime.settingsUiLazy;
        const settingsUiBytes = runtime.settingsUiBytes ?? null;

        const invalidPlugins = pluginList.plugins.filter((p) => !p.valid);
        const pluginHealth = {
          total: pluginList.plugins.length,
          vnext: pluginList.plugins.filter((p) => p.pluginFormat === "vnext").length,
          v4: pluginList.plugins.filter((p) => p.pluginFormat === "v4").length,
          enabled: pluginList.plugins.filter((p) => !p.disabled && !p.pendingDelete).length,
          disabled: pluginList.plugins.filter((p) => p.disabled && !p.pendingDelete).length,
          pendingDelete: pluginList.plugins.filter((p) => p.pendingDelete).length,
          invalid: invalidPlugins.length,
          invalidSlugs: invalidPlugins.map((p) => p.slug),
          elevatedGrants: pluginList.grants.elevatedGrants,
          kernelGrants: pluginList.grants.kernelGrants,
          kernelGrantIds: pluginList.grants.kernelGrantIds,
        };

        const extraWarnings = [...report.warnings];
        if (securityProfile === "bot" && (runtime.mode ?? "gui") === "gui") {
          extraWarnings.push(
            "Security profile is set to 'bot' on a GUI profile (wrapper.node hook and local HTTP/WS port are active). Switch to 'safe' in Y7NT Settings or y7nt-config.json for lowest risk.",
          );
        }
        if (runtime.present && runtime.stale) {
          extraWarnings.push(
            `Stale y7nt-runtime.json detected (pid ${runtime.pid} is no longer running).`,
          );
        }
        if (invalidPlugins.length > 0) {
          extraWarnings.push(
            `${invalidPlugins.length} plugin(s) have invalid/missing manifest.json: ${invalidPlugins.map((p) => p.slug).join(", ")}`,
          );
        }
        if (routerProbe.configured && !routerProbe.reachable) {
          extraWarnings.push(
            `Configured router loopback ${routerProbe.url} is unreachable (${routerProbe.error ?? "error"}).`,
          );
        }

        const enriched = {
          ...report,
          ...(fixMode ? { readOnly: false, fixedActions } : {}),
          securityProfile,
          preloadBundleBytes,
          settingsUiLazy,
          settingsUiBytes,
          runtime,
          daemon: daemonStatus.running
            ? {
                running: true,
                pid: daemonStatus.pid,
                uptimeMs: daemonStatus.uptimeMs,
                mode: daemonStatus.standalone ? "standalone" : "managed",
                instanceCount: daemonStatus.instances.length,
              }
            : {
                running: false,
                reason: "reason" in daemonStatus ? daemonStatus.reason : "inactive",
              },
          plugins: pluginHealth,
          router: routerProbe,
          warnings: extraWarnings,
        };

        const strictFailed =
          strictMode &&
          (!report.ok ||
            !report.qqInstallDir ||
            report.launcherStatus.state !== "active" ||
            Boolean(runtime.stale) ||
            invalidPlugins.length > 0);

        if (flags.get("json")) {
          io.stdout(JSON.stringify(enriched, null, 2));
        } else {
          const baseText = formatDoctorReport({ ...report, warnings: [] });
          const lines = [
            baseText,
            `Security Prof: ${securityProfile}${securityProfile === "safe" ? " (zero wrapper.node hook, zero local TCP port)" : " (native hook + local Bearer router enabled)"}`,
            `Preload Size : ${preloadBundleBytes !== null ? `${(preloadBundleBytes / 1024).toFixed(1)} KB (${preloadBundleBytes} B)` : "not generated yet"}`,
            `Settings UI  : ${settingsUiLazy ? `lazy (y7nt://internal/settings-ui.js${settingsUiBytes !== null ? `, ${(settingsUiBytes / 1024).toFixed(1)} KB` : ""})` : "inline / not generated"}`,
            `Runtime File : ${runtime.present ? (runtime.stale ? `stale (pid ${runtime.pid} not running)` : `fresh${runtime.pid ? ` (pid ${runtime.pid})` : ""}`) : "not present"}${runtime.source === "data" ? " (legacy data/ fallback)" : ""}`,
            `Daemon       : ${daemonStatus.running ? `running (pid=${daemonStatus.pid}, ${daemonStatus.instances.length} instances)` : `stopped (${"reason" in daemonStatus ? daemonStatus.reason : "inactive"})`}`,
            `Plugins Dir  : ${pluginHealth.total} total (${pluginHealth.enabled} enabled, ${pluginHealth.disabled} disabled, ${pluginHealth.invalid} invalid | ${pluginHealth.vnext} vNext, ${pluginHealth.v4} v4)`,
            `Permissions  : ${pluginHealth.elevatedGrants} elevated, ${pluginHealth.kernelGrants} kernel` +
              (pluginHealth.kernelGrantIds.length > 0
                ? ` (${pluginHealth.kernelGrantIds.join(", ")})`
                : ""),
            `Router Probe : ${routerProbe.configured ? `${routerProbe.url} (${routerProbe.reachable ? `HTTP ${routerProbe.statusCode} in ${routerProbe.latencyMs}ms` : `unreachable: ${routerProbe.error ?? "error"}`}, token: ${routerProbe.hasToken ? "redacted" : "none"})` : "disabled"}`,
          ];
          if (fixMode) {
            lines.push("");
            lines.push("修复操作 (--fix):");
            if (fixedActions.length === 0) {
              lines.push("  - 无需修复（目录与启动器状态正常）");
            } else {
              for (const action of fixedActions) {
                lines.push(`  - ${action}`);
              }
            }
          }
          if (extraWarnings.length > 0) {
            lines.push("");
            lines.push("Warnings:");
            for (const w of extraWarnings) {
              lines.push(`  - ${w}`);
            }
          }
          io.stdout(lines.join("\n"));
        }
        return report.ok && !strictFailed ? 0 : 1;
      }

      case "status": {
        const qqDir =
          typeof flags.get("qq-dir") === "string"
            ? (flags.get("qq-dir") as string)
            : undefined;
        const profileDir =
          typeof flags.get("profile") === "string"
            ? (flags.get("profile") as string)
            : undefined;
        const status = await collectStatus({ qqDir, profile: profileDir });
        if (flags.get("json")) {
          io.stdout(JSON.stringify(status, null, 2));
        } else {
          io.stdout(formatStatusReport(status));
        }
        return 0;
      }

      case "config": {
        const sub = positionals[0] ?? "list";
        const profileDir =
          typeof flags.get("profile") === "string"
            ? (flags.get("profile") as string)
            : undefined;
        if (sub === "list") {
          const res = listConfig({ profile: profileDir });
          if (flags.get("json")) {
            io.stdout(JSON.stringify(res, null, 2));
          } else {
            io.stdout(formatConfigList(res));
          }
          return 0;
        }
        if (sub === "get") {
          const key = positionals[1];
          if (!key) {
            io.stderr("Usage: y7nt config get <key> [--profile <dir>] [--json]");
            return 1;
          }
          const res = getConfigValue(key, { profile: profileDir });
          if (flags.get("json")) {
            io.stdout(JSON.stringify(res, null, 2));
          } else {
            io.stdout(String(res.value));
          }
          return 0;
        }
        if (sub === "set") {
          const key = positionals[1];
          const val = positionals[2];
          if (!key || val === undefined) {
            io.stderr("Usage: y7nt config set <key> <value> [--profile <dir>] [--json]");
            return 1;
          }
          const res = setConfigValue(key, val, { profile: profileDir });
          for (const w of res.warnings) {
            io.stderr(w);
          }
          if (flags.get("json")) {
            io.stdout(JSON.stringify(res, null, 2));
          } else {
            io.stdout(
              res.changed
                ? `[set] ${res.key} = ${String(res.value)} (was ${String(res.previousValue)}, saved ${res.configPath})`
                : `[unchanged] ${res.key} = ${String(res.value)} (${res.configPath})`,
            );
          }
          return 0;
        }
        if (sub === "reset") {
          const key = positionals[1];
          const res = resetConfig(key, { profile: profileDir });
          if (flags.get("json")) {
            io.stdout(JSON.stringify(res, null, 2));
          } else {
            io.stdout(
              `[reset] ${res.resetKeys.join(", ")} -> defaults (saved ${res.configPath})`,
            );
          }
          return 0;
        }
        io.stderr(
          `Unknown config subcommand: "${sub}". Expected list, get, set, or reset.`,
        );
        return 1;
      }

      case "logs": {
        const profileDir =
          typeof flags.get("profile") === "string"
            ? (flags.get("profile") as string)
            : undefined;
        const rawLines = flags.get("lines");
        const rawLevel = flags.get("level");
        if (rawLines === true) {
          io.stderr("Missing value for --lines (expected positive integer).");
          return 1;
        }
        if (rawLevel === true) {
          io.stderr("Missing value for --level (expected INFO, WARN, or ERROR).");
          return 1;
        }
        const res = readBootLogs({
          profile: profileDir,
          lines: typeof rawLines === "string" ? Number(rawLines) : undefined,
          level: typeof rawLevel === "string" ? rawLevel : undefined,
        });
        if (flags.get("json")) {
          io.stdout(JSON.stringify(res, null, 2));
        } else {
          io.stdout(formatLogsReport(res));
        }
        return 0;
      }

      case "plugin": {
        const sub = positionals[0] ?? "list";
        const profileDir =
          typeof flags.get("profile") === "string"
            ? (flags.get("profile") as string)
            : undefined;
        if (sub === "list") {
          const res = listPlugins({ profile: profileDir });
          if (flags.get("json")) {
            io.stdout(JSON.stringify(res, null, 2));
          } else {
            io.stdout(formatPluginList(res));
          }
          return 0;
        }
        if (sub === "audit") {
          const res = auditPlugins({ profile: profileDir });
          if (flags.get("json")) {
            io.stdout(JSON.stringify(res, null, 2));
          } else {
            io.stdout(formatPluginAuditReport(res));
          }
          return 0;
        }
        if (sub === "permissions") {
          const id = positionals[1];
          if (!id) {
            io.stderr("Usage: y7nt plugin permissions <id> [--profile <dir>] [--json]");
            return 1;
          }
          const res = getPluginPermissions(id, { profile: profileDir });
          if (flags.get("json")) {
            io.stdout(JSON.stringify(res, null, 2));
          } else {
            io.stdout(formatPluginPermissionsReport(res));
          }
          return 0;
        }
        if (sub === "grant") {
          const id = positionals[1];
          if (!id) {
            io.stderr("Usage: y7nt plugin grant <id> [--all | --perm <p>] [--profile <dir>] [--json]");
            return 1;
          }
          const perm = typeof flags.get("perm") === "string" ? (flags.get("perm") as string) : undefined;
          let res;
          try {
            res = grantPluginPermissions(id, {
              profile: profileDir,
              all: Boolean(flags.get("all")),
              perm,
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (flags.get("json")) {
              io.stdout(JSON.stringify({ ok: false, error: msg }, null, 2));
            } else {
              io.stderr(`Error: ${msg}`);
            }
            return 1;
          }
          if (res.warning) {
            io.stderr(res.warning);
          }
          if (flags.get("json")) {
            io.stdout(JSON.stringify(res, null, 2));
          } else {
            io.stdout(
              `[granted] ${res.id} tier=${res.tier} (+${res.changedPermissions.join(", ") || "none"}) -> ${res.storePath}`,
            );
          }
          return 0;
        }
        if (sub === "revoke") {
          const id = positionals[1];
          if (!id) {
            io.stderr("Usage: y7nt plugin revoke <id> [--all | --perm <p>] [--profile <dir>] [--json]");
            return 1;
          }
          const perm = typeof flags.get("perm") === "string" ? (flags.get("perm") as string) : undefined;
          let res;
          try {
            res = revokePluginPermissions(id, {
              profile: profileDir,
              all: Boolean(flags.get("all")),
              perm,
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (flags.get("json")) {
              io.stdout(JSON.stringify({ ok: false, error: msg }, null, 2));
            } else {
              io.stderr(`Error: ${msg}`);
            }
            return 1;
          }
          if (flags.get("json")) {
            io.stdout(JSON.stringify(res, null, 2));
          } else {
            io.stdout(
              `[revoked] ${res.id} tier=${res.tier} (-${res.changedPermissions.join(", ") || "none"}) -> ${res.storePath}`,
            );
          }
          return 0;
        }
        if (sub === "enable" || sub === "disable") {
          const slug = positionals[1];
          if (!slug) {
            io.stderr(`Usage: y7nt plugin ${sub} <slug> [--profile <dir>] [--json]`);
            return 1;
          }
          const res = setPluginEnabled(slug, sub === "enable", { profile: profileDir });
          if (flags.get("json")) {
            io.stdout(JSON.stringify(res, null, 2));
          } else {
            io.stdout(
              res.changed
                ? `[${res.action}] ${res.slug} (updated ${res.configPath})`
                : `[noop] ${res.slug} is already ${res.action}`,
            );
          }
          return 0;
        }
        if (sub === "install") {
          const srcPath = positionals[1];
          if (!srcPath) {
            io.stderr(
              "Usage: y7nt plugin install <path.zip|manifest.json|dir|official/<id>> [--mirror direct|gh-proxy|ghfast|ghproxy-net|<url>] [--no-auto-fallback-mirror] [--registry <url>] [--profile <dir>] [--json]",
            );
            return 1;
          }
          const res = srcPath.startsWith("official/")
            ? await installOfficialPlugin(srcPath, {
                profile: profileDir,
                mirror:
                  typeof flags.get("mirror") === "string"
                    ? (flags.get("mirror") as string)
                    : undefined,
                autoFallbackMirror: flags.get("auto-fallback-mirror") !== false,
                registry:
                  typeof flags.get("registry") === "string"
                    ? (flags.get("registry") as string)
                    : undefined,
                allowInsecureHttp: Boolean(flags.get("allow-insecure-http")),
              })
            : installPlugin(srcPath, { profile: profileDir });
          if (res.permissionReminder) {
            io.stderr(res.permissionReminder);
          }
          if (res.replacesHint) {
            io.stderr(res.replacesHint);
          }
          if (flags.get("json")) {
            io.stdout(JSON.stringify(res, null, 2));
          } else {
            io.stdout(
              `[${res.replaced ? "updated" : "installed"}] ${res.slug} (${res.name} v${res.version}` +
                (res.source === "official" ? ", official sha256 verified" : "") +
                `) -> ${res.destDir}`,
            );
          }
          return 0;
        }
        if (sub === "update") {
          const targetId = positionals[1];
          const res = await updatePlugins({
            id: flags.get("all") ? undefined : targetId,
            all: Boolean(flags.get("all")) || !targetId,
            profile: profileDir,
            mirror:
              typeof flags.get("mirror") === "string"
                ? (flags.get("mirror") as string)
                : undefined,
            autoFallbackMirror: flags.get("auto-fallback-mirror") !== false,
            registry:
              typeof flags.get("registry") === "string"
                ? (flags.get("registry") as string)
                : undefined,
            allowInsecureHttp: Boolean(flags.get("allow-insecure-http")),
          });
          for (const item of res.items) {
            if (item.escalationWarning) {
              io.stderr(item.escalationWarning);
            }
          }
          if (flags.get("json")) {
            io.stdout(JSON.stringify(res, null, 2));
          } else {
            io.stdout(formatPluginUpdateResult(res));
          }
          return res.ok ? 0 : 1;
        }
        if (sub === "remove") {
          const slug = positionals[1];
          if (!slug) {
            io.stderr(
              "Usage: y7nt plugin remove <slug> [--profile <dir>] [--delete-data] [--immediate] [--json]",
            );
            return 1;
          }
          const res = removePlugin(slug, {
            profile: profileDir,
            deleteData: Boolean(flags.get("delete-data")),
            immediate: Boolean(flags.get("immediate")),
          });
          if (flags.get("json")) {
            io.stdout(JSON.stringify(res, null, 2));
          } else {
            io.stdout(
              res.action === "removed"
                ? `[removed] ${res.slug} (${res.pluginDir})`
                : `[queued] ${res.slug} marked for deletion on next restart (deleteData=${res.deleteData})`,
            );
          }
          return 0;
        }
        if (sub === "reload") {
          const id = positionals[1];
          if (!id) {
            io.stderr(
              "Usage: y7nt plugin reload <id> [--profile <dir>] [--hmr-url <ws://127.0.0.1:...>] [--token <bearer>] [--json]",
            );
            return 1;
          }
          const hmrUrl =
            typeof flags.get("hmr-url") === "string"
              ? (flags.get("hmr-url") as string)
              : undefined;
          const token =
            typeof flags.get("token") === "string"
              ? (flags.get("token") as string)
              : process.env.Y7NT_HMR_TOKEN;
          const res = await reloadPluginCli(id, {
            profile: profileDir,
            hmrUrl,
            token,
          });
          if (flags.get("json")) {
            io.stdout(JSON.stringify(res, null, 2));
          } else {
            const line = formatReloadResult(res);
            if (res.status === "failed") io.stderr(line);
            else io.stdout(line);
          }
          return getReloadExitCode(res);
        }
        io.stderr(
          `Unknown plugin subcommand: "${sub}". Expected list, audit, permissions, grant, revoke, enable, disable, install, update, remove, or reload.`,
        );
        return 1;
      }

      case "dev": {
        const watchDir =
          typeof flags.get("watch") === "string"
            ? (flags.get("watch") as string)
            : flags.get("watch") === true
              ? positionals[0]
              : undefined;
        if (!watchDir) {
          io.stderr(
            "Usage: y7nt dev --watch <pluginDir> [--profile <dir>] [--debounce-ms 250] [--hmr-url <ws://...>] [--token <bearer>]",
          );
          return 1;
        }
        const profileDir =
          typeof flags.get("profile") === "string"
            ? (flags.get("profile") as string)
            : undefined;
        const rawDebounce = flags.get("debounce-ms");
        const debounceMs =
          typeof rawDebounce === "string" && Number.isFinite(Number(rawDebounce))
            ? Number(rawDebounce)
            : DEFAULT_DEBOUNCE_MS;
        const hmrUrl =
          typeof flags.get("hmr-url") === "string"
            ? (flags.get("hmr-url") as string)
            : undefined;
        const token =
          typeof flags.get("token") === "string"
            ? (flags.get("token") as string)
            : process.env.Y7NT_HMR_TOKEN;
        const handle = await watchPluginDev({
          pluginDir: watchDir,
          profile: profileDir,
          debounceMs,
          hmrUrl,
          token,
          onLog: (level, msg) => {
            if (level === "INFO") io.stdout(msg);
            else io.stderr(msg);
          },
        });
        await new Promise<void>((resolveWait) => {
          const stop = () => {
            handle.close();
            resolveWait();
          };
          process.once("SIGINT", stop);
          process.once("SIGTERM", stop);
        });
        return 0;
      }

      case "market": {
        const sub = positionals[0] ?? "list";
        if (sub !== "list") {
          io.stderr(`Unknown market subcommand: "${sub}". Expected list.`);
          return 1;
        }
        const res = await listMarketPlugins({
          source:
            typeof flags.get("source") === "string"
              ? (flags.get("source") as string)
              : undefined,
          mirror:
            typeof flags.get("mirror") === "string"
              ? (flags.get("mirror") as string)
              : undefined,
          autoFallbackMirror: flags.get("auto-fallback-mirror") !== false,
          registry:
            typeof flags.get("registry") === "string"
              ? (flags.get("registry") as string)
              : undefined,
          category:
            typeof flags.get("category") === "string"
              ? (flags.get("category") as string)
              : undefined,
          allowInsecureHttp: Boolean(flags.get("allow-insecure-http")),
        });
        if (flags.get("json")) {
          io.stdout(JSON.stringify(res, null, 2));
        } else {
          io.stdout(formatMarketList(res));
        }
        return 0;
      }

      case "link": {
        const appDir =
          typeof flags.get("app-dir") === "string"
            ? (flags.get("app-dir") as string)
            : positionals[0];
        const entry =
          typeof flags.get("entry") === "string"
            ? (flags.get("entry") as string)
            : positionals[1];
        const profile =
          typeof flags.get("profile") === "string"
            ? (flags.get("profile") as string)
            : undefined;
        const rawMode = flags.get("mode");
        const mode: LinkMode | undefined =
          rawMode === "app-asar" || rawMode === "app-launcher" || rawMode === "auto"
            ? rawMode
            : undefined;
        if (!appDir || !entry) {
          io.stderr("Usage: y7nt link --app-dir <QQNT根目录或resources/app> --entry <entry.js> [--profile <dir>] [--mode auto|app-asar|app-launcher] [--force]");
          return 1;
        }
        const res = linkLauncher(appDir, entry, profile, {
          mode,
          force: Boolean(flags.get("force")),
        });
        io.stdout(
          `[${res.action}] (${res.mode}) ${res.launcherPath} -> ${res.entryPath}` +
            (res.createdBackup && res.backupPath ? ` (backup: ${res.backupPath})` : ""),
        );
        return 0;
      }

      case "unlink": {
        const appDir =
          typeof flags.get("app-dir") === "string"
            ? (flags.get("app-dir") as string)
            : positionals[0];
        const rawMode = flags.get("mode");
        const mode: LinkMode | undefined =
          rawMode === "app-asar" || rawMode === "app-launcher" || rawMode === "auto"
            ? rawMode
            : undefined;
        if (!appDir) {
          io.stderr("Usage: y7nt unlink --app-dir <QQNT根目录或resources/app> [--mode auto|app-asar|app-launcher] [--force]");
          return 1;
        }
        const res = unlinkLauncher(appDir, {
          mode,
          force: Boolean(flags.get("force")),
        });
        io.stdout(`[${res.action}] (${res.mode}) ${res.message}`);
        return 0;
      }

      case "migrate": {
        const from =
          typeof flags.get("from") === "string"
            ? (flags.get("from") as string)
            : positionals[0];
        const to =
          typeof flags.get("to") === "string"
            ? (flags.get("to") as string)
            : undefined;
        if (!from) {
          io.stderr("Usage: y7nt migrate --from <dir> [--to <dir>] [--skip-redirect-pic] [--dry-run]");
          return 1;
        }
        const res = migrateProfile({
          from,
          to,
          skipRedirectPic: Boolean(flags.get("skip-redirect-pic")),
          dryRun: Boolean(flags.get("dry-run")),
        });
        io.stdout(formatMigrateResult(res));
        return 0;
      }

      case "launch": {
        const qqPath =
          typeof flags.get("qq") === "string"
            ? (flags.get("qq") as string)
            : undefined;
        const qqDir =
          typeof flags.get("qq-dir") === "string"
            ? (flags.get("qq-dir") as string)
            : undefined;
        const profileDir =
          typeof flags.get("profile") === "string"
            ? (flags.get("profile") as string)
            : undefined;
        const entryPath =
          typeof flags.get("entry") === "string"
            ? (flags.get("entry") as string)
            : undefined;
        const dryRun = Boolean(flags.get("dry-run"));

        if (flags.get("zero-disk")) {
          const targetQq = qqPath ?? positionals[0];
          if (!targetQq) {
            io.stderr("Usage: y7nt launch --zero-disk --qq <QQ.exe> [--profile <dir>] [--mode gui|headless] [--dry-run] (EXPERIMENTAL)");
            return 1;
          }
          const rawMode = flags.get("mode");
          const mode: LaunchMode = rawMode === "headless" ? "headless" : "gui";
          const res = runZeroDiskLaunch({
            zeroDisk: true,
            qqPath: targetQq,
            profile: profileDir,
            mode,
            entryPath,
            dryRun,
          });
          if (flags.get("json")) {
            io.stdout(JSON.stringify(res, null, 2));
          } else {
            io.stdout(formatLaunchPlan(res.plan, res.pid));
          }
          return 0;
        }

        const res = runSmartLaunch({
          qqDir,
          qqPath,
          profile: profileDir,
          entryPath,
          args: positionals,
          dryRun,
        });
        if (flags.get("json")) {
          io.stdout(JSON.stringify(res, null, 2));
        } else {
          io.stdout(formatSmartLaunchPlan(res.plan, res.pid));
        }
        return 0;
      }

      case "daemon": {
        const sub = positionals[0] ?? "status";
        const profile = typeof flags.get("profile") === "string" ? (flags.get("profile") as string) : undefined;
        const portFlag = flags.get("port");
        const port = typeof portFlag === "string" && Number.isFinite(Number(portFlag)) ? Number(portFlag) : undefined;
        if (sub === "start") {
          const res = await startDaemonCommand({
            profile,
            standalone: flags.get("standalone") !== false,
            foreground: Boolean(flags.get("foreground")),
            port,
            hmr: Boolean(flags.get("hmr")),
          });
          if (flags.get("json")) {
            io.stdout(JSON.stringify(res, null, 2));
          } else if (res.alreadyRunning) {
            io.stdout("Y7NT daemon is already running.");
            io.stdout(formatDaemonStatus(res.status));
          } else {
            io.stdout(formatDaemonStatus(res.status));
          }
          return 0;
        }
        if (sub === "status") {
          const status = await getDaemonStatus({ profile });
          if (flags.get("json")) {
            io.stdout(JSON.stringify(status, null, 2));
          } else {
            io.stdout(formatDaemonStatus(status));
          }
          return status.running ? 0 : 1;
        }
        if (sub === "stop") {
          const res = await stopDaemonCommand({ profile });
          if (flags.get("json")) {
            io.stdout(JSON.stringify(res, null, 2));
          } else {
            io.stdout(res.message);
          }
          return res.stopped ? 0 : 1;
        }
        io.stderr(`Unknown daemon subcommand: "${sub}". Expected start, status, or stop.`);
        return 1;
      }

      default: {
        io.stderr(`Unknown command: "${command}"`);
        io.stdout(getHelpText());
        return 1;
      }
    }
  } catch (err) {
    io.stderr(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

function isMainEntry(): boolean {
  const invoked = process.argv[1];
  if (!invoked) return false;
  // In CommonJS (`dist/index.cjs`), `require.main === module` is exact.
  if (typeof require === "function" && typeof module !== "undefined") {
    return require.main === module;
  }
  // In ESM (`dist/index.mjs`), compare normalized resolved path safely.
  try {
    const resolved = realpathSync(resolve(invoked)).toLowerCase();
    return (
      resolved.endsWith("/dist/index.mjs") ||
      resolved.endsWith("\\dist\\index.mjs") ||
      resolved.endsWith("/dist/index.cjs") ||
      resolved.endsWith("\\dist\\index.cjs")
    );
  } catch {
    return false;
  }
}

if (isMainEntry()) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}

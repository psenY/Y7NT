#!/usr/bin/env node
/**
 * `@y7nt/cli` dispatcher (`y7nt init|doctor|link|unlink|migrate|launch|help`).
 */

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  formatDaemonStatus,
  getDaemonStatus,
  startDaemonCommand,
  stopDaemonCommand,
} from "./daemon";
import { formatDoctorReport, runDoctor } from "./doctor";
import { scaffoldPlugin, type PluginTemplate } from "./init";
import { formatLaunchPlan, runZeroDiskLaunch, type LaunchMode } from "./launch";
import { linkLauncher, unlinkLauncher } from "./link";
import { formatMigrateResult, migrateProfile } from "./migrate";

export {
  scaffoldPlugin,
  sanitizePluginId,
  type InitOptions,
  type InitResult,
  type PluginTemplate,
} from "./init";

export {
  runDoctor,
  formatDoctorReport,
  type DoctorOptions,
  type DoctorReport,
} from "./doctor";

export {
  linkLauncher,
  unlinkLauncher,
  BACKUP_SUFFIX,
  LAUNCHER_MARKER,
  type LinkResult,
  type UnlinkResult,
} from "./link";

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
  formatLaunchPlan,
  type LaunchMode,
  type LaunchOptions,
  type LaunchPlan,
  type LaunchResult,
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

export interface CliIO {
  stdout(line: string): void;
  stderr(line: string): void;
}

const DEFAULT_IO: CliIO = {
  stdout: (line) => console.log(line),
  stderr: (line) => console.error(line),
};

function parseFlags(args: readonly string[]): {
  flags: Map<string, string | boolean>;
  positionals: string[];
} {
  const flags = new Map<string, string | boolean>();
  const positionals: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq > 0) {
        flags.set(arg.slice(2, eq), arg.slice(eq + 1));
      } else {
        const key = arg.slice(2);
        const next = args[i + 1];
        if (
          next !== undefined &&
          !next.startsWith("-") &&
          key !== "bot" &&
          key !== "ui" &&
          key !== "force" &&
          key !== "json" &&
          key !== "help" &&
          key !== "dry-run" &&
          key !== "skip-redirect-pic" &&
          key !== "zero-disk" &&
          key !== "standalone" &&
          key !== "foreground" &&
          key !== "hmr"
        ) {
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
    } else if (arg === "-f") {
      flags.set("force", true);
    }
  }

  return { flags, positionals };
}

function getHelpText(): string {
  return [
    "Y7NT CLI — safe plugin tooling for Electron 40+ hosts",
    "",
    "Usage:",
    "  y7nt init [dir] [--bot | --ui] [--id <id>] [--name <name>] [--force]",
    "  y7nt doctor [--qq-dir <dir>] [--json]",
    "  y7nt link --app-dir <resources/app> --entry <entry.js> [--profile <dir>]",
    "  y7nt unlink --app-dir <resources/app>",
    "  y7nt migrate --from <dir> [--to <dir>] [--skip-redirect-pic] [--dry-run]",
    "  y7nt launch --zero-disk --qq <QQ.exe> [--profile <dir>] [--mode gui|headless] [--dry-run]  (EXPERIMENTAL)",
    "  y7nt daemon start|status|stop [--profile <dir>] [--standalone] [--port <port>] [--foreground] [--json]",
    "  y7nt help",
    "",
    "Notes:",
    "  - `doctor` is strictly read-only.",
    "  - `migrate` never modifies or deletes `--from` (skips .cache/, logs/, ll-perf-probe/perf.log*).",
    "  - `launch --zero-disk` is EXPERIMENTAL: sets child-scoped NODE_OPTIONS only (never modifies global env or app_launcher/index.js).",
    "  - `link`/`unlink` only manage app_launcher/index.js with atomic .bak-y7nt backup.",
    "  - Zero binary patching (QQNT.dll / WINMM.dll are never modified).",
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

  const { flags, positionals } = parseFlags(rest);
  if (flags.get("help")) {
    io.stdout(getHelpText());
    return 0;
  }

  try {
    switch (command) {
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
        const report = runDoctor({ qqDir });

        // Read-only enrichment: security profile, preload bundle size, lazy settings UI.
        const cfgPath = join(report.profile.configs, "y7nt-config.json");
        const rtPath = join(report.profile.configs, "y7nt-runtime.json");
        const bundlePath = join(report.profile.root, ".cache", "y7nt-preload-bundle.js");
        const settingsUiPath = join(report.profile.root, ".cache", "y7nt-settings-ui.js");

        let savedProfile: string | undefined;
        let runtimeMode: string | undefined;
        let runtimeProfile: string | undefined;
        let runtimeBundleBytes: number | undefined;
        let runtimeLazy: boolean | undefined;

        try {
          if (existsSync(cfgPath)) {
            const parsed = JSON.parse(readFileSync(cfgPath, "utf8")) as {
              securityProfile?: unknown;
            };
            if (parsed.securityProfile === "safe" || parsed.securityProfile === "bot") {
              savedProfile = parsed.securityProfile;
            }
          }
        } catch {
          // Ignore unreadable config
        }

        try {
          if (existsSync(rtPath)) {
            const parsed = JSON.parse(readFileSync(rtPath, "utf8")) as {
              securityProfile?: unknown;
              mode?: unknown;
              preloadBundleBytes?: unknown;
              settingsUiLazy?: unknown;
            };
            if (parsed.securityProfile === "safe" || parsed.securityProfile === "bot") {
              runtimeProfile = parsed.securityProfile;
            }
            if (typeof parsed.mode === "string") runtimeMode = parsed.mode;
            if (typeof parsed.preloadBundleBytes === "number") {
              runtimeBundleBytes = parsed.preloadBundleBytes;
            }
            if (typeof parsed.settingsUiLazy === "boolean") {
              runtimeLazy = parsed.settingsUiLazy;
            }
          }
        } catch {
          // Ignore unreadable runtime snapshot
        }

        const securityProfile = runtimeProfile ?? savedProfile ?? "safe";
        let preloadBundleBytes = runtimeBundleBytes;
        try {
          if (existsSync(bundlePath)) {
            preloadBundleBytes = statSync(bundlePath).size;
          }
        } catch {
          // Ignore stat error
        }
        const settingsUiLazy = runtimeLazy ?? existsSync(settingsUiPath);
        let settingsUiBytes: number | undefined;
        try {
          if (existsSync(settingsUiPath)) {
            settingsUiBytes = statSync(settingsUiPath).size;
          }
        } catch {
          // Ignore stat error
        }

        const extraWarnings = [...report.warnings];
        if (securityProfile === "bot" && (runtimeMode ?? "gui") === "gui") {
          extraWarnings.push(
            "Security profile is set to 'bot' on a GUI profile (wrapper.node hook and local HTTP/WS port are active). Switch to 'safe' in Y7NT Settings or y7nt-config.json for lowest risk.",
          );
        }

        const enriched = {
          ...report,
          securityProfile,
          preloadBundleBytes: preloadBundleBytes ?? null,
          settingsUiLazy,
          settingsUiBytes: settingsUiBytes ?? null,
          warnings: extraWarnings,
        };

        if (flags.get("json")) {
          io.stdout(JSON.stringify(enriched, null, 2));
        } else {
          const baseText = formatDoctorReport({ ...report, warnings: [] });
          const lines = [
            baseText,
            `Security Prof: ${securityProfile}${securityProfile === "safe" ? " (zero wrapper.node hook, zero local TCP port)" : " (native hook + local Bearer router enabled)"}`,
            `Preload Size : ${preloadBundleBytes !== undefined ? `${(preloadBundleBytes / 1024).toFixed(1)} KB (${preloadBundleBytes} B)` : "not generated yet"}`,
            `Settings UI  : ${settingsUiLazy ? `lazy (y7nt://internal/settings-ui.js${settingsUiBytes !== undefined ? `, ${(settingsUiBytes / 1024).toFixed(1)} KB` : ""})` : "inline / not generated"}`,
          ];
          if (extraWarnings.length > 0) {
            lines.push("");
            lines.push("Warnings:");
            for (const w of extraWarnings) {
              lines.push(`  - ${w}`);
            }
          }
          io.stdout(lines.join("\n"));
        }
        return report.ok ? 0 : 1;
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
        if (!appDir || !entry) {
          io.stderr("Usage: y7nt link --app-dir <resources/app> --entry <entry.js> [--profile <dir>]");
          return 1;
        }
        const res = linkLauncher(appDir, entry, profile);
        io.stdout(
          `[${res.action}] ${res.launcherPath} -> ${res.entryPath}` +
            (res.createdBackup && res.backupPath ? ` (backup: ${res.backupPath})` : ""),
        );
        return 0;
      }

      case "unlink": {
        const appDir =
          typeof flags.get("app-dir") === "string"
            ? (flags.get("app-dir") as string)
            : positionals[0];
        if (!appDir) {
          io.stderr("Usage: y7nt unlink --app-dir <resources/app>");
          return 1;
        }
        const res = unlinkLauncher(appDir);
        io.stdout(`[${res.action}] ${res.message}`);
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
            : positionals[0];
        if (!flags.get("zero-disk") || !qqPath) {
          io.stderr("Usage: y7nt launch --zero-disk --qq <QQ.exe> [--profile <dir>] [--mode gui|headless] [--dry-run] (EXPERIMENTAL)");
          return 1;
        }
        const rawMode = flags.get("mode");
        const mode: LaunchMode = rawMode === "headless" ? "headless" : "gui";
        const res = runZeroDiskLaunch({
          zeroDisk: true,
          qqPath,
          profile: typeof flags.get("profile") === "string" ? (flags.get("profile") as string) : undefined,
          mode,
          entryPath: typeof flags.get("entry") === "string" ? (flags.get("entry") as string) : undefined,
          dryRun: Boolean(flags.get("dry-run")),
        });
        io.stdout(formatLaunchPlan(res.plan, res.pid));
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

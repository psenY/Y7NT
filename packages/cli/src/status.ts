/**
 * `y7nt status`: unified read-only overview combining QQNT install, launcher
 * link state, active securityProfile, daemon status/instances, router loopback
 * health (token strictly redacted!), and plugin count.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { Y7NT_VERSION } from "@y7nt/core";
import { isPidAlive } from "@y7nt/daemon";
import { getDaemonStatus } from "./daemon";
import { runDoctor, type DoctorReport } from "./doctor";
import { resolveProfileConfigFile } from "./paths";
import { listPlugins } from "./plugin";

export interface RuntimeSnapshotCheck {
  present: boolean;
  path: string;
  source?: "configs" | "data" | "none";
  configPath?: string;
  configSource?: "configs" | "data" | "none";
  pid?: number;
  alive?: boolean;
  stale?: boolean;
  mode?: string;
  securityProfile?: "safe" | "bot";
  updatedAt?: string;
  ageMs?: number;
  preloadBundleBytes?: number | null;
  settingsUiLazy: boolean;
  settingsUiBytes?: number | null;
  routerUrl?: string;
  hasRouterToken: boolean;
  loadedVNextPlugins?: string[];
  kernelGrantsActive?: boolean;
}

export interface RouterProbeResult {
  configured: boolean;
  url?: string;
  port?: number;
  reachable?: boolean;
  statusCode?: number;
  latencyMs?: number;
  hasToken: boolean;
  error?: string;
}

export interface StatusReport {
  y7ntVersion: string;
  profile: DoctorReport["profile"];
  securityProfile: "safe" | "bot";
  qqnt: {
    installed: boolean;
    dir?: string;
    version?: string;
    prevVersion?: string;
    readyVersion?: string;
  };
  launcher: {
    state: string;
    mode: "app-asar" | "app-launcher" | "none";
    summary: string;
    entryPath?: string;
    backupPresent: boolean;
  };
  autoMigrateOnUpdate: boolean;
  persist: {
    enabled: boolean;
    syncScriptPresent: boolean;
    launcherScriptPresent: boolean;
    autostartRegistered: boolean;
    shortcutsManaged: number;
    shortcutsCreated: number;
    lastSyncAt?: string;
  };
  runtime: RuntimeSnapshotCheck;
  daemon: {
    running: boolean;
    pid?: number;
    uptimeMs?: number;
    mode?: string;
    instances: Array<{ instanceId: string; pid: number; mode: string }>;
    reason?: string;
  };
  router: RouterProbeResult;
  plugins: {
    total: number;
    vnext: number;
    v4: number;
    enabled: number;
    disabled: number;
    pendingDelete: number;
    invalid: number;
    elevatedGrants: number;
    kernelGrants: number;
    kernelGrantIds: string[];
  };
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function readRuntimeSnapshot(report: DoctorReport): RuntimeSnapshotCheck {
  const cfgFile = resolveProfileConfigFile(report.profile, "y7nt-config.json");
  const rtFile = resolveProfileConfigFile(report.profile, "y7nt-runtime.json");
  const cfgPath = cfgFile.path;
  const rtPath = rtFile.path;
  const bundlePath = join(report.profile.root, ".cache", "y7nt-preload-bundle.js");
  const settingsUiPath = join(report.profile.root, ".cache", "y7nt-settings-ui.js");

  let savedProfile: "safe" | "bot" | undefined;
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

  let present = false;
  let pid: number | undefined;
  let alive: boolean | undefined;
  let stale: boolean | undefined;
  let mode: string | undefined;
  let runtimeProfile: "safe" | "bot" | undefined;
  let updatedAt: string | undefined;
  let ageMs: number | undefined;
  let runtimeBundleBytes: number | undefined;
  let runtimeLazy: boolean | undefined;
  let routerUrl: string | undefined;
  let hasRouterToken = false;
  let loadedVNextPlugins: string[] | undefined;
  let kernelGrantsActive: boolean | undefined;

  try {
    if (existsSync(rtPath)) {
      present = true;
      const st = statSync(rtPath);
      const parsed = JSON.parse(readFileSync(rtPath, "utf8")) as Record<string, unknown>;
      if (parsed.securityProfile === "safe" || parsed.securityProfile === "bot") {
        runtimeProfile = parsed.securityProfile;
      }
      if (typeof parsed.mode === "string") mode = parsed.mode;
      if (typeof parsed.pid === "number" && Number.isInteger(parsed.pid) && parsed.pid > 0) {
        pid = parsed.pid;
        alive = isPidAlive(pid);
        stale = !alive;
      }
      if (typeof parsed.updatedAt === "string") {
        updatedAt = parsed.updatedAt;
        const ts = Date.parse(updatedAt);
        if (Number.isFinite(ts)) ageMs = Math.max(0, Date.now() - ts);
      } else if (typeof parsed.startedAt === "string") {
        updatedAt = parsed.startedAt;
        const ts = Date.parse(updatedAt);
        if (Number.isFinite(ts)) ageMs = Math.max(0, Date.now() - ts);
      } else {
        ageMs = Math.max(0, Date.now() - st.mtimeMs);
      }
      if (typeof parsed.preloadBundleBytes === "number") {
        runtimeBundleBytes = parsed.preloadBundleBytes;
      }
      if (typeof parsed.settingsUiLazy === "boolean") {
        runtimeLazy = parsed.settingsUiLazy;
      }
      // Support both nested `router: { url, port, token }` (live runtime-state.ts)
      // and legacy flat `routerUrl` / `routerToken` fields.
      const nestedRouter =
        parsed.router && typeof parsed.router === "object" && !Array.isArray(parsed.router)
          ? (parsed.router as Record<string, unknown>)
          : undefined;
      const rawRouterUrl =
        typeof parsed.routerUrl === "string" && parsed.routerUrl.trim()
          ? parsed.routerUrl.trim()
          : typeof nestedRouter?.url === "string" && nestedRouter.url.trim()
            ? nestedRouter.url.trim()
            : undefined;
      if (rawRouterUrl) {
        // Strip any accidental credentials/query params from displayed URL
        try {
          const u = new URL(rawRouterUrl);
          if (LOOPBACK_HOSTS.has(u.hostname.toLowerCase())) {
            routerUrl = `${u.protocol}//${u.host}`;
          }
        } catch {
          // Ignore malformed router URL
        }
      }
      hasRouterToken = Boolean(
        parsed.hasRouterToken === true ||
          (typeof parsed.routerToken === "string" && parsed.routerToken.length > 0) ||
          (typeof nestedRouter?.token === "string" && nestedRouter.token.length > 0),
      );
      if (Array.isArray(parsed.loadedVNextPlugins)) {
        loadedVNextPlugins = parsed.loadedVNextPlugins
          .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          .map((item) => item.trim());
      }
      if (typeof parsed.kernelGrantsActive === "boolean") {
        kernelGrantsActive = parsed.kernelGrantsActive;
      }
    }
  } catch {
    // Ignore unreadable runtime snapshot
  }

  let preloadBundleBytes: number | null = runtimeBundleBytes ?? null;
  try {
    if (existsSync(bundlePath)) preloadBundleBytes = statSync(bundlePath).size;
  } catch {
    // Ignore stat error
  }

  const settingsUiLazy = runtimeLazy ?? existsSync(settingsUiPath);
  let settingsUiBytes: number | null = null;
  try {
    if (existsSync(settingsUiPath)) settingsUiBytes = statSync(settingsUiPath).size;
  } catch {
    // Ignore stat error
  }

  const rtSource: "configs" | "data" | "none" =
    rtFile.source === "configs" || rtFile.source === "data" ? rtFile.source : "none";
  const cfgSource: "configs" | "data" | "none" =
    cfgFile.source === "configs" || cfgFile.source === "data" ? cfgFile.source : "none";

  return {
    present,
    path: rtPath,
    source: rtSource,
    configPath: cfgPath,
    configSource: cfgSource,
    ...(pid !== undefined ? { pid, alive, stale } : {}),
    ...(mode ? { mode } : {}),
    securityProfile: runtimeProfile ?? savedProfile ?? "safe",
    ...(updatedAt ? { updatedAt } : {}),
    ...(ageMs !== undefined ? { ageMs } : {}),
    preloadBundleBytes,
    settingsUiLazy,
    settingsUiBytes,
    ...(routerUrl ? { routerUrl } : {}),
    hasRouterToken,
    ...(loadedVNextPlugins !== undefined ? { loadedVNextPlugins } : {}),
    ...(kernelGrantsActive !== undefined ? { kernelGrantsActive } : {}),
  };
}

export async function probeLoopbackRouter(
  rawUrl: string | undefined,
  hasToken: boolean,
  timeoutMs = 1_000,
): Promise<RouterProbeResult> {
  if (!rawUrl) {
    return { configured: false, hasToken: Boolean(hasToken) };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { configured: false, hasToken: Boolean(hasToken), error: "invalid router url" };
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase()) || parsed.protocol !== "http:") {
    return {
      configured: false,
      hasToken: Boolean(hasToken),
      error: "refusing to probe non-loopback or non-http URL",
    };
  }
  const port = Number(parsed.port || 80);
  const safeOrigin = `${parsed.protocol}//${parsed.host}`;
  const started = Date.now();

  return new Promise<RouterProbeResult>((resolveProbe) => {
    const req = httpRequest(
      {
        hostname: parsed.hostname.replace(/^\[|\]$/g, ""),
        port,
        path: "/",
        method: "GET",
        timeout: timeoutMs,
      },
      (res) => {
        res.resume();
        resolveProbe({
          configured: true,
          url: safeOrigin,
          port,
          reachable: true,
          statusCode: res.statusCode ?? 0,
          latencyMs: Date.now() - started,
          hasToken: Boolean(hasToken),
        });
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error("timeout"));
    });
    req.on("error", (err) => {
      resolveProbe({
        configured: true,
        url: safeOrigin,
        port,
        reachable: false,
        latencyMs: Date.now() - started,
        hasToken: Boolean(hasToken),
        error: err.message,
      });
    });
    req.end();
  });
}

export async function collectStatus(options: {
  profile?: string;
  qqDir?: string;
  env?: Readonly<Record<string, string | undefined>>;
  timeoutMs?: number;
} = {}): Promise<StatusReport> {
  const doctor = runDoctor({
    qqDir: options.qqDir,
    profile: options.profile,
    env: options.env,
  });
  const runtime = readRuntimeSnapshot(doctor);
  const pluginList = listPlugins({ profile: doctor.profile.root, env: options.env });
  const daemonStatus = await getDaemonStatus({
    profile: doctor.profile.root,
    timeoutMs: options.timeoutMs ?? 1_200,
  });

  const routerUrl =
    (daemonStatus.running && daemonStatus.router?.url) || runtime.routerUrl || undefined;
  const hasRouterToken =
    (daemonStatus.running && Boolean(daemonStatus.router)) || runtime.hasRouterToken;
  const router = await probeLoopbackRouter(routerUrl, hasRouterToken, options.timeoutMs ?? 1_000);

  let enabled = 0;
  let disabled = 0;
  let pendingDelete = 0;
  let invalid = 0;
  let vnext = 0;
  let v4 = 0;
  for (const p of pluginList.plugins) {
    if (p.pluginFormat === "vnext") vnext += 1;
    else if (p.pluginFormat === "v4") v4 += 1;
    if (!p.valid) invalid += 1;
    if (p.pendingDelete) pendingDelete += 1;
    else if (p.disabled) disabled += 1;
    else enabled += 1;
  }

  return {
    y7ntVersion: Y7NT_VERSION,
    profile: doctor.profile,
    securityProfile: runtime.securityProfile ?? "safe",
    qqnt: {
      installed: Boolean(doctor.qqInstallDir),
      ...(doctor.qqInstallDir ? { dir: doctor.qqInstallDir } : {}),
      ...(doctor.versionsConfig?.curVersion ? { version: doctor.versionsConfig.curVersion } : {}),
      ...(doctor.versionsConfig?.prevVersion ? { prevVersion: doctor.versionsConfig.prevVersion } : {}),
      ...(doctor.versionsConfig?.readyVersion ? { readyVersion: doctor.versionsConfig.readyVersion } : {}),
    },
    launcher: {
      state: doctor.launcherStatus.state,
      mode: doctor.launcherMode,
      summary: doctor.launcherStatus.summary,
      ...(doctor.launcherStatus.entryPath ? { entryPath: doctor.launcherStatus.entryPath } : {}),
      backupPresent: doctor.backupPresent,
    },
    autoMigrateOnUpdate: doctor.autoMigrateOnUpdate,
    persist: {
      enabled: doctor.persist.enabled,
      syncScriptPresent: doctor.persist.syncScriptPresent,
      launcherScriptPresent: doctor.persist.launcherScriptPresent,
      autostartRegistered: doctor.persist.autostart.registered,
      shortcutsManaged: doctor.persist.shortcuts.managedCount,
      shortcutsCreated: doctor.persist.shortcuts.createdCount,
      ...(doctor.persist.state?.lastSyncAt
        ? { lastSyncAt: doctor.persist.state.lastSyncAt }
        : {}),
    },
    runtime,
    daemon: daemonStatus.running
      ? {
          running: true,
          pid: daemonStatus.pid,
          uptimeMs: daemonStatus.uptimeMs,
          mode: daemonStatus.standalone ? "standalone" : "managed",
          instances: daemonStatus.instances.map((i) => ({
            instanceId: i.instanceId,
            pid: i.pid,
            mode: i.mode,
          })),
        }
      : {
          running: false,
          instances: [],
          reason: "reason" in daemonStatus ? daemonStatus.reason : "inactive",
        },
    router,
    plugins: {
      total: pluginList.plugins.length,
      vnext,
      v4,
      enabled,
      disabled,
      pendingDelete,
      invalid,
      elevatedGrants: pluginList.grants.elevatedGrants,
      kernelGrants: pluginList.grants.kernelGrants,
      kernelGrantIds: pluginList.grants.kernelGrantIds,
    },
  };
}

export function formatStatusReport(status: StatusReport): string {
  const lines = [
    `Y7NT Status (v${status.y7ntVersion})`,
    "=======================",
    `Profile        : ${status.profile.root} (source: ${status.profile.source})`,
    `Security Prof  : ${status.securityProfile}`,
    `QQNT           : ${status.qqnt.installed ? `${status.qqnt.dir}${status.qqnt.version ? ` (v${status.qqnt.version})` : ""}` : "not detected"}`,
    `Launcher       : ${status.launcher.state} — ${status.launcher.summary}`,
    `Launcher Mode  : ${status.launcher.mode}`,
    `Auto Migrate   : ${status.autoMigrateOnUpdate ? "enabled" : "disabled"}`,
    `Persist Guard  : ${status.persist.enabled ? "enabled" : "disabled"} (autostart: ${status.persist.autostartRegistered ? "yes" : "no"}, shortcuts: ${status.persist.shortcutsManaged})`,
    `Runtime State  : ${status.runtime.present ? (status.runtime.stale ? `stale (pid ${status.runtime.pid} not running)` : `present${status.runtime.pid ? ` (pid ${status.runtime.pid})` : ""}`) : "not found"}`,
    `Daemon         : ${status.daemon.running ? `running (pid=${status.daemon.pid}, ${status.daemon.instances.length} instances)` : `stopped (${status.daemon.reason ?? "inactive"})`}`,
    `Router         : ${status.router.configured ? `${status.router.url} (${status.router.reachable ? `reachable HTTP ${status.router.statusCode}` : `unreachable: ${status.router.error ?? "error"}`}, token: ${status.router.hasToken ? "redacted" : "none"})` : "disabled"}`,
    `Plugins        : ${status.plugins.total} total (${status.plugins.enabled} enabled, ${status.plugins.disabled} disabled, ${status.plugins.pendingDelete} pending-delete, ${status.plugins.invalid} invalid | ${status.plugins.vnext} vNext, ${status.plugins.v4} v4)`,
    ...(status.runtime.loadedVNextPlugins !== undefined
      ? [
          `vNext Loaded   : ${status.runtime.loadedVNextPlugins.length > 0 ? status.runtime.loadedVNextPlugins.join(", ") : "(none)"}`,
        ]
      : []),
    ...(status.runtime.kernelGrantsActive !== undefined
      ? [
          `Kernel Active  : ${status.runtime.kernelGrantsActive ? "yes" : "no"}`,
        ]
      : []),
    `Permissions    : ${status.plugins.elevatedGrants} elevated, ${status.plugins.kernelGrants} kernel` +
      (status.plugins.kernelGrantIds.length > 0
        ? ` (${status.plugins.kernelGrantIds.join(", ")})`
        : ""),
  ];
  return lines.join("\n");
}

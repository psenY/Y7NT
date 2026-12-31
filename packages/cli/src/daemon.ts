/**
 * `y7nt daemon start|status|stop` command handlers.
 *
 * Uses `@y7nt/daemon` transport primitives to spawn/inspect/stop the
 * out-of-process Y7NT daemon cleanly. Never prints handshake or Bearer tokens.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DaemonStatus } from "@y7nt/sdk";
import { resolveProfile } from "@y7nt/core";
import {
  DaemonPipeClient,
  createY7NTDaemon,
  isPidAlive,
  readDaemonState,
  removeDaemonState,
  resolveDaemonEndpoint,
} from "@y7nt/daemon";

export type DaemonCommandAction = "start" | "status" | "stop";

export interface DaemonCommandOptions {
  profile?: string;
  standalone?: boolean;
  foreground?: boolean;
  port?: number;
  hmr?: boolean;
  timeoutMs?: number;
}

export interface DaemonStoppedStatus {
  running: false;
  endpoint: string;
  statePath: string;
  staleStateRemoved?: boolean;
  reason: string;
}

export type DaemonStatusOutput = DaemonStatus | DaemonStoppedStatus;

function getDaemonEntryPath(): string {
  if (typeof require === "function") {
    try {
      const cjs = require.resolve("@y7nt/daemon");
      if (existsSync(cjs)) return cjs;
    } catch {
      // Fallback to sibling path resolution
    }
  }
  const baseDir =
    typeof __dirname === "string"
      ? __dirname
      : resolve(process.cwd(), "packages", "cli", "dist");
  const candidates = [
    resolve(baseDir, "../../daemon/dist/index.cjs"),
    resolve(baseDir, "../../daemon/dist/index.mjs"),
    join(process.cwd(), "packages", "daemon", "dist", "index.cjs"),
    join(process.cwd(), "node_modules", "@y7nt", "daemon", "dist", "index.cjs"),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  throw new Error("Could not locate @y7nt/daemon entrypoint (run `npm run build` first)");
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => {
    const t = setTimeout(r, ms);
    t.unref?.();
  });
}

export async function getDaemonStatus(
  options: { profile?: string; timeoutMs?: number } = {},
): Promise<DaemonStatusOutput> {
  const profile = resolveProfile({ overrideRoot: options.profile });
  const endpoint = resolveDaemonEndpoint(profile.root);
  const state = readDaemonState(endpoint.statePath);
  if (!state) {
    return {
      running: false,
      endpoint: endpoint.path,
      statePath: endpoint.statePath,
      reason: "no state file",
    };
  }
  if (!isPidAlive(state.pid)) {
    return {
      running: false,
      endpoint: state.pipePath,
      statePath: endpoint.statePath,
      reason: `stale state (pid ${state.pid} is not running)`,
    };
  }

  let client: DaemonPipeClient | undefined;
  try {
    client = await DaemonPipeClient.connect({
      pipePath: state.pipePath,
      token: state.token,
      role: "client",
      connectTimeoutMs: options.timeoutMs ?? 2_000,
    });
    const status = await client.call<DaemonStatus>(
      "daemon.status",
      undefined,
      { timeoutMs: options.timeoutMs ?? 2_000 },
    );
    return status;
  } catch (err) {
    return {
      running: false,
      endpoint: state.pipePath,
      statePath: endpoint.statePath,
      reason: err instanceof Error ? err.message : String(err),
    };
  } finally {
    client?.close();
  }
}

export function formatDaemonStatus(status: DaemonStatusOutput): string {
  if (!status.running) {
    const stateLine = "statePath" in status ? `  state:    ${status.statePath}\n` : "";
    const detailLine = "reason" in status ? `  detail:   ${status.reason}\n` : "";
    return (
      `Y7NT daemon: stopped\n` +
      `  endpoint: ${status.endpoint}\n` +
      stateLine +
      detailLine
    ).trimEnd();
  }
  const uptimeSec = (status.uptimeMs / 1000).toFixed(1);
  const lines = [
    `Y7NT daemon: running (v${status.version}, pid=${status.pid})`,
    `  uptime:    ${uptimeSec}s`,
    `  endpoint:  ${status.endpoint}`,
    `  mode:      ${status.standalone ? "standalone" : "managed"}`,
    `  router:    ${status.router ? status.router.url : "disabled"}`,
    `  milky:     ${status.milkyLoaded ? "loaded" : "not loaded"}`,
    `  plugins:   ${status.loadedPlugins.length > 0 ? status.loadedPlugins.join(", ") : "(none)"}`,
    `  instances: ${status.instances.length}`,
  ];
  for (const inst of status.instances) {
    lines.push(
      `    - ${inst.instanceId} (pid=${inst.pid}${inst.uin ? `, uin=${inst.uin}` : ""}, mode=${inst.mode})`,
    );
  }
  return lines.join("\n");
}

export async function startDaemonCommand(
  options: DaemonCommandOptions = {},
): Promise<{ started: boolean; alreadyRunning?: boolean; status: DaemonStatusOutput }> {
  const existing = await getDaemonStatus({ profile: options.profile, timeoutMs: 1_500 });
  if (existing.running) {
    return { started: false, alreadyRunning: true, status: existing };
  }

  const profile = resolveProfile({ overrideRoot: options.profile });
  if (options.foreground) {
    const daemon = createY7NTDaemon({
      profileRoot: profile.root,
      standalone: options.standalone ?? true,
      routerPort: options.port ?? 0,
      enableHmr: Boolean(options.hmr),
    });
    const res = await daemon.start();
    const stopOnce = () => {
      void daemon.stop().finally(() => {
        process.exit(0);
      });
    };
    process.once("SIGINT", stopOnce);
    process.once("SIGTERM", stopOnce);
    return { started: true, status: res.status };
  }

  const entryPath = getDaemonEntryPath();
  const args = [entryPath, "--profile", profile.root];
  if (options.standalone !== false) args.push("--standalone");
  if (options.port !== undefined && Number.isFinite(options.port)) {
    args.push("--port", String(Math.trunc(options.port)));
  }
  if (options.hmr) args.push("--hmr");

  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, Y7NT_PROFILE: profile.root },
    windowsHide: true,
  });
  child.unref();

  const deadline = Date.now() + (options.timeoutMs ?? 6_000);
  while (Date.now() < deadline) {
    const status = await getDaemonStatus({ profile: profile.root, timeoutMs: 1_000 });
    if (status.running) {
      return { started: true, status };
    }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for Y7NT daemon to start for profile ${profile.root}`);
}

export async function stopDaemonCommand(
  options: { profile?: string; timeoutMs?: number } = {},
): Promise<{ stopped: boolean; method: "rpc" | "signal" | "stale-cleaned" | "not-running"; message: string }> {
  const profile = resolveProfile({ overrideRoot: options.profile });
  const endpoint = resolveDaemonEndpoint(profile.root);
  const state = readDaemonState(endpoint.statePath);
  if (!state) {
    return {
      stopped: true,
      method: "not-running",
      message: "Daemon is not running (no state file)",
    };
  }

  if (!isPidAlive(state.pid)) {
    removeDaemonState(endpoint.statePath, state.pid);
    return {
      stopped: true,
      method: "stale-cleaned",
      message: `Removed stale daemon state for dead pid ${state.pid}`,
    };
  }

  let rpcSent = false;
  let client: DaemonPipeClient | undefined;
  try {
    client = await DaemonPipeClient.connect({
      pipePath: state.pipePath,
      token: state.token,
      role: "client",
      connectTimeoutMs: 2_000,
    });
    await client.call("daemon.shutdown", undefined, { timeoutMs: 2_000 });
    rpcSent = true;
  } catch {
    // Fall back to PID signal termination below.
  } finally {
    client?.close();
  }

  const deadline = Date.now() + (options.timeoutMs ?? 4_000);
  while (Date.now() < deadline) {
    if (!isPidAlive(state.pid)) {
      removeDaemonState(endpoint.statePath, state.pid);
      return {
        stopped: true,
        method: rpcSent ? "rpc" : "signal",
        message: `Stopped Y7NT daemon (pid=${state.pid})`,
      };
    }
    await sleep(80);
  }

  try {
    process.kill(state.pid, "SIGTERM");
  } catch {
    // Ignore if already exited
  }
  await sleep(250);
  removeDaemonState(endpoint.statePath, state.pid);
  return {
    stopped: !isPidAlive(state.pid),
    method: "signal",
    message: `Sent SIGTERM to Y7NT daemon (pid=${state.pid})`,
  };
}

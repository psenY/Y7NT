/**
 * HotReloadCoordinator: single source of truth for vNext plugin live lifecycle
 * (per-plugin async mutex, monotonic epoch, swapping barrier, per-entry SHA-256
 * diffing, renderer unload ACK handshake, atomic market swap/rollback hooks,
 * live toggle/delete, and cross-platform QQNT relaunch helper).
 *
 * Zero external runtime dependencies, zero `setInterval`, zero `sendSync`.
 */

import { spawn, type SpawnOptions } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  classifyManifestTier,
  type ManifestVNext,
  type PluginPlatform,
} from "@y7nt/sdk";
import {
  getTransitiveDependents,
  validateManifest,
  type DependencyGraphResult,
} from "../runtime/manifest-validator";
import type { PermissionEvaluation } from "../runtime/permission-manager";
import type { PluginState, PluginStatusSnapshot } from "../runtime/plugin-manager";
import { formatErrorDetail, type BootLogLevel } from "./runtime-state";

export type RestartReasonCode =
  | "v4_compat"
  | "preload_changed"
  | "tier2_first_activation"
  | "reload_failed";

export interface PluginEntryHashes {
  main?: string;
  renderer?: string;
  preload?: string;
}

export interface EntryHashDiff {
  mainChanged: boolean;
  rendererChanged: boolean;
  preloadChanged: boolean;
  anyChanged: boolean;
}

export interface HotReloadResult {
  ok: boolean;
  id: string;
  reloaded: boolean;
  mainReloaded?: boolean;
  rendererReloaded?: boolean;
  pendingReapproval?: boolean;
  pendingApproval?: boolean;
  restartRequired: boolean;
  restartReason?: RestartReasonCode;
  epoch?: number;
  durationMs: number;
  restoredDependents?: string[];
  error?: string;
}

export interface RendererManifestEntry {
  pluginId: string;
  url: string;
  epoch: number;
  styleAttr: "data-y7nt-plugin";
  ipcChannels?: { invoke?: string[]; events?: string[] };
  legacyStyleSelectors?: string[];
}

export type RendererLifecycleEvent =
  | {
      action: "load" | "reload";
      pluginId: string;
      url: string;
      epoch: number;
      styleAttr: "data-y7nt-plugin";
      ipcChannels?: { invoke?: string[]; events?: string[] };
      legacyStyleSelectors?: string[];
    }
  | {
      action: "unload";
      pluginId: string;
      epoch: number;
      legacyStyleSelectors?: string[];
    };

export interface RendererAckPayload {
  ok: boolean;
  pluginId: string;
  epoch: number;
  durationMs?: number;
  error?: string;
  windowId?: number;
}

export interface RelaunchOptions {
  platform?: NodeJS.Platform;
  execPath?: string;
  argv?: readonly string[];
  env?: Readonly<Record<string, string | undefined>>;
  pid?: number;
  settleMs?: number;
  appPath?: string;
  appImage?: string;
}

export interface RelaunchCommandSpec {
  command: string;
  args: string[];
  env: Record<string, string>;
  windowsHide: boolean;
  detached: boolean;
}

export interface SwapEntryHint {
  id?: string;
  version?: string;
  source?: string;
}

export interface SwapHooks {
  onBeforeSwap: (stagingDir: string, entry?: SwapEntryHint) => Promise<void>;
  onAfterSwap: (targetDir: string, entry?: SwapEntryHint) => Promise<HotReloadResult>;
  onRollback: (
    targetDir: string,
    entry?: SwapEntryHint,
    error?: unknown,
  ) => Promise<HotReloadResult>;
}

export interface DiscoveredVNextRef {
  manifest: ManifestVNext;
  pluginDir: string;
}

export interface RendererWebContentsLike {
  readonly id?: number;
  isDestroyed(): boolean;
  getURL(): string;
  getTitle?(): string;
  send?(channel: string, payload: unknown): void;
}

export interface RendererWindowLike {
  readonly id: number;
  readonly webContents?: RendererWebContentsLike;
  isDestroyed?(): boolean;
}

export interface PluginManagerBridge {
  discover?(): { discovered: string[] };
  getDependencyGraph?(): DependencyGraphResult;
  getStatus?(pluginId: string): PluginStatusSnapshot | undefined;
  list?(): PluginStatusSnapshot[];
  loadPlugin?(pluginId: string): Promise<void>;
  unloadPlugin?(pluginId: string): Promise<void>;
  enablePlugin?(pluginId: string): Promise<{ enabled: string; restored: string[] }>;
  disablePlugin?(
    pluginId: string,
    options?: { suspendDependents?: boolean },
  ): Promise<{ disabled: string; suspended: string[] }>;
  reloadPlugin?(
    pluginId: string,
    options?: {
      autoReload?: boolean;
      lifecycleReason?: "reload" | "disable" | "uninstall" | "shutdown";
    },
  ): Promise<{
    reloaded: string;
    restoredDependents: string[];
    state: PluginState;
    pendingApproval?: boolean;
  }>;
  restoreSuspendedDependents?(pluginId: string): Promise<string[]>;
  clearPluginRequireCache?(pluginDir: string): number;
  removePlugin?(pluginId: string): boolean;
}

export interface RouterBridge {
  closePluginConnections?(
    pluginId: string,
    opts?: { code?: number; reason?: string },
  ): number;
  removePluginRoutes?(pluginId: string): void;
}

export interface PermissionBridge {
  evaluate(manifest: ManifestVNext): PermissionEvaluation;
  getGrant(pluginId: string): { granted: string[]; grantedVersion: string } | undefined;
  deleteGrant?(pluginId: string): boolean;
  revoke?(pluginId: string, permissions?: readonly string[]): unknown;
  hasKernelGrants?(enabledIds?: Iterable<string>): boolean;
}

export interface DeletePluginOptions {
  deleteSelf?: boolean;
  deleteData?: boolean;
  revokePermissions?: boolean;
}

export interface DeletePluginResult {
  ok: boolean;
  slug: string;
  deleteSelf: boolean;
  deleteData: boolean;
  deletedNow: boolean;
  restartRequired: boolean;
  restartReason?: RestartReasonCode;
  deferred?: boolean;
  error?: string;
}

export interface TogglePluginResult {
  ok: boolean;
  slug: string;
  enabled: boolean;
  restartRequired: boolean;
  restartReason?: RestartReasonCode;
  error?: string;
}

export interface HotReloadCoordinatorOptions {
  profile: {
    root: string;
    plugins: string;
    data: string;
    configs: string;
    cache: string;
  };
  mode: "gui" | "headless";
  hostVersion: string;
  platform: PluginPlatform;
  isSafeMode: () => boolean;
  isKernelActivated: () => boolean;
  vnextById: Map<string, DiscoveredVNextRef>;
  loadedVNextPlugins: string[];
  pendingRestartVNextIds?: Set<string>;
  permissionManager: PermissionBridge;
  plugins?: PluginManagerBridge;
  router?: RouterBridge;
  getWindows?: () => readonly RendererWindowLike[];
  getDisabledSlugs: () => Set<string>;
  setPluginDisabled: (id: string, disabled: boolean, notifyDisable?: boolean) => boolean;
  isEnablePlugins?: () => boolean;
  isV4Plugin?: (id: string) => boolean;
  flushConfigsSync?: () => void;
  persistRuntimeSnapshot?: () => void;
  stopManagedDaemon?: () => Promise<void> | void;
  exitApp?: (code: number) => void;
  spawnFn?: (
    command: string,
    args: readonly string[],
    options: SpawnOptions,
  ) => { unref?: () => void };
  clearSafeAssetCache?: (prefix?: string) => unknown;
  clearLocalProtocolCache?: (prefix?: string) => unknown;
  rendererAckTimeoutMs?: number;
  log?: (level: BootLogLevel, message: string) => void;
  onPluginChanged?: (pluginId: string, event: "loaded" | "unloaded" | "deleted" | "swapped") => void;
  queueDeferredDeletion?: (
    id: string,
    entry: {
      plugin_path: string;
      data_path: string | null;
      delete_self: boolean;
      delete_data: boolean;
      revoke_permissions?: boolean;
    },
  ) => void;
  removeDisabledEntry?: (id: string) => void;
}

const DEFAULT_RENDERER_ACK_TIMEOUT_MS = 2_000;
const DEFAULT_WIN32_SETTLE_MS = 600;
const DEFAULT_POSIX_SETTLE_MS = 300;
const DEFAULT_LOCK_RETRY_ATTEMPTS = 5;
const SAFE_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const UNSAFE_IDS = new Set(["__proto__", "constructor", "prototype"]);
const ALLOWED_HOST_IPC_SCHEMES = new Set([
  "local:",
  "y7nt:",
  "app:",
  "appimg:",
  "application:",
  "qqnt:",
  "file:",
  "devtools:",
  "about:",
]);

const LEGACY_STYLE_SELECTORS: Readonly<Record<string, readonly string[]>> = {
  "y7nt-anti-recall": ["#y7nt-anti-recall-style"],
  "y7nt-devtools": ['style[data-y7nt-devtools-ui="y7nt-devtools:ui"]'],
  "y7nt-essentials": [
    "#y7nt-essentials-markdown-css",
    "#y7nt-essentials-declutter-css",
    "#y7nt-essentials-demo-privacy-css",
  ],
  "y7nt-style-studio": [
    "style[data-y7nt-style]",
    'style[data-y7nt-style-ui="y7nt-style-studio:ui"]',
  ],
};

function isSafeId(id: string): boolean {
  if (!id || typeof id !== "string" || !SAFE_SLUG_RE.test(id)) return false;
  return !UNSAFE_IDS.has(id) && !id.includes("..");
}

function isRetryableFsError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return code === "EPERM" || code === "EBUSY" || code === "EACCES";
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolvePromise) => {
    const t = setTimeout(resolvePromise, ms);
    t.unref?.();
  });
}

export async function renameWithRetry(
  fromPath: string,
  toPath: string,
  attempts = DEFAULT_LOCK_RETRY_ATTEMPTS,
): Promise<void> {
  let lastErr: unknown;
  for (let i = 0; i < Math.max(1, attempts); i++) {
    try {
      await rename(fromPath, toPath);
      return;
    } catch (err) {
      lastErr = err;
      if (!isRetryableFsError(err) || i === attempts - 1) {
        break;
      }
      await sleepMs(60 * (i + 1));
    }
  }
  throw lastErr;
}

export async function rmWithRetry(
  targetPath: string,
  attempts = DEFAULT_LOCK_RETRY_ATTEMPTS,
): Promise<boolean> {
  if (!existsSync(targetPath)) return true;
  for (let i = 0; i < Math.max(1, attempts); i++) {
    try {
      await rm(targetPath, { recursive: true, force: true });
      return true;
    } catch (err) {
      if (!isRetryableFsError(err) || i === attempts - 1) {
        return false;
      }
      await sleepMs(60 * (i + 1));
    }
  }
  return false;
}

export function computeFileSha256(filePath: string): string | undefined {
  try {
    const buf = readFileSync(filePath);
    return createHash("sha256").update(buf).digest("hex");
  } catch {
    return undefined;
  }
}

export function computePluginEntryHashes(
  manifest: ManifestVNext,
  pluginDir: string,
): PluginEntryHashes {
  const out: PluginEntryHashes = {};
  if (manifest.entry.main) {
    out.main = computeFileSha256(resolve(pluginDir, manifest.entry.main)) ?? "missing";
  }
  if (manifest.entry.renderer) {
    out.renderer =
      computeFileSha256(resolve(pluginDir, manifest.entry.renderer)) ?? "missing";
  }
  if (manifest.entry.preload) {
    out.preload =
      computeFileSha256(resolve(pluginDir, manifest.entry.preload)) ?? "missing";
  }
  return out;
}

export function diffEntryHashes(
  prev: PluginEntryHashes | undefined,
  next: PluginEntryHashes,
): EntryHashDiff {
  const mainChanged = (prev?.main ?? undefined) !== (next.main ?? undefined);
  const rendererChanged =
    (prev?.renderer ?? undefined) !== (next.renderer ?? undefined);
  const preloadChanged =
    (prev?.preload ?? undefined) !== (next.preload ?? undefined);
  return {
    mainChanged,
    rendererChanged,
    preloadChanged,
    anyChanged: mainChanged || rendererChanged || preloadChanged,
  };
}

export function buildRendererUrl(
  pluginId: string,
  relEntry: string,
  epoch: number,
): string {
  const normalized = relEntry
    .replace(/\\/g, "/")
    .replace(/^(\.\/)+/, "")
    .replace(/^\/+/, "");
  const encodedPath = normalized
    .split("/")
    .filter((seg) => seg.length > 0 && seg !== ".")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `y7nt://plugins/${encodeURIComponent(pluginId)}/${encodedPath}?hmr=${epoch}`;
}

/**
 * Lightweight host-IPC sender guard: rejects untrusted remote `http://` / `https://`
 * (and `data:` / `blob:` / `javascript:` / `ws:` / `wss:`) frames while permitting
 * local host & QQNT renderer schemes (`local:`, `y7nt:`, `app:`, `appimg:`,
 * `application:`, `qqnt:`, `file:`, `devtools:`, `about:`) and headless/unit-test
 * calls without `senderFrame`.
 */
export function isHostIpcSenderAllowed(event: unknown): boolean {
  if (!event || typeof event !== "object") return true;
  const senderFrame = (event as { senderFrame?: { url?: unknown } | null }).senderFrame;
  if (!senderFrame || typeof senderFrame.url !== "string" || senderFrame.url.length === 0) {
    return true;
  }
  try {
    const parsed = new URL(senderFrame.url);
    return ALLOWED_HOST_IPC_SCHEMES.has(parsed.protocol);
  } catch {
    return false;
  }
}

function stripMojoChannelArgs(argv: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--mojo-platform-channel-handle") {
      i += 1;
      continue;
    }
    if (arg.startsWith("--mojo-platform-channel-handle=")) {
      continue;
    }
    out.push(arg);
  }
  return out;
}

function detectMacAppBundle(execPath: string): string | undefined {
  const marker = ".app/Contents/MacOS/";
  const idx = execPath.indexOf(marker);
  if (idx >= 0) {
    return execPath.slice(0, idx + 4);
  }
  return undefined;
}

/**
 * Builds a detached, zero-injection cross-platform relaunch command spec that
 * waits for the current QQNT main PID to exit (+ settle delay for child-process
 * locks), strips stale `--mojo-platform-channel-handle` switches, preserves
 * `Y7NT_PROFILE` / `Y7NT_*` env vars, and prioritizes `APPIMAGE` on Linux.
 */
export function buildRelaunchCommand(
  options: RelaunchOptions = {},
): RelaunchCommandSpec {
  const platform = options.platform ?? process.platform;
  const rawExecPath = options.execPath ?? process.execPath;
  const rawArgv = options.argv ?? process.argv.slice(1);
  const srcEnv = options.env ?? process.env;
  const pid = options.pid ?? process.pid;
  const settleMs =
    options.settleMs ??
    (platform === "win32" ? DEFAULT_WIN32_SETTLE_MS : DEFAULT_POSIX_SETTLE_MS);

  const cleanedArgs = stripMojoChannelArgs(rawArgv);
  const preservedEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(srcEnv)) {
    if (typeof v === "string") {
      preservedEnv[k] = v;
    }
  }
  if (typeof srcEnv.Y7NT_PROFILE === "string" && srcEnv.Y7NT_PROFILE.length > 0) {
    preservedEnv.Y7NT_PROFILE = srcEnv.Y7NT_PROFILE;
  }

  const effectiveExec =
    platform === "linux" &&
    ((options.appImage && options.appImage.length > 0) ||
      (srcEnv.APPIMAGE && srcEnv.APPIMAGE.length > 0))
      ? (options.appImage && options.appImage.length > 0
          ? options.appImage
          : srcEnv.APPIMAGE!)
      : rawExecPath;

  preservedEnv.Y7NT_RELAUNCH_PID = String(pid);
  preservedEnv.Y7NT_RELAUNCH_SETTLE_MS = String(Math.max(0, Math.trunc(settleMs)));
  preservedEnv.Y7NT_RELAUNCH_EXE = effectiveExec;
  preservedEnv.Y7NT_RELAUNCH_ARGS_JSON = JSON.stringify(cleanedArgs);

  if (platform === "win32") {
    const psScript = [
      "$targetPid = [int]$env:Y7NT_RELAUNCH_PID",
      "$settle = [int]$env:Y7NT_RELAUNCH_SETTLE_MS",
      "$exe = $env:Y7NT_RELAUNCH_EXE",
      "$rawArgs = $env:Y7NT_RELAUNCH_ARGS_JSON",
      "$deadline = [DateTime]::UtcNow.AddSeconds(15)",
      "while ([DateTime]::UtcNow -lt $deadline) {",
      "  if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }",
      "  Start-Sleep -Milliseconds 100",
      "}",
      "if ($settle -gt 0) { Start-Sleep -Milliseconds $settle }",
      "$parsedArgs = @()",
      "if ($rawArgs) { $tmp = ConvertFrom-Json $rawArgs; if ($tmp -is [System.Array]) { $parsedArgs = [string[]]$tmp } elseif ($null -ne $tmp) { $parsedArgs = @([string]$tmp) } }",
      "$quotedArgs = @($parsedArgs | ForEach-Object { $s = [string]$_; if ($s.Length -eq 0) { '\"\"' } elseif ($s -notmatch '[\\s\"]') { $s } else { '\"' + (($s -replace '(\\\\*)\"', '$1$1\\\"') -replace '(\\\\+)$', '$1$1') + '\"' } })",
      "if ($quotedArgs.Count -gt 0) { Start-Process -FilePath $exe -ArgumentList ($quotedArgs -join ' ') } else { Start-Process -FilePath $exe }",
    ].join("; ");
    return {
      command: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-Command",
        psScript,
      ],
      env: preservedEnv,
      windowsHide: true,
      detached: true,
    };
  }

  const settleSec = (Math.max(0, settleMs) / 1000).toFixed(3);
  if (platform === "darwin") {
    const macApp = options.appPath ?? detectMacAppBundle(rawExecPath);
    if (macApp) {
      preservedEnv.Y7NT_RELAUNCH_APP = macApp;
      const shArgs =
        cleanedArgs.length > 0
          ? ["-a", macApp, "--args", ...cleanedArgs]
          : ["-a", macApp];
      return {
        command: "/bin/sh",
        args: [
          "-c",
          'p="$1"; shift; i=0; while [ "$i" -lt 150 ] && kill -0 "$p" 2>/dev/null; do sleep 0.1; i=$((i+1)); done; sleep "$1"; shift; exec open "$@"',
          "_",
          String(pid),
          settleSec,
          ...shArgs,
        ],
        env: preservedEnv,
        windowsHide: true,
        detached: true,
      };
    }
  }

  return {
    command: "/bin/sh",
    args: [
      "-c",
      'p="$1"; s="$2"; exe="$3"; shift 3; i=0; while [ "$i" -lt 150 ] && kill -0 "$p" 2>/dev/null; do sleep 0.1; i=$((i+1)); done; sleep "$s"; exec "$exe" "$@"',
      "_",
      String(pid),
      settleSec,
      effectiveExec,
      ...cleanedArgs,
    ],
    env: preservedEnv,
    windowsHide: true,
    detached: true,
  };
}

function readManifestFromDir(
  pluginDir: string,
  ctx: {
    hostVersion: string;
    mode: "gui" | "headless";
    platform: PluginPlatform;
  },
): { ok: true; manifest: ManifestVNext } | { ok: false; error: string } {
  const manifestPath = join(pluginDir, "manifest.json");
  if (!existsSync(manifestPath)) {
    return { ok: false, error: `manifest.json not found in ${pluginDir}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
  } catch (err) {
    return {
      ok: false,
      error: `Invalid manifest.json: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const validation = validateManifest(parsed, {
    hostVersion: ctx.hostVersion,
    nodeVersion: process.versions.node,
    electronVersion: process.versions.electron,
    mode: ctx.mode,
    platform: ctx.platform,
  });
  if (!validation.valid || !validation.manifest) {
    return {
      ok: false,
      error: validation.errors.map((e) => `${e.field}: ${e.message}`).join("; "),
    };
  }
  return { ok: true, manifest: validation.manifest };
}

function extractIpcChannels(
  manifest: ManifestVNext,
): { invoke?: string[]; events?: string[] } | undefined {
  const raw = (manifest as { ipcChannels?: { invoke?: string[]; events?: string[] } })
    .ipcChannels;
  if (!raw || typeof raw !== "object") return undefined;
  const invoke = Array.isArray(raw.invoke) ? [...raw.invoke] : undefined;
  const events = Array.isArray(raw.events) ? [...raw.events] : undefined;
  if (!invoke && !events) return undefined;
  return { ...(invoke ? { invoke } : {}), ...(events ? { events } : {}) };
}

interface PendingAckWaiter {
  expectedCount: number;
  receivedWindows: Set<number>;
  receivedCount: number;
  resolve: () => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingSwapContext {
  pluginId: string;
  oldManifest?: ManifestVNext;
  oldPluginDir?: string;
  prevHashes?: PluginEntryHashes;
  stagedHashes?: PluginEntryHashes;
  hadRenderer: boolean;
  wasActive: boolean;
  rendererUnloaded: boolean;
  suspendedDependents: string[];
  startedAt: number;
}

export class HotReloadCoordinator {
  private readonly options: HotReloadCoordinatorOptions;
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly swapping = new Set<string>();
  private readonly entryHashes = new Map<string, PluginEntryHashes>();
  private readonly rendererEntries = new Map<string, RendererManifestEntry>();
  private readonly pendingSwaps = new Map<string, PendingSwapContext>();
  private readonly ackWaiters = new Map<string, PendingAckWaiter>();
  private epochCounter = 0;
  private relaunchInFlight = false;

  constructor(options: HotReloadCoordinatorOptions) {
    this.options = options;
  }

  get epoch(): number {
    return this.epochCounter;
  }

  private nextEpoch(): number {
    this.epochCounter += 1;
    return this.epochCounter;
  }

  private log(level: BootLogLevel, message: string): void {
    this.options.log?.(level, `[hot-reload] ${message}`);
  }

  /**
   * Serializes all lifecycle mutations for a single plugin ID.
   */
  withPluginLock<T>(pluginId: string, fn: () => Promise<T>): Promise<T> {
    const prior = this.locks.get(pluginId) ?? Promise.resolve();
    const run = prior.then(fn, fn);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.locks.set(pluginId, tail);
    void tail.finally(() => {
      if (this.locks.get(pluginId) === tail) {
        this.locks.delete(pluginId);
      }
    });
    return run;
  }

  isSwapping(pluginId: string): boolean {
    return this.swapping.has(pluginId);
  }

  getSwappingIds(): string[] {
    return [...this.swapping];
  }

  resolveVNextPluginDir(pluginId: string): string | undefined {
    if (!isSafeId(pluginId)) return undefined;
    return this.options.vnextById.get(pluginId)?.pluginDir;
  }

  recordInitialHashes(pluginId: string, manifest: ManifestVNext, pluginDir: string): void {
    this.entryHashes.set(pluginId, computePluginEntryHashes(manifest, pluginDir));
  }

  getEntryHashes(pluginId: string): PluginEntryHashes | undefined {
    const h = this.entryHashes.get(pluginId);
    return h ? { ...h } : undefined;
  }

  registerInitialRenderer(
    pluginId: string,
    manifest: ManifestVNext,
    pluginDir: string,
  ): RendererManifestEntry | undefined {
    if (!manifest.entry.renderer) return undefined;
    const ep = this.nextEpoch();
    const entry: RendererManifestEntry = {
      pluginId,
      url: buildRendererUrl(pluginId, manifest.entry.renderer, ep),
      epoch: ep,
      styleAttr: "data-y7nt-plugin",
      ...(extractIpcChannels(manifest)
        ? { ipcChannels: extractIpcChannels(manifest) }
        : {}),
      ...(LEGACY_STYLE_SELECTORS[pluginId]
        ? { legacyStyleSelectors: [...LEGACY_STYLE_SELECTORS[pluginId]!] }
        : {}),
    };
    this.rendererEntries.set(pluginId, entry);
    this.entryHashes.set(pluginId, computePluginEntryHashes(manifest, pluginDir));
    return entry;
  }

  /**
   * Authoritative active renderer manifest for newly created windows.
   * Always omits plugins currently inside the `swapping` barrier.
   */
  getRendererManifest(): RendererManifestEntry[] {
    const out: RendererManifestEntry[] = [];
    for (const [pluginId, entry] of this.rendererEntries) {
      if (this.swapping.has(pluginId)) continue;
      out.push({
        ...entry,
        ...(entry.ipcChannels
          ? {
              ipcChannels: {
                ...(entry.ipcChannels.invoke
                  ? { invoke: [...entry.ipcChannels.invoke] }
                  : {}),
                ...(entry.ipcChannels.events
                  ? { events: [...entry.ipcChannels.events] }
                  : {}),
              },
            }
          : {}),
        ...(entry.legacyStyleSelectors
          ? { legacyStyleSelectors: [...entry.legacyStyleSelectors] }
          : {}),
      });
    }
    return out;
  }

  handleRendererAck(payload: unknown): { ok: boolean } {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return { ok: false };
    }
    const rec = payload as Partial<RendererAckPayload>;
    if (typeof rec.pluginId !== "string" || typeof rec.epoch !== "number") {
      return { ok: false };
    }
    const key = `${rec.pluginId}:${rec.epoch}`;
    const waiter = this.ackWaiters.get(key);
    if (!waiter) return { ok: true };

    if (typeof rec.windowId === "number") {
      if (!waiter.receivedWindows.has(rec.windowId)) {
        waiter.receivedWindows.add(rec.windowId);
        waiter.receivedCount += 1;
      }
    } else {
      waiter.receivedCount += 1;
    }

    if (rec.ok === false && rec.error) {
      this.log(
        "WARN",
        `Renderer ACK error for "${rec.pluginId}" (epoch=${rec.epoch}): ${rec.error}`,
      );
    }

    if (waiter.receivedCount >= waiter.expectedCount) {
      clearTimeout(waiter.timer);
      this.ackWaiters.delete(key);
      waiter.resolve();
    }
    return { ok: true };
  }

  private getEligibleRendererWindows(): RendererWindowLike[] {
    const all = this.options.getWindows?.() ?? [];
    const eligible: RendererWindowLike[] = [];
    for (const win of all) {
      if (!win || win.isDestroyed?.()) continue;
      const wc = win.webContents;
      if (!wc || typeof wc.send !== "function") continue;
      try {
        if (wc.isDestroyed()) continue;
        const url = wc.getURL?.() ?? "";
        if (url.startsWith("devtools://")) continue;
      } catch {
        continue;
      }
      eligible.push(win);
    }
    return eligible;
  }

  private async broadcastRendererEvent(
    event: RendererLifecycleEvent,
    awaitAck: boolean,
  ): Promise<void> {
    const windows = this.getEligibleRendererWindows();
    if (windows.length === 0) return;

    const timeoutMs =
      this.options.rendererAckTimeoutMs ?? DEFAULT_RENDERER_ACK_TIMEOUT_MS;
    let ackPromise: Promise<void> | undefined;

    if (awaitAck && timeoutMs > 0) {
      const key = `${event.pluginId}:${event.epoch}`;
      ackPromise = new Promise<void>((resolvePromise) => {
        const timer = setTimeout(() => {
          this.ackWaiters.delete(key);
          this.log(
            "WARN",
            `Timed out waiting for renderer ACK for "${event.pluginId}" (${event.action}, epoch=${event.epoch}) after ${timeoutMs}ms`,
          );
          resolvePromise();
        }, timeoutMs);
        timer.unref?.();
        this.ackWaiters.set(key, {
          expectedCount: windows.length,
          receivedWindows: new Set<number>(),
          receivedCount: 0,
          resolve: resolvePromise,
          timer,
        });
      });
    }

    for (const win of windows) {
      try {
        win.webContents?.send?.("y7nt:vnext:renderer-lifecycle", event);
      } catch {
        // Window may have been destroyed mid-broadcast
      }
    }

    if (ackPromise) {
      await ackPromise;
    }
  }

  private evictProtocolCaches(pluginDir?: string): void {
    try {
      this.options.clearSafeAssetCache?.(pluginDir);
    } catch {
      // Non-fatal cache eviction failure
    }
    try {
      this.options.clearLocalProtocolCache?.(pluginDir);
    } catch {
      // Non-fatal cache eviction failure
    }
  }

  private markLoadedVNext(pluginId: string, loaded: boolean): void {
    const list = this.options.loadedVNextPlugins;
    const idx = list.indexOf(pluginId);
    if (loaded && idx < 0) {
      list.push(pluginId);
    } else if (!loaded && idx >= 0) {
      list.splice(idx, 1);
    }
  }

  private hasKernelPermission(manifest: ManifestVNext): boolean {
    return classifyManifestTier(manifest) === "kernel";
  }

  private computeActiveDependentsReverse(pluginId: string): string[] {
    const plugins = this.options.plugins;
    if (!plugins?.getDependencyGraph || !plugins.getStatus) return [];
    const graph = plugins.getDependencyGraph();
    const depSet = new Set(getTransitiveDependents(pluginId, graph.dependents));
    return graph.order
      .map((m) => m.id)
      .filter((id) => depSet.has(id) && plugins.getStatus!(id)?.state === "active")
      .reverse();
  }

  private async deactivatePluginAndDeps(
    pluginId: string,
    pluginDir: string | undefined,
    reason: "reload" | "disable" | "uninstall",
  ): Promise<string[]> {
    const plugins = this.options.plugins;
    const suspendedReverse = this.computeActiveDependentsReverse(pluginId);

    for (const depId of suspendedReverse) {
      try {
        await plugins?.disablePlugin?.(depId, { suspendDependents: false });
        // Mark disabled=false so restoreSuspendedDependents can re-enable later
        this.markLoadedVNext(depId, false);
      } catch (err) {
        this.log(
          "WARN",
          `Failed suspending dependent "${depId}" of "${pluginId}": ${formatErrorDetail(err)}`,
        );
      }
    }

    const status = plugins?.getStatus?.(pluginId);
    if (status?.state === "active") {
      try {
        if (reason === "disable" && plugins?.disablePlugin) {
          await plugins.disablePlugin(pluginId, { suspendDependents: false });
        } else if (plugins?.unloadPlugin) {
          await plugins.unloadPlugin(pluginId);
        } else if (plugins?.disablePlugin) {
          await plugins.disablePlugin(pluginId, { suspendDependents: false });
        }
      } catch (err) {
        this.log(
          "WARN",
          `Failed deactivating plugin "${pluginId}" (${reason}): ${formatErrorDetail(err)}`,
        );
      }
    }

    try {
      this.options.router?.closePluginConnections?.(pluginId, {
        code: reason === "reload" ? 1012 : 1001,
        reason: reason === "reload" ? "plugin reload" : "plugin deactivated",
      });
    } catch {
      // Non-fatal WS/SSE close error
    }

    if (pluginDir) {
      try {
        plugins?.clearPluginRequireCache?.(pluginDir);
      } catch {
        // Non-fatal require cache clear error
      }
    }

    this.markLoadedVNext(pluginId, false);
    return [...suspendedReverse].reverse();
  }

  private async restoreDependents(
    pluginId: string,
    dependentIds: readonly string[],
  ): Promise<string[]> {
    const plugins = this.options.plugins;
    if (!plugins) return [];
    const restored: string[] = [];
    if (dependentIds.length === 0) {
      if (plugins.restoreSuspendedDependents) {
        try {
          const auto = await plugins.restoreSuspendedDependents(pluginId);
          for (const id of auto) {
            this.markLoadedVNext(id, true);
            restored.push(id);
          }
        } catch (err) {
          this.log(
            "WARN",
            `Failed restoring dependents for "${pluginId}": ${formatErrorDetail(err)}`,
          );
        }
      }
      return restored;
    }

    for (const depId of dependentIds) {
      try {
        if (plugins.enablePlugin) {
          await plugins.enablePlugin(depId);
        } else if (plugins.loadPlugin) {
          await plugins.loadPlugin(depId);
        }
        const st = plugins.getStatus?.(depId);
        if (!st || st.state === "active") {
          this.markLoadedVNext(depId, true);
          restored.push(depId);
        }
      } catch (err) {
        this.log(
          "WARN",
          `Failed restoring dependent "${depId}" for "${pluginId}": ${formatErrorDetail(err)}`,
        );
      }
    }
    return restored;
  }

  /**
   * Builds atomic swap hooks for `@y7nt/plugin-market` installer (`onBeforeSwap`,
   * `onAfterSwap`, `onRollback`).
   */
  createSwapHooks(pluginId: string): SwapHooks {
    return {
      onBeforeSwap: async (stagingDir: string) => {
        const startedAt = Date.now();
        this.swapping.add(pluginId);
        const oldEntry = this.options.vnextById.get(pluginId);
        const prevHashes =
          this.entryHashes.get(pluginId) ??
          (oldEntry
            ? computePluginEntryHashes(oldEntry.manifest, oldEntry.pluginDir)
            : undefined);
        const stagedParsed = readManifestFromDir(stagingDir, {
          hostVersion: this.options.hostVersion,
          mode: this.options.mode,
          platform: this.options.platform,
        });
        const stagedHashes = stagedParsed.ok
          ? computePluginEntryHashes(stagedParsed.manifest, stagingDir)
          : undefined;
        const diff = stagedHashes
          ? diffEntryHashes(prevHashes, stagedHashes)
          : { mainChanged: true, rendererChanged: true, preloadChanged: false, anyChanged: true };
        const hadRenderer = this.rendererEntries.has(pluginId);
        const wasActive =
          this.options.plugins?.getStatus?.(pluginId)?.state === "active" ||
          this.options.loadedVNextPlugins.includes(pluginId);

        let rendererUnloaded = false;
        if (hadRenderer && (diff.rendererChanged || !stagedHashes)) {
          const ep = this.nextEpoch();
          await this.broadcastRendererEvent(
            {
              action: "unload",
              pluginId,
              epoch: ep,
              ...(LEGACY_STYLE_SELECTORS[pluginId]
                ? { legacyStyleSelectors: [...LEGACY_STYLE_SELECTORS[pluginId]!] }
                : {}),
            },
            true,
          );
          rendererUnloaded = true;
        }

        const suspendedDependents = await this.deactivatePluginAndDeps(
          pluginId,
          oldEntry?.pluginDir,
          "reload",
        );

        this.pendingSwaps.set(pluginId, {
          pluginId,
          oldManifest: oldEntry?.manifest,
          oldPluginDir: oldEntry?.pluginDir,
          prevHashes,
          stagedHashes,
          hadRenderer,
          wasActive,
          rendererUnloaded,
          suspendedDependents,
          startedAt,
        });
      },

      onAfterSwap: async (targetDir: string): Promise<HotReloadResult> => {
        const swapCtx = this.pendingSwaps.get(pluginId);
        const startedAt = swapCtx?.startedAt ?? Date.now();
        try {
          this.evictProtocolCaches(swapCtx?.oldPluginDir);
          this.evictProtocolCaches(targetDir);

          const parsed = readManifestFromDir(targetDir, {
            hostVersion: this.options.hostVersion,
            mode: this.options.mode,
            platform: this.options.platform,
          });
          if (!parsed.ok) {
            return {
              ok: false,
              id: pluginId,
              reloaded: false,
              restartRequired: true,
              restartReason: "reload_failed",
              durationMs: Date.now() - startedAt,
              error: parsed.error,
            };
          }
          const manifest = parsed.manifest;
          if (manifest.id !== pluginId) {
            return {
              ok: false,
              id: pluginId,
              reloaded: false,
              restartRequired: true,
              restartReason: "reload_failed",
              durationMs: Date.now() - startedAt,
              error: `Manifest id mismatch: expected "${pluginId}", got "${manifest.id}"`,
            };
          }

          this.options.vnextById.set(pluginId, { manifest, pluginDir: targetDir });
          const nextHashes = computePluginEntryHashes(manifest, targetDir);
          const diff = diffEntryHashes(swapCtx?.prevHashes, nextHashes);
          this.entryHashes.set(pluginId, nextHashes);

          // Evaluate permissions UPFRONT before activating any new code.
          const evalRes = this.options.permissionManager.evaluate(manifest);
          if (evalRes.status !== "approved") {
            this.options.pendingRestartVNextIds?.delete(pluginId);
            this.rendererEntries.delete(pluginId);
            this.options.plugins?.discover?.();
            this.options.persistRuntimeSnapshot?.();
            this.log(
              "INFO",
              `Plugin "${pluginId}" requires permission approval (${evalRes.status}); keeping unloaded`,
            );
            return {
              ok: true,
              id: pluginId,
              reloaded: false,
              pendingReapproval: evalRes.status === "pending-reapproval",
              pendingApproval: evalRes.status === "pending-approval",
              restartRequired: false,
              durationMs: Date.now() - startedAt,
            };
          }

          // Preload added or hash changed requires restart; removing preload hot-reloads live.
          if (diff.preloadChanged && nextHashes.preload !== undefined) {
            this.options.pendingRestartVNextIds?.add(pluginId);
            this.options.persistRuntimeSnapshot?.();
            return {
              ok: true,
              id: pluginId,
              reloaded: false,
              restartRequired: true,
              restartReason: "preload_changed",
              durationMs: Date.now() - startedAt,
            };
          }

          // Tier 2 first activation in safe mode requires 1 restart.
          if (
            this.hasKernelPermission(manifest) &&
            !this.options.isKernelActivated()
          ) {
            this.options.pendingRestartVNextIds?.add(pluginId);
            this.options.persistRuntimeSnapshot?.();
            return {
              ok: true,
              id: pluginId,
              reloaded: false,
              restartRequired: true,
              restartReason: "tier2_first_activation",
              durationMs: Date.now() - startedAt,
            };
          }

          const enablePlugins = this.options.isEnablePlugins?.() ?? true;
          const isDisabled = this.options.getDisabledSlugs().has(pluginId);
          let mainReloaded = false;
          let rendererReloaded = false;
          let activeEpoch: number | undefined;
          let restoredDependents: string[] = [];

          if (enablePlugins && !isDisabled) {
            if (this.options.plugins?.discover) {
              this.options.plugins.discover();
            }
            if (manifest.entry.main && this.options.plugins?.loadPlugin) {
              await this.options.plugins.loadPlugin(pluginId);
              const snap = this.options.plugins.getStatus?.(pluginId);
              if (!snap || snap.state === "active") {
                this.markLoadedVNext(pluginId, true);
                mainReloaded = true;
              } else {
                throw new Error(
                  snap.error ?? `Plugin "${pluginId}" ended in state "${snap.state}"`,
                );
              }
            }

            // Renderer handling: main-only change skips renderer teardown/reload completely.
            if (manifest.entry.renderer) {
              const needsRendererLoad =
                diff.rendererChanged || !swapCtx?.hadRenderer || swapCtx.rendererUnloaded;
              if (needsRendererLoad) {
                const ep = this.nextEpoch();
                activeEpoch = ep;
                const rEntry: RendererManifestEntry = {
                  pluginId,
                  url: buildRendererUrl(pluginId, manifest.entry.renderer, ep),
                  epoch: ep,
                  styleAttr: "data-y7nt-plugin",
                  ...(extractIpcChannels(manifest)
                    ? { ipcChannels: extractIpcChannels(manifest) }
                    : {}),
                  ...(LEGACY_STYLE_SELECTORS[pluginId]
                    ? { legacyStyleSelectors: [...LEGACY_STYLE_SELECTORS[pluginId]!] }
                    : {}),
                };
                this.rendererEntries.set(pluginId, rEntry);
                await this.broadcastRendererEvent(
                  {
                    action: swapCtx?.hadRenderer ? "reload" : "load",
                    pluginId,
                    url: rEntry.url,
                    epoch: ep,
                    styleAttr: "data-y7nt-plugin",
                    ...(rEntry.ipcChannels ? { ipcChannels: rEntry.ipcChannels } : {}),
                    ...(rEntry.legacyStyleSelectors
                      ? { legacyStyleSelectors: rEntry.legacyStyleSelectors }
                      : {}),
                  },
                  true,
                );
                rendererReloaded = true;
              }
            } else {
              this.rendererEntries.delete(pluginId);
            }

            restoredDependents = await this.restoreDependents(
              pluginId,
              swapCtx?.suspendedDependents ?? [],
            );
          }

          this.options.pendingRestartVNextIds?.delete(pluginId);
          this.options.onPluginChanged?.(pluginId, "swapped");
          this.options.persistRuntimeSnapshot?.();
          return {
            ok: true,
            id: pluginId,
            reloaded: mainReloaded || rendererReloaded,
            mainReloaded,
            rendererReloaded,
            restartRequired: false,
            ...(activeEpoch !== undefined ? { epoch: activeEpoch } : {}),
            restoredDependents,
            durationMs: Date.now() - startedAt,
          };
        } finally {
          this.swapping.delete(pluginId);
          this.pendingSwaps.delete(pluginId);
        }
      },

      onRollback: async (
        targetDir: string,
        _entry?: SwapEntryHint,
        error?: unknown,
      ): Promise<HotReloadResult> => {
        const swapCtx = this.pendingSwaps.get(pluginId);
        const startedAt = swapCtx?.startedAt ?? Date.now();
        try {
          this.evictProtocolCaches(targetDir);
          const parsed = readManifestFromDir(targetDir, {
            hostVersion: this.options.hostVersion,
            mode: this.options.mode,
            platform: this.options.platform,
          });
          if (parsed.ok) {
            const manifest = parsed.manifest;
            this.options.vnextById.set(pluginId, { manifest, pluginDir: targetDir });
            this.entryHashes.set(
              pluginId,
              computePluginEntryHashes(manifest, targetDir),
            );
            const evalRes = this.options.permissionManager.evaluate(manifest);
            const isDisabled = this.options.getDisabledSlugs().has(pluginId);
            if (evalRes.status === "approved" && !isDisabled && swapCtx?.wasActive) {
              this.options.plugins?.discover?.();
              try {
                if (manifest.entry.main && this.options.plugins?.loadPlugin) {
                  await this.options.plugins.loadPlugin(pluginId);
                  this.markLoadedVNext(pluginId, true);
                }
              } catch (restoreErr) {
                this.log(
                  "ERROR",
                  `Failed reactivating rolled-back plugin "${pluginId}": ${formatErrorDetail(restoreErr)}`,
                );
              }
              if (manifest.entry.renderer && swapCtx.hadRenderer && swapCtx.rendererUnloaded) {
                const ep = this.nextEpoch();
                const rEntry: RendererManifestEntry = {
                  pluginId,
                  url: buildRendererUrl(pluginId, manifest.entry.renderer, ep),
                  epoch: ep,
                  styleAttr: "data-y7nt-plugin",
                  ...(extractIpcChannels(manifest)
                    ? { ipcChannels: extractIpcChannels(manifest) }
                    : {}),
                  ...(LEGACY_STYLE_SELECTORS[pluginId]
                    ? { legacyStyleSelectors: [...LEGACY_STYLE_SELECTORS[pluginId]!] }
                    : {}),
                };
                this.rendererEntries.set(pluginId, rEntry);
                await this.broadcastRendererEvent(
                  {
                    action: "load",
                    pluginId,
                    url: rEntry.url,
                    epoch: ep,
                    styleAttr: "data-y7nt-plugin",
                    ...(rEntry.ipcChannels ? { ipcChannels: rEntry.ipcChannels } : {}),
                    ...(rEntry.legacyStyleSelectors
                      ? { legacyStyleSelectors: rEntry.legacyStyleSelectors }
                      : {}),
                  },
                  false,
                );
              }
              await this.restoreDependents(
                pluginId,
                swapCtx.suspendedDependents,
              );
            }
          }
          this.options.persistRuntimeSnapshot?.();
          return {
            ok: false,
            id: pluginId,
            reloaded: false,
            restartRequired: true,
            restartReason: "reload_failed",
            durationMs: Date.now() - startedAt,
            error: error ? formatErrorDetail(error) : "Plugin swap rolled back",
          };
        } finally {
          this.swapping.delete(pluginId);
          this.pendingSwaps.delete(pluginId);
        }
      },
    };
  }

  /**
   * Manually or automatically hot-reloads a single vNext plugin with per-entry
   * SHA-256 diffing, upfront permission checks, cache eviction, and bounded
   * renderer unload ACKs.
   */
  async reloadPlugin(
    pluginId: string,
    opts?: { autoReload?: boolean },
  ): Promise<HotReloadResult> {
    const startedAt = Date.now();
    if (!isSafeId(pluginId)) {
      return {
        ok: false,
        id: pluginId,
        reloaded: false,
        restartRequired: false,
        durationMs: 0,
        error: "Invalid plugin id",
      };
    }

    if (this.options.isV4Plugin?.(pluginId) && !this.options.vnextById.has(pluginId)) {
      return {
        ok: false,
        id: pluginId,
        reloaded: false,
        restartRequired: true,
        restartReason: "v4_compat",
        durationMs: Date.now() - startedAt,
        error: "LLQQNT v4 plugins require restarting QQ to reload",
      };
    }

    return this.withPluginLock(pluginId, async () => {
      const existing = this.options.vnextById.get(pluginId);
      const pluginDir =
        existing?.pluginDir ?? join(this.options.profile.plugins, pluginId);
      if (!existsSync(join(pluginDir, "manifest.json"))) {
        return {
          ok: false,
          id: pluginId,
          reloaded: false,
          restartRequired: true,
          restartReason: "reload_failed",
          durationMs: Date.now() - startedAt,
          error: `Plugin "${pluginId}" manifest.json not found`,
        };
      }

      const parsed = readManifestFromDir(pluginDir, {
        hostVersion: this.options.hostVersion,
        mode: this.options.mode,
        platform: this.options.platform,
      });
      if (!parsed.ok) {
        return {
          ok: false,
          id: pluginId,
          reloaded: false,
          restartRequired: true,
          restartReason: "reload_failed",
          durationMs: Date.now() - startedAt,
          error: parsed.error,
        };
      }
      const nextManifest = parsed.manifest;
      if (nextManifest.id !== pluginId) {
        return {
          ok: false,
          id: pluginId,
          reloaded: false,
          restartRequired: true,
          restartReason: "reload_failed",
          durationMs: Date.now() - startedAt,
          error: `Manifest id mismatch: expected "${pluginId}", got "${nextManifest.id}"`,
        };
      }

      const prevHashes = this.entryHashes.get(pluginId);
      const nextHashes = computePluginEntryHashes(nextManifest, pluginDir);
      const diff = diffEntryHashes(prevHashes, nextHashes);

      // Upfront permission escalation check BEFORE activating new code.
      const evalRes = this.options.permissionManager.evaluate(nextManifest);
      if (evalRes.status !== "approved") {
        this.swapping.add(pluginId);
        try {
          if (this.rendererEntries.has(pluginId)) {
            const ep = this.nextEpoch();
            await this.broadcastRendererEvent(
              {
                action: "unload",
                pluginId,
                epoch: ep,
                ...(LEGACY_STYLE_SELECTORS[pluginId]
                  ? { legacyStyleSelectors: [...LEGACY_STYLE_SELECTORS[pluginId]!] }
                  : {}),
              },
              true,
            );
            this.rendererEntries.delete(pluginId);
          }
          const plugins = this.options.plugins;
          const hasGetStatus = typeof plugins?.getStatus === "function";
          const knownToManager = hasGetStatus
            ? plugins!.getStatus!(pluginId) !== undefined
            : Boolean(plugins?.reloadPlugin);
          if (plugins?.reloadPlugin && knownToManager) {
            await plugins.reloadPlugin(pluginId, {
              lifecycleReason: "reload",
            });
            try {
              this.options.router?.closePluginConnections?.(pluginId, {
                code: 1012,
                reason: "plugin reload",
              });
            } catch {
              // Non-fatal WS/SSE close error
            }
            if (pluginDir) {
              try {
                plugins.clearPluginRequireCache?.(pluginDir);
              } catch {
                // Non-fatal require cache clear error
              }
            }
            this.markLoadedVNext(pluginId, false);
          } else {
            await this.deactivatePluginAndDeps(pluginId, pluginDir, "reload");
          }
          this.evictProtocolCaches(pluginDir);
          this.options.vnextById.set(pluginId, { manifest: nextManifest, pluginDir });
          this.entryHashes.set(pluginId, nextHashes);
          this.options.persistRuntimeSnapshot?.();
          return {
            ok: true,
            id: pluginId,
            reloaded: false,
            pendingReapproval: evalRes.status === "pending-reapproval",
            pendingApproval: evalRes.status === "pending-approval",
            restartRequired: false,
            durationMs: Date.now() - startedAt,
          };
        } finally {
          this.swapping.delete(pluginId);
        }
      }

      // Preload added or hash changed -> restart required; removing preload hot-reloads live.
      if (prevHashes !== undefined && diff.preloadChanged && nextHashes.preload !== undefined) {
        this.options.vnextById.set(pluginId, { manifest: nextManifest, pluginDir });
        this.entryHashes.set(pluginId, nextHashes);
        this.options.pendingRestartVNextIds?.add(pluginId);
        return {
          ok: true,
          id: pluginId,
          reloaded: false,
          restartRequired: true,
          restartReason: "preload_changed",
          durationMs: Date.now() - startedAt,
        };
      }

      // Tier 2 first activation in safe mode -> 1 restart required.
      if (
        this.hasKernelPermission(nextManifest) &&
        !this.options.isKernelActivated()
      ) {
        this.options.vnextById.set(pluginId, { manifest: nextManifest, pluginDir });
        this.entryHashes.set(pluginId, nextHashes);
        this.options.pendingRestartVNextIds?.add(pluginId);
        return {
          ok: true,
          id: pluginId,
          reloaded: false,
          restartRequired: true,
          restartReason: "tier2_first_activation",
          durationMs: Date.now() - startedAt,
        };
      }

      this.swapping.add(pluginId);
      let mainReloaded = false;
      let rendererReloaded = false;
      let activeEpoch: number | undefined;
      let restoredDependents: string[] = [];

      try {
        const preloadRemoved = diff.preloadChanged && nextHashes.preload === undefined;
        const shouldReloadMain =
          Boolean(nextManifest.entry.main) &&
          (prevHashes === undefined || diff.mainChanged || preloadRemoved || !opts?.autoReload);
        const shouldReloadRenderer =
          Boolean(nextManifest.entry.renderer) &&
          (prevHashes === undefined ||
            diff.rendererChanged ||
            preloadRemoved ||
            !this.rendererEntries.has(pluginId));

        if (shouldReloadMain && this.options.plugins) {
          this.evictProtocolCaches(pluginDir);
          const hasGetStatus = typeof this.options.plugins.getStatus === "function";
          if (hasGetStatus && !this.options.plugins.getStatus!(pluginId)) {
            this.options.plugins.discover?.();
          }
          const knownToManager = hasGetStatus
            ? this.options.plugins.getStatus!(pluginId) !== undefined
            : true;
          if (
            this.options.plugins.reloadPlugin &&
            (knownToManager || !this.options.plugins.loadPlugin)
          ) {
            const res = await this.options.plugins.reloadPlugin(pluginId, {
              autoReload: opts?.autoReload,
              lifecycleReason: "reload",
            });
            if (res.pendingApproval) {
              this.options.vnextById.set(pluginId, {
                manifest: nextManifest,
                pluginDir,
              });
              this.entryHashes.set(pluginId, nextHashes);
              this.markLoadedVNext(pluginId, false);
              return {
                ok: true,
                id: pluginId,
                reloaded: false,
                pendingReapproval: res.state === "pending-reapproval",
                pendingApproval: res.state === "pending-approval",
                restartRequired: false,
                durationMs: Date.now() - startedAt,
              };
            }
            mainReloaded = res.state === "active";
            this.markLoadedVNext(pluginId, res.state === "active");
            restoredDependents = res.restoredDependents;
          } else {
            const suspended = knownToManager
              ? await this.deactivatePluginAndDeps(pluginId, pluginDir, "reload")
              : [];
            this.options.plugins.discover?.();
            await this.options.plugins.loadPlugin?.(pluginId);
            this.markLoadedVNext(pluginId, true);
            mainReloaded = true;
            restoredDependents = await this.restoreDependents(pluginId, suspended);
          }
          try {
            this.options.router?.closePluginConnections?.(pluginId, {
              code: 1012,
              reason: "plugin reload",
            });
          } catch {
            // Non-fatal
          }
        }

        if (shouldReloadRenderer && nextManifest.entry.renderer) {
          this.evictProtocolCaches(pluginDir);
          const hadRenderer = this.rendererEntries.has(pluginId);
          if (hadRenderer) {
            const unloadEpoch = this.nextEpoch();
            await this.broadcastRendererEvent(
              {
                action: "unload",
                pluginId,
                epoch: unloadEpoch,
                ...(LEGACY_STYLE_SELECTORS[pluginId]
                  ? { legacyStyleSelectors: [...LEGACY_STYLE_SELECTORS[pluginId]!] }
                  : {}),
              },
              true,
            );
          }
          const loadEpoch = this.nextEpoch();
          activeEpoch = loadEpoch;
          const rEntry: RendererManifestEntry = {
            pluginId,
            url: buildRendererUrl(pluginId, nextManifest.entry.renderer, loadEpoch),
            epoch: loadEpoch,
            styleAttr: "data-y7nt-plugin",
            ...(extractIpcChannels(nextManifest)
              ? { ipcChannels: extractIpcChannels(nextManifest) }
              : {}),
            ...(LEGACY_STYLE_SELECTORS[pluginId]
              ? { legacyStyleSelectors: [...LEGACY_STYLE_SELECTORS[pluginId]!] }
              : {}),
          };
          this.rendererEntries.set(pluginId, rEntry);
          await this.broadcastRendererEvent(
            {
              action: hadRenderer ? "reload" : "load",
              pluginId,
              url: rEntry.url,
              epoch: loadEpoch,
              styleAttr: "data-y7nt-plugin",
              ...(rEntry.ipcChannels ? { ipcChannels: rEntry.ipcChannels } : {}),
              ...(rEntry.legacyStyleSelectors
                ? { legacyStyleSelectors: rEntry.legacyStyleSelectors }
                : {}),
            },
            true,
          );
          rendererReloaded = true;
        } else if (!nextManifest.entry.renderer && this.rendererEntries.has(pluginId)) {
          const unloadEpoch = this.nextEpoch();
          await this.broadcastRendererEvent(
            {
              action: "unload",
              pluginId,
              epoch: unloadEpoch,
              ...(LEGACY_STYLE_SELECTORS[pluginId]
                ? { legacyStyleSelectors: [...LEGACY_STYLE_SELECTORS[pluginId]!] }
                : {}),
            },
            true,
          );
          this.rendererEntries.delete(pluginId);
          rendererReloaded = true;
        }

        this.options.vnextById.set(pluginId, { manifest: nextManifest, pluginDir });
        this.entryHashes.set(pluginId, nextHashes);
        this.options.pendingRestartVNextIds?.delete(pluginId);
        this.options.onPluginChanged?.(pluginId, "loaded");
        this.options.persistRuntimeSnapshot?.();

        return {
          ok: true,
          id: pluginId,
          reloaded: mainReloaded || rendererReloaded,
          mainReloaded,
          rendererReloaded,
          restartRequired: false,
          ...(activeEpoch !== undefined ? { epoch: activeEpoch } : {}),
          restoredDependents,
          durationMs: Date.now() - startedAt,
        };
      } catch (err) {
        this.log(
          "ERROR",
          `Hot-reload failed for "${pluginId}": ${formatErrorDetail(err)}`,
        );
        return {
          ok: false,
          id: pluginId,
          reloaded: false,
          restartRequired: true,
          restartReason: "reload_failed",
          durationMs: Date.now() - startedAt,
          error: err instanceof Error ? err.message : String(err),
        };
      } finally {
        this.swapping.delete(pluginId);
      }
    });
  }

  /**
   * Live enable/disable for vNext plugins; returns honest `v4_compat` for
   * LLQQNT v4 plugins and `tier2_first_activation` when `safe` mode first
   * enables a kernel-permission plugin.
   */
  async togglePlugin(pluginId: string, enabled: boolean): Promise<TogglePluginResult> {
    if (!isSafeId(pluginId)) {
      return {
        ok: false,
        slug: pluginId,
        enabled,
        restartRequired: false,
        error: "Invalid plugin slug",
      };
    }

    const vnext = this.options.vnextById.get(pluginId);
    if (!vnext) {
      const persisted = this.options.setPluginDisabled(pluginId, !enabled, false);
      if (!persisted) {
        return {
          ok: false,
          slug: pluginId,
          enabled,
          restartRequired: false,
          error: "Failed to persist plugin state",
        };
      }
      return {
        ok: true,
        slug: pluginId,
        enabled,
        restartRequired: true,
        restartReason: "v4_compat",
      };
    }

    return this.withPluginLock(pluginId, async () => {
      const persisted = this.options.setPluginDisabled(pluginId, !enabled, false);
      if (!persisted) {
        return {
          ok: false,
          slug: pluginId,
          enabled,
          restartRequired: false,
          error: "Failed to persist plugin state",
        };
      }

      if (!enabled) {
        if (this.rendererEntries.has(pluginId)) {
          const ep = this.nextEpoch();
          await this.broadcastRendererEvent(
            {
              action: "unload",
              pluginId,
              epoch: ep,
              ...(LEGACY_STYLE_SELECTORS[pluginId]
                ? { legacyStyleSelectors: [...LEGACY_STYLE_SELECTORS[pluginId]!] }
                : {}),
            },
            true,
          );
          this.rendererEntries.delete(pluginId);
        }
        await this.deactivatePluginAndDeps(pluginId, vnext.pluginDir, "disable");
        this.options.onPluginChanged?.(pluginId, "unloaded");
        this.options.persistRuntimeSnapshot?.();
        return {
          ok: true,
          slug: pluginId,
          enabled: false,
          restartRequired: false,
        };
      }

      // Enabling a vNext plugin.
      const evalRes = this.options.permissionManager.evaluate(vnext.manifest);
      if (evalRes.status !== "approved") {
        this.options.persistRuntimeSnapshot?.();
        return {
          ok: true,
          slug: pluginId,
          enabled: true,
          restartRequired: false,
        };
      }

      if (
        this.hasKernelPermission(vnext.manifest) &&
        !this.options.isKernelActivated()
      ) {
        this.options.persistRuntimeSnapshot?.();
        return {
          ok: true,
          slug: pluginId,
          enabled: true,
          restartRequired: true,
          restartReason: "tier2_first_activation",
        };
      }

      try {
        if (vnext.manifest.entry.main && this.options.plugins) {
          const hasGetStatus = typeof this.options.plugins.getStatus === "function";
          if (hasGetStatus && !this.options.plugins.getStatus!(pluginId)) {
            this.options.plugins.discover?.();
          }
          const knownToManager = hasGetStatus
            ? this.options.plugins.getStatus!(pluginId) !== undefined
            : true;
          if (
            this.options.plugins.enablePlugin &&
            (knownToManager || !this.options.plugins.loadPlugin)
          ) {
            await this.options.plugins.enablePlugin(pluginId);
          } else if (this.options.plugins.loadPlugin) {
            this.options.plugins.discover?.();
            await this.options.plugins.loadPlugin(pluginId);
          }
          const snap = this.options.plugins.getStatus?.(pluginId);
          if (snap && snap.state === "active") {
            this.markLoadedVNext(pluginId, true);
          } else if (!snap) {
            this.markLoadedVNext(pluginId, true);
          }
        }
        if (vnext.manifest.entry.renderer) {
          const ep = this.nextEpoch();
          const rEntry: RendererManifestEntry = {
            pluginId,
            url: buildRendererUrl(pluginId, vnext.manifest.entry.renderer, ep),
            epoch: ep,
            styleAttr: "data-y7nt-plugin",
            ...(extractIpcChannels(vnext.manifest)
              ? { ipcChannels: extractIpcChannels(vnext.manifest) }
              : {}),
            ...(LEGACY_STYLE_SELECTORS[pluginId]
              ? { legacyStyleSelectors: [...LEGACY_STYLE_SELECTORS[pluginId]!] }
              : {}),
          };
          this.rendererEntries.set(pluginId, rEntry);
          await this.broadcastRendererEvent(
            {
              action: "load",
              pluginId,
              url: rEntry.url,
              epoch: ep,
              styleAttr: "data-y7nt-plugin",
              ...(rEntry.ipcChannels ? { ipcChannels: rEntry.ipcChannels } : {}),
              ...(rEntry.legacyStyleSelectors
                ? { legacyStyleSelectors: rEntry.legacyStyleSelectors }
                : {}),
            },
            true,
          );
        }
        this.options.pendingRestartVNextIds?.delete(pluginId);
        this.options.onPluginChanged?.(pluginId, "loaded");
        this.options.persistRuntimeSnapshot?.();
        return {
          ok: true,
          slug: pluginId,
          enabled: true,
          restartRequired: false,
        };
      } catch (err) {
        this.log(
          "ERROR",
          `Failed to live-enable vNext plugin "${pluginId}": ${formatErrorDetail(err)}`,
        );
        return {
          ok: false,
          slug: pluginId,
          enabled: true,
          restartRequired: true,
          restartReason: "reload_failed",
          error: err instanceof Error ? err.message : String(err),
        };
      }
    });
  }

  /**
   * Live uninstall/delete for vNext plugins: unloads renderer + main, evicts
   * caches, renames dir to `.trash-<nonce>`, best-effort removes it (falling
   * back to `deleting_plugins` only on persistent `EPERM`/`EBUSY`), removes
   * from `PluginManager` & `vnextById`, and calls `deleteGrant(id)` when
   * `revokePermissions` is true.
   */
  async deletePlugin(
    pluginId: string,
    opts: DeletePluginOptions = {},
  ): Promise<DeletePluginResult> {
    const deleteSelf = opts.deleteSelf !== false;
    const deleteData = Boolean(opts.deleteData);
    const revokePermissions = Boolean(opts.revokePermissions ?? deleteData);

    if (!isSafeId(pluginId)) {
      return {
        ok: false,
        slug: pluginId,
        deleteSelf,
        deleteData,
        deletedNow: false,
        restartRequired: false,
        error: "Invalid plugin slug",
      };
    }

    const vnext = this.options.vnextById.get(pluginId);
    if (!vnext) {
      return {
        ok: false,
        slug: pluginId,
        deleteSelf,
        deleteData,
        deletedNow: false,
        restartRequired: true,
        restartReason: "v4_compat",
        error: "Not a vNext plugin",
      };
    }

    return this.withPluginLock(pluginId, async () => {
      const pluginDir = vnext.pluginDir;
      const dataDir = join(this.options.profile.data, pluginId);
      let deferred = false;

      if (deleteSelf) {
        if (this.rendererEntries.has(pluginId)) {
          const ep = this.nextEpoch();
          await this.broadcastRendererEvent(
            {
              action: "unload",
              pluginId,
              epoch: ep,
              ...(LEGACY_STYLE_SELECTORS[pluginId]
                ? { legacyStyleSelectors: [...LEGACY_STYLE_SELECTORS[pluginId]!] }
                : {}),
            },
            true,
          );
          this.rendererEntries.delete(pluginId);
        }
        await this.deactivatePluginAndDeps(pluginId, pluginDir, "uninstall");
        this.evictProtocolCaches(pluginDir);

        if (existsSync(pluginDir)) {
          const trashDir = join(
            dirname(pluginDir),
            `.trash-${pluginId}-${process.pid}-${randomBytes(6).toString("hex")}`,
          );
          try {
            await renameWithRetry(pluginDir, trashDir);
            const removed = await rmWithRetry(trashDir);
            if (!removed) {
              this.options.queueDeferredDeletion?.(pluginId, {
                plugin_path: trashDir,
                data_path: deleteData ? dataDir : null,
                delete_self: true,
                delete_data: deleteData,
                ...(revokePermissions ? { revoke_permissions: true } : {}),
              });
              deferred = true;
            }
          } catch {
            // Persistent EPERM/EBUSY moving active directory -> defer to next startup.
            this.options.queueDeferredDeletion?.(pluginId, {
              plugin_path: pluginDir,
              data_path: deleteData ? dataDir : null,
              delete_self: true,
              delete_data: deleteData,
              ...(revokePermissions ? { revoke_permissions: true } : {}),
            });
            deferred = true;
          }
        }

        this.options.plugins?.removePlugin?.(pluginId);
        this.options.vnextById.delete(pluginId);
        this.entryHashes.delete(pluginId);
        this.options.pendingRestartVNextIds?.delete(pluginId);
        this.options.removeDisabledEntry?.(pluginId);
      }

      if (deleteData && !deferred && existsSync(dataDir)) {
        const removedData = await rmWithRetry(dataDir);
        if (!removedData) {
          this.options.queueDeferredDeletion?.(pluginId, {
            plugin_path: pluginDir,
            data_path: dataDir,
            delete_self: false,
            delete_data: true,
            ...(revokePermissions ? { revoke_permissions: true } : {}),
          });
          deferred = true;
        }
      }

      if (revokePermissions) {
        if (typeof this.options.permissionManager.deleteGrant === "function") {
          this.options.permissionManager.deleteGrant(pluginId);
        } else {
          this.options.permissionManager.revoke?.(pluginId);
        }
      }

      this.options.onPluginChanged?.(pluginId, "deleted");
      this.options.persistRuntimeSnapshot?.();

      return {
        ok: true,
        slug: pluginId,
        deleteSelf,
        deleteData,
        deletedNow: !deferred,
        deferred,
        restartRequired: deferred,
        ...(deferred ? { restartReason: "reload_failed" as const } : {}),
      };
    });
  }

  /**
   * Single-flight QQNT relaunch: flushes configs, persists runtime snapshot,
   * stops managed non-standalone daemon, spawns detached platform helper, and
   * exits the current process cleanly.
   */
  async relaunchQQ(
    opts: RelaunchOptions = {},
  ): Promise<{ ok: boolean; error?: string; command?: RelaunchCommandSpec }> {
    if (this.relaunchInFlight) {
      return { ok: false, error: "Relaunch already in progress" };
    }
    this.relaunchInFlight = true;
    try {
      try {
        this.options.flushConfigsSync?.();
      } catch (err) {
        this.log("WARN", `flushConfigsSync failed before relaunch: ${formatErrorDetail(err)}`);
      }
      try {
        this.options.persistRuntimeSnapshot?.();
      } catch (err) {
        this.log("WARN", `persistRuntimeSnapshot failed before relaunch: ${formatErrorDetail(err)}`);
      }
      try {
        await this.options.stopManagedDaemon?.();
      } catch (err) {
        this.log("WARN", `stopManagedDaemon failed before relaunch: ${formatErrorDetail(err)}`);
      }

      const spec = buildRelaunchCommand(opts);
      const spawnFn = this.options.spawnFn ?? spawn;
      const child = spawnFn(spec.command, spec.args, {
        detached: spec.detached,
        stdio: "ignore",
        windowsHide: spec.windowsHide,
        env: spec.env,
      });
      child?.unref?.();

      setImmediate(() => {
        try {
          if (this.options.exitApp) {
            this.options.exitApp(0);
          } else {
            process.exit(0);
          }
        } catch {
          // Ignore exit errors during shutdown
        }
      });

      return { ok: true, command: spec };
    } catch (err) {
      this.relaunchInFlight = false;
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  dispose(): void {
    for (const waiter of this.ackWaiters.values()) {
      clearTimeout(waiter.timer);
      waiter.resolve();
    }
    this.ackWaiters.clear();
    this.swapping.clear();
    this.pendingSwaps.clear();
  }
}

export function createHotReloadCoordinator(
  options: HotReloadCoordinatorOptions,
): HotReloadCoordinator {
  return new HotReloadCoordinator(options);
}

/**
 * Sync helper to safely remove a plugin dir when already unreferenced (used by
 * non-async fallback paths).
 */
export function tryRenameAndRemoveSync(targetPath: string): boolean {
  if (!existsSync(targetPath)) return true;
  const trash = join(
    dirname(targetPath),
    `.trash-${process.pid}-${randomBytes(6).toString("hex")}`,
  );
  try {
    renameSync(targetPath, trash);
    rmSync(trash, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

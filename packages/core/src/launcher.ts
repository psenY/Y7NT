/**
 * Y7NT live Electron/QQNT bootstrap entrypoint (`packages/core/dist/launcher.cjs`).
 *
 * Designed to be loaded from a user-managed `app_launcher/index.js` shim in
 * front of QQNT's `application.asar/app_launcher/index.js`:
 *
 *   - Zero binary patching, zero DLL proxies, zero external runtime dependencies.
 *   - Zero sync XHR / zero `sendSync` in Y7NT's own preload bundle wrapper.
 *   - Layer 0 guard skips `QQEX.exe`, `--loadapp=exApp*`, and helper subprocesses
 *     with zero hooks installed while still chaining cleanly to QQNT.
 *   - Layer 1 `process.dlopen` hook captures `wrapper.node` by basename.
 *   - Layer 2 cached Electron 40 Proxy merges `local` and `y7nt` schemes, serves
 *     an O(1) WeakSet-guarded inline preload bundle, and wires `IpcBus` +
 *     `WindowTracker`.
 *   - Layer 4 clean-room MIT `globalThis.LiteLoader` + `globalThis.IpcInterceptor`
 *     compatibility layer for real LLQQNT v4 plugins (`lite-tools`, `HK-Theme`,
 *     `Kill-Update`, `ll-perf-probe`) while skipping archived copyleft
 *     `qwqnt-ipc-interceptor/dist/main/index.js`.
 *   - Layer 3 `HostRouter` (127.0.0.1 + Bearer auth) hosting `@y7nt/bot-milky`.
 */

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import Module from "node:module";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { pathToFileURL } from "node:url";

import type {
  EffectDisposer,
  IpcPacket,
  PluginLifecycleHooks,
  RuntimeMode,
  SchemeDefinition,
} from "@y7nt/sdk";

import {
  FRAMEWORK_BUNDLE_PRELOAD_ID,
  Y7NT_UI_VERSION,
  classifyDetailedWindowRole,
  createSafeAssetHandler,
  createY7NTHost,
  getCachedElectronProxy,
  getCachedWindowProxy,
  serializeSettingsUiSource,
  type DlopenBinding,
  type Electron40SessionLike,
  type ElectronAppReadyLike,
  type ElectronProtocolLike,
  type ExtendedIpcBus,
  type IpcSessionLike,
  type IpcWebContentsLike,
  type ProcessGuardInput,
  type ProcessGuardResult,
  type ResolvedProfile,
  type Y7NTHost,
} from "./index";

// ---------------------------------------------------------------------------
// Constants & global symbols
// ---------------------------------------------------------------------------

const Y7NT_VERSION = Y7NT_UI_VERSION;
const SAFE_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

const AUTO_BOOT_SYMBOL = Symbol.for("y7nt.launcher.booted");
const TESTING_SYMBOL = Symbol.for("y7nt.launcher.testing");
const PRELOAD_GUARD_SYMBOL_KEY = "y7nt.preload.bundle.loaded";
const DEFAULT_QQ_MAIN_ENTRY = "./application.asar/app_launcher/index.js";
const SKIPPED_COMPAT_SLUGS = new Set(["ipc_interceptor", "qwqnt-ipc-interceptor"]);
const SKIPPED_COMPAT_DIRS = new Set(["qwqnt-ipc-interceptor"]);

const LOCAL_SCHEME_PRIVILEGES: SchemeDefinition = {
  scheme: "local",
  ownerId: "y7nt-host",
  privileges: {
    standard: false,
    secure: true,
    supportFetchAPI: true,
    bypassCSP: true,
    stream: true,
  },
};

const Y7NT_SCHEME_PRIVILEGES: SchemeDefinition = {
  scheme: "y7nt",
  ownerId: "y7nt-host",
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    codeCache: true,
  },
};

// ---------------------------------------------------------------------------
// Minimal Electron / Launcher runtime interfaces
// ---------------------------------------------------------------------------

export interface LauncherProtocolHandleLike extends ElectronProtocolLike {
  handle?(
    scheme: string,
    handler: (request: { url: string }) => Response | Promise<Response>,
  ): void;
  isProtocolRegistered?(scheme: string): boolean;
}

export interface LauncherSessionLike extends Electron40SessionLike, IpcSessionLike {
  protocol?: LauncherProtocolHandleLike;
}

export interface LauncherWebContentsLike extends IpcWebContentsLike {
  readonly id: number;
  readonly session: LauncherSessionLike;
  getURL(): string;
  getTitle(): string;
  isDestroyed(): boolean;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  once?(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface LauncherBrowserWindowLike {
  readonly id: number;
  readonly webContents: LauncherWebContentsLike;
  isDestroyed(): boolean;
  isVisible(): boolean;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface LauncherBrowserWindowCtorLike {
  new (...args: unknown[]): LauncherBrowserWindowLike;
  fromWebContents?(wc: unknown): LauncherBrowserWindowLike | null;
  getAllWindows?(): LauncherBrowserWindowLike[];
}

export interface LauncherIpcMainLike {
  handle?(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
  removeHandler?(channel: string): void;
  on?(channel: string, listener: (event: unknown, ...args: unknown[]) => void): void;
  removeListener?(channel: string, listener: (event: unknown, ...args: unknown[]) => void): void;
}

export interface LauncherAppLike extends ElectronAppReadyLike {
  whenReady?(): Promise<void>;
  on?(event: string, listener: (...args: unknown[]) => void): unknown;
  once?(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface LauncherElectronModuleLike {
  BrowserWindow?: LauncherBrowserWindowCtorLike;
  protocol?: LauncherProtocolHandleLike;
  app?: LauncherAppLike;
  ipcMain?: LauncherIpcMainLike;
  shell?: {
    openExternal?(url: string): Promise<void> | void;
    openPath?(targetPath: string): Promise<string> | string;
  };
  net?: {
    fetch?(url: string): Promise<Response>;
  };
  [key: string]: unknown;
}

export interface LiteLoaderConfigFile {
  enable_plugins?: boolean;
  disabled_plugins?: string[];
  deleting_plugins?: Record<string, unknown>;
}

export interface CompatPluginRecord {
  manifest: {
    manifest_version: 4;
    type: string;
    name: string;
    slug: string;
    description?: string;
    version: string;
    platform: string[];
    thumb?: string;
    dependencies?: string[];
    injects?: { main?: string; preload?: string; renderer?: string };
  };
  path: {
    plugin: string;
    data: string;
    injects: {
      main: string | null;
      preload: string | null;
      renderer: string | null;
    };
  };
  disabled: boolean;
  incompatible: boolean;
}

export interface CompatPluginHooks {
  onLoad?: (plugin: CompatPluginRecord) => unknown;
  onBrowserWindowCreated?: (window: LauncherBrowserWindowLike) => unknown;
  onSettingWindowCreated?: (window: LauncherBrowserWindowLike) => unknown;
  onLogin?: (uid: string) => unknown;
}

export interface LiveIpcInterceptorOptions {
  webContentsId?: number;
  priority?: number;
  timeoutMs?: number;
  onTimeout?: () => void;
  pluginId?: string;
}

export type LiveIpcCallback = (...args: unknown[]) => unknown;
export type LiveIpcCallbackInput = LiveIpcCallback | readonly LiveIpcCallback[];

export interface LiveIpcInterceptor {
  interceptIpcSend(
    channelOrCallback: string | LiveIpcCallbackInput,
    callbacksOrOptions?: LiveIpcCallbackInput | LiveIpcInterceptorOptions,
    options?: LiveIpcInterceptorOptions,
  ): () => void;
  interceptIpcReceive(
    channelOrCallback: string | LiveIpcCallbackInput,
    callbacksOrOptions?: LiveIpcCallbackInput | LiveIpcInterceptorOptions,
    options?: LiveIpcInterceptorOptions,
  ): () => void;
  interceptIpcSendEvents(
    cmdName: string,
    callbacks: LiveIpcCallbackInput,
    options?: LiveIpcInterceptorOptions,
  ): () => void;
  interceptIpcReceiveEvents(
    cmdName: string,
    callbacks: LiveIpcCallbackInput,
    options?: LiveIpcInterceptorOptions,
  ): () => void;
  onIpcSendEvents(
    cmdNameOrCallback: string | LiveIpcCallbackInput,
    callbacksOrOptions?: LiveIpcCallbackInput | LiveIpcInterceptorOptions,
    options?: LiveIpcInterceptorOptions,
  ): () => void;
  onIpcReceiveEvents(
    cmdNameOrCallback: string | LiveIpcCallbackInput,
    callbacksOrOptions?: LiveIpcCallbackInput | LiveIpcInterceptorOptions,
    options?: LiveIpcInterceptorOptions,
  ): () => void;
  interceptWindowSession(webContentsId: number): {
    webContentsId: number;
    proxied: boolean;
  };
  cleanupWindow(webContentsId: number): void;
  getWindowState(webContentsId: number): Record<string, unknown> | undefined;
  getListenerCount(filter?: { webContentsId?: number; channel?: string }): number;
  dispose(): void;
}

export interface RuntimeMetadataSnapshot {
  pid: number;
  startedAt: string;
  mode: RuntimeMode;
  profile: string;
  router: {
    url: string;
    port: number;
    token: string;
  };
  loadedCompatPlugins: string[];
  skippedPlugins: string[];
  wrapperHooked: boolean;
}

export interface LiveLauncherOptions {
  /** Override process guard inputs for testing. */
  process?: Partial<ProcessGuardInput>;
  /** Override environment variables. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Explicit profile directory override. */
  profileOverride?: string;
  /** Explicit runtime mode override ("gui" | "headless"). */
  mode?: RuntimeMode;
  /** Explicit QQNT `resourcesPath` override (defaults to `process.resourcesPath`). */
  resourcesPath?: string;
  /** Explicit QQNT app launcher entry path override. */
  qqAppEntryPath?: string;
  /** Set `false` to skip `require(qqAppEntryPath)` (useful in isolated tests). */
  chainToQQ?: boolean;
  /** Custom Node `require` function (defaults to module `require`). */
  requireFn?: NodeRequire;
  /** Custom Electron module object (defaults to `require("electron")`). */
  electronModule?: LauncherElectronModuleLike;
  /** Custom `dlopen` target (defaults to `process`). */
  dlopenTarget?: DlopenBinding;
  /** Explicit loopback port for `HostRouter` (defaults to `Y7NT_PORT` or `0`). */
  port?: number;
  /** Whether to mount `@y7nt/bot-milky` (default: `true`). */
  enableMilky?: boolean;
  /** Extra allowed roots for `local://` and `y7nt://`. */
  extraLocalRoots?: readonly string[];
  /** Custom launcher root path recorded on `LiteLoader.path.root`. */
  liteLoaderRoot?: string;
}

export interface LiveLauncherReadyState {
  router?: { host: string; port: number; url: string; token: string };
  milkyLoaded: boolean;
  runtimePath: string;
  runtime: RuntimeMetadataSnapshot;
}

export interface LiveLauncherHandle {
  readonly activated: boolean;
  readonly guard: ProcessGuardResult;
  readonly profile: ResolvedProfile;
  readonly bundlePath?: string;
  readonly bootLogPath?: string;
  readonly runtimePath?: string;
  readonly loadedCompatPlugins: string[];
  readonly skippedPlugins: string[];
  readonly wrapperHooked: () => boolean;
  readonly host?: Y7NTHost;
  readonly liteLoader?: Record<string, unknown>;
  readonly ipcInterceptor?: LiveIpcInterceptor;
  readonly ready: Promise<LiveLauncherReadyState | undefined>;
  emitLogin(uid: string): Promise<void>;
  dispose(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

interface CompatModuleExports {
  discoverLiteLoaderPlugins(
    pluginsDir: string,
    dataRootDir: string,
    options?: {
      platform?: NodeJS.Platform;
      disabledSlugs?: ReadonlySet<string> | readonly string[];
      virtualDependencies?: ReadonlySet<string> | readonly string[];
    },
  ): {
    plugins: CompatPluginRecord[];
    warnings: Array<{ dir: string; reason: string }>;
  };
  createLocalProtocolHandler(options: {
    allowedRoots: readonly string[];
    platform?: NodeJS.Platform;
  }): (req: Request) => Promise<Response>;
}

function getDefaultRequire(): NodeRequire | undefined {
  return typeof require === "function" ? require : undefined;
}

function loadSiblingWorkspaceModule<T>(
  pkgName: string,
  relativeDistPath: string,
  reqFn?: NodeRequire,
): T {
  const candidates: NodeRequire[] = [];
  if (reqFn) candidates.push(reqFn);
  const defReq = getDefaultRequire();
  if (defReq && defReq !== reqFn) candidates.push(defReq);

  let lastErr: unknown;
  for (const r of candidates) {
    try {
      return r(pkgName) as T;
    } catch (err) {
      lastErr = err;
    }
    try {
      const fallback = resolve(__dirname, relativeDistPath);
      return r(fallback) as T;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error(`Cannot load workspace module ${pkgName}`);
}

function atomicWriteFile(filePath: string, content: string): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(
    dir,
    `.${filePath.split(/[\\/]/).pop() ?? "file"}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    writeFileSync(tmpPath, content, "utf8");
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
}

function formatErrorDetail(err: unknown): string {
  if (err instanceof Error) {
    return err.stack ? err.stack : `${err.name}: ${err.message}`;
  }
  return String(err);
}

function createSafeObjectProxy<T extends object>(
  rawTarget: T,
  overrides: Readonly<Record<PropertyKey, unknown>>,
  options?: { bindMethods?: boolean },
): T {
  const bindMethods = options?.bindMethods === true;
  const boundCache = new Map<PropertyKey, unknown>();
  return new Proxy(Object.create(null) as T, {
    get(_t, prop) {
      if (Object.prototype.hasOwnProperty.call(overrides, prop)) {
        return overrides[prop];
      }
      if (bindMethods && boundCache.has(prop)) {
        return boundCache.get(prop);
      }
      const value = Reflect.get(rawTarget, prop, rawTarget);
      if (bindMethods && typeof value === "function") {
        const bound = value.bind(rawTarget);
        boundCache.set(prop, bound);
        return bound;
      }
      return value;
    },
    set(_t, prop, value) {
      return Reflect.set(rawTarget, prop, value, rawTarget);
    },
    has(_t, prop) {
      return Object.prototype.hasOwnProperty.call(overrides, prop) || prop in rawTarget;
    },
    ownKeys() {
      return Reflect.ownKeys(rawTarget);
    },
    getOwnPropertyDescriptor(_t, prop) {
      const desc = Object.getOwnPropertyDescriptor(rawTarget, prop);
      if (Object.prototype.hasOwnProperty.call(overrides, prop)) {
        return {
          configurable: true,
          enumerable: desc ? desc.enumerable : true,
          writable: true,
          value: overrides[prop],
        };
      }
      if (!desc) return undefined;
      return desc.configurable ? desc : { ...desc, configurable: true };
    },
    getPrototypeOf() {
      return Object.getPrototypeOf(rawTarget);
    },
  });
}

function redactSecrets(text: string, secret?: string): string {
  if (!secret || secret.length === 0) return text;
  return text.split(secret).join("[REDACTED]");
}

function createBootLogger(logPath: string, getSecret: () => string | undefined) {
  return (level: "INFO" | "WARN" | "ERROR", message: string): void => {
    try {
      mkdirSync(dirname(logPath), { recursive: true });
      const safe = redactSecrets(message, getSecret());
      const line = `${new Date().toISOString()} [${level}] ${safe}\n`;
      appendFileSync(logPath, line, "utf8");
    } catch {
      // Never crash host boot due to log I/O failure.
    }
  };
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    if (!existsSync(filePath)) return fallback;
    const raw = readFileSync(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function readPackageVersion(pkgJsonPath: string, fallback: string): string {
  const pkg = readJsonFile<{ version?: unknown }>(pkgJsonPath, {});
  return typeof pkg.version === "string" && pkg.version.length > 0
    ? pkg.version
    : fallback;
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value !== "object" || value === null) return value;
  const obj = value as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze((obj as Record<string, unknown>)[key], seen);
  }
  return Object.freeze(obj) as T;
}

function pathToLocalUrl(filePath: string): string {
  return pathToFileURL(filePath).href.replace(/^file:/i, "local:");
}

function escapeScriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function isSafePluginSlug(slug: string): boolean {
  if (!slug || !SAFE_SLUG_RE.test(slug)) return false;
  if (slug === "." || slug === ".." || slug.includes("..") || slug.includes("/") || slug.includes("\\")) {
    return false;
  }
  return true;
}

function isPathWithinRoots(
  candidatePath: string,
  allowedRoots: readonly string[],
): boolean {
  if (!candidatePath || typeof candidatePath !== "string") return false;
  const resolvedCandidate = resolve(candidatePath);
  const realCandidate = existsSync(resolvedCandidate)
    ? realpathSync(resolvedCandidate)
    : resolvedCandidate;

  for (const root of allowedRoots) {
    if (!root) continue;
    const resolvedRoot = resolve(root);
    const realRoot = existsSync(resolvedRoot) ? realpathSync(resolvedRoot) : resolvedRoot;
    const checkPairs: Array<[string, string]> = [[realRoot, realCandidate]];
    if (realRoot !== resolvedRoot || realCandidate !== resolvedCandidate) {
      checkPairs.push([resolvedRoot, resolvedCandidate]);
    }
    for (const [r, c] of checkPairs) {
      const cmpRoot = process.platform === "win32" ? r.toLowerCase() : r;
      const cmpTarget = process.platform === "win32" ? c.toLowerCase() : c;
      if (cmpTarget === cmpRoot) return true;
      const rel = relative(cmpRoot, cmpTarget);
      if (rel && !rel.startsWith("..") && !isAbsolute(rel)) {
        return true;
      }
    }
  }
  return false;
}

function findManifestRootDir(extractedRoot: string): string | undefined {
  const direct = join(extractedRoot, "manifest.json");
  if (existsSync(direct)) return extractedRoot;
  let entries: string[];
  try {
    entries = readdirSync(extractedRoot);
  } catch {
    return undefined;
  }
  for (const name of entries) {
    const child = join(extractedRoot, name);
    try {
      if (statSync(child).isDirectory() && existsSync(join(child, "manifest.json"))) {
        return child;
      }
    } catch {
      // Ignore unreadable entry
    }
  }
  return undefined;
}

function safeExtractZipToDir(
  zipPath: string,
  destDir: string,
  reqFn?: NodeRequire,
): void {
  mkdirSync(destDir, { recursive: true });
  const normalizedDest = resolve(destDir);

  // Attempt QQNT's built-in internal_admzip from major.node if present in runtime.
  if (reqFn) {
    try {
      const mod = reqFn("major.node") as {
        internal_admzip?: new (file: string) => {
          getEntries(): Array<{ entryName: string }>;
          extractAllTo(target: string, overwrite: boolean): void;
        };
      };
      if (typeof mod?.internal_admzip === "function") {
        const zip = new mod.internal_admzip(zipPath);
        for (const entry of zip.getEntries()) {
          const entryName = String(entry.entryName ?? "").replace(/\\/g, "/");
          if (
            entryName.startsWith("/") ||
            /^[a-zA-Z]:/.test(entryName) ||
            entryName.split("/").some((seg) => seg === "..")
          ) {
            throw new Error(`Unsafe zip entry path rejected: ${entryName}`);
          }
          const target = resolve(normalizedDest, entryName);
          if (target !== normalizedDest && !target.startsWith(normalizedDest + sep)) {
            throw new Error(`Zip entry escapes destination: ${entryName}`);
          }
        }
        zip.extractAllTo(normalizedDest, true);
        return;
      }
    } catch (err) {
      if (err instanceof Error && /Unsafe zip entry|escapes destination/i.test(err.message)) {
        throw err;
      }
      // Fallback to PowerShell .NET ZipFile extraction below
    }
  }

  if (process.platform === "win32") {
    const psScript = [
      "$ErrorActionPreference = 'Stop'",
      "Add-Type -AssemblyName System.IO.Compression.FileSystem",
      "$src = $env:Y7NT_ZIP_SRC",
      "$dest = [System.IO.Path]::GetFullPath($env:Y7NT_ZIP_DEST)",
      "$zip = [System.IO.Compression.ZipFile]::OpenRead($src)",
      "try {",
      "  foreach ($entry in $zip.Entries) {",
      "    $name = $entry.FullName.Replace('\\', '/')",
      "    if ($name.StartsWith('/') -or $name -match '^[a-zA-Z]:' -or ($name.Split('/') -contains '..')) {",
      "      throw \"Unsafe zip entry path rejected: $name\"",
      "    }",
      "    $target = [System.IO.Path]::GetFullPath((Join-Path $dest $entry.FullName))",
      "    $prefix = if ($dest.EndsWith([System.IO.Path]::DirectorySeparatorChar)) { $dest } else { $dest + [System.IO.Path]::DirectorySeparatorChar }",
      "    if ($target -ne $dest -and -not $target.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {",
      "      throw \"Zip entry escapes destination: $name\"",
      "    }",
      "    if ([string]::IsNullOrEmpty($entry.Name)) {",
      "      New-Item -ItemType Directory -Force -Path $target | Out-Null",
      "    } else {",
      "      $parent = Split-Path -Parent $target",
      "      if ($parent) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }",
      "      [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $true)",
      "    }",
      "  }",
      "} finally { $zip.Dispose() }",
    ].join("; ");
    execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", psScript],
      {
        env: { ...process.env, Y7NT_ZIP_SRC: zipPath, Y7NT_ZIP_DEST: normalizedDest },
        stdio: "pipe",
        windowsHide: true,
      },
    );
    return;
  }

  throw new Error("ZIP extraction is unavailable in this environment");
}

function isSkippedCompatPlugin(rec: CompatPluginRecord): boolean {
  if (SKIPPED_COMPAT_SLUGS.has(rec.manifest.slug)) return true;
  const baseName = rec.path.plugin.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  return SKIPPED_COMPAT_DIRS.has(baseName);
}

function chainToQQApp(
  qqAppEntryPath: string,
  reqFn: NodeRequire | undefined,
  shouldChain: boolean,
  log?: (level: "INFO" | "WARN" | "ERROR", message: string) => void,
): void {
  if (!shouldChain) return;
  try {
    if (reqFn) {
      reqFn(qqAppEntryPath);
      log?.("INFO", `Chained to QQNT entrypoint: ${qqAppEntryPath}`);
    }
  } catch (err) {
    log?.(
      "ERROR",
      `Failed to chain to QQNT entrypoint (${qqAppEntryPath}): ${err instanceof Error ? err.message : String(err)}`,
    );
    throw err;
  } finally {
    setImmediate(() => {
      const g = globalThis as {
        launcher?: { installPathPkgJson?: { main?: string } };
      };
      if (g.launcher?.installPathPkgJson) {
        g.launcher.installPathPkgJson.main = DEFAULT_QQ_MAIN_ENTRY;
      }
    });
  }
}

// ---------------------------------------------------------------------------
// Clean-room MIT synchronous `globalThis.IpcInterceptor` backed by `IpcBus`
// ---------------------------------------------------------------------------

function extractCmdName(args: readonly unknown[]): string | undefined {
  for (let i = 1; i >= 0; i--) {
    const item = args[i];
    if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      if (typeof rec.cmdName === "string") return rec.cmdName;
      if (typeof rec.eventName === "string") return rec.eventName;
    }
  }
  for (const item of args) {
    if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      if (typeof rec.cmdName === "string") return rec.cmdName;
      if (typeof rec.eventName === "string") return rec.eventName;
    }
  }
  return undefined;
}

function matchesCmdName(target: string, actual: string | undefined): boolean {
  if (!actual) return false;
  return actual === target;
}

function toCallbackArray(input: LiveIpcCallbackInput): LiveIpcCallback[] {
  return Array.isArray(input) ? [...input] : [input as LiveIpcCallback];
}

function interpretLegacyDecision(
  decision: unknown,
  currentArgs: unknown[],
  mode: "send" | "receive",
):
  | { action: "pass" }
  | { action: "drop"; reason: string }
  | { action: "replace"; args: unknown[] } {
  if (decision === false) {
    return { action: "drop", reason: "Blocked by IpcInterceptor callback" };
  }
  if (decision && typeof decision === "object") {
    if (Array.isArray(decision)) {
      return { action: "replace", args: decision };
    }
    const obj = decision as {
      action?: string;
      cancel?: boolean;
      reason?: string;
      args?: unknown[];
    };
    if (obj.action === "block" || obj.cancel === true) {
      return {
        action: "drop",
        reason: obj.reason ?? "Blocked by IpcInterceptor callback",
      };
    }
    if (obj.action === "replace" && Array.isArray(obj.args)) {
      return { action: "replace", args: obj.args };
    }
    if (Array.isArray(obj.args)) {
      return { action: "replace", args: obj.args };
    }
  }
  void currentArgs;
  void mode;
  return { action: "pass" };
}

function createLiveIpcInterceptor(
  ipcBus: ExtendedIpcBus,
  onError?: (err: unknown, context: string) => void,
): LiveIpcInterceptor {
  interface ListenerEntry {
    id: number;
    channel: string;
    webContentsId?: number;
    timer?: ReturnType<typeof setTimeout>;
    disposed: boolean;
    busDisposer: EffectDisposer;
  }

  let nextId = 1;
  const entries = new Map<number, ListenerEntry>();
  const windowStates = new Map<
    number,
    {
      webContentsId: number;
      proxied: boolean;
      attachedAt: number;
      sendCount: number;
      receiveCount: number;
      droppedCount: number;
    }
  >();

  const ensureState = (wcId: number) => {
    let st = windowStates.get(wcId);
    if (!st) {
      st = {
        webContentsId: wcId,
        proxied: false,
        attachedAt: Date.now(),
        sendCount: 0,
        receiveCount: 0,
        droppedCount: 0,
      };
      windowStates.set(wcId, st);
    }
    return st;
  };

  const disposeEntry = (id: number): void => {
    const rec = entries.get(id);
    if (!rec || rec.disposed) return;
    rec.disposed = true;
    entries.delete(id);
    if (rec.timer !== undefined) {
      clearTimeout(rec.timer);
      rec.timer = undefined;
    }
    void rec.busDisposer();
  };

  const track = (
    channel: string,
    busDisposer: EffectDisposer,
    opts?: LiveIpcInterceptorOptions,
  ): (() => void) => {
    const id = nextId++;
    const rec: ListenerEntry = {
      id,
      channel,
      webContentsId: opts?.webContentsId,
      disposed: false,
      busDisposer,
    };
    if (
      typeof opts?.timeoutMs === "number" &&
      opts.timeoutMs > 0 &&
      Number.isFinite(opts.timeoutMs)
    ) {
      rec.timer = setTimeout(() => {
        if (rec.disposed) return;
        disposeEntry(id);
        opts.onTimeout?.();
      }, opts.timeoutMs);
      if (typeof rec.timer.unref === "function") {
        rec.timer.unref();
      }
    }
    entries.set(id, rec);
    return () => disposeEntry(id);
  };

  const splitOverload = (
    channelOrCallback: string | LiveIpcCallbackInput,
    callbacksOrOptions?: LiveIpcCallbackInput | LiveIpcInterceptorOptions,
    options?: LiveIpcInterceptorOptions,
  ): {
    filter: string | undefined;
    fns: LiveIpcCallback[];
    opts: LiveIpcInterceptorOptions | undefined;
  } => {
    if (typeof channelOrCallback === "string") {
      return {
        filter: channelOrCallback,
        fns: toCallbackArray(callbacksOrOptions as LiveIpcCallbackInput),
        opts: options,
      };
    }
    return {
      filter: undefined,
      fns: toCallbackArray(channelOrCallback),
      opts: callbacksOrOptions as LiveIpcInterceptorOptions | undefined,
    };
  };

  const registerSendTransform = (
    filter: string | undefined,
    matchKind: "channel" | "cmdName" | "any",
    fns: LiveIpcCallback[],
    opts?: LiveIpcInterceptorOptions,
  ): (() => void) => {
    if (fns.length === 0) return () => {};
    const busChannel = matchKind === "channel" && filter ? filter : "*";
    const disposer = ipcBus.transform(
      busChannel,
      (packet: IpcPacket) => {
        if (
          opts?.webContentsId !== undefined &&
          packet.webContentsId !== opts.webContentsId
        ) {
          return { action: "pass" };
        }
        if (matchKind === "cmdName" && filter) {
          if (!matchesCmdName(filter, extractCmdName(packet.args))) {
            return { action: "pass" };
          }
        }
        const st =
          packet.webContentsId !== undefined
            ? windowStates.get(packet.webContentsId)
            : undefined;
        if (st) st.sendCount += 1;

        let workingArgs = packet.args;
        let replaced = false;
        for (const fn of fns) {
          try {
            const decision = fn(packet.channel, ...workingArgs);
            const interpreted = interpretLegacyDecision(decision, workingArgs, "send");
            if (interpreted.action === "drop") {
              if (st) st.droppedCount += 1;
              return interpreted;
            }
            if (interpreted.action === "replace") {
              workingArgs = interpreted.args;
              replaced = true;
            }
          } catch (err) {
            onError?.(err, `IpcInterceptor.send:${filter ?? "*"}`);
          }
        }
        return replaced ? { action: "replace", args: workingArgs } : { action: "pass" };
      },
      { direction: "down", priority: opts?.priority, pluginId: opts?.pluginId },
    );
    return track(filter ?? "*", disposer, opts);
  };

  const registerReceiveTransform = (
    filter: string | undefined,
    matchKind: "channel" | "cmdName" | "any",
    fns: LiveIpcCallback[],
    opts?: LiveIpcInterceptorOptions,
  ): (() => void) => {
    if (fns.length === 0) return () => {};
    const busChannel = matchKind === "channel" && filter ? filter : "*";
    const disposer = ipcBus.transform(
      busChannel,
      (packet: IpcPacket) => {
        if (
          opts?.webContentsId !== undefined &&
          packet.webContentsId !== opts.webContentsId
        ) {
          return { action: "pass" };
        }
        if (matchKind === "cmdName" && filter) {
          if (!matchesCmdName(filter, extractCmdName(packet.args))) {
            return { action: "pass" };
          }
        }
        const st =
          packet.webContentsId !== undefined
            ? windowStates.get(packet.webContentsId)
            : undefined;
        if (st) st.receiveCount += 1;

        const fakeEvent = {
          sender:
            packet.webContentsId !== undefined
              ? { id: packet.webContentsId }
              : undefined,
        };
        let workingArgs = packet.args;
        let replaced = false;
        for (const fn of fns) {
          try {
            const decision = fn(fakeEvent, false, packet.channel, workingArgs);
            const interpreted = interpretLegacyDecision(
              decision,
              workingArgs,
              "receive",
            );
            if (interpreted.action === "drop") {
              if (st) st.droppedCount += 1;
              return interpreted;
            }
            if (interpreted.action === "replace") {
              workingArgs = interpreted.args;
              replaced = true;
            }
          } catch (err) {
            onError?.(err, `IpcInterceptor.receive:${filter ?? "*"}`);
          }
        }
        return replaced ? { action: "replace", args: workingArgs } : { action: "pass" };
      },
      { direction: "up", priority: opts?.priority, pluginId: opts?.pluginId },
    );
    return track(filter ?? "*", disposer, opts);
  };

  const registerSendObserver = (
    filter: string | undefined,
    matchKind: "cmdName" | "any",
    fns: LiveIpcCallback[],
    opts?: LiveIpcInterceptorOptions,
  ): (() => void) => {
    if (fns.length === 0) return () => {};
    const disposer = ipcBus.observe(
      "*",
      (packet: Readonly<IpcPacket>) => {
        if (
          opts?.webContentsId !== undefined &&
          packet.webContentsId !== opts.webContentsId
        ) {
          return;
        }
        if (matchKind === "cmdName" && filter) {
          if (!matchesCmdName(filter, extractCmdName(packet.args))) {
            return;
          }
        }
        for (const fn of fns) {
          try {
            fn(packet.channel, ...packet.args);
          } catch (err) {
            onError?.(err, `IpcInterceptor.onSend:${filter ?? "*"}`);
          }
        }
      },
      { direction: "down", pluginId: opts?.pluginId },
    );
    return track(filter ?? "*", disposer, opts);
  };

  const registerReceiveObserver = (
    filter: string | undefined,
    matchKind: "cmdName" | "any",
    fns: LiveIpcCallback[],
    opts?: LiveIpcInterceptorOptions,
  ): (() => void) => {
    if (fns.length === 0) return () => {};
    const disposer = ipcBus.observe(
      "*",
      (packet: Readonly<IpcPacket>) => {
        if (
          opts?.webContentsId !== undefined &&
          packet.webContentsId !== opts.webContentsId
        ) {
          return;
        }
        if (matchKind === "cmdName" && filter) {
          if (!matchesCmdName(filter, extractCmdName(packet.args))) {
            return;
          }
        }
        const fakeEvent = {
          sender:
            packet.webContentsId !== undefined
              ? { id: packet.webContentsId }
              : undefined,
        };
        for (const fn of fns) {
          try {
            fn(fakeEvent, false, packet.channel, packet.args);
          } catch (err) {
            onError?.(err, `IpcInterceptor.onReceive:${filter ?? "*"}`);
          }
        }
      },
      { direction: "up", pluginId: opts?.pluginId },
    );
    return track(filter ?? "*", disposer, opts);
  };

  return {
    interceptIpcSend(channelOrCallback, callbacksOrOptions, options) {
      const { filter, fns, opts } = splitOverload(
        channelOrCallback,
        callbacksOrOptions,
        options,
      );
      return registerSendTransform(filter, filter ? "channel" : "any", fns, opts);
    },
    interceptIpcReceive(channelOrCallback, callbacksOrOptions, options) {
      const { filter, fns, opts } = splitOverload(
        channelOrCallback,
        callbacksOrOptions,
        options,
      );
      return registerReceiveTransform(filter, filter ? "channel" : "any", fns, opts);
    },
    interceptIpcSendEvents(cmdName, callbacks, options) {
      return registerSendTransform(
        cmdName,
        "cmdName",
        toCallbackArray(callbacks),
        options,
      );
    },
    interceptIpcReceiveEvents(cmdName, callbacks, options) {
      return registerReceiveTransform(
        cmdName,
        "cmdName",
        toCallbackArray(callbacks),
        options,
      );
    },
    onIpcSendEvents(cmdNameOrCallback, callbacksOrOptions, options) {
      const { filter, fns, opts } = splitOverload(
        cmdNameOrCallback,
        callbacksOrOptions,
        options,
      );
      return registerSendObserver(filter, filter ? "cmdName" : "any", fns, opts);
    },
    onIpcReceiveEvents(cmdNameOrCallback, callbacksOrOptions, options) {
      const { filter, fns, opts } = splitOverload(
        cmdNameOrCallback,
        callbacksOrOptions,
        options,
      );
      return registerReceiveObserver(filter, filter ? "cmdName" : "any", fns, opts);
    },
    interceptWindowSession(webContentsId) {
      const st = ensureState(webContentsId);
      st.proxied = true;
      return { webContentsId: st.webContentsId, proxied: st.proxied };
    },
    cleanupWindow(webContentsId) {
      for (const [id, rec] of [...entries.entries()]) {
        if (rec.webContentsId === webContentsId) {
          disposeEntry(id);
        }
      }
      windowStates.delete(webContentsId);
    },
    getWindowState(webContentsId) {
      const st = windowStates.get(webContentsId);
      return st ? { ...st } : undefined;
    },
    getListenerCount(filter) {
      let count = 0;
      for (const rec of entries.values()) {
        if (
          filter?.webContentsId !== undefined &&
          rec.webContentsId !== filter.webContentsId
        ) {
          continue;
        }
        if (filter?.channel !== undefined && rec.channel !== filter.channel) {
          continue;
        }
        count += 1;
      }
      return count;
    },
    dispose() {
      for (const id of [...entries.keys()]) {
        disposeEntry(id);
      }
      windowStates.clear();
    },
  };
}

// ---------------------------------------------------------------------------
// 0-Sync-XHR / 0-sendSync Inline Preload Bundle Generator
// ---------------------------------------------------------------------------

interface BundlePluginEntry {
  slug: string;
  name?: string;
  thumb?: string;
  pluginPath?: string;
  preloadSource?: string;
  rendererUrl?: string;
}

export function buildLivePreloadBundleCode(options: {
  liteLoaderData: {
    versions: Record<string, string>;
    os: { platform: string };
    package: {
      liteloader: { name: string; version: string };
      qqnt: { version: string };
    };
    path: { root: string; profile: string; data: string; plugins: string };
    plugins: Record<string, unknown>;
  };
  mode: RuntimeMode;
  y7ntVersion?: string;
  plugins: BundlePluginEntry[];
  installVueHelper: boolean;
  settingsUiSource?: string;
  channelPrefix?: string;
}): string {
  const prefix = options.channelPrefix ?? "y7nt:ll:";
  const y7ntVersion = options.y7ntVersion ?? Y7NT_VERSION;
  const settingsUiSnippet =
    options.settingsUiSource !== undefined
      ? options.settingsUiSource
      : serializeSettingsUiSource();
  const preloadEntries = options.plugins
    .filter((p) => typeof p.preloadSource === "string" && p.preloadSource.length > 0)
    .map(
      (p) => `    {
      slug: ${escapeScriptJson(p.slug)},
      run: function (require, module, exports, LiteLoader) {
${p.preloadSource}
      },
    }`,
    )
    .join(",\n");

  const rendererEntries = options.plugins
    .filter((p) => typeof p.rendererUrl === "string" && p.rendererUrl.length > 0)
    .map((p) => ({
      slug: p.slug,
      name: p.name ?? p.slug,
      thumb: p.thumb ?? "",
      pluginPath: p.pluginPath ?? "",
      rendererUrl: p.rendererUrl as string,
    }));
  const rendererUrls = rendererEntries.map((p) => p.rendererUrl);

  const vueHelperSnippet = options.installVueHelper
    ? `(function () {
    if (globalThis.__y7ntVueMountRegistry) return;
    var records = new Map();
    var seq = 1;
    function unmount(id) {
      var rec = records.get(id);
      if (!rec) return false;
      records.delete(id);
      try { if (typeof rec.unmount === "function") rec.unmount(); } catch (_e) {}
      var arr = rec.el && rec.el.__VUE__;
      if (Array.isArray(arr)) {
        var idx = arr.indexOf(rec.comp);
        if (idx >= 0) arr.splice(idx, 1);
      }
      return true;
    }
    globalThis.__y7ntVueMountRegistry = Object.freeze({
      mount: function (el, comp, unmountFn) {
        var id = "y7nt-vue-" + (seq++);
        if (el) {
          if (!Array.isArray(el.__VUE__)) el.__VUE__ = [];
          if (el.__VUE__.indexOf(comp) < 0) el.__VUE__.push(comp);
        }
        records.set(id, { el: el, comp: comp, unmount: unmountFn });
        return id;
      },
      unmount: unmount,
      unmountAll: function () {
        var ids = Array.from(records.keys());
        for (var i = 0; i < ids.length; i++) unmount(ids[i]);
        return ids.length;
      },
      size: function () { return records.size; },
    });
  })();`
    : "";

  return `/* Y7NT auto-generated live preload bundle (0 sync XHR, 0 core sendSync) */
(function () {
  "use strict";

  var __guardKey = Symbol.for(${escapeScriptJson(PRELOAD_GUARD_SYMBOL_KEY)});
  var __global = typeof globalThis === "object" && globalThis !== null ? globalThis : window;
  if (__global[__guardKey]) return;
  Object.defineProperty(__global, __guardKey, {
    value: true,
    enumerable: false,
    configurable: true,
    writable: false,
  });

  function __deepFreeze(value) {
    if (typeof value !== "object" || value === null) return value;
    if (Object.isFrozen(value)) return value;
    Object.freeze(value);
    var keys = Object.keys(value);
    for (var i = 0; i < keys.length; i++) {
      __deepFreeze(value[keys[i]]);
    }
    return value;
  }

  var __rawRequire = typeof require === "function" ? require : undefined;
  var __electron = null;
  if (__rawRequire) {
    try { __electron = __rawRequire("electron"); } catch (_e) { __electron = null; }
  }
  if (!__electron && typeof electron === "object" && electron !== null) {
    __electron = electron;
  }

  var __ipcRenderer = __electron && __electron.ipcRenderer;
  var __contextBridge = __electron && __electron.contextBridge;
  var __webUtils = __electron && __electron.webUtils;
  var __webFrame = __electron && __electron.webFrame;

  var __exposedKeys = new Set();
  function __safeExpose(key, value) {
    if (__exposedKeys.has(key)) return;
    __exposedKeys.add(key);
    if (__contextBridge && typeof __contextBridge.exposeInMainWorld === "function") {
      try {
        __contextBridge.exposeInMainWorld(key, value);
        return;
      } catch (_err) {
        // Fallback when contextIsolation is disabled
      }
    }
    try {
      Object.defineProperty(__global, key, {
        value: value,
        writable: false,
        configurable: true,
        enumerable: true,
      });
    } catch (_err2) {
      // Ignore readonly global conflict
    }
  }

  var __prefix = ${escapeScriptJson(prefix)};
  function __invoke(channel) {
    var args = Array.prototype.slice.call(arguments, 1);
    if (!__ipcRenderer || typeof __ipcRenderer.invoke !== "function") {
      return Promise.reject(new Error("Y7NT async IPC bridge unavailable"));
    }
    return __ipcRenderer.invoke.apply(__ipcRenderer, [channel].concat(args));
  }

  var __data = ${escapeScriptJson(options.liteLoaderData)};
  var __liteLoader = __deepFreeze({
    versions: __data.versions,
    os: __data.os,
    package: __data.package,
    path: __data.path,
    plugins: __data.plugins,
    api: {
      config: {
        get: function (slug, defaultConfig) {
          return __invoke(__prefix + "config:get", slug, defaultConfig || {});
        },
        set: function (slug, newConfig) {
          return __invoke(__prefix + "config:set", slug, newConfig);
        },
      },
      plugin: {
        install: function (pluginPath) {
          return __invoke(__prefix + "plugin:install", pluginPath);
        },
        delete: function (slug, flags, now) {
          return __invoke(__prefix + "plugin:delete", slug, flags, Boolean(now));
        },
        uninstall: function (slug, removeData) {
          return __invoke(__prefix + "plugin:uninstall", slug, Boolean(removeData));
        },
        disable: function (slug, disabled) {
          return __invoke(__prefix + "plugin:disable", slug, disabled);
        },
      },
      openExternal: function (url) {
        return __invoke(__prefix + "shell:openExternal", url);
      },
      openPath: function (targetPath) {
        return __invoke(__prefix + "shell:openPath", targetPath);
      },
      getPathForFile: function (file) {
        if (__webUtils && typeof __webUtils.getPathForFile === "function") {
          return __webUtils.getPathForFile(file);
        }
        return "";
      },
    },
  });

  function __getPathForFile(file) {
    if (__webUtils && typeof __webUtils.getPathForFile === "function") {
      return __webUtils.getPathForFile(file);
    }
    return "";
  }

  var __y7ntBridge = __deepFreeze({
    version: ${escapeScriptJson(y7ntVersion)},
    mode: ${escapeScriptJson(options.mode)},
    versions: __data.versions,
    invoke: function (channel) {
      return __invoke.apply(null, arguments);
    },
    getPathForFile: __getPathForFile,
    webUtils: {
      getPathForFile: __getPathForFile,
    },
    settings: {
      getState: function () {
        return __invoke("y7nt:settings:getState");
      },
      getRouterToken: function () {
        return __invoke("y7nt:settings:getRouterToken");
      },
      togglePlugin: function (slug, enabled) {
        return __invoke("y7nt:settings:togglePlugin", slug, Boolean(enabled));
      },
      openPath: function (kindOrPath) {
        return __invoke("y7nt:settings:openPath", kindOrPath);
      },
      installPlugin: function (filePath) {
        return __invoke("y7nt:settings:installPlugin", filePath);
      },
      deletePlugin: function (slug, deleteData) {
        return __invoke("y7nt:settings:deletePlugin", slug, Boolean(deleteData));
      },
    },
  });

  __safeExpose("LiteLoader", __liteLoader);
  __safeExpose("y7nt", __y7ntBridge);

  var __sandboxElectron = __electron
    ? {
        contextBridge: {
          exposeInMainWorld: __safeExpose,
        },
        ipcRenderer: __ipcRenderer,
        webUtils: __webUtils,
        webFrame: __webFrame,
      }
    : undefined;

  function __sandboxRequire(id) {
    if (id === "electron") return __sandboxElectron;
    if (__rawRequire) return __rawRequire(id);
    throw new Error("Module not available in sandboxed Y7NT preload: " + id);
  }

  var __pluginPreloads = [
${preloadEntries}
  ];

  var __preloadErrors = [];
  var __executedPreloads = [];
  for (var i = 0; i < __pluginPreloads.length; i++) {
    var __p = __pluginPreloads[i];
    var __mod = { exports: {} };
    try {
      __p.run(__sandboxRequire, __mod, __mod.exports, __liteLoader);
      __executedPreloads.push(__p.slug);
    } catch (err) {
      __preloadErrors.push({
        slug: __p.slug,
        message: err && err.message ? String(err.message) : String(err),
      });
      if (typeof console === "object" && console && typeof console.error === "function") {
        console.error("[Y7NT preload] plugin preload failed:", __p.slug, err);
      }
    }
  }

  var __rendererUrls = ${escapeScriptJson(rendererUrls)};
  var __rendererEntries = ${escapeScriptJson(rendererEntries)};
  var __vueHelperCode = ${escapeScriptJson(vueHelperSnippet)};
  var __settingsUiCode = ${escapeScriptJson(settingsUiSnippet)};

  function __runInMainWorld(code) {
    if (__webFrame && typeof __webFrame.executeJavaScript === "function") {
      try {
        return Promise.resolve(__webFrame.executeJavaScript(code, false));
      } catch (_e) {}
    }
    if (typeof document === "object" && document && document.head && typeof document.createElement === "function") {
      try {
        var __inline = document.createElement("script");
        __inline.textContent = code;
        document.head.appendChild(__inline);
      } catch (_e2) {}
    }
    return Promise.resolve(undefined);
  }

  function __injectRenderers() {
    if (__vueHelperCode) {
      void __runInMainWorld(__vueHelperCode);
    }
    if (__settingsUiCode) {
      void __runInMainWorld(__settingsUiCode);
    }
    for (var j = 0; j < __rendererEntries.length; j++) {
      var __entry = __rendererEntries[j];
      var __url = __entry.rendererUrl;
      if (__webFrame && typeof __webFrame.executeJavaScript === "function") {
        var __metaJson = JSON.stringify({
          slug: __entry.slug,
          name: __entry.name,
          thumb: __entry.thumb,
          pluginPath: __entry.pluginPath,
        });
        var __importSnippet =
          "import(" + JSON.stringify(__url) + ").then(function(mod){" +
          "var reg=globalThis.__y7ntRendererRegistry;" +
          "if(reg&&typeof reg.register==='function'){" +
          "var meta=" + __metaJson + ";meta.module=mod;reg.register(meta);" +
          "}" +
          "}).catch(function(e){console.error('[Y7NT renderer]'," + JSON.stringify(__url) + ",e);});";
        void __runInMainWorld(__importSnippet);
      } else if (typeof document === "object" && document && document.head) {
        var __script = document.createElement("script");
        __script.type = "module";
        __script.src = __url;
        document.head.appendChild(__script);
      }
    }
  }

  if (typeof document === "object" && document !== null) {
    if (document.readyState === "loading" && typeof document.addEventListener === "function") {
      document.addEventListener("DOMContentLoaded", __injectRenderers, { once: true });
    } else {
      __injectRenderers();
    }
  }

  Object.defineProperty(__global, Symbol.for("y7nt.preload.report"), {
    value: Object.freeze({
      executedPreloads: Object.freeze(__executedPreloads),
      rendererUrls: Object.freeze(__rendererUrls.slice()),
      errors: Object.freeze(__preloadErrors),
      vueHelperInstalled: Boolean(__vueHelperCode),
    }),
    enumerable: false,
    configurable: true,
    writable: false,
  });
})();
`;
}

// ---------------------------------------------------------------------------
// Main Live Launcher Entrypoint
// ---------------------------------------------------------------------------

export function startLiveLauncher(
  options: LiveLauncherOptions = {},
): LiveLauncherHandle {
  const env = options.env ?? process.env;
  const reqFn = options.requireFn ?? getDefaultRequire();
  const resourcesPath =
    options.resourcesPath ??
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ??
    "";
  const qqAppEntryPath =
    options.qqAppEntryPath ??
    (resourcesPath
      ? join(resourcesPath, "app", DEFAULT_QQ_MAIN_ENTRY)
      : DEFAULT_QQ_MAIN_ENTRY);
  const shouldChain = options.chainToQQ !== false;

  const procType =
    options.process?.processType ??
    (process as NodeJS.Process & { type?: string }).type;
  const guardInput: ProcessGuardInput = {
    execPath: options.process?.execPath ?? process.execPath,
    argv: options.process?.argv ?? process.argv,
    processType: procType,
    env,
  };

  // Resolve host & profile through createY7NTHost (reuses Layer 0 process guard cleanly).
  const requestedPort =
    options.port ??
    (env.Y7NT_PORT && Number.isFinite(Number(env.Y7NT_PORT))
      ? Number(env.Y7NT_PORT)
      : 0);

  const host = createY7NTHost({
    process: guardInput,
    env,
    profileOverride: options.profileOverride,
    mode: options.mode,
    installDlopenHook: false,
    autoLoadPlugins: false,
    runtime: {
      router: { host: "127.0.0.1", port: requestedPort },
    },
  });

  // Layer 0 reject: chain immediately to QQNT with ZERO hooks installed.
  if (!host.activated) {
    chainToQQApp(qqAppEntryPath, reqFn, shouldChain);
    return {
      activated: false,
      guard: host.guard,
      profile: host.profile,
      loadedCompatPlugins: [],
      skippedPlugins: [],
      wrapperHooked: () => false,
      ready: Promise.resolve(undefined),
      async emitLogin() {},
      async dispose() {
        await host.dispose();
      },
    };
  }

  let currentRouterToken: string | undefined;
  const bootLogPath = join(host.profile.logs, "y7nt-boot.log");
  const logBoot = createBootLogger(bootLogPath, () => currentRouterToken);
  const runtimePath = join(host.profile.configs, "y7nt-runtime.json");
  const startedAt = new Date().toISOString();

  logBoot(
    "INFO",
    `Y7NT live launcher starting (mode=${host.mode}, profile=${host.profile.root}, pid=${process.pid})`,
  );

  let wrapperHooked = false;
  let lastRuntimeSnapshot: RuntimeMetadataSnapshot | undefined;
  const milkyStatus = { loaded: false, version: "1.3.0", actionsCount: 0 };
  const loadedCompatPlugins: string[] = [];
  const skippedPlugins: string[] = [];
  const compatHooks = new Map<string, CompatPluginHooks>();
  const loginEmittedUids = new Set<string>();
  const cleanupCallbacks: Array<() => void> = [];

  // Observe uncaught exceptions without altering Node/Electron's default crash behavior.
  const onUncaughtExceptionMonitor = (err: Error, origin: string) => {
    logBoot(
      "ERROR",
      `Uncaught exception monitor (${origin}): ${formatErrorDetail(err)}`,
    );
  };
  if (typeof process.on === "function") {
    try {
      process.on("uncaughtExceptionMonitor", onUncaughtExceptionMonitor);
      cleanupCallbacks.push(() => {
        process.removeListener?.(
          "uncaughtExceptionMonitor",
          onUncaughtExceptionMonitor,
        );
      });
    } catch {
      // Ignore if host process disallows monitor listeners.
    }
  }

  let bundlePath: string | undefined;
  let ipcInterceptor: LiveIpcInterceptor | undefined;
  let liteLoaderGlobal: Record<string, unknown> | undefined;
  let emitLogin: (uid: string) => Promise<void> = async () => {};

  try {
  // Layer 1: install `process.dlopen` hook BEFORE chaining to `application.asar`
  // so `major.node`'s `process.dlopen("..\\wrapper.node")` is captured transparently.
  const dlopenDisposer = host.native!.installDlopenHook({
    target: options.dlopenTarget ?? process,
    onWrapperLoaded: (event) => {
      wrapperHooked = true;
      logBoot("INFO", `Layer 1 captured wrapper.node via dlopen (${event.filename})`);
      if (lastRuntimeSnapshot) {
        lastRuntimeSnapshot = { ...lastRuntimeSnapshot, wrapperHooked: true };
        try {
          atomicWriteFile(runtimePath, JSON.stringify(lastRuntimeSnapshot, null, 2));
        } catch (err) {
          logBoot(
            "WARN",
            `Failed to refresh runtime snapshot after wrapper hook: ${formatErrorDetail(err)}`,
          );
        }
      }
    },
    onError: (err, file) => {
      logBoot(
        "ERROR",
        `Layer 1 dlopen listener error (${file}): ${formatErrorDetail(err)}`,
      );
    },
  });
  cleanupCallbacks.push(() => {
    void dlopenDisposer();
  });

  // Load sibling workspace modules (`@y7nt/compat-liteloader-v4`, `@y7nt/bot-milky`).
  let compatMod: CompatModuleExports | undefined;
  try {
    compatMod = loadSiblingWorkspaceModule<CompatModuleExports>(
      "@y7nt/compat-liteloader-v4",
      "../../compat-liteloader-v4/dist/index.cjs",
      reqFn,
    );
  } catch (err) {
    logBoot(
      "ERROR",
      `Failed to load @y7nt/compat-liteloader-v4: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // Read LiteLoader configuration & discover v4 plugins (DEP0178 safe).
  const llConfigPath = join(host.profile.data, "LiteLoader", "config.json");
  const llConfig = readJsonFile<LiteLoaderConfigFile>(llConfigPath, {
    enable_plugins: true,
    disabled_plugins: [],
    deleting_plugins: {},
  });
  const enablePlugins = llConfig.enable_plugins !== false;
  const disabledSet = new Set<string>(
    Array.isArray(llConfig.disabled_plugins) ? llConfig.disabled_plugins : [],
  );

  const discovery = compatMod
    ? compatMod.discoverLiteLoaderPlugins(host.profile.plugins, host.profile.data, {
        platform: process.platform,
        disabledSlugs: disabledSet,
        virtualDependencies: new Set(["ipc_interceptor"]),
      })
    : { plugins: [] as CompatPluginRecord[], warnings: [] };

  for (const warn of discovery.warnings) {
    logBoot("WARN", `Compat plugin discovery warning (${warn.dir}): ${warn.reason}`);
  }

  // Build LiteLoader plugin registry map (ensuring virtual `ipc_interceptor` is marked enabled).
  const liteLoaderPluginsMap: Record<string, Record<string, unknown>> = {};
  const enabledCompatRecords: CompatPluginRecord[] = [];
  for (const rec of discovery.plugins) {
    const skipped = isSkippedCompatPlugin(rec);
    const effectivelyDisabled = skipped
      ? false
      : !enablePlugins || rec.disabled || rec.incompatible;
    liteLoaderPluginsMap[rec.manifest.slug] = {
      manifest: structuredClone(rec.manifest),
      disabled: effectivelyDisabled,
      incompatible: rec.incompatible,
      path: {
        plugin: rec.path.plugin,
        data: rec.path.data,
        injects: { ...rec.path.injects },
      },
    };
    if (skipped) {
      skippedPlugins.push(rec.manifest.slug);
      logBoot(
        "INFO",
        `Skipped legacy plugin main "${rec.manifest.slug}" (replaced by clean-room MIT IpcInterceptor shim)`,
      );
      continue;
    }
    if (enablePlugins && !rec.disabled && !rec.incompatible) {
      enabledCompatRecords.push(rec);
    }
  }

  if (!liteLoaderPluginsMap.ipc_interceptor) {
    liteLoaderPluginsMap.ipc_interceptor = {
      manifest: {
        manifest_version: 4,
        type: "framework",
        name: "Y7NT Clean-Room IPC Interceptor",
        slug: "ipc_interceptor",
        version: "1.0.0-y7nt",
        platform: ["win32", "linux", "darwin"],
      },
      disabled: false,
      incompatible: false,
      path: {
        plugin: host.profile.root,
        data: join(host.profile.data, "ipc_interceptor"),
        injects: { main: null, preload: null, renderer: null },
      },
    };
  }

  // Build LiteLoader metadata & config helpers.
  const qqPkgPath = resourcesPath
    ? join(resourcesPath, "app", "package.json")
    : "";
  const qqVersion = qqPkgPath ? readPackageVersion(qqPkgPath, "0.0.0") : "0.0.0";
  const liteLoaderRoot = options.liteLoaderRoot ?? host.profile.root;
  const liteLoaderData = {
    versions: {
      qqnt: qqVersion,
      liteloader: "4.0.0-y7nt-compat",
      node: process.versions.node ?? "0.0.0",
      chrome: process.versions.chrome ?? "0.0.0",
      electron: process.versions.electron ?? "0.0.0",
      y7nt: Y7NT_VERSION,
    },
    os: { platform: process.platform },
    package: {
      liteloader: {
        name: "LiteLoaderQQNT (Y7NT Compat v4)",
        version: "4.0.0-y7nt-compat",
      },
      qqnt: { version: qqVersion },
    },
    path: {
      root: liteLoaderRoot,
      profile: host.profile.root,
      data: host.profile.data,
      plugins: host.profile.plugins,
    },
    plugins: liteLoaderPluginsMap,
  };

  const getPluginConfig = (slug: string, defaultConfig: unknown = {}) => {
    const configPath = join(host.profile.data, slug, "config.json");
    const defaults =
      defaultConfig && typeof defaultConfig === "object"
        ? (defaultConfig as Record<string, unknown>)
        : {};
    if (!existsSync(configPath)) {
      try {
        atomicWriteFile(configPath, JSON.stringify(defaults, null, 2));
      } catch {
        // Ignore config seed failure
      }
      return { ...defaults };
    }
    try {
      const parsed = JSON.parse(readFileSync(configPath, "utf8"));
      return Object.assign({}, defaults, parsed);
    } catch {
      return { ...defaults };
    }
  };

  const setPluginConfig = (slug: string, nextConfig: unknown): boolean => {
    try {
      const configPath = join(host.profile.data, slug, "config.json");
      atomicWriteFile(configPath, JSON.stringify(nextConfig ?? {}, null, 2));
      return true;
    } catch {
      return false;
    }
  };

  const setPluginDisabled = (slug: string, disabled: boolean): boolean => {
    if (!isSafePluginSlug(slug)) return false;
    const cfg = readJsonFile<LiteLoaderConfigFile>(llConfigPath, {
      enable_plugins: true,
      disabled_plugins: [],
      deleting_plugins: {},
    });
    const list = new Set<string>(
      Array.isArray(cfg.disabled_plugins) ? cfg.disabled_plugins : [],
    );
    if (disabled) list.add(slug);
    else list.delete(slug);
    cfg.disabled_plugins = [...list];
    try {
      atomicWriteFile(llConfigPath, JSON.stringify(cfg, null, 2));
      return true;
    } catch {
      return false;
    }
  };

  const queueDeletePlugin = (
    slug: string,
    deleteData: boolean,
  ): { ok: boolean; slug?: string; deleteData?: boolean; restartRequired?: boolean; error?: string } => {
    if (!isSafePluginSlug(slug)) {
      return { ok: false, error: "Invalid plugin slug" };
    }
    const cfg = readJsonFile<LiteLoaderConfigFile>(llConfigPath, {
      enable_plugins: true,
      disabled_plugins: [],
      deleting_plugins: {},
    });
    const existingDeleting =
      cfg.deleting_plugins && typeof cfg.deleting_plugins === "object"
        ? { ...cfg.deleting_plugins }
        : {};
    const found = discovery.plugins.find((p) => p.manifest.slug === slug);
    const pluginPath = found?.path.plugin ?? join(host.profile.plugins, slug);
    const dataPath = deleteData ? (found?.path.data ?? join(host.profile.data, slug)) : null;
    existingDeleting[slug] = {
      plugin_path: pluginPath,
      data_path: dataPath,
    };
    cfg.deleting_plugins = existingDeleting;
    const disabledList = new Set<string>(
      Array.isArray(cfg.disabled_plugins) ? cfg.disabled_plugins : [],
    );
    disabledList.add(slug);
    cfg.disabled_plugins = [...disabledList];
    try {
      atomicWriteFile(llConfigPath, JSON.stringify(cfg, null, 2));
      return { ok: true, slug, deleteData: Boolean(deleteData), restartRequired: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  };

  const allowedOpenRoots = [
    host.profile.root,
    host.profile.plugins,
    host.profile.data,
    host.profile.logs,
    host.profile.cache,
    ...(options.extraLocalRoots ?? []),
  ];

  const resolveSettingsOpenPath = (kindOrPath: string): string | undefined => {
    switch (kindOrPath) {
      case "profile":
        return host.profile.root;
      case "plugins":
        return host.profile.plugins;
      case "data":
        return host.profile.data;
      case "logs":
        return host.profile.logs;
      case "bootLog":
        return bootLogPath;
      default:
        break;
    }
    if (!kindOrPath || typeof kindOrPath !== "string") return undefined;
    const resolvedTarget = resolve(kindOrPath);
    if (!isPathWithinRoots(resolvedTarget, allowedOpenRoots)) {
      return undefined;
    }
    return resolvedTarget;
  };

  const buildSettingsPluginList = () => {
    const liveCfg = readJsonFile<LiteLoaderConfigFile>(llConfigPath, {
      enable_plugins: true,
      disabled_plugins: [],
      deleting_plugins: {},
    });
    const liveDisabled = new Set<string>(
      Array.isArray(liveCfg.disabled_plugins) ? liveCfg.disabled_plugins : [],
    );
    const liveDeleting =
      liveCfg.deleting_plugins && typeof liveCfg.deleting_plugins === "object"
        ? liveCfg.deleting_plugins
        : {};
    const list: Array<Record<string, unknown>> = [];
    let hasIpcShimEntry = false;

    for (const rec of discovery.plugins) {
      const skipped = isSkippedCompatPlugin(rec);
      if (rec.manifest.slug === "ipc_interceptor") hasIpcShimEntry = true;
      list.push({
        slug: rec.manifest.slug,
        name: rec.manifest.name,
        version: rec.manifest.version,
        type: rec.manifest.type,
        description: rec.manifest.description ?? "",
        disabled: skipped ? false : liveDisabled.has(rec.manifest.slug),
        incompatible: rec.incompatible,
        replacedByShim: skipped,
        virtual: false,
        pendingDelete: Object.prototype.hasOwnProperty.call(
          liveDeleting,
          rec.manifest.slug,
        ),
        pluginPath: rec.path.plugin,
      });
    }

    if (!hasIpcShimEntry) {
      list.unshift({
        slug: "ipc_interceptor",
        name: "Y7NT Clean-Room IPC Interceptor",
        version: "1.0.0-y7nt",
        type: "framework",
        description: "内置 Clean-Room MIT 同步 IPC 拦截层（替代 legacy ipc_interceptor）",
        disabled: false,
        incompatible: false,
        replacedByShim: true,
        virtual: true,
        pendingDelete: false,
        pluginPath: host.profile.root,
      });
    }

    return {
      enablePlugins: liveCfg.enable_plugins !== false,
      plugins: list,
    };
  };

  const installPluginFromFile = (
    rawFilePath: string,
  ): { ok: boolean; slug?: string; name?: string; version?: string; restartRequired?: boolean; error?: string } => {
    if (!rawFilePath || typeof rawFilePath !== "string") {
      return { ok: false, error: "Empty plugin path" };
    }
    const sourcePath = resolve(rawFilePath);
    if (!existsSync(sourcePath)) {
      return { ok: false, error: `File not found: ${sourcePath}` };
    }

    let tempExtractDir: string | undefined;
    try {
      let sourceRoot: string;
      const lower = sourcePath.toLowerCase();
      if (statSync(sourcePath).isDirectory()) {
        sourceRoot = sourcePath;
      } else if (lower.endsWith(".zip")) {
        tempExtractDir = join(
          host.profile.cache,
          `plugin-install-${process.pid}-${randomBytes(6).toString("hex")}`,
        );
        safeExtractZipToDir(sourcePath, tempExtractDir, reqFn);
        const foundRoot = findManifestRootDir(tempExtractDir);
        if (!foundRoot) {
          return { ok: false, error: "manifest.json not found inside zip archive" };
        }
        sourceRoot = foundRoot;
      } else if (basename(lower) === "manifest.json") {
        sourceRoot = dirname(sourcePath);
      } else {
        return { ok: false, error: "Only .zip archives or manifest.json are supported" };
      }

      const manifestPath = join(sourceRoot, "manifest.json");
      if (!existsSync(manifestPath)) {
        return { ok: false, error: "manifest.json not found" };
      }
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
        slug?: unknown;
        name?: unknown;
        version?: unknown;
      };
      const slug = typeof manifest.slug === "string" ? manifest.slug.trim() : "";
      if (!isSafePluginSlug(slug)) {
        return { ok: false, error: "Invalid or unsafe plugin slug in manifest.json" };
      }
      const destDir = resolve(host.profile.plugins, slug);
      if (!isPathWithinRoots(destDir, [host.profile.plugins])) {
        return { ok: false, error: "Target plugin directory escapes plugins root" };
      }
      mkdirSync(host.profile.plugins, { recursive: true });
      cpSync(sourceRoot, destDir, { recursive: true, force: true });
      return {
        ok: true,
        slug,
        name: typeof manifest.name === "string" ? manifest.name : slug,
        version: typeof manifest.version === "string" ? manifest.version : "0.0.0",
        restartRequired: true,
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      if (tempExtractDir) {
        try {
          rmSync(tempExtractDir, { recursive: true, force: true });
        } catch {
          // Ignore temp cleanup error
        }
      }
    }
  };

  // Emit `onLogin(uid)` once per unique uid across Layer 1 & compat hooks.
  emitLogin = async (uid: string): Promise<void> => {
    if (!uid || loginEmittedUids.has(uid)) return;
    loginEmittedUids.add(uid);
    logBoot("INFO", `Detected login session for uid=${uid}`);
    try {
      const activeSession = host.native?.api.session;
      if (activeSession) {
        host.native?.lifecycle.onLogin({
          uin: uid,
          uid,
          session: activeSession,
        });
      }
    } catch (err) {
      logBoot(
        "WARN",
        `Layer 1 onLogin error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    for (const [slug, hooks] of compatHooks) {
      if (typeof hooks.onLogin !== "function") continue;
      try {
        await hooks.onLogin(uid);
      } catch (err) {
        logBoot(
          "ERROR",
          `Compat plugin "${slug}" threw in onLogin: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  };

  // Layer 2: Electron hooks, scheme merge, 0-sync-XHR preload bundle.
  let rawElectron: LauncherElectronModuleLike | undefined = options.electronModule;
  let electronCacheKey: string | undefined;

  if (!rawElectron && reqFn) {
    try {
      electronCacheKey = reqFn.resolve("electron");
      const cached = reqFn.cache?.[electronCacheKey];
      if (cached) {
        rawElectron = cached.exports as LauncherElectronModuleLike;
      } else {
        rawElectron = reqFn("electron") as LauncherElectronModuleLike;
      }
    } catch (err) {
      logBoot(
        "WARN",
        `Electron module not available in this process: ${formatErrorDetail(err)}`,
      );
    }
  }

  // Expose clean-room MIT `globalThis.IpcInterceptor` wired synchronously to `electron.ipc`.
  if (host.electron) {
    ipcInterceptor = createLiveIpcInterceptor(host.electron.ipc, (err, ctx) => {
      logBoot(
        "ERROR",
        `IpcInterceptor error (${ctx}): ${err instanceof Error ? err.message : String(err)}`,
      );
    });
    const prevIpcInterceptor = (globalThis as Record<string, unknown>)
      .IpcInterceptor;
    (globalThis as Record<string, unknown>).IpcInterceptor = ipcInterceptor;
    cleanupCallbacks.push(() => {
      ipcInterceptor?.dispose();
      const g = globalThis as Record<string, unknown>;
      if (prevIpcInterceptor === undefined) delete g.IpcInterceptor;
      else g.IpcInterceptor = prevIpcInterceptor;
    });

    // Observe `RM_IPCFROM_` `nodeIKernelSessionListener/onSessionInitComplete` for `onLogin(uid)`.
    const offSessionInit = host.electron.ipc.observe(
      "*",
      (packet) => {
        if (!packet.channel.startsWith("RM_IPCFROM_")) return;
        const cmd = extractCmdName(packet.args);
        if (cmd !== "nodeIKernelSessionListener/onSessionInitComplete") return;
        for (const arg of packet.args) {
          if (!arg || typeof arg !== "object") continue;
          const payload = (arg as { payload?: { uid?: unknown } }).payload;
          if (payload && typeof payload.uid === "string" && payload.uid.length > 0) {
            void emitLogin(payload.uid);
            break;
          }
        }
      },
      { direction: "down", pluginId: "y7nt-host" },
    );
    cleanupCallbacks.push(() => {
      void offSessionInit();
    });
  }

  // Expose `globalThis.LiteLoader` for main-process v4 plugins.
  liteLoaderGlobal = {
    ...liteLoaderData,
    api: {
      config: {
        get: getPluginConfig,
        set: setPluginConfig,
      },
      plugin: {
        install: () => false,
        delete: () => false,
        uninstall: () => false,
        disable: setPluginDisabled,
      },
      openExternal: (url: string) => {
        void rawElectron?.shell?.openExternal?.(url);
        return true;
      },
      openPath: (targetPath: string) => {
        void rawElectron?.shell?.openPath?.(targetPath);
        return true;
      },
    },
  };
  const prevLiteLoader = (globalThis as Record<string, unknown>).LiteLoader;
  (globalThis as Record<string, unknown>).LiteLoader = liteLoaderGlobal;
  cleanupCallbacks.push(() => {
    const g = globalThis as Record<string, unknown>;
    if (prevLiteLoader === undefined) delete g.LiteLoader;
    else g.LiteLoader = prevLiteLoader;
  });

  // Register `ipcMain.handle` endpoints for LiteLoader async preload bridge.
  const registeredIpcHandlers: string[] = [];
  if (rawElectron?.ipcMain && typeof rawElectron.ipcMain.handle === "function") {
    const ipcMain = rawElectron.ipcMain;
    const addHandle = (
      channel: string,
      fn: (event: unknown, ...args: unknown[]) => unknown,
    ) => {
      try {
        ipcMain.removeHandler?.(channel);
        ipcMain.handle!(channel, fn);
        registeredIpcHandlers.push(channel);
      } catch {
        // Ignore duplicate/unsupported handler registration
      }
    };
    addHandle("y7nt:ll:config:get", (_ev, slug, def) =>
      getPluginConfig(String(slug ?? ""), def),
    );
    addHandle("y7nt:ll:config:set", (_ev, slug, cfg) =>
      setPluginConfig(String(slug ?? ""), cfg),
    );
    addHandle("y7nt:ll:plugin:install", () => false);
    addHandle("y7nt:ll:plugin:delete", () => false);
    addHandle("y7nt:ll:plugin:uninstall", () => false);
    addHandle("y7nt:ll:plugin:disable", (_ev, slug, disabled) =>
      setPluginDisabled(String(slug ?? ""), Boolean(disabled)),
    );
    addHandle("y7nt:ll:shell:openExternal", (_ev, url) =>
      rawElectron?.shell?.openExternal?.(String(url ?? "")),
    );
    addHandle("y7nt:ll:shell:openPath", (_ev, target) => {
      const resolved = resolveSettingsOpenPath(String(target ?? ""));
      if (!resolved) return "";
      return rawElectron?.shell?.openPath?.(resolved);
    });

    // Y7NT Settings & Plugin Manager IPC endpoints
    // NOTE: `y7nt:settings:getState` MUST NEVER include the raw Bearer token.
    addHandle("y7nt:settings:getState", () => {
      const { enablePlugins: liveEnable, plugins } = buildSettingsPluginList();
      return {
        y7ntVersion: Y7NT_VERSION,
        mode: host.mode,
        versions: {
          y7nt: Y7NT_VERSION,
          qqnt: qqVersion,
          electron: process.versions.electron ?? "0.0.0",
          chrome: process.versions.chrome ?? "0.0.0",
          node: process.versions.node ?? "0.0.0",
          liteloader: "4.0.0-y7nt-compat",
        },
        profile: host.profile.root,
        paths: {
          profile: host.profile.root,
          plugins: host.profile.plugins,
          data: host.profile.data,
          logs: host.profile.logs,
          bootLog: bootLogPath,
        },
        wrapperHooked,
        routerUrl: lastRuntimeSnapshot?.router.url ?? "",
        routerPort: lastRuntimeSnapshot?.router.port ?? 0,
        hasRouterToken: Boolean(currentRouterToken),
        milkyLoaded: milkyStatus.loaded,
        milkyVersion: milkyStatus.version,
        milkyActionsCount: milkyStatus.actionsCount,
        enablePlugins: liveEnable,
        plugins,
      };
    });
    addHandle("y7nt:settings:getRouterToken", () => currentRouterToken ?? "");
    addHandle("y7nt:settings:togglePlugin", (_ev, slug, enabled) => {
      const safeSlug = String(slug ?? "");
      if (!isSafePluginSlug(safeSlug)) {
        return { ok: false, error: "Invalid plugin slug" };
      }
      const nextEnabled = Boolean(enabled);
      const ok = setPluginDisabled(safeSlug, !nextEnabled);
      return ok
        ? { ok: true, slug: safeSlug, enabled: nextEnabled, restartRequired: true }
        : { ok: false, error: "Failed to persist plugin state" };
    });
    addHandle("y7nt:settings:openPath", async (_ev, kindOrPath) => {
      const resolved = resolveSettingsOpenPath(String(kindOrPath ?? ""));
      if (!resolved) {
        return { ok: false, error: "Path outside allowed Y7NT directories" };
      }
      const openErr = await rawElectron?.shell?.openPath?.(resolved);
      if (typeof openErr === "string" && openErr.length > 0) {
        return { ok: false, path: resolved, error: openErr };
      }
      return { ok: true, path: resolved };
    });
    addHandle("y7nt:settings:installPlugin", (_ev, filePath) =>
      installPluginFromFile(String(filePath ?? "")),
    );
    addHandle("y7nt:settings:deletePlugin", (_ev, slug, deleteData) =>
      queueDeletePlugin(String(slug ?? ""), Boolean(deleteData)),
    );
  }
  cleanupCallbacks.push(() => {
    for (const channel of registeredIpcHandlers) {
      rawElectron?.ipcMain?.removeHandler?.(channel);
    }
  });

  // Build & atomically write `<profile>/.cache/y7nt-preload-bundle.js`.
  const bundlePluginEntries: BundlePluginEntry[] = [];
  let installVueHelper = false;

  for (const rec of enabledCompatRecords) {
    let preloadSource: string | undefined;
    if (rec.path.injects.preload && existsSync(rec.path.injects.preload)) {
      try {
        preloadSource = readFileSync(rec.path.injects.preload, "utf8");
      } catch (err) {
        logBoot(
          "WARN",
          `Failed to read preload for "${rec.manifest.slug}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    let rendererUrl: string | undefined;
    if (rec.path.injects.renderer && existsSync(rec.path.injects.renderer)) {
      rendererUrl = pathToLocalUrl(rec.path.injects.renderer);
      try {
        const rendererText = readFileSync(rec.path.injects.renderer, "utf8");
        if (rendererText.includes("__VUE__")) {
          installVueHelper = true;
        }
      } catch {
        // Ignore renderer scan failure
      }
    }
    if (preloadSource !== undefined || rendererUrl !== undefined) {
      let thumbUrl: string | undefined;
      if (rec.manifest.thumb && typeof rec.manifest.thumb === "string") {
        const candidateThumb = resolve(rec.path.plugin, rec.manifest.thumb);
        if (existsSync(candidateThumb) && isPathWithinRoots(candidateThumb, [rec.path.plugin])) {
          thumbUrl = pathToLocalUrl(candidateThumb);
        }
      }
      bundlePluginEntries.push({
        slug: rec.manifest.slug,
        name: rec.manifest.name,
        thumb: thumbUrl,
        pluginPath: rec.path.plugin,
        preloadSource,
        rendererUrl,
      });
    }
  }

  if (host.electron) {
    const bundleCode = buildLivePreloadBundleCode({
      liteLoaderData,
      mode: host.mode,
      y7ntVersion: Y7NT_VERSION,
      plugins: bundlePluginEntries,
      installVueHelper,
      settingsUiSource: serializeSettingsUiSource(),
    });
    bundlePath = join(host.profile.root, ".cache", "y7nt-preload-bundle.js");
    atomicWriteFile(bundlePath, bundleCode);
    host.electron.preloads.register({
      id: FRAMEWORK_BUNDLE_PRELOAD_ID,
      type: "frame",
      filePath: bundlePath,
      ownerId: "y7nt-host",
    });
    logBoot(
      "INFO",
      `Wrote inline preload bundle (${bundlePath}, plugins=${bundlePluginEntries.length}, vueHelper=${installVueHelper})`,
    );
  }

  // Install Layer 2 Electron 40 hooks (`protocol`, `app.whenReady`, `BrowserWindow` proxy).
  if (rawElectron && host.electron) {
    const electronHost = host.electron;
    const allowedRoots = [
      host.profile.root,
      host.profile.plugins,
      host.profile.data,
      host.profile.cache,
      ...(options.extraLocalRoots ?? []),
    ];

    const localHandler = compatMod
      ? compatMod.createLocalProtocolHandler({
          allowedRoots,
          platform: process.platform,
        })
      : createSafeAssetHandler({ allowedRoots });
    const y7ntHandler = createSafeAssetHandler({ allowedRoots });

    const protocolHookedSessions = new WeakSet<object>();
    const settingsNotifiedWindows = new WeakSet<object>();
    const hookedWindows = new WeakSet<object>();

    // Never mutate Electron 40's potentially frozen/getter-only `protocol` or `app` objects directly.
    let proxiedProtocol: LauncherProtocolHandleLike | undefined;
    if (rawElectron.protocol) {
      electronHost.schemes.registerScheme(LOCAL_SCHEME_PRIVILEGES);
      electronHost.schemes.registerScheme(Y7NT_SCHEME_PRIVILEGES);
      electronHost.schemes.attachProtocol(
        rawElectron.protocol,
        rawElectron.app,
        { mutate: false },
      );
      proxiedProtocol = createSafeObjectProxy(
        rawElectron.protocol,
        {
          registerSchemesAsPrivileged: (schemes: SchemeDefinition[]) => {
            electronHost.schemes.recordSchemes(schemes);
          },
        },
        { bindMethods: true },
      );
    }

    let proxiedApp: LauncherAppLike | undefined;
    if (rawElectron.app && typeof rawElectron.app.whenReady === "function") {
      const boundWhenReady = rawElectron.app.whenReady.bind(rawElectron.app);
      proxiedApp = createSafeObjectProxy(
        rawElectron.app,
        {
          whenReady: () => {
            if (!electronHost.schemes.isFlushed() && !rawElectron?.app?.isReady?.()) {
              electronHost.schemes.flush();
            }
            return boundWhenReady();
          },
        },
        { bindMethods: true },
      );
    }

    const hookBrowserWindowInstance = (win: LauncherBrowserWindowLike): void => {
      if (!win || typeof win !== "object" || hookedWindows.has(win)) {
        return;
      }
      hookedWindows.add(win);

      const wc = win.webContents;
      const session = wc?.session;

      if (session) {
        if (!protocolHookedSessions.has(session) && session.protocol?.handle) {
          protocolHookedSessions.add(session);
          try {
            if (!session.protocol.isProtocolRegistered?.("local")) {
              session.protocol.handle("local", (req) =>
                localHandler(new Request(req.url)),
              );
            }
          } catch (err) {
            logBoot(
              "WARN",
              `Failed to register local:// protocol handler: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          try {
            if (!session.protocol.isProtocolRegistered?.("y7nt")) {
              session.protocol.handle("y7nt", (req) =>
                y7ntHandler(new Request(req.url)),
              );
            }
          } catch (err) {
            logBoot(
              "WARN",
              `Failed to register y7nt:// protocol handler: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
        electronHost.preloads.attachSession(session);
        electronHost.ipc.attachSession(session);
      }

      if (wc) {
        electronHost.ipc.attachWebContents(wc);
        const maybeNotifySettings = () => {
          if (settingsNotifiedWindows.has(win)) return;
          try {
            if (wc.isDestroyed()) return;
            const role = classifyDetailedWindowRole(wc.getURL(), wc.getTitle());
            if (role !== "settings") return;
            settingsNotifiedWindows.add(win);
            for (const [slug, hooks] of compatHooks) {
              if (typeof hooks.onSettingWindowCreated !== "function") continue;
              try {
                void hooks.onSettingWindowCreated(win);
              } catch (err) {
                logBoot(
                  "ERROR",
                  `Compat plugin "${slug}" threw in onSettingWindowCreated: ${err instanceof Error ? err.message : String(err)}`,
                );
              }
            }
          } catch {
            // Ignore destroyed window race
          }
        };
        wc.on("dom-ready", maybeNotifySettings);
        wc.on("did-navigate", maybeNotifySettings);
        wc.on("destroyed", () => {
          ipcInterceptor?.cleanupWindow(wc.id);
        });
        ipcInterceptor?.interceptWindowSession(wc.id);
      }

      electronHost.windows.trackWindow(win);

      for (const [slug, hooks] of compatHooks) {
        if (typeof hooks.onBrowserWindowCreated !== "function") continue;
        try {
          void hooks.onBrowserWindowCreated(win);
        } catch (err) {
          logBoot(
            "ERROR",
            `Compat plugin "${slug}" threw in onBrowserWindowCreated: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    };

    const onAppBrowserWindowCreated = (_event: unknown, win: unknown): void => {
      if (win && typeof win === "object" && "webContents" in win) {
        try {
          hookBrowserWindowInstance(win as LauncherBrowserWindowLike);
        } catch (err) {
          logBoot(
            "ERROR",
            `Error wiring app browser-window-created instance: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    };

    if (rawElectron.app && typeof rawElectron.app.on === "function") {
      try {
        rawElectron.app.on("browser-window-created", onAppBrowserWindowCreated);
        cleanupCallbacks.push(() => {
          rawElectron?.app?.removeListener?.(
            "browser-window-created",
            onAppBrowserWindowCreated,
          );
        });
      } catch (err) {
        logBoot(
          "WARN",
          `Failed to attach app browser-window-created listener: ${formatErrorDetail(err)}`,
        );
      }
    }

    const proxiedBrowserWindow = rawElectron.BrowserWindow
      ? getCachedWindowProxy(rawElectron.BrowserWindow, {
          construct(target, args, newTarget) {
            const win = Reflect.construct(
              target,
              args,
              newTarget,
            ) as LauncherBrowserWindowLike;
            try {
              hookBrowserWindowInstance(win);
            } catch (err) {
              logBoot(
                "ERROR",
                `Error wiring BrowserWindow instance: ${formatErrorDetail(err)}`,
              );
            }
            return win;
          },
          get(target, prop) {
            return Reflect.get(target, prop, target);
          },
        })
      : undefined;

    const electronOverrides: Record<PropertyKey, unknown> = {};
    if (proxiedBrowserWindow) {
      electronOverrides.BrowserWindow = proxiedBrowserWindow;
    }
    if (proxiedProtocol) {
      electronOverrides.protocol = proxiedProtocol;
    }
    if (proxiedApp) {
      electronOverrides.app = proxiedApp;
    }
    const cachedElectronProxy = createSafeObjectProxy(
      rawElectron,
      electronOverrides,
      { bindMethods: false },
    );
    void getCachedElectronProxy;

    // Patch `Module._load` so Electron's built-in module loader (which may bypass
    // `require.cache`) always returns `cachedElectronProxy` for `require("electron")`.
    const moduleInternal = Module as unknown as {
      _load: (request: string, parent: unknown, isMain: boolean) => unknown;
    };
    const originalModuleLoad = moduleInternal._load;
    const patchedModuleLoad = function (
      this: unknown,
      request: string,
      parent: unknown,
      isMain: boolean,
    ): unknown {
      if (request === "electron") {
        return cachedElectronProxy;
      }
      return originalModuleLoad.call(this, request, parent, isMain);
    };
    try {
      moduleInternal._load = patchedModuleLoad;
      cleanupCallbacks.push(() => {
        if (moduleInternal._load === patchedModuleLoad) {
          moduleInternal._load = originalModuleLoad;
        }
      });
    } catch (err) {
      logBoot(
        "WARN",
        `Failed to patch Module._load: ${formatErrorDetail(err)}`,
      );
    }

    // Never assign `cacheEntry.exports = ...` directly (Electron 40 may define
    // getter-only/non-writable `exports`). Replace the cache entry with a safe Proxy.
    if (electronCacheKey && reqFn?.cache?.[electronCacheKey]) {
      try {
        const origModuleEntry = reqFn.cache[electronCacheKey]!;
        const proxiedModuleEntry = createSafeObjectProxy(
          origModuleEntry,
          { exports: cachedElectronProxy },
          { bindMethods: false },
        );
        reqFn.cache[electronCacheKey] = proxiedModuleEntry;
        cleanupCallbacks.push(() => {
          if (
            electronCacheKey &&
            reqFn?.cache?.[electronCacheKey] === proxiedModuleEntry
          ) {
            reqFn.cache[electronCacheKey] = origModuleEntry;
          }
        });
      } catch (err) {
        logBoot(
          "WARN",
          `Failed to proxy require.cache["${electronCacheKey}"]: ${formatErrorDetail(err)}`,
        );
      }
    }

    logBoot("INFO", "Installed Layer 2 Electron 40 proxies (BrowserWindow, protocol, app, Module._load)");
  }

  // Load enabled LLQQNT v4 plugin main modules (each wrapped in try/catch).
  if (reqFn) {
    for (const rec of enabledCompatRecords) {
      const mainEntry = rec.path.injects.main;
      if (!mainEntry || !existsSync(mainEntry)) continue;
      try {
        const mod = reqFn(mainEntry) as CompatPluginHooks | undefined;
        const hooks: CompatPluginHooks = {
          onLoad: typeof mod?.onLoad === "function" ? mod.onLoad : undefined,
          onBrowserWindowCreated:
            typeof mod?.onBrowserWindowCreated === "function"
              ? mod.onBrowserWindowCreated
              : undefined,
          onSettingWindowCreated:
            typeof mod?.onSettingWindowCreated === "function"
              ? mod.onSettingWindowCreated
              : undefined,
          onLogin: typeof mod?.onLogin === "function" ? mod.onLogin : undefined,
        };
        compatHooks.set(rec.manifest.slug, hooks);
        loadedCompatPlugins.push(rec.manifest.slug);
        if (typeof hooks.onLoad === "function") {
          hooks.onLoad(rec);
        }
        logBoot("INFO", `Loaded compat plugin main: ${rec.manifest.slug}@${rec.manifest.version}`);
      } catch (err) {
        logBoot(
          "ERROR",
          `Failed to load compat plugin "${rec.manifest.slug}" (${mainEntry}): ${formatErrorDetail(err)}`,
        );
      }
    }
  }
  } catch (err) {
    logBoot(
      "ERROR",
      `Non-fatal Y7NT setup failure (continuing to chainToQQApp): ${formatErrorDetail(err)}`,
    );
  }

  // Chain synchronously to QQNT's `application.asar/app_launcher/index.js` + restore `main`.
  chainToQQApp(qqAppEntryPath, reqFn, shouldChain, logBoot);

  let disposed = false;

  // Start Layer 3 `HostRouter`, mount `@y7nt/bot-milky`, and persist `y7nt-runtime.json`.
  const ready: Promise<LiveLauncherReadyState | undefined> = (async () => {
    try {
      if (disposed) return undefined;
      const startResult = await host.start();
      if (disposed) {
        await host.dispose();
        return undefined;
      }
      currentRouterToken = startResult.router?.token;

      let milkyLoaded = false;
      if (options.enableMilky !== false && host.runtime) {
        try {
          const milkyMod = loadSiblingWorkspaceModule<
            { default?: PluginLifecycleHooks } & PluginLifecycleHooks
          >("@y7nt/bot-milky", "../../bot-milky/dist/index.cjs", reqFn);
          const milkyHooks: PluginLifecycleHooks = milkyMod.default ?? milkyMod;
          host.runtime.plugins.registerPlugin(
            {
              manifestVersion: 2,
              id: "bot-milky",
              name: "Bot Milky",
              version: "0.1.0",
              engines: { y7nt: ">=0.1.0" },
              mode: ["gui", "headless"],
              platforms: ["win32", "linux", "darwin"],
              entry: { main: "./index.cjs" },
            },
            milkyHooks,
          );
          const loadRes = await host.runtime.plugins.loadAll();
          milkyLoaded = loadRes.loaded.includes("bot-milky");
          milkyStatus.loaded = milkyLoaded;
          if (typeof (milkyMod as { MILKY_PROTOCOL_VERSION?: unknown }).MILKY_PROTOCOL_VERSION === "string") {
            milkyStatus.version = (milkyMod as { MILKY_PROTOCOL_VERSION: string }).MILKY_PROTOCOL_VERSION;
          }
          if (milkyLoaded && startResult.router?.url && startResult.router?.token) {
            try {
              const actionsRes = await fetch(
                `${startResult.router.url}/api/plugins/bot-milky/actions`,
                { headers: { Authorization: `Bearer ${startResult.router.token}` } },
              );
              if (actionsRes.ok) {
                const payload = (await actionsRes.json()) as {
                  data?: { milky_version?: string; actions?: unknown[] };
                };
                if (typeof payload.data?.milky_version === "string") {
                  milkyStatus.version = payload.data.milky_version;
                }
                if (Array.isArray(payload.data?.actions)) {
                  milkyStatus.actionsCount = payload.data.actions.length;
                }
              }
            } catch {
              // Non-fatal: router stats stay at defaults
            }
          }
          logBoot("INFO", `Mounted @y7nt/bot-milky (loaded=${milkyLoaded}, version=${milkyStatus.version}, actions=${milkyStatus.actionsCount})`);
        } catch (err) {
          logBoot(
            "ERROR",
            `Failed to mount @y7nt/bot-milky: ${formatErrorDetail(err)}`,
          );
        }
      }

      const runtimeSnapshot: RuntimeMetadataSnapshot = {
        pid: process.pid,
        startedAt,
        mode: host.mode,
        profile: host.profile.root,
        router: {
          url: startResult.router?.url ?? "",
          port: startResult.router?.port ?? 0,
          token: startResult.router?.token ?? "",
        },
        loadedCompatPlugins: [...loadedCompatPlugins],
        skippedPlugins: [...skippedPlugins],
        wrapperHooked,
      };

      lastRuntimeSnapshot = runtimeSnapshot;
      atomicWriteFile(runtimePath, JSON.stringify(runtimeSnapshot, null, 2));
      logBoot(
        "INFO",
        `Y7NT router ready at ${runtimeSnapshot.router.url} (port=${runtimeSnapshot.router.port}, compat=${loadedCompatPlugins.length}, skipped=${skippedPlugins.length}, wrapperHooked=${wrapperHooked})`,
      );

      return {
        router: startResult.router,
        milkyLoaded,
        runtimePath,
        runtime: runtimeSnapshot,
      };
    } catch (err) {
      logBoot(
        "ERROR",
        `Y7NT async startup failed: ${formatErrorDetail(err)}`,
      );
      return undefined;
    }
  })();

  return {
    activated: true,
    guard: host.guard,
    profile: host.profile,
    bundlePath,
    bootLogPath,
    runtimePath,
    loadedCompatPlugins,
    skippedPlugins,
    wrapperHooked: () => wrapperHooked,
    host,
    liteLoader: liteLoaderGlobal,
    ipcInterceptor,
    ready,
    emitLogin,
    async dispose() {
      if (disposed) return;
      disposed = true;
      await ready.catch(() => undefined);
      compatHooks.clear();
      while (cleanupCallbacks.length > 0) {
        const fn = cleanupCallbacks.pop();
        try {
          fn?.();
        } catch {
          // Ignore teardown error
        }
      }
      await host.dispose();
      delete (globalThis as Record<symbol, unknown>)[AUTO_BOOT_SYMBOL];
      logBoot("INFO", "Y7NT live launcher disposed cleanly");
    },
  };
}

// Auto-execute ONLY when loaded directly inside Electron's host process
// (never when imported in unit tests or library mode).
const _global = globalThis as Record<symbol, unknown>;
if (
  !_global[TESTING_SYMBOL] &&
  !process.env.Y7NT_LAUNCHER_LIBRARY_MODE &&
  Boolean((process as NodeJS.Process & { resourcesPath?: string }).resourcesPath) &&
  typeof process.versions.electron === "string" &&
  !_global[AUTO_BOOT_SYMBOL]
) {
  _global[AUTO_BOOT_SYMBOL] = true;
  try {
    startLiveLauncher();
  } catch (err) {
    try {
      const profileRoot = process.env.Y7NT_PROFILE || join(process.cwd(), ".y7nt");
      const emergencyLog = join(profileRoot, "logs", "y7nt-boot.log");
      mkdirSync(dirname(emergencyLog), { recursive: true });
      appendFileSync(
        emergencyLog,
        `${new Date().toISOString()} [ERROR] Fatal auto-boot failure: ${formatErrorDetail(err)}\n`,
        "utf8",
      );
    } catch {
      // Ignore emergency log failure
    }
    throw err;
  }
}

void deepFreeze;

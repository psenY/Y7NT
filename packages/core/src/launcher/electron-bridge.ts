/**
 * Frozen/getter-only safe Electron 40 proxy helpers and Layer 2 bridge
 * (`BrowserWindow`, `app.on("browser-window-created")`, `protocol`,
 * `Module._load`, and `require.cache` entry proxy).
 */

import { createReadStream, realpathSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import Module from "node:module";
import { extname, resolve as resolvePath, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { Readable } from "node:stream";
import type { SchemeDefinition } from "@y7nt/sdk";

import {
  classifyDetailedWindowRole,
  createSafeAssetHandler,
  getCachedWindowProxy,
  type Electron40SessionLike,
  type ElectronAppReadyLike,
  type ElectronHostInstance,
  type ElectronProtocolLike,
  type IpcSessionLike,
  type IpcWebContentsLike,
} from "../electron/index";
import type { PerfProfiler } from "../runtime/perf-profiler";
import type { CompatPluginHooks } from "./compat-loader";
import type { LiveIpcInterceptor } from "./compat-ipc";
import { formatErrorDetail, type BootLogger } from "./runtime-state";

const SAFE_CSS_BOOST = "/* y7nt safe css boost */\n.vue-component { contain: style; }\n";
const VNEXT_PLUGIN_STREAM_THRESHOLD_BYTES = 256 * 1024;
const PLUGIN_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const RESERVED_PLUGIN_SLUGS = new Set<string>([
  ".",
  "..",
  "__proto__",
  "constructor",
  "prototype",
  "con",
  "prn",
  "aux",
  "nul",
]);
const RESERVED_WINDOWS_DEVICE_RE = /^(?:com|lpt)[1-9]$/i;
const VNEXT_PLUGIN_MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
};

function isSafeVNextPluginSlug(pluginId: string): boolean {
  if (!PLUGIN_SLUG_RE.test(pluginId)) return false;
  const lower = pluginId.toLowerCase();
  if (RESERVED_PLUGIN_SLUGS.has(lower)) return false;
  if (RESERVED_WINDOWS_DEVICE_RE.test(lower)) return false;
  return true;
}

function isStrictlyInsideDir(
  candidatePath: string,
  rootDir: string,
  caseInsensitive: boolean,
): boolean {
  const normCandidate = caseInsensitive
    ? resolvePath(candidatePath).toLowerCase()
    : resolvePath(candidatePath);
  const normRoot = caseInsensitive
    ? resolvePath(rootDir).toLowerCase()
    : resolvePath(rootDir);
  const rootWithSep = normRoot.endsWith(sep) ? normRoot : normRoot + sep;
  return normCandidate.startsWith(rootWithSep);
}

function textErrorResponse(
  status: number,
  message: string,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(message, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

export interface VNextPluginsHandlerOptions {
  resolveVNextPluginDir?: (pluginId: string) => string | undefined;
  isPluginSwapping?: (pluginId: string) => boolean;
  caseInsensitivePaths?: boolean;
}

/**
 * Handles `y7nt://plugins/<pluginId>/<relPath...>` strictly pinned to the
 * resolved `realpathSync(resolveVNextPluginDir(pluginId))`.
 *
 * Always emits `cache-control: no-store` so HMR updates never hit stale caches
 * or V8 code cache. Validates raw path before WHATWG URL normalization so
 * `..`, backslash, `%00`, drive letters, and symlink escapes fail closed.
 */
export function createVNextPluginsHandler(
  options: VNextPluginsHandlerOptions,
): (request: { url: string }) => Promise<Response> {
  const caseInsensitive =
    options.caseInsensitivePaths ?? process.platform === "win32";

  return async (request: { url: string }): Promise<Response> => {
    const rawUrl = request.url;
    if (typeof rawUrl !== "string") {
      return textErrorResponse(400, "Invalid plugin asset URL");
    }
    if (rawUrl.includes("\0") || rawUrl.toLowerCase().includes("%00")) {
      return textErrorResponse(403, "Null byte in plugin asset URL");
    }

    const rawAfterScheme = rawUrl.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "");
    const rawNoQueryHash = rawAfterScheme.split(/[?#]/)[0] ?? "";
    const rawSlashIdx = rawNoQueryHash.indexOf("/");
    const rawPathPart = rawSlashIdx >= 0 ? rawNoQueryHash.slice(rawSlashIdx) : "";

    let decodedRawPath: string;
    try {
      decodedRawPath = decodeURIComponent(rawPathPart);
    } catch {
      return textErrorResponse(400, "Malformed percent-encoding in plugin URL");
    }
    if (decodedRawPath.includes("\0")) {
      return textErrorResponse(403, "Null byte in plugin asset URL");
    }

    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return textErrorResponse(400, `Invalid URL: ${rawUrl}`);
    }

    let hasHmr = false;
    if (parsed.searchParams.has("hmr")) {
      const hmrValues = parsed.searchParams.getAll("hmr");
      for (const val of hmrValues) {
        if (!/^\d+$/.test(val)) {
          return textErrorResponse(400, `Invalid hmr query parameter: ${val}`);
        }
      }
      hasHmr = true;
    }

    const rawTrimmed = decodedRawPath.startsWith("/")
      ? decodedRawPath.slice(1)
      : decodedRawPath;
    if (!rawTrimmed) {
      return textErrorResponse(404, "Plugin asset not found");
    }

    const firstSlash = rawTrimmed.indexOf("/");
    const pluginId = firstSlash >= 0 ? rawTrimmed.slice(0, firstSlash) : rawTrimmed;
    const relPath = firstSlash >= 0 ? rawTrimmed.slice(firstSlash + 1) : "";

    if (!isSafeVNextPluginSlug(pluginId)) {
      return textErrorResponse(403, "Invalid or reserved plugin identifier");
    }
    if (!relPath) {
      return textErrorResponse(404, "Plugin asset not found");
    }

    // Reject backslash, absolute paths, drive letters, and `..` traversal before resolving.
    if (
      relPath.includes("\\") ||
      relPath.startsWith("/") ||
      /^[a-zA-Z]:/.test(relPath)
    ) {
      return textErrorResponse(403, "Invalid plugin asset path");
    }
    const segments = relPath.split("/");
    for (const seg of segments) {
      if (seg === "..") {
        return textErrorResponse(403, "Path traversal outside plugin directory");
      }
      if (/^[a-zA-Z]:/.test(seg) || (caseInsensitive && seg.includes(":"))) {
        return textErrorResponse(403, "Drive letter or colon not permitted in plugin path");
      }
    }

    if (options.isPluginSwapping?.(pluginId)) {
      return textErrorResponse(503, "Plugin is reloading", {
        "retry-after": "1",
      });
    }

    const rawPluginDir = options.resolveVNextPluginDir?.(pluginId);
    if (!rawPluginDir) {
      return textErrorResponse(404, `Unknown plugin: ${pluginId}`);
    }

    let realPluginDir: string;
    try {
      realPluginDir = realpathSync(rawPluginDir);
    } catch {
      return textErrorResponse(404, `Plugin directory unavailable: ${pluginId}`);
    }

    const candidatePath = resolvePath(realPluginDir, relPath);
    if (!isStrictlyInsideDir(candidatePath, realPluginDir, caseInsensitive)) {
      return textErrorResponse(403, "Path traversal outside plugin directory");
    }

    let realTarget: string;
    try {
      realTarget = realpathSync(candidatePath);
    } catch {
      return textErrorResponse(404, "Plugin asset not found");
    }
    if (!isStrictlyInsideDir(realTarget, realPluginDir, caseInsensitive)) {
      return textErrorResponse(403, "Symlink escapes plugin directory");
    }

    try {
      const fileStat = await stat(realTarget);
      if (!fileStat.isFile()) {
        return textErrorResponse(
          fileStat.isDirectory() ? 403 : 404,
          fileStat.isDirectory()
            ? "Directory access is not allowed"
            : "Plugin asset not found",
        );
      }

      const mime =
        VNEXT_PLUGIN_MIME_BY_EXT[extname(realTarget).toLowerCase()] ??
        "application/octet-stream";
      const headers: Record<string, string> = {
        "content-type": mime,
        "content-length": String(fileStat.size),
        "access-control-allow-origin": "*",
        "cache-control": "no-store",
      };
      if (hasHmr) {
        headers["pragma"] = "no-cache";
        headers["expires"] = "0";
      }

      if (
        fileStat.size > VNEXT_PLUGIN_STREAM_THRESHOLD_BYTES &&
        typeof Readable.toWeb === "function"
      ) {
        const webStream = Readable.toWeb(
          createReadStream(realTarget),
        ) as unknown as BodyInit;
        return new Response(webStream, { status: 200, headers });
      }
      const bytes = await readFile(realTarget);
      headers["content-length"] = String(bytes.byteLength);
      return new Response(bytes, { status: 200, headers });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        return textErrorResponse(404, "Plugin asset not found");
      }
      if (code === "EISDIR") {
        return textErrorResponse(403, "Directory access is not allowed");
      }
      throw err;
    }
  };
}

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
  commandLine?: {
    getSwitchValue?(name: string): string;
    appendSwitch?(name: string, value?: string): void;
  };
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

export const LOCAL_SCHEME_PRIVILEGES: SchemeDefinition = {
  scheme: "local",
  ownerId: "y7nt-host",
  privileges: {
    standard: false,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    bypassCSP: true,
    allowServiceWorkers: true,
    stream: true,
  },
};

export const Y7NT_SCHEME_PRIVILEGES: SchemeDefinition = {
  scheme: "y7nt",
  ownerId: "y7nt-host",
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    bypassCSP: true,
    stream: true,
    codeCache: true,
  },
};

/**
 * Wraps frozen or getter-only Electron 40 objects without mutating them.
 * Always passes `rawTarget` as receiver to `Reflect.get` so native V8/N-API
 * getters never throw `Illegal invocation`.
 */
export function createSafeObjectProxy<T extends object>(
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

export interface InstallElectronBridgeOptions {
  rawElectron: LauncherElectronModuleLike;
  electronHost: ElectronHostInstance;
  electronCacheKey?: string;
  reqFn?: NodeRequire;
  allowedRoots: readonly string[];
  rootDir?: string;
  profileDir?: string;
  allowMediaOutsideRoots?: boolean;
  virtualAssets?: ReadonlyMap<string, { body: string; contentType: string }>;
  lazyVirtualAssets?: ReadonlyMap<
    string,
    () => Promise<{ body: string; contentType: string }>
  >;
  localVirtualAssets?: ReadonlyMap<
    string,
    { body: string | Uint8Array; contentType: string }
  >;
  perfBoost?: boolean;
  rendererCssBoost?: boolean;
  perfProfiler?: PerfProfiler;
  /** Resolves a vNext plugin ID to its on-disk directory for `y7nt://plugins/<id>/`. */
  resolveVNextPluginDir?: (pluginId: string) => string | undefined;
  /** Returns `true` while a plugin is mid-swap so assets aren't torn or 404'd. */
  isPluginSwapping?: (pluginId: string) => boolean;
  createLocalHandler?: (options: {
    allowedRoots: readonly string[];
    rootDir?: string;
    profileDir?: string;
    allowMediaOutsideRoots?: boolean;
    platform?: NodeJS.Platform;
    virtualAssets?: ReadonlyMap<
      string,
      { body: string | Uint8Array; contentType: string }
    >;
  }) => (req: Request) => Promise<Response>;
  compatHooks: Map<string, CompatPluginHooks>;
  ipcInterceptor?: LiveIpcInterceptor;
  logBoot: BootLogger;
  addCleanup: (fn: () => void) => void;
}

function appendFetchSchemesSwitch(app: LauncherAppLike | undefined): void {
  const cli = app?.commandLine;
  if (!cli || typeof cli.appendSwitch !== "function") return;
  try {
    const existingRaw =
      typeof cli.getSwitchValue === "function"
        ? cli.getSwitchValue("fetch-schemes")
        : "";
    const schemes = new Set<string>();
    if (typeof existingRaw === "string" && existingRaw.length > 0) {
      for (const part of existingRaw.split(",")) {
        const trimmed = part.trim();
        if (trimmed) schemes.add(trimmed);
      }
    }
    schemes.add("local");
    schemes.add("y7nt");
    cli.appendSwitch("fetch-schemes", [...schemes].join(","));
  } catch {
    // Non-fatal if commandLine switch is unavailable or frozen
  }
}

export function installElectronBridge(options: InstallElectronBridgeOptions): void {
  const {
    rawElectron,
    electronHost,
    electronCacheKey,
    reqFn,
    allowedRoots,
    rootDir,
    profileDir,
    allowMediaOutsideRoots = false,
    virtualAssets,
    lazyVirtualAssets,
    localVirtualAssets,
    perfBoost = true,
    rendererCssBoost = false,
    perfProfiler,
    compatHooks,
    ipcInterceptor,
    logBoot,
    addCleanup,
  } = options;

  let mergedLocalVirtualAssets:
    | ReadonlyMap<string, { body: string | Uint8Array; contentType: string }>
    | undefined = virtualAssets;
  if (localVirtualAssets && localVirtualAssets.size > 0) {
    const merged = new Map<
      string,
      { body: string | Uint8Array; contentType: string }
    >();
    if (virtualAssets) {
      for (const [k, v] of virtualAssets) merged.set(k, v);
    }
    for (const [k, v] of localVirtualAssets) merged.set(k, v);
    mergedLocalVirtualAssets = merged;
  }

  const localHandler = options.createLocalHandler
    ? options.createLocalHandler({
        allowedRoots,
        rootDir,
        profileDir,
        allowMediaOutsideRoots,
        platform: process.platform,
        virtualAssets: mergedLocalVirtualAssets,
      })
    : createSafeAssetHandler({ allowedRoots, virtualAssets });
  const baseY7ntHandler = createSafeAssetHandler({ allowedRoots, virtualAssets });
  const vnextPluginsHandler = createVNextPluginsHandler({
    resolveVNextPluginDir: options.resolveVNextPluginDir,
    isPluginSwapping: options.isPluginSwapping,
  });
  const y7ntHandler = async (req: { url: string }): Promise<Response> => {
    if (typeof req.url === "string" && /^y7nt:\/\/plugins(?:[/?#]|$)/i.test(req.url)) {
      return vnextPluginsHandler(req);
    }
    if (lazyVirtualAssets && lazyVirtualAssets.size > 0) {
      try {
        const parsed = new URL(req.url);
        const key = `${parsed.hostname}${parsed.pathname}`.replace(/^\/+/, "");
        const loader = lazyVirtualAssets.get(key);
        if (loader) {
          const asset = await loader();
          return new Response(asset.body, {
            status: 200,
            headers: {
              "content-type": asset.contentType,
              "access-control-allow-origin": "*",
              "cache-control": "no-store",
            },
          });
        }
      } catch {
        // Fall through to standard safe asset handler
      }
    }
    return baseY7ntHandler(req);
  };

  appendFetchSchemesSwitch(rawElectron.app);

  const protocolHookedSessions = new WeakSet<object>();
  const settingsNotifiedWindows = new WeakSet<object>();
  const cssBoostedWindows = new WeakSet<object>();
  const explicitNoThrottleWindows = new WeakSet<object>();
  const hookedWindows = new WeakSet<object>();

  const UNTHROTTLED_ROLES = new Set([
    "main",
    "chat",
    "tray-notification",
    "tray-menu",
  ]);
  const THROTTLE_ELIGIBLE_ROLES = new Set([
    "settings",
    "image-viewer",
    "devtools",
    "login",
  ]);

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
          if (!electronHost.schemes.isFlushed() && !rawElectron.app?.isReady?.()) {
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
              y7ntHandler({ url: req.url }),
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
      const cachedWcId = wc.id;
      electronHost.ipc.attachWebContents(wc);

      const applyBackgroundThrottling = (role: string) => {
        if (!perfBoost) return;
        try {
          const setThrottle = (
            wc as { setBackgroundThrottling?: (allowed: boolean) => void }
          ).setBackgroundThrottling;
          if (typeof setThrottle !== "function") return;
          if (UNTHROTTLED_ROLES.has(role)) {
            setThrottle.call(wc, false);
          } else if (
            THROTTLE_ELIGIBLE_ROLES.has(role) &&
            !explicitNoThrottleWindows.has(win)
          ) {
            setThrottle.call(wc, true);
          }
          // Preserve QQNT's native setting for "other" windows (#/blank pool,
          // lightWindow, hiddenWindow, exBaseEmptyWindow, AV call windows) and
          // any window explicitly created with backgroundThrottling: false.
        } catch {
          // Safe optional Electron API
        }
      };

      const maybeApplyCssBoost = (role: string) => {
        if (!rendererCssBoost || cssBoostedWindows.has(win)) return;
        if (role !== "main" && role !== "chat") return;
        try {
          const insertCss = (wc as { insertCSS?: (css: string) => unknown }).insertCSS;
          if (typeof insertCss === "function") {
            cssBoostedWindows.add(win);
            void Promise.resolve(insertCss.call(wc, SAFE_CSS_BOOST)).catch(() => {});
          }
        } catch {
          // Ignore destroyed window race
        }
      };

      let navDetached = false;
      const detachNavListeners = () => {
        if (navDetached) return;
        navDetached = true;
        wc.removeListener?.("dom-ready", maybeNotifySettings);
        wc.removeListener?.("did-navigate", maybeNotifySettings);
        wc.removeListener?.("did-navigate-in-page", maybeNotifySettings);
      };

      const maybeNotifySettings = () => {
        try {
          if (wc.isDestroyed()) {
            detachNavListeners();
            return;
          }
          const url = wc.getURL();
          const title = wc.getTitle();
          if (!url && !title) return;
          const role = classifyDetailedWindowRole(url, title);
          applyBackgroundThrottling(role);
          maybeApplyCssBoost(role);
          if (!settingsNotifiedWindows.has(win) && role === "settings") {
            settingsNotifiedWindows.add(win);
            for (const [slug, hooks] of compatHooks) {
              if (typeof hooks.onSettingWindowCreated !== "function") continue;
              if (perfProfiler?.shouldSkipPlugin(slug)) continue;
              const t0 = perfProfiler ? performance.now() : 0;
              try {
                void hooks.onSettingWindowCreated(win);
              } catch (err) {
                logBoot(
                  "ERROR",
                  `Compat plugin "${slug}" threw in onSettingWindowCreated: ${err instanceof Error ? err.message : String(err)}`,
                );
              } finally {
                if (perfProfiler) {
                  perfProfiler.recordPluginTiming(
                    slug,
                    performance.now() - t0,
                    "onSettingWindowCreated",
                  );
                }
              }
            }
          }
          const cssDone =
            !rendererCssBoost || cssBoostedWindows.has(win) || role === "settings";
          if (settingsNotifiedWindows.has(win) && cssDone) {
            detachNavListeners();
          }
        } catch {
          // Ignore destroyed window race
        }
      };

      let alreadyDestroyed = false;
      try {
        alreadyDestroyed = Boolean(wc.isDestroyed());
      } catch {
        alreadyDestroyed = true;
      }

      if (alreadyDestroyed) {
        ipcInterceptor?.cleanupWindow(cachedWcId);
      } else {
        // Evaluate immediately only if URL or title is already populated;
        // otherwise wait for dom-ready / did-navigate instead of always seeing role="other".
        try {
          const initUrl = wc.getURL();
          const initTitle = wc.getTitle();
          if (initUrl || initTitle) {
            applyBackgroundThrottling(classifyDetailedWindowRole(initUrl, initTitle));
          }
        } catch {
          // Ignore optional Electron API errors
        }

        const onDestroyed = () => {
          detachNavListeners();
          wc.removeListener?.("destroyed", onDestroyed);
          ipcInterceptor?.cleanupWindow(cachedWcId);
        };
        wc.on("dom-ready", maybeNotifySettings);
        wc.on("did-navigate", maybeNotifySettings);
        wc.on("did-navigate-in-page", maybeNotifySettings);
        wc.on("destroyed", onDestroyed);
        if (ipcInterceptor && ipcInterceptor.getListenerCount() > 0) {
          ipcInterceptor.interceptWindowSession(cachedWcId);
        }
      }
    }

    electronHost.windows.trackWindow(win);

    for (const [slug, hooks] of compatHooks) {
      if (typeof hooks.onBrowserWindowCreated !== "function") continue;
      if (perfProfiler?.shouldSkipPlugin(slug)) continue;
      const t0 = perfProfiler ? performance.now() : 0;
      try {
        void hooks.onBrowserWindowCreated(win);
      } catch (err) {
        logBoot(
          "ERROR",
          `Compat plugin "${slug}" threw in onBrowserWindowCreated: ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        if (perfProfiler) {
          perfProfiler.recordPluginTiming(
            slug,
            performance.now() - t0,
            "onBrowserWindowCreated",
          );
        }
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
      addCleanup(() => {
        rawElectron.app?.removeListener?.(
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
          for (const [slug, hooks] of compatHooks) {
            if (typeof hooks.onBrowserWindowCreating !== "function") continue;
            if (perfProfiler?.shouldSkipPlugin(slug)) continue;
            const t0 = perfProfiler ? performance.now() : 0;
            try {
              hooks.onBrowserWindowCreating(args[0]);
            } catch (err) {
              logBoot(
                "ERROR",
                `Compat plugin "${slug}" threw in onBrowserWindowCreating: ${err instanceof Error ? err.message : String(err)}`,
              );
            } finally {
              if (perfProfiler) {
                perfProfiler.recordPluginTiming(
                  slug,
                  performance.now() - t0,
                  "onBrowserWindowCreating",
                );
              }
            }
          }
          const win = Reflect.construct(
            target,
            args,
            newTarget,
          ) as LauncherBrowserWindowLike;
          const rawOpts = args[0] as
            | { webPreferences?: { backgroundThrottling?: boolean } }
            | undefined;
          if (rawOpts?.webPreferences?.backgroundThrottling === false) {
            explicitNoThrottleWindows.add(win);
          }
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
  if (proxiedBrowserWindow) electronOverrides.BrowserWindow = proxiedBrowserWindow;
  if (proxiedProtocol) electronOverrides.protocol = proxiedProtocol;
  if (proxiedApp) electronOverrides.app = proxiedApp;

  const cachedElectronProxy = createSafeObjectProxy(
    rawElectron,
    electronOverrides,
    { bindMethods: false },
  );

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
    addCleanup(() => {
      if (moduleInternal._load === patchedModuleLoad) {
        moduleInternal._load = originalModuleLoad;
      }
    });
  } catch (err) {
    logBoot("WARN", `Failed to patch Module._load: ${formatErrorDetail(err)}`);
  }

  if (electronCacheKey && reqFn?.cache?.[electronCacheKey]) {
    try {
      const origModuleEntry = reqFn.cache[electronCacheKey]!;
      const proxiedModuleEntry = createSafeObjectProxy(
        origModuleEntry,
        { exports: cachedElectronProxy },
        { bindMethods: false },
      );
      reqFn.cache[electronCacheKey] = proxiedModuleEntry;
      addCleanup(() => {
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

  logBoot(
    "INFO",
    "Installed Layer 2 Electron 40 proxies (BrowserWindow, protocol, app, Module._load)",
  );
}

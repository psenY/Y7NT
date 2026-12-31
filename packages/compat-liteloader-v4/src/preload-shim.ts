/**
 * Sandbox-safe LiteLoader preload shim factory.
 *
 * Generates a deeply frozen `globalThis.LiteLoader` metadata snapshot and an
 * inline Electron 40 preload source snippet with:
 * - ZERO synchronous XHR (`XMLHttpRequest`)
 * - ZERO synchronous IPC (`ipcRenderer.sendSync`)
 * - ZERO dynamic `require()` calls inside the generated sandbox script
 *
 * Clean-room MIT implementation.
 */

import type { LiteLoaderPluginRecord } from "./manifest-v4";

export interface LiteLoaderVersions {
  qqnt: string;
  liteloader: string;
  node: string;
  chrome: string;
  electron: string;
  y7nt: string;
}

export interface LiteLoaderHostPaths {
  root: string;
  profile: string;
  data: string;
  plugins: string;
}

export interface LiteLoaderPluginSnapshotEntry {
  manifest: LiteLoaderPluginRecord["manifest"];
  disabled: boolean;
  incompatible: boolean;
  path: LiteLoaderPluginRecord["path"];
}

export interface LiteLoaderAsyncConfigApi {
  get<T = Record<string, unknown>>(slug: string, defaultConfig?: T): Promise<T>;
  set<T = Record<string, unknown>>(slug: string, newConfig: T): Promise<void>;
}

export type LiteLoaderDeleteFlags =
  | boolean
  | readonly [boolean, boolean]
  | { self?: boolean; data?: boolean; delete_self?: boolean; delete_data?: boolean };

export interface LiteLoaderAsyncPluginApi {
  install(pluginZipPath: string): Promise<boolean>;
  /**
   * Queues or immediately executes plugin deletion.
   * Matches official LLQQNT 1.4.1 3-arg signature `(slug, [self, data], now)`
   * while remaining backward-compatible with boolean 2-arg callers.
   */
  delete(slug: string, flags?: LiteLoaderDeleteFlags, now?: boolean): Promise<boolean>;
  uninstall(slug: string, removeData?: boolean): Promise<boolean>;
  /**
   * Matches official LLQQNT 1.4.1 polarity (`src/main/store.js:70-76`):
   * `disabled=true` removes from `disabled_plugins` (enables);
   * `disabled=false` adds to `disabled_plugins` (disables).
   */
  disable(slug: string, disabled?: boolean): Promise<boolean>;
}

export interface LiteLoaderAsyncApi {
  config: LiteLoaderAsyncConfigApi;
  plugin: LiteLoaderAsyncPluginApi;
  openExternal(url: string): Promise<boolean>;
  openPath(targetPath: string): Promise<boolean>;
}

export interface LiteLoaderSnapshot {
  readonly versions: Readonly<LiteLoaderVersions>;
  readonly os: Readonly<{ platform: NodeJS.Platform }>;
  readonly package: Readonly<{
    liteloader: Readonly<{
      name: string;
      version: string;
      repository?: Readonly<{ url: string }>;
    }>;
    qqnt: Readonly<{ version: string; buildVersion?: string } & Readonly<Record<string, unknown>>>;
  }>;
  readonly path: Readonly<LiteLoaderHostPaths>;
  readonly plugins: Readonly<Record<string, Readonly<LiteLoaderPluginSnapshotEntry>>>;
  readonly api: Readonly<LiteLoaderAsyncApi>;
}

export interface CreateLiteLoaderSnapshotOptions {
  versions?: Partial<LiteLoaderVersions>;
  platform?: NodeJS.Platform;
  paths: LiteLoaderHostPaths;
  plugins?: readonly LiteLoaderPluginRecord[];
  /** Optional sanitized QQNT `package.json` metadata (preserves `buildVersion`, etc.). */
  qqPackage?: Readonly<Record<string, unknown>>;
  /**
   * Optional async invoke transport used by `api.config` / `api.plugin`.
   * Defaults to throwing a clear error if invoked without a host bridge.
   */
  invoke?: <T = unknown>(channel: string, ...args: unknown[]) => Promise<T>;
  /** IPC channel prefix for async LiteLoader bridge calls (default: `"y7nt:ll:"`). */
  channelPrefix?: string;
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value !== "object" || value === null) return value;
  const obj = value as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  for (const key of Object.keys(obj)) {
    const child = (obj as Record<string, unknown>)[key];
    deepFreeze(child, seen);
  }
  return Object.freeze(obj) as T;
}

function clonePluginEntries(
  plugins: readonly LiteLoaderPluginRecord[],
): Record<string, LiteLoaderPluginSnapshotEntry> {
  const out: Record<string, LiteLoaderPluginSnapshotEntry> = {};
  for (const rec of plugins) {
    out[rec.manifest.slug] = {
      manifest: structuredClone(rec.manifest),
      disabled: rec.disabled,
      incompatible: rec.incompatible,
      path: {
        plugin: rec.path.plugin,
        data: rec.path.data,
        injects: { ...rec.path.injects },
      },
    };
  }
  return out;
}

/**
 * Builds a deeply frozen `LiteLoader` metadata snapshot with purely async APIs
 * (0 sync XHR, 0 `sendSync`).
 */
export function createLiteLoaderSnapshot(
  options: CreateLiteLoaderSnapshotOptions,
): LiteLoaderSnapshot {
  const prefix = options.channelPrefix ?? "y7nt:ll:";
  const invoke =
    options.invoke ??
    (async () => {
      throw new Error("LiteLoader async IPC bridge is not attached in this runtime");
    });

  const versions: LiteLoaderVersions = {
    qqnt: options.versions?.qqnt ?? "0.0.0",
    liteloader: options.versions?.liteloader ?? "4.0.0-y7nt-compat",
    node: options.versions?.node ?? process.versions.node ?? "0.0.0",
    chrome: options.versions?.chrome ?? process.versions.chrome ?? "0.0.0",
    electron: options.versions?.electron ?? process.versions.electron ?? "0.0.0",
    y7nt: options.versions?.y7nt ?? "0.1.0",
  };

  const platform = options.platform ?? process.platform;
  const pluginEntries = clonePluginEntries(options.plugins ?? []);

  const snapshot: LiteLoaderSnapshot = {
    versions,
    os: { platform },
    package: {
      liteloader: {
        name: "LiteLoaderQQNT (Y7NT Compat v4)",
        version: versions.liteloader,
        repository: { url: "https://github.com/psenY/Y7NT" },
      },
      qqnt: {
        ...(options.qqPackage ?? {}),
        version: versions.qqnt,
      },
    },
    path: {
      root: options.paths.root,
      profile: options.paths.profile,
      data: options.paths.data,
      plugins: options.paths.plugins,
    },
    plugins: pluginEntries,
    api: {
      config: {
        get: <T = Record<string, unknown>>(slug: string, defaultConfig?: T) =>
          invoke<T>(`${prefix}config:get`, slug, defaultConfig ?? {}),
        set: <T = Record<string, unknown>>(slug: string, newConfig: T) =>
          invoke<void>(`${prefix}config:set`, slug, newConfig),
      },
      plugin: {
        install: (pluginZipPath: string) =>
          invoke<boolean>(`${prefix}plugin:install`, pluginZipPath),
        delete: (slug: string, flags?: LiteLoaderDeleteFlags, now = false) =>
          invoke<boolean>(`${prefix}plugin:delete`, slug, flags, Boolean(now)),
        uninstall: (slug: string, removeData = false) =>
          invoke<boolean>(`${prefix}plugin:uninstall`, slug, removeData),
        disable: (slug: string, disabled?: boolean) =>
          invoke<boolean>(`${prefix}plugin:disable`, slug, disabled),
      },
      openExternal: (url: string) =>
        invoke<boolean>(`${prefix}shell:openExternal`, url),
      openPath: (targetPath: string) =>
        invoke<boolean>(`${prefix}shell:openPath`, targetPath),
    },
  };

  return deepFreeze(snapshot);
}

/**
 * Serializes only the pure data portion of a snapshot (safe for JSON embedding
 * inside Electron 40 sandboxed preload bundles).
 */
export function serializeLiteLoaderData(
  options: Omit<CreateLiteLoaderSnapshotOptions, "invoke">,
): string {
  const snap = createLiteLoaderSnapshot(options);
  return JSON.stringify({
    versions: snap.versions,
    os: snap.os,
    package: snap.package,
    path: snap.path,
    plugins: snap.plugins,
  });
}

/**
 * Generates a self-contained inline JavaScript preload shim that exposes a
 * frozen `LiteLoader` object using async `ipcRenderer.invoke` exclusively.
 *
 * Designed for Electron 40 `registerPreloadScript({ type: "frame" })` bundles:
 * contains zero `XMLHttpRequest`, zero `sendSync`, and zero dynamic `require`.
 */
export function generatePreloadShimSource(
  options: Omit<CreateLiteLoaderSnapshotOptions, "invoke">,
): string {
  const serialized = serializeLiteLoaderData(options);
  const prefix = JSON.stringify(options.channelPrefix ?? "y7nt:ll:");

  return `(function (globalScope, electronApi) {
  "use strict";
  const DATA = ${serialized};
  const PREFIX = ${prefix};
  const invoke = function (channel) {
    const args = Array.prototype.slice.call(arguments, 1);
    if (!electronApi || !electronApi.ipcRenderer || typeof electronApi.ipcRenderer.invoke !== "function") {
      return Promise.reject(new Error("LiteLoader async IPC bridge unavailable"));
    }
    return electronApi.ipcRenderer.invoke.apply(electronApi.ipcRenderer, [channel].concat(args));
  };
  function deepFreeze(value) {
    if (typeof value !== "object" || value === null) return value;
    const keys = Object.keys(value);
    for (let i = 0; i < keys.length; i++) {
      deepFreeze(value[keys[i]]);
    }
    return Object.freeze(value);
  }
  const liteLoader = deepFreeze({
    versions: DATA.versions,
    os: DATA.os,
    package: DATA.package,
    path: DATA.path,
    plugins: DATA.plugins,
    api: {
      config: {
        get: function (slug, defaultConfig) {
          return invoke(PREFIX + "config:get", slug, defaultConfig || {});
        },
        set: function (slug, newConfig) {
          return invoke(PREFIX + "config:set", slug, newConfig);
        },
      },
      plugin: {
        install: function (pluginZipPath) {
          return invoke(PREFIX + "plugin:install", pluginZipPath);
        },
        delete: function (slug, flags, now) {
          return invoke(PREFIX + "plugin:delete", slug, flags, Boolean(now));
        },
        uninstall: function (slug, removeData) {
          return invoke(PREFIX + "plugin:uninstall", slug, Boolean(removeData));
        },
        disable: function (slug, disabled) {
          return invoke(PREFIX + "plugin:disable", slug, disabled);
        },
      },
      openExternal: function (url) {
        return invoke(PREFIX + "shell:openExternal", url);
      },
      openPath: function (targetPath) {
        return invoke(PREFIX + "shell:openPath", targetPath);
      },
    },
  });
  if (electronApi && electronApi.contextBridge && typeof electronApi.contextBridge.exposeInMainWorld === "function") {
    try {
      electronApi.contextBridge.exposeInMainWorld("LiteLoader", liteLoader);
      return;
    } catch (_err) {
      // Fallback when contextIsolation is disabled in a legacy window
    }
  }
  Object.defineProperty(globalScope, "LiteLoader", {
    value: liteLoader,
    writable: false,
    configurable: false,
    enumerable: true,
  });
})(globalThis, typeof electron !== "undefined" ? electron : undefined);
`;
}

/**
 * Installs a frozen `LiteLoader` snapshot directly onto a target global object
 * (convenient for isolated VM/test harnesses without Electron).
 */
export function installLiteLoaderSnapshot(
  target: Record<string, unknown>,
  options: CreateLiteLoaderSnapshotOptions,
): LiteLoaderSnapshot {
  const snapshot = createLiteLoaderSnapshot(options);
  Object.defineProperty(target, "LiteLoader", {
    value: snapshot,
    writable: false,
    configurable: true,
    enumerable: true,
  });
  return snapshot;
}

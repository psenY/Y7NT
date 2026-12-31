/**
 * LLQQNT v4 compatibility loader: plugin discovery, `globalThis.LiteLoader`,
 * safe zip/folder installer, `ipcMain` handlers (`y7nt:ll:*` and
 * `y7nt:settings:*`), and strict `installVueHelper` gating.
 */

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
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
import type { RuntimeMode } from "@y7nt/sdk";

import type {
  LauncherBrowserWindowLike,
  LauncherElectronModuleLike,
} from "./electron-bridge";
import type { BundlePluginEntry } from "./preload-bundle";
import {
  atomicWriteFile,
  atomicWriteFileAsync,
  DEFAULT_USER_CONFIG,
  formatErrorDetail,
  loadUserConfig,
  readJsonFile,
  saveUserConfig,
  Y7NT_VERSION,
  type BootLogger,
  type RuntimeStateController,
  type Y7NTUserConfig,
} from "./runtime-state";
import type { PerfSnapshot } from "../runtime/perf-profiler";

const SAFE_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const SKIPPED_COMPAT_SLUGS = new Set(["ipc_interceptor", "qwqnt-ipc-interceptor"]);
const SKIPPED_COMPAT_DIRS = new Set(["qwqnt-ipc-interceptor"]);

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
    thumb?: string | null;
    thumbnail?: string | null;
    dependencies?: string[];
    permissions?: string[];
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
  onBrowserWindowCreating?: (options: unknown) => unknown;
  onBrowserWindowCreated?: (window: LauncherBrowserWindowLike) => unknown;
  onSettingWindowCreated?: (window: LauncherBrowserWindowLike) => unknown;
  onLogin?: (uid: string) => unknown;
}

export interface CompatModuleExports {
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
    rootDir?: string;
    profileDir?: string;
    allowMediaOutsideRoots?: boolean;
    platform?: NodeJS.Platform;
    virtualAssets?: ReadonlyMap<string, { body: string | Uint8Array; contentType: string }>;
  }): (req: Request) => Promise<Response>;
}

export interface PluginInstallResult {
  ok: boolean;
  slug?: string;
  name?: string;
  version?: string;
  restartRequired?: boolean;
  error?: string;
}

export interface LiteLoaderDataSnapshot {
  versions: Record<string, string>;
  os: { platform: string };
  package: {
    liteloader: { name: string; version: string; repository?: { url: string } };
    qqnt: Record<string, unknown> & { version: string; buildVersion?: string };
  };
  path: { root: string; profile: string; data: string; plugins: string };
  plugins: Record<string, Record<string, unknown>>;
}

export function readSanitizedQqPackage(
  pkgJsonPath: string,
  fallbackVersion = "0.0.0",
): Record<string, unknown> & { version: string; buildVersion?: string } {
  const raw = readJsonFile<unknown>(pkgJsonPath, {});
  const out: Record<string, unknown> = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (
        typeof v === "string" ||
        typeof v === "number" ||
        typeof v === "boolean" ||
        v === null
      ) {
        out[k] = v;
      }
    }
  }
  const version =
    typeof out.version === "string" && out.version.length > 0
      ? out.version
      : fallbackVersion;
  out.version = version;
  return out as Record<string, unknown> & { version: string; buildVersion?: string };
}

export interface ParsedDeleteFlags {
  deleteSelf: boolean;
  deleteData: boolean;
}

export function parseDeleteFlags(flags: unknown): ParsedDeleteFlags {
  if (flags === undefined || flags === null) {
    // Official LLQQNT 1.4.1 default: [true, false]
    return { deleteSelf: true, deleteData: false };
  }
  if (Array.isArray(flags)) {
    // [self, data] — note: [false, false] explicitly means NO deletion!
    return {
      deleteSelf: Boolean(flags[0]),
      deleteData: Boolean(flags[1]),
    };
  }
  if (typeof flags === "boolean") {
    // Backward-compatible with Y7NT 2-arg callers (slug, removeData)
    return {
      deleteSelf: true,
      deleteData: flags,
    };
  }
  if (typeof flags === "object") {
    const rec = flags as Record<string, unknown>;
    return {
      deleteSelf: Boolean(rec.delete_self ?? rec.self),
      deleteData: Boolean(rec.delete_data ?? rec.data),
    };
  }
  return { deleteSelf: false, deleteData: false };
}

function safeRemoveJailedDir(targetPath: string, jailRoot: string): boolean {
  if (!targetPath || !jailRoot) return false;
  const resolvedTarget = resolve(targetPath);
  const resolvedRoot = resolve(jailRoot);
  if (resolvedTarget.toLowerCase() === resolvedRoot.toLowerCase()) return false;
  if (!isPathWithinRoots(resolvedTarget, [resolvedRoot])) return false;
  if (!existsSync(resolvedTarget)) return true;
  rmSync(resolvedTarget, { recursive: true, force: true });
  return true;
}

function executePendingPluginDeletions(options: {
  llConfigPath: string;
  llConfig: LiteLoaderConfigFile;
  pluginsDir: string;
  dataDir: string;
  logBoot: BootLogger;
}): LiteLoaderConfigFile {
  const { llConfigPath, llConfig, pluginsDir, dataDir, logBoot } = options;
  const rawDeleting = llConfig.deleting_plugins;
  if (!rawDeleting || typeof rawDeleting !== "object" || Array.isArray(rawDeleting)) {
    return llConfig;
  }
  const entries = Object.entries(rawDeleting);
  if (entries.length === 0) return llConfig;

  const remaining: Record<string, unknown> = { ...rawDeleting };
  const disabledSet = new Set<string>(
    Array.isArray(llConfig.disabled_plugins) ? llConfig.disabled_plugins : [],
  );
  let mutated = false;

  for (const [slug, rawEntry] of entries) {
    if (!isSafePluginSlug(slug)) {
      logBoot("WARN", `Skipped unsafe deleting_plugins entry "${slug}"`);
      delete remaining[slug];
      mutated = true;
      continue;
    }
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      delete remaining[slug];
      mutated = true;
      continue;
    }
    const rec = rawEntry as Record<string, unknown>;
    const pluginPath =
      typeof rec.plugin_path === "string" && rec.plugin_path.length > 0
        ? rec.plugin_path
        : join(pluginsDir, slug);
    const dataPath =
      typeof rec.data_path === "string" && rec.data_path.length > 0
        ? rec.data_path
        : join(dataDir, slug);
    const deleteSelf =
      rec.delete_self !== undefined
        ? Boolean(rec.delete_self)
        : rec.self !== undefined
          ? Boolean(rec.self)
          : Boolean(rec.plugin_path);
    const deleteData =
      rec.delete_data !== undefined
        ? Boolean(rec.delete_data)
        : rec.data !== undefined
          ? Boolean(rec.data)
          : Boolean(rec.data_path);

    let failed = false;
    if (deleteSelf) {
      try {
        const ok = safeRemoveJailedDir(pluginPath, pluginsDir);
        if (!ok) {
          logBoot("WARN", `Blocked unsafe plugin deletion path for "${slug}": ${pluginPath}`);
          failed = true;
        } else {
          logBoot("INFO", `Deleted queued plugin directory for "${slug}"`);
        }
      } catch (err) {
        logBoot("ERROR", `Failed to delete plugin directory for "${slug}": ${formatErrorDetail(err)}`);
        failed = true;
      }
    }
    if (deleteData) {
      try {
        const ok = safeRemoveJailedDir(dataPath, dataDir);
        if (!ok) {
          logBoot("WARN", `Blocked unsafe plugin data deletion path for "${slug}": ${dataPath}`);
          failed = true;
        } else {
          logBoot("INFO", `Deleted queued plugin data for "${slug}"`);
        }
      } catch (err) {
        logBoot("ERROR", `Failed to delete plugin data for "${slug}": ${formatErrorDetail(err)}`);
        failed = true;
      }
    }

    if (!failed) {
      delete remaining[slug];
      if (deleteSelf) disabledSet.delete(slug);
      mutated = true;
    }
  }

  if (!mutated) return llConfig;
  const updated: LiteLoaderConfigFile = {
    ...llConfig,
    disabled_plugins: [...disabledSet],
    deleting_plugins: remaining,
  };
  try {
    atomicWriteFile(llConfigPath, JSON.stringify(updated, null, 2));
  } catch (err) {
    logBoot("WARN", `Failed to persist config.json after deleting_plugins cleanup: ${formatErrorDetail(err)}`);
  }
  return updated;
}

export function pathToLocalUrl(filePath: string): string {
  return pathToFileURL(filePath).href.replace(/^file:/i, "local:");
}

export function isSafePluginSlug(slug: string): boolean {
  if (!slug || !SAFE_SLUG_RE.test(slug)) return false;
  if (
    slug === "." ||
    slug === ".." ||
    slug.includes("..") ||
    slug.includes("/") ||
    slug.includes("\\")
  ) {
    return false;
  }
  return true;
}

export function isPathWithinRoots(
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

export function isSkippedCompatPlugin(rec: CompatPluginRecord): boolean {
  if (SKIPPED_COMPAT_SLUGS.has(rec.manifest.slug)) return true;
  const baseName = rec.path.plugin.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  return SKIPPED_COMPAT_DIRS.has(baseName);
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

function hasVueHookPermission(rec: CompatPluginRecord): boolean {
  const perms = rec.manifest.permissions;
  if (Array.isArray(perms) && perms.includes("vue-hook")) {
    return true;
  }
  const rawManifest = readJsonFile<{ permissions?: unknown }>(
    join(rec.path.plugin, "manifest.json"),
    {},
  );
  return (
    Array.isArray(rawManifest.permissions) &&
    rawManifest.permissions.includes("vue-hook")
  );
}

/**
 * Discovers LLQQNT v4 plugins, builds `LiteLoader` metadata, gates
 * `installVueHelper` strictly on enabled plugins, and prepares bundle entries.
 */
export function discoverCompatPlugins(options: {
  compatMod?: CompatModuleExports;
  profileRoot: string;
  pluginsDir: string;
  dataDir: string;
  liteLoaderRoot: string;
  qqVersion: string;
  qqPackage?: Record<string, unknown>;
  logBoot: BootLogger;
}): {
  llConfigPath: string;
  discovery: {
    plugins: CompatPluginRecord[];
    warnings: Array<{ dir: string; reason: string }>;
  };
  enabledCompatRecords: CompatPluginRecord[];
  loadedSkipped: { skippedPlugins: string[] };
  liteLoaderData: LiteLoaderDataSnapshot;
  bundlePluginEntries: BundlePluginEntry[];
  installVueHelper: boolean;
} {
  const {
    compatMod,
    profileRoot,
    pluginsDir,
    dataDir,
    liteLoaderRoot,
    qqVersion,
    qqPackage,
    logBoot,
  } = options;

  const llConfigPath = join(dataDir, "LiteLoader", "config.json");
  const initialLlConfig = readJsonFile<LiteLoaderConfigFile>(llConfigPath, {
    enable_plugins: true,
    disabled_plugins: [],
    deleting_plugins: {},
  });
  const llConfig = executePendingPluginDeletions({
    llConfigPath,
    llConfig: initialLlConfig,
    pluginsDir,
    dataDir,
    logBoot,
  });
  const enablePlugins = llConfig.enable_plugins !== false;
  const disabledSet = new Set<string>(
    Array.isArray(llConfig.disabled_plugins) ? llConfig.disabled_plugins : [],
  );

  const discovery = compatMod
    ? compatMod.discoverLiteLoaderPlugins(pluginsDir, dataDir, {
        platform: process.platform,
        disabledSlugs: disabledSet,
        virtualDependencies: new Set(["ipc_interceptor"]),
      })
    : { plugins: [] as CompatPluginRecord[], warnings: [] };

  for (const warn of discovery.warnings) {
    logBoot("WARN", `Compat plugin discovery warning (${warn.dir}): ${warn.reason}`);
  }

  const liteLoaderPluginsMap: Record<string, Record<string, unknown>> = {};
  const enabledCompatRecords: CompatPluginRecord[] = [];
  const skippedPlugins: string[] = [];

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
        plugin: profileRoot,
        data: join(dataDir, "ipc_interceptor"),
        injects: { main: null, preload: null, renderer: null },
      },
    };
  }

  const liteLoaderData: LiteLoaderDataSnapshot = {
    versions: {
      qqnt: qqVersion,
      // Major 4 ("4.0.0-y7nt-compat") satisfies semver >= 1.2.0 checks (e.g. CheckUpdateModule).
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
        repository: { url: "https://github.com/psenY/Y7NT" },
      },
      qqnt: {
        ...(qqPackage ?? {}),
        version: qqVersion,
      },
    },
    path: {
      root: liteLoaderRoot,
      profile: profileRoot,
      data: dataDir,
      plugins: pluginsDir,
    },
    plugins: liteLoaderPluginsMap,
  };

  // Gate `installVueHelper` on enabled plugins with explicit
  // `permissions: ["vue-hook"]` OR renderer source referencing `__VUE__`,
  // `onVueComponentMount`, or `onVueComponentUnmount`.
  const bundlePluginEntries: BundlePluginEntry[] = [];
  let installVueHelper = false;

  for (const rec of enabledCompatRecords) {
    if (hasVueHookPermission(rec)) {
      installVueHelper = true;
    }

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
      if (!installVueHelper) {
        try {
          const rendererText = readFileSync(rec.path.injects.renderer, "utf8");
          if (
            rendererText.includes("__VUE__") ||
            rendererText.includes("onVueComponentMount") ||
            rendererText.includes("onVueComponentUnmount")
          ) {
            installVueHelper = true;
          }
        } catch {
          // Ignore renderer scan failure
        }
      }
    }
    if (preloadSource !== undefined || rendererUrl !== undefined) {
      let thumbUrl: string | undefined;
      // Support non-standard `thumbnail` alias used by 8/89 official registry plugins
      // (Nostalgic, Brevity-btn, OneBotApi-JS, 5 Chronocat repos); canonical `thumb` wins.
      const rawThumb =
        typeof rec.manifest.thumb === "string" && rec.manifest.thumb.length > 0
          ? rec.manifest.thumb
          : typeof rec.manifest.thumbnail === "string" && rec.manifest.thumbnail.length > 0
            ? rec.manifest.thumbnail
            : undefined;
      if (rawThumb) {
        const candidateThumb = resolve(rec.path.plugin, rawThumb);
        if (existsSync(candidateThumb) && isPathWithinRoots(candidateThumb, [rec.path.plugin])) {
          thumbUrl = pathToLocalUrl(candidateThumb);
        }
      }
      bundlePluginEntries.push({
        slug: rec.manifest.slug,
        name: rec.manifest.name,
        thumb: thumbUrl,
        pluginPath: rec.path.plugin,
        filename: rec.path.injects.preload ?? undefined,
        dirname: rec.path.injects.preload ? dirname(rec.path.injects.preload) : undefined,
        preloadSource,
        rendererUrl,
      });
    }
  }

  return {
    llConfigPath,
    discovery,
    enabledCompatRecords,
    loadedSkipped: { skippedPlugins },
    liteLoaderData,
    bundlePluginEntries,
    installVueHelper,
  };
}

export interface CompatLoaderBridgeOptions {
  profile: {
    root: string;
    configs?: string;
    plugins: string;
    data: string;
    logs: string;
    cache: string;
  };
  bootLogPath: string;
  llConfigPath: string;
  userConfigPath?: string;
  initialUserConfig?: Y7NTUserConfig;
  onUserConfigUpdated?: (nextConfig: Y7NTUserConfig) => void;
  getPerfSnapshot?: () => PerfSnapshot | undefined;
  discoveryPlugins: readonly CompatPluginRecord[];
  liteLoaderData: LiteLoaderDataSnapshot;
  mode: RuntimeMode;
  qqVersion: string;
  extraLocalRoots?: readonly string[];
  rawElectron?: LauncherElectronModuleLike;
  reqFn?: NodeRequire;
  runtimeState: RuntimeStateController;
  getRouterToken: () => string | undefined;
  getMilkyStatus: () => { loaded: boolean; version: string; actionsCount: number };
  addCleanup: (fn: () => void) => void;
}

export interface CompatLoaderBridge {
  liteLoaderGlobal: Record<string, unknown>;
  installPluginFromFile(rawFilePath: string): PluginInstallResult;
  registeredIpcHandlers: string[];
}

export function installCompatLoaderBridge(
  options: CompatLoaderBridgeOptions,
): CompatLoaderBridge {
  const {
    profile,
    bootLogPath,
    llConfigPath,
    discoveryPlugins,
    liteLoaderData,
    mode,
    qqVersion,
    rawElectron,
    reqFn,
    runtimeState,
    getRouterToken,
    getMilkyStatus,
    addCleanup,
  } = options;

  const userConfigPath =
    options.userConfigPath ??
    join(profile.configs ?? join(profile.root, "configs"), "y7nt-config.json");
  let currentUserConfig: Y7NTUserConfig = options.initialUserConfig
    ? { ...options.initialUserConfig }
    : loadUserConfig(userConfigPath);

  // In-memory plugin config cache with debounced async atomic writes + sync flush on exit.
  const configCache = new Map<string, Record<string, unknown>>();
  const dirtyConfigSlugs = new Set<string>();
  let configFlushTimer: ReturnType<typeof setTimeout> | undefined;
  let configFlushInFlight: Promise<void> | undefined;
  let configFlusherDisposed = false;

  const cloneConfigObj = (obj: unknown): Record<string, unknown> => {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
    try {
      return structuredClone(obj as Record<string, unknown>);
    } catch {
      return { ...(obj as Record<string, unknown>) };
    }
  };

  const clearConfigFlushTimer = (): void => {
    if (configFlushTimer !== undefined) {
      clearTimeout(configFlushTimer);
      configFlushTimer = undefined;
    }
  };

  const flushConfigsAsync = (): void => {
    clearConfigFlushTimer();
    if (configFlushInFlight || dirtyConfigSlugs.size === 0) return;
    const slugs = [...dirtyConfigSlugs];
    dirtyConfigSlugs.clear();
    configFlushInFlight = (async () => {
      for (const slug of slugs) {
        const data = configCache.get(slug);
        if (data === undefined) continue;
        try {
          const configPath = join(profile.data, slug, "config.json");
          await atomicWriteFileAsync(configPath, JSON.stringify(data, null, 2));
        } catch {
          // Non-fatal config persistence error
        }
      }
      configFlushInFlight = undefined;
      if (dirtyConfigSlugs.size > 0 && !configFlusherDisposed) {
        scheduleConfigFlush();
      }
    })();
  };

  const scheduleConfigFlush = (): void => {
    if (configFlushTimer !== undefined || configFlusherDisposed) return;
    configFlushTimer = setTimeout(() => {
      configFlushTimer = undefined;
      flushConfigsAsync();
    }, 50);
    configFlushTimer.unref?.();
  };

  const flushConfigsSync = (): void => {
    clearConfigFlushTimer();
    if (dirtyConfigSlugs.size === 0) return;
    const slugs = [...dirtyConfigSlugs];
    dirtyConfigSlugs.clear();
    for (const slug of slugs) {
      const data = configCache.get(slug);
      if (data === undefined) continue;
      try {
        const configPath = join(profile.data, slug, "config.json");
        atomicWriteFile(configPath, JSON.stringify(data, null, 2));
      } catch {
        // Non-fatal config persistence error
      }
    }
  };

  const onConfigBeforeExit = () => flushConfigsSync();
  const onConfigExit = () => flushConfigsSync();
  if (typeof process.once === "function") {
    process.once("beforeExit", onConfigBeforeExit);
    process.once("exit", onConfigExit);
  }
  addCleanup(() => {
    configFlusherDisposed = true;
    flushConfigsSync();
    if (typeof process.removeListener === "function") {
      process.removeListener("beforeExit", onConfigBeforeExit);
      process.removeListener("exit", onConfigExit);
    }
  });

  const getPluginConfig = (slug: string, defaultConfig: unknown = {}) => {
    const defaults = cloneConfigObj(defaultConfig);
    if (!configCache.has(slug)) {
      const configPath = join(profile.data, slug, "config.json");
      if (!existsSync(configPath)) {
        configCache.set(slug, cloneConfigObj(defaults));
        dirtyConfigSlugs.add(slug);
        scheduleConfigFlush();
        return defaults;
      }
      try {
        const parsed = JSON.parse(readFileSync(configPath, "utf8"));
        configCache.set(slug, cloneConfigObj(parsed));
      } catch {
        configCache.set(slug, {});
      }
    }
    const cached = cloneConfigObj(configCache.get(slug));
    return Object.assign({}, defaults, cached);
  };

  const setPluginConfig = (slug: string, nextConfig: unknown): boolean => {
    try {
      configCache.set(slug, cloneConfigObj(nextConfig));
      dirtyConfigSlugs.add(slug);
      scheduleConfigFlush();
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
    flags: unknown,
    now = false,
  ): {
    ok: boolean;
    slug?: string;
    deleteSelf?: boolean;
    deleteData?: boolean;
    deletedNow?: boolean;
    restartRequired?: boolean;
    error?: string;
  } => {
    if (!isSafePluginSlug(slug)) {
      return { ok: false, error: "Invalid plugin slug" };
    }
    const { deleteSelf, deleteData } = parseDeleteFlags(flags);
    const cfg = readJsonFile<LiteLoaderConfigFile>(llConfigPath, {
      enable_plugins: true,
      disabled_plugins: [],
      deleting_plugins: {},
    });
    const existingDeleting =
      cfg.deleting_plugins && typeof cfg.deleting_plugins === "object"
        ? { ...cfg.deleting_plugins }
        : {};
    const disabledList = new Set<string>(
      Array.isArray(cfg.disabled_plugins) ? cfg.disabled_plugins : [],
    );

    // `[false, false]` means NO deletion — clear any queued entry instead.
    if (!deleteSelf && !deleteData) {
      if (Object.prototype.hasOwnProperty.call(existingDeleting, slug)) {
        delete existingDeleting[slug];
        cfg.deleting_plugins = existingDeleting;
        try {
          atomicWriteFile(llConfigPath, JSON.stringify(cfg, null, 2));
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      }
      return {
        ok: true,
        slug,
        deleteSelf: false,
        deleteData: false,
        deletedNow: false,
        restartRequired: false,
      };
    }

    const found = discoveryPlugins.find((p) => p.manifest.slug === slug);
    const pluginPath = found?.path.plugin ?? join(profile.plugins, slug);
    const dataPath = found?.path.data ?? join(profile.data, slug);

    if (now) {
      try {
        if (deleteSelf && !safeRemoveJailedDir(pluginPath, profile.plugins)) {
          return { ok: false, error: "Target plugin directory escapes plugins root" };
        }
        if (deleteData && !safeRemoveJailedDir(dataPath, profile.data)) {
          return { ok: false, error: "Target plugin data directory escapes data root" };
        }
        delete existingDeleting[slug];
        if (deleteSelf) disabledList.delete(slug);
        cfg.deleting_plugins = existingDeleting;
        cfg.disabled_plugins = [...disabledList];
        atomicWriteFile(llConfigPath, JSON.stringify(cfg, null, 2));
        return {
          ok: true,
          slug,
          deleteSelf,
          deleteData,
          deletedNow: true,
          restartRequired: false,
        };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    existingDeleting[slug] = {
      plugin_path: pluginPath,
      data_path: deleteData ? dataPath : null,
      delete_self: deleteSelf,
      delete_data: deleteData,
    };
    cfg.deleting_plugins = existingDeleting;
    disabledList.add(slug);
    cfg.disabled_plugins = [...disabledList];
    try {
      atomicWriteFile(llConfigPath, JSON.stringify(cfg, null, 2));
      return {
        ok: true,
        slug,
        deleteSelf,
        deleteData,
        deletedNow: false,
        restartRequired: true,
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  };

  const allowedOpenRoots = [
    profile.root,
    profile.plugins,
    profile.data,
    profile.logs,
    profile.cache,
    ...(options.extraLocalRoots ?? []),
  ];

  const resolveSettingsOpenPath = (kindOrPath: string): string | undefined => {
    switch (kindOrPath) {
      case "profile":
        return profile.root;
      case "plugins":
        return profile.plugins;
      case "data":
        return profile.data;
      case "logs":
        return profile.logs;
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

    for (const rec of discoveryPlugins) {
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
        pluginPath: profile.root,
      });
    }

    return {
      enablePlugins: liveCfg.enable_plugins !== false,
      plugins: list,
    };
  };

  const installPluginFromFile = (rawFilePath: string): PluginInstallResult => {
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
          profile.cache,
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
      const destDir = resolve(profile.plugins, slug);
      if (!isPathWithinRoots(destDir, [profile.plugins])) {
        return { ok: false, error: "Target plugin directory escapes plugins root" };
      }
      mkdirSync(profile.plugins, { recursive: true });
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

  const safeOpenExternal = async (url: string): Promise<boolean> => {
    const fn = rawElectron?.shell?.openExternal;
    if (typeof fn !== "function") return false;
    try {
      await fn(String(url ?? ""));
      return true;
    } catch {
      return false;
    }
  };

  const safeOpenPath = async (targetPath: string): Promise<boolean> => {
    const resolved = resolveSettingsOpenPath(String(targetPath ?? ""));
    if (!resolved) return false;
    const fn = rawElectron?.shell?.openPath;
    if (typeof fn !== "function") return false;
    try {
      const openErr = await fn(resolved);
      return !(typeof openErr === "string" && openErr.length > 0);
    } catch {
      return false;
    }
  };

  // Expose mutable/extensible `globalThis.LiteLoader` and `LiteLoader.api` for main-process
  // v4 plugins (e.g. CheckUpdateModule attaches `registerCompFunc`, `useMirrors`,
  // `setMinLoaderVer`, `checkUpdate`, `downloadUpdate`, `showRelaunchDialog` directly onto
  // `globalThis.LiteLoader.api`). Do NOT freeze the main-process object.
  const liteLoaderGlobal: Record<string, unknown> = {
    ...liteLoaderData,
    api: {
      config: {
        get: getPluginConfig,
        set: setPluginConfig,
      },
      plugin: {
        install: (pluginPath: string) =>
          installPluginFromFile(String(pluginPath ?? "")).ok,
        delete: (slug: string, flags?: unknown, now?: boolean) =>
          queueDeletePlugin(String(slug ?? ""), flags, Boolean(now)).ok,
        uninstall: (slug: string, removeData?: unknown) =>
          queueDeletePlugin(String(slug ?? ""), Boolean(removeData), false).ok,
        // Official LLQQNT 1.4.1 polarity (src/main/store.js:70-76):
        // `disabled=true` removes from `disabled_plugins` (enables);
        // `disabled=false` adds to `disabled_plugins` (disables).
        disable: (slug: string, disabled?: boolean) =>
          setPluginDisabled(String(slug ?? ""), !Boolean(disabled)),
      },
      openExternal: safeOpenExternal,
      openPath: safeOpenPath,
    },
  };
  const prevLiteLoader = (globalThis as Record<string, unknown>).LiteLoader;
  (globalThis as Record<string, unknown>).LiteLoader = liteLoaderGlobal;
  addCleanup(() => {
    const g = globalThis as Record<string, unknown>;
    if (prevLiteLoader === undefined) delete g.LiteLoader;
    else g.LiteLoader = prevLiteLoader;
  });

  // Register `ipcMain.handle` endpoints for LiteLoader async preload bridge + Y7NT settings UI.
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
    addHandle("y7nt:ll:plugin:install", (_ev, pluginPath) =>
      installPluginFromFile(String(pluginPath ?? "")).ok,
    );
    addHandle("y7nt:ll:plugin:delete", (_ev, slug, flags, now) =>
      queueDeletePlugin(String(slug ?? ""), flags, Boolean(now)).ok,
    );
    addHandle("y7nt:ll:plugin:uninstall", (_ev, slug, removeData) =>
      queueDeletePlugin(String(slug ?? ""), Boolean(removeData), false).ok,
    );
    // Official LLQQNT 1.4.1 polarity (src/main/store.js:70-76):
    // `disabled=true` removes from `disabled_plugins` (enables);
    // `disabled=false` adds to `disabled_plugins` (disables).
    addHandle("y7nt:ll:plugin:disable", (_ev, slug, disabled) =>
      setPluginDisabled(String(slug ?? ""), !Boolean(disabled)),
    );
    addHandle("y7nt:ll:shell:openExternal", (_ev, url) =>
      safeOpenExternal(String(url ?? "")),
    );
    addHandle("y7nt:ll:shell:openPath", (_ev, target) =>
      safeOpenPath(String(target ?? "")),
    );

    // NOTE: `y7nt:settings:getState` MUST NEVER include the raw Bearer token.
    addHandle("y7nt:settings:getState", () => {
      const { enablePlugins: liveEnable, plugins } = buildSettingsPluginList();
      const flags = runtimeState.getFlags();
      const snapshot = runtimeState.getSnapshot();
      const milky = getMilkyStatus();
      const activeConfig = currentUserConfig ?? DEFAULT_USER_CONFIG;
      return {
        y7ntVersion: Y7NT_VERSION,
        mode,
        securityProfile: activeConfig.securityProfile,
        perfBoost: activeConfig.perfBoost,
        autoThrottleSlowPlugins: activeConfig.autoThrottleSlowPlugins,
        rendererCssBoost: activeConfig.rendererCssBoost,
        config: { ...activeConfig },
        perf: options.getPerfSnapshot?.() ?? null,
        versions: {
          y7nt: Y7NT_VERSION,
          qqnt: qqVersion,
          electron: process.versions.electron ?? "0.0.0",
          chrome: process.versions.chrome ?? "0.0.0",
          node: process.versions.node ?? "0.0.0",
          liteloader: "4.0.0-y7nt-compat",
        },
        profile: profile.root,
        paths: {
          profile: profile.root,
          plugins: profile.plugins,
          data: profile.data,
          logs: profile.logs,
          bootLog: bootLogPath,
        },
        wrapperLoaded: flags.wrapperLoaded,
        engineAttached: flags.engineAttached,
        sessionAttached: flags.sessionAttached,
        wrapperHooked: flags.wrapperHooked,
        routerUrl: snapshot?.router.url ?? "",
        routerPort: snapshot?.router.port ?? 0,
        hasRouterToken: Boolean(getRouterToken()),
        milkyLoaded: milky.loaded,
        milkyVersion: milky.version,
        milkyActionsCount: milky.actionsCount,
        enablePlugins: liveEnable,
        plugins,
      };
    });
    addHandle("y7nt:settings:updateConfig", (_ev, patch) => {
      try {
        const prev = currentUserConfig;
        const next = saveUserConfig(userConfigPath, patch);
        currentUserConfig = next;
        options.onUserConfigUpdated?.(next);
        const restartRequired =
          next.securityProfile !== prev.securityProfile ||
          next.perfBoost !== prev.perfBoost;
        return { ok: true, config: { ...next }, restartRequired };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    addHandle("y7nt:settings:getPerfMetrics", () => {
      return options.getPerfSnapshot?.() ?? null;
    });
    addHandle("y7nt:settings:getRouterToken", () => getRouterToken() ?? "");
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
      queueDeletePlugin(String(slug ?? ""), Boolean(deleteData), false),
    );
  }

  addCleanup(() => {
    for (const channel of registeredIpcHandlers) {
      rawElectron?.ipcMain?.removeHandler?.(channel);
    }
  });

  return {
    liteLoaderGlobal,
    installPluginFromFile,
    registeredIpcHandlers,
  };
}

export function loadCompatMainPlugins(options: {
  enabledCompatRecords: readonly CompatPluginRecord[];
  compatHooks: Map<string, CompatPluginHooks>;
  loadedCompatPlugins: string[];
  reqFn?: NodeRequire;
  logBoot: BootLogger;
}): void {
  const { enabledCompatRecords, compatHooks, loadedCompatPlugins, reqFn, logBoot } =
    options;
  if (!reqFn) return;
  for (const rec of enabledCompatRecords) {
    const mainEntry = rec.path.injects.main;
    if (!mainEntry || !existsSync(mainEntry)) continue;
    try {
      const mod = reqFn(mainEntry) as CompatPluginHooks | undefined;
      const hooks: CompatPluginHooks = {
        onLoad: typeof mod?.onLoad === "function" ? mod.onLoad : undefined,
        onBrowserWindowCreating:
          typeof mod?.onBrowserWindowCreating === "function"
            ? mod.onBrowserWindowCreating
            : undefined,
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
      logBoot(
        "INFO",
        `Loaded compat plugin main: ${rec.manifest.slug}@${rec.manifest.version}`,
      );
    } catch (err) {
      logBoot(
        "ERROR",
        `Failed to load compat plugin "${rec.manifest.slug}" (${mainEntry}): ${formatErrorDetail(err)}`,
      );
    }
  }
}

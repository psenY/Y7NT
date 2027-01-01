/**
 * LLQQNT v4 compatibility loader: plugin discovery, `globalThis.LiteLoader`,
 * safe zip/folder installer, `ipcMain` handlers (`y7nt:ll:*` and
 * `y7nt:settings:*`), and strict `installVueHelper` gating.
 */

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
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
import type { RuntimeMode, SettingsPageRegistration } from "@y7nt/sdk";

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
  saveUserConfigAsync,
  Y7NT_VERSION,
  type BootLogger,
  type RuntimeStateController,
  type Y7NTUserConfig,
} from "./runtime-state";
import type { PerfSnapshot } from "../runtime/perf-profiler";
import {
  isHostIpcSenderAllowed,
  type HotReloadResult,
  type RestartReasonCode,
  type SwapHooks,
} from "./hot-reload";

const SAFE_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const UNSAFE_PLUGIN_IDS = new Set(["__proto__", "constructor", "prototype"]);
const SKIPPED_COMPAT_SLUGS = new Set(["ipc_interceptor", "qwqnt-ipc-interceptor"]);
const SKIPPED_COMPAT_DIRS = new Set(["qwqnt-ipc-interceptor"]);

export type SettingsPermissionTier = "safe" | "elevated" | "kernel";
export type SettingsPermissionStatus =
  | "approved"
  | "pending-approval"
  | "pending-reapproval";

export interface SettingsVNextPluginEntry {
  id: string;
  name: string;
  version: string;
  description?: string;
  disabled: boolean;
  pluginPath: string;
  installed?: boolean;
  pendingRestart?: boolean;
  category?: string;
  replaces?: string[];
  thumb?: string;
  permissionTier: SettingsPermissionTier;
  permissionStatus: SettingsPermissionStatus;
  requestedPermissions?: string[];
  grantedPermissions?: string[];
  missingPermissions?: string[];
  addedPermissions?: string[];
  configSchema?: Record<string, unknown>;
  configValues?: Record<string, unknown>;
  author?: string | { name: string; url?: string; email?: string };
  homepage?: string;
  error?: string;
}

export interface PendingRestartPluginEntry {
  id: string;
  slug: string;
  name: string;
  version: string;
  description: string;
  type: string;
  disabled: boolean;
  incompatible: boolean;
  replacedByShim: boolean;
  virtual: boolean;
  pendingDelete: boolean;
  pluginPath: string;
  pluginFormat: "vnext" | "v4";
  installed: true;
  pendingRestart: true;
  permissionTier: SettingsPermissionTier;
  permissionStatus: SettingsPermissionStatus;
  requestedPermissions: string[];
  grantedPermissions: string[];
  missingPermissions: string[];
  addedPermissions: string[];
  category?: string;
  replaces?: string[];
  authors?: Array<{ name: string; link?: string }>;
  repository?: { repo?: string; branch?: string };
  dependencies?: string[];
  thumb?: string;
}

export interface SettingsPermissionGrantSummary {
  id: string;
  name: string;
  tier: SettingsPermissionTier;
  granted: string[];
  version: string;
}

export interface SettingsPermissionsSummary {
  kernelGrantsActive: boolean;
  grants: SettingsPermissionGrantSummary[];
}

export interface SettingsConflictSummary {
  vnextId: string;
  vnextName: string;
  replacesSlug: string;
  replacesName: string;
}

export interface SanitizedSettingsPage {
  id: string;
  pluginId: string;
  title: string;
  order: number;
  icon?: string;
  pageUrl?: string;
  fields: Array<Record<string, unknown>>;
}

const ALLOWED_SETTINGS_PAGE_SCHEMES = new Set(["local:", "y7nt:", "http:", "https:"]);

function sanitizeSettingsPageUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_SETTINGS_PAGE_SCHEMES.has(parsed.protocol)) {
      return undefined;
    }
    return parsed.href;
  } catch {
    return undefined;
  }
}

function sanitizeSettingsPageIcon(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 256) return undefined;
  // Never pass raw HTML/SVG markup from plugin registrations.
  if (trimmed.includes("<") || trimmed.includes(">")) return undefined;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return sanitizeSettingsPageUrl(trimmed);
  }
  return trimmed.slice(0, 64);
}

function toSafeJsonValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return undefined;
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => toSafeJsonValue(item, depth + 1))
      .filter((item) => item !== undefined);
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (UNSAFE_PLUGIN_IDS.has(k)) continue;
      const safe = toSafeJsonValue(v, depth + 1);
      if (safe !== undefined) out[k] = safe;
    }
    return out;
  }
  return undefined;
}

export function sanitizeSettingsPages(
  rawPages: readonly SettingsPageRegistration[] | undefined,
): SanitizedSettingsPage[] {
  if (!Array.isArray(rawPages) || rawPages.length === 0) return [];
  const out: SanitizedSettingsPage[] = [];
  for (const page of rawPages) {
    if (!page || typeof page !== "object") continue;
    const id = typeof page.id === "string" ? page.id.trim() : "";
    if (!id || UNSAFE_PLUGIN_IDS.has(id)) continue;
    const title = typeof page.title === "string" ? page.title.trim() : "";
    if (!title) continue;
    const order =
      typeof page.order === "number" && Number.isFinite(page.order)
        ? page.order
        : 0;
    const pageUrl = sanitizeSettingsPageUrl(page.pageUrl);
    const icon = sanitizeSettingsPageIcon(page.icon);
    const fields: Array<Record<string, unknown>> = [];
    if (Array.isArray(page.fields)) {
      for (const field of page.fields) {
        if (!field || typeof field !== "object" || Array.isArray(field)) continue;
        const safeField = toSafeJsonValue(field);
        if (safeField && typeof safeField === "object" && !Array.isArray(safeField)) {
          const rec = safeField as Record<string, unknown>;
          if (typeof rec.key === "string" && rec.key.trim().length > 0 && !UNSAFE_PLUGIN_IDS.has(rec.key)) {
            fields.push(rec);
          }
        }
      }
    }
    const entry: SanitizedSettingsPage = {
      id,
      pluginId: id,
      title,
      order,
      fields,
    };
    if (icon !== undefined) entry.icon = icon;
    if (pageUrl !== undefined) entry.pageUrl = pageUrl;
    out.push(entry);
  }
  out.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  return out;
}

export interface MarketIpcBridge {
  list(options?: unknown): Promise<unknown> | unknown;
  refresh(options?: unknown): Promise<unknown> | unknown;
  install(id: unknown, options?: unknown): Promise<unknown> | unknown;
  checkUpdates(options?: unknown): Promise<unknown> | unknown;
  getSettings(): Promise<unknown> | unknown;
  setSettings(patch: unknown): Promise<unknown> | unknown;
}

/**
 * Checks whether a directory's `manifest.json` declares Manifest vNext (`manifestVersion === 2`).
 * Used by dual-track discovery so the LLQQNT v4 compat loader never warns/throws on vNext plugins.
 */
export function isVNextManifestObject(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  return rec.manifestVersion === 2 && rec.manifest_version !== 4;
}

export function isVNextPluginDir(dir: string): boolean {
  const manifestPath = join(dir, "manifest.json");
  if (!existsSync(manifestPath)) return false;
  try {
    const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
    return isVNextManifestObject(raw);
  } catch {
    return false;
  }
}

export function validateConfigSchemaValue(
  schema: Record<string, unknown> | undefined,
  key: string,
  value: unknown,
): { ok: true } | { ok: false; error: string } {
  if (!schema || !Object.prototype.hasOwnProperty.call(schema, key)) {
    return { ok: true };
  }
  const rawField = schema[key];
  if (!rawField || typeof rawField !== "object" || Array.isArray(rawField)) {
    return { ok: true };
  }
  const field = rawField as Record<string, unknown>;
  const type = typeof field.type === "string" ? field.type : undefined;
  if (!type) return { ok: true };

  switch (type) {
    case "boolean":
      if (typeof value !== "boolean") {
        return { ok: false, error: `Config "${key}" must be a boolean` };
      }
      return { ok: true };
    case "string":
      if (typeof value !== "string") {
        return { ok: false, error: `Config "${key}" must be a string` };
      }
      if (typeof field.minLength === "number" && value.length < field.minLength) {
        return { ok: false, error: `Config "${key}" length must be >= ${field.minLength}` };
      }
      if (typeof field.maxLength === "number" && value.length > field.maxLength) {
        return { ok: false, error: `Config "${key}" length must be <= ${field.maxLength}` };
      }
      if (typeof field.pattern === "string") {
        try {
          if (!new RegExp(field.pattern).test(value)) {
            return { ok: false, error: `Config "${key}" does not match pattern ${field.pattern}` };
          }
        } catch {
          // Ignore malformed schema pattern
        }
      }
      return { ok: true };
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return { ok: false, error: `Config "${key}" must be a finite number` };
      }
      if (typeof field.minimum === "number" && value < field.minimum) {
        return { ok: false, error: `Config "${key}" must be >= ${field.minimum}` };
      }
      if (typeof field.maximum === "number" && value > field.maximum) {
        return { ok: false, error: `Config "${key}" must be <= ${field.maximum}` };
      }
      return { ok: true };
    case "integer":
      if (typeof value !== "number" || !Number.isInteger(value)) {
        return { ok: false, error: `Config "${key}" must be an integer` };
      }
      if (typeof field.minimum === "number" && value < field.minimum) {
        return { ok: false, error: `Config "${key}" must be >= ${field.minimum}` };
      }
      if (typeof field.maximum === "number" && value > field.maximum) {
        return { ok: false, error: `Config "${key}" must be <= ${field.maximum}` };
      }
      return { ok: true };
    case "enum":
      if (Array.isArray(field.enum) && !field.enum.includes(value)) {
        return { ok: false, error: `Config "${key}" must be one of: ${field.enum.join(", ")}` };
      }
      return { ok: true };
    case "array":
      if (!Array.isArray(value)) {
        return { ok: false, error: `Config "${key}" must be an array` };
      }
      return { ok: true };
    case "object":
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        return { ok: false, error: `Config "${key}" must be an object` };
      }
      return { ok: true };
    default:
      return { ok: true };
  }
}

export interface LiteLoaderConfigFile {
  enable_plugins?: boolean;
  disabled_plugins?: string[];
  deleting_plugins?: Record<string, unknown>;
}

const MAX_ZIP_ENTRIES = 5000;
const MAX_ZIP_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;
const ZIP_TIMEOUT_MS = 30_000;
const ZIP_MAX_BUFFER_BYTES = 10 * 1024 * 1024;
const ALLOWED_EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const VALID_MANIFEST_TYPES = new Set(["extension", "theme", "framework"]);
const VALID_MANIFEST_PLATFORMS = new Set(["win32", "windows", "linux", "darwin", "macos"]);

export interface DuplicatePluginSummary {
  slug: string;
  winnerDir: string;
  winnerVersion: string;
  droppedDir: string;
  droppedVersion: string;
  reason: string;
}

export interface MissingDependencySummary {
  slug: string;
  dependency: string;
  dir: string;
}

export interface DisabledDependencySummary {
  slug: string;
  dependency: string;
  reason: "disabled" | "incompatible";
  dir: string;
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
    authors?: Array<{ name: string; link?: string }>;
    repository?: { repo?: string; branch?: string };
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
    cycles?: string[][];
    duplicates?: DuplicatePluginSummary[];
    missingDependencies?: MissingDependencySummary[];
    disabledDependencies?: DisabledDependencySummary[];
  };
  parseManifestV4?(raw: unknown, sourcePath?: string): CompatPluginRecord["manifest"];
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
  format?: "vnext" | "v4";
  restartRequired?: boolean;
  restartReason?: RestartReasonCode;
  pendingApproval?: boolean;
  pendingReapproval?: boolean;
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
  revokePermissions: boolean;
}

export function parseDeleteFlags(flags: unknown): ParsedDeleteFlags {
  if (flags === undefined || flags === null) {
    // Official LLQQNT 1.4.1 default: [true, false]
    return { deleteSelf: true, deleteData: false, revokePermissions: false };
  }
  if (Array.isArray(flags)) {
    // [self, data] — note: [false, false] explicitly means NO deletion!
    const deleteSelf = Boolean(flags[0]);
    const deleteData = Boolean(flags[1]);
    return {
      deleteSelf,
      deleteData,
      revokePermissions: deleteData,
    };
  }
  if (typeof flags === "boolean") {
    // Backward-compatible with Y7NT 2-arg callers (slug, removeData)
    return {
      deleteSelf: true,
      deleteData: flags,
      revokePermissions: flags,
    };
  }
  if (typeof flags === "object") {
    const rec = flags as Record<string, unknown>;
    const deleteSelf =
      rec.delete_self !== undefined || rec.self !== undefined || rec.deleteSelf !== undefined
        ? Boolean(rec.delete_self ?? rec.self ?? rec.deleteSelf)
        : true;
    const deleteData = Boolean(rec.delete_data ?? rec.data ?? rec.deleteData);
    const revokePermissions =
      rec.revokePermissions !== undefined || rec.revoke_permissions !== undefined
        ? Boolean(rec.revokePermissions ?? rec.revoke_permissions) || deleteData
        : deleteData;
    return {
      deleteSelf,
      deleteData,
      revokePermissions,
    };
  }
  return { deleteSelf: false, deleteData: false, revokePermissions: false };
}

function safeRemoveJailedDir(targetPath: string, jailRoot: string): boolean {
  if (!targetPath || !jailRoot) return false;
  const resolvedTarget = resolve(targetPath);
  const resolvedRoot = resolve(jailRoot);
  const isWin = process.platform === "win32";
  const cmpTarget = isWin ? resolvedTarget.toLowerCase() : resolvedTarget;
  const cmpRoot = isWin ? resolvedRoot.toLowerCase() : resolvedRoot;
  if (cmpTarget === cmpRoot) return false;
  const realTarget = resolveRealPathWithAncestors(resolvedTarget);
  const realRoot = resolveRealPathWithAncestors(resolvedRoot);
  const cmpRealTarget = isWin ? realTarget.toLowerCase() : realTarget;
  const cmpRealRoot = isWin ? realRoot.toLowerCase() : realRoot;
  if (cmpRealTarget === cmpRealRoot) return false;
  if (!isPathWithinRoots(resolvedTarget, [resolvedRoot])) return false;
  if (!existsSync(resolvedTarget)) return true;
  rmSync(resolvedTarget, { recursive: true, force: true });
  return true;
}

export function executePendingPluginDeletions(options: {
  llConfigPath: string;
  llConfig: LiteLoaderConfigFile;
  pluginsDir: string;
  dataDir: string;
  logBoot: BootLogger;
  onRevokePermissions?: (slug: string) => unknown;
}): LiteLoaderConfigFile {
  const { llConfigPath, llConfig, pluginsDir, dataDir, logBoot, onRevokePermissions } = options;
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
          : rec.plugin_path !== undefined
            ? Boolean(rec.plugin_path)
            : rec.remove_data !== undefined;
    const deleteData =
      rec.delete_data !== undefined
        ? Boolean(rec.delete_data)
        : rec.remove_data !== undefined
          ? Boolean(rec.remove_data)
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
    const revokePermissions =
      rec.revoke_permissions !== undefined
        ? Boolean(rec.revoke_permissions) || deleteData
        : deleteData;
    if (revokePermissions && onRevokePermissions) {
      try {
        const res = onRevokePermissions(slug);
        if (res && typeof (res as Promise<unknown>).catch === "function") {
          void (res as Promise<unknown>).catch((err) => {
            logBoot("WARN", `Failed to revoke permissions for deleted plugin "${slug}": ${formatErrorDetail(err)}`);
          });
        }
        logBoot("INFO", `Revoked stored permissions for deleted plugin "${slug}"`);
      } catch (err) {
        logBoot("WARN", `Failed to revoke permissions for deleted plugin "${slug}": ${formatErrorDetail(err)}`);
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
  if (!slug || typeof slug !== "string" || !SAFE_SLUG_RE.test(slug)) return false;
  if (
    UNSAFE_PLUGIN_IDS.has(slug) ||
    slug === "." ||
    slug === ".." ||
    slug.includes("..") ||
    slug.includes("/") ||
    slug.includes("\\") ||
    slug.includes("\0")
  ) {
    return false;
  }
  return true;
}

function resolveRealPathWithAncestors(targetPath: string): string {
  const abs = resolve(targetPath);
  const tail: string[] = [];
  let current = abs;
  while (true) {
    if (existsSync(current)) {
      try {
        const realAncestor = realpathSync(current);
        return tail.length > 0 ? join(realAncestor, ...tail.reverse()) : realAncestor;
      } catch {
        // Unreadable ancestor or broken symlink; continue walking upward
      }
    }
    const parent = dirname(current);
    if (parent === current) {
      return abs;
    }
    tail.push(basename(current));
    current = parent;
  }
}

export function isPathWithinRoots(
  candidatePath: string,
  allowedRoots: readonly string[],
): boolean {
  if (!candidatePath || typeof candidatePath !== "string") return false;
  const realCandidate = resolveRealPathWithAncestors(candidatePath);

  for (const root of allowedRoots) {
    if (!root) continue;
    const realRoot = resolveRealPathWithAncestors(root);
    const cmpRoot = process.platform === "win32" ? realRoot.toLowerCase() : realRoot;
    const cmpTarget = process.platform === "win32" ? realCandidate.toLowerCase() : realCandidate;
    if (cmpTarget === cmpRoot) return true;
    const rel = relative(cmpRoot, cmpTarget);
    if (rel && !rel.startsWith("..") && !isAbsolute(rel)) {
      return true;
    }
  }
  return false;
}

export function isSkippedCompatPlugin(rec: CompatPluginRecord): boolean {
  if (SKIPPED_COMPAT_SLUGS.has(rec.manifest.slug)) return true;
  const baseName = rec.path.plugin.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  return SKIPPED_COMPAT_DIRS.has(baseName);
}

function listNonIgnoredDirs(dir: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const name of entries) {
    if (name === "__MACOSX") continue;
    const child = join(dir, name);
    try {
      const st = lstatSync(child);
      if (st.isDirectory() && !st.isSymbolicLink()) {
        out.push(child);
      }
    } catch {
      // Ignore unreadable entry
    }
  }
  return out;
}

function findManifestRootDir(extractedRoot: string): string | undefined {
  const direct = join(extractedRoot, "manifest.json");
  if (existsSync(direct)) return extractedRoot;

  // Level 1 unwrap (e.g. repo-tag/manifest.json), ignoring __MACOSX
  const level1Dirs = listNonIgnoredDirs(extractedRoot);
  const level1Matches = level1Dirs.filter((dir) => existsSync(join(dir, "manifest.json")));
  if (level1Matches.length > 1) {
    throw new Error("Ambiguous zip archive: multiple manifest.json files found");
  }
  if (level1Matches.length === 1) {
    return level1Matches[0];
  }

  // Level 2 unwrap (e.g. repo-tag/dist/manifest.json), ignoring __MACOSX
  const level2Matches: string[] = [];
  for (const l1 of level1Dirs) {
    for (const l2 of listNonIgnoredDirs(l1)) {
      if (existsSync(join(l2, "manifest.json"))) {
        level2Matches.push(l2);
      }
    }
  }
  if (level2Matches.length > 1) {
    throw new Error("Ambiguous zip archive: multiple manifest.json files found");
  }
  if (level2Matches.length === 1) {
    return level2Matches[0];
  }

  return undefined;
}

function isUnsafeZipEntryPath(entryName: string): boolean {
  if (!entryName || entryName.includes("\0")) return true;
  const normalized = entryName.replace(/\\/g, "/");
  if (
    normalized.startsWith("/") ||
    /^[a-zA-Z]:/.test(normalized) ||
    normalized.split("/").some((seg) => seg === "..")
  ) {
    return true;
  }
  return false;
}

function isZipSecurityOrExtractionError(err: unknown): boolean {
  return (
    err instanceof Error &&
    /Unsafe zip entry|escapes destination|symlink|zip-bomb|too many entries|max uncompressed|uncompressed size|Ambiguous zip/i.test(
      err.message,
    )
  );
}

function safeExtractZipToDir(
  zipPath: string,
  destDir: string,
  reqFn?: NodeRequire,
): void {
  mkdirSync(destDir, { recursive: true });
  const normalizedDest = resolve(destDir);

  if (reqFn) {
    let admZipCtor:
      | (new (file: string) => {
          getEntries(): Array<{
            entryName: string;
            header?: { size?: number; attr?: number };
            attr?: number;
          }>;
          extractAllTo(target: string, overwrite: boolean): void;
        })
      | undefined;
    try {
      const mod = reqFn("major.node") as {
        internal_admzip?: typeof admZipCtor;
      };
      if (typeof mod?.internal_admzip === "function") {
        admZipCtor = mod.internal_admzip;
      }
    } catch {
      // major.node unavailable in this environment; fall through to OS extractor
    }

    if (admZipCtor) {
      const zip = new admZipCtor(zipPath);
      const entries = zip.getEntries();
      if (entries.length > MAX_ZIP_ENTRIES) {
        throw new Error(
          `Zip archive has too many entries (${entries.length} > ${MAX_ZIP_ENTRIES})`,
        );
      }
      let totalBytes = 0;
      for (const entry of entries) {
        const rawName = String(entry.entryName ?? "");
        const entryName = rawName.replace(/\\/g, "/");
        if (isUnsafeZipEntryPath(entryName)) {
          throw new Error(`Unsafe zip entry path rejected: ${entryName}`);
        }
        const attr = Number(entry.header?.attr ?? entry.attr ?? 0);
        if (((attr >>> 16) & 0o170000) === 0o120000) {
          throw new Error(`Zip symlink entry rejected: ${entryName}`);
        }
        const declaredSize = Number(entry.header?.size ?? 0);
        if (Number.isFinite(declaredSize) && declaredSize > 0) {
          totalBytes += declaredSize;
          if (totalBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
            throw new Error(
              `Zip archive exceeds max uncompressed size (${MAX_ZIP_UNCOMPRESSED_BYTES} bytes)`,
            );
          }
        }
        const target = resolve(normalizedDest, entryName);
        if (target !== normalizedDest && !target.startsWith(normalizedDest + sep)) {
          throw new Error(`Zip entry escapes destination: ${entryName}`);
        }
      }
      zip.extractAllTo(normalizedDest, true);
      return;
    }
  }

  if (process.platform === "win32") {
    const psScript = [
      "$ErrorActionPreference = 'Stop'",
      "Add-Type -AssemblyName System.IO.Compression.FileSystem",
      "$src = $env:Y7NT_ZIP_SRC",
      "$dest = [System.IO.Path]::GetFullPath($env:Y7NT_ZIP_DEST)",
      "$maxEntries = [int]$env:Y7NT_ZIP_MAX_ENTRIES",
      "$maxBytes = [int64]$env:Y7NT_ZIP_MAX_BYTES",
      "$zip = [System.IO.Compression.ZipFile]::OpenRead($src)",
      "try {",
      "  if ($zip.Entries.Count -gt $maxEntries) {",
      "    throw \"Zip archive has too many entries ($($zip.Entries.Count) > $maxEntries)\"",
      "  }",
      "  [int64]$totalBytes = 0",
      "  foreach ($entry in $zip.Entries) {",
      "    $name = $entry.FullName.Replace('\\', '/')",
      "    if ($name.Contains([char]0) -or $name.StartsWith('/') -or $name -match '^[a-zA-Z]:' -or ($name.Split('/') -contains '..')) {",
      "      throw \"Unsafe zip entry path rejected: $name\"",
      "    }",
      "    $mode = (($entry.ExternalAttributes -shr 16) -band 0xF000)",
      "    if ($mode -eq 0xA000) {",
      "      throw \"Zip symlink entry rejected: $name\"",
      "    }",
      "    $totalBytes += [int64]$entry.Length",
      "    if ($totalBytes -gt $maxBytes) {",
      "      throw \"Zip archive exceeds max uncompressed size ($maxBytes bytes)\"",
      "    }",
      "    $target = [System.IO.Path]::GetFullPath((Join-Path $dest $entry.FullName))",
      "    $prefix = if ($dest.EndsWith([System.IO.Path]::DirectorySeparatorChar)) { $dest } else { $dest + [System.IO.Path]::DirectorySeparatorChar }",
      "    if ($target -ne $dest -and -not $target.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {",
      "      throw \"Zip entry escapes destination: $name\"",
      "    }",
      "  }",
      "  foreach ($entry in $zip.Entries) {",
      "    $target = [System.IO.Path]::GetFullPath((Join-Path $dest $entry.FullName))",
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
        env: {
          ...process.env,
          Y7NT_ZIP_SRC: zipPath,
          Y7NT_ZIP_DEST: normalizedDest,
          Y7NT_ZIP_MAX_ENTRIES: String(MAX_ZIP_ENTRIES),
          Y7NT_ZIP_MAX_BYTES: String(MAX_ZIP_UNCOMPRESSED_BYTES),
        },
        stdio: "pipe",
        windowsHide: true,
        timeout: ZIP_TIMEOUT_MS,
        maxBuffer: ZIP_MAX_BUFFER_BYTES,
      },
    );
    return;
  }

  // POSIX fallback: prefer python3 zipfile (safe pre-validation + streaming size cap), then unzip
  const pyScript = [
    "import os, stat, sys, zipfile",
    "src, dest, max_entries, max_bytes = sys.argv[1], os.path.realpath(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])",
    "with zipfile.ZipFile(src, 'r') as zf:",
    "    infos = zf.infolist()",
    "    if len(infos) > max_entries:",
    "        raise SystemExit(f'Zip archive has too many entries ({len(infos)} > {max_entries})')",
    "    total = 0",
    "    for info in infos:",
    "        name = info.filename.replace('\\\\', '/')",
    "        if '\\x00' in name or name.startswith('/') or (len(name) >= 2 and name[1] == ':') or ('..' in name.split('/')):",
    "            raise SystemExit(f'Unsafe zip entry path rejected: {name}')",
    "        if stat.S_ISLNK(info.external_attr >> 16):",
    "            raise SystemExit(f'Zip symlink entry rejected: {name}')",
    "        total += max(0, info.file_size)",
    "        if total > max_bytes:",
    "            raise SystemExit(f'Zip archive exceeds max uncompressed size ({max_bytes} bytes)')",
    "        target = os.path.realpath(os.path.join(dest, name))",
    "        if target != dest and not target.startswith(dest + os.sep):",
    "            raise SystemExit(f'Zip entry escapes destination: {name}')",
    "    written = 0",
    "    for info in infos:",
    "        target = os.path.realpath(os.path.join(dest, info.filename.replace('\\\\', '/')))",
    "        if info.is_dir():",
    "            os.makedirs(target, exist_ok=True)",
    "        else:",
    "            os.makedirs(os.path.dirname(target), exist_ok=True)",
    "            with zf.open(info, 'r') as src_f, open(target, 'wb') as out_f:",
    "                while True:",
    "                    chunk = src_f.read(65536)",
    "                    if not chunk: break",
    "                    written += len(chunk)",
    "                    if written > max_bytes:",
    "                        raise SystemExit(f'Zip archive exceeds max uncompressed size ({max_bytes} bytes)')",
    "                    out_f.write(chunk)",
  ].join("\n");

  let pythonUnavailable = false;
  try {
    execFileSync(
      "python3",
      [
        "-c",
        pyScript,
        zipPath,
        normalizedDest,
        String(MAX_ZIP_ENTRIES),
        String(MAX_ZIP_UNCOMPRESSED_BYTES),
      ],
      {
        stdio: "pipe",
        timeout: ZIP_TIMEOUT_MS,
        maxBuffer: ZIP_MAX_BUFFER_BYTES,
      },
    );
    return;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") {
      pythonUnavailable = true;
    } else {
      const stderr = String((err as { stderr?: Buffer | string })?.stderr ?? "");
      if (stderr.trim()) {
        throw new Error(stderr.trim());
      }
      throw err;
    }
  }

  if (pythonUnavailable) {
    let listing: string;
    try {
      listing = execFileSync("unzip", ["-Z", "-l", zipPath], {
        encoding: "utf8",
        stdio: "pipe",
        timeout: ZIP_TIMEOUT_MS,
        maxBuffer: ZIP_MAX_BUFFER_BYTES,
      });
    } catch (err) {
      if (isZipSecurityOrExtractionError(err)) throw err;
      throw new Error("ZIP extraction is unavailable in this environment");
    }
    const lines = listing
      .split(/\r?\n/)
      .filter((line) => /^[dlrwxstST-]{10}\s+/.test(line));
    if (lines.length > MAX_ZIP_ENTRIES) {
      throw new Error(
        `Zip archive has too many entries (${lines.length} > ${MAX_ZIP_ENTRIES})`,
      );
    }
    let totalBytes = 0;
    for (const line of lines) {
      if (line.startsWith("l")) {
        throw new Error(`Zip symlink entry rejected: ${line}`);
      }
      const m =
        /^[dlrwxstST-]{10}\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+\S+\s+\S+\s+(.*)$/.exec(line);
      if (!m) {
        throw new Error(`Unsafe or unparseable zip listing entry rejected: ${line}`);
      }
      const entrySize = Number(m[1]);
      const entryName = m[2] ?? "";
      if (isUnsafeZipEntryPath(entryName)) {
        throw new Error(`Unsafe zip entry path rejected: ${entryName}`);
      }
      totalBytes += entrySize;
      if (totalBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
        throw new Error(
          `Zip archive exceeds max uncompressed size (${MAX_ZIP_UNCOMPRESSED_BYTES} bytes)`,
        );
      }
      const target = resolve(normalizedDest, entryName);
      if (target !== normalizedDest && !target.startsWith(normalizedDest + sep)) {
        throw new Error(`Zip entry escapes destination: ${entryName}`);
      }
    }
    execFileSync("unzip", ["-o", "-qq", zipPath, "-d", normalizedDest], {
      stdio: "pipe",
      timeout: ZIP_TIMEOUT_MS,
      maxBuffer: ZIP_MAX_BUFFER_BYTES,
    });
    return;
  }

  throw new Error("ZIP extraction is unavailable in this environment");
}

function copyDirSkippingSymlinks(srcDir: string, destDir: string): void {
  mkdirSync(destDir, { recursive: true });
  const entries = readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = join(srcDir, entry.name);
    const destPath = join(destDir, entry.name);
    const st = lstatSync(srcPath);
    if (st.isSymbolicLink()) {
      continue;
    }
    if (st.isDirectory()) {
      copyDirSkippingSymlinks(srcPath, destPath);
    } else if (st.isFile()) {
      copyFileSync(srcPath, destPath);
    }
  }
}

function validateManifestV4ForInstall(
  raw: unknown,
  sourcePath: string,
): CompatPluginRecord["manifest"] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Manifest must be a JSON object (${sourcePath})`);
  }
  const rec = raw as Record<string, unknown>;
  if (rec.manifest_version !== 4) {
    throw new Error(
      `Unsupported manifest_version: expected 4, received ${String(rec.manifest_version)}`,
    );
  }
  const slug = typeof rec.slug === "string" ? rec.slug.trim() : "";
  if (!isSafePluginSlug(slug)) {
    throw new Error("Invalid or unsafe plugin slug in manifest.json");
  }
  const name = typeof rec.name === "string" ? rec.name.trim() : "";
  if (!name) {
    throw new Error("Manifest missing non-empty string 'name'");
  }
  const version = typeof rec.version === "string" ? rec.version.trim() : "";
  if (!version) {
    throw new Error("Manifest missing non-empty string 'version'");
  }
  const rawType = rec.type ?? "extension";
  if (typeof rawType !== "string" || !VALID_MANIFEST_TYPES.has(rawType)) {
    throw new Error(`Invalid plugin type "${String(rawType)}"`);
  }
  if (!Array.isArray(rec.platform) || rec.platform.length === 0) {
    throw new Error("Manifest 'platform' must be a non-empty array");
  }
  const platform: string[] = [];
  for (const p of rec.platform) {
    if (typeof p !== "string" || !VALID_MANIFEST_PLATFORMS.has(p)) {
      throw new Error(`Unsupported platform entry "${String(p)}"`);
    }
    platform.push(p);
  }
  let dependencies: string[] | undefined;
  if (rec.dependencies !== undefined) {
    if (!Array.isArray(rec.dependencies)) {
      throw new Error("Manifest 'dependencies' must be an array");
    }
    dependencies = [];
    for (const d of rec.dependencies) {
      if (typeof d !== "string" || d.trim().length === 0) {
        throw new Error("Manifest 'dependencies' entries must be non-empty strings");
      }
      dependencies.push(d.trim());
    }
  }
  let injects: { main?: string; preload?: string; renderer?: string } | undefined;
  if (rec.injects !== undefined) {
    if (!rec.injects || typeof rec.injects !== "object" || Array.isArray(rec.injects)) {
      throw new Error("Manifest 'injects' must be an object");
    }
    injects = {};
    const inj = rec.injects as Record<string, unknown>;
    for (const key of ["main", "preload", "renderer"] as const) {
      const val = inj[key];
      if (val === undefined || val === null || val === "") continue;
      if (typeof val !== "string") {
        throw new Error(`Manifest 'injects.${key}' must be a string path`);
      }
      injects[key] = val;
    }
  }
  return {
    manifest_version: 4,
    type: rawType,
    name,
    slug,
    version,
    platform,
    ...(typeof rec.description === "string" ? { description: rec.description } : {}),
    ...(rec.thumb === null || typeof rec.thumb === "string" ? { thumb: rec.thumb } : {}),
    ...(rec.thumbnail === null || typeof rec.thumbnail === "string"
      ? { thumbnail: rec.thumbnail }
      : {}),
    ...(dependencies ? { dependencies } : {}),
    ...(injects ? { injects } : {}),
  };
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
  onRevokePermissions?: (slug: string) => unknown;
}): {
  llConfigPath: string;
  discovery: {
    plugins: CompatPluginRecord[];
    warnings: Array<{ dir: string; reason: string }>;
    cycles?: string[][];
    duplicates?: DuplicatePluginSummary[];
    missingDependencies?: MissingDependencySummary[];
    disabledDependencies?: DisabledDependencySummary[];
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
    onRevokePermissions: options.onRevokePermissions,
  });
  const enablePlugins = llConfig.enable_plugins !== false;
  const disabledSet = new Set<string>(
    Array.isArray(llConfig.disabled_plugins) ? llConfig.disabled_plugins : [],
  );

  const rawDiscovery = compatMod
    ? compatMod.discoverLiteLoaderPlugins(pluginsDir, dataDir, {
        platform: process.platform,
        disabledSlugs: disabledSet,
        virtualDependencies: new Set(["ipc_interceptor"]),
      })
    : { plugins: [] as CompatPluginRecord[], warnings: [] };

  // Dual-track discovery: suppress v4 warnings for directories holding Manifest vNext (`manifestVersion === 2`).
  const normalizeCmpDir = (p: string): string => {
    const abs = resolve(p);
    return process.platform === "win32" ? abs.toLowerCase() : abs;
  };
  const vnextDirSet = new Set<string>();
  if (existsSync(pluginsDir)) {
    try {
      for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const dir = join(pluginsDir, entry.name);
        if (isVNextPluginDir(dir)) {
          vnextDirSet.add(normalizeCmpDir(dir));
        }
      }
    } catch {
      // Non-fatal directory read error
    }
  }
  const discovery = {
    ...rawDiscovery,
    warnings: rawDiscovery.warnings.filter(
      (warn) => !vnextDirSet.has(normalizeCmpDir(warn.dir)),
    ),
  };

  const loggedWarningReasons = new Set<string>();
  for (const warn of discovery.warnings) {
    loggedWarningReasons.add(warn.reason);
    logBoot("WARN", `Compat plugin discovery warning (${warn.dir}): ${warn.reason}`);
  }
  for (const dup of discovery.duplicates ?? []) {
    if (!loggedWarningReasons.has(dup.reason)) {
      logBoot("WARN", `Compat plugin duplicate slug (${dup.droppedDir}): ${dup.reason}`);
    }
  }
  for (const cycle of discovery.cycles ?? []) {
    const msg = `Dependency cycle detected: ${cycle.join(" -> ")}`;
    if (!loggedWarningReasons.has(msg)) {
      logBoot("WARN", `Compat plugin ${msg}`);
    }
  }
  for (const missing of discovery.missingDependencies ?? []) {
    const msg = `Plugin "${missing.slug}" requires missing dependency "${missing.dependency}"`;
    if (!loggedWarningReasons.has(msg)) {
      logBoot("WARN", `Compat plugin ${msg}`);
    }
  }
  for (const disabled of discovery.disabledDependencies ?? []) {
    const msg = `Plugin "${disabled.slug}" depends on ${disabled.reason} plugin "${disabled.dependency}"`;
    if (!loggedWarningReasons.has(msg)) {
      logBoot("WARN", `Compat plugin ${msg}`);
    }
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
  logBoot?: BootLogger;
  getRouterToken: () => string | undefined;
  getMilkyStatus: () => { loaded: boolean; version: string; actionsCount: number };
  addCleanup: (fn: () => void) => void;
  parseManifestV4?: (raw: unknown, sourcePath?: string) => CompatPluginRecord["manifest"];
  getVNextPlugins?: () => SettingsVNextPluginEntry[];
  getPendingRestartV4Plugins?: () => PendingRestartPluginEntry[];
  getSettingsPages?: () => readonly SettingsPageRegistration[];
  onPluginInstalled?: (info: {
    id: string;
    installDir?: string;
    source?: string;
    format?: "vnext" | "v4";
  }) => void;
  getPermissionsSummary?: (
    v4Plugins: readonly CompatPluginRecord[],
  ) => SettingsPermissionsSummary;
  onDisablePlugin?: (id: string) => Promise<void> | void;
  onTogglePlugin?: (
    id: string,
    enabled: boolean,
  ) => Promise<{
    ok: boolean;
    slug: string;
    enabled: boolean;
    restartRequired: boolean;
    restartReason?: RestartReasonCode;
    error?: string;
  }>;
  onReloadPlugin?: (id: string) => Promise<HotReloadResult>;
  onDeletePlugin?: (
    id: string,
    opts: { deleteSelf: boolean; deleteData: boolean; revokePermissions: boolean },
  ) => Promise<{
    ok: boolean;
    slug: string;
    deleteSelf: boolean;
    deleteData: boolean;
    deletedNow: boolean;
    restartRequired: boolean;
    restartReason?: RestartReasonCode;
    deferred?: boolean;
    error?: string;
  }>;
  onRelaunchQQ?: () => Promise<{ ok: boolean; error?: string }>;
  getRendererManifest?: () => unknown[];
  onRendererAck?: (payload: unknown) => { ok: boolean };
  createMarketSwapHooks?: (pluginId: string) => SwapHooks | undefined;
  onGrantPermissions?: (
    id: string,
    permissions: string[],
    version?: string,
  ) => Promise<{
    ok: boolean;
    requiresRestart?: boolean;
    restartRequired?: boolean;
    restartReason?: RestartReasonCode;
    error?: string;
    record?: unknown;
  }>;
  onRevokePermissions?: (
    id: string,
    permissions?: string[],
  ) => Promise<{
    ok: boolean;
    requiresRestart?: boolean;
    restartRequired?: boolean;
    restartReason?: RestartReasonCode;
    error?: string;
    record?: unknown;
  }>;
  onDeleteGrant?: (id: string) => boolean;
  onSetPluginConfig?: (
    id: string,
    key: string,
    value: unknown,
  ) => Promise<{ ok: boolean; id?: string; key?: string; value?: unknown; config?: Record<string, unknown>; error?: string }>;
  getMarketBridge?: () => MarketIpcBridge | undefined;
}

export interface CompatLoaderBridge {
  liteLoaderGlobal: Record<string, unknown>;
  installPluginFromFile(rawFilePath: string): PluginInstallResult;
  setPluginDisabled(slug: string, disabled: boolean, notifyDisable?: boolean): boolean;
  getDisabledSlugs(): Set<string>;
  flushConfigsSync(): void;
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
    logBoot,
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
        if (!isSafePluginSlug(slug)) continue;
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
      if (!isSafePluginSlug(slug)) continue;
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
    if (!isSafePluginSlug(slug)) {
      return defaults;
    }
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
    if (!isSafePluginSlug(slug)) {
      return false;
    }
    try {
      configCache.set(slug, cloneConfigObj(nextConfig));
      dirtyConfigSlugs.add(slug);
      scheduleConfigFlush();
      return true;
    } catch {
      return false;
    }
  };

  const getMutablePluginsMap = (): Record<string, Record<string, unknown>> | undefined => {
    const plugins = liteLoaderGlobal.plugins;
    if (plugins && typeof plugins === "object" && !Array.isArray(plugins)) {
      return plugins as Record<string, Record<string, unknown>>;
    }
    return undefined;
  };

  const setPluginDisabled = (
    slug: string,
    disabled: boolean,
    notifyDisable = true,
  ): boolean => {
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
      const pluginsMap = getMutablePluginsMap();
      const entry = pluginsMap?.[slug];
      if (entry && typeof entry === "object") {
        const found = discoveryPlugins.find((p) => p.manifest.slug === slug);
        entry.disabled = found && isSkippedCompatPlugin(found) ? false : disabled;
      }
      if (disabled && notifyDisable && options.onDisablePlugin) {
        void Promise.resolve(options.onDisablePlugin(slug)).catch(() => {
          // Non-fatal hot-disable failure
        });
      }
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
    __asyncWork?: Promise<unknown>;
  } => {
    if (!isSafePluginSlug(slug)) {
      return { ok: false, error: "Invalid plugin slug" };
    }
    const { deleteSelf, deleteData, revokePermissions } = parseDeleteFlags(flags);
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
    if (!deleteSelf && !deleteData && !revokePermissions) {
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

    const runDeleteSideEffects = (): Promise<unknown> | undefined => {
      const tasks: Promise<unknown>[] = [];
      if (deleteSelf && options.onDisablePlugin) {
        tasks.push(
          Promise.resolve(options.onDisablePlugin(slug)).catch(() => {
            // Non-fatal hot-disable failure during deletion
          }),
        );
      }
      if (revokePermissions && options.onDeleteGrant) {
        try {
          options.onDeleteGrant(slug);
        } catch {
          // Non-fatal permission grant cleanup failure during deletion
        }
      } else if (revokePermissions && options.onRevokePermissions) {
        tasks.push(
          Promise.resolve(options.onRevokePermissions(slug)).catch(() => {
            // Non-fatal permission revocation failure during deletion
          }),
        );
      }
      if (tasks.length === 0) return undefined;
      return Promise.all(tasks);
    };

    if (now) {
      try {
        if (deleteSelf && !safeRemoveJailedDir(pluginPath, profile.plugins)) {
          return { ok: false, error: "Target plugin directory escapes plugins root" };
        }
        if (deleteData && !safeRemoveJailedDir(dataPath, profile.data)) {
          return { ok: false, error: "Target plugin data directory escapes data root" };
        }
        if (deleteData) {
          configCache.delete(slug);
          dirtyConfigSlugs.delete(slug);
        }
        delete existingDeleting[slug];
        if (deleteSelf) {
          disabledList.delete(slug);
          const pluginsMap = getMutablePluginsMap();
          if (pluginsMap && Object.prototype.hasOwnProperty.call(pluginsMap, slug)) {
            delete pluginsMap[slug];
          }
        }
        cfg.deleting_plugins = existingDeleting;
        cfg.disabled_plugins = [...disabledList];
        atomicWriteFile(llConfigPath, JSON.stringify(cfg, null, 2));
        const asyncWork = runDeleteSideEffects();
        return {
          ok: true,
          slug,
          deleteSelf,
          deleteData,
          deletedNow: true,
          restartRequired: false,
          ...(asyncWork ? { __asyncWork: asyncWork } : {}),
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
      ...(revokePermissions ? { revoke_permissions: true } : {}),
    };
    cfg.deleting_plugins = existingDeleting;
    disabledList.add(slug);
    cfg.disabled_plugins = [...disabledList];
    try {
      atomicWriteFile(llConfigPath, JSON.stringify(cfg, null, 2));
      if (deleteData) {
        configCache.delete(slug);
        dirtyConfigSlugs.delete(slug);
      }
      const pluginsMap = getMutablePluginsMap();
      const entry = pluginsMap?.[slug];
      if (entry && typeof entry === "object") {
        entry.disabled = true;
      }
      const asyncWork = runDeleteSideEffects();
      return {
        ok: true,
        slug,
        deleteSelf,
        deleteData,
        deletedNow: false,
        restartRequired: true,
        ...(asyncWork ? { __asyncWork: asyncWork } : {}),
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

  const getDisabledSlugs = (): Set<string> => {
    const cfg = readJsonFile<LiteLoaderConfigFile>(llConfigPath, {
      enable_plugins: true,
      disabled_plugins: [],
      deleting_plugins: {},
    });
    return new Set<string>(
      Array.isArray(cfg.disabled_plugins) ? cfg.disabled_plugins : [],
    );
  };

  const buildSettingsPluginList = (perfSnapshot?: PerfSnapshot | null) => {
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
    const perfBySlug = new Map<string, PerfSnapshot["plugins"][number]>();
    if (perfSnapshot && Array.isArray(perfSnapshot.plugins)) {
      for (const stat of perfSnapshot.plugins) {
        if (!stat || typeof stat !== "object") continue;
        const key = stat.slug || stat.pluginId;
        if (key) perfBySlug.set(key, stat);
      }
    }

    const vnextEntries = options.getVNextPlugins?.() ?? [];
    const activeV4BySlug = new Map<string, CompatPluginRecord>();
    for (const rec of discoveryPlugins) {
      const skipped = isSkippedCompatPlugin(rec);
      const isDisabled = skipped ? false : liveDisabled.has(rec.manifest.slug);
      if (!skipped && !isDisabled && !rec.incompatible) {
        activeV4BySlug.set(rec.manifest.slug, rec);
      }
    }
    const activeVNextById = new Map<string, SettingsVNextPluginEntry>();
    for (const vnext of vnextEntries) {
      if (!liveDisabled.has(vnext.id)) {
        activeVNextById.set(vnext.id, vnext);
      }
    }

    // Compute active `replaces` conflicts between enabled vNext plugins and enabled v4/vNext plugins.
    const conflicts: SettingsConflictSummary[] = [];
    const conflictsByPluginId = new Map<string, Set<string>>();
    const addConflictTag = (pluginKey: string, otherKey: string): void => {
      let set = conflictsByPluginId.get(pluginKey);
      if (!set) {
        set = new Set<string>();
        conflictsByPluginId.set(pluginKey, set);
      }
      set.add(otherKey);
    };
    for (const vnext of vnextEntries) {
      if (liveDisabled.has(vnext.id)) continue;
      if (!Array.isArray(vnext.replaces) || vnext.replaces.length === 0) continue;
      for (const targetSlug of vnext.replaces) {
        if (!targetSlug || targetSlug === vnext.id) continue;
        const v4Hit = activeV4BySlug.get(targetSlug);
        if (v4Hit) {
          conflicts.push({
            vnextId: vnext.id,
            vnextName: vnext.name,
            replacesSlug: v4Hit.manifest.slug,
            replacesName: v4Hit.manifest.name,
          });
          addConflictTag(vnext.id, v4Hit.manifest.slug);
          addConflictTag(v4Hit.manifest.slug, vnext.id);
          continue;
        }
        const vnextHit = activeVNextById.get(targetSlug);
        if (vnextHit) {
          conflicts.push({
            vnextId: vnext.id,
            vnextName: vnext.name,
            replacesSlug: vnextHit.id,
            replacesName: vnextHit.name,
          });
          addConflictTag(vnext.id, vnextHit.id);
          addConflictTag(vnextHit.id, vnext.id);
        }
      }
    }

    const list: Array<Record<string, unknown>> = [];
    let hasIpcShimEntry = false;

    for (const vnext of vnextEntries) {
      const perfStat = perfBySlug.get(vnext.id);
      const conflictList = conflictsByPluginId.get(vnext.id);
      const normalizedAuthors = vnext.author
        ? typeof vnext.author === "string"
          ? [{ name: vnext.author }]
          : [{ name: vnext.author.name, ...(vnext.author.url ? { link: vnext.author.url } : {}) }]
        : undefined;
      list.push({
        slug: vnext.id,
        id: vnext.id,
        name: vnext.name,
        version: vnext.version,
        type: vnext.category ?? "extension",
        description: vnext.description ?? "",
        disabled: liveDisabled.has(vnext.id),
        incompatible: false,
        replacedByShim: false,
        virtual: false,
        pendingDelete: Object.prototype.hasOwnProperty.call(liveDeleting, vnext.id),
        pluginPath: vnext.pluginPath,
        pluginFormat: "vnext" as const,
        installed: vnext.installed ?? true,
        pendingRestart: Boolean(vnext.pendingRestart),
        permissionTier: vnext.permissionTier,
        permissionStatus: vnext.permissionStatus,
        ...(vnext.requestedPermissions ? { requestedPermissions: [...vnext.requestedPermissions] } : {}),
        ...(vnext.grantedPermissions ? { grantedPermissions: [...vnext.grantedPermissions] } : {}),
        ...(vnext.missingPermissions ? { missingPermissions: [...vnext.missingPermissions] } : {}),
        ...(vnext.addedPermissions ? { addedPermissions: [...vnext.addedPermissions] } : {}),
        ...(vnext.replaces && vnext.replaces.length > 0 ? { replaces: [...vnext.replaces] } : {}),
        ...(conflictList && conflictList.size > 0 ? { conflicts: [...conflictList] } : {}),
        ...(vnext.category ? { category: vnext.category } : {}),
        ...(vnext.configSchema ? { configSchema: vnext.configSchema } : {}),
        ...(vnext.configValues ? { configValues: vnext.configValues } : {}),
        ...(normalizedAuthors ? { authors: normalizedAuthors } : {}),
        ...(vnext.thumb ? { thumb: vnext.thumb } : {}),
        ...(vnext.error ? { error: vnext.error } : {}),
        ...(perfStat
          ? {
              slowCalls: perfStat.slowCalls,
              consecutiveSlowCalls: perfStat.consecutiveSlowCalls,
              throttled: perfStat.throttled,
              avgMs: perfStat.avgMs,
            }
          : {}),
      });
    }

    const pendingV4Entries = options.getPendingRestartV4Plugins?.() ?? [];
    const pendingV4BySlug = new Map<string, PendingRestartPluginEntry>();
    for (const p of pendingV4Entries) {
      pendingV4BySlug.set(p.slug, p);
    }

    for (const rec of discoveryPlugins) {
      const skipped = isSkippedCompatPlugin(rec);
      if (rec.manifest.slug === "ipc_interceptor") hasIpcShimEntry = true;
      const pendingOverride = pendingV4BySlug.get(rec.manifest.slug);
      if (pendingOverride) {
        pendingV4BySlug.delete(rec.manifest.slug);
        const conflictList = conflictsByPluginId.get(pendingOverride.slug);
        list.push({
          ...pendingOverride,
          disabled: skipped ? false : liveDisabled.has(pendingOverride.slug),
          replacedByShim: skipped,
          pendingDelete: Object.prototype.hasOwnProperty.call(
            liveDeleting,
            pendingOverride.slug,
          ),
          ...(conflictList && conflictList.size > 0 ? { conflicts: [...conflictList] } : {}),
        });
        continue;
      }
      const rawThumb =
        typeof rec.manifest.thumb === "string" && rec.manifest.thumb.length > 0
          ? rec.manifest.thumb
          : typeof rec.manifest.thumbnail === "string" && rec.manifest.thumbnail.length > 0
            ? rec.manifest.thumbnail
            : undefined;
      let thumbUrl: string | undefined;
      if (rawThumb) {
        const candidateThumb = resolve(rec.path.plugin, rawThumb);
        if (existsSync(candidateThumb) && isPathWithinRoots(candidateThumb, [rec.path.plugin])) {
          thumbUrl = pathToLocalUrl(candidateThumb);
        }
      }
      const perfStat = perfBySlug.get(rec.manifest.slug);
      const conflictList = conflictsByPluginId.get(rec.manifest.slug);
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
        pluginFormat: "v4" as const,
        ...(conflictList && conflictList.size > 0 ? { conflicts: [...conflictList] } : {}),
        ...(rec.manifest.authors ? { authors: rec.manifest.authors } : {}),
        ...(rec.manifest.repository ? { repository: rec.manifest.repository } : {}),
        ...(rec.manifest.dependencies ? { dependencies: rec.manifest.dependencies } : {}),
        ...(thumbUrl ? { thumb: thumbUrl } : {}),
        ...(perfStat
          ? {
              slowCalls: perfStat.slowCalls,
              consecutiveSlowCalls: perfStat.consecutiveSlowCalls,
              throttled: perfStat.throttled,
              avgMs: perfStat.avgMs,
            }
          : {}),
      });
    }

    for (const pendingV4 of pendingV4BySlug.values()) {
      if (pendingV4.slug === "ipc_interceptor") hasIpcShimEntry = true;
      const conflictList = conflictsByPluginId.get(pendingV4.slug);
      list.push({
        ...pendingV4,
        disabled: liveDisabled.has(pendingV4.slug),
        pendingDelete: Object.prototype.hasOwnProperty.call(liveDeleting, pendingV4.slug),
        ...(conflictList && conflictList.size > 0 ? { conflicts: [...conflictList] } : {}),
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
        pluginFormat: "v4" as const,
      });
    }

    return {
      enablePlugins: liveCfg.enable_plugins !== false,
      plugins: list,
      conflicts,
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
    let stageDir: string | undefined;
    let backupDir: string | undefined;
    let movedToBackup = false;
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
      let rawManifest: unknown;
      try {
        rawManifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      } catch (err) {
        return {
          ok: false,
          error: `Invalid manifest.json (${manifestPath}): ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      if (isVNextManifestObject(rawManifest)) {
        const rec = rawManifest as Record<string, unknown>;
        const id = typeof rec.id === "string" ? rec.id.trim() : "";
        if (!isSafePluginSlug(id)) {
          return { ok: false, error: "Invalid or unsafe plugin id in manifest.json" };
        }
        const name = typeof rec.name === "string" ? rec.name.trim() : "";
        if (!name) {
          return { ok: false, error: "Manifest missing non-empty string 'name'" };
        }
        const version = typeof rec.version === "string" ? rec.version.trim() : "";
        if (!version) {
          return { ok: false, error: "Manifest missing non-empty string 'version'" };
        }
        const destDir = resolve(profile.plugins, id);
        if (!isPathWithinRoots(destDir, [profile.plugins])) {
          return { ok: false, error: "Target plugin directory escapes plugins root" };
        }
        mkdirSync(profile.plugins, { recursive: true });

        const nonce = `${process.pid}-${randomBytes(6).toString("hex")}`;
        stageDir = join(profile.plugins, `.${id}.staging-${nonce}`);
        backupDir = join(profile.plugins, `.${id}.backup-${nonce}`);
        copyDirSkippingSymlinks(sourceRoot, stageDir);

        if (existsSync(destDir)) {
          renameSync(destDir, backupDir);
          movedToBackup = true;
        }
        renameSync(stageDir, destDir);
        stageDir = undefined;

        if (movedToBackup && existsSync(backupDir)) {
          try {
            rmSync(backupDir, { recursive: true, force: true });
          } catch {
            // Best-effort backup cleanup
          }
          movedToBackup = false;
        }

        try {
          options.onPluginInstalled?.({ id, installDir: destDir, format: "vnext" });
        } catch {
          // Non-fatal pending-restart registry refresh error
        }

        return {
          ok: true,
          slug: id,
          name,
          version,
          format: "vnext",
          restartRequired: true,
        };
      }

      const manifest = options.parseManifestV4
        ? options.parseManifestV4(rawManifest, manifestPath)
        : validateManifestV4ForInstall(rawManifest, manifestPath);
      const slug = typeof manifest.slug === "string" ? manifest.slug.trim() : "";
      if (!isSafePluginSlug(slug)) {
        return { ok: false, error: "Invalid or unsafe plugin slug in manifest.json" };
      }
      const destDir = resolve(profile.plugins, slug);
      if (!isPathWithinRoots(destDir, [profile.plugins])) {
        return { ok: false, error: "Target plugin directory escapes plugins root" };
      }
      mkdirSync(profile.plugins, { recursive: true });

      const nonce = `${process.pid}-${randomBytes(6).toString("hex")}`;
      stageDir = join(profile.plugins, `.${slug}.staging-${nonce}`);
      backupDir = join(profile.plugins, `.${slug}.backup-${nonce}`);
      copyDirSkippingSymlinks(sourceRoot, stageDir);

      if (existsSync(destDir)) {
        renameSync(destDir, backupDir);
        movedToBackup = true;
      }
      renameSync(stageDir, destDir);
      stageDir = undefined;

      if (movedToBackup && existsSync(backupDir)) {
        try {
          rmSync(backupDir, { recursive: true, force: true });
        } catch {
          // Best-effort backup cleanup
        }
        movedToBackup = false;
      }

      const resolveInject = (rel?: string): string | null =>
        rel ? resolve(destDir, rel) : null;
      const pluginsMap = getMutablePluginsMap();
      if (pluginsMap) {
        const liveCfg = readJsonFile<LiteLoaderConfigFile>(llConfigPath, {});
        const liveDisabled = new Set<string>(
          Array.isArray(liveCfg.disabled_plugins) ? liveCfg.disabled_plugins : [],
        );
        pluginsMap[slug] = {
          manifest: structuredClone(manifest),
          disabled: liveDisabled.has(slug),
          incompatible: false,
          path: {
            plugin: destDir,
            data: join(profile.data, slug),
            injects: {
              main: resolveInject(manifest.injects?.main),
              preload: resolveInject(manifest.injects?.preload),
              renderer: resolveInject(manifest.injects?.renderer),
            },
          },
        };
      }

      try {
        options.onPluginInstalled?.({ id: slug, installDir: destDir, format: "v4" });
      } catch {
        // Non-fatal pending-restart registry refresh error
      }

      return {
        ok: true,
        slug,
        name: manifest.name,
        version: manifest.version,
        format: "v4",
        restartRequired: true,
        restartReason: "v4_compat",
      };
    } catch (err) {
      if (movedToBackup && backupDir && existsSync(backupDir)) {
        try {
          const rawErrMsg = err instanceof Error ? err.message : String(err);
          const slugMatch = /^\.(.+)\.backup-/.exec(basename(backupDir));
          const rollbackDest = slugMatch ? resolve(profile.plugins, slugMatch[1]!) : "";
          if (rollbackDest && !existsSync(rollbackDest)) {
            renameSync(backupDir, rollbackDest);
            movedToBackup = false;
          }
          return { ok: false, error: rawErrMsg };
        } catch {
          // Preserve original error
        }
      }
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      if (stageDir) {
        try {
          rmSync(stageDir, { recursive: true, force: true });
        } catch {
          // Ignore staging cleanup error
        }
      }
      if (movedToBackup && backupDir) {
        try {
          rmSync(backupDir, { recursive: true, force: true });
        } catch {
          // Ignore leftover backup cleanup error
        }
      }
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
    let parsed: URL;
    try {
      parsed = new URL(String(url ?? ""));
    } catch {
      return false;
    }
    if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
      return false;
    }
    try {
      await fn(parsed.href);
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
    const blockedHostIpcLogKeys = new Set<string>();
    const describeBlockedSender = (event: unknown): { protocol: string; sanitized: string } => {
      const rawUrl =
        event && typeof event === "object"
          ? (event as { senderFrame?: { url?: unknown } | null }).senderFrame?.url
          : undefined;
      if (typeof rawUrl !== "string" || rawUrl.length === 0) {
        return { protocol: "unknown:", sanitized: "<empty>" };
      }
      try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol === "data:" || parsed.protocol === "javascript:" || parsed.protocol === "blob:") {
          return { protocol: parsed.protocol, sanitized: `${parsed.protocol}<redacted>` };
        }
        return {
          protocol: parsed.protocol,
          sanitized: `${parsed.protocol}//${parsed.host}${parsed.pathname}`.slice(0, 200),
        };
      } catch {
        const colon = rawUrl.indexOf(":");
        const proto = colon > 0 && colon <= 24 ? rawUrl.slice(0, colon + 1).toLowerCase() : "invalid:";
        return { protocol: proto, sanitized: `<unparseable:${proto}>` };
      }
    };
    const addHostHandle = (
      channel: string,
      fn: (event: unknown, ...args: unknown[]) => unknown,
    ) => {
      addHandle(channel, (ev, ...args) => {
        if (!isHostIpcSenderAllowed(ev)) {
          const sender = describeBlockedSender(ev);
          const dedupeKey = `${channel}\0${sender.protocol}`;
          if (!blockedHostIpcLogKeys.has(dedupeKey)) {
            blockedHostIpcLogKeys.add(dedupeKey);
            logBoot?.(
              "WARN",
              `Blocked host IPC "${channel}" from disallowed sender (${sender.protocol} ${sender.sanitized})`,
            );
          }
          return { ok: false, error: "forbidden-sender" };
        }
        return fn(ev, ...args);
      });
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
    addHostHandle("y7nt:settings:getState", () => {
      const perfSnapshot = options.getPerfSnapshot?.() ?? null;
      const { enablePlugins: liveEnable, plugins, conflicts } =
        buildSettingsPluginList(perfSnapshot);
      const flags = runtimeState.getFlags();
      const snapshot = runtimeState.getSnapshot();
      const milky = getMilkyStatus();
      const activeConfig = currentUserConfig ?? DEFAULT_USER_CONFIG;
      const permissions = options.getPermissionsSummary?.(discoveryPlugins) ?? {
        kernelGrantsActive: false,
        grants: [],
      };
      return {
        y7ntVersion: Y7NT_VERSION,
        mode,
        securityProfile: activeConfig.securityProfile,
        perfBoost: activeConfig.perfBoost,
        autoThrottleSlowPlugins: activeConfig.autoThrottleSlowPlugins,
        rendererCssBoost: activeConfig.rendererCssBoost,
        autoMigrateOnUpdate: activeConfig.autoMigrateOnUpdate,
        config: { ...activeConfig },
        perf: perfSnapshot,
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
        settingsPages: sanitizeSettingsPages(options.getSettingsPages?.()),
        permissions,
        conflicts,
      };
    });
    addHostHandle("y7nt:settings:updateConfig", async (_ev, patch) => {
      try {
        const prev = currentUserConfig;
        const next = await saveUserConfigAsync(userConfigPath, patch);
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
    addHostHandle("y7nt:settings:getPerfMetrics", () => {
      return options.getPerfSnapshot?.() ?? null;
    });
    addHostHandle("y7nt:settings:copyRouterToken", () => {
      const token = getRouterToken();
      if (!token) {
        return { ok: false, error: "no-token" };
      }
      const clipboard = (
        rawElectron as { clipboard?: { writeText?: (text: string) => void } } | undefined
      )?.clipboard;
      if (!clipboard || typeof clipboard.writeText !== "function") {
        return { ok: false, error: "clipboard-unavailable" };
      }
      try {
        clipboard.writeText(token);
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    addHostHandle("y7nt:settings:reloadPlugin", async (_ev, id) => {
      const safeId = typeof id === "string" ? id.trim() : "";
      if (!isSafePluginSlug(safeId)) {
        return {
          ok: false,
          id: safeId,
          reloaded: false,
          restartRequired: false,
          durationMs: 0,
          error: "Invalid plugin id",
        };
      }
      if (!options.onReloadPlugin) {
        return {
          ok: false,
          id: safeId,
          reloaded: false,
          restartRequired: true,
          restartReason: "reload_failed" as const,
          durationMs: 0,
          error: "Hot-reload coordinator unavailable",
        };
      }
      return options.onReloadPlugin(safeId);
    });
    addHostHandle("y7nt:settings:relaunchQQ", async () => {
      if (!options.onRelaunchQQ) {
        return { ok: false, error: "Relaunch handler unavailable" };
      }
      return options.onRelaunchQQ();
    });
    addHostHandle("y7nt:vnext:renderer-manifest", () => {
      return options.getRendererManifest?.() ?? [];
    });
    addHostHandle("y7nt:vnext:renderer-ack", (_ev, payload) => {
      return options.onRendererAck?.(payload) ?? { ok: true };
    });
    addHostHandle("y7nt:settings:togglePlugin", async (_ev, slug, enabled) => {
      const safeSlug = String(slug ?? "");
      if (!isSafePluginSlug(safeSlug)) {
        return { ok: false, error: "Invalid plugin slug" };
      }
      const nextEnabled = Boolean(enabled);
      if (options.onTogglePlugin) {
        return options.onTogglePlugin(safeSlug, nextEnabled);
      }
      const ok = setPluginDisabled(safeSlug, !nextEnabled, false);
      if (ok && !nextEnabled && options.onDisablePlugin) {
        try {
          await options.onDisablePlugin(safeSlug);
        } catch {
          // Non-fatal hot-disable failure
        }
      }
      return ok
        ? {
            ok: true,
            slug: safeSlug,
            enabled: nextEnabled,
            restartRequired: true,
            restartReason: "v4_compat" as const,
          }
        : { ok: false, error: "Failed to persist plugin state" };
    });
    addHostHandle("y7nt:settings:openPath", async (_ev, kindOrPath) => {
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
    addHostHandle("y7nt:settings:installPlugin", async (_ev, filePath) => {
      const installRes = installPluginFromFile(String(filePath ?? ""));
      if (!installRes.ok || !installRes.slug) {
        return installRes;
      }
      if (installRes.format === "v4") {
        return {
          ...installRes,
          restartRequired: true,
          restartReason: "v4_compat" as const,
        };
      }
      if (installRes.format === "vnext" && options.onReloadPlugin) {
        const reloadRes = await options.onReloadPlugin(installRes.slug);
        return {
          ...installRes,
          restartRequired: reloadRes.restartRequired,
          ...(reloadRes.restartReason ? { restartReason: reloadRes.restartReason } : {}),
          ...(reloadRes.pendingApproval ? { pendingApproval: true } : {}),
          ...(reloadRes.pendingReapproval ? { pendingReapproval: true } : {}),
        };
      }
      return installRes;
    });
    addHostHandle("y7nt:settings:deletePlugin", async (_ev, slug, deleteDataOrOpts) => {
      const safeSlug = String(slug ?? "");
      if (!isSafePluginSlug(safeSlug)) {
        return { ok: false, error: "Invalid plugin slug" };
      }
      const flags =
        deleteDataOrOpts &&
        typeof deleteDataOrOpts === "object" &&
        !Array.isArray(deleteDataOrOpts)
          ? deleteDataOrOpts
          : Boolean(deleteDataOrOpts);
      const parsedFlags = parseDeleteFlags(flags);
      if (options.onDeletePlugin && (parsedFlags.deleteSelf || parsedFlags.deleteData || parsedFlags.revokePermissions)) {
        const liveRes = await options.onDeletePlugin(safeSlug, parsedFlags);
        if (liveRes.ok || liveRes.restartReason !== "v4_compat") {
          return liveRes;
        }
      }
      const { __asyncWork, ...result } = queueDeletePlugin(safeSlug, flags, false);
      if (__asyncWork) {
        await __asyncWork;
      }
      return {
        ...result,
        ...(result.restartRequired ? { restartReason: "v4_compat" as const } : {}),
      };
    });
    addHostHandle("y7nt:settings:grantPermissions", async (_ev, id, permissions, version) => {
      const safeId = typeof id === "string" ? id.trim() : "";
      if (!isSafePluginSlug(safeId)) {
        return { ok: false, error: "Invalid plugin id" };
      }
      if (!Array.isArray(permissions) || permissions.some((p) => typeof p !== "string" || p.trim().length === 0)) {
        return { ok: false, error: "Invalid permissions array" };
      }
      const cleanPerms = permissions.map((p) => p.trim());
      const cleanVersion = typeof version === "string" && version.trim().length > 0 ? version.trim() : undefined;
      if (!options.onGrantPermissions) {
        return { ok: false, error: "Permission manager unavailable" };
      }
      try {
        return await options.onGrantPermissions(safeId, cleanPerms, cleanVersion);
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    addHostHandle("y7nt:settings:revokePermissions", async (_ev, id, permissions) => {
      const safeId = typeof id === "string" ? id.trim() : "";
      if (!isSafePluginSlug(safeId)) {
        return { ok: false, error: "Invalid plugin id" };
      }
      let cleanPerms: string[] | undefined;
      if (permissions !== undefined) {
        if (!Array.isArray(permissions) || permissions.some((p) => typeof p !== "string" || p.trim().length === 0)) {
          return { ok: false, error: "Invalid permissions array" };
        }
        cleanPerms = permissions.map((p) => p.trim());
      }
      if (!options.onRevokePermissions) {
        return { ok: false, error: "Permission manager unavailable" };
      }
      try {
        return await options.onRevokePermissions(safeId, cleanPerms);
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    addHostHandle("y7nt:settings:setPluginConfig", async (_ev, id, key, value) => {
      const safeId = typeof id === "string" ? id.trim() : "";
      if (!isSafePluginSlug(safeId)) {
        return { ok: false, error: "Invalid plugin id" };
      }
      const safeKey = typeof key === "string" ? key.trim() : "";
      if (!safeKey || UNSAFE_PLUGIN_IDS.has(safeKey)) {
        return { ok: false, error: "Invalid config key" };
      }
      if (!options.onSetPluginConfig) {
        return { ok: false, error: "Plugin config handler unavailable" };
      }
      try {
        return await options.onSetPluginConfig(safeId, safeKey, value);
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
    addHostHandle("y7nt:settings:disableConflicts", (_ev, vnextId) => {
      const safeId = typeof vnextId === "string" ? vnextId.trim() : "";
      if (!isSafePluginSlug(safeId)) {
        return { ok: false, error: "Invalid plugin id" };
      }
      const { conflicts } = buildSettingsPluginList();
      const matching = conflicts.filter((c) => c.vnextId === safeId);
      const disabled: string[] = [];
      for (const conflict of matching) {
        if (!isSafePluginSlug(conflict.replacesSlug)) continue;
        if (setPluginDisabled(conflict.replacesSlug, true)) {
          disabled.push(conflict.replacesSlug);
        }
      }
      return {
        ok: true,
        vnextId: safeId,
        disabled,
        requiresRestart: disabled.length > 0,
      };
    });

    const callMarket = async (
      fn: (bridge: MarketIpcBridge) => Promise<unknown> | unknown,
    ): Promise<unknown> => {
      let bridge: MarketIpcBridge | undefined;
      try {
        bridge = options.getMarketBridge?.();
      } catch {
        bridge = undefined;
      }
      if (!bridge) {
        return { ok: false, error: "market-unavailable" };
      }
      try {
        return await fn(bridge);
      } catch (err) {
        const out: Record<string, unknown> = {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
        if (err && typeof err === "object") {
          const rec = err as { code?: unknown; errorCode?: unknown; conflicts?: unknown };
          const code =
            typeof rec.code === "string" && rec.code
              ? rec.code
              : typeof rec.errorCode === "string" && rec.errorCode
                ? rec.errorCode
                : undefined;
          if (code) out.errorCode = code;
          if (Array.isArray(rec.conflicts)) out.conflicts = rec.conflicts;
        }
        return out;
      }
    };
    const normalizeMarketListResult = async (
      raw: unknown,
      bridge: MarketIpcBridge,
    ): Promise<unknown> => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return raw;
      }
      const rec = raw as Record<string, unknown>;
      if (rec.ok === false) {
        return raw;
      }
      const official =
        rec.official && typeof rec.official === "object" && !Array.isArray(rec.official)
          ? (rec.official as Record<string, unknown>)
          : undefined;
      const community =
        rec.community && typeof rec.community === "object" && !Array.isArray(rec.community)
          ? (rec.community as Record<string, unknown>)
          : undefined;

      const usedMirror =
        typeof rec.usedMirror === "string"
          ? rec.usedMirror
          : typeof official?.usedMirror === "string"
            ? official.usedMirror
            : typeof community?.usedMirror === "string"
              ? community.usedMirror
              : "";

      let fallbackUsed: boolean;
      if (typeof rec.fallbackUsed === "boolean") {
        fallbackUsed = rec.fallbackUsed;
      } else if (
        typeof official?.fallbackUsed === "boolean" ||
        typeof community?.fallbackUsed === "boolean"
      ) {
        fallbackUsed = Boolean(official?.fallbackUsed || community?.fallbackUsed);
      } else {
        let configuredPrimary = "";
        try {
          const settings = await bridge.getSettings();
          if (settings && typeof settings === "object" && !Array.isArray(settings)) {
            const s = settings as Record<string, unknown>;
            configuredPrimary =
              typeof s.mirrorPreset === "string" && s.mirrorPreset !== "custom"
                ? s.mirrorPreset
                : typeof s.mirrorPrefix === "string" && s.mirrorPrefix.trim().length > 0
                  ? `${s.mirrorPrefix.trim().replace(/\/+$/, "")}/`
                  : "direct";
          }
        } catch {
          configuredPrimary = "";
        }
        fallbackUsed = Boolean(
          configuredPrimary &&
            ((typeof official?.usedMirror === "string" &&
              official.usedMirror.length > 0 &&
              official.usedMirror !== configuredPrimary) ||
              (typeof community?.usedMirror === "string" &&
                community.usedMirror.length > 0 &&
                community.usedMirror !== configuredPrimary)),
        );
      }

      const officialFetchedAt =
        typeof official?.fetchedAt === "number" && Number.isFinite(official.fetchedAt)
          ? official.fetchedAt
          : 0;
      const communityFetchedAt =
        typeof community?.fetchedAt === "number" && Number.isFinite(community.fetchedAt)
          ? community.fetchedAt
          : 0;
      const checkedAt =
        typeof rec.checkedAt === "number" && Number.isFinite(rec.checkedAt)
          ? rec.checkedAt
          : Math.max(officialFetchedAt, communityFetchedAt);

      const offlineFallback =
        typeof rec.offlineFallback === "boolean"
          ? rec.offlineFallback
          : Boolean(official?.offlineFallback || community?.offlineFallback);

      return {
        ...rec,
        entries: Array.isArray(rec.entries) ? rec.entries : [],
        usedMirror,
        fallbackUsed,
        checkedAt,
        offlineFallback,
      };
    };

    addHostHandle("y7nt:market:list", (_ev, opts) =>
      callMarket(async (m) => normalizeMarketListResult(await m.list(opts), m)),
    );
    addHostHandle("y7nt:market:refresh", (_ev, opts) =>
      callMarket(async (m) => normalizeMarketListResult(await m.refresh(opts), m)),
    );
    addHostHandle("y7nt:market:install", (_ev, idOrEntry, opts) =>
      callMarket(async (m) => {
        const canonicalId =
          typeof idOrEntry === "string"
            ? idOrEntry.trim()
            : idOrEntry &&
                typeof idOrEntry === "object" &&
                !Array.isArray(idOrEntry) &&
                typeof (idOrEntry as { id?: unknown }).id === "string"
              ? (idOrEntry as { id: string }).id.trim()
              : "";
        if (!canonicalId || !isSafePluginSlug(canonicalId)) {
          return { ok: false, error: "Invalid plugin id" };
        }
        const swapHooks = options.createMarketSwapHooks?.(canonicalId);
        let afterSwapResult: HotReloadResult | undefined;
        let rollbackResult: HotReloadResult | undefined;
        const baseOpts =
          opts && typeof opts === "object" && !Array.isArray(opts)
            ? { ...(opts as Record<string, unknown>) }
            : {};
        const shouldDisableConflicts =
          baseOpts.allowReplaceConflicts === true &&
          baseOpts.disableReplaceConflicts === true;
        const rawConflictSlugs = Array.isArray(baseOpts.conflictSlugs)
          ? baseOpts.conflictSlugs
          : [];
        delete baseOpts.disableReplaceConflicts;
        delete baseOpts.conflictSlugs;
        const mergedOpts: Record<string, unknown> = swapHooks
          ? {
              ...baseOpts,
              onBeforeSwap: async (stagingDir: string, entry?: { id?: string; version?: string; source?: string }) => {
                await swapHooks.onBeforeSwap(stagingDir, entry);
              },
              onAfterSwap: async (targetDir: string, entry?: { id?: string; version?: string; source?: string }) => {
                afterSwapResult = await swapHooks.onAfterSwap(targetDir, entry);
              },
              onRollback: async (
                targetDir: string,
                entry?: { id?: string; version?: string; source?: string },
                err?: unknown,
              ) => {
                rollbackResult = await swapHooks.onRollback(targetDir, entry, err);
              },
            }
          : baseOpts;
        const res = await m.install(canonicalId, mergedOpts);
        if (
          res &&
          typeof res === "object" &&
          !Array.isArray(res) &&
          (res as { ok?: unknown }).ok === true
        ) {
          const rec = res as { id?: unknown; installDir?: unknown; source?: unknown; replacedPlugins?: unknown };
          const installedId =
            typeof rec.id === "string" && isSafePluginSlug(rec.id.trim())
              ? rec.id.trim()
              : canonicalId;
          const disabledConflicts: string[] = [];
          const disabledV4Conflicts: string[] = [];
          if (shouldDisableConflicts) {
            const candidateSlugs =
              rawConflictSlugs.length > 0
                ? rawConflictSlugs
                : Array.isArray(rec.replacedPlugins)
                  ? rec.replacedPlugins
                  : [];
            const pendingV4 = options.getPendingRestartV4Plugins?.() ?? [];
            const seenDisabled = new Set<string>();
            for (const rawSlug of candidateSlugs) {
              const s = typeof rawSlug === "string" ? rawSlug.trim() : "";
              if (!s || s === installedId || seenDisabled.has(s) || !isSafePluginSlug(s)) continue;
              seenDisabled.add(s);
              if (setPluginDisabled(s, true)) {
                disabledConflicts.push(s);
                const isV4 =
                  discoveryPlugins.some((p) => p.manifest.slug === s) ||
                  pendingV4.some((p) => p.slug === s);
                if (isV4) disabledV4Conflicts.push(s);
              }
            }
          }
          const conflictFields =
            disabledConflicts.length > 0
              ? {
                  disabledConflicts,
                  ...(disabledV4Conflicts.length > 0 ? { disabledV4Conflicts } : {}),
                }
              : {};
          const installDir =
            typeof rec.installDir === "string" && rec.installDir.trim().length > 0
              ? rec.installDir.trim()
              : undefined;
          const source = typeof rec.source === "string" ? rec.source : undefined;
          if (source === "community-v4") {
            try {
              options.onPluginInstalled?.({ id: installedId, installDir, source, format: "v4" });
            } catch {
              // Non-fatal pending-restart registry refresh error
            }
            return {
              ...rec,
              ...conflictFields,
              restartRequired: true,
              restartReason: "v4_compat" as const,
            };
          }
          if (!afterSwapResult) {
            try {
              options.onPluginInstalled?.({ id: installedId, installDir, source });
            } catch {
              // Non-fatal pending-restart registry refresh error
            }
            if (options.onReloadPlugin) {
              const reloadRes = await options.onReloadPlugin(installedId);
              const pendingApproval = Boolean(reloadRes.pendingApproval);
              const pendingReapproval = Boolean(reloadRes.pendingReapproval);
              return {
                ...rec,
                ...conflictFields,
                restartRequired: reloadRes.restartRequired,
                ...(reloadRes.restartReason ? { restartReason: reloadRes.restartReason } : {}),
                pendingApproval,
                pendingReapproval,
                requiresApproval: pendingApproval || pendingReapproval,
              };
            }
          }
          if (afterSwapResult) {
            const pendingApproval = Boolean(afterSwapResult.pendingApproval);
            const pendingReapproval = Boolean(afterSwapResult.pendingReapproval);
            return {
              ...rec,
              ...conflictFields,
              restartRequired: afterSwapResult.restartRequired,
              ...(afterSwapResult.restartReason
                ? { restartReason: afterSwapResult.restartReason }
                : {}),
              pendingApproval,
              pendingReapproval,
              requiresApproval: pendingApproval || pendingReapproval,
              reloaded: afterSwapResult.reloaded,
            };
          }
          if (disabledConflicts.length > 0) {
            return { ...rec, ...conflictFields };
          }
        }
        if (rollbackResult) {
          return {
            ...(res && typeof res === "object" && !Array.isArray(res) ? res : {}),
            ok: false,
            restartRequired: rollbackResult.restartRequired,
            restartReason: rollbackResult.restartReason ?? "reload_failed",
            error: rollbackResult.error,
          };
        }
        return res;
      }),
    );
    addHostHandle("y7nt:market:checkUpdates", (_ev, opts) =>
      callMarket((m) => m.checkUpdates(opts)),
    );
    addHostHandle("y7nt:market:getSettings", () =>
      callMarket((m) => m.getSettings()),
    );
    addHostHandle("y7nt:market:setSettings", (_ev, patch) =>
      callMarket((m) => m.setSettings(patch)),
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
    setPluginDisabled,
    getDisabledSlugs,
    flushConfigsSync,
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

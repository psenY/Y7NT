/**
 * Runtime state, structured boot logging, secret redaction, truthful
 * `y7nt-runtime.json` persistence, QQNT chaining, and Milky plugin mounting.
 */

import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { appendFile, mkdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type {
  ManifestVNext,
  PluginLifecycleHooks,
  RuntimeMode,
} from "@y7nt/sdk";
import type { VersionsConfigSnapshot } from "../boot/updater-watch";

export const Y7NT_VERSION = "1.2.2";
export const AUTO_BOOT_SYMBOL = Symbol.for("y7nt.launcher.booted");
export const TESTING_SYMBOL = Symbol.for("y7nt.launcher.testing");
export const PRELOAD_GUARD_SYMBOL_KEY = "y7nt.preload.bundle.loaded";
export const DEFAULT_QQ_MAIN_ENTRY = "./application.asar/app_launcher/index.js";

export type Y7NTSecurityProfile = "safe" | "bot";

export interface Y7NTUserConfig {
  securityProfile: Y7NTSecurityProfile;
  perfBoost: boolean;
  autoThrottleSlowPlugins: boolean;
  rendererCssBoost: boolean;
  autoMigrateOnUpdate: boolean;
}

export const DEFAULT_USER_CONFIG: Readonly<Y7NTUserConfig> = Object.freeze({
  securityProfile: "safe",
  perfBoost: true,
  autoThrottleSlowPlugins: true,
  rendererCssBoost: false,
  autoMigrateOnUpdate: true,
});

export type BootLogLevel = "INFO" | "WARN" | "ERROR";
export interface BootLogger {
  (level: BootLogLevel, message: string): void;
  flushSync?: () => void;
  dispose?: () => void;
}

export interface TruthfulNativeFlags {
  /** True once `wrapper.node` has been observed via `process.dlopen` or attach. */
  wrapperLoaded: boolean;
  /** True only when `NodeIQQNTWrapperEngine` has actually been attached/captured. */
  engineAttached: boolean;
  /** True only when `NodeIQQNTWrapperSession` has actually been attached/captured. */
  sessionAttached: boolean;
  /** Backward-compatible flag strictly equal to `Boolean(sessionAttached)`. */
  wrapperHooked: boolean;
}

export interface RuntimeMetadataSnapshot extends TruthfulNativeFlags {
  pid: number;
  startedAt: string;
  mode: RuntimeMode;
  securityProfile: Y7NTSecurityProfile;
  preloadBundleBytes?: number;
  settingsUiLazy?: boolean;
  profile: string;
  router: {
    url: string;
    port: number;
    token: string;
  };
  hmr?: {
    url: string;
    port: number;
  };
  loadedCompatPlugins: string[];
  loadedVNextPlugins?: string[];
  skippedPlugins: string[];
  kernelGrantsActive?: boolean;
  bootstrapMode?: "app-asar" | "app-launcher";
  crossVersion?: {
    enabled: boolean;
    currentVersion?: string;
    migratedVersions: string[];
    lastSyncAt?: string;
  };
  versionsConfigSnapshot?: VersionsConfigSnapshot;
}

export interface NativeFlagSource {
  readonly isEngineAttached?: boolean;
  readonly isSessionAttached?: boolean;
  readonly api?: {
    readonly wrapper?: unknown;
    readonly engine?: unknown;
    readonly session?: unknown;
  };
}

export interface MilkyMountStatus {
  loaded: boolean;
  version: string;
  actionsCount: number;
}

export function getDefaultRequire(): NodeRequire | undefined {
  return typeof require === "function" ? require : undefined;
}

export function loadSiblingWorkspaceModule<T>(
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

export function atomicWriteFile(filePath: string, content: string): void {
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

export async function atomicWriteFileAsync(
  filePath: string,
  content: string,
  options?: { shouldCommit?: () => boolean },
): Promise<boolean> {
  const dir = dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tmpPath = join(
    dir,
    `.${filePath.split(/[\\/]/).pop() ?? "file"}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    await writeFile(tmpPath, content, "utf8");
    if (options?.shouldCommit) {
      if (!options.shouldCommit()) {
        try {
          await unlink(tmpPath);
        } catch {
          // Ignore stale temp cleanup error
        }
        return false;
      }
      // Synchronous check+rename in the same event-loop tick prevents TOCTOU
      // races where a newer sync write completes before an async rename commits.
      renameSync(tmpPath, filePath);
      return true;
    }
    await rename(tmpPath, filePath);
    return true;
  } catch (err) {
    try {
      await unlink(tmpPath);
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
}

function normalizeSecurityProfileValue(raw: unknown): Y7NTSecurityProfile | undefined {
  if (typeof raw !== "string") return undefined;
  const lowered = raw.trim().toLowerCase();
  if (lowered === "safe" || lowered === "bot") return lowered;
  return undefined;
}

export function sanitizeUserConfigPatch(raw: unknown): Partial<Y7NTUserConfig> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const src = raw as Record<string, unknown>;
  const patch: Partial<Y7NTUserConfig> = {};
  const sec = normalizeSecurityProfileValue(src.securityProfile);
  if (sec) patch.securityProfile = sec;
  if (typeof src.perfBoost === "boolean") patch.perfBoost = src.perfBoost;
  if (typeof src.autoThrottleSlowPlugins === "boolean") {
    patch.autoThrottleSlowPlugins = src.autoThrottleSlowPlugins;
  }
  if (typeof src.rendererCssBoost === "boolean") {
    patch.rendererCssBoost = src.rendererCssBoost;
  }
  if (typeof src.autoMigrateOnUpdate === "boolean") {
    patch.autoMigrateOnUpdate = src.autoMigrateOnUpdate;
  }
  return patch;
}

export function resolveSecurityProfile(options: {
  explicit?: Y7NTSecurityProfile;
  env?: Readonly<Record<string, string | undefined>>;
  mode: RuntimeMode;
  enableMilky?: boolean;
  dlopenTarget?: unknown;
  saved?: Y7NTSecurityProfile;
}): Y7NTSecurityProfile {
  const explicit = normalizeSecurityProfileValue(options.explicit);
  if (explicit) return explicit;

  const env = options.env ?? {};
  const envProfile = normalizeSecurityProfileValue(env.Y7NT_SECURITY_PROFILE);
  if (envProfile) return envProfile;

  if (
    options.mode === "headless" ||
    options.enableMilky === true ||
    options.dlopenTarget !== undefined ||
    env.Y7NT_ENABLE_NATIVE === "1" ||
    env.Y7NT_ENABLE_MILKY === "1" ||
    env.Y7NT_DAEMON === "1"
  ) {
    return "bot";
  }

  const saved = normalizeSecurityProfileValue(options.saved);
  if (saved) return saved;

  return "safe";
}

export function loadUserConfig(
  configPath: string,
  envOverrides?: Readonly<Record<string, string | undefined>>,
): Y7NTUserConfig {
  const raw = readJsonFile<unknown>(configPath, {});
  const sanitized = sanitizeUserConfigPatch(raw);
  const envProfile = normalizeSecurityProfileValue(envOverrides?.Y7NT_SECURITY_PROFILE);
  return {
    securityProfile: envProfile ?? sanitized.securityProfile ?? DEFAULT_USER_CONFIG.securityProfile,
    perfBoost: sanitized.perfBoost ?? DEFAULT_USER_CONFIG.perfBoost,
    autoThrottleSlowPlugins:
      sanitized.autoThrottleSlowPlugins ?? DEFAULT_USER_CONFIG.autoThrottleSlowPlugins,
    rendererCssBoost: sanitized.rendererCssBoost ?? DEFAULT_USER_CONFIG.rendererCssBoost,
    autoMigrateOnUpdate:
      sanitized.autoMigrateOnUpdate ?? DEFAULT_USER_CONFIG.autoMigrateOnUpdate,
  };
}

export function saveUserConfig(
  configPath: string,
  patch: unknown,
): Y7NTUserConfig {
  const existing = loadUserConfig(configPath);
  const cleanPatch = sanitizeUserConfigPatch(patch);
  const next: Y7NTUserConfig = {
    securityProfile: cleanPatch.securityProfile ?? existing.securityProfile,
    perfBoost: cleanPatch.perfBoost ?? existing.perfBoost,
    autoThrottleSlowPlugins:
      cleanPatch.autoThrottleSlowPlugins ?? existing.autoThrottleSlowPlugins,
    rendererCssBoost: cleanPatch.rendererCssBoost ?? existing.rendererCssBoost,
    autoMigrateOnUpdate:
      cleanPatch.autoMigrateOnUpdate ?? existing.autoMigrateOnUpdate,
  };
  atomicWriteFile(configPath, JSON.stringify(next, null, 2));
  return next;
}

export async function saveUserConfigAsync(
  configPath: string,
  patch: unknown,
): Promise<Y7NTUserConfig> {
  const existing = loadUserConfig(configPath);
  const cleanPatch = sanitizeUserConfigPatch(patch);
  const next: Y7NTUserConfig = {
    securityProfile: cleanPatch.securityProfile ?? existing.securityProfile,
    perfBoost: cleanPatch.perfBoost ?? existing.perfBoost,
    autoThrottleSlowPlugins:
      cleanPatch.autoThrottleSlowPlugins ?? existing.autoThrottleSlowPlugins,
    rendererCssBoost: cleanPatch.rendererCssBoost ?? existing.rendererCssBoost,
    autoMigrateOnUpdate:
      cleanPatch.autoMigrateOnUpdate ?? existing.autoMigrateOnUpdate,
  };
  await atomicWriteFileAsync(configPath, JSON.stringify(next, null, 2));
  return next;
}

export function formatErrorDetail(err: unknown): string {
  if (err instanceof Error) {
    return err.stack ? err.stack : `${err.name}: ${err.message}`;
  }
  return String(err);
}

export function redactSecrets(text: string, secret?: string): string {
  if (!secret || secret.length === 0) return text;
  return text.split(secret).join("[REDACTED]");
}

const MAX_BOOT_LOG_BUFFER = 2000;
const MAX_BOOT_LOG_BYTES = 2 * 1024 * 1024;

export function createBootLogger(
  logPath: string,
  getSecret: () => string | undefined,
): BootLogger {
  const buffer: string[] = [];
  let droppedLines = 0;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let flushInFlight: Promise<void> | undefined;
  let dirEnsured = false;
  let disposed = false;

  const drainBuffer = (): string => {
    if (buffer.length === 0 && droppedLines === 0) return "";
    const prefix =
      droppedLines > 0
        ? `${new Date().toISOString()} [WARN] BootLogger dropped ${droppedLines} buffered line(s) due to cap (${MAX_BOOT_LOG_BUFFER})\n`
        : "";
    droppedLines = 0;
    const chunk = prefix + buffer.join("");
    buffer.length = 0;
    return chunk;
  };

  const rotateIfNeededAsync = async (): Promise<void> => {
    try {
      const info = await stat(logPath);
      if (info.size >= MAX_BOOT_LOG_BYTES) {
        await rename(logPath, `${logPath}.1`);
      }
    } catch {
      // File may not exist yet or rotation unsupported.
    }
  };

  const rotateIfNeededSync = (): void => {
    try {
      const info = statSync(logPath);
      if (info.size >= MAX_BOOT_LOG_BYTES) {
        renameSync(logPath, `${logPath}.1`);
      }
    } catch {
      // File may not exist yet or rotation unsupported.
    }
  };

  const clearTimer = (): void => {
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
  };

  const flushAsync = (): void => {
    clearTimer();
    if (flushInFlight || (buffer.length === 0 && droppedLines === 0)) return;
    const chunk = drainBuffer();
    if (!chunk) return;
    flushInFlight = (async () => {
      try {
        if (!dirEnsured) {
          await mkdir(dirname(logPath), { recursive: true });
          dirEnsured = true;
        }
        await rotateIfNeededAsync();
        await appendFile(logPath, chunk, "utf8");
      } catch {
        // Never crash host boot due to log I/O failure.
      } finally {
        flushInFlight = undefined;
        if ((buffer.length > 0 || droppedLines > 0) && !disposed) {
          scheduleFlush();
        }
      }
    })();
  };

  const scheduleFlush = (): void => {
    if (flushTimer !== undefined || disposed) return;
    flushTimer = setTimeout(() => {
      flushTimer = undefined;
      flushAsync();
    }, 50);
    flushTimer.unref?.();
  };

  const flushSync = (): void => {
    clearTimer();
    const chunk = drainBuffer();
    if (!chunk) return;
    try {
      if (!dirEnsured) {
        mkdirSync(dirname(logPath), { recursive: true });
        dirEnsured = true;
      }
      rotateIfNeededSync();
      appendFileSync(logPath, chunk, "utf8");
    } catch {
      // Never crash host exit due to log I/O failure.
    }
  };

  const onBeforeExit = () => flushSync();
  const onExit = () => flushSync();
  if (typeof process.once === "function") {
    process.once("beforeExit", onBeforeExit);
    process.once("exit", onExit);
  }

  const logger: BootLogger = (level: BootLogLevel, message: string): void => {
    try {
      const safe = redactSecrets(message, getSecret());
      if (buffer.length >= MAX_BOOT_LOG_BUFFER) {
        droppedLines += 1;
        return;
      }
      buffer.push(`${new Date().toISOString()} [${level}] ${safe}\n`);
      scheduleFlush();
    } catch {
      // Never crash host boot due to log formatting failure.
    }
  };

  logger.flushSync = flushSync;
  logger.dispose = () => {
    if (disposed) return;
    disposed = true;
    flushSync();
    if (typeof process.removeListener === "function") {
      process.removeListener("beforeExit", onBeforeExit);
      process.removeListener("exit", onExit);
    }
  };

  return logger;
}

export function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    const raw = readFileSync(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function readPackageVersion(pkgJsonPath: string, fallback: string): string {
  const pkg = readJsonFile<{ version?: unknown }>(pkgJsonPath, {});
  return typeof pkg.version === "string" && pkg.version.length > 0
    ? pkg.version
    : fallback;
}

export function parseNumericUin(value: unknown): string {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? String(Math.trunc(value)) : "";
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return "";
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? String(parsed) : "";
  }
  return "";
}

/**
 * Computes strictly truthful native attachment flags without ever faking
 * `wrapperHooked: true` before a real `wrapper.node` session is attached.
 */
export function computeTruthfulNativeFlags(
  native: NativeFlagSource | undefined,
  wrapperLoadedHint: boolean,
): TruthfulNativeFlags {
  const engineAttached = Boolean(
    native?.isEngineAttached ?? native?.api?.engine,
  );
  const sessionAttached = Boolean(
    native?.isSessionAttached ?? native?.api?.session,
  );
  const wrapperLoaded = Boolean(
    wrapperLoadedHint || native?.api?.wrapper || engineAttached || sessionAttached,
  );
  return {
    wrapperLoaded,
    engineAttached,
    sessionAttached,
    wrapperHooked: Boolean(sessionAttached),
  };
}

export interface RuntimeStateController {
  readonly runtimePath: string;
  getFlags(): TruthfulNativeFlags;
  markWrapperLoaded(): void;
  getSnapshot(): RuntimeMetadataSnapshot | undefined;
  writeSnapshot(
    partial: Omit<RuntimeMetadataSnapshot, keyof TruthfulNativeFlags>,
  ): RuntimeMetadataSnapshot;
  updateLoadedVNextPlugins(pluginIds: readonly string[]): void;
  refresh(): void;
  /** Waits for any coalesced async snapshot write to finish. */
  flush(): Promise<void>;
  /** Synchronously flushes any pending async snapshot write (for teardown). */
  flushSync(): void;
}

export function createRuntimeStateController(options: {
  runtimePath: string;
  getNative: () => NativeFlagSource | undefined;
  log: BootLogger;
}): RuntimeStateController {
  let wrapperLoadedHint = false;
  let lastSnapshot: RuntimeMetadataSnapshot | undefined;
  let asyncPersistPromise: Promise<void> | undefined;
  let pendingAsyncEntry: { seq: number; snapshot: RuntimeMetadataSnapshot } | undefined;
  let writeSeq = 0;

  const getFlags = (): TruthfulNativeFlags =>
    computeTruthfulNativeFlags(options.getNative(), wrapperLoadedHint);

  const persistSync = (snapshot: RuntimeMetadataSnapshot): void => {
    writeSeq += 1;
    lastSnapshot = snapshot;
    pendingAsyncEntry = undefined;
    atomicWriteFile(options.runtimePath, JSON.stringify(snapshot, null, 2));
  };

  const schedulePersistAsync = (snapshot: RuntimeMetadataSnapshot): void => {
    const seq = ++writeSeq;
    lastSnapshot = snapshot;
    pendingAsyncEntry = { seq, snapshot };
    if (asyncPersistPromise) return;
    const pump = async () => {
      try {
        while (pendingAsyncEntry) {
          const next = pendingAsyncEntry;
          pendingAsyncEntry = undefined;
          if (next.seq < writeSeq) continue;
          await atomicWriteFileAsync(
            options.runtimePath,
            JSON.stringify(next.snapshot, null, 2),
            { shouldCommit: () => next.seq === writeSeq },
          );
        }
      } catch (err) {
        options.log(
          "WARN",
          `Failed to persist runtime snapshot asynchronously: ${formatErrorDetail(err)}`,
        );
      } finally {
        asyncPersistPromise = undefined;
        if (pendingAsyncEntry && pendingAsyncEntry.seq === writeSeq) {
          const pending = pendingAsyncEntry;
          pendingAsyncEntry = undefined;
          schedulePersistAsync(pending.snapshot);
        }
      }
    };
    asyncPersistPromise = pump();
  };

  return {
    runtimePath: options.runtimePath,
    getFlags,
    markWrapperLoaded() {
      wrapperLoadedHint = true;
      if (!lastSnapshot) return;
      const flags = getFlags();
      schedulePersistAsync({ ...lastSnapshot, ...flags });
    },
    getSnapshot() {
      return lastSnapshot;
    },
    writeSnapshot(partial) {
      const flags = getFlags();
      const snapshot: RuntimeMetadataSnapshot = {
        ...partial,
        ...flags,
      };
      persistSync(snapshot);
      return snapshot;
    },
    updateLoadedVNextPlugins(pluginIds) {
      if (!lastSnapshot) return;
      const flags = getFlags();
      const nextLoaded = [...pluginIds];
      const prevLoaded = lastSnapshot.loadedVNextPlugins ?? [];
      if (
        prevLoaded.length === nextLoaded.length &&
        prevLoaded.every((id, i) => id === nextLoaded[i]) &&
        lastSnapshot.wrapperLoaded === flags.wrapperLoaded &&
        lastSnapshot.engineAttached === flags.engineAttached &&
        lastSnapshot.sessionAttached === flags.sessionAttached &&
        lastSnapshot.wrapperHooked === flags.wrapperHooked
      ) {
        return;
      }
      schedulePersistAsync({
        ...lastSnapshot,
        ...flags,
        loadedVNextPlugins: nextLoaded,
      });
    },
    refresh() {
      if (!lastSnapshot) return;
      const flags = getFlags();
      if (
        lastSnapshot.wrapperLoaded === flags.wrapperLoaded &&
        lastSnapshot.engineAttached === flags.engineAttached &&
        lastSnapshot.sessionAttached === flags.sessionAttached &&
        lastSnapshot.wrapperHooked === flags.wrapperHooked
      ) {
        return;
      }
      schedulePersistAsync({ ...lastSnapshot, ...flags });
    },
    async flush() {
      while (asyncPersistPromise || pendingAsyncEntry) {
        if (asyncPersistPromise) {
          await asyncPersistPromise;
        } else if (pendingAsyncEntry) {
          const pending = pendingAsyncEntry;
          pendingAsyncEntry = undefined;
          if (pending.seq === writeSeq) {
            schedulePersistAsync(pending.snapshot);
          }
        }
      }
    },
    flushSync() {
      if (!pendingAsyncEntry) return;
      const entry = pendingAsyncEntry;
      pendingAsyncEntry = undefined;
      if (entry.seq < writeSeq) return;
      try {
        atomicWriteFile(options.runtimePath, JSON.stringify(entry.snapshot, null, 2));
      } catch (err) {
        options.log(
          "WARN",
          `Failed to flush runtime snapshot synchronously: ${formatErrorDetail(err)}`,
        );
      }
    },
  };
}

export function chainToQQApp(
  qqAppEntryPath: string,
  reqFn: NodeRequire | undefined,
  shouldChain: boolean,
  log?: BootLogger,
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

export async function mountMilkyPlugin(options: {
  runtime: {
    plugins: {
      registerPlugin(manifest: ManifestVNext, hooks: PluginLifecycleHooks): void;
      loadPlugin?(pluginId: string): Promise<void>;
      getStatus?(pluginId: string): { state?: string } | undefined;
      loadAll(): Promise<{ loaded: string[] }>;
    };
  };
  router?: { url: string; token: string };
  reqFn?: NodeRequire;
  status: MilkyMountStatus;
  logBoot: BootLogger;
}): Promise<boolean> {
  const { runtime, router, reqFn, status, logBoot } = options;
  try {
    const milkyMod = loadSiblingWorkspaceModule<
      { default?: PluginLifecycleHooks; MILKY_PROTOCOL_VERSION?: unknown } & PluginLifecycleHooks
    >("@y7nt/bot-milky", "../../bot-milky/dist/index.cjs", reqFn);
    const milkyHooks: PluginLifecycleHooks = milkyMod.default ?? milkyMod;
    runtime.plugins.registerPlugin(
      {
        manifestVersion: 2,
        id: "bot-milky",
        name: "Bot Milky",
        version: Y7NT_VERSION,
        engines: { y7nt: ">=0.1.0" },
        mode: ["gui", "headless"],
        platforms: ["win32", "linux", "darwin"],
        entry: { main: "./index.cjs" },
      },
      milkyHooks,
    );
    let milkyLoaded: boolean;
    if (typeof runtime.plugins.loadPlugin === "function") {
      await runtime.plugins.loadPlugin("bot-milky");
      milkyLoaded =
        typeof runtime.plugins.getStatus === "function"
          ? runtime.plugins.getStatus("bot-milky")?.state === "active"
          : true;
    } else {
      const loadRes = await runtime.plugins.loadAll();
      milkyLoaded = loadRes.loaded.includes("bot-milky");
    }
    status.loaded = milkyLoaded;
    if (typeof milkyMod.MILKY_PROTOCOL_VERSION === "string") {
      status.version = milkyMod.MILKY_PROTOCOL_VERSION;
    }
    if (milkyLoaded && router?.url && router?.token) {
      try {
        const actionsRes = await fetch(
          `${router.url}/api/plugins/bot-milky/actions`,
          { headers: { Authorization: `Bearer ${router.token}` } },
        );
        if (actionsRes.ok) {
          const payload = (await actionsRes.json()) as {
            data?: { milky_version?: string; actions?: unknown[] };
          };
          if (typeof payload.data?.milky_version === "string") {
            status.version = payload.data.milky_version;
          }
          if (Array.isArray(payload.data?.actions)) {
            status.actionsCount = payload.data.actions.length;
          }
        }
      } catch {
        // Non-fatal: router stats stay at defaults
      }
    }
    logBoot(
      "INFO",
      `Mounted @y7nt/bot-milky (loaded=${milkyLoaded}, version=${status.version}, actions=${status.actionsCount})`,
    );
    return milkyLoaded;
  } catch (err) {
    logBoot("ERROR", `Failed to mount @y7nt/bot-milky: ${formatErrorDetail(err)}`);
    return false;
  }
}

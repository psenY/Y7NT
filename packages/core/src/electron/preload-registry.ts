/**
 * Unified Electron 40+ preload registry.
 *
 * Prevents Electron 40's `session.setPreloads()` from silently wiping
 * framework-registered `type: "frame"` preload scripts, guards every session
 * against double-wrapping with a `WeakSet`, deduplicates preload entries by
 * normalized lowercase file path, and caches Electron/BrowserWindow proxies.
 */

import { resolve as resolvePath } from "node:path";
import type {
  EffectDisposer,
  PreloadEntry,
  PreloadScriptType,
  UnifiedPreloadRegistry,
} from "@y7nt/sdk";

export const FRAMEWORK_BUNDLE_PRELOAD_ID = "__y7nt_bundle__";
export const FRAMEWORK_PRELOAD_PREFIX = "__y7nt_";
export const DEFAULT_SESSION_PARTITION = "default";

export interface Electron40PreloadScriptLike {
  id: string;
  type: PreloadScriptType;
  filePath: string;
}

export interface Electron40SessionLike {
  registerPreloadScript(script: {
    type: PreloadScriptType;
    id?: string;
    filePath: string;
  }): string;
  getPreloadScripts(): Electron40PreloadScriptLike[];
  unregisterPreloadScript(id: string): void;
  setPreloads(preloads: string[]): void;
  getPreloads(): string[];
}

export interface PreloadRegistryLogger {
  debug?(message: string, meta?: unknown): void;
  warn?(message: string, meta?: unknown): void;
  error?(message: string, meta?: unknown): void;
}

export interface UnifiedPreloadRegistryOptions {
  logger?: PreloadRegistryLogger;
}

interface SessionHookState {
  session: Electron40SessionLike;
  partition: string;
  originalRegister: Electron40SessionLike["registerPreloadScript"];
  originalGetScripts: Electron40SessionLike["getPreloadScripts"];
  originalUnregister: Electron40SessionLike["unregisterPreloadScript"];
  originalSetPreloads: Electron40SessionLike["setPreloads"];
  originalGetPreloads: Electron40SessionLike["getPreloads"];
  /** Flag allowing internal registry unregistration to bypass external guards. */
  allowFrameworkUnregister: boolean;
  /** Managed framework script IDs registered on this session. */
  frameworkIds: Set<string>;
  /** Managed normalized lowercase file paths registered on this session. */
  frameworkPaths: Set<string>;
}

/** Ensures every Electron Session is wrapped at most once across the entire process. */
const hookedSessions = new WeakSet<object>();
const sessionStates = new WeakMap<object, SessionHookState>();

/** Cached proxies to avoid per-read Proxy churn. */
const electronProxyCache = new WeakMap<object, object>();
const windowProxyCache = new WeakMap<object, object>();

export function normalizePreloadPath(filePath: string): string {
  return resolvePath(filePath).replace(/\\/g, "/").toLowerCase();
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * Produces a stable synthetic preload ID for a given file path (and optional
 * owner). Identical normalized paths always yield the same synthetic ID.
 */
export function createSyntheticPreloadId(
  filePath: string,
  ownerId?: string,
): string {
  const normalized = normalizePreloadPath(filePath);
  const hash = fnv1aHex(normalized);
  if (ownerId) {
    const safeOwner = ownerId
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "_")
      .slice(0, 32);
    return `${FRAMEWORK_PRELOAD_PREFIX}${safeOwner}_${hash}__`;
  }
  return `${FRAMEWORK_PRELOAD_PREFIX}preload_${hash}__`;
}

export function isFrameworkPreloadId(id: string): boolean {
  return id.startsWith(FRAMEWORK_PRELOAD_PREFIX);
}

export function isSessionHooked(session: object): boolean {
  return hookedSessions.has(session);
}

/**
 * Returns a cached Proxy around an Electron module object so repeated module
 * reads never allocate new Proxy instances.
 */
export function getCachedElectronProxy<T extends object>(
  target: T,
  handler: ProxyHandler<T>,
): T {
  const cached = electronProxyCache.get(target);
  if (cached) {
    return cached as T;
  }
  const proxy = new Proxy(target, handler);
  electronProxyCache.set(target, proxy);
  return proxy;
}

/**
 * Returns a cached Proxy around a BrowserWindow constructor/instance so
 * repeated window accesses never allocate new Proxy instances.
 */
export function getCachedWindowProxy<T extends object>(
  target: T,
  handler: ProxyHandler<T>,
): T {
  const cached = windowProxyCache.get(target);
  if (cached) {
    return cached as T;
  }
  const proxy = new Proxy(target, handler);
  windowProxyCache.set(target, proxy);
  return proxy;
}

interface ManagedEntryRecord {
  entry: PreloadEntry;
  normalizedPath: string;
  /** undefined means apply to all partitions. */
  partition?: string;
}

export interface ExtendedUnifiedPreloadRegistry extends UnifiedPreloadRegistry {
  /** Hooks an Electron 40 Session (idempotent via WeakSet) and syncs managed entries. */
  attachSession(session: Electron40SessionLike, partition?: string): boolean;
  /** Checks whether a session is already hooked by this registry. */
  isAttached(session: Electron40SessionLike): boolean;
  /** Returns all currently attached sessions for inspection/testing. */
  getAttachedPartitions(): string[];
  /** Removes all managed entries registered through this registry. */
  dispose(): void;
}

export function createUnifiedPreloadRegistry(
  options?: UnifiedPreloadRegistryOptions,
): ExtendedUnifiedPreloadRegistry {
  const logger = options?.logger;
  /** Keyed by entry.id */
  const entriesById = new Map<string, ManagedEntryRecord>();
  /** Attached sessions tracked by partition. */
  const sessionsByPartition = new Map<string, Set<SessionHookState>>();

  const getAllSessionStates = (): SessionHookState[] => {
    const out: SessionHookState[] = [];
    for (const set of sessionsByPartition.values()) {
      for (const state of set) {
        out.push(state);
      }
    }
    return out;
  };

  const getMatchingEntries = (partition: string): ManagedEntryRecord[] => {
    const matched: ManagedEntryRecord[] = [];
    const seenPaths = new Set<string>();
    const candidates = [...entriesById.values()].sort(
      (a, b) => (b.entry.priority ?? 0) - (a.entry.priority ?? 0),
    );
    for (const rec of candidates) {
      if (rec.partition !== undefined && rec.partition !== partition) {
        continue;
      }
      if (seenPaths.has(rec.normalizedPath)) {
        continue;
      }
      seenPaths.add(rec.normalizedPath);
      matched.push(rec);
    }
    return matched;
  };

  const ensureFrameworkEntries = (state: SessionHookState): void => {
    const managed = getMatchingEntries(state.partition);
    const nextIds = new Set<string>();
    const nextPaths = new Set<string>();
    for (const rec of managed) {
      nextIds.add(rec.entry.id);
      nextPaths.add(rec.normalizedPath);
    }
    state.frameworkIds = nextIds;
    state.frameworkPaths = nextPaths;

    const currentScripts = state.originalGetScripts();
    const existingById = new Map<string, Electron40PreloadScriptLike>();
    const existingByPath = new Map<string, Electron40PreloadScriptLike>();
    for (const script of currentScripts) {
      existingById.set(script.id, script);
      existingByPath.set(normalizePreloadPath(script.filePath), script);
    }

    for (const rec of managed) {
      const byPath = existingByPath.get(rec.normalizedPath);
      if (byPath) {
        // Already registered under same normalized path; avoid duplicate.
        state.frameworkIds.add(byPath.id);
        continue;
      }
      const byId = existingById.get(rec.entry.id);
      if (byId) {
        // Same ID exists with a different path — replace via internal unregister.
        state.allowFrameworkUnregister = true;
        try {
          state.originalUnregister(rec.entry.id);
        } finally {
          state.allowFrameworkUnregister = false;
        }
      }
      const registeredId = state.originalRegister({
        type: rec.entry.type,
        id: rec.entry.id,
        filePath: rec.entry.filePath,
      });
      state.frameworkIds.add(registeredId);
      existingById.set(registeredId, {
        id: registeredId,
        type: rec.entry.type,
        filePath: rec.entry.filePath,
      });
      existingByPath.set(rec.normalizedPath, {
        id: registeredId,
        type: rec.entry.type,
        filePath: rec.entry.filePath,
      });
    }
  };

  const removeFrameworkEntryFromSession = (
    state: SessionHookState,
    id: string,
    normalizedPath: string,
  ): void => {
    state.allowFrameworkUnregister = true;
    try {
      state.originalUnregister(id);
    } finally {
      state.allowFrameworkUnregister = false;
    }
    state.frameworkIds.delete(id);
    state.frameworkPaths.delete(normalizedPath);
  };

  const attachSession = (
    session: Electron40SessionLike,
    partition = DEFAULT_SESSION_PARTITION,
  ): boolean => {
    let state = sessionStates.get(session);
    if (hookedSessions.has(session) && state) {
      let partSet = sessionsByPartition.get(state.partition);
      if (!partSet) {
        partSet = new Set();
        sessionsByPartition.set(state.partition, partSet);
      }
      partSet.add(state);
      ensureFrameworkEntries(state);
      return false;
    }

    const originalRegister = session.registerPreloadScript.bind(session);
    const originalGetScripts = session.getPreloadScripts.bind(session);
    const originalUnregister = session.unregisterPreloadScript.bind(session);
    const originalSetPreloads = session.setPreloads.bind(session);
    const originalGetPreloads = session.getPreloads.bind(session);

    state = {
      session,
      partition,
      originalRegister,
      originalGetScripts,
      originalUnregister,
      originalSetPreloads,
      originalGetPreloads,
      allowFrameworkUnregister: false,
      frameworkIds: new Set<string>(),
      frameworkPaths: new Set<string>(),
    };

    const hookState = state;

    session.registerPreloadScript = (script) => {
      const normalized = normalizePreloadPath(script.filePath);
      // Deduplicate against already registered scripts by normalized lowercase filePath.
      const existing = originalGetScripts();
      for (const current of existing) {
        if (normalizePreloadPath(current.filePath) === normalized) {
          return current.id;
        }
      }
      const syntheticId =
        script.id && script.id.length > 0
          ? script.id
          : createSyntheticPreloadId(script.filePath);
      return originalRegister({
        type: script.type,
        id: syntheticId,
        filePath: script.filePath,
      });
    };

    session.unregisterPreloadScript = (id) => {
      // Ignore null/undefined IDs (prevents Electron 40 crash / noop churn).
      if (id === undefined || id === null) {
        logger?.debug?.("Ignored unregisterPreloadScript(null|undefined)");
        return;
      }
      // Protect framework synthetic/managed IDs from external removal.
      if (
        !hookState.allowFrameworkUnregister &&
        (isFrameworkPreloadId(id) || hookState.frameworkIds.has(id))
      ) {
        logger?.debug?.("Protected framework preload from unregister", { id });
        return;
      }
      originalUnregister(id);
    };

    session.setPreloads = (preloads) => {
      // Strip framework paths BEFORE delegating to original setPreloads so
      // legacy `getPreloads()` never duplicates framework scripts.
      const incoming = Array.isArray(preloads) ? preloads : [];
      const sanitized = incoming.filter((preloadPath) => {
        if (typeof preloadPath !== "string" || preloadPath.length === 0) {
          return false;
        }
        return !hookState.frameworkPaths.has(normalizePreloadPath(preloadPath));
      });
      originalSetPreloads(sanitized);
      // Ensure framework entries remain registered after setPreloads() wipes
      // `type: "frame"` scripts in Electron 40.
      ensureFrameworkEntries(hookState);
    };

    hookedSessions.add(session);
    sessionStates.set(session, hookState);

    let partSet = sessionsByPartition.get(partition);
    if (!partSet) {
      partSet = new Set();
      sessionsByPartition.set(partition, partSet);
    }
    partSet.add(hookState);

    ensureFrameworkEntries(hookState);
    return true;
  };

  const register = (
    entry: PreloadEntry,
    sessionPartition?: string,
  ): EffectDisposer => {
    const normalizedPath = normalizePreloadPath(entry.filePath);
    const id =
      entry.id && entry.id.length > 0
        ? entry.id
        : createSyntheticPreloadId(entry.filePath, entry.ownerId);

    // Deduplicate by normalized lowercase filePath within the same partition scope.
    for (const [existingId, existingRec] of entriesById) {
      if (
        existingRec.normalizedPath === normalizedPath &&
        existingRec.partition === sessionPartition &&
        existingId !== id
      ) {
        entriesById.delete(existingId);
      }
    }

    const storedEntry: PreloadEntry = { ...entry, id };
    const record: ManagedEntryRecord = {
      entry: storedEntry,
      normalizedPath,
      partition: sessionPartition,
    };
    entriesById.set(id, record);

    const targets =
      sessionPartition !== undefined
        ? [...(sessionsByPartition.get(sessionPartition) ?? [])]
        : getAllSessionStates();
    for (const state of targets) {
      ensureFrameworkEntries(state);
    }

    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      const current = entriesById.get(id);
      if (current === record) {
        unregister(id, sessionPartition);
      }
    };
  };

  const list = (sessionPartition?: string): PreloadEntry[] => {
    if (sessionPartition === undefined) {
      return [...entriesById.values()]
        .sort((a, b) => (b.entry.priority ?? 0) - (a.entry.priority ?? 0))
        .map((rec) => ({ ...rec.entry }));
    }
    return getMatchingEntries(sessionPartition).map((rec) => ({ ...rec.entry }));
  };

  const unregister = (id: string, sessionPartition?: string): boolean => {
    const existing = entriesById.get(id);
    if (!existing) {
      return false;
    }
    if (
      sessionPartition !== undefined &&
      existing.partition !== undefined &&
      existing.partition !== sessionPartition
    ) {
      return false;
    }
    entriesById.delete(id);

    const targets =
      existing.partition !== undefined
        ? [...(sessionsByPartition.get(existing.partition) ?? [])]
        : getAllSessionStates();
    for (const state of targets) {
      removeFrameworkEntryFromSession(state, id, existing.normalizedPath);
    }
    return true;
  };

  const sync = (sessionPartition?: string): void => {
    const targets =
      sessionPartition !== undefined
        ? [...(sessionsByPartition.get(sessionPartition) ?? [])]
        : getAllSessionStates();
    for (const state of targets) {
      ensureFrameworkEntries(state);
    }
  };

  const dispose = (): void => {
    const ids = [...entriesById.keys()];
    for (const id of ids) {
      unregister(id);
    }
    sessionsByPartition.clear();
  };

  return {
    register,
    list,
    unregister,
    sync,
    attachSession,
    isAttached: (session) => sessionStates.has(session),
    getAttachedPartitions: () => [...sessionsByPartition.keys()],
    dispose,
  };
}

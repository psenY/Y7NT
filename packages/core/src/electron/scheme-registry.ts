/**
 * Pre-ready privileged scheme merger & safe `pathToFileURL` asset handler.
 *
 * QQNT invokes `protocol.registerSchemesAsPrivileged` multiple times before
 * app `ready`. Electron requires a single consolidated pre-ready call. This
 * module intercepts and merges all privilege flags into one deduplicated
 * flush, warns cleanly on post-ready registrations without throwing, and
 * provides traversal-safe `pathToFileURL` asset resolution.
 */

import { createReadStream, realpathSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { extname, isAbsolute, resolve as resolvePath, sep } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import type {
  EffectDisposer,
  ManifestSchemePrivileges,
  SchemeDefinition,
} from "@y7nt/sdk";

export interface ElectronProtocolLike {
  registerSchemesAsPrivileged(schemes: SchemeDefinition[]): void;
  handle?(
    scheme: string,
    handler: (request: { url: string }) => Response | Promise<Response>,
  ): void;
}

export interface ElectronAppReadyLike {
  isReady?(): boolean;
  once?(event: string, listener: (...args: unknown[]) => void): void;
}

export interface SchemeRegistryLogger {
  debug?(message: string, meta?: unknown): void;
  warn?(message: string, meta?: unknown): void;
  error?(message: string, meta?: unknown): void;
}

export interface SchemeRegistryOptions {
  logger?: SchemeRegistryLogger;
  caseInsensitivePaths?: boolean;
}

const PRIVILEGE_KEYS: ReadonlyArray<keyof ManifestSchemePrivileges> = [
  "standard",
  "secure",
  "bypassCSP",
  "allowServiceWorkers",
  "supportFetchAPI",
  "corsEnabled",
  "stream",
  "codeCache",
];

const hookedProtocols = new WeakSet<object>();

function mergePrivileges(
  existing: ManifestSchemePrivileges,
  incoming: ManifestSchemePrivileges,
): ManifestSchemePrivileges {
  const merged: ManifestSchemePrivileges = { ...existing };
  for (const key of PRIVILEGE_KEYS) {
    if (incoming[key] !== undefined || existing[key] !== undefined) {
      merged[key] = Boolean(existing[key] || incoming[key]);
    }
  }
  return merged;
}

export interface SchemeRegistry {
  /** Registers or merges a scheme definition (pre-ready only; warns post-ready). */
  registerScheme(definition: SchemeDefinition): EffectDisposer;
  /** Records and merges a batch of schemes (used by proxied `protocol.registerSchemesAsPrivileged`). */
  recordSchemes(schemes: readonly SchemeDefinition[]): void;
  /** Lists all merged scheme definitions sorted alphabetically by scheme. */
  listSchemes(): SchemeDefinition[];
  /** Intercepts `protocol.registerSchemesAsPrivileged` so multiple calls merge into one flush. */
  attachProtocol(
    protocol: ElectronProtocolLike,
    app?: ElectronAppReadyLike,
    options?: { mutate?: boolean },
  ): boolean;
  /** Marks app as ready so subsequent registrations warn without throwing. */
  markReady(): void;
  /** Returns whether schemes have already been flushed to Electron. */
  isFlushed(): boolean;
  /** Flushes all merged schemes to the attached protocol exactly once before ready. */
  flush(): boolean;
}

function findPropertyDescriptor(
  obj: object | null,
  prop: PropertyKey,
): PropertyDescriptor | undefined {
  let cur: object | null = obj;
  while (cur) {
    const desc = Object.getOwnPropertyDescriptor(cur, prop);
    if (desc) return desc;
    cur = Object.getPrototypeOf(cur);
  }
  return undefined;
}

function canAssignProperty(obj: object, prop: PropertyKey): boolean {
  const ownDesc = Object.getOwnPropertyDescriptor(obj, prop);
  if (ownDesc) {
    return Boolean(ownDesc.writable || typeof ownDesc.set === "function");
  }
  if (!Object.isExtensible(obj)) {
    return false;
  }
  const protoDesc = findPropertyDescriptor(Object.getPrototypeOf(obj), prop);
  if (protoDesc) {
    return Boolean(protoDesc.writable || typeof protoDesc.set === "function");
  }
  return true;
}

export function createSchemeRegistry(
  options?: SchemeRegistryOptions,
): SchemeRegistry {
  const logger = options?.logger;
  const merged = new Map<
    string,
    { privileges: ManifestSchemePrivileges; owners: Set<string>; refCount: number }
  >();
  let ready = false;
  let flushed = false;
  let attachedProtocol: ElectronProtocolLike | undefined;
  let originalRegister:
    | ((schemes: SchemeDefinition[]) => void)
    | undefined;
  let attachedApp: ElectronAppReadyLike | undefined;

  const isAppReady = (): boolean => {
    if (ready) return true;
    try {
      if (attachedApp && typeof attachedApp.isReady === "function" && attachedApp.isReady()) {
        ready = true;
        return true;
      }
    } catch {
      // Ignore errors from mock/partial app objects.
    }
    return false;
  };

  const registerScheme = (definition: SchemeDefinition): EffectDisposer => {
    const scheme = definition.scheme.trim().toLowerCase();
    if (!scheme) {
      logger?.warn?.("Ignored scheme registration with empty name");
      return () => {};
    }

    if (isAppReady() || flushed) {
      logger?.warn?.(
        `Ignored post-ready scheme registration for "${scheme}"`,
        { ownerId: definition.ownerId, flushed },
      );
      return () => {};
    }

    let entry = merged.get(scheme);
    if (!entry) {
      entry = { privileges: {}, owners: new Set<string>(), refCount: 0 };
      merged.set(scheme, entry);
    }
    entry.privileges = mergePrivileges(entry.privileges, definition.privileges);
    entry.refCount += 1;
    if (definition.ownerId) {
      entry.owners.add(definition.ownerId);
    }

    let disposed = false;
    return () => {
      if (disposed || flushed || isAppReady()) return;
      disposed = true;
      const cur = merged.get(scheme);
      if (!cur) return;
      cur.refCount = Math.max(0, cur.refCount - 1);
      if (definition.ownerId) {
        cur.owners.delete(definition.ownerId);
      }
      if (cur.refCount === 0) {
        merged.delete(scheme);
      }
    };
  };

  const listSchemes = (): SchemeDefinition[] => {
    return [...merged.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([scheme, data]) => {
        const ownerId = data.owners.size > 0 ? [...data.owners][0] : undefined;
        return {
          scheme,
          privileges: { ...data.privileges },
          ...(ownerId !== undefined ? { ownerId } : {}),
        };
      });
  };

  const flush = (): boolean => {
    if (flushed) {
      logger?.debug?.("Schemes already flushed; skipping duplicate flush");
      return false;
    }
    if (isAppReady()) {
      logger?.warn?.("Cannot flush schemes after app is ready");
      return false;
    }
    if (!originalRegister) {
      logger?.warn?.("No Electron protocol attached; cannot flush schemes");
      return false;
    }
    const payload = listSchemes();
    flushed = true;
    if (payload.length > 0) {
      originalRegister(payload);
    }
    return true;
  };

  const recordSchemes = (schemes: readonly SchemeDefinition[]): void => {
    if (!Array.isArray(schemes)) {
      return;
    }
    for (const spec of schemes) {
      if (!spec || typeof spec.scheme !== "string") continue;
      registerScheme({
        scheme: spec.scheme,
        privileges: spec.privileges ?? {},
        ownerId: spec.ownerId ?? "qq",
      });
    }
  };

  const attachProtocol = (
    protocol: ElectronProtocolLike,
    app?: ElectronAppReadyLike,
    attachOptions?: { mutate?: boolean },
  ): boolean => {
    if (hookedProtocols.has(protocol)) {
      if (app) {
        attachedApp = app;
      }
      return false;
    }

    const orig = protocol.registerSchemesAsPrivileged.bind(protocol);
    attachedProtocol = protocol;
    originalRegister = orig;
    if (app) {
      attachedApp = app;
    }

    const shouldMutate = attachOptions?.mutate !== false;
    if (shouldMutate && canAssignProperty(protocol, "registerSchemesAsPrivileged")) {
      try {
        protocol.registerSchemesAsPrivileged = (schemes: SchemeDefinition[]) => {
          recordSchemes(schemes);
        };
      } catch (err) {
        logger?.debug?.(
          "Could not override protocol.registerSchemesAsPrivileged directly; use a Proxy instead",
          err,
        );
      }
    } else if (shouldMutate) {
      logger?.debug?.(
        "protocol.registerSchemesAsPrivileged is non-writable/frozen; skipping direct mutation",
      );
    }

    hookedProtocols.add(protocol);

    if (app && typeof app.once === "function") {
      try {
        app.once("will-finish-launching", () => {
          if (!flushed && !isAppReady()) {
            flush();
          }
        });
        app.once("ready", () => {
          ready = true;
        });
      } catch (err) {
        logger?.debug?.("Failed to attach app scheme flush listeners", err);
      }
    }

    void attachedProtocol;
    return true;
  };

  return {
    registerScheme,
    recordSchemes,
    listSchemes,
    attachProtocol,
    markReady: () => {
      ready = true;
    },
    isFlushed: () => flushed,
    flush,
  };
}

export type SafeAssetResolution =
  | { ok: true; filePath: string; fileUrl: string }
  | { ok: false; status: 400 | 403 | 404; reason: string };

const MIME_BY_EXT: Record<string, string> = {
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

function normalizeForCompare(target: string, caseInsensitive: boolean): string {
  const resolved = resolvePath(target);
  return caseInsensitive ? resolved.toLowerCase() : resolved;
}

function isWithinRoot(
  candidatePath: string,
  rootPath: string,
  caseInsensitive: boolean,
): boolean {
  const normCandidate = normalizeForCompare(candidatePath, caseInsensitive);
  const normRoot = normalizeForCompare(rootPath, caseInsensitive);
  if (normCandidate === normRoot) {
    return true;
  }
  const rootWithSep = normRoot.endsWith(sep) ? normRoot : normRoot + sep;
  return normCandidate.startsWith(rootWithSep);
}

/**
 * Resolves a custom-scheme or `file://` URL safely against allowed root
 * directories. Handles Windows spaces, `#`, `%`, and Unicode via standard URL
 * parsing + `pathToFileURL`, and rejects `..` traversal or symlink escapes.
 */
export const SAFE_ASSET_REALPATH_CACHE_MAX_ENTRIES = 512;
export const SAFE_ASSET_REALPATH_CACHE_TTL_MS = 30_000;
const STREAM_THRESHOLD_BYTES = 256 * 1024;

interface RealpathCacheEntry {
  realPath: string;
  expiresAt: number;
}

export interface SafeAssetCacheStats {
  size: number;
  maxEntries: number;
  ttlMs: number;
  hits: number;
  misses: number;
  evictions: number;
}

export interface VirtualAssetEntry {
  body: string;
  contentType: string;
}

const realpathCache = new Map<string, RealpathCacheEntry>();
let realpathCacheHits = 0;
let realpathCacheMisses = 0;
let realpathCacheEvictions = 0;

function getCachedRealpath(
  key: string,
  now: number,
  ttlMs: number,
  maxEntries: number,
): string | undefined {
  const existing = realpathCache.get(key);
  if (existing) {
    if (existing.expiresAt > now) {
      // Promote entry as most-recently-used.
      realpathCache.delete(key);
      realpathCache.set(key, existing);
      realpathCacheHits += 1;
      return existing.realPath;
    }
    realpathCache.delete(key);
  }
  realpathCacheMisses += 1;
  let resolved: string;
  try {
    resolved = realpathSync(key);
  } catch {
    return undefined;
  }
  if (maxEntries <= 0) {
    return resolved;
  }
  if (realpathCache.size >= maxEntries) {
    const oldestKey = realpathCache.keys().next().value;
    if (oldestKey !== undefined) {
      realpathCache.delete(oldestKey);
      realpathCacheEvictions += 1;
    }
  }
  realpathCache.set(key, {
    realPath: resolved,
    expiresAt: now + ttlMs,
  });
  return resolved;
}

function evictRealpath(filePath: string): void {
  realpathCache.delete(resolvePath(filePath));
  for (const [key, entry] of realpathCache.entries()) {
    if (entry.realPath === filePath) {
      realpathCache.delete(key);
    }
  }
}

function matchesCachePrefix(
  candidate: string,
  normalizedPrefix: string,
  caseInsensitive: boolean,
): boolean {
  const normCandidate = normalizeForCompare(candidate, caseInsensitive);
  if (normCandidate === normalizedPrefix) {
    return true;
  }
  const prefixWithSep = normalizedPrefix.endsWith(sep)
    ? normalizedPrefix
    : normalizedPrefix + sep;
  return normCandidate.startsWith(prefixWithSep);
}

export function clearSafeAssetCache(prefix?: string): number {
  if (prefix === undefined || prefix === "") {
    const cleared = realpathCache.size;
    realpathCache.clear();
    realpathCacheHits = 0;
    realpathCacheMisses = 0;
    realpathCacheEvictions = 0;
    return cleared;
  }
  const caseInsensitive = process.platform === "win32";
  const normPrefix = normalizeForCompare(prefix, caseInsensitive);
  let cleared = 0;
  for (const [key, entry] of realpathCache.entries()) {
    if (
      matchesCachePrefix(key, normPrefix, caseInsensitive) ||
      matchesCachePrefix(entry.realPath, normPrefix, caseInsensitive)
    ) {
      realpathCache.delete(key);
      cleared += 1;
    }
  }
  return cleared;
}

export function getSafeAssetCacheStats(): SafeAssetCacheStats {
  return {
    size: realpathCache.size,
    maxEntries: SAFE_ASSET_REALPATH_CACHE_MAX_ENTRIES,
    ttlMs: SAFE_ASSET_REALPATH_CACHE_TTL_MS,
    hits: realpathCacheHits,
    misses: realpathCacheMisses,
    evictions: realpathCacheEvictions,
  };
}

function hasPathTraversal(decodedPath: string): boolean {
  const rawSegments = decodedPath.split(/[\\/]+/).filter(Boolean);
  let segmentDepth = 0;
  for (const seg of rawSegments) {
    if (seg === ".") continue;
    if (seg === "..") {
      segmentDepth -= 1;
      if (segmentDepth < 0) {
        return true;
      }
      continue;
    }
    segmentDepth += 1;
  }
  return false;
}

/**
 * Looks up an in-memory virtual asset by safe lookup order:
 *   1. Exact full URL (`requestUrl` and `parsed.href`)
 *   2. `<host><decodedPathname>` without scheme (e.g. `internal/settings-ui.js`)
 *   3. `/<host><decodedPathname>` with leading slash
 *   4. `<decodedPathname>` (e.g. `/settings-ui.js`)
 *   5. `<decodedPathname>` with leading slashes stripped
 */
function lookupVirtualAsset(
  virtualAssets: ReadonlyMap<string, VirtualAssetEntry>,
  requestUrl: string,
  parsed: URL,
  decodedPathname: string,
): VirtualAssetEntry | undefined {
  const hostAndPath = parsed.host ? `${parsed.host}${decodedPathname}` : "";
  const candidates = [
    requestUrl,
    parsed.href,
    hostAndPath,
    hostAndPath ? `/${hostAndPath}` : "",
    decodedPathname,
    decodedPathname.replace(/^\/+/, ""),
  ];
  for (const key of candidates) {
    if (!key) continue;
    const hit = virtualAssets.get(key);
    if (hit) return hit;
  }
  return undefined;
}

function extractAndValidateRawPath(
  requestUrl: string,
): { ok: true } | { ok: false; status: 400 | 403; reason: string } {
  const rawAfterScheme = requestUrl.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "");
  const rawNoQueryHash = rawAfterScheme.split(/[?#]/)[0] ?? "";
  const rawSlashIdx = rawNoQueryHash.indexOf("/");
  const rawPathPart = rawSlashIdx >= 0 ? rawNoQueryHash.slice(rawSlashIdx) : "";
  let decodedRawPath = rawPathPart;
  try {
    decodedRawPath = decodeURIComponent(rawPathPart);
  } catch {
    return { ok: false, status: 400, reason: "Malformed percent-encoding in URL path" };
  }
  if (decodedRawPath.includes("\0")) {
    return { ok: false, status: 400, reason: "Null byte in URL path" };
  }
  if (hasPathTraversal(decodedRawPath)) {
    return { ok: false, status: 403, reason: "Path traversal outside allowed roots" };
  }
  return { ok: true };
}

export function resolveSafeAssetPath(
  requestUrl: string,
  allowedRoots: readonly string[],
  options?: {
    caseInsensitive?: boolean;
    requireExists?: boolean;
    cacheTtlMs?: number;
    cacheMaxEntries?: number;
  },
): SafeAssetResolution {
  if (!allowedRoots || allowedRoots.length === 0) {
    return { ok: false, status: 403, reason: "No allowed root directories configured" };
  }
  const caseInsensitive = options?.caseInsensitive ?? process.platform === "win32";
  const requireExists = options?.requireExists ?? false;
  const ttlMs = options?.cacheTtlMs ?? SAFE_ASSET_REALPATH_CACHE_TTL_MS;
  const maxEntries = options?.cacheMaxEntries ?? SAFE_ASSET_REALPATH_CACHE_MAX_ENTRIES;
  const now = Date.now();

  // Inspect the raw path before WHATWG URL normalization can collapse leading
  // `..` segments (e.g. `y7nt://assets/../../etc/passwd` -> `/etc/passwd`).
  const rawCheck = extractAndValidateRawPath(requestUrl);
  if (!rawCheck.ok) {
    return rawCheck;
  }

  let parsed: URL;
  try {
    parsed = new URL(requestUrl);
  } catch {
    return { ok: false, status: 400, reason: `Invalid URL: ${requestUrl}` };
  }

  let decodedPathname: string;
  try {
    decodedPathname = decodeURIComponent(parsed.pathname);
  } catch {
    return { ok: false, status: 400, reason: "Malformed percent-encoding in URL path" };
  }

  // Reject null bytes after decoding.
  if (decodedPathname.includes("\0")) {
    return { ok: false, status: 400, reason: "Null byte in URL path" };
  }

  // Pre-check Windows absolute paths embedded in custom scheme URLs (e.g. local:///C:/...)
  let candidatePaths: string[] = [];
  if (parsed.protocol === "file:") {
    try {
      candidatePaths = [fileURLToPath(parsed)];
    } catch {
      return { ok: false, status: 400, reason: "Invalid file:// URL" };
    }
  } else {
    const winDrivePath = /^\/[a-zA-Z]:[\\/]/.test(decodedPathname)
      ? decodedPathname.slice(1)
      : undefined;
    if (winDrivePath) {
      candidatePaths = [resolvePath(winDrivePath)];
    } else if (isAbsolute(decodedPathname) && !decodedPathname.startsWith("/")) {
      candidatePaths = [resolvePath(decodedPathname)];
    } else {
      const stripped = decodedPathname.replace(/^\/+/, "");
      const hasRawTraversal =
        /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(decodedPathname) ||
        /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(parsed.pathname);
      if (hasRawTraversal) {
        // Still resolve against roots so we can confirm escape vs in-root relative normalization.
        const escaped = allowedRoots.every(
          (root) => !isWithinRoot(resolvePath(root, stripped), root, caseInsensitive),
        );
        if (escaped) {
          return { ok: false, status: 403, reason: "Path traversal outside allowed roots" };
        }
      }
      // Try exact absolute POSIX path first if it starts directly inside a root.
      if (parsed.host === "" && isAbsolute(decodedPathname)) {
        candidatePaths.push(resolvePath(decodedPathname));
      }
      // Also try resolving relative to each allowed root.
      for (const root of allowedRoots) {
        candidatePaths.push(resolvePath(root, stripped));
      }
    }
  }

  const normalizedRoots = allowedRoots.map((r) => resolvePath(r));
  let matchedInsideRoot: string | undefined;
  let sawTraversal = false;

  for (const candidate of candidatePaths) {
    const matchingRoot = normalizedRoots.find((root) =>
      isWithinRoot(candidate, root, caseInsensitive),
    );
    if (!matchingRoot) {
      sawTraversal = true;
      continue;
    }

    const realCandidate = getCachedRealpath(candidate, now, ttlMs, maxEntries);
    if (realCandidate) {
      const realRoot = getCachedRealpath(matchingRoot, now, ttlMs, maxEntries);
      if (!realRoot) {
        continue;
      }
      if (!isWithinRoot(realCandidate, realRoot, caseInsensitive)) {
        sawTraversal = true;
        continue;
      }
      return {
        ok: true,
        filePath: realCandidate,
        fileUrl: pathToFileURL(realCandidate).href,
      };
    }

    if (!matchedInsideRoot) {
      matchedInsideRoot = candidate;
    }
  }

  if (matchedInsideRoot && !requireExists) {
    return {
      ok: true,
      filePath: matchedInsideRoot,
      fileUrl: pathToFileURL(matchedInsideRoot).href,
    };
  }

  if (matchedInsideRoot && requireExists) {
    return { ok: false, status: 404, reason: "Asset not found" };
  }

  if (sawTraversal) {
    return { ok: false, status: 403, reason: "Path traversal outside allowed roots" };
  }

  return { ok: false, status: 404, reason: "Asset not found" };
}

export interface SafeAssetHandlerOptions {
  allowedRoots: readonly string[];
  caseInsensitive?: boolean;
  /** Optional Electron `net.fetch` override; falls back to async `fs/promises` read/stream. */
  fetchFileUrl?: (fileUrl: string) => Response | Promise<Response>;
  /**
   * Optional in-memory virtual assets served directly without disk reads.
   * Lookup order: exact full URL -> `<host>/<pathname>` -> `/<host>/<pathname>`
   * -> `<pathname>` -> stripped `<pathname>` (e.g. key `"internal/settings-ui.js"`
   * or `"/internal/settings-ui.js"` matches `"y7nt://internal/settings-ui.js"`).
   */
  virtualAssets?: ReadonlyMap<string, VirtualAssetEntry>;
  /** Override bounded LRU realpath cache TTL (default: 30_000 ms). */
  cacheTtlMs?: number;
  /** Override bounded LRU realpath cache max entries (default: 512). */
  cacheMaxEntries?: number;
}

/**
 * Builds an Electron 40 `protocol.handle`-compatible asset handler backed by
 * `resolveSafeAssetPath`, a bounded LRU realpath cache, optional in-memory
 * virtual assets, and non-blocking `fs/promises` / streaming reads.
 */
export function createSafeAssetHandler(
  options: SafeAssetHandlerOptions,
): (request: { url: string }) => Promise<Response> {
  return async (request) => {
    if (options.virtualAssets && options.virtualAssets.size > 0) {
      const rawCheck = extractAndValidateRawPath(request.url);
      if (!rawCheck.ok) {
        return new Response(rawCheck.reason, {
          status: rawCheck.status,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
      let parsed: URL | undefined;
      try {
        parsed = new URL(request.url);
      } catch {
        return new Response(`Invalid URL: ${request.url}`, {
          status: 400,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
      let decodedPathname: string;
      try {
        decodedPathname = decodeURIComponent(parsed.pathname);
      } catch {
        return new Response("Malformed percent-encoding in URL path", {
          status: 400,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
      if (decodedPathname.includes("\0")) {
        return new Response("Null byte in URL path", {
          status: 400,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
      if (hasPathTraversal(decodedPathname)) {
        return new Response("Path traversal outside allowed roots", {
          status: 403,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
      const virtualAsset = lookupVirtualAsset(
        options.virtualAssets,
        request.url,
        parsed,
        decodedPathname,
      );
      if (virtualAsset) {
        return new Response(virtualAsset.body, {
          status: 200,
          headers: {
            "content-type": virtualAsset.contentType,
            "content-length": String(Buffer.byteLength(virtualAsset.body, "utf8")),
            "access-control-allow-origin": "*",
          },
        });
      }
    }

    const resolution = resolveSafeAssetPath(request.url, options.allowedRoots, {
      caseInsensitive: options.caseInsensitive,
      requireExists: true,
      cacheTtlMs: options.cacheTtlMs,
      cacheMaxEntries: options.cacheMaxEntries,
    });
    if (!resolution.ok) {
      return new Response(resolution.reason, {
        status: resolution.status,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    if (options.fetchFileUrl) {
      return await options.fetchFileUrl(resolution.fileUrl);
    }
    const mime =
      MIME_BY_EXT[extname(resolution.filePath).toLowerCase()] ??
      "application/octet-stream";
    try {
      const fileStat = await stat(resolution.filePath);
      if (
        fileStat.size > STREAM_THRESHOLD_BYTES &&
        typeof Readable.toWeb === "function"
      ) {
        const nodeStream = createReadStream(resolution.filePath);
        const webStream = Readable.toWeb(nodeStream) as unknown as BodyInit;
        return new Response(webStream, {
          status: 200,
          headers: {
            "content-type": mime,
            "content-length": String(fileStat.size),
            "access-control-allow-origin": "*",
          },
        });
      }
      const bytes = await readFile(resolution.filePath);
      return new Response(bytes, {
        status: 200,
        headers: {
          "content-type": mime,
          "content-length": String(bytes.byteLength),
          "access-control-allow-origin": "*",
        },
      });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        evictRealpath(resolution.filePath);
        return new Response("Asset not found", {
          status: 404,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
      throw err;
    }
  };
}

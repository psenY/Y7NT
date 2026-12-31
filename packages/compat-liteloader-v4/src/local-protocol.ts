/**
 * Safe `local:///` protocol resolver and Fetch-compatible handler.
 *
 * Uses `node:url`'s `pathToFileURL` / `fileURLToPath` so Windows paths with
 * spaces, `#`, `%`, and Unicode/CJK characters round-trip accurately while
 * enforcing strict root-containment against path-traversal attacks.
 *
 * Clean-room MIT implementation.
 */

import { createReadStream, realpathSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, win32, posix } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";

export const LOCAL_PROTOCOL_REALPATH_CACHE_MAX_ENTRIES = 512;
export const LOCAL_PROTOCOL_REALPATH_CACHE_TTL_MS = 30_000;
const STREAM_THRESHOLD_BYTES = 256 * 1024;

export interface LocalVirtualAssetEntry {
  body: string | Uint8Array;
  contentType: string;
}

export interface LocalProtocolCacheStats {
  size: number;
  maxEntries: number;
  ttlMs: number;
  hits: number;
  misses: number;
  evictions: number;
}

interface RealpathCacheEntry {
  realPath: string;
  expiresAt: number;
}

const realpathCache = new Map<string, RealpathCacheEntry>();
let cacheHits = 0;
let cacheMisses = 0;
let cacheEvictions = 0;

function getCachedRealpath(
  key: string,
  now: number,
  ttlMs: number,
  maxEntries: number,
): string | undefined {
  const existing = realpathCache.get(key);
  if (existing) {
    if (existing.expiresAt > now) {
      realpathCache.delete(key);
      realpathCache.set(key, existing);
      cacheHits += 1;
      return existing.realPath;
    }
    realpathCache.delete(key);
  }
  cacheMisses += 1;
  let real: string;
  try {
    real = realpathSync(key);
  } catch {
    return undefined;
  }
  if (realpathCache.size >= maxEntries) {
    const oldestKey = realpathCache.keys().next().value;
    if (oldestKey !== undefined) {
      realpathCache.delete(oldestKey);
      cacheEvictions += 1;
    }
  }
  realpathCache.set(key, { realPath: real, expiresAt: now + ttlMs });
  return real;
}

function evictCachedRealpath(filePath: string): void {
  realpathCache.delete(resolve(filePath));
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
  const resolvedCandidate = resolve(candidate);
  const normCandidate = caseInsensitive
    ? resolvedCandidate.toLowerCase()
    : resolvedCandidate;
  if (normCandidate === normalizedPrefix) {
    return true;
  }
  const sep = process.platform === "win32" ? "\\" : "/";
  const prefixWithSep = normalizedPrefix.endsWith(sep)
    ? normalizedPrefix
    : normalizedPrefix + sep;
  return normCandidate.startsWith(prefixWithSep);
}

export function clearLocalProtocolCache(prefix?: string): number {
  if (prefix === undefined || prefix === "") {
    const cleared = realpathCache.size;
    realpathCache.clear();
    cacheHits = 0;
    cacheMisses = 0;
    cacheEvictions = 0;
    return cleared;
  }
  const caseInsensitive = process.platform === "win32";
  const resolvedPrefix = resolve(prefix);
  const normPrefix = caseInsensitive
    ? resolvedPrefix.toLowerCase()
    : resolvedPrefix;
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

export function getLocalProtocolCacheStats(): LocalProtocolCacheStats {
  return {
    size: realpathCache.size,
    maxEntries: LOCAL_PROTOCOL_REALPATH_CACHE_MAX_ENTRIES,
    ttlMs: LOCAL_PROTOCOL_REALPATH_CACHE_TTL_MS,
    hits: cacheHits,
    misses: cacheMisses,
    evictions: cacheEvictions,
  };
}

export interface LocalProtocolOptions {
  /** One or more allowed root directories that resolved paths must stay inside. */
  allowedRoots: readonly string[];
  /** Root directory mapped to `local://root/...` (defaults to `allowedRoots[0]`). */
  rootDir?: string;
  /** Profile directory mapped to `local://profile/...` (defaults to `allowedRoots[0]`). */
  profileDir?: string;
  /**
   * When `true`, allows canonicalized `local:///<absPath>` reads outside
   * `allowedRoots` ONLY when there is zero `..`/null-byte traversal AND the
   * resolved extension is in the strict passive media allowlist.
   * Defaults to `false`.
   */
  allowMediaOutsideRoots?: boolean;
  /** Override platform path rules (default: `process.platform`). */
  platform?: NodeJS.Platform;
  /**
   * Optional in-memory virtual assets served directly without disk reads.
   * Lookup order: exact full URL -> `<host><pathname>` -> `/<host><pathname>`
   * -> `<pathname>` -> stripped `<pathname>`.
   */
  virtualAssets?: ReadonlyMap<string, LocalVirtualAssetEntry>;
  /** Override bounded LRU realpath cache TTL (default: 30_000 ms). */
  cacheTtlMs?: number;
  /** Override bounded LRU realpath cache max entries (default: 512). */
  cacheMaxEntries?: number;
}

export class LocalProtocolError extends Error {
  public readonly statusCode: number;
  public readonly code: "INVALID_SCHEME" | "INVALID_URL" | "FORBIDDEN" | "NOT_FOUND";

  constructor(
    code: LocalProtocolError["code"],
    message: string,
    statusCode: number,
  ) {
    super(message);
    this.name = "LocalProtocolError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

const PASSIVE_MEDIA_EXTENSIONS = new Set<string>([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
  ".bmp",
  ".ico",
  ".avif",
  ".otf",
  ".eot",
  ".mp3",
  ".wav",
  ".ogg",
  ".opus",
  ".aac",
  ".m4a",
  ".flac",
  ".mp4",
  ".webm",
  ".mkv",
  ".mov",
]);

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".cjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".eot": "application/vnd.ms-fontobject",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".opus": "audio/opus",
  ".aac": "audio/aac",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".mov": "video/quicktime",
};

function hasAnyDotDotSegment(decodedPath: string): boolean {
  return decodedPath.split(/[\\/]+/).some((seg) => seg === "..");
}

const NO_STORE_EXTENSIONS = new Set<string>([
  ".js",
  ".mjs",
  ".cjs",
  ".wasm",
  ".css",
  ".html",
  ".htm",
  ".json",
]);

function shouldEmitNoStoreForPath(
  filePath: string,
  platform: NodeJS.Platform,
): boolean {
  return NO_STORE_EXTENSIONS.has(getExtname(filePath, platform));
}

function shouldEmitNoStoreForContentType(contentType: string): boolean {
  const lower = contentType.toLowerCase();
  return (
    lower.includes("javascript") ||
    lower.includes("wasm") ||
    lower.includes("text/css") ||
    lower.includes("text/html") ||
    lower.includes("application/json")
  );
}

function validateHmrQueryParam(
  rawUrl: string,
): { ok: true; hasHmr: boolean } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: `Invalid URL: ${rawUrl}` };
  }
  if (!parsed.searchParams.has("hmr")) {
    return { ok: true, hasHmr: false };
  }
  const values = parsed.searchParams.getAll("hmr");
  for (const val of values) {
    if (!/^\d+$/.test(val)) {
      return { ok: false, reason: `Invalid hmr query parameter: ${val}` };
    }
  }
  return { ok: true, hasHmr: true };
}

function getExtname(filePath: string, platform: NodeJS.Platform): string {
  const pathImpl = platform === "win32" ? win32 : posix;
  return pathImpl.extname(filePath).toLowerCase();
}

function isPassiveMediaPath(filePath: string, platform: NodeJS.Platform): boolean {
  return PASSIVE_MEDIA_EXTENSIONS.has(getExtname(filePath, platform));
}

function getMimeType(filePath: string, platform: NodeJS.Platform): string {
  return MIME_TYPES[getExtname(filePath, platform)] ?? "application/octet-stream";
}

function parseByteRange(
  rangeHeader: string,
  totalSize: number,
): { start: number; end: number } | "unsatisfiable" | null {
  const trimmed = rangeHeader.trim();
  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!match) return null;
  const startRaw = match[1] ?? "";
  const endRaw = match[2] ?? "";
  if (startRaw === "" && endRaw === "") return "unsatisfiable";
  if (totalSize === 0) return "unsatisfiable";

  if (startRaw === "") {
    const suffixLength = Number(endRaw);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return "unsatisfiable";
    const start = Math.max(0, totalSize - suffixLength);
    return { start, end: totalSize - 1 };
  }

  const start = Number(startRaw);
  if (!Number.isFinite(start) || start < 0 || start >= totalSize) return "unsatisfiable";

  if (endRaw === "") {
    return { start, end: totalSize - 1 };
  }

  const end = Number(endRaw);
  if (!Number.isFinite(end) || end < start) return "unsatisfiable";
  return { start, end: Math.min(end, totalSize - 1) };
}

function isWithinRoot(
  targetPath: string,
  rootPath: string,
  platform: NodeJS.Platform,
): boolean {
  const pathImpl = platform === "win32" ? win32 : posix;
  const resolvedRoot = pathImpl.resolve(rootPath);
  const resolvedTarget = pathImpl.resolve(targetPath);

  const normRoot = platform === "win32" ? resolvedRoot.toLowerCase() : resolvedRoot;
  const normTarget = platform === "win32" ? resolvedTarget.toLowerCase() : resolvedTarget;

  const rel = pathImpl.relative(normRoot, normTarget);
  if (rel === "") return true;
  if (rel.startsWith("..") || pathImpl.isAbsolute(rel)) return false;
  return true;
}

/**
 * Converts a local filesystem path into a properly encoded `local:///` URL
 * using `url.pathToFileURL` (handles spaces, `#`, `%`, Unicode on Windows/POSIX).
 */
export function pathToLocalProtocolUrl(filePath: string): string {
  const fileUrl = pathToFileURL(filePath).toString();
  return fileUrl.replace(/^file:/i, "local:");
}

function decodePercentOnceSafe(input: string): string {
  try {
    return decodeURIComponent(input);
  } catch {
    throw new LocalProtocolError("INVALID_URL", `Malformed percent-encoding in URL: ${input}`, 400);
  }
}

/**
 * Resolves and validates a `local:///` URL against `allowedRoots`.
 * Throws `LocalProtocolError` on malformed URLs, null bytes, or traversal attempts.
 */
export function resolveLocalProtocolUrl(
  rawUrl: string,
  options: LocalProtocolOptions,
): string {
  const platform = options.platform ?? process.platform;
  if (typeof rawUrl !== "string" || !rawUrl.toLowerCase().startsWith("local:")) {
    throw new LocalProtocolError("INVALID_SCHEME", "URL must use the local: scheme", 400);
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new LocalProtocolError("INVALID_URL", `Invalid local URL: ${rawUrl}`, 400);
  }

  if (parsed.protocol !== "local:") {
    throw new LocalProtocolError("INVALID_SCHEME", `Unexpected protocol: ${parsed.protocol}`, 400);
  }

  const hmrCheck = validateHmrQueryParam(rawUrl);
  if (!hmrCheck.ok) {
    throw new LocalProtocolError("INVALID_URL", hmrCheck.reason, 400);
  }

  const hostname = parsed.hostname.toLowerCase();
  const isAliasHost = hostname === "root" || hostname === "profile";

  // Reject any host other than empty, localhost, root, or profile (prevents UNC/remote confusion)
  if (hostname && hostname !== "localhost" && !isAliasHost) {
    throw new LocalProtocolError(
      "FORBIDDEN",
      `Host "${parsed.hostname}" is not permitted for local:// URLs`,
      403,
    );
  }

  // Inspect raw path before WHATWG URL normalization can collapse leading `..` segments
  const rawAfterScheme = rawUrl.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "");
  const rawNoQueryHash = rawAfterScheme.split(/[?#]/)[0] ?? "";
  const rawSlashIdx = rawNoQueryHash.indexOf("/");
  const rawPathPart = rawSlashIdx >= 0 ? rawNoQueryHash.slice(rawSlashIdx) : "";
  const decodedRawPath = decodePercentOnceSafe(rawPathPart);
  if (decodedRawPath.includes("\0") || rawUrl.toLowerCase().includes("%00")) {
    throw new LocalProtocolError("FORBIDDEN", "Null byte in local:// path", 403);
  }

  // Decode pathname once to catch double-encoded traversal markers early
  const decodedPath = decodePercentOnceSafe(parsed.pathname);
  if (decodedPath.includes("\0")) {
    throw new LocalProtocolError("FORBIDDEN", "Null byte in local:// path", 403);
  }

  const normalizedSegments = decodedPath.replace(/\\/g, "/");
  const pathImpl = platform === "win32" ? win32 : posix;

  // Handle `local://root/...` and `local://profile/...` jailed strictly to their mapped root
  if (isAliasHost) {
    if (hasRawTraversal(decodedRawPath) || hasRawTraversal(decodedPath)) {
      throw new LocalProtocolError(
        "FORBIDDEN",
        `Path traversal outside local://${hostname}/ root`,
        403,
      );
    }
    const mappedRoot =
      hostname === "root"
        ? (options.rootDir ?? options.allowedRoots[0])
        : (options.profileDir ?? options.allowedRoots[0]);
    if (!mappedRoot) {
      throw new LocalProtocolError(
        "FORBIDDEN",
        `No root directory configured for local://${hostname}/`,
        403,
      );
    }
    const relPart = normalizedSegments.replace(/^\/+/, "");
    const candidate = pathImpl.resolve(
      mappedRoot,
      platform === "win32" ? relPart.replace(/\//g, "\\") : relPart,
    );
    if (!isWithinRoot(candidate, mappedRoot, platform)) {
      throw new LocalProtocolError(
        "FORBIDDEN",
        `Path escapes local://${hostname}/ root: ${candidate}`,
        403,
      );
    }
    if (platform === process.platform) {
      const now = Date.now();
      const ttlMs = options.cacheTtlMs ?? LOCAL_PROTOCOL_REALPATH_CACHE_TTL_MS;
      const maxEntries = options.cacheMaxEntries ?? LOCAL_PROTOCOL_REALPATH_CACHE_MAX_ENTRIES;
      const realCandidate = getCachedRealpath(candidate, now, ttlMs, maxEntries);
      if (realCandidate) {
        const realRoot = getCachedRealpath(resolve(mappedRoot), now, ttlMs, maxEntries);
        if (!realRoot || !isWithinRoot(realCandidate, realRoot, platform)) {
          throw new LocalProtocolError(
            "FORBIDDEN",
            `Symlink escapes local://${hostname}/ root: ${realCandidate}`,
            403,
          );
        }
        return realCandidate;
      }
    }
    return candidate;
  }

  let candidate: string;
  if (platform === "win32") {
    // Handle `local:///C:/path`, `local:///c%3A/path`, and POSIX-style test paths
    const match = /^\/([a-zA-Z]):(\/.*)?$/.exec(normalizedSegments);
    if (match) {
      const drive = match[1]!.toUpperCase();
      const rest = (match[2] ?? "/").replace(/\//g, "\\");
      candidate = win32.resolve(`${drive}:${rest}`);
    } else if (process.platform === "win32") {
      try {
        const asFileUrl = `file://${parsed.hostname ? parsed.hostname : ""}${parsed.pathname}`;
        candidate = resolve(fileURLToPath(asFileUrl));
      } catch {
        throw new LocalProtocolError("INVALID_URL", `Cannot resolve Windows local URL: ${rawUrl}`, 400);
      }
    } else {
      candidate = win32.resolve(normalizedSegments.replace(/\//g, "\\"));
    }
  } else {
    if (!normalizedSegments.startsWith("/")) {
      throw new LocalProtocolError("INVALID_URL", `Cannot resolve local URL: ${rawUrl}`, 400);
    }
    // Resolve from percent-decoded POSIX segments instead of fileURLToPath()
    // so encoded separators (%2f/%5c) in traversal attacks still reach root/dotdot
    // containment checks and return 403 consistently with win32 (instead of 400),
    // and so `platform: "linux"` can be tested accurately on Windows hosts.
    candidate = posix.resolve(normalizedSegments);
  }

  // Check absolute path and root containment against every configured root
  const allowed = options.allowedRoots;
  if (allowed.length === 0 && !options.allowMediaOutsideRoots) {
    throw new LocalProtocolError("FORBIDDEN", "No allowed roots configured for local://", 403);
  }

  const hasDotDot = hasAnyDotDotSegment(decodedRawPath) || hasAnyDotDotSegment(decodedPath);
  const permitted = allowed.some((root) => isWithinRoot(candidate, root, platform));

  // Canonicalize via bounded LRU realpath cache when targeting the real host filesystem
  // to block symlink escapes without repeating sync realpath syscalls on every asset load.
  const now = Date.now();
  const ttlMs = options.cacheTtlMs ?? LOCAL_PROTOCOL_REALPATH_CACHE_TTL_MS;
  const maxEntries = options.cacheMaxEntries ?? LOCAL_PROTOCOL_REALPATH_CACHE_MAX_ENTRIES;
  const realCandidate =
    platform === process.platform
      ? getCachedRealpath(candidate, now, ttlMs, maxEntries)
      : undefined;

  if (!permitted) {
    if (options.allowMediaOutsideRoots === true && !hasDotDot) {
      const extTarget = realCandidate ?? candidate;
      if (isPassiveMediaPath(extTarget, platform)) {
        return extTarget;
      }
    }
    throw new LocalProtocolError(
      "FORBIDDEN",
      `Path escapes allowed roots: ${candidate}`,
      403,
    );
  }

  if (realCandidate) {
    const realPermitted = allowed.some((root) => {
      const realRoot = getCachedRealpath(resolve(root), now, ttlMs, maxEntries);
      return realRoot ? isWithinRoot(realCandidate, realRoot, platform) : false;
    });
    if (!realPermitted) {
      throw new LocalProtocolError(
        "FORBIDDEN",
        `Symlink escapes allowed roots: ${realCandidate}`,
        403,
      );
    }
    void isAbsolute;
    void relative;
    return realCandidate;
  }

  // Keep lint-unused imports satisfied cleanly for cross-platform builds
  void isAbsolute;
  void relative;

  return candidate;
}

function lookupVirtualAsset(
  virtualAssets: ReadonlyMap<string, LocalVirtualAssetEntry>,
  requestUrl: string,
  parsed: URL,
  decodedPathname: string,
): LocalVirtualAssetEntry | undefined {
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

function hasRawTraversal(decodedPath: string): boolean {
  const segments = decodedPath.split(/[\\/]+/).filter(Boolean);
  let depth = 0;
  for (const seg of segments) {
    if (seg === ".") continue;
    if (seg === "..") {
      depth -= 1;
      if (depth < 0) return true;
      continue;
    }
    depth += 1;
  }
  return false;
}

/**
 * Creates a Fetch-compatible `local:///` protocol handler (`(req: Request) => Promise<Response>`).
 */
export function createLocalProtocolHandler(options: LocalProtocolOptions) {
  const platform = options.platform ?? process.platform;
  return async (request: Request): Promise<Response> => {
    const method = typeof request.method === "string" ? request.method.toUpperCase() : "GET";
    const isHead = method === "HEAD";
    const rangeHeader =
      request.headers && typeof request.headers.get === "function"
        ? request.headers.get("range")
        : null;

    const hmrCheck = validateHmrQueryParam(request.url);
    if (!hmrCheck.ok) {
      return new Response(hmrCheck.reason, {
        status: 400,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    const forceNoStore = hmrCheck.hasHmr;

    if (options.virtualAssets && options.virtualAssets.size > 0) {
      const rawAfterScheme = request.url.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "");
      const rawNoQueryHash = rawAfterScheme.split(/[?#]/)[0] ?? "";
      const rawSlashIdx = rawNoQueryHash.indexOf("/");
      const rawPathPart = rawSlashIdx >= 0 ? rawNoQueryHash.slice(rawSlashIdx) : "";
      let decodedRawPath = rawPathPart;
      try {
        decodedRawPath = decodePercentOnceSafe(rawPathPart);
      } catch (err) {
        return new Response(
          err instanceof Error ? err.message : "Invalid URL",
          { status: 400, headers: { "content-type": "text/plain; charset=utf-8" } },
        );
      }
      if (decodedRawPath.includes("\0") || request.url.toLowerCase().includes("%00")) {
        return new Response("Null byte in local:// path", {
          status: 403,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
      if (hasRawTraversal(decodedRawPath)) {
        return new Response("Path traversal outside allowed roots", {
          status: 403,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
      let parsed: URL;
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
        decodedPathname = decodePercentOnceSafe(parsed.pathname);
      } catch (err) {
        return new Response(
          err instanceof Error ? err.message : "Invalid URL",
          { status: 400, headers: { "content-type": "text/plain; charset=utf-8" } },
        );
      }
      if (decodedPathname.includes("\0") || request.url.toLowerCase().includes("%00")) {
        return new Response("Null byte in local:// path", {
          status: 403,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
      if (hasRawTraversal(decodedPathname)) {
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
        const buf =
          typeof virtualAsset.body === "string"
            ? Buffer.from(virtualAsset.body, "utf8")
            : Buffer.from(
                virtualAsset.body.buffer,
                virtualAsset.body.byteOffset,
                virtualAsset.body.byteLength,
              );
        const totalSize = buf.byteLength;
        const noStoreHeaders: Record<string, string> =
          forceNoStore ||
          shouldEmitNoStoreForPath(decodedPathname, platform) ||
          shouldEmitNoStoreForContentType(virtualAsset.contentType)
            ? { "cache-control": "no-store" }
            : {};
        if (rangeHeader) {
          const parsedRange = parseByteRange(rangeHeader, totalSize);
          if (parsedRange === "unsatisfiable") {
            return new Response(null, {
              status: 416,
              headers: {
                "content-range": `bytes */${totalSize}`,
                "accept-ranges": "bytes",
                "access-control-allow-origin": "*",
                ...noStoreHeaders,
              },
            });
          }
          if (parsedRange) {
            const { start, end } = parsedRange;
            const len = end - start + 1;
            return new Response(isHead ? null : (buf.subarray(start, end + 1) as BodyInit), {
              status: 206,
              headers: {
                "content-type": virtualAsset.contentType,
                "content-length": String(len),
                "content-range": `bytes ${start}-${end}/${totalSize}`,
                "accept-ranges": "bytes",
                "access-control-allow-origin": "*",
                ...noStoreHeaders,
              },
            });
          }
        }
        return new Response(isHead ? null : (virtualAsset.body as BodyInit), {
          status: 200,
          headers: {
            "content-type": virtualAsset.contentType,
            "content-length": String(totalSize),
            "accept-ranges": "bytes",
            "access-control-allow-origin": "*",
            ...noStoreHeaders,
          },
        });
      }
    }

    let filePath: string;
    try {
      filePath = resolveLocalProtocolUrl(request.url, options);
    } catch (err) {
      if (err instanceof LocalProtocolError) {
        return new Response(err.message, {
          status: err.statusCode,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
      return new Response("Bad Request", { status: 400 });
    }

    try {
      const fileStat = await stat(filePath);
      if (!fileStat.isFile()) {
        if (fileStat.isDirectory()) {
          return new Response("Forbidden: directory access is not allowed", {
            status: 403,
            headers: { "content-type": "text/plain; charset=utf-8" },
          });
        }
        return new Response("Not Found", {
          status: 404,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }

      const contentType = getMimeType(filePath, platform);
      const totalSize = fileStat.size;
      const noStoreHeaders: Record<string, string> =
        forceNoStore || shouldEmitNoStoreForPath(filePath, platform)
          ? { "cache-control": "no-store" }
          : {};

      if (rangeHeader) {
        const parsedRange = parseByteRange(rangeHeader, totalSize);
        if (parsedRange === "unsatisfiable") {
          return new Response(null, {
            status: 416,
            headers: {
              "content-range": `bytes */${totalSize}`,
              "accept-ranges": "bytes",
              "access-control-allow-origin": "*",
              ...noStoreHeaders,
            },
          });
        }
        if (parsedRange) {
          const { start, end } = parsedRange;
          const len = end - start + 1;
          const headers = {
            "content-type": contentType,
            "content-length": String(len),
            "content-range": `bytes ${start}-${end}/${totalSize}`,
            "accept-ranges": "bytes",
            "access-control-allow-origin": "*",
            ...noStoreHeaders,
          };
          if (isHead) {
            return new Response(null, { status: 206, headers });
          }
          if (typeof Readable.toWeb === "function") {
            const nodeStream = createReadStream(filePath, { start, end });
            const webStream = Readable.toWeb(nodeStream) as unknown as BodyInit;
            return new Response(webStream, { status: 206, headers });
          }
          const bytes = await readFile(filePath);
          return new Response(bytes.subarray(start, end + 1), { status: 206, headers });
        }
      }

      const baseHeaders = {
        "content-type": contentType,
        "content-length": String(totalSize),
        "accept-ranges": "bytes",
        "access-control-allow-origin": "*",
        ...noStoreHeaders,
      };
      if (isHead) {
        return new Response(null, { status: 200, headers: baseHeaders });
      }
      if (
        totalSize > STREAM_THRESHOLD_BYTES &&
        typeof Readable.toWeb === "function"
      ) {
        const nodeStream = createReadStream(filePath);
        const webStream = Readable.toWeb(nodeStream) as unknown as BodyInit;
        return new Response(webStream, {
          status: 200,
          headers: baseHeaders,
        });
      }
      const bytes = await readFile(filePath);
      return new Response(bytes, {
        status: 200,
        headers: {
          ...baseHeaders,
          "content-length": String(bytes.byteLength),
        },
      });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        evictCachedRealpath(filePath);
        return new Response("Not Found", {
          status: 404,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
      if (code === "EISDIR") {
        return new Response("Forbidden: directory access is not allowed", {
          status: 403,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
      return new Response("Internal Error", {
        status: 500,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
  };
}

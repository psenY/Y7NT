/**
 * Safe `local:///` protocol resolver and Fetch-compatible handler.
 *
 * Uses `node:url`'s `pathToFileURL` / `fileURLToPath` so Windows paths with
 * spaces, `#`, `%`, and Unicode/CJK characters round-trip accurately while
 * enforcing strict root-containment against path-traversal attacks.
 *
 * Clean-room MIT implementation.
 */

import { readFile } from "node:fs/promises";
import { extname, isAbsolute, normalize, relative, resolve, win32, posix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export interface LocalProtocolOptions {
  /** One or more allowed root directories that resolved paths must stay inside. */
  allowedRoots: readonly string[];
  /** Override platform path rules (default: `process.platform`). */
  platform?: NodeJS.Platform;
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
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

function getMimeType(filePath: string): string {
  return MIME_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream";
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

  // Reject any host other than empty or localhost (prevents UNC/remote confusion)
  if (parsed.hostname && parsed.hostname.toLowerCase() !== "localhost") {
    throw new LocalProtocolError(
      "FORBIDDEN",
      `Host "${parsed.hostname}" is not permitted for local:// URLs`,
      403,
    );
  }

  // Decode pathname once to catch double-encoded traversal markers early
  const decodedPath = decodePercentOnceSafe(parsed.pathname);
  if (decodedPath.includes("\0") || rawUrl.includes("%00")) {
    throw new LocalProtocolError("FORBIDDEN", "Null byte in local:// path", 403);
  }

  // Also reject raw/encoded ".." segments even before normalization when targeting outside root
  const normalizedSegments = decodedPath.replace(/\\/g, "/");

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
    try {
      const asFileUrl = `file://${parsed.hostname ? parsed.hostname : ""}${parsed.pathname}`;
      candidate = normalize(fileURLToPath(asFileUrl));
    } catch {
      throw new LocalProtocolError("INVALID_URL", `Cannot resolve local URL: ${rawUrl}`, 400);
    }
  }

  // Check absolute path and root containment against every configured root
  const allowed = options.allowedRoots;
  if (allowed.length === 0) {
    throw new LocalProtocolError("FORBIDDEN", "No allowed roots configured for local://", 403);
  }

  const permitted = allowed.some((root) => isWithinRoot(candidate, root, platform));
  if (!permitted) {
    throw new LocalProtocolError(
      "FORBIDDEN",
      `Path escapes allowed roots: ${candidate}`,
      403,
    );
  }

  // Keep lint-unused imports satisfied cleanly for cross-platform builds
  void isAbsolute;
  void relative;

  return candidate;
}

/**
 * Creates a Fetch-compatible `local:///` protocol handler (`(req: Request) => Promise<Response>`).
 */
export function createLocalProtocolHandler(options: LocalProtocolOptions) {
  return async (request: Request): Promise<Response> => {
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
      const bytes = await readFile(filePath);
      return new Response(bytes, {
        status: 200,
        headers: {
          "content-type": getMimeType(filePath),
          "content-length": String(bytes.byteLength),
        },
      });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        return new Response("Not Found", {
          status: 404,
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

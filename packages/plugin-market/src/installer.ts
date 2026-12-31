/**
 * Safe HTTPS ZIP downloader, strict SHA-256 verifier, pure-Node ZIP extractor
 * (Zip-Slip & symlink guarded, 2-level unwrap, zero subprocesses), and atomic
 * staged plugin installer with rollback for @y7nt/plugin-market.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { inflateRawSync } from "node:zlib";
import {
  HttpStatusError,
  MarketError,
  applyMirrorPrefix,
  buildMirrorCandidates,
  classifyMarketErrorCode,
  isFallbackEligibleError,
  isLoopbackHostname,
  validateHttpUrl,
} from "./registry";
import type {
  MarketErrorCode,
  MarketFetchAttempt,
  MarketInstallResult,
  MarketRegistryEntry,
} from "./types";

export const PLUGIN_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const UNSAFE_PLUGIN_IDS = new Set<string>(["__proto__", "constructor", "prototype"]);
export const MAX_ZIP_BYTES = 64 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 5000;
export const MAX_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;
export const MAX_REDIRECTS = 5;
export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 30_000;
export const MAX_UNWRAP_LEVELS = 2;

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const EOCD_SIG = 0x06054b50;
const CD_HEADER_SIG = 0x02014b50;
const LOCAL_HEADER_SIG = 0x04034b50;
const UNIX_FILE_TYPE_MASK = 0xf000;
const UNIX_SYMLINK_MODE = 0xa000;
const UNIX_DIR_MODE = 0x4000;
const UNIX_FIFO_MODE = 0x1000;
const UNIX_CHAR_MODE = 0x2000;
const UNIX_BLOCK_MODE = 0x6000;
const UNIX_SOCKET_MODE = 0xc000;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    const byte = buf[i] ?? 0;
    const tbl = CRC32_TABLE[(crc ^ byte) & 0xff] ?? 0;
    crc = tbl ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function isValidPluginId(id: string): boolean {
  if (!PLUGIN_ID_RE.test(id)) return false;
  if (UNSAFE_PLUGIN_IDS.has(id.toLowerCase())) return false;
  return true;
}

export function assertValidPluginId(id: string): void {
  if (!isValidPluginId(id)) {
    throw new MarketError(
      "ERR_INVALID_PLUGIN_ID",
      `Invalid plugin id "${id}" (must match ${PLUGIN_ID_RE.source}).`,
    );
  }
}

export function computeSha256Hex(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

export function verifySha256(
  buffer: Buffer,
  expectedSha256: string | undefined,
  requireHash: boolean,
): string {
  const actual = computeSha256Hex(buffer);
  const trimmed = expectedSha256?.trim().toLowerCase();

  if (!trimmed) {
    if (requireHash) {
      throw new MarketError(
        "ERR_SHA256_MISSING",
        "Missing required SHA-256 checksum for official plugin package.",
      );
    }
    return actual;
  }

  if (!SHA256_HEX_RE.test(trimmed)) {
    throw new MarketError(
      "ERR_SHA256_MISSING",
      `Invalid SHA-256 checksum format: "${expectedSha256}".`,
    );
  }

  const actualBuf = Buffer.from(actual, "hex");
  const expectedBuf = Buffer.from(trimmed, "hex");
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    throw new MarketError(
      "ERR_SHA256_MISMATCH",
      `SHA-256 mismatch: expected ${trimmed}, got ${actual}.`,
    );
  }
  return actual;
}

function hasZipMagicBytes(buffer: Buffer): boolean {
  if (buffer.length < 4) return false;
  return (
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    ((buffer[2] === 0x03 && buffer[3] === 0x04) ||
      (buffer[2] === 0x05 && buffer[3] === 0x06) ||
      (buffer[2] === 0x07 && buffer[3] === 0x08))
  );
}

function attachAttempts(
  err: unknown,
  attempts: MarketFetchAttempt[],
  fallbackCode?: MarketErrorCode,
): MarketError {
  if (err instanceof MarketError) {
    err.attempts = attempts;
    return err;
  }
  const message = err instanceof Error ? err.message : String(err);
  return new MarketError(fallbackCode ?? classifyMarketErrorCode(err), message, {
    attempts,
  });
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

export interface DownloadZipOptions {
  mirrorPrefix?: string;
  autoFallbackMirror?: boolean;
  fallbackMirrors?: readonly string[];
  maxBytes?: number;
  maxRedirects?: number;
  timeoutMs?: number;
  allowInsecureHttp?: boolean;
  fetchImpl?: typeof fetch;
}

const RETRYABLE_RENAME_CODES = new Set<string>(["EPERM", "EBUSY"]);
const MAX_RENAME_ATTEMPTS = 5;

async function renameWithRetry(
  fromPath: string,
  toPath: string,
  maxAttempts = MAX_RENAME_ATTEMPTS,
): Promise<void> {
  let delayMs = 25;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      renameSync(fromPath, toPath);
      return;
    } catch (err) {
      const code =
        err && typeof err === "object" && "code" in err
          ? String((err as { code?: unknown }).code ?? "")
          : "";
      if (!RETRYABLE_RENAME_CODES.has(code) || attempt === maxAttempts) {
        throw err;
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, delayMs));
      delayMs = Math.min(delayMs * 2, 250);
    }
  }
}

async function downloadZipOnce(
  rawUrl: string,
  mirrorPrefix: string,
  options: {
    maxBytes: number;
    maxRedirects: number;
    timeoutMs: number;
    allowInsecureHttp: boolean;
    fetchImpl: typeof fetch;
  },
): Promise<{ buffer: Buffer; status: number }> {
  const rewritten = applyMirrorPrefix(rawUrl, mirrorPrefix);
  let currentUrl = validateHttpUrl(rewritten, options.allowInsecureHttp).toString();
  let redirects = 0;

  while (true) {
    const res = await options.fetchImpl(currentUrl, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs),
    });

    if (isRedirectStatus(res.status)) {
      const location = res.headers.get("location");
      if (!location) {
        throw new Error(`HTTP ${res.status} redirect missing Location header for ${currentUrl}`);
      }
      redirects += 1;
      if (redirects > options.maxRedirects) {
        throw new Error(`Too many redirects (>${options.maxRedirects}) while downloading ${rawUrl}`);
      }
      const nextUrl = new URL(location, currentUrl).toString();
      const rewrittenNext = mirrorPrefix
        ? applyMirrorPrefix(nextUrl, mirrorPrefix)
        : nextUrl;
      currentUrl = validateHttpUrl(rewrittenNext, options.allowInsecureHttp).toString();
      continue;
    }

    if (!res.ok) {
      throw new HttpStatusError(
        res.status,
        `HTTP ${res.status} downloading plugin archive from ${currentUrl}`,
      );
    }

    const contentLengthHeader = res.headers.get("content-length");
    if (contentLengthHeader) {
      const declared = Number(contentLengthHeader);
      if (Number.isFinite(declared) && declared > options.maxBytes) {
        throw new Error(
          `Archive exceeds maximum allowed size (${declared} > ${options.maxBytes} bytes).`,
        );
      }
    }

    if (!res.body) {
      const ab = await res.arrayBuffer();
      if (ab.byteLength > options.maxBytes) {
        throw new Error(
          `Archive exceeds maximum allowed size (${ab.byteLength} > ${options.maxBytes} bytes).`,
        );
      }
      return { buffer: Buffer.from(ab), status: res.status };
    }

    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > options.maxBytes) {
          await reader.cancel("Archive exceeded maximum size limit");
          throw new Error(
            `Archive exceeds maximum allowed size (>${options.maxBytes} bytes).`,
          );
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    return { buffer: Buffer.concat(chunks, total), status: res.status };
  }
}

async function downloadZipWithFallback(
  rawUrl: string,
  options?: DownloadZipOptions,
): Promise<{ buffer: Buffer; usedMirror: string; attempts: MarketFetchAttempt[] }> {
  const maxBytes = options?.maxBytes ?? MAX_ZIP_BYTES;
  const maxRedirects = options?.maxRedirects ?? MAX_REDIRECTS;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;
  const allowInsecureHttp = Boolean(options?.allowInsecureHttp);
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch;
  const autoFallback = options?.autoFallbackMirror ?? false;

  const parsedTarget = validateHttpUrl(rawUrl.trim(), allowInsecureHttp);
  const candidates = buildMirrorCandidates(
    options?.mirrorPrefix ?? "",
    autoFallback,
    options?.fallbackMirrors,
  );
  const primary = candidates[0] ?? { label: "direct", prefix: "" };
  const effectiveCandidates =
    isLoopbackHostname(parsedTarget.hostname) && !options?.fallbackMirrors
      ? [primary]
      : candidates;

  const attempts: MarketFetchAttempt[] = [];
  let lastErr: unknown;
  for (const candidate of effectiveCandidates) {
    const attemptUrl = applyMirrorPrefix(rawUrl, candidate.prefix);
    const startMs = Date.now();
    try {
      const { buffer, status } = await downloadZipOnce(rawUrl, candidate.prefix, {
        maxBytes,
        maxRedirects,
        timeoutMs,
        allowInsecureHttp,
        fetchImpl,
      });
      if (!hasZipMagicBytes(buffer)) {
        const notZipErr = new MarketError(
          "ERR_NOT_ZIP",
          `Downloaded payload from ${attemptUrl} is not a valid ZIP archive (missing PK magic bytes).`,
          { status },
        );
        attempts.push({
          mirror: candidate.label,
          url: attemptUrl,
          status,
          error: notZipErr.message,
          errorCode: notZipErr.code,
          durationMs: Math.max(0, Date.now() - startMs),
        });
        lastErr = notZipErr;
        continue;
      }
      return { buffer, usedMirror: candidate.label, attempts };
    } catch (err) {
      const durationMs = Math.max(0, Date.now() - startMs);
      const status = err instanceof HttpStatusError ? err.status : undefined;
      const errorCode = classifyMarketErrorCode(err);
      const errorMsg = err instanceof Error ? err.message : String(err);
      attempts.push({
        mirror: candidate.label,
        url: attemptUrl,
        ...(status !== undefined ? { status } : {}),
        error: errorMsg,
        errorCode,
        durationMs,
      });
      lastErr = err;
      if (!isFallbackEligibleError(err)) {
        throw attachAttempts(err, attempts, errorCode);
      }
    }
  }
  throw attachAttempts(
    lastErr instanceof Error ? lastErr : new Error(String(lastErr)),
    attempts,
  );
}

/**
 * Downloads a `.zip` archive into memory with scheme enforcement, redirect cap,
 * timeout, streaming byte cap (default 64 MiB), and optional mirror fallback.
 */
export async function downloadZipBuffer(
  rawUrl: string,
  options?: DownloadZipOptions,
): Promise<Buffer> {
  const { buffer } = await downloadZipWithFallback(rawUrl, options);
  return buffer;
}

interface ParsedZipFile {
  relativePath: string;
  data: Buffer;
}

export interface ExtractZipOptions {
  maxEntries?: number;
  maxUncompressedBytes?: number;
  maxUnwrapLevels?: number;
}

export interface ExtractZipResult {
  extractedFiles: number;
  unwrappedLevels: number;
  uncompressedBytes: number;
}

function findEocdOffset(buffer: Buffer): number {
  const minOffset = Math.max(0, buffer.length - 65_535 - 22);
  for (let offset = buffer.length - 22; offset >= minOffset; offset--) {
    if (buffer.readUInt32LE(offset) === EOCD_SIG) {
      const commentLen = buffer.readUInt16LE(offset + 20);
      if (offset + 22 + commentLen === buffer.length) {
        return offset;
      }
    }
  }
  throw new Error("Invalid ZIP archive: End of Central Directory record not found.");
}

function normalizeAndValidateZipPath(rawName: string): string {
  if (rawName.includes("\0")) {
    throw new Error(`Unsafe ZIP entry path containing NUL byte.`);
  }
  const normalized = rawName.replace(/\\/g, "/");

  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
    throw new Error(`Unsafe absolute ZIP entry path rejected: "${rawName}".`);
  }

  const parts = normalized.split("/");
  const cleanParts: string[] = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      throw new Error(`Zip-Slip path traversal entry rejected: "${rawName}".`);
    }
    cleanParts.push(part);
  }
  return cleanParts.join("/");
}

function unwrapTopLevelFolders(
  files: ParsedZipFile[],
  maxLevels: number,
): { files: ParsedZipFile[]; unwrappedLevels: number } {
  let current = files;
  let levels = 0;

  while (levels < maxLevels && current.length > 0) {
    let commonRoot: string | undefined;
    let canUnwrap = true;

    for (const file of current) {
      const slashIdx = file.relativePath.indexOf("/");
      if (slashIdx <= 0) {
        canUnwrap = false;
        break;
      }
      const root = file.relativePath.slice(0, slashIdx);
      if (commonRoot === undefined) {
        commonRoot = root;
      } else if (commonRoot !== root) {
        canUnwrap = false;
        break;
      }
    }

    if (!canUnwrap || commonRoot === undefined) {
      break;
    }

    const prefixLen = commonRoot.length + 1;
    current = current.map((file) => ({
      relativePath: file.relativePath.slice(prefixLen),
      data: file.data,
    }));
    levels += 1;
  }

  return { files: current, unwrappedLevels: levels };
}

/**
 * Pure-Node safe ZIP extractor supporting compression methods 0 (stored) and
 * 8 (deflate) via `node:zlib` `inflateRawSync`.
 * Rejects Zip-Slip paths, NUL bytes, Unix symlinks/special files, encrypted
 * entries, entry-count overflow, and uncompressed-size bombs.
 */
export function extractZipSafely(
  zipBuffer: Buffer,
  destDir: string,
  options?: ExtractZipOptions,
): ExtractZipResult {
  const maxEntries = options?.maxEntries ?? MAX_ZIP_ENTRIES;
  const maxUncompressedBytes = options?.maxUncompressedBytes ?? MAX_UNCOMPRESSED_BYTES;
  const maxUnwrapLevels = options?.maxUnwrapLevels ?? MAX_UNWRAP_LEVELS;

  if (zipBuffer.length < 22) {
    throw new Error("Invalid ZIP archive: file too small.");
  }

  const eocdOffset = findEocdOffset(zipBuffer);
  const diskNumber = zipBuffer.readUInt16LE(eocdOffset + 4);
  const cdDisk = zipBuffer.readUInt16LE(eocdOffset + 6);
  if (diskNumber !== 0 || cdDisk !== 0) {
    throw new Error("Unsupported multi-disk ZIP archive.");
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const cdSize = zipBuffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

  if (
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  ) {
    throw new Error("Unsupported ZIP64 archive.");
  }
  if (totalEntries > maxEntries) {
    throw new Error(
      `ZIP archive exceeds maximum entry count (${totalEntries} > ${maxEntries}).`,
    );
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error("Invalid ZIP archive: Central Directory out of bounds.");
  }

  const files: ParsedZipFile[] = [];
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > cdOffset + cdSize) {
      throw new Error("Invalid ZIP archive: truncated Central Directory entry.");
    }
    if (zipBuffer.readUInt32LE(cursor) !== CD_HEADER_SIG) {
      throw new Error("Invalid ZIP archive: bad Central Directory signature.");
    }

    const flags = zipBuffer.readUInt16LE(cursor + 8);
    const method = zipBuffer.readUInt16LE(cursor + 10);
    const expectedCrc = zipBuffer.readUInt32LE(cursor + 16);
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24);
    const nameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);
    const externalAttrs = zipBuffer.readUInt32LE(cursor + 38);
    const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42);

    const headerEnd = cursor + 46 + nameLen + extraLen + commentLen;
    if (headerEnd > cdOffset + cdSize) {
      throw new Error("Invalid ZIP archive: truncated entry metadata.");
    }

    const nameSlice = zipBuffer.subarray(cursor + 46, cursor + 46 + nameLen);
    const isUtf8 = (flags & 0x0800) !== 0;
    const rawName = nameSlice.toString(isUtf8 ? "utf8" : "latin1");
    cursor = headerEnd;

    // Validate path safety before inspecting or skipping
    const safePath = normalizeAndValidateZipPath(rawName);
    if (safePath.length === 0) continue;

    // Ignore macOS metadata folder
    if (safePath === "__MACOSX" || safePath.startsWith("__MACOSX/")) {
      continue;
    }

    const unixMode = (externalAttrs >>> 16) & UNIX_FILE_TYPE_MASK;
    if (unixMode === UNIX_SYMLINK_MODE) {
      throw new Error(`ZIP symlink entry rejected: "${rawName}".`);
    }
    if (
      unixMode === UNIX_FIFO_MODE ||
      unixMode === UNIX_CHAR_MODE ||
      unixMode === UNIX_BLOCK_MODE ||
      unixMode === UNIX_SOCKET_MODE
    ) {
      throw new Error(`ZIP special file entry rejected: "${rawName}".`);
    }

    const isDirectory =
      rawName.endsWith("/") ||
      rawName.endsWith("\\") ||
      unixMode === UNIX_DIR_MODE;
    if (isDirectory) continue;

    if ((flags & 0x01) !== 0) {
      throw new Error(`Encrypted ZIP entry not supported: "${rawName}".`);
    }
    if (method !== 0 && method !== 8) {
      throw new Error(`Unsupported ZIP compression method ${method} for "${rawName}".`);
    }

    if (localHeaderOffset + 30 > zipBuffer.length) {
      throw new Error(`Invalid ZIP local header offset for "${rawName}".`);
    }
    if (zipBuffer.readUInt32LE(localHeaderOffset) !== LOCAL_HEADER_SIG) {
      throw new Error(`Invalid ZIP local header signature for "${rawName}".`);
    }

    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataOffset = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataOffset + compressedSize;
    if (dataEnd > zipBuffer.length) {
      throw new Error(`Truncated ZIP entry payload for "${rawName}".`);
    }

    const remainingBudget = maxUncompressedBytes - totalUncompressed;
    if (uncompressedSize > remainingBudget) {
      throw new Error(
        `ZIP archive exceeds maximum uncompressed size (>${maxUncompressedBytes} bytes).`,
      );
    }

    const compressedSlice = zipBuffer.subarray(dataOffset, dataEnd);
    let data: Buffer;
    if (method === 0) {
      if (compressedSlice.length > remainingBudget) {
        throw new Error(
          `ZIP archive exceeds maximum uncompressed size (>${maxUncompressedBytes} bytes).`,
        );
      }
      data = Buffer.from(compressedSlice);
    } else {
      try {
        data = inflateRawSync(compressedSlice, {
          maxOutputLength: Math.max(1, remainingBudget),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("maxOutputLength") || msg.includes("ERR_BUFFER_TOO_LARGE")) {
          throw new Error(
            `ZIP archive exceeds maximum uncompressed size (>${maxUncompressedBytes} bytes).`,
          );
        }
        throw new Error(`Failed to inflate ZIP entry "${rawName}": ${msg}`);
      }
      if (data.length > remainingBudget) {
        throw new Error(
          `ZIP archive exceeds maximum uncompressed size (>${maxUncompressedBytes} bytes).`,
        );
      }
    }

    if (data.length !== uncompressedSize) {
      throw new Error(
        `ZIP entry size mismatch for "${rawName}" (expected ${uncompressedSize}, got ${data.length}).`,
      );
    }

    const actualCrc = computeCrc32(data);
    if (actualCrc !== expectedCrc) {
      throw new Error(
        `ZIP entry CRC-32 mismatch for "${rawName}" (expected ${expectedCrc.toString(16)}, got ${actualCrc.toString(16)}).`,
      );
    }

    totalUncompressed += data.length;
    files.push({ relativePath: safePath, data });
  }

  if (files.length === 0) {
    throw new Error("ZIP archive contains no extractable files.");
  }

  const unwrapped = unwrapTopLevelFolders(files, maxUnwrapLevels);
  const resolvedDest = resolve(destDir);
  mkdirSync(resolvedDest, { recursive: true });
  const destPrefix = resolvedDest.endsWith(sep) ? resolvedDest : `${resolvedDest}${sep}`;

  for (const file of unwrapped.files) {
    const safeRel = normalizeAndValidateZipPath(file.relativePath);
    if (!safeRel) {
      throw new Error("ZIP extraction produced an empty relative path.");
    }
    const targetPath = resolve(resolvedDest, safeRel);
    if (!targetPath.startsWith(destPrefix)) {
      throw new Error(`Zip-Slip containment check failed for "${safeRel}".`);
    }
    mkdirSync(dirname(targetPath), { recursive: true });
    writeFileSync(targetPath, file.data);
  }

  return {
    extractedFiles: unwrapped.files.length,
    unwrappedLevels: unwrapped.unwrappedLevels,
    uncompressedBytes: totalUncompressed,
  };
}

export interface InstallPluginPackageOptions {
  profileDir: string;
  entry: MarketRegistryEntry;
  mirrorPrefix?: string;
  autoFallbackMirror?: boolean;
  fallbackMirrors?: readonly string[];
  maxZipBytes?: number;
  maxEntries?: number;
  maxUncompressedBytes?: number;
  maxUnwrapLevels?: number;
  maxRedirects?: number;
  timeoutMs?: number;
  allowInsecureHttp?: boolean;
  previousVersion?: string;
  fetchImpl?: typeof fetch;
  /** Optional hook executed on the staging directory before atomic swap. */
  onBeforeSwap?: (stagingDir: string, entry: MarketRegistryEntry) => void | Promise<void>;
  /** Optional hook executed on the final install directory right after swap (throwing triggers rollback). */
  onAfterSwap?: (installDir: string, entry: MarketRegistryEntry) => void | Promise<void>;
  /** Optional hook executed right after rollback restores the previous plugin directory from backup. */
  onRollback?: (
    targetDir: string,
    entry: MarketRegistryEntry,
    error: unknown,
  ) => void | Promise<void>;
}

function normalizeCommunitySlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+/g, "-");
}

function getAllowedV4Slugs(entry: MarketRegistryEntry): Set<string> {
  const allowed = new Set<string>([entry.id.trim().toLowerCase()]);
  if (entry.source === "community-v4" && entry.repo) {
    const repo = entry.repo.trim();
    const repoName = repo.includes("/") ? (repo.split("/").pop() ?? "").trim() : repo;
    if (repoName) {
      allowed.add(repoName.toLowerCase());
      allowed.add(normalizeCommunitySlug(repoName));
    }
    allowed.add(normalizeCommunitySlug(repo));
  }
  return allowed;
}

/**
 * Validates `manifest.json` inside a staged plugin directory before atomic swap.
 * Accepts valid Y7NT vNext (`manifestVersion === 2`) or LiteLoaderQQNT v4
 * (`manifest_version === 4`) manifests whose `id` / `slug` matches `entry`.
 */
export function validateStagedManifest(
  stagingDir: string,
  entry: MarketRegistryEntry,
): void {
  const manifestPath = join(stagingDir, "manifest.json");
  if (!existsSync(manifestPath)) {
    throw new MarketError(
      "ERR_INVALID_MANIFEST",
      `Plugin package "${entry.id}" is missing manifest.json at archive root.`,
    );
  }

  let rawText: string;
  try {
    rawText = readFileSync(manifestPath, "utf8");
  } catch (err) {
    throw new MarketError(
      "ERR_INVALID_MANIFEST",
      `Failed to read manifest.json for "${entry.id}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new MarketError(
      "ERR_INVALID_MANIFEST",
      `Invalid JSON in manifest.json for "${entry.id}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new MarketError(
      "ERR_INVALID_MANIFEST",
      `Invalid manifest.json for "${entry.id}": expected a JSON object.`,
    );
  }

  const obj = parsed as Record<string, unknown>;
  const expectedId = entry.id.trim().toLowerCase();

  if (obj.manifestVersion === 2) {
    const manifestId = typeof obj.id === "string" ? obj.id.trim() : "";
    if (!manifestId) {
      throw new MarketError(
        "ERR_INVALID_MANIFEST",
        `Invalid vNext manifest.json for "${entry.id}": missing non-empty "id".`,
      );
    }
    if (manifestId.toLowerCase() !== expectedId) {
      throw new MarketError(
        "ERR_INVALID_MANIFEST",
        `Manifest id mismatch for "${entry.id}": found "${manifestId}".`,
      );
    }
    return;
  }

  if (obj.manifest_version === 4) {
    const slug = typeof obj.slug === "string" ? obj.slug.trim() : "";
    if (!slug) {
      throw new MarketError(
        "ERR_INVALID_MANIFEST",
        `Invalid v4 manifest.json for "${entry.id}": missing non-empty "slug".`,
      );
    }
    const allowed = getAllowedV4Slugs(entry);
    if (!allowed.has(slug.toLowerCase())) {
      throw new MarketError(
        "ERR_INVALID_MANIFEST",
        `Manifest slug mismatch for "${entry.id}": found "${slug}".`,
      );
    }
    return;
  }

  throw new MarketError(
    "ERR_INVALID_MANIFEST",
    `Unsupported or missing manifest version for "${entry.id}" (expected manifestVersion: 2 or manifest_version: 4).`,
  );
}

/**
 * Downloads, verifies SHA-256 (fail-closed for official plugins, never falls
 * back to another mirror or URL on checksum mismatch), safely extracts,
 * validates manifest.json, and atomically swaps a plugin package into
 * `<profileDir>/plugins/<id>`.
 */
export async function installPluginPackage(
  options: InstallPluginPackageOptions,
): Promise<MarketInstallResult> {
  const { entry } = options;
  assertValidPluginId(entry.id);

  if (!entry.zipUrl) {
    throw new MarketError(
      "ERR_INVALID_URL",
      `Plugin "${entry.id}" has no downloadable zipUrl.`,
    );
  }

  const requireSha256 = entry.source === "official";
  if (requireSha256 && (!entry.sha256 || !SHA256_HEX_RE.test(entry.sha256.trim().toLowerCase()))) {
    throw new MarketError(
      "ERR_SHA256_MISSING",
      `Refusing to install official plugin "${entry.id}" without a valid SHA-256 checksum.`,
    );
  }

  const zipUrls: string[] = [entry.zipUrl];
  if (entry.fallbackZipUrls && entry.fallbackZipUrls.length > 0) {
    for (const alt of entry.fallbackZipUrls) {
      const trimmed = alt.trim();
      if (trimmed && !zipUrls.includes(trimmed)) {
        zipUrls.push(trimmed);
      }
    }
  }

  const allAttempts: MarketFetchAttempt[] = [];
  let zipBuffer: Buffer | undefined;
  let usedMirror = "";
  let lastDownloadErr: unknown;

  for (let i = 0; i < zipUrls.length; i++) {
    const candidateUrl = zipUrls[i];
    if (!candidateUrl) continue;
    try {
      const res = await downloadZipWithFallback(candidateUrl, {
        mirrorPrefix: options.mirrorPrefix,
        autoFallbackMirror: options.autoFallbackMirror,
        fallbackMirrors: options.fallbackMirrors,
        maxBytes: options.maxZipBytes,
        maxRedirects: options.maxRedirects,
        timeoutMs: options.timeoutMs,
        allowInsecureHttp: options.allowInsecureHttp,
        fetchImpl: options.fetchImpl,
      });
      allAttempts.push(...res.attempts);
      zipBuffer = res.buffer;
      usedMirror = res.usedMirror;
      break;
    } catch (err) {
      lastDownloadErr = err;
      if (err instanceof MarketError && err.attempts) {
        allAttempts.push(...err.attempts);
      }
      const is404 =
        (err instanceof HttpStatusError && err.status === 404) ||
        (err instanceof MarketError && err.code === "ERR_HTTP_404");
      if (is404 && i < zipUrls.length - 1) {
        continue;
      }
      throw attachAttempts(err, allAttempts);
    }
  }

  if (!zipBuffer) {
    throw attachAttempts(
      lastDownloadErr ?? new Error(`Failed to download plugin "${entry.id}".`),
      allAttempts,
    );
  }

  // Strict SHA-256 check happens OUTSIDE mirror & URL fallback: fail closed immediately.
  let sha256: string;
  try {
    sha256 = verifySha256(zipBuffer, entry.sha256, requireSha256);
  } catch (err) {
    throw attachAttempts(err, allAttempts);
  }

  const pluginsDir = resolve(options.profileDir, "plugins");
  mkdirSync(pluginsDir, { recursive: true });

  const targetDir = resolve(pluginsDir, entry.id);
  const pluginsPrefix = pluginsDir.endsWith(sep) ? pluginsDir : `${pluginsDir}${sep}`;
  if (!targetDir.startsWith(pluginsPrefix)) {
    throw new MarketError(
      "ERR_INVALID_PLUGIN_ID",
      `Refusing to install plugin outside plugins directory: "${entry.id}".`,
    );
  }

  const suffix = `${Date.now()}-${randomBytes(6).toString("hex")}`;
  const stagingDir = join(pluginsDir, `.staging-${entry.id}-${suffix}`);
  const backupDir = join(pluginsDir, `.backup-${entry.id}-${suffix}`);

  let hadExisting = false;
  let movedBackup = false;
  let swapped = false;

  try {
    const extracted = extractZipSafely(zipBuffer, stagingDir, {
      maxEntries: options.maxEntries,
      maxUncompressedBytes: options.maxUncompressedBytes,
      maxUnwrapLevels: options.maxUnwrapLevels,
    });

    // Always validate staged manifest BEFORE moving existing targetDir to backupDir.
    validateStagedManifest(stagingDir, entry);

    if (options.onBeforeSwap) {
      await options.onBeforeSwap(stagingDir, entry);
    }

    hadExisting = existsSync(targetDir);
    if (hadExisting) {
      await renameWithRetry(targetDir, backupDir);
      movedBackup = true;
    }

    await renameWithRetry(stagingDir, targetDir);
    swapped = true;

    if (options.onAfterSwap) {
      await options.onAfterSwap(targetDir, entry);
    }

    if (movedBackup) {
      rmSync(backupDir, { recursive: true, force: true });
    }

    return {
      ok: true,
      id: entry.id,
      version: entry.version,
      source: entry.source,
      installDir: targetDir,
      sha256,
      verified: Boolean(entry.sha256),
      extractedFiles: extracted.extractedFiles,
      unwrappedLevels: extracted.unwrappedLevels,
      previousVersion: options.previousVersion,
      rolledBack: false,
      usedMirror,
      ...(allAttempts.length > 0 ? { attempts: allAttempts } : {}),
    };
  } catch (err) {
    let rolledBack = false;
    if (swapped) {
      try {
        rmSync(targetDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors during rollback
      }
    }
    if (movedBackup && existsSync(backupDir)) {
      try {
        await renameWithRetry(backupDir, targetDir);
        rolledBack = true;
        if (options.onRollback) {
          try {
            await options.onRollback(targetDir, entry, err);
          } catch {
            // Never mask the original install error with an onRollback failure.
          }
        }
      } catch {
        // Preserve backupDir for manual recovery if restore fails
      }
    } else if (swapped) {
      rolledBack = true;
    }
    if (existsSync(stagingDir)) {
      try {
        rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors
      }
    }
    if (err instanceof MarketError) {
      if (allAttempts.length > 0) {
        err.attempts = allAttempts;
      }
      if (rolledBack) {
        err.rolledBack = true;
      }
      throw err;
    }
    if (err instanceof Error) {
      const meta: { rolledBack?: boolean; attempts?: MarketFetchAttempt[] } = {};
      if (rolledBack) meta.rolledBack = true;
      if (allAttempts.length > 0) meta.attempts = allAttempts;
      Object.assign(err, meta);
    }
    throw err;
  }
}

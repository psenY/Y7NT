/**
 * Pure-JS Chromium Pickle / ASAR v1 packer, read-only inspector, and atomic
 * `resources/app.asar` shim manager for signature-safe QQNT loading.
 *
 * COMPLIANCE NOTE:
 * Zero external dependencies, zero committed binaries, zero edits to any
 * Tencent-signed binary or manifest (`QQ.exe`, `QQNT.dll`, `application.asar`,
 * `resources/app/package.json`, `wrapper.node`, `major.node`).
 */

import { randomBytes } from "node:crypto";
import * as nodeFs from "node:fs";
import { join } from "node:path";

type RawFsSubset = Pick<
  typeof nodeFs,
  | "closeSync"
  | "fstatSync"
  | "mkdirSync"
  | "openSync"
  | "readFileSync"
  | "readSync"
  | "renameSync"
  | "statSync"
  | "unlinkSync"
  | "writeFileSync"
>;

/**
 * Returns Electron's `original-fs` when running inside Electron so `.asar`
 * paths are accessed as raw archive files rather than virtual directories.
 * Falls back to `node:fs` outside Electron.
 */
export function getRawFs(): RawFsSubset {
  const electronVer = process.versions?.electron;
  if (typeof electronVer === "string" && electronVer.length > 0) {
    const modName = "original-fs";
    const procWithBuiltin = process as NodeJS.Process & {
      getBuiltinModule?: (id: string) => unknown;
    };
    const candidates: Array<() => unknown> = [];
    if (typeof procWithBuiltin.getBuiltinModule === "function") {
      candidates.push(() => procWithBuiltin.getBuiltinModule!(modName));
    }
    if (typeof require === "function") {
      candidates.push(() => require(modName));
    }
    for (const load of candidates) {
      try {
        const orig = load() as Partial<RawFsSubset> | undefined;
        if (
          orig &&
          typeof orig.openSync === "function" &&
          typeof orig.statSync === "function" &&
          typeof orig.readSync === "function" &&
          typeof orig.renameSync === "function" &&
          typeof orig.unlinkSync === "function"
        ) {
          return orig as RawFsSubset;
        }
      } catch {
        // Ignore unavailable original-fs and fall back to node:fs
      }
    }
  }
  return nodeFs;
}

export const ASAR_SHIM_MARKER = "// y7nt-managed-asar-shim";
export const ASAR_SHIM_SCHEMA_VERSION = 1;

const MAX_ASAR_HEADER_BYTES = 1024 * 1024; // 1 MiB
const MAX_PACKAGE_JSON_BYTES = 1024 * 1024; // 1 MiB
const ASAR_PREFIX_BYTES = 16;

const SAFE_PACKAGE_METADATA_FIELDS = [
  "name",
  "version",
  "productName",
  "description",
  "private",
  "buildVersion",
  "isPureShell",
  "isByteCodeShell",
  "platform",
  "eleArch",
  "author",
  "homepage",
  "sideEffects",
] as const;

const FORBIDDEN_SEGMENTS = new Set([".", "..", "__proto__", "constructor", "prototype"]);

export interface MiniAsarInspectResult {
  exists: boolean;
  valid: boolean;
  isY7ntManaged: boolean;
  schemaVersion?: number;
  entryPath?: string;
  profilePath?: string;
  qqVersion?: string;
  error?: string;
}

export interface AppAsarShimOptions {
  versionAppDir: string;
  entryPath: string;
  profilePath?: string;
  force?: boolean;
}

export interface WriteAppAsarShimResult {
  action: "created" | "updated" | "unchanged";
  asarPath: string;
  qqVersion?: string;
  entryPath: string;
  profilePath?: string;
  bytes: number;
}

export interface RemoveAppAsarShimResult {
  action: "removed" | "noop";
  asarPath: string;
  message: string;
}

interface AsarFileNode {
  size: number;
  offset: string;
}

interface AsarDirNode {
  files: Record<string, AsarTreeNode>;
}

type AsarTreeNode = AsarFileNode | AsarDirNode;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeOptionalString(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.length > 0 ? value : undefined;
}

function normalizeAsarEntryPath(rawPath: string): string[] {
  const normalized = rawPath.replace(/\\/g, "/");
  if (!normalized || normalized.startsWith("/") || normalized.endsWith("/")) {
    throw new Error(`Invalid ASAR file path: "${rawPath}"`);
  }
  if (/^[a-zA-Z]:/.test(normalized) || normalized.includes("\0")) {
    throw new Error(`Invalid ASAR file path: "${rawPath}"`);
  }
  const segments = normalized.split("/");
  for (const seg of segments) {
    if (!seg || FORBIDDEN_SEGMENTS.has(seg)) {
      throw new Error(`Unsafe ASAR path segment in "${rawPath}"`);
    }
  }
  return segments;
}

function readExactSync(
  rawFs: RawFsSubset,
  fd: number,
  target: Buffer,
  length: number,
  position: number,
): number {
  let totalRead = 0;
  while (totalRead < length) {
    const chunk = rawFs.readSync(fd, target, totalRead, length - totalRead, position + totalRead);
    if (chunk === 0) break;
    totalRead += chunk;
  }
  return totalRead;
}

function validateAsarTree(
  filesObj: Record<string, unknown>,
  dataRegionSize: number,
): string | undefined {
  for (const [name, entry] of Object.entries(filesObj)) {
    if (!name || FORBIDDEN_SEGMENTS.has(name)) {
      return `Invalid ASAR header entry name: "${name}"`;
    }
    if (!isPlainObject(entry)) {
      return `Invalid ASAR header entry for "${name}"`;
    }
    if (Object.hasOwn(entry, "files")) {
      if (!isPlainObject(entry.files)) {
        return `Invalid ASAR directory node for "${name}"`;
      }
      const nestedErr = validateAsarTree(entry.files, dataRegionSize);
      if (nestedErr) return nestedErr;
      continue;
    }
    if (entry.unpacked === true) {
      continue;
    }
    if (Object.hasOwn(entry, "link")) {
      if (typeof entry.link !== "string") {
        return `Invalid ASAR link target for "${name}"`;
      }
      continue;
    }
    const size = entry.size;
    const offsetStr = entry.offset;
    if (
      typeof size !== "number" ||
      !Number.isSafeInteger(size) ||
      size < 0
    ) {
      return `Invalid ASAR file size for "${name}"`;
    }
    if (typeof offsetStr !== "string" || !/^\d+$/.test(offsetStr)) {
      return `Invalid ASAR file offset for "${name}"`;
    }
    const offset = Number(offsetStr);
    if (!Number.isSafeInteger(offset) || offset < 0) {
      return `ASAR file offset out of safe range for "${name}"`;
    }
    if (offset + size > dataRegionSize) {
      return `ASAR entry "${name}" exceeds archive bounds (offset=${offset}, size=${size}, dataSize=${dataRegionSize})`;
    }
  }
  return undefined;
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Packs an in-memory map of relative paths to string/Buffer contents into a
 * valid Chromium Pickle / ASAR v1 binary Buffer.
 */
export function packMiniAsar(
  files: Readonly<Record<string, string | Buffer>>,
): Buffer {
  const rootFiles = Object.create(null) as Record<string, AsarTreeNode>;
  const chunks: Buffer[] = [];
  let offset = 0;

  const keys = Object.keys(files).sort();
  for (const rawKey of keys) {
    const segments = normalizeAsarEntryPath(rawKey);
    const value = files[rawKey];
    if (value === undefined) continue;
    const buf = Buffer.isBuffer(value) ? value : Buffer.from(value, "utf8");

    let current = rootFiles;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i]!;
      const existing = Object.hasOwn(current, seg) ? current[seg] : undefined;
      if (!existing) {
        const dirNode: AsarDirNode = {
          files: Object.create(null) as Record<string, AsarTreeNode>,
        };
        current[seg] = dirNode;
        current = dirNode.files;
      } else if ("files" in existing) {
        current = existing.files;
      } else {
        throw new Error(`ASAR path collision between file and directory at "${seg}"`);
      }
    }

    const leaf = segments[segments.length - 1]!;
    if (Object.hasOwn(current, leaf)) {
      throw new Error(`Duplicate ASAR entry path at "${rawKey}"`);
    }
    current[leaf] = {
      size: buf.length,
      offset: String(offset),
    };
    chunks.push(buf);
    offset += buf.length;
  }

  const headerJson = JSON.stringify({ files: rootFiles });
  const jsonBuf = Buffer.from(headerJson, "utf8");
  const alignedLen = (jsonBuf.length + 3) & ~3;
  if (alignedLen > MAX_ASAR_HEADER_BYTES) {
    throw new Error(`ASAR header exceeds 1 MiB limit (${alignedLen} bytes)`);
  }

  const headerBuf = Buffer.alloc(ASAR_PREFIX_BYTES + alignedLen);
  headerBuf.writeUInt32LE(4, 0);
  headerBuf.writeUInt32LE(8 + alignedLen, 4);
  headerBuf.writeUInt32LE(4 + alignedLen, 8);
  headerBuf.writeUInt32LE(jsonBuf.length, 12);
  jsonBuf.copy(headerBuf, ASAR_PREFIX_BYTES);

  return Buffer.concat([headerBuf, ...chunks]);
}

/**
 * Safely inspects an ASAR v1 file read-only without throwing on missing,
 * truncated, corrupt, or unreadable inputs.
 */
export function inspectMiniAsar(asarPath: string): MiniAsarInspectResult {
  const target = asarPath?.trim();
  if (!target) {
    return {
      exists: false,
      valid: false,
      isY7ntManaged: false,
      error: "Empty ASAR path",
    };
  }

  const rawFs = getRawFs();
  let fd: number | undefined;
  try {
    try {
      fd = rawFs.openSync(target, "r");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        return { exists: false, valid: false, isY7ntManaged: false };
      }
      return {
        exists: true,
        valid: false,
        isY7ntManaged: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    const stat = rawFs.fstatSync(fd);
    if (!stat.isFile()) {
      return {
        exists: true,
        valid: false,
        isY7ntManaged: false,
        error: "Target path is not a regular file",
      };
    }
    if (stat.size < ASAR_PREFIX_BYTES) {
      return {
        exists: true,
        valid: false,
        isY7ntManaged: false,
        error: `ASAR file is too small (${stat.size} bytes)`,
      };
    }

    const prefix = Buffer.alloc(ASAR_PREFIX_BYTES);
    if (readExactSync(rawFs, fd, prefix, ASAR_PREFIX_BYTES, 0) !== ASAR_PREFIX_BYTES) {
      return {
        exists: true,
        valid: false,
        isY7ntManaged: false,
        error: "Failed to read 16-byte ASAR Pickle prefix",
      };
    }

    const sizePicklePayload = prefix.readUInt32LE(0);
    const headerPickleSize = prefix.readUInt32LE(4);
    const headerPicklePayload = prefix.readUInt32LE(8);
    const jsonLen = prefix.readUInt32LE(12);

    if (sizePicklePayload !== 4) {
      return {
        exists: true,
        valid: false,
        isY7ntManaged: false,
        error: `Invalid ASAR size Pickle payload length (${sizePicklePayload})`,
      };
    }
    if (jsonLen === 0 || jsonLen > MAX_ASAR_HEADER_BYTES) {
      return {
        exists: true,
        valid: false,
        isY7ntManaged: false,
        error: "Invalid ASAR header JSON length (empty or exceeds 1 MiB cap)",
      };
    }

    const alignedLen = (jsonLen + 3) & ~3;
    if (
      alignedLen > MAX_ASAR_HEADER_BYTES ||
      headerPickleSize !== 8 + alignedLen ||
      headerPicklePayload !== 4 + alignedLen
    ) {
      return {
        exists: true,
        valid: false,
        isY7ntManaged: false,
        error: "Invalid ASAR header alignment or length exceeds 1 MiB cap",
      };
    }

    const dataStart = ASAR_PREFIX_BYTES + alignedLen;
    if (dataStart > stat.size) {
      return {
        exists: true,
        valid: false,
        isY7ntManaged: false,
        error: `Truncated ASAR header (expected ${dataStart} bytes, got ${stat.size})`,
      };
    }

    const headerPayload = Buffer.alloc(alignedLen);
    if (readExactSync(rawFs, fd, headerPayload, alignedLen, ASAR_PREFIX_BYTES) !== alignedLen) {
      return {
        exists: true,
        valid: false,
        isY7ntManaged: false,
        error: "Failed to read ASAR header JSON",
      };
    }

    let parsedHeader: unknown;
    try {
      parsedHeader = JSON.parse(headerPayload.subarray(0, jsonLen).toString("utf8"));
    } catch (err) {
      return {
        exists: true,
        valid: false,
        isY7ntManaged: false,
        error: `Malformed ASAR header JSON: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    if (!isPlainObject(parsedHeader) || !isPlainObject(parsedHeader.files)) {
      return {
        exists: true,
        valid: false,
        isY7ntManaged: false,
        error: "ASAR header is missing a valid files object",
      };
    }

    const dataRegionSize = stat.size - dataStart;
    const treeError = validateAsarTree(parsedHeader.files, dataRegionSize);
    if (treeError) {
      return {
        exists: true,
        valid: false,
        isY7ntManaged: false,
        error: treeError,
      };
    }

    const pkgEntry = Object.hasOwn(parsedHeader.files, "package.json")
      ? parsedHeader.files["package.json"]
      : undefined;
    if (!pkgEntry) {
      return { exists: true, valid: true, isY7ntManaged: false };
    }
    if (!isPlainObject(pkgEntry) || Object.hasOwn(pkgEntry, "files") || pkgEntry.unpacked === true) {
      return { exists: true, valid: true, isY7ntManaged: false };
    }

    const pkgSize = pkgEntry.size as number;
    const pkgOffset = Number(pkgEntry.offset as string);
    if (pkgSize > MAX_PACKAGE_JSON_BYTES) {
      return { exists: true, valid: true, isY7ntManaged: false };
    }

    const pkgBuf = Buffer.alloc(pkgSize);
    if (readExactSync(rawFs, fd, pkgBuf, pkgSize, dataStart + pkgOffset) !== pkgSize) {
      return {
        exists: true,
        valid: false,
        isY7ntManaged: false,
        error: "Failed to read package.json from ASAR archive",
      };
    }

    let pkg: unknown;
    try {
      pkg = JSON.parse(stripBom(pkgBuf.toString("utf8")));
    } catch (err) {
      return {
        exists: true,
        valid: false,
        isY7ntManaged: false,
        error: `Invalid package.json in ASAR: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    if (!isPlainObject(pkg)) {
      return {
        exists: true,
        valid: false,
        isY7ntManaged: false,
        error: "ASAR package.json must be a JSON object",
      };
    }

    const qqVersion =
      typeof pkg.version === "string" && pkg.version.trim().length > 0
        ? pkg.version.trim()
        : undefined;
    const isY7ntManaged = pkg.y7ntManaged === true;
    if (!isY7ntManaged) {
      return {
        exists: true,
        valid: true,
        isY7ntManaged: false,
        ...(qqVersion !== undefined ? { qqVersion } : {}),
      };
    }

    const shimMeta = isPlainObject(pkg.y7ntShim) ? pkg.y7ntShim : undefined;
    const schemaVersion =
      shimMeta && typeof shimMeta.schemaVersion === "number" && Number.isFinite(shimMeta.schemaVersion)
        ? shimMeta.schemaVersion
        : undefined;
    const entryPath =
      shimMeta && typeof shimMeta.entryPath === "string" ? shimMeta.entryPath : undefined;
    const profilePath =
      shimMeta && typeof shimMeta.profilePath === "string" ? shimMeta.profilePath : undefined;

    return {
      exists: true,
      valid: true,
      isY7ntManaged: true,
      ...(schemaVersion !== undefined ? { schemaVersion } : {}),
      ...(entryPath !== undefined ? { entryPath } : {}),
      ...(profilePath !== undefined ? { profilePath } : {}),
      ...(qqVersion !== undefined ? { qqVersion } : {}),
    };
  } catch (err) {
    return {
      exists: true,
      valid: false,
      isY7ntManaged: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (fd !== undefined) {
      try {
        rawFs.closeSync(fd);
      } catch {
        // Ignore close error
      }
    }
  }
}

/**
 * Generates the virtual `package.json` and `index.js` files for a Y7NT-managed
 * signature-safe `resources/app.asar` shim.
 */
export function buildAppAsarShimFiles(
  options: Omit<AppAsarShimOptions, "force">,
): { files: Record<string, string>; qqVersion?: string } {
  const entryPath = options.entryPath;
  if (typeof entryPath !== "string" || entryPath.trim().length === 0) {
    throw new Error("buildAppAsarShimFiles requires a non-empty entryPath");
  }
  const profilePath = normalizeOptionalString(options.profilePath);

  const rawFs = getRawFs();
  let srcPkg: Record<string, unknown> = {};
  if (options.versionAppDir) {
    try {
      const fd = rawFs.openSync(join(options.versionAppDir, "package.json"), "r");
      try {
        const info = rawFs.fstatSync(fd);
        if (info.isFile() && info.size <= MAX_PACKAGE_JSON_BYTES) {
          const buf = Buffer.alloc(info.size);
          readExactSync(rawFs, fd, buf, info.size, 0);
          const parsed = JSON.parse(stripBom(buf.toString("utf8"))) as unknown;
          if (isPlainObject(parsed)) {
            srcPkg = parsed;
          }
        }
      } finally {
        try {
          rawFs.closeSync(fd);
        } catch {
          // Ignore close error
        }
      }
    } catch {
      // Missing or unreadable host package.json: build minimal valid shim manifest
    }
  }

  const shimPkg: Record<string, unknown> = {};
  for (const field of SAFE_PACKAGE_METADATA_FIELDS) {
    if (Object.hasOwn(srcPkg, field) && srcPkg[field] !== undefined) {
      shimPkg[field] = srcPkg[field];
    }
  }

  const qqVersion =
    typeof shimPkg.version === "string" && shimPkg.version.trim().length > 0
      ? shimPkg.version.trim()
      : undefined;

  const y7ntShim: Record<string, unknown> = {
    schemaVersion: ASAR_SHIM_SCHEMA_VERSION,
    entryPath,
  };
  if (profilePath !== undefined) {
    y7ntShim.profilePath = profilePath;
  }

  shimPkg.main = "index.js";
  shimPkg.y7ntManaged = true;
  shimPkg.y7ntShim = y7ntShim;

  const lines: string[] = [
    ASAR_SHIM_MARKER,
    '"use strict";',
    "try {",
    '  const electron = require("electron");',
    "  if (",
    "    electron &&",
    "    electron.app &&",
    '    typeof electron.app.setAppPath === "function" &&',
    '    typeof process.resourcesPath === "string" &&',
    "    process.resourcesPath.length > 0",
    "  ) {",
    '    electron.app.setAppPath(require("node:path").join(process.resourcesPath, "app"));',
    "  }",
    "} catch {",
    "  // Ignore in non-Electron contexts",
    "}",
  ];
  if (profilePath !== undefined) {
    lines.push(
      `if (!process.env.Y7NT_PROFILE) process.env.Y7NT_PROFILE = ${JSON.stringify(profilePath)};`,
    );
  }
  lines.push('process.env.Y7NT_BOOTSTRAP_MODE = "app-asar";');
  lines.push(`process.env.Y7NT_ENTRY_PATH = ${JSON.stringify(entryPath)};`);
  lines.push(`require(${JSON.stringify(entryPath)});`);

  return {
    files: {
      "package.json": `${JSON.stringify(shimPkg, null, 2)}\n`,
      "index.js": `${lines.join("\n")}\n`,
    },
    ...(qqVersion !== undefined ? { qqVersion } : {}),
  };
}

/**
 * Atomically writes or updates a Y7NT-managed `resources/app.asar` shim.
 * Refuses to overwrite an existing non-Y7NT `app.asar` unless `force: true`.
 */
export function writeAppAsarShimAtomic(
  versionResourcesDir: string,
  options: AppAsarShimOptions,
): WriteAppAsarShimResult {
  const asarPath = join(versionResourcesDir, "app.asar");
  const entryPath = options.entryPath;
  const profilePath = normalizeOptionalString(options.profilePath);

  const existing = inspectMiniAsar(asarPath);
  if (existing.exists && !existing.isY7ntManaged && !options.force) {
    const err = new Error(
      `Refusing to overwrite non-Y7NT app.asar at "${asarPath}". Pass force: true to override.`,
    ) as NodeJS.ErrnoException;
    err.code = "ERR_NON_Y7NT_ASAR";
    throw err;
  }

  const { files, qqVersion } = buildAppAsarShimFiles({
    versionAppDir: options.versionAppDir,
    entryPath,
    profilePath,
  });

  const rawFs = getRawFs();
  if (
    existing.exists &&
    existing.valid &&
    existing.isY7ntManaged &&
    existing.schemaVersion === ASAR_SHIM_SCHEMA_VERSION &&
    existing.entryPath === entryPath &&
    existing.profilePath === profilePath &&
    existing.qqVersion === qqVersion
  ) {
    let bytes = 0;
    try {
      bytes = rawFs.statSync(asarPath).size;
    } catch {
      bytes = packMiniAsar(files).length;
    }
    return {
      action: "unchanged",
      asarPath,
      ...(qqVersion !== undefined ? { qqVersion } : {}),
      entryPath,
      ...(profilePath !== undefined ? { profilePath } : {}),
      bytes,
    };
  }

  const action: "created" | "updated" = existing.exists ? "updated" : "created";
  const packed = packMiniAsar(files);
  rawFs.mkdirSync(versionResourcesDir, { recursive: true });
  const tmpPath = join(
    versionResourcesDir,
    `.app.asar.y7nt-tmp-${process.pid}-${randomBytes(6).toString("hex")}`,
  );
  try {
    rawFs.writeFileSync(tmpPath, packed);
    rawFs.renameSync(tmpPath, asarPath);
  } catch (err) {
    try {
      rawFs.unlinkSync(tmpPath);
    } catch {
      // Ignore temp cleanup error
    }
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (existing.exists && (code === "EPERM" || code === "EBUSY")) {
      const origMsg = err instanceof Error ? err.message : String(err);
      const wrapped = new Error(
        `目标 app.asar 正被占用（如 QQ 正在运行），请先完全退出 QQ 后重试：${origMsg}`,
      ) as NodeJS.ErrnoException;
      wrapped.code = code;
      wrapped.cause = err;
      throw wrapped;
    }
    throw err;
  }

  return {
    action,
    asarPath,
    ...(qqVersion !== undefined ? { qqVersion } : {}),
    entryPath,
    ...(profilePath !== undefined ? { profilePath } : {}),
    bytes: packed.length,
  };
}

/**
 * Safely removes a Y7NT-managed `resources/app.asar` shim.
 * Refuses to delete a non-Y7NT `app.asar` unless `force: true`.
 */
export function removeAppAsarShim(
  versionResourcesDir: string,
  options?: { force?: boolean },
): RemoveAppAsarShimResult {
  const asarPath = join(versionResourcesDir, "app.asar");
  const existing = inspectMiniAsar(asarPath);
  if (!existing.exists) {
    return {
      action: "noop",
      asarPath,
      message: "app.asar does not exist.",
    };
  }
  if (!existing.isY7ntManaged && !options?.force) {
    const err = new Error(
      `Refusing to remove non-Y7NT app.asar at "${asarPath}". Pass force: true to override.`,
    ) as NodeJS.ErrnoException;
    err.code = "ERR_NON_Y7NT_ASAR";
    throw err;
  }
  getRawFs().unlinkSync(asarPath);
  return {
    action: "removed",
    asarPath,
    message: existing.isY7ntManaged
      ? "Removed Y7NT-managed app.asar shim."
      : "Removed app.asar (force: true).",
  };
}

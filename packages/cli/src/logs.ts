/**
 * `y7nt logs`: read-only tail viewer for `logs/y7nt-boot.log`
 * (with fallback to `data/y7nt-boot.log`).
 *
 * Security guarantees:
 * - Strictly read-only (never creates or modifies log files)
 * - Redacts Bearer tokens, JSON `"token":"..."`, query/kv `token=...`, and
 *   `authorization:` headers BEFORE filtering, returning, or printing
 * - Caps `--lines` and tail read window so large logs stay bounded in memory
 */

import { closeSync, existsSync, openSync, readSync, fstatSync } from "node:fs";
import { resolveProfile } from "@y7nt/core/boot";
import { resolveProfileLogFile } from "./paths";

export type BootLogLevel = "INFO" | "WARN" | "ERROR";

export const Y7NT_BOOT_LOG_FILENAME = "y7nt-boot.log";
export const DEFAULT_LOG_LINES = 50;
export const MAX_LOG_LINES = 1000;
const MAX_TAIL_BYTES = 2 * 1024 * 1024; // 2 MiB bounded tail read

const VALID_LEVELS: ReadonlySet<BootLogLevel> = new Set<BootLogLevel>([
  "INFO",
  "WARN",
  "ERROR",
]);

// Supports both `[2026-12-31T09:29:12.057Z] [INFO] msg` and `2026-12-31T09:29:12.057Z [INFO] msg`
const STRUCTURED_LOG_RE =
  /^(?:\[([^\]]+)\]|(\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?))\s+\[(INFO|WARN|ERROR|DEBUG)\]\s*(.*)$/;

// Linear-time redaction patterns (order matters: Bearer/Authorization before generic kv)
const BEARER_RE = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi;
const AUTH_HEADER_RE = /\b(authorization\s*[:=]\s*)(?:(?:Bearer|Basic)\s+)?[^\s,;}"']+/gi;
const JSON_SECRET_RE =
  /("(?:router_?token|access_?token|auth_?token|token|secret|password|authorization)"\s*:\s*)"[^"]*"/gi;
const KV_SECRET_RE =
  /((?:^|[\s?&;,])(?:router_?token|access_?token|auth_?token|token|secret|password)\s*=\s*)[^\s&;,"']+/gi;

export interface ParsedLogEntry {
  timestamp: string | null;
  level: string | null;
  message: string;
  raw: string;
}

export interface ReadLogsOptions {
  profile?: string;
  env?: Readonly<Record<string, string | undefined>>;
  lines?: number;
  level?: string;
}

export interface ReadLogsResult {
  profile: string;
  path: string;
  sourceLocation: "logs" | "data" | "none";
  found: boolean;
  truncated: boolean;
  levelFilter: BootLogLevel | null;
  limit: number;
  totalMatched: number;
  entries: ParsedLogEntry[];
}

export function redactLogLine(line: string): string {
  return line
    .replace(AUTH_HEADER_RE, "$1[REDACTED]")
    .replace(BEARER_RE, "$1 [REDACTED]")
    .replace(JSON_SECRET_RE, '$1"[REDACTED]"')
    .replace(KV_SECRET_RE, "$1[REDACTED]");
}

export function parseLogLevelFilter(raw: string | undefined): BootLogLevel | null {
  if (!raw) return null;
  const upper = raw.trim().toUpperCase();
  if (!VALID_LEVELS.has(upper as BootLogLevel)) {
    throw new Error(`Invalid log level "${raw}". Expected INFO, WARN, or ERROR.`);
  }
  return upper as BootLogLevel;
}

export function parseLogLineLimit(raw: unknown): number {
  if (raw === undefined || raw === null || raw === "") return DEFAULT_LOG_LINES;
  const num = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num) || !Number.isInteger(num) || num <= 0) {
    throw new Error(`Invalid --lines value "${String(raw)}" (expected positive integer).`);
  }
  return Math.min(num, MAX_LOG_LINES);
}

export function parseLogLine(rawLine: string): ParsedLogEntry {
  const safeRaw = redactLogLine(rawLine);
  const m = STRUCTURED_LOG_RE.exec(safeRaw);
  if (!m) {
    return {
      timestamp: null,
      level: null,
      message: safeRaw,
      raw: safeRaw,
    };
  }
  const timestamp = m[1] ?? m[2] ?? null;
  const level = m[3] ?? null;
  const message = m[4] ?? "";
  return {
    timestamp,
    level,
    message,
    raw: safeRaw,
  };
}

function readTailText(filePath: string): { text: string; truncated: boolean } {
  const fd = openSync(filePath, "r");
  try {
    const size = fstatSync(fd).size;
    if (size === 0) return { text: "", truncated: false };
    const truncated = size > MAX_TAIL_BYTES;
    const readLen = truncated ? MAX_TAIL_BYTES : size;
    const startOffset = size - readLen;
    const buf = Buffer.allocUnsafe(readLen);
    let bytesRead = 0;
    while (bytesRead < readLen) {
      const n = readSync(fd, buf, bytesRead, readLen - bytesRead, startOffset + bytesRead);
      if (n <= 0) break;
      bytesRead += n;
    }
    let text = buf.subarray(0, bytesRead).toString("utf8");
    if (truncated) {
      const firstNewline = text.indexOf("\n");
      if (firstNewline >= 0) {
        text = text.slice(firstNewline + 1);
      }
    }
    return { text, truncated };
  } finally {
    closeSync(fd);
  }
}

export function readBootLogs(options: ReadLogsOptions = {}): ReadLogsResult {
  const profile = resolveProfile({
    env: options.env ?? process.env,
    overrideRoot: options.profile,
  });
  const limit = parseLogLineLimit(options.lines);
  const levelFilter = parseLogLevelFilter(options.level);
  const resolved = resolveProfileLogFile(profile, Y7NT_BOOT_LOG_FILENAME);
  const sourceLocation: "logs" | "data" | "none" =
    resolved.source === "logs" || resolved.source === "data" ? resolved.source : "none";

  if (!existsSync(resolved.path)) {
    return {
      profile: profile.root,
      path: resolved.path,
      sourceLocation: "none",
      found: false,
      truncated: false,
      levelFilter,
      limit,
      totalMatched: 0,
      entries: [],
    };
  }

  const { text, truncated } = readTailText(resolved.path);
  const rawLines = text.split(/\r?\n/);
  // Drop trailing empty element from final newline
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
  }

  const parsed: ParsedLogEntry[] = [];
  for (const line of rawLines) {
    const entry = parseLogLine(line);
    if (levelFilter && entry.level !== levelFilter) {
      continue;
    }
    parsed.push(entry);
  }

  const totalMatched = parsed.length;
  const entries = totalMatched > limit ? parsed.slice(totalMatched - limit) : parsed;

  return {
    profile: profile.root,
    path: resolved.path,
    sourceLocation,
    found: true,
    truncated,
    levelFilter,
    limit,
    totalMatched,
    entries,
  };
}

export function formatLogsReport(result: ReadLogsResult): string {
  if (!result.found) {
    return `No boot log found at ${result.path}`;
  }
  const header = [
    `Y7NT Boot Log (${result.path}${result.sourceLocation === "data" ? ", legacy data/ fallback" : ""})`,
    `Showing ${result.entries.length} of ${result.totalMatched} matching line(s)` +
      (result.levelFilter ? ` [level=${result.levelFilter}]` : "") +
      (result.truncated ? " (tail window)" : ""),
    "---",
  ];
  if (result.entries.length === 0) {
    return [...header, "(no matching log lines)"].join("\n");
  }
  const body = result.entries.map((e) => {
    if (e.timestamp && e.level) {
      return `[${e.timestamp}] [${e.level}] ${e.message}`;
    }
    return e.raw;
  });
  return [...header, ...body].join("\n");
}

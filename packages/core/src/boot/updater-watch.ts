/**
 * Layer 0 read-only updater watcher for QQNT `versions/config.json`.
 *
 * Parses `curVersion`, `prevVersion`, and `readyVersion` (plus optional metadata)
 * and emits structured version-change notices without modifying any host files.
 */

import { readFileSync } from "node:fs";

export interface VersionsConfigSnapshot {
  baseVersion?: string;
  curVersion: string;
  prevVersion?: string;
  readyVersion?: string;
  readyInstaller?: string;
  buildId?: string;
  onErrorVersions?: string[];
  unzipRetryCount?: number;
}

export type VersionChangeKind =
  | "cur-version-changed"
  | "update-staged"
  | "update-cleared"
  | "rollback-detected"
  | "error-version-added";

export interface VersionChangeNotice {
  kind: VersionChangeKind;
  severity: "info" | "warn";
  message: string;
  from?: string;
  to?: string;
  timestamp: number;
}

export interface VersionWatchReport {
  currentVersion: string;
  previousVersion?: string;
  readyVersion?: string;
  changed: boolean;
  updateStaged: boolean;
  notices: VersionChangeNotice[];
}

export function parseVersionsConfig(rawJson: string): VersionsConfigSnapshot {
  const sanitized = rawJson.charCodeAt(0) === 0xfeff ? rawJson.slice(1) : rawJson;
  let parsed: unknown;
  try {
    parsed = JSON.parse(sanitized);
  } catch (err) {
    throw new Error(
      `Invalid versions/config.json: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("versions/config.json must be a JSON object");
  }
  const obj = parsed as Record<string, unknown>;
  const curVersion = typeof obj.curVersion === "string" ? obj.curVersion.trim() : "";
  if (!curVersion) {
    throw new Error("versions/config.json is missing a valid string curVersion");
  }

  const snapshot: VersionsConfigSnapshot = { curVersion };
  if (typeof obj.baseVersion === "string" && obj.baseVersion.trim()) {
    snapshot.baseVersion = obj.baseVersion.trim();
  }
  if (typeof obj.prevVersion === "string" && obj.prevVersion.trim()) {
    snapshot.prevVersion = obj.prevVersion.trim();
  }
  if (typeof obj.readyVersion === "string" && obj.readyVersion.trim()) {
    snapshot.readyVersion = obj.readyVersion.trim();
  }
  if (typeof obj.readyInstaller === "string" && obj.readyInstaller.trim()) {
    snapshot.readyInstaller = obj.readyInstaller.trim();
  }
  if (typeof obj.buildId === "string" && obj.buildId.trim()) {
    snapshot.buildId = obj.buildId.trim();
  }
  if (Array.isArray(obj.onErrorVersions)) {
    snapshot.onErrorVersions = obj.onErrorVersions
      .filter((v): v is string => typeof v === "string")
      .map((v) => v.trim())
      .filter((v) => v.length > 0);
  }
  if (typeof obj.unzipRetryCount === "number" && Number.isFinite(obj.unzipRetryCount)) {
    snapshot.unzipRetryCount = obj.unzipRetryCount;
  }
  return snapshot;
}

export function readVersionsConfig(filePath: string): VersionsConfigSnapshot | undefined {
  const target = filePath?.trim();
  if (!target) return undefined;
  let content: string;
  try {
    content = readFileSync(target, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return undefined;
    }
    throw err;
  }
  return parseVersionsConfig(content);
}

export function compareVersionsConfig(
  previous: VersionsConfigSnapshot | undefined,
  current: VersionsConfigSnapshot,
  now: number = Date.now(),
): VersionWatchReport {
  const notices: VersionChangeNotice[] = [];

  if (previous) {
    if (previous.curVersion !== current.curVersion) {
      notices.push({
        kind: "cur-version-changed",
        severity: "warn",
        message: `QQNT active version changed from ${previous.curVersion} to ${current.curVersion}; re-verify host bootstrap entry.`,
        from: previous.curVersion,
        to: current.curVersion,
        timestamp: now,
      });

      if (previous.prevVersion && current.curVersion === previous.prevVersion) {
        notices.push({
          kind: "rollback-detected",
          severity: "warn",
          message: `QQNT appears to have rolled back from ${previous.curVersion} to ${current.curVersion}.`,
          from: previous.curVersion,
          to: current.curVersion,
          timestamp: now,
        });
      }
    }

    if (previous.readyVersion !== current.readyVersion) {
      if (current.readyVersion) {
        notices.push({
          kind: "update-staged",
          severity: "info",
          message: `Staged QQNT update detected: ${current.readyVersion} (current: ${current.curVersion}).`,
          from: previous.readyVersion,
          to: current.readyVersion,
          timestamp: now,
        });
      } else if (previous.readyVersion) {
        notices.push({
          kind: "update-cleared",
          severity: "info",
          message: `Previously staged QQNT update ${previous.readyVersion} was cleared.`,
          from: previous.readyVersion,
          timestamp: now,
        });
      }
    }

    const prevErrors = new Set(previous.onErrorVersions ?? []);
    for (const ver of current.onErrorVersions ?? []) {
      if (!prevErrors.has(ver)) {
        notices.push({
          kind: "error-version-added",
          severity: "warn",
          message: `Version ${ver} was added to onErrorVersions.`,
          to: ver,
          timestamp: now,
        });
      }
    }
  } else {
    if (current.prevVersion && current.prevVersion !== current.curVersion) {
      notices.push({
        kind: "cur-version-changed",
        severity: "info",
        message: `Active QQNT version is ${current.curVersion} (previous: ${current.prevVersion}).`,
        from: current.prevVersion,
        to: current.curVersion,
        timestamp: now,
      });
    }
    if (current.readyVersion) {
      notices.push({
        kind: "update-staged",
        severity: "info",
        message: `Staged QQNT update detected: ${current.readyVersion} (current: ${current.curVersion}).`,
        to: current.readyVersion,
        timestamp: now,
      });
    }
  }

  const changed =
    previous !== undefined &&
    notices.some(
      (n) => n.kind === "cur-version-changed" || n.kind === "rollback-detected",
    );

  return {
    currentVersion: current.curVersion,
    previousVersion: current.prevVersion ?? previous?.curVersion,
    readyVersion: current.readyVersion,
    changed,
    updateStaged: Boolean(current.readyVersion),
    notices,
  };
}

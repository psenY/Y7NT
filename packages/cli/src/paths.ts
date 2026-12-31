/**
 * Profile file path resolution helpers for `@y7nt/cli`.
 *
 * Live QQ profiles store Y7NT configuration & runtime metadata in
 * `<profile>/configs/` and boot logs in `<profile>/logs/`. Older test fixtures
 * and legacy layouts may place them under `<profile>/data/`.
 *
 * All helpers prefer the canonical live path first and fall back to
 * `<profile>/data/` when the canonical file does not exist and the fallback does.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ResolvedProfile } from "@y7nt/core/boot";

export interface ResolvedProfileFile {
  /** Path to read from (canonical if present, else data/ fallback if present, else canonical). */
  path: string;
  /** Canonical destination path under `configs/` or `logs/`. */
  canonicalPath: string;
  /** Legacy fallback path under `data/`. */
  fallbackPath: string;
  /** Which location matched on disk (or `"none"` if neither exists yet). */
  source: "configs" | "logs" | "data" | "none";
}

function resolveWithDataFallback(
  primaryDir: string,
  primaryLabel: "configs" | "logs",
  dataDir: string,
  filename: string,
): ResolvedProfileFile {
  const canonicalPath = join(primaryDir, filename);
  const fallbackPath = join(dataDir, filename);
  if (existsSync(canonicalPath)) {
    return {
      path: canonicalPath,
      canonicalPath,
      fallbackPath,
      source: primaryLabel,
    };
  }
  if (existsSync(fallbackPath)) {
    return {
      path: fallbackPath,
      canonicalPath,
      fallbackPath,
      source: "data",
    };
  }
  return {
    path: canonicalPath,
    canonicalPath,
    fallbackPath,
    source: "none",
  };
}

/**
 * Resolve a config/state file (e.g. `y7nt-config.json`, `y7nt-runtime.json`),
 * preferring `<profile>/configs/` with fallback to `<profile>/data/`.
 */
export function resolveProfileConfigFile(
  profile: Pick<ResolvedProfile, "configs" | "data">,
  filename: string,
): ResolvedProfileFile {
  return resolveWithDataFallback(profile.configs, "configs", profile.data, filename);
}

/**
 * Resolve a log file (e.g. `y7nt-boot.log`), preferring `<profile>/logs/`
 * with fallback to `<profile>/data/`.
 */
export function resolveProfileLogFile(
  profile: Pick<ResolvedProfile, "logs" | "data">,
  filename: string,
): ResolvedProfileFile {
  return resolveWithDataFallback(profile.logs, "logs", profile.data, filename);
}

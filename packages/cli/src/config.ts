/**
 * `y7nt config list|get|set|reset`: safe management of `configs/y7nt-config.json`.
 *
 * Guarantees:
 * - Strict key allowlist (`securityProfile`, `perfBoost`, `autoThrottleSlowPlugins`, `rendererCssBoost`, `autoMigrateOnUpdate`)
 * - Strict value type validation (rejects unknown keys & invalid literals)
 * - Prefers `<profile>/configs/y7nt-config.json` with read fallback to `<profile>/data/y7nt-config.json`
 * - Atomic temp-file + rename writes to `<profile>/configs/y7nt-config.json`
 * - Explicit warning when setting `securityProfile` to `"bot"` (never silently flips from `"safe"`)
 * - Read-only `list`/`get` (never creates directories or files)
 */

import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { resolveProfile } from "@y7nt/core/boot";
import { resolveProfileConfigFile } from "./paths";

export type Y7NTConfigKey =
  | "securityProfile"
  | "perfBoost"
  | "autoThrottleSlowPlugins"
  | "rendererCssBoost"
  | "autoMigrateOnUpdate";

export interface Y7NTConfigValues {
  securityProfile: "safe" | "bot";
  perfBoost: boolean;
  autoThrottleSlowPlugins: boolean;
  rendererCssBoost: boolean;
  autoMigrateOnUpdate: boolean;
}

export const Y7NT_CONFIG_FILENAME = "y7nt-config.json";

export const Y7NT_CONFIG_DEFAULTS: Readonly<Y7NTConfigValues> = Object.freeze({
  securityProfile: "safe",
  perfBoost: true,
  autoThrottleSlowPlugins: true,
  rendererCssBoost: false,
  autoMigrateOnUpdate: true,
});

export const Y7NT_CONFIG_KEYS: readonly Y7NTConfigKey[] = Object.freeze([
  "securityProfile",
  "perfBoost",
  "autoThrottleSlowPlugins",
  "rendererCssBoost",
  "autoMigrateOnUpdate",
]);

const CONFIG_KEY_SET: ReadonlySet<string> = new Set<string>(Y7NT_CONFIG_KEYS);

const BOT_PROFILE_WARNING =
  'WARNING: Setting securityProfile to "bot" enables native wrapper.node hooks and a local Bearer-authenticated HTTP/WS router port. Use "safe" on daily GUI profiles for lowest risk.';

export interface ConfigEntryInfo<K extends Y7NTConfigKey = Y7NTConfigKey> {
  key: K;
  value: Y7NTConfigValues[K];
  defaultValue: Y7NTConfigValues[K];
  source: "file" | "default";
}

export interface ConfigListResult {
  profile: string;
  configPath: string;
  canonicalPath: string;
  sourceLocation: "configs" | "data" | "none";
  values: Y7NTConfigValues;
  entries: ConfigEntryInfo[];
}

export interface ConfigGetResult<K extends Y7NTConfigKey = Y7NTConfigKey> {
  profile: string;
  configPath: string;
  sourceLocation: "configs" | "data" | "none";
  key: K;
  value: Y7NTConfigValues[K];
  defaultValue: Y7NTConfigValues[K];
  source: "file" | "default";
}

export interface ConfigSetResult<K extends Y7NTConfigKey = Y7NTConfigKey> {
  ok: true;
  profile: string;
  configPath: string;
  migratedFrom?: string;
  key: K;
  previousValue: Y7NTConfigValues[K];
  value: Y7NTConfigValues[K];
  changed: boolean;
  warnings: string[];
}

export interface ConfigResetResult {
  ok: true;
  profile: string;
  configPath: string;
  resetKeys: Y7NTConfigKey[];
  values: Y7NTConfigValues;
}

export function isAllowedConfigKey(key: string): key is Y7NTConfigKey {
  return CONFIG_KEY_SET.has(key);
}

function assertConfigKey(rawKey: string): Y7NTConfigKey {
  const key = String(rawKey ?? "").trim();
  if (!isAllowedConfigKey(key)) {
    throw new Error(
      `Unknown config key "${rawKey}". Allowed keys: ${Y7NT_CONFIG_KEYS.join(", ")}.`,
    );
  }
  return key;
}

function parseStrictBoolean(raw: unknown, key: string): boolean {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    const lower = raw.trim().toLowerCase();
    if (lower === "true") return true;
    if (lower === "false") return false;
  }
  throw new Error(
    `Invalid value "${String(raw)}" for "${key}" (expected boolean: true or false).`,
  );
}

function parseStrictSecurityProfile(raw: unknown): "safe" | "bot" {
  if (typeof raw === "string") {
    const lower = raw.trim().toLowerCase();
    if (lower === "safe" || lower === "bot") return lower;
  }
  throw new Error(
    `Invalid value "${String(raw)}" for "securityProfile" (expected "safe" or "bot").`,
  );
}

export function validateConfigValue<K extends Y7NTConfigKey>(
  key: K,
  raw: unknown,
): Y7NTConfigValues[K] {
  if (key === "securityProfile") {
    return parseStrictSecurityProfile(raw) as Y7NTConfigValues[K];
  }
  return parseStrictBoolean(raw, key) as Y7NTConfigValues[K];
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(
    dir,
    `.${basename(filePath)}.y7nt-tmp-${process.pid}-${randomBytes(4).toString("hex")}`,
  );
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  try {
    renameSync(tmpPath, filePath);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

function readRawConfigObject(filePath: string): Partial<Y7NTConfigValues> {
  if (!existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const src = parsed as Record<string, unknown>;
    const clean: Partial<Y7NTConfigValues> = {};
    if (src.securityProfile === "safe" || src.securityProfile === "bot") {
      clean.securityProfile = src.securityProfile;
    }
    if (typeof src.perfBoost === "boolean") clean.perfBoost = src.perfBoost;
    if (typeof src.autoThrottleSlowPlugins === "boolean") {
      clean.autoThrottleSlowPlugins = src.autoThrottleSlowPlugins;
    }
    if (typeof src.rendererCssBoost === "boolean") {
      clean.rendererCssBoost = src.rendererCssBoost;
    }
    if (typeof src.autoMigrateOnUpdate === "boolean") {
      clean.autoMigrateOnUpdate = src.autoMigrateOnUpdate;
    }
    return clean;
  } catch {
    return {};
  }
}

function buildEffectiveConfig(raw: Partial<Y7NTConfigValues>): {
  values: Y7NTConfigValues;
  entries: ConfigEntryInfo[];
} {
  const values: Y7NTConfigValues = {
    securityProfile: raw.securityProfile ?? Y7NT_CONFIG_DEFAULTS.securityProfile,
    perfBoost: raw.perfBoost ?? Y7NT_CONFIG_DEFAULTS.perfBoost,
    autoThrottleSlowPlugins:
      raw.autoThrottleSlowPlugins ?? Y7NT_CONFIG_DEFAULTS.autoThrottleSlowPlugins,
    rendererCssBoost: raw.rendererCssBoost ?? Y7NT_CONFIG_DEFAULTS.rendererCssBoost,
    autoMigrateOnUpdate:
      raw.autoMigrateOnUpdate ?? Y7NT_CONFIG_DEFAULTS.autoMigrateOnUpdate,
  };
  const entries: ConfigEntryInfo[] = Y7NT_CONFIG_KEYS.map((key) => ({
    key,
    value: values[key],
    defaultValue: Y7NT_CONFIG_DEFAULTS[key],
    source: Object.prototype.hasOwnProperty.call(raw, key) ? "file" : "default",
  }));
  return { values, entries };
}

export function listConfig(options: {
  profile?: string;
  env?: Readonly<Record<string, string | undefined>>;
} = {}): ConfigListResult {
  const profile = resolveProfile({
    env: options.env ?? process.env,
    overrideRoot: options.profile,
  });
  const resolved = resolveProfileConfigFile(profile, Y7NT_CONFIG_FILENAME);
  const raw = resolved.source === "none" ? {} : readRawConfigObject(resolved.path);
  const { values, entries } = buildEffectiveConfig(raw);
  const sourceLocation: "configs" | "data" | "none" =
    resolved.source === "configs" || resolved.source === "data" ? resolved.source : "none";

  return {
    profile: profile.root,
    configPath: resolved.path,
    canonicalPath: resolved.canonicalPath,
    sourceLocation,
    values,
    entries,
  };
}

export function getConfigValue<K extends Y7NTConfigKey = Y7NTConfigKey>(
  rawKey: string,
  options: {
    profile?: string;
    env?: Readonly<Record<string, string | undefined>>;
  } = {},
): ConfigGetResult<K> {
  const key = assertConfigKey(rawKey) as K;
  const list = listConfig(options);
  const entry = list.entries.find((e) => e.key === key)!;
  return {
    profile: list.profile,
    configPath: list.configPath,
    sourceLocation: list.sourceLocation,
    key,
    value: entry.value as Y7NTConfigValues[K],
    defaultValue: entry.defaultValue as Y7NTConfigValues[K],
    source: entry.source,
  };
}

export function setConfigValue<K extends Y7NTConfigKey = Y7NTConfigKey>(
  rawKey: string,
  rawValue: unknown,
  options: {
    profile?: string;
    env?: Readonly<Record<string, string | undefined>>;
  } = {},
): ConfigSetResult<K> {
  const key = assertConfigKey(rawKey) as K;
  const value = validateConfigValue(key, rawValue);
  const profile = resolveProfile({
    env: options.env ?? process.env,
    overrideRoot: options.profile,
  });
  const resolved = resolveProfileConfigFile(profile, Y7NT_CONFIG_FILENAME);
  const existingRaw = resolved.source === "none" ? {} : readRawConfigObject(resolved.path);
  const { values: existingValues } = buildEffectiveConfig(existingRaw);

  const previousValue = existingValues[key] as Y7NTConfigValues[K];
  const nextValues: Y7NTConfigValues = {
    ...existingValues,
    [key]: value,
  };

  atomicWriteJson(resolved.canonicalPath, nextValues);

  const warnings: string[] = [];
  if (key === "securityProfile" && value === "bot") {
    warnings.push(
      previousValue === "safe"
        ? `Switching securityProfile from "safe" to "bot"! ${BOT_PROFILE_WARNING}`
        : BOT_PROFILE_WARNING,
    );
  }

  return {
    ok: true,
    profile: profile.root,
    configPath: resolved.canonicalPath,
    ...(resolved.source === "data" ? { migratedFrom: resolved.fallbackPath } : {}),
    key,
    previousValue,
    value,
    changed: previousValue !== value,
    warnings,
  };
}

export function resetConfig(
  rawKey?: string,
  options: {
    profile?: string;
    env?: Readonly<Record<string, string | undefined>>;
  } = {},
): ConfigResetResult {
  const profile = resolveProfile({
    env: options.env ?? process.env,
    overrideRoot: options.profile,
  });
  const resolved = resolveProfileConfigFile(profile, Y7NT_CONFIG_FILENAME);
  const existingRaw = resolved.source === "none" ? {} : readRawConfigObject(resolved.path);
  const { values: existingValues } = buildEffectiveConfig(existingRaw);

  let nextValues: Y7NTConfigValues;
  let resetKeys: Y7NTConfigKey[];
  if (rawKey !== undefined) {
    const key = assertConfigKey(rawKey);
    resetKeys = [key];
    nextValues = {
      ...existingValues,
      [key]: Y7NT_CONFIG_DEFAULTS[key],
    };
  } else {
    resetKeys = [...Y7NT_CONFIG_KEYS];
    nextValues = { ...Y7NT_CONFIG_DEFAULTS };
  }

  atomicWriteJson(resolved.canonicalPath, nextValues);

  return {
    ok: true,
    profile: profile.root,
    configPath: resolved.canonicalPath,
    resetKeys,
    values: nextValues,
  };
}

export function formatConfigList(result: ConfigListResult): string {
  const lines = [
    "Y7NT Config",
    "===========",
    `Profile : ${result.profile}`,
    `File    : ${result.configPath}${result.sourceLocation === "none" ? " (not created yet; using defaults)" : result.sourceLocation === "data" ? " (legacy data/ fallback)" : ""}`,
    "",
  ];
  for (const entry of result.entries) {
    lines.push(
      `  ${entry.key.padEnd(24)} = ${String(entry.value).padEnd(6)} (${entry.source}, default: ${String(entry.defaultValue)})`,
    );
  }
  return lines.join("\n");
}

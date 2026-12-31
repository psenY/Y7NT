/**
 * Manifest vNext validator, semver range matcher, and Kahn topological
 * dependency resolver for Y7NT plugins.
 *
 * Zero external runtime dependencies (pure TypeScript / Node stdlib).
 */

import { isAbsolute, normalize, relative, resolve } from "node:path";
import type {
  ManifestSchemePrivileges,
  ManifestVNext,
  PluginConfigFieldSchema,
  PluginMode,
  PluginPlatform,
} from "@y7nt/sdk";

// ---------------------------------------------------------------------------
// Semver parsing & range matching
// ---------------------------------------------------------------------------

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: Array<string | number>;
  build?: string;
}

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const SCHEME_RE = /^[a-z][a-z0-9+.-]*$/;

export function parseSemver(input: string): ParsedSemver | undefined {
  const trimmed = input.trim().replace(/^v/i, "");
  const match = SEMVER_RE.exec(trimmed);
  if (!match) return undefined;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const preRaw = match[4];
  const build = match[5];
  const prerelease = preRaw
    ? preRaw.split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : part))
    : [];
  return { major, minor, patch, prerelease, build };
}

function compareIdentifiers(a: string | number, b: string | number): number {
  const aNum = typeof a === "number";
  const bNum = typeof b === "number";
  if (aNum && bNum) return a < b ? -1 : a > b ? 1 : 0;
  if (aNum) return -1;
  if (bNum) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareSemver(a: string | ParsedSemver, b: string | ParsedSemver): number {
  const pa = typeof a === "string" ? parseSemver(a) : a;
  const pb = typeof b === "string" ? parseSemver(b) : b;
  if (!pa || !pb) {
    throw new Error(`Invalid semver comparison: "${String(a)}" vs "${String(b)}"`);
  }
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  const aHasPre = pa.prerelease.length > 0;
  const bHasPre = pb.prerelease.length > 0;
  if (!aHasPre && !bHasPre) return 0;
  if (aHasPre && !bHasPre) return -1;
  if (!aHasPre && bHasPre) return 1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const ai = pa.prerelease[i];
    const bi = pb.prerelease[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    const diff = compareIdentifiers(ai, bi);
    if (diff !== 0) return diff;
  }
  return 0;
}

function parsePartialVersion(raw: string): {
  major: number;
  minor?: number;
  patch?: number;
  prerelease?: Array<string | number>;
} | undefined {
  const cleaned = raw.trim().replace(/^v/i, "");
  if (!cleaned || cleaned === "*" || cleaned.toLowerCase() === "x") {
    return undefined;
  }
  const [coreAndPre] = cleaned.split("+");
  const dashIdx = (coreAndPre ?? "").indexOf("-");
  const core = dashIdx >= 0 ? (coreAndPre ?? "").slice(0, dashIdx) : (coreAndPre ?? "");
  const preRaw = dashIdx >= 0 ? (coreAndPre ?? "").slice(dashIdx + 1) : undefined;
  const parts = core.split(".");
  if (parts.length === 0 || parts.length > 3) return undefined;

  const parsePart = (p: string | undefined): number | "wild" | undefined => {
    if (p === undefined) return undefined;
    if (p === "*" || p.toLowerCase() === "x") return "wild";
    if (!/^\d+$/.test(p)) return undefined;
    return Number(p);
  };

  const p0 = parsePart(parts[0]);
  if (p0 === undefined || p0 === "wild") return undefined;
  const p1 = parts.length >= 2 ? parsePart(parts[1]) : undefined;
  const p2 = parts.length >= 3 ? parsePart(parts[2]) : undefined;
  if (parts.length >= 2 && p1 === undefined) return undefined;
  if (parts.length >= 3 && p2 === undefined) return undefined;

  const prerelease = preRaw
    ? preRaw.split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : part))
    : [];

  return {
    major: p0,
    minor: p1 === "wild" ? undefined : p1,
    patch: p2 === "wild" ? undefined : p2,
    prerelease,
  };
}

function matchesComparator(ver: ParsedSemver, token: string): boolean {
  const t = token.trim();
  if (!t || t === "*" || t.toLowerCase() === "x") return true;

  // Caret range: ^1.2.3, ^0.2.3, ^0.0.3
  if (t.startsWith("^")) {
    const p = parsePartialVersion(t.slice(1));
    if (!p) return false;
    const min: ParsedSemver = {
      major: p.major,
      minor: p.minor ?? 0,
      patch: p.patch ?? 0,
      prerelease: p.prerelease ?? [],
    };
    let upper: ParsedSemver;
    if (p.major > 0) {
      upper = { major: p.major + 1, minor: 0, patch: 0, prerelease: [] };
    } else if (p.minor !== undefined && p.minor > 0) {
      upper = { major: 0, minor: p.minor + 1, patch: 0, prerelease: [] };
    } else if (p.patch !== undefined) {
      upper = { major: 0, minor: 0, patch: p.patch + 1, prerelease: [] };
    } else {
      upper = { major: 1, minor: 0, patch: 0, prerelease: [] };
    }
    return compareSemver(ver, min) >= 0 && compareSemver(ver, upper) < 0;
  }

  // Tilde range: ~1.2.3, ~1.2, ~1
  if (t.startsWith("~")) {
    const p = parsePartialVersion(t.slice(1));
    if (!p) return false;
    const min: ParsedSemver = {
      major: p.major,
      minor: p.minor ?? 0,
      patch: p.patch ?? 0,
      prerelease: p.prerelease ?? [],
    };
    const upper: ParsedSemver =
      p.minor === undefined
        ? { major: p.major + 1, minor: 0, patch: 0, prerelease: [] }
        : { major: p.major, minor: p.minor + 1, patch: 0, prerelease: [] };
    return compareSemver(ver, min) >= 0 && compareSemver(ver, upper) < 0;
  }

  // Operator comparators: >=, <=, >, <, =
  const opMatch = /^(>=|<=|>|<|=)(.+)$/.exec(t);
  if (opMatch) {
    const op = opMatch[1]!;
    const p = parsePartialVersion(opMatch[2]!);
    if (!p) return false;
    const target: ParsedSemver = {
      major: p.major,
      minor: p.minor ?? 0,
      patch: p.patch ?? 0,
      prerelease: p.prerelease ?? [],
    };
    const cmp = compareSemver(ver, target);
    switch (op) {
      case ">=":
        return cmp >= 0;
      case "<=":
        return cmp <= 0;
      case ">":
        return cmp > 0;
      case "<":
        return cmp < 0;
      case "=":
        return cmp === 0;
      default:
        return false;
    }
  }

  // Wildcard partial: 1.x, 1.2.x, 1.*
  if (/^\d+(\.(\d+|\*|x)){0,2}$/i.test(t) && (t.includes("*") || /x/i.test(t) || t.split(".").length < 3)) {
    const p = parsePartialVersion(t);
    if (!p) return false;
    if (ver.major !== p.major) return false;
    if (p.minor !== undefined && ver.minor !== p.minor) return false;
    if (p.patch !== undefined && ver.patch !== p.patch) return false;
    return true;
  }

  // Exact version
  const exact = parseSemver(t);
  if (!exact) return false;
  return compareSemver(ver, exact) === 0;
}

/**
 * Matches a semver string against a range supporting exact, `*`, `^`, `~`,
 * `>=`, `<=`, `>`, `<`, `=`, space-separated AND clauses, and `||` OR clauses.
 */
export function satisfiesSemver(version: string, range: string): boolean {
  const parsed = parseSemver(version);
  if (!parsed) return false;
  const trimmedRange = range.trim();
  if (!trimmedRange || trimmedRange === "*" || trimmedRange.toLowerCase() === "x") {
    return true;
  }
  const orClauses = trimmedRange.split("||").map((c) => c.trim());
  for (const clause of orClauses) {
    if (!clause) continue;
    // Normalize operator spacing like ">= 1.0.0" -> ">=1.0.0"
    const normalized = clause.replace(/(>=|<=|>|<|=|\^|~)\s+/g, "$1");
    const tokens = normalized.split(/\s+/).filter(Boolean);
    if (tokens.length > 0 && tokens.every((tok) => matchesComparator(parsed, tok))) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Manifest vNext Validation
// ---------------------------------------------------------------------------

export interface ManifestValidationError {
  field: string;
  message: string;
}

export interface ManifestValidationOptions {
  hostVersion?: string;
  nodeVersion?: string;
  electronVersion?: string;
  mode?: PluginMode;
  platform?: PluginPlatform;
}

export interface ManifestValidationResult {
  valid: boolean;
  manifest?: ManifestVNext;
  errors: ManifestValidationError[];
  warnings: string[];
}

const VALID_MODES = new Set<string>(["gui", "headless"]);
const VALID_PLATFORMS = new Set<string>(["win32", "linux", "darwin"]);
const VALID_SECURITY_PROFILES = new Set<string>(["safe", "bot"]);
const VALID_CATEGORIES = new Set<string>([
  "store",
  "essentials",
  "privacy",
  "theme",
  "devtools",
  "utility",
  "bot",
]);
const SAFE_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:/;
const VALID_ENTRY_KEYS = new Set<string>(["main", "preload", "renderer"]);
const VALID_PRIVILEGE_KEYS = new Set<keyof ManifestSchemePrivileges>([
  "standard",
  "secure",
  "bypassCSP",
  "allowServiceWorkers",
  "supportFetchAPI",
  "corsEnabled",
  "stream",
  "codeCache",
]);
const VALID_CONFIG_TYPES = new Set<string>([
  "boolean",
  "string",
  "number",
  "integer",
  "enum",
  "array",
  "object",
]);

const UNSAFE_OBJECT_KEYS = new Set<string>(["__proto__", "constructor", "prototype"]);
const MAX_CONFIG_SCHEMA_DEPTH = 16;
const MAX_IPC_CHANNEL_LENGTH = 128;
const UNSAFE_IPC_CHANNEL_CHARS_RE = /[\s\u0000-\u001f\u007f]/;
const FORBIDDEN_PLUGIN_IPC_PREFIXES = [
  "y7nt:settings:",
  "y7nt:market:",
  "y7nt:ll:",
  "y7nt:plugin:",
  "y7nt:vnext:",
] as const;
const VALID_IPC_CHANNEL_BUCKETS = new Set<string>(["invoke", "events"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSafeRelativeEntry(entryPath: string): boolean {
  if (!entryPath || entryPath.includes("\0")) return false;
  if (isAbsolute(entryPath)) return false;
  const fakeRoot = resolve("/__y7nt_plugin_root__");
  const target = resolve(fakeRoot, normalize(entryPath));
  const rel = relative(fakeRoot, target);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function isSafeRelativeIconPath(iconPath: string): boolean {
  if (!iconPath || iconPath.trim().length === 0 || iconPath.length > 256) return false;
  if (iconPath.includes("\0")) return false;
  if (iconPath.startsWith("/") || iconPath.startsWith("\\")) return false;
  if (WINDOWS_DRIVE_RE.test(iconPath)) return false;
  if (isAbsolute(iconPath)) return false;
  const segments = iconPath.split(/[\\/]+/);
  if (segments.some((seg) => seg === "..")) return false;
  const normalized = iconPath.replace(/\\/g, "/");
  const fakeRoot = resolve("/__y7nt_plugin_root__");
  const target = resolve(fakeRoot, normalize(normalized));
  const rel = relative(fakeRoot, target);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function validateConfigField(
  fieldPath: string,
  value: unknown,
  errors: ManifestValidationError[],
  depth = 0,
): void {
  if (depth > MAX_CONFIG_SCHEMA_DEPTH) {
    errors.push({
      field: fieldPath,
      message: `config schema nesting exceeds maximum depth (${MAX_CONFIG_SCHEMA_DEPTH})`,
    });
    return;
  }
  if (!isPlainObject(value)) {
    errors.push({ field: fieldPath, message: "config schema field must be an object" });
    return;
  }
  const type = value.type;
  if (typeof type !== "string" || !VALID_CONFIG_TYPES.has(type)) {
    errors.push({
      field: `${fieldPath}.type`,
      message: `must be one of: ${[...VALID_CONFIG_TYPES].join(", ")}`,
    });
    return;
  }
  if (type === "enum" && (!Array.isArray(value.enum) || value.enum.length === 0)) {
    errors.push({
      field: `${fieldPath}.enum`,
      message: "enum field must declare a non-empty enum array",
    });
  }
  if (typeof value.pattern === "string") {
    try {
      new RegExp(value.pattern);
    } catch {
      errors.push({
        field: `${fieldPath}.pattern`,
        message: `invalid regular expression "${value.pattern}"`,
      });
    }
  }
  if (
    typeof value.minimum === "number" &&
    typeof value.maximum === "number" &&
    value.minimum > value.maximum
  ) {
    errors.push({
      field: fieldPath,
      message: "minimum cannot exceed maximum",
    });
  }
  if (
    typeof value.minLength === "number" &&
    typeof value.maxLength === "number" &&
    value.minLength > value.maxLength
  ) {
    errors.push({
      field: fieldPath,
      message: "minLength cannot exceed maxLength",
    });
  }
  if (value.items !== undefined) {
    validateConfigField(`${fieldPath}.items`, value.items, errors, depth + 1);
  }
  if (value.properties !== undefined) {
    if (!isPlainObject(value.properties)) {
      errors.push({ field: `${fieldPath}.properties`, message: "must be an object" });
    } else {
      for (const [k, v] of Object.entries(value.properties)) {
        if (UNSAFE_OBJECT_KEYS.has(k)) {
          errors.push({
            field: `${fieldPath}.properties.${k}`,
            message: `unsafe property key "${k}" is forbidden`,
          });
          continue;
        }
        validateConfigField(`${fieldPath}.properties.${k}`, v, errors, depth + 1);
      }
    }
  }
}

export function validateManifest(
  raw: unknown,
  options: ManifestValidationOptions = {},
): ManifestValidationResult {
  const errors: ManifestValidationError[] = [];
  const warnings: string[] = [];

  if (!isPlainObject(raw)) {
    return {
      valid: false,
      errors: [{ field: "$", message: "manifest must be a JSON object" }],
      warnings,
    };
  }

  // manifestVersion
  if (raw.manifestVersion !== undefined && raw.manifestVersion !== 2) {
    errors.push({
      field: "manifestVersion",
      message: "manifestVersion must be 2 when specified",
    });
  }

  // id
  if (typeof raw.id !== "string" || !ID_RE.test(raw.id)) {
    errors.push({
      field: "id",
      message: "id must match ^[a-z0-9][a-z0-9._-]{0,127}$",
    });
  }

  // name
  if (typeof raw.name !== "string" || raw.name.trim().length === 0 || raw.name.length > 128) {
    errors.push({
      field: "name",
      message: "name must be a non-empty string up to 128 characters",
    });
  }

  // version
  if (typeof raw.version !== "string" || !parseSemver(raw.version)) {
    errors.push({
      field: "version",
      message: `version "${String(raw.version)}" is not a valid semver string`,
    });
  }

  // engines
  if (!isPlainObject(raw.engines)) {
    errors.push({ field: "engines", message: "engines must be an object requiring y7nt" });
  } else {
    if (typeof raw.engines.y7nt !== "string" || raw.engines.y7nt.trim().length === 0) {
      errors.push({
        field: "engines.y7nt",
        message: "engines.y7nt must be a non-empty semver range string",
      });
    } else if (options.hostVersion && !satisfiesSemver(options.hostVersion, raw.engines.y7nt)) {
      errors.push({
        field: "engines.y7nt",
        message: `host version ${options.hostVersion} does not satisfy ${raw.engines.y7nt}`,
      });
    }

    for (const key of ["node", "electron", "qqnt"] as const) {
      const val = raw.engines[key];
      if (val !== undefined && (typeof val !== "string" || val.trim().length === 0)) {
        errors.push({
          field: `engines.${key}`,
          message: `engines.${key} must be a non-empty string when specified`,
        });
      }
    }

    if (
      typeof raw.engines.node === "string" &&
      options.nodeVersion &&
      !satisfiesSemver(options.nodeVersion, raw.engines.node)
    ) {
      errors.push({
        field: "engines.node",
        message: `Node version ${options.nodeVersion} does not satisfy ${raw.engines.node}`,
      });
    }

    if (
      typeof raw.engines.electron === "string" &&
      options.electronVersion &&
      !satisfiesSemver(options.electronVersion, raw.engines.electron)
    ) {
      errors.push({
        field: "engines.electron",
        message: `Electron version ${options.electronVersion} does not satisfy ${raw.engines.electron}`,
      });
    }
  }

  // mode
  if (!Array.isArray(raw.mode) || raw.mode.length === 0) {
    errors.push({
      field: "mode",
      message: 'mode must be a non-empty array of "gui" | "headless"',
    });
  } else {
    const seen = new Set<string>();
    for (const m of raw.mode) {
      if (typeof m !== "string" || !VALID_MODES.has(m)) {
        errors.push({
          field: "mode",
          message: `invalid mode "${String(m)}" (expected "gui" or "headless")`,
        });
      } else if (seen.has(m)) {
        errors.push({ field: "mode", message: `duplicate mode "${m}"` });
      }
      seen.add(String(m));
    }
    if (options.mode && !seen.has(options.mode)) {
      warnings.push(`Plugin does not declare support for current mode "${options.mode}"`);
    }
  }

  // platforms
  if (!Array.isArray(raw.platforms) || raw.platforms.length === 0) {
    errors.push({
      field: "platforms",
      message: 'platforms must be a non-empty array of "win32" | "linux" | "darwin"',
    });
  } else {
    const seen = new Set<string>();
    for (const p of raw.platforms) {
      if (typeof p !== "string" || !VALID_PLATFORMS.has(p)) {
        errors.push({
          field: "platforms",
          message: `invalid platform "${String(p)}" (expected "win32", "linux", or "darwin")`,
        });
      } else if (seen.has(p)) {
        errors.push({ field: "platforms", message: `duplicate platform "${p}"` });
      }
      seen.add(String(p));
    }
    if (options.platform && !seen.has(options.platform)) {
      warnings.push(`Plugin does not declare support for current platform "${options.platform}"`);
    }
  }

  // entry
  if (!isPlainObject(raw.entry)) {
    errors.push({ field: "entry", message: "entry must be an object with at least one entrypoint" });
  } else {
    const keys = Object.keys(raw.entry);
    if (keys.length === 0) {
      errors.push({ field: "entry", message: "entry must declare at least one of main, preload, renderer" });
    }
    for (const key of keys) {
      if (!VALID_ENTRY_KEYS.has(key)) {
        errors.push({ field: `entry.${key}`, message: `unknown entry key "${key}"` });
        continue;
      }
      const val = raw.entry[key];
      if (typeof val !== "string" || !isSafeRelativeEntry(val)) {
        errors.push({
          field: `entry.${key}`,
          message: `entry.${key} must be a safe relative path inside the plugin directory`,
        });
      }
    }
  }

  // schemes (optional)
  if (raw.schemes !== undefined) {
    if (!Array.isArray(raw.schemes)) {
      errors.push({ field: "schemes", message: "schemes must be an array" });
    } else {
      raw.schemes.forEach((s, idx) => {
        if (!isPlainObject(s)) {
          errors.push({ field: `schemes[${idx}]`, message: "scheme entry must be an object" });
          return;
        }
        if (typeof s.scheme !== "string" || !SCHEME_RE.test(s.scheme)) {
          errors.push({
            field: `schemes[${idx}].scheme`,
            message: `invalid scheme name "${String(s.scheme)}"`,
          });
        }
        if (!isPlainObject(s.privileges)) {
          errors.push({
            field: `schemes[${idx}].privileges`,
            message: "privileges must be an object",
          });
        } else {
          for (const [pk, pv] of Object.entries(s.privileges)) {
            if (!VALID_PRIVILEGE_KEYS.has(pk as keyof ManifestSchemePrivileges)) {
              errors.push({
                field: `schemes[${idx}].privileges.${pk}`,
                message: `unknown scheme privilege "${pk}"`,
              });
            } else if (typeof pv !== "boolean") {
              errors.push({
                field: `schemes[${idx}].privileges.${pk}`,
                message: "privilege value must be a boolean",
              });
            }
          }
        }
      });
    }
  }

  // services (optional)
  if (raw.services !== undefined) {
    if (!isPlainObject(raw.services)) {
      errors.push({ field: "services", message: "services must be an object" });
    } else {
      for (const bucket of ["provides", "required", "optional"] as const) {
        const list = raw.services[bucket];
        if (list === undefined) continue;
        if (!Array.isArray(list)) {
          errors.push({ field: `services.${bucket}`, message: `services.${bucket} must be an array` });
          continue;
        }
        const seen = new Set<string>();
        for (const item of list) {
          if (typeof item !== "string" || item.trim().length === 0) {
            errors.push({
              field: `services.${bucket}`,
              message: "service identifier must be a non-empty string",
            });
            continue;
          }
          const normalized = normalizeServiceDep(item).name;
          if (!normalized) {
            errors.push({
              field: `services.${bucket}`,
              message: `invalid service identifier "${item}"`,
            });
            continue;
          }
          if (seen.has(normalized)) {
            errors.push({
              field: `services.${bucket}`,
              message: `duplicate service identifier "${normalized}"`,
            });
          }
          seen.add(normalized);
        }
      }
    }
  }

  // permissions (optional)
  if (raw.permissions !== undefined) {
    if (!Array.isArray(raw.permissions)) {
      errors.push({ field: "permissions", message: "permissions must be an array" });
    } else {
      const seen = new Set<string>();
      for (const perm of raw.permissions) {
        if (typeof perm !== "string" || perm.trim().length === 0) {
          errors.push({ field: "permissions", message: "permission must be a non-empty string" });
        } else if (seen.has(perm)) {
          errors.push({ field: "permissions", message: `duplicate permission "${perm}"` });
        }
        seen.add(String(perm));
      }
    }
  }

  // configSchema (optional)
  if (raw.configSchema !== undefined) {
    if (!isPlainObject(raw.configSchema)) {
      errors.push({ field: "configSchema", message: "configSchema must be an object" });
    } else {
      for (const [key, field] of Object.entries(raw.configSchema)) {
        if (UNSAFE_OBJECT_KEYS.has(key)) {
          errors.push({
            field: `configSchema.${key}`,
            message: `unsafe config key "${key}" is forbidden`,
          });
          continue;
        }
        validateConfigField(`configSchema.${key}`, field, errors);
      }
    }
  }

  // securityProfile (optional)
  if (raw.securityProfile !== undefined) {
    if (typeof raw.securityProfile !== "string" || !VALID_SECURITY_PROFILES.has(raw.securityProfile)) {
      errors.push({
        field: "securityProfile",
        message: 'securityProfile must be "safe" or "bot"',
      });
    }
  }

  // replaces (optional)
  if (raw.replaces !== undefined) {
    if (!Array.isArray(raw.replaces)) {
      errors.push({ field: "replaces", message: "replaces must be an array of plugin IDs/slugs" });
    } else {
      const seen = new Set<string>();
      for (const item of raw.replaces) {
        if (typeof item !== "string" || !SAFE_SLUG_RE.test(item) || UNSAFE_OBJECT_KEYS.has(item)) {
          errors.push({
            field: "replaces",
            message: `invalid replaces identifier "${String(item)}"`,
          });
          continue;
        }
        if (seen.has(item)) {
          errors.push({ field: "replaces", message: `duplicate replaces identifier "${item}"` });
        }
        seen.add(item);
      }
    }
  }

  // category (optional)
  if (raw.category !== undefined) {
    if (typeof raw.category !== "string" || !VALID_CATEGORIES.has(raw.category)) {
      errors.push({
        field: "category",
        message: `category must be one of: ${[...VALID_CATEGORIES].join(", ")}`,
      });
    }
  }

  // icon (optional)
  if (raw.icon !== undefined) {
    if (typeof raw.icon !== "string" || !isSafeRelativeIconPath(raw.icon)) {
      errors.push({
        field: "icon",
        message: "icon must be a safe relative path inside the plugin directory",
      });
    }
  }

  // ipcChannels (optional)
  if (raw.ipcChannels !== undefined) {
    if (!isPlainObject(raw.ipcChannels)) {
      errors.push({ field: "ipcChannels", message: "ipcChannels must be an object" });
    } else {
      for (const key of Object.keys(raw.ipcChannels)) {
        if (!VALID_IPC_CHANNEL_BUCKETS.has(key)) {
          errors.push({
            field: `ipcChannels.${key}`,
            message: `unknown ipcChannels key "${key}" (expected "invoke" or "events")`,
          });
        }
      }
      for (const bucket of ["invoke", "events"] as const) {
        const list = raw.ipcChannels[bucket];
        if (list === undefined) continue;
        if (!Array.isArray(list)) {
          errors.push({
            field: `ipcChannels.${bucket}`,
            message: `ipcChannels.${bucket} must be an array`,
          });
          continue;
        }
        const seen = new Set<string>();
        for (const ch of list) {
          if (typeof ch !== "string") {
            errors.push({
              field: `ipcChannels.${bucket}`,
              message: "IPC channel must be a non-empty string",
            });
            continue;
          }
          if (ch.length === 0 || ch.length > MAX_IPC_CHANNEL_LENGTH) {
            errors.push({
              field: `ipcChannels.${bucket}`,
              message: `IPC channel "${ch}" length must be between 1 and ${MAX_IPC_CHANNEL_LENGTH}`,
            });
            continue;
          }
          if (UNSAFE_IPC_CHANNEL_CHARS_RE.test(ch)) {
            errors.push({
              field: `ipcChannels.${bucket}`,
              message: `IPC channel "${ch}" must not contain whitespace or control characters`,
            });
            continue;
          }
          const lower = ch.toLowerCase();
          if (FORBIDDEN_PLUGIN_IPC_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
            errors.push({
              field: `ipcChannels.${bucket}`,
              message: `IPC channel "${ch}" uses a forbidden host prefix`,
            });
            continue;
          }
          if (seen.has(ch)) {
            errors.push({
              field: `ipcChannels.${bucket}`,
              message: `duplicate IPC channel "${ch}"`,
            });
            continue;
          }
          seen.add(ch);
        }
      }
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors, warnings };
  }

  return {
    valid: true,
    manifest: raw as unknown as ManifestVNext,
    errors: [],
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Kahn Topological Dependency Sort (supports `?` optional deps)
// ---------------------------------------------------------------------------

export interface MissingServiceError {
  pluginId: string;
  service: string;
}

export interface DependencyGraphResult {
  ok: boolean;
  /** Plugins ordered so providers always precede consumers. */
  order: ManifestVNext[];
  /** pluginId -> provider pluginIds it depends on (both required and present optional). */
  dependencies: Map<string, string[]>;
  /** provider pluginId -> consumer pluginIds that depend on it. */
  dependents: Map<string, string[]>;
  /** serviceId -> provider pluginId. */
  providers: Map<string, string>;
  /** Required services that have no provider. */
  missingServices: MissingServiceError[];
  /** Plugin IDs involved in a detected dependency cycle, if any. */
  cycle?: string[];
  errors: string[];
}

export function normalizeServiceDep(spec: string): { name: string; optional: boolean } {
  const trimmed = spec.trim();
  if (trimmed.endsWith("?")) {
    return { name: trimmed.slice(0, -1).trim(), optional: true };
  }
  return { name: trimmed, optional: false };
}

/**
 * Resolves plugin load order via Kahn's topological sort.
 * Supports:
 * - `services.provides`: exported service IDs
 * - `services.required`: hard dependencies (or optional if suffixed with `?`)
 * - `services.optional`: optional dependencies (ordered after provider when present)
 */
export function resolveDependencyGraph(manifests: readonly ManifestVNext[]): DependencyGraphResult {
  const errors: string[] = [];
  const missingServices: MissingServiceError[] = [];
  const byId = new Map<string, ManifestVNext>();
  const providers = new Map<string, string>();
  const dependencies = new Map<string, string[]>();
  const dependents = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const m of manifests) {
    if (byId.has(m.id)) {
      errors.push(`Duplicate plugin id "${m.id}"`);
      continue;
    }
    byId.set(m.id, m);
    dependencies.set(m.id, []);
    dependents.set(m.id, []);
    inDegree.set(m.id, 0);

    for (const svc of m.services?.provides ?? []) {
      const existing = providers.get(svc);
      if (existing && existing !== m.id) {
        errors.push(`Service "${svc}" is provided by both "${existing}" and "${m.id}"`);
      } else {
        providers.set(svc, m.id);
      }
    }
  }

  for (const m of byId.values()) {
    const depSet = new Set<string>();
    const requiredList = m.services?.required ?? [];
    const optionalList = m.services?.optional ?? [];

    for (const rawSpec of requiredList) {
      const { name, optional } = normalizeServiceDep(rawSpec);
      if (!name) continue;
      const providerId = providers.get(name);
      if (!providerId) {
        if (!optional) {
          missingServices.push({ pluginId: m.id, service: name });
          errors.push(`Plugin "${m.id}" requires missing service "${name}"`);
        }
        continue;
      }
      if (providerId === m.id) {
        // Self-provided service does not form a blocking cycle.
        continue;
      }
      depSet.add(providerId);
    }

    for (const rawSpec of optionalList) {
      const { name } = normalizeServiceDep(rawSpec);
      if (!name) continue;
      const providerId = providers.get(name);
      if (!providerId || providerId === m.id) continue;
      depSet.add(providerId);
    }

    for (const providerId of depSet) {
      dependencies.get(m.id)!.push(providerId);
      dependents.get(providerId)!.push(m.id);
      inDegree.set(m.id, (inDegree.get(m.id) ?? 0) + 1);
    }
  }

  // Deterministic Kahn queue (sorted by plugin ID).
  const ready: string[] = [];
  for (const [id, deg] of inDegree) {
    if (deg === 0) ready.push(id);
  }
  ready.sort();

  const order: ManifestVNext[] = [];
  while (ready.length > 0) {
    const currentId = ready.shift()!;
    const manifest = byId.get(currentId);
    if (manifest) order.push(manifest);

    const children = [...(dependents.get(currentId) ?? [])].sort();
    for (const childId of children) {
      const nextDeg = (inDegree.get(childId) ?? 0) - 1;
      inDegree.set(childId, nextDeg);
      if (nextDeg === 0) {
        // Keep ready queue sorted for deterministic ordering
        let idx = ready.findIndex((id) => id > childId);
        if (idx < 0) idx = ready.length;
        ready.splice(idx, 0, childId);
      }
    }
  }

  let cycle: string[] | undefined;
  if (order.length < byId.size) {
    cycle = [...byId.keys()].filter((id) => (inDegree.get(id) ?? 0) > 0).sort();
    errors.push(`Circular service dependency detected involving plugins: ${cycle.join(" -> ")}`);
  }

  return {
    ok: errors.length === 0,
    order,
    dependencies,
    dependents,
    providers,
    missingServices,
    cycle,
    errors,
  };
}

/**
 * Returns all transitive dependent plugin IDs of `rootId` (excluding `rootId`).
 */
export function getTransitiveDependents(
  rootId: string,
  dependents: ReadonlyMap<string, readonly string[]>,
): string[] {
  const visited = new Set<string>();
  const stack = [...(dependents.get(rootId) ?? [])];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === rootId || visited.has(cur)) continue;
    visited.add(cur);
    for (const next of dependents.get(cur) ?? []) {
      if (!visited.has(next)) stack.push(next);
    }
  }
  return [...visited];
}

// Re-export helper type so callers don't need extra imports
export type { PluginConfigFieldSchema };

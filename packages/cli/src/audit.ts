/**
 * `y7nt plugin audit`: strictly read-only compatibility & performance-risk
 * scanner over `<profile>/plugins/`.
 *
 * Guarantees:
 * - NEVER modifies, creates, or deletes any file in `<profile>/plugins/` or `<profile>/data/`
 * - NEVER executes plugin code
 * - Static checks only: manifest v4 validity, `isSafePluginSlug`, dependencies
 *   (missing, disabled, cycles), duplicate slugs, `thumbnail` alias/path safety,
 *   `.node`/`.wasm` binaries, `sendSync`, `setInterval`, `require.cache["electron"]`,
 *   `webContents._events`, `onLogin`, and Vue internal hooks.
 */

import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { resolveProfile } from "@y7nt/core/boot";
import { isSafePluginSlug, isStrictChildPath } from "./plugin";

export type AuditSeverity = "info" | "warn" | "error";
export type AuditStatus = "ok" | "info" | "warn" | "error";

export interface AuditFinding {
  code: string;
  severity: AuditSeverity;
  message: string;
  file?: string;
  count?: number;
}

export type AuditPluginFormat = "vnext" | "v4" | "unknown";

export interface PluginAuditEntry {
  dirName: string;
  dir: string;
  slug: string;
  name: string;
  version: string;
  type: string;
  pluginFormat: AuditPluginFormat;
  manifestVersion: number | null;
  manifestValid: boolean;
  disabled: boolean;
  status: AuditStatus;
  dependencies: string[];
  nativeAddons: string[];
  wasmModules: string[];
  risks: {
    sendSync: number;
    setInterval: number;
    requireCacheElectron: number;
    webContentsEvents: number;
    onLogin: number;
    vueHooks: number;
  };
  findings: AuditFinding[];
}

export interface PluginAuditSummary {
  totalPlugins: number;
  enabled: number;
  disabled: number;
  validManifestVNext: number;
  validManifestV4: number;
  pluginsWithErrors: number;
  pluginsWithWarnings: number;
  nativeAddonPlugins: number;
  wasmPlugins: number;
  duplicateSlugs: string[];
  dependencyCycles: string[][];
}

export interface PluginAuditReport {
  readOnly: true;
  profile: string;
  pluginsDir: string;
  summary: PluginAuditSummary;
  plugins: PluginAuditEntry[];
}

const SKIP_DIRS = new Set([".git", "node_modules", ".cache"]);
const CODE_EXTENSIONS = new Set([".js", ".cjs", ".mjs", ".ts"]);
const MAX_CODE_FILE_BYTES = 2 * 1024 * 1024; // 2 MiB per file cap
const MAX_WALK_FILES = 2000;

const CODE_PATTERNS: ReadonlyArray<{
  key: keyof PluginAuditEntry["risks"];
  code: string;
  severity: AuditSeverity;
  regex: RegExp;
  label: string;
}> = [
  {
    key: "sendSync",
    code: "perf-sendsync",
    severity: "warn",
    regex: /\bsendSync\s*\(/g,
    label: "uses synchronous IPC `sendSync` (can block renderer/main thread)",
  },
  {
    key: "setInterval",
    code: "perf-setinterval",
    severity: "info",
    regex: /\bsetInterval\s*\(/g,
    label: "uses `setInterval` (verify cleanup on teardown to prevent timer drift/leaks)",
  },
  {
    key: "requireCacheElectron",
    code: "compat-require-cache-electron",
    severity: "warn",
    regex: /\brequire\.cache\s*\[\s*['"]electron['"]\s*\]/g,
    label: 'mutates/reads `require.cache["electron"]` (Electron 40+ compatibility risk)',
  },
  {
    key: "webContentsEvents",
    code: "compat-webcontents-events",
    severity: "warn",
    regex: /\bwebContents\s*\.\s*_events\b/g,
    label: "accesses private `webContents._events` (fragile across Electron upgrades)",
  },
  {
    key: "onLogin",
    code: "compat-onlogin",
    severity: "info",
    regex: /\bonLogin\b/g,
    label: "uses `onLogin` lifecycle hook (verify graceful handling when login fires late)",
  },
  {
    key: "vueHooks",
    code: "compat-vue-hooks",
    severity: "info",
    regex: /__vue_app__|__vueParentComponent|__vue__|__vnode\b|\$el\.__vue/g,
    label: "accesses Vue internal DOM hooks (`__vue__`/`__vue_app__`/`__vueParentComponent`)",
  },
];

function readDisabledPlugins(profileRoot: string): Set<string> {
  const cfgPath = join(profileRoot, "data", "LiteLoader", "config.json");
  if (!existsSync(cfgPath)) return new Set();
  try {
    const parsed = JSON.parse(readFileSync(cfgPath, "utf8")) as {
      disabled_plugins?: unknown;
    };
    if (Array.isArray(parsed.disabled_plugins)) {
      return new Set(parsed.disabled_plugins.filter((s): s is string => typeof s === "string"));
    }
  } catch {
    // Ignore unreadable LiteLoader config
  }
  return new Set();
}

function walkPluginFiles(rootDir: string): string[] {
  const out: string[] = [];
  const stack: string[] = [rootDir];
  while (stack.length > 0 && out.length < MAX_WALK_FILES) {
    const current = stack.pop()!;
    let entries: string[];
    try {
      entries = readdirSync(current).sort();
    } catch {
      continue;
    }
    for (const name of entries) {
      if (SKIP_DIRS.has(name)) continue;
      if (out.length >= MAX_WALK_FILES) break;
      const full = join(current, name);
      let lst;
      try {
        lst = lstatSync(full);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink()) continue; // Never follow symlinks during read-only scan
      if (lst.isDirectory()) {
        stack.push(full);
      } else if (lst.isFile()) {
        out.push(full);
      }
    }
  }
  return out.sort();
}

function isExternalAssetUrl(raw: string): boolean {
  return /^(?:https?:|data:|local:|y7nt:|appimg:)/i.test(raw.trim());
}

function normalizeDepList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((d): d is string => typeof d === "string" && d.trim().length > 0)
    .map((d) => d.trim());
}

function computeStatus(findings: readonly AuditFinding[]): AuditStatus {
  if (findings.some((f) => f.severity === "error")) return "error";
  if (findings.some((f) => f.severity === "warn")) return "warn";
  if (findings.some((f) => f.severity === "info")) return "info";
  return "ok";
}

function detectDependencyCycles(plugins: readonly PluginAuditEntry[]): string[][] {
  const depMap = new Map<string, string[]>();
  for (const p of plugins) {
    if (!depMap.has(p.slug)) {
      depMap.set(p.slug, p.dependencies);
    }
  }

  const visited = new Set<string>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const seenKeys = new Set<string>();

  const dfs = (slug: string): void => {
    visited.add(slug);
    onStack.add(slug);
    stack.push(slug);

    const deps = depMap.get(slug) ?? [];
    for (const dep of deps) {
      if (!depMap.has(dep)) continue;
      if (!visited.has(dep)) {
        dfs(dep);
      } else if (onStack.has(dep)) {
        const idx = stack.indexOf(dep);
        if (idx >= 0) {
          const cycle = [...stack.slice(idx), dep];
          const canonical = cycle.slice(0, -1).sort().join("->");
          if (!seenKeys.has(canonical)) {
            seenKeys.add(canonical);
            cycles.push(cycle);
          }
        }
      }
    }

    stack.pop();
    onStack.delete(slug);
  };

  for (const slug of depMap.keys()) {
    if (!visited.has(slug)) {
      dfs(slug);
    }
  }
  return cycles;
}

function countRegexMatches(source: string, pattern: RegExp): number {
  pattern.lastIndex = 0;
  let count = 0;
  while (pattern.exec(source) !== null) {
    count += 1;
  }
  return count;
}

function checkThumbField(
  fieldName: "thumb" | "thumbnail",
  rawValue: unknown,
  pluginDir: string,
  findings: AuditFinding[],
): void {
  if (rawValue === undefined || rawValue === null) return;
  if (typeof rawValue !== "string") {
    findings.push({
      code: `${fieldName}-invalid`,
      severity: "warn",
      message: `Manifest field "${fieldName}" should be a string path.`,
    });
    return;
  }
  const trimmed = rawValue.trim();
  if (!trimmed) return;
  if (isExternalAssetUrl(trimmed)) return;
  const candidate = resolve(pluginDir, trimmed);
  if (!isStrictChildPath(pluginDir, candidate)) {
    findings.push({
      code: `${fieldName}-escape`,
      severity: "error",
      message: `Manifest "${fieldName}" path escapes plugin directory: "${trimmed}".`,
    });
    return;
  }
  if (!existsSync(candidate)) {
    findings.push({
      code: `${fieldName}-missing`,
      severity: "warn",
      message: `Manifest "${fieldName}" file not found: "${trimmed}".`,
    });
  }
}

function auditSinglePlugin(
  dirName: string,
  dir: string,
  disabledSet: ReadonlySet<string>,
): PluginAuditEntry {
  const findings: AuditFinding[] = [];
  const risks: PluginAuditEntry["risks"] = {
    sendSync: 0,
    setInterval: 0,
    requireCacheElectron: 0,
    webContentsEvents: 0,
    onLogin: 0,
    vueHooks: 0,
  };
  const nativeAddons: string[] = [];
  const wasmModules: string[] = [];

  if (!isSafePluginSlug(dirName)) {
    findings.push({
      code: "unsafe-dir-slug",
      severity: "error",
      message: `Plugin directory name "${dirName}" is not a safe slug.`,
    });
  }

  let slug = dirName;
  let name = dirName;
  let version = "0.0.0";
  let type = "unknown";
  let pluginFormat: AuditPluginFormat = "unknown";
  let manifestVersion: number | null = null;
  let manifestValid = false;
  let dependencies: string[] = [];

  const manifestPath = join(dir, "manifest.json");
  if (!existsSync(manifestPath)) {
    findings.push({
      code: "manifest-missing",
      severity: "error",
      message: "Missing manifest.json.",
    });
  } else {
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        findings.push({
          code: "manifest-invalid",
          severity: "error",
          message: "manifest.json root must be a JSON object.",
        });
      } else {
        const raw = parsed as Record<string, unknown>;
        const isVNextManifest = raw.manifestVersion === 2;
        const isV4Manifest = raw.manifest_version === 4;
        if (isVNextManifest) {
          pluginFormat = "vnext";
          manifestVersion = 2;
        } else if (isV4Manifest) {
          pluginFormat = "v4";
          manifestVersion = 4;
        } else {
          manifestVersion =
            typeof raw.manifestVersion === "number"
              ? raw.manifestVersion
              : typeof raw.manifest_version === "number"
                ? raw.manifest_version
                : null;
        }

        if (manifestVersion === 2 && typeof raw.id === "string" && raw.id.trim()) {
          slug = raw.id.trim();
        } else if (typeof raw.slug === "string" && raw.slug.trim()) {
          slug = raw.slug.trim();
        } else if (typeof raw.id === "string" && raw.id.trim()) {
          slug = raw.id.trim();
          findings.push({
            code: "manifest-legacy-id",
            severity: "info",
            message: 'Uses "id" instead of canonical v4 "slug".',
          });
        } else {
          findings.push({
            code: "manifest-missing-slug",
            severity: "error",
            message: 'manifest.json is missing required "slug".',
          });
        }

        if (!isSafePluginSlug(slug)) {
          findings.push({
            code: "unsafe-slug",
            severity: "error",
            message: `Declared plugin slug "${slug}" failed isSafePluginSlug validation.`,
          });
        }

        if (typeof raw.name === "string" && raw.name.trim()) {
          name = raw.name.trim();
        } else {
          findings.push({
            code: "manifest-missing-name",
            severity: "warn",
            message: 'manifest.json is missing "name".',
          });
        }

        if (typeof raw.version === "string" && raw.version.trim()) {
          version = raw.version.trim();
        } else {
          findings.push({
            code: "manifest-missing-version",
            severity: "warn",
            message: 'manifest.json is missing "version".',
          });
        }

        if (typeof raw.type === "string" && raw.type.trim()) {
          type = raw.type.trim();
        }

        if (pluginFormat === "vnext" || pluginFormat === "v4") {
          manifestValid =
            isSafePluginSlug(slug) &&
            typeof raw.name === "string" &&
            raw.name.trim().length > 0 &&
            typeof raw.version === "string" &&
            raw.version.trim().length > 0;
        } else {
          findings.push({
            code: "manifest-not-v4",
            severity: "warn",
            message:
              manifestVersion === null
                ? 'manifest.json is missing "manifest_version": 4 (or "manifestVersion": 2).'
                : `manifest_version is ${manifestVersion} (expected 4 or manifestVersion 2).`,
          });
        }

        dependencies = normalizeDepList(raw.dependencies);

        // `thumbnail` alias check (canonical LiteLoader v4 field is `thumb`)
        if (typeof raw.thumbnail === "string" && raw.thumbnail.trim().length > 0) {
          const hasThumb = typeof raw.thumb === "string" && raw.thumb.trim().length > 0;
          findings.push({
            code: "thumbnail-alias",
            severity: "info",
            message: hasThumb
              ? 'Uses non-standard "thumbnail" alias alongside canonical "thumb" (thumb wins).'
              : 'Uses non-standard "thumbnail" alias instead of canonical "thumb".',
          });
        }
        checkThumbField("thumb", raw.thumb, dir, findings);
        checkThumbField("thumbnail", raw.thumbnail, dir, findings);
      }
    } catch (err) {
      findings.push({
        code: "manifest-parse-error",
        severity: "error",
        message: `Invalid JSON in manifest.json: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  // Static walk over plugin files (strictly read-only, no execution)
  const files = walkPluginFiles(dir);
  for (const file of files) {
    const ext = extname(file).toLowerCase();
    const relFile = relative(dir, file).replace(/\\/g, "/");

    if (ext === ".node") {
      nativeAddons.push(relFile);
      continue;
    }
    if (ext === ".wasm") {
      wasmModules.push(relFile);
      continue;
    }
    if (!CODE_EXTENSIONS.has(ext)) continue;

    let size = 0;
    try {
      size = statSync(file).size;
    } catch {
      continue;
    }
    if (size === 0 || size > MAX_CODE_FILE_BYTES) continue;

    let source = "";
    try {
      source = readFileSync(file, "utf8");
    } catch {
      continue;
    }

    for (const pat of CODE_PATTERNS) {
      const count = countRegexMatches(source, pat.regex);
      if (count > 0) {
        risks[pat.key] += count;
        findings.push({
          code: pat.code,
          severity: pat.severity,
          message: `${relFile}: ${pat.label} (${count}x).`,
          file: relFile,
          count,
        });
      }
    }
  }

  if (nativeAddons.length > 0) {
    findings.push({
      code: "native-node-addon",
      severity: "warn",
      message: `Contains ${nativeAddons.length} native .node addon(s) (Electron 40+ ABI risk): ${nativeAddons.join(", ")}`,
    });
  }
  if (wasmModules.length > 0) {
    findings.push({
      code: "wasm-module",
      severity: "info",
      message: `Contains ${wasmModules.length} .wasm module(s): ${wasmModules.join(", ")}`,
    });
  }

  const disabled = disabledSet.has(slug) || disabledSet.has(dirName);

  return {
    dirName,
    dir,
    slug,
    name,
    version,
    type,
    pluginFormat,
    manifestVersion,
    manifestValid,
    disabled,
    status: computeStatus(findings),
    dependencies,
    nativeAddons,
    wasmModules,
    risks,
    findings,
  };
}

export function auditPlugins(options: {
  profile?: string;
  env?: Readonly<Record<string, string | undefined>>;
} = {}): PluginAuditReport {
  const profile = resolveProfile({
    env: options.env ?? process.env,
    overrideRoot: options.profile,
  });
  const disabledSet = readDisabledPlugins(profile.root);
  const plugins: PluginAuditEntry[] = [];

  if (existsSync(profile.plugins)) {
    let entries: string[] = [];
    try {
      entries = readdirSync(profile.plugins).sort();
    } catch {
      entries = [];
    }

    for (const entryName of entries) {
      if (entryName.startsWith(".y7nt-")) continue;
      const dir = join(profile.plugins, entryName);
      let isDir = false;
      try {
        const lst = lstatSync(dir);
        if (lst.isSymbolicLink()) {
          if (!isStrictChildPath(profile.plugins, dir)) {
            plugins.push({
              dirName: entryName,
              dir,
              slug: entryName,
              name: entryName,
              version: "0.0.0",
              type: "unknown",
              pluginFormat: "unknown",
              manifestVersion: null,
              manifestValid: false,
              disabled: disabledSet.has(entryName),
              status: "error",
              dependencies: [],
              nativeAddons: [],
              wasmModules: [],
              risks: {
                sendSync: 0,
                setInterval: 0,
                requireCacheElectron: 0,
                webContentsEvents: 0,
                onLogin: 0,
                vueHooks: 0,
              },
              findings: [
                {
                  code: "symlink-escape",
                  severity: "error",
                  message: "Plugin symlink escapes plugins directory.",
                },
              ],
            });
            continue;
          }
          isDir = statSync(dir).isDirectory();
        } else {
          isDir = lst.isDirectory();
        }
      } catch {
        continue;
      }
      if (!isDir) continue;
      plugins.push(auditSinglePlugin(entryName, dir, disabledSet));
    }
  }

  // Cross-plugin checks: duplicate slugs, missing/disabled dependencies, cycles
  const slugCounts = new Map<string, string[]>();
  const bySlug = new Map<string, PluginAuditEntry>();
  for (const p of plugins) {
    const list = slugCounts.get(p.slug) ?? [];
    list.push(p.dirName);
    slugCounts.set(p.slug, list);
    if (!bySlug.has(p.slug)) bySlug.set(p.slug, p);
  }

  const duplicateSlugs: string[] = [];
  for (const [slug, dirs] of slugCounts.entries()) {
    if (dirs.length > 1) {
      duplicateSlugs.push(slug);
      for (const p of plugins) {
        if (p.slug === slug) {
          p.findings.push({
            code: "duplicate-slug",
            severity: "error",
            message: `Duplicate slug "${slug}" declared in directories: ${dirs.join(", ")}.`,
          });
        }
      }
    }
  }

  for (const p of plugins) {
    for (const dep of p.dependencies) {
      const target = bySlug.get(dep);
      if (!target) {
        p.findings.push({
          code: "dep-missing",
          severity: "warn",
          message: `Dependency "${dep}" is not installed.`,
        });
      } else if (target.disabled && !p.disabled) {
        p.findings.push({
          code: "dep-disabled",
          severity: "warn",
          message: `Dependency "${dep}" is installed but disabled.`,
        });
      }
    }
  }

  const dependencyCycles = detectDependencyCycles(plugins);
  for (const cycle of dependencyCycles) {
    const members = new Set(cycle);
    for (const p of plugins) {
      if (members.has(p.slug)) {
        p.findings.push({
          code: "dep-cycle",
          severity: "error",
          message: `Dependency cycle detected: ${cycle.join(" -> ")}.`,
        });
      }
    }
  }

  // Recompute status after cross-plugin findings
  for (const p of plugins) {
    p.status = computeStatus(p.findings);
  }

  const summary: PluginAuditSummary = {
    totalPlugins: plugins.length,
    enabled: plugins.filter((p) => !p.disabled).length,
    disabled: plugins.filter((p) => p.disabled).length,
    validManifestVNext: plugins.filter((p) => p.manifestValid && p.pluginFormat === "vnext").length,
    validManifestV4: plugins.filter((p) => p.manifestValid && p.pluginFormat === "v4").length,
    pluginsWithErrors: plugins.filter((p) => p.status === "error").length,
    pluginsWithWarnings: plugins.filter((p) => p.status === "warn").length,
    nativeAddonPlugins: plugins.filter((p) => p.nativeAddons.length > 0).length,
    wasmPlugins: plugins.filter((p) => p.wasmModules.length > 0).length,
    duplicateSlugs: duplicateSlugs.sort(),
    dependencyCycles,
  };

  return {
    readOnly: true,
    profile: profile.root,
    pluginsDir: profile.plugins,
    summary,
    plugins,
  };
}

export function formatPluginAuditReport(report: PluginAuditReport): string {
  const s = report.summary;
  const lines = [
    `Y7NT Plugin Audit (read-only) — ${s.totalPlugins} plugin(s)`,
    "==========================================",
    `Profile : ${report.profile}`,
    `Plugins : ${report.pluginsDir}`,
    `Summary : ${s.enabled} enabled, ${s.disabled} disabled, ${s.validManifestVNext} vNext, ${s.validManifestV4} valid v4, ${s.pluginsWithErrors} error, ${s.pluginsWithWarnings} warn, ${s.nativeAddonPlugins} .node, ${s.wasmPlugins} .wasm`,
  ];
  if (s.duplicateSlugs.length > 0) {
    lines.push(`Dupes   : ${s.duplicateSlugs.join(", ")}`);
  }
  if (s.dependencyCycles.length > 0) {
    lines.push(`Cycles  : ${s.dependencyCycles.map((c) => c.join(" -> ")).join(" | ")}`);
  }
  lines.push("");

  if (report.plugins.length === 0) {
    lines.push("  (no plugins installed)");
    return lines.join("\n");
  }

  lines.push("SLUG                         VER      STATE     STATUS  FLAGS");
  lines.push("------------------------------------------------------------------------------");
  for (const p of report.plugins) {
    const flags: string[] = [];
    if (p.pluginFormat === "vnext") {
      flags.push(p.manifestValid ? "vNext" : "invalid-vnext");
    } else if (!p.manifestValid) {
      flags.push("invalid-v4");
    }
    if (p.nativeAddons.length > 0) flags.push(`.node(${p.nativeAddons.length})`);
    if (p.wasmModules.length > 0) flags.push(`.wasm(${p.wasmModules.length})`);
    if (p.risks.sendSync > 0) flags.push(`sendSync(${p.risks.sendSync})`);
    if (p.risks.setInterval > 0) flags.push(`setInterval(${p.risks.setInterval})`);
    if (p.risks.requireCacheElectron > 0) flags.push("reqCache:electron");
    if (p.risks.webContentsEvents > 0) flags.push("wc._events");
    if (p.risks.onLogin > 0) flags.push("onLogin");
    if (p.risks.vueHooks > 0) flags.push("vueHooks");
    for (const f of p.findings) {
      if (f.code === "thumbnail-alias" && !flags.includes("thumbnail-alias")) {
        flags.push("thumbnail-alias");
      }
      if (f.code === "duplicate-slug" && !flags.includes("dup-slug")) {
        flags.push("dup-slug");
      }
      if (f.code === "dep-missing" && !flags.includes("dep-missing")) {
        flags.push("dep-missing");
      }
      if (f.code === "dep-disabled" && !flags.includes("dep-disabled")) {
        flags.push("dep-disabled");
      }
      if (f.code === "dep-cycle" && !flags.includes("dep-cycle")) {
        flags.push("dep-cycle");
      }
    }

    const slugCol = p.slug.slice(0, 28).padEnd(28);
    const verCol = p.version.slice(0, 8).padEnd(8);
    const stateCol = (p.disabled ? "disabled" : "enabled").padEnd(9);
    const statusCol = p.status.toUpperCase().padEnd(7);
    lines.push(`${slugCol} ${verCol} ${stateCol} ${statusCol} ${flags.join(", ") || "-"}`);
  }

  return lines.join("\n");
}

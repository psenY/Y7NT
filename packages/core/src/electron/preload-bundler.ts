/**
 * Zero-sync-XHR static preload bundler.
 *
 * Atomically writes (`tmp` + `rename`) a single `<cache>/preload-bundle.js`
 * containing a frozen boot metadata snapshot and inlined plugin preload source
 * factories. Never emits `local:///` sync XHR, `sendSync`, or dynamic
 * `require()` calls inside sandboxed preloads.
 */

import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const PRELOAD_GUARD_SYMBOL_KEY = "y7nt.preload.loaded";
export const DEFAULT_PRELOAD_BUNDLE_FILENAME = "preload-bundle.js";

export interface PreloadBundleEntryInput {
  /** Plugin ID owning this preload factory. */
  id: string;
  /** Inline JavaScript source code for the preload factory. */
  source?: string;
  /** Absolute path to read source code from at bundle build time (main process). */
  filePath?: string;
  /** Higher priority executes earlier. */
  priority?: number;
}

export interface PreloadBundleMetadata {
  generatedAt: string;
  hostVersion?: string;
  pluginIds: string[];
  extra?: Record<string, unknown>;
}

export interface BuildPreloadBundleOptions {
  /** Plugin preload entries to inline. */
  entries: PreloadBundleEntryInput[];
  /** Metadata snapshot frozen inside the bundle. */
  metadata?: Partial<PreloadBundleMetadata>;
  /** Optional custom Symbol.for() key for once-per-realm execution guard. */
  guardSymbolKey?: string;
}

export interface WritePreloadBundleOptions extends BuildPreloadBundleOptions {
  /** Cache directory where `preload-bundle.js` will be atomically written. */
  cacheDir: string;
  /** Optional output filename (default: `preload-bundle.js`). */
  fileName?: string;
}

export interface PreloadBundleResult {
  bundlePath: string;
  code: string;
  bytes: number;
  sha256: string;
  entryCount: number;
  metadata: PreloadBundleMetadata;
  skippedWrite?: boolean;
}

export interface PreloadSourceAuditFinding {
  pattern: string;
  description: string;
}

function escapeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function resolveEntrySource(entry: PreloadBundleEntryInput): string {
  if (typeof entry.source === "string") {
    return entry.source;
  }
  if (typeof entry.filePath === "string" && entry.filePath.length > 0) {
    return readFileSync(entry.filePath, "utf8");
  }
  throw new Error(
    `Preload bundle entry "${entry.id}" must provide either source or filePath`,
  );
}

/**
 * Checks preload source for discouraged synchronous/legacy patterns.
 * Does not modify the code; callers decide whether to warn or reject.
 */
export function auditPreloadSource(source: string): PreloadSourceAuditFinding[] {
  const findings: PreloadSourceAuditFinding[] = [];
  if (/\bXMLHttpRequest\b/.test(source) && /false\s*\)/.test(source)) {
    findings.push({
      pattern: "sync-xhr",
      description: "Detected potential synchronous XMLHttpRequest call",
    });
  }
  if (/\.sendSync\s*\(/.test(source)) {
    findings.push({
      pattern: "sendSync",
      description: "Detected ipcRenderer.sendSync() blocking call",
    });
  }
  if (/local:\/\/\//.test(source)) {
    findings.push({
      pattern: "local-protocol",
      description: "Detected legacy local:/// protocol reference",
    });
  }
  return findings;
}

/**
 * Pure builder producing the self-contained preload bundle JS source.
 */
export function buildPreloadBundleCode(options: BuildPreloadBundleOptions): {
  code: string;
  entryCount: number;
  metadata: PreloadBundleMetadata;
} {
  const guardKey = options.guardSymbolKey ?? PRELOAD_GUARD_SYMBOL_KEY;
  const sortedEntries = [...options.entries].sort(
    (a, b) => (b.priority ?? 0) - (a.priority ?? 0),
  );

  const metadata: PreloadBundleMetadata = {
    generatedAt: options.metadata?.generatedAt ?? new Date().toISOString(),
    hostVersion: options.metadata?.hostVersion,
    pluginIds: sortedEntries.map((e) => e.id),
    ...(options.metadata?.extra ? { extra: options.metadata.extra } : {}),
  };

  const factoryBlocks = sortedEntries.map((entry) => {
    const src = resolveEntrySource(entry);
    const idJson = escapeJsonForScript(entry.id);
    return `  {
    id: ${idJson},
    run: function (__y7ntCtx, require, module, exports) {
      "use strict";
${src}
    },
  }`;
  });

  const code = `/* Y7NT auto-generated static preload bundle */
(function () {
  "use strict";

  var __guardKey = Symbol.for(${escapeJsonForScript(guardKey)});
  var __global = typeof globalThis === "object" && globalThis !== null ? globalThis : (typeof window !== "undefined" ? window : {});
  if (__global[__guardKey]) {
    return;
  }
  Object.defineProperty(__global, __guardKey, {
    value: true,
    enumerable: false,
    configurable: true,
    writable: false,
  });

  function __deepFreeze(obj) {
    if (obj === null || typeof obj !== "object") return obj;
    if (Object.isFrozen(obj)) return obj;
    Object.freeze(obj);
    var keys = Object.keys(obj);
    for (var i = 0; i < keys.length; i++) {
      __deepFreeze(obj[keys[i]]);
    }
    return obj;
  }

  var __isSandboxed = typeof process === "object" && process !== null && Boolean(process.sandboxed);
  var __realmRequire = !__isSandboxed && typeof require === "function" ? require : undefined;
  var __metadata = __deepFreeze(${escapeJsonForScript(metadata)});
  var __errors = [];
  var __executed = [];

  var __entries = [
${factoryBlocks.join(",\n")}
  ];

  for (var i = 0; i < __entries.length; i++) {
    var __entry = __entries[i];
    var __mod = { exports: {} };
    var __ctx = Object.freeze({
      pluginId: __entry.id,
      metadata: __metadata,
      sandboxed: __isSandboxed,
      require: __realmRequire,
    });
    try {
      __entry.run(__ctx, __realmRequire, __mod, __mod.exports);
      __executed.push(__entry.id);
    } catch (err) {
      __errors.push(
        Object.freeze({
          pluginId: __entry.id,
          message: err && typeof err === "object" && "message" in err ? String(err.message) : String(err),
        }),
      );
      if (typeof console === "object" && console !== null && typeof console.error === "function") {
        console.error("[Y7NT preload] Plugin factory failed:", __entry.id, err);
      }
    }
  }

  Object.defineProperty(__global, Symbol.for("y7nt.preload.report"), {
    value: Object.freeze({
      metadata: __metadata,
      sandboxed: __isSandboxed,
      executed: Object.freeze(__executed),
      errors: Object.freeze(__errors),
    }),
    enumerable: false,
    configurable: true,
    writable: false,
  });
})();
`;

  return {
    code,
    entryCount: sortedEntries.length,
    metadata,
  };
}

/**
 * Atomically writes `<cacheDir>/<fileName>` using a sibling temp file + rename.
 */
export function writePreloadBundle(
  options: WritePreloadBundleOptions,
): PreloadBundleResult {
  const fileName = options.fileName ?? DEFAULT_PRELOAD_BUNDLE_FILENAME;
  mkdirSync(options.cacheDir, { recursive: true });

  const bundlePath = join(options.cacheDir, fileName);
  const { code, entryCount, metadata } = buildPreloadBundleCode(options);
  const buf = Buffer.from(code, "utf8");
  const sha256 = createHash("sha256").update(buf).digest("hex");

  let skippedWrite = false;
  try {
    const existing = readFileSync(bundlePath);
    if (existing.length === buf.length) {
      const existingHash = createHash("sha256").update(existing).digest("hex");
      if (existingHash === sha256) {
        skippedWrite = true;
      }
    }
  } catch {
    // Missing or unreadable file: write fresh bundle below.
  }

  if (!skippedWrite) {
    const tmpPath = join(
      options.cacheDir,
      `.${fileName}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
    );

    try {
      writeFileSync(tmpPath, buf);
      renameSync(tmpPath, bundlePath);
    } catch (err) {
      try {
        unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failures after write/rename error.
      }
      throw err;
    }
  }

  return {
    bundlePath,
    code,
    bytes: buf.byteLength,
    sha256,
    entryCount,
    metadata,
    skippedWrite,
  };
}

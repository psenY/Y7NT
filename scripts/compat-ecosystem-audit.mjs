#!/usr/bin/env node
/**
 * Strictly read-only LLQQNT v4 ecosystem plugin audit CLI for Y7NT.
 *
 * Usage:
 *   node scripts/compat-ecosystem-audit.mjs <pluginsDir> [--json-out <path>]
 *
 * Guarantees:
 *   - NEVER writes to <pluginsDir> or its sibling data/LiteLoader directory.
 *   - NEVER executes arbitrary plugin main/renderer code on host OS.
 *   - Executes plugin preload scripts only inside an isolated read-only VM sandbox
 *     with mocked electron/LiteLoader/require.
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { builtinModules, createRequire } from "node:module";
import { basename, dirname, extname, join, resolve } from "node:path";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const { discoverLiteLoaderPlugins } = require("../packages/compat-liteloader-v4/dist/index.cjs");

const BUILTIN_SET = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => (m.startsWith("node:") ? m.slice(5) : `node:${m}`)),
]);

function parseArgs(argv) {
  const args = argv.slice(2);
  let pluginsDir = "";
  let jsonOut = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--json-out" && args[i + 1]) {
      jsonOut = args[++i];
    } else if (!args[i].startsWith("--") && !pluginsDir) {
      pluginsDir = args[i];
    }
  }
  return { pluginsDir, jsonOut };
}

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (ent.name === ".git" || ent.name === "node_modules") continue;
    const full = join(dir, ent.name);
    if (ent.isDirectory()) {
      walkFiles(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!existsSync(filePath)) return fallback;
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function checkSyntax(filePath, kind) {
  if (!filePath || !existsSync(filePath)) {
    return { status: "missing", ok: false, error: "File not found" };
  }
  const source = readFileSync(filePath, "utf8");
  const isEsmKind = kind === "renderer" || extname(filePath).toLowerCase() === ".mjs";

  if (!isEsmKind) {
    try {
      new vm.Script(source, { filename: filePath });
      return { status: "ok", mode: "cjs", ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/import|export/i.test(msg)) {
        return { status: "syntax_error", mode: "cjs", ok: false, error: msg.slice(0, 300) };
      }
    }
  }

  // ESM syntax check without execution via node --input-type=module --check
  const esmRes = spawnSync(process.execPath, ["--input-type=module", "--check"], {
    input: source,
    encoding: "utf8",
    timeout: 8000,
  });
  if (esmRes.status === 0) {
    return { status: "ok", mode: "esm", ok: true };
  }

  // Fallback check if renderer file is plain script/CJS
  if (kind === "renderer") {
    try {
      new vm.Script(source, { filename: filePath });
      return { status: "ok", mode: "script", ok: true };
    } catch {
      // report ESM error below
    }
  }

  return {
    status: "syntax_error",
    mode: "esm",
    ok: false,
    error: (esmRes.stderr || esmRes.stdout || "Unknown syntax error").trim().slice(0, 300),
  };
}

function resolveRelativeMockFile(baseDir, reqId) {
  const raw = resolve(baseDir, reqId);
  const candidates = [raw, `${raw}.js`, `${raw}.cjs`, `${raw}.json`, join(raw, "index.js")];
  for (const c of candidates) {
    try {
      if (existsSync(c) && statSync(c).isFile()) return c;
    } catch {
      // ignore
    }
  }
  return undefined;
}

function executePreloadInSandbox(preloadPath, pluginDir, slug, liteLoaderData) {
  if (!preloadPath || !existsSync(preloadPath)) {
    return { ran: false, ok: true, skipped: true };
  }
  const source = readFileSync(preloadPath, "utf8");
  const exposedKeys = [];
  const usedElectronApis = new Set();
  const warnings = [];
  const moduleCache = new Map();

  const mockElectron = {
    contextBridge: {
      exposeInMainWorld(key) {
        usedElectronApis.add("contextBridge.exposeInMainWorld");
        exposedKeys.push(String(key));
      },
    },
    ipcRenderer: {
      invoke: async () => undefined,
      send: () => { usedElectronApis.add("ipcRenderer.send"); },
      sendSync: () => {
        usedElectronApis.add("ipcRenderer.sendSync");
        return undefined;
      },
      on: () => { usedElectronApis.add("ipcRenderer.on"); },
      once: () => {},
      removeListener: () => {},
    },
    webUtils: {
      getPathForFile: (f) => (f && f.path ? String(f.path) : ""),
    },
    webFrame: {
      executeJavaScript: async () => undefined,
      insertCSS: () => "",
    },
  };

  function makeSandboxRequire(curDir) {
    return function sandboxRequire(id) {
      if (id === "electron") return mockElectron;
      if (typeof id === "string" && (id.startsWith("./") || id.startsWith("../"))) {
        const target = resolveRelativeMockFile(curDir, id);
        if (!target) throw new Error(`Cannot find module '${id}'`);
        if (!target.startsWith(resolve(pluginDir))) {
          throw new Error(`Blocked escape require '${id}'`);
        }
        if (moduleCache.has(target)) return moduleCache.get(target).exports;
        const text = readFileSync(target, "utf8");
        if (target.endsWith(".json")) {
          const parsed = JSON.parse(text);
          moduleCache.set(target, { exports: parsed });
          return parsed;
        }
        const subMod = { exports: {} };
        moduleCache.set(target, subMod);
        const fn = new vm.Script(
          `(function(require,module,exports,__filename,__dirname,LiteLoader){${text}\n})`,
          { filename: target },
        ).runInContext(ctx, { timeout: 2000 });
        fn(makeSandboxRequire(dirname(target)), subMod, subMod.exports, target, dirname(target), mockLiteLoader);
        return subMod.exports;
      }
      if (BUILTIN_SET.has(id)) {
        warnings.push(`preload requires node builtin "${id}"`);
        return new Proxy({}, {
          get(_t, prop) {
            if (prop === "platform") return process.platform;
            return () => undefined;
          },
        });
      }
      throw new Error(`Module unavailable in preload sandbox: ${id}`);
    };
  }

  const mockLiteLoader = {
    ...liteLoaderData,
    api: {
      config: { get: async (_s, d) => d ?? {}, set: async () => true },
      plugin: {
        install: async () => true,
        delete: async () => true,
        uninstall: async () => true,
        disable: async () => true,
      },
      openExternal: async () => true,
      openPath: async () => true,
      getPathForFile: (f) => (f && f.path ? String(f.path) : ""),
    },
  };

  const makeMockEl = () => ({
    style: {},
    dataset: {},
    children: [],
    innerHTML: "",
    textContent: "",
    setAttribute() {},
    getAttribute: () => null,
    removeAttribute() {},
    hasAttribute: () => false,
    appendChild() {},
    append() {},
    prepend() {},
    remove() {},
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    attachShadow: () => makeMockEl(),
  });
  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    process: { platform: process.platform, arch: process.arch, versions: process.versions, env: {} },
    Buffer,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    Event,
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    crypto: { randomUUID: () => "00000000-0000-4000-8000-000000000000" },
    setTimeout: () => 1,
    clearTimeout: () => {},
    setImmediate: () => 1,
    clearImmediate: () => {},
    queueMicrotask: () => {},
    setInterval: () => { warnings.push("preload calls setInterval"); return 1; },
    clearInterval: () => {},
    requestAnimationFrame: () => 1,
    requestIdleCallback: () => 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    navigation: { addEventListener() {}, removeEventListener() {} },
    location: { hash: "#/main", pathname: "/index.html", href: "app://./renderer/index.html#/main" },
    document: {
      readyState: "complete",
      head: makeMockEl(),
      body: makeMockEl(),
      documentElement: makeMockEl(),
      createElement: () => makeMockEl(),
      createTextNode: () => makeMockEl(),
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      addEventListener() {},
      removeEventListener() {},
    },
    LiteLoader: mockLiteLoader,
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;

  const ctx = vm.createContext(sandbox);
  try {
    const wrapped = new vm.Script(
      `(function(require,module,exports,__filename,__dirname,LiteLoader){${source}\n})`,
      { filename: preloadPath },
    );
    const fn = wrapped.runInContext(ctx, { timeout: 2000 });
    const mod = { exports: {} };
    fn(makeSandboxRequire(dirname(preloadPath)), mod, mod.exports, preloadPath, dirname(preloadPath), mockLiteLoader);
    return {
      ran: true,
      ok: true,
      exposedKeys,
      usedElectronApis: [...usedElectronApis],
      warnings,
      slug,
    };
  } catch (err) {
    return {
      ran: true,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      exposedKeys,
      usedElectronApis: [...usedElectronApis],
      warnings,
      slug,
    };
  }
}

function findMissingDeps(pluginDir, files, manifest) {
  const pkgJson = readJsonSafe(join(pluginDir, "package.json"), {});
  const declaredDeps = new Set([
    ...Object.keys(pkgJson.dependencies || {}),
    ...Object.keys(pkgJson.optionalDependencies || {}),
  ]);
  const optionalDeps = new Set(Object.keys(pkgJson.optionalDependencies || {}));
  const missing = new Set();
  const nodeModulesDir = join(pluginDir, "node_modules");

  const entryPaths = new Set(
    [manifest.injects?.main, manifest.injects?.preload]
      .filter(Boolean)
      .map((rel) => resolve(pluginDir, rel)),
  );

  for (const f of files) {
    if (!/\.(c?js|mjs)$/i.test(f)) continue;
    // Scan entry files & non-renderer JS files for bare require("pkg")
    const isEntry = entryPaths.has(resolve(f));
    const isRenderer =
      manifest.injects?.renderer && resolve(f) === resolve(pluginDir, manifest.injects.renderer);
    if (isRenderer && !isEntry) continue;
    let content;
    try {
      content = readFileSync(f, "utf8");
    } catch {
      continue;
    }
    const reqRe = /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g;
    let m;
    while ((m = reqRe.exec(content)) !== null) {
      const spec = m[1];
      if (!spec || spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("node:")) continue;
      if (spec === "electron" || BUILTIN_SET.has(spec)) continue;
      const pkgName = spec.startsWith("@")
        ? spec.split("/").slice(0, 2).join("/")
        : spec.split("/")[0];
      if (optionalDeps.has(pkgName)) continue;
      if (existsSync(join(nodeModulesDir, pkgName))) continue;
      if (declaredDeps.has(pkgName) || isEntry) {
        missing.add(pkgName);
      }
    }
  }
  return [...missing].sort();
}

function scanPluginSignals(pluginDir, files) {
  const nativeNodes = [];
  const signals = {
    localHosts: new Set(),
    liteLoaderApis: new Set(),
    ipcInterceptorApis: new Set(),
    settingTags: new Set(),
    vueHooks: new Set(),
    usesRequireCacheElectron: false,
    usesSendSync: false,
    usesSetInterval: false,
    usesProcessDlopen: false,
    usesWcSendPatch: false,
    usesPerfHooks: false,
    legacyDomSelectors: new Set(),
  };

  const domChecks = [
    [".window-control-area", ".window-control-area"],
    ["$store.state.aio_chatMsgArea", "aio_chatMsgArea"],
    [".update-dialog", ".update-dialog"],
    [".func-menu.sidebar__menu", "func-menu"],
  ];

  for (const f of files) {
    const lower = f.toLowerCase();
    if (lower.endsWith(".node")) {
      nativeNodes.push(basename(f));
      continue;
    }
    if (!/\.(c?js|mjs|ts|html|css|json)$/i.test(f)) continue;
    let content;
    try {
      const st = statSync(f);
      if (st.size > 2 * 1024 * 1024) continue;
      content = readFileSync(f, "utf8");
    } catch {
      continue;
    }

    if (/local:\/\/root\//i.test(content)) signals.localHosts.add("root");
    if (/local:\/\/profile\//i.test(content)) signals.localHosts.add("profile");
    if (/local:\/\/\//i.test(content)) signals.localHosts.add("///");

    for (const m of content.matchAll(/LiteLoader\.([A-Za-z0-9_.]+)/g)) {
      signals.liteLoaderApis.add(m[1].split(".").slice(0, 3).join("."));
    }
    for (const m of content.matchAll(/IpcInterceptor\.([A-Za-z0-9_]+)/g)) {
      signals.ipcInterceptorApis.add(m[1]);
    }
    for (const m of content.matchAll(/\b(setting-(?:section|panel|list|item|divider|select|option|switch|button|text|link|modal))\b/g)) {
      signals.settingTags.add(m[1]);
    }
    if (/\bonVueComponentMount\b/.test(content)) signals.vueHooks.add("onVueComponentMount");
    if (/\bonVueComponentUnmount\b/.test(content)) signals.vueHooks.add("onVueComponentUnmount");
    if (/__VUE__/.test(content)) signals.vueHooks.add("__VUE__");
    if (/require\.cache\[["']electron["']\]/.test(content) || /require\.cache\["electron"\]/.test(content)) {
      signals.usesRequireCacheElectron = true;
    }
    if (/\.sendSync\s*\(/.test(content)) signals.usesSendSync = true;
    if (/\bsetInterval\s*\(/.test(content)) signals.usesSetInterval = true;
    if (/\.dlopen\s*\(/.test(content)) signals.usesProcessDlopen = true;
    if (/\.webContents\.send\s*=|wc\.send\s*=/.test(content)) signals.usesWcSendPatch = true;
    if (/perf_hooks/.test(content)) signals.usesPerfHooks = true;

    for (const [label, needle] of domChecks) {
      if (content.includes(needle)) signals.legacyDomSelectors.add(label);
    }
  }

  return {
    nativeNodes: [...new Set(nativeNodes)].sort(),
    localHosts: [...signals.localHosts].sort(),
    liteLoaderApis: [...signals.liteLoaderApis].sort(),
    ipcInterceptorApis: [...signals.ipcInterceptorApis].sort(),
    settingTags: [...signals.settingTags].sort(),
    vueHooks: [...signals.vueHooks].sort(),
    usesRequireCacheElectron: signals.usesRequireCacheElectron,
    usesSendSync: signals.usesSendSync,
    usesSetInterval: signals.usesSetInterval,
    usesProcessDlopen: signals.usesProcessDlopen,
    usesWcSendPatch: signals.usesWcSendPatch,
    usesPerfHooks: signals.usesPerfHooks,
    legacyDomSelectors: [...signals.legacyDomSelectors].sort(),
  };
}

function classifyPlugin(entry) {
  const caveats = [];
  if (entry.pluginFormat === "vnext") {
    return {
      verdict: "NATIVE_VNEXT",
      caveats: ["Y7NT native Manifest vNext (manifestVersion: 2) plugin — excluded from LLQQNT v4 compatibility checks"],
    };
  }
  if (entry.skipped) {
    return {
      verdict: "SKIPPED_REPLACED",
      caveats: ["Replaced by Y7NT built-in clean-room compat-ipc.ts shim"],
    };
  }
  if (!entry.manifestValid) {
    return { verdict: "BLOCKED_BY_PLUGIN_DEP", caveats: ["Invalid or missing manifest.json"] };
  }
  if (entry.missingDeps.length > 0) {
    return {
      verdict: "BLOCKED_BY_PLUGIN_DEP",
      caveats: [`Missing npm package(s): ${entry.missingDeps.join(", ")}`],
    };
  }
  for (const [kind, res] of Object.entries(entry.syntax)) {
    if (res && res.ok === false && res.status === "syntax_error") {
      return {
        verdict: "BLOCKED_BY_PLUGIN_DEP",
        caveats: [`Syntax error in ${kind}: ${res.error}`],
      };
    }
  }
  if (entry.preloadSandbox.ran && !entry.preloadSandbox.ok) {
    return {
      verdict: "BLOCKED_BY_Y7NT_GAP",
      caveats: [`Preload sandbox threw: ${entry.preloadSandbox.error}`],
    };
  }
  if (entry.signals.usesRequireCacheElectron) {
    return {
      verdict: "PARTIAL_BY_ARCHITECTURE",
      caveats: [
        "Patches require.cache['electron'] (constructor-only options like transparent: true bypassed by Module._load proxy)",
      ],
    };
  }

  if (entry.signals.legacyDomSelectors.length > 0) {
    caveats.push(`Legacy QQNT DOM/store selector(s): ${entry.signals.legacyDomSelectors.join(", ")}`);
  }
  if (entry.signals.usesSetInterval) {
    caveats.push("Uses setInterval (may leak timer if target DOM/event is absent)");
  }
  if (entry.signals.usesWcSendPatch) {
    caveats.push("Monkey-patches webContents.send (depends on QQNT IPC payload shape)");
  }
  if (entry.signals.nativeNodes.length > 0) {
    caveats.push(`Bundles native addon(s): ${entry.signals.nativeNodes.join(", ")}`);
  }
  if (entry.signals.usesPerfHooks) {
    caveats.push("Instruments runtime with perf_hooks (adds minor probe overhead)");
  }

  if (caveats.length > 0) {
    return { verdict: "FULL_WITH_PLUGIN_CAVEAT", caveats };
  }
  return { verdict: "FULL", caveats: [] };
}

function main() {
  const { pluginsDir, jsonOut } = parseArgs(process.argv);
  if (!pluginsDir) {
    console.error("Usage: node scripts/compat-ecosystem-audit.mjs <pluginsDir> [--json-out <path>]");
    process.exit(1);
  }
  const absPluginsDir = resolve(pluginsDir);
  if (!existsSync(absPluginsDir)) {
    console.error(`Plugins directory not found: ${absPluginsDir}`);
    process.exit(1);
  }

  const parentDir = dirname(absPluginsDir);
  const dataDir = join(parentDir, "data");
  const llConfigPath = join(dataDir, "LiteLoader", "config.json");
  const llConfig = readJsonSafe(llConfigPath, { enable_plugins: true, disabled_plugins: [] });
  const disabledSet = new Set(Array.isArray(llConfig.disabled_plugins) ? llConfig.disabled_plugins : []);

  const discovery = discoverLiteLoaderPlugins(absPluginsDir, dataDir, {
    virtualDependencies: new Set(["ipc_interceptor"]),
  });

  const byDir = new Map();
  const topoIndex = new Map();
  discovery.plugins.forEach((rec, idx) => {
    byDir.set(resolve(rec.path.plugin), rec);
    topoIndex.set(rec.manifest.slug, idx);
  });

  const dirs = readdirSync(absPluginsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b));

  const liteLoaderBaseData = {
    versions: { y7nt: "0.7.0", qqnt: "9.9.33-51728" },
    os: { platform: process.platform },
    package: {
      liteloader: { name: "LiteLoaderQQNT", version: "4.0.0-y7nt-compat" },
      qqnt: { version: "9.9.33-51728", buildVersion: "51728" },
    },
    path: { root: parentDir, profile: parentDir, data: dataDir, plugins: absPluginsDir },
    plugins: {},
  };

  const results = [];
  for (const dirName of dirs) {
    const pluginDir = join(absPluginsDir, dirName);
    const rec = byDir.get(resolve(pluginDir));
    const manifest = rec?.manifest ?? readJsonSafe(join(pluginDir, "manifest.json"), null);
    const isVNext = Boolean(manifest && manifest.manifestVersion === 2);
    const slug = isVNext
      ? (typeof manifest.id === "string" && manifest.id.trim() ? manifest.id.trim() : dirName)
      : (manifest?.slug ?? dirName);
    if (isVNext) {
      const enabled = !disabledSet.has(slug) && !disabledSet.has(dirName);
      const entry = {
        dir: dirName,
        slug,
        name: manifest?.name ?? dirName,
        version: manifest?.version ?? "0.0.0",
        type: manifest?.category ?? "vnext",
        pluginFormat: "vnext",
        manifestValid: Boolean(
          typeof manifest.id === "string" &&
          manifest.id.trim() &&
          typeof manifest.name === "string" &&
          manifest.name.trim() &&
          typeof manifest.version === "string" &&
          manifest.version.trim(),
        ),
        topoOrder: -1,
        dependencies: [],
        enabled,
        skipped: false,
        syntax: {},
        preloadSandbox: { ran: false, ok: true, skipped: true },
        missingDeps: [],
        signals: null,
      };
      const { verdict, caveats } = classifyPlugin(entry);
      entry.verdict = verdict;
      entry.caveats = caveats;
      results.push(entry);
      continue;
    }

    const skipped = slug === "ipc_interceptor";
    const enabled = skipped ? true : !disabledSet.has(slug) && !rec?.disabled;
    const files = walkFiles(pluginDir);

    const syntax = {};
    if (manifest?.injects?.main) {
      syntax.main = checkSyntax(join(pluginDir, manifest.injects.main), "main");
    }
    if (manifest?.injects?.preload) {
      syntax.preload = checkSyntax(join(pluginDir, manifest.injects.preload), "preload");
    }
    if (manifest?.injects?.renderer) {
      syntax.renderer = checkSyntax(join(pluginDir, manifest.injects.renderer), "renderer");
    }

    const preloadSandbox = manifest?.injects?.preload && syntax.preload?.ok
      ? executePreloadInSandbox(
          join(pluginDir, manifest.injects.preload),
          pluginDir,
          slug,
          liteLoaderBaseData,
        )
      : { ran: false, ok: true, skipped: true };

    const missingDeps = manifest ? findMissingDeps(pluginDir, files, manifest) : [];
    const signals = scanPluginSignals(pluginDir, files);

    const entry = {
      dir: dirName,
      slug,
      name: manifest?.name ?? dirName,
      version: manifest?.version ?? "0.0.0",
      type: manifest?.type ?? "unknown",
      pluginFormat: manifest?.manifest_version === 4 ? "v4" : "unknown",
      manifestValid: Boolean(rec && manifest?.manifest_version === 4),
      topoOrder: topoIndex.has(slug) ? topoIndex.get(slug) : -1,
      dependencies: manifest?.dependencies ?? [],
      enabled,
      skipped,
      syntax,
      preloadSandbox,
      missingDeps,
      signals,
    };

    const { verdict, caveats } = classifyPlugin(entry);
    entry.verdict = verdict;
    entry.caveats = caveats;
    results.push(entry);
  }

  // Sort by topoOrder then dir for deterministic readable output
  results.sort((a, b) => {
    if (a.topoOrder >= 0 && b.topoOrder >= 0) return a.topoOrder - b.topoOrder;
    if (a.topoOrder >= 0) return -1;
    if (b.topoOrder >= 0) return 1;
    return a.dir.localeCompare(b.dir);
  });

  const vnextCount = results.filter((r) => r.pluginFormat === "vnext").length;
  const v4Count = results.length - vnextCount;

  const summary = {};
  for (const r of results) {
    summary[r.verdict] = (summary[r.verdict] ?? 0) + 1;
  }

  const report = {
    generatedAt: new Date().toISOString(),
    y7ntVersion: "0.7.0",
    pluginsDir: absPluginsDir,
    readOnly: true,
    totalPlugins: results.length,
    v4Plugins: v4Count,
    vnextPlugins: vnextCount,
    discoveryWarnings: discovery.warnings,
    summary,
    plugins: results,
  };

  if (jsonOut) {
    const outPath = resolve(jsonOut);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");
  }

  console.log(`[compat-audit] plugins=${report.totalPlugins} v4=${report.v4Plugins} vNext=${report.vnextPlugins} readOnly=true`);
  for (const [k, v] of Object.entries(summary).sort()) {
    console.log(`  ${k}: ${v}`);
  }
  console.log("");
  for (const r of results) {
    const note = r.caveats.length > 0 ? ` — ${r.caveats.join("; ")}` : "";
    console.log(`- [${r.verdict}] ${r.slug} (${r.version}, ${r.enabled ? "ON" : "off"})${note}`);
  }
}

main();

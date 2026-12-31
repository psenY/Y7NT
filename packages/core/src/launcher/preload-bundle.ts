/**
 * 0-Sync-XHR / 0-sendSync / 0-setInterval inline preload bundle generator.
 *
 * Exposes `window.y7nt` & `LiteLoader` (including `getPathForFile`), injects
 * `globalThis.__y7ntBootMeta` (including `installVueHelper` and `version`) so
 * `settings-ui.ts` gates `installVueProxyHook()` cleanly in the main world,
 * and loads enabled compat plugin preloads & renderer ES modules.
 */

import type { RuntimeMode } from "@y7nt/sdk";
import { serializeSettingsUiSource } from "../electron/settings-ui";
import { PRELOAD_GUARD_SYMBOL_KEY, Y7NT_VERSION } from "./runtime-state";

export interface BundlePluginEntry {
  slug: string;
  name?: string;
  thumb?: string;
  pluginPath?: string;
  filename?: string;
  dirname?: string;
  preloadSource?: string;
  rendererUrl?: string;
}

export interface BuildLivePreloadBundleOptions {
  liteLoaderData: {
    versions: Record<string, string>;
    os: { platform: string };
    package: {
      liteloader: { name: string; version: string; repository?: { url: string } };
      qqnt: Record<string, unknown> & { version: string; buildVersion?: string };
    };
    path: { root: string; profile: string; data: string; plugins: string };
    plugins: Record<string, unknown>;
  };
  mode: RuntimeMode;
  y7ntVersion?: string;
  plugins: BundlePluginEntry[];
  installVueHelper: boolean;
  /** Optional opt-in Vue hook script injected synchronously before plugin renderers. */
  vueHookSource?: string;
  /** Optional inline Settings UI source (omitted when `settingsUiUrl` is set). */
  settingsUiSource?: string;
  /**
   * Optional lazy ES module URL (e.g. `"y7nt://internal/settings-ui.js"`).
   * When set, the preload bundle omits the ~55 KB inline Settings UI and emits
   * a tiny route-gated lazy loader that imports it only on settings routes.
   */
  settingsUiUrl?: string;
  /** Enable lightweight-window skipping & idle micro-batching (default: `true`). */
  perfBoost?: boolean;
  channelPrefix?: string;
}

export function escapeScriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function buildLivePreloadBundleCode(
  options: BuildLivePreloadBundleOptions,
): string {
  const prefix = options.channelPrefix ?? "y7nt:ll:";
  const y7ntVersion = options.y7ntVersion ?? Y7NT_VERSION;
  const installVueHelper = Boolean(options.installVueHelper);
  const perfBoost = options.perfBoost !== false;
  const settingsUiUrl =
    typeof options.settingsUiUrl === "string" && options.settingsUiUrl.length > 0
      ? options.settingsUiUrl
      : undefined;
  const settingsUiSnippet = settingsUiUrl
    ? ""
    : options.settingsUiSource !== undefined
      ? options.settingsUiSource
      : serializeSettingsUiSource();

  const bootMeta = {
    version: y7ntVersion,
    mode: options.mode,
    installVueHelper,
    perfBoost,
    settingsUiLazy: Boolean(settingsUiUrl),
  };
  const bootMetaCode = `(function(){try{var g=typeof globalThis==="object"&&globalThis!==null?globalThis:window;g.__y7ntBootMeta=Object.freeze(${escapeScriptJson(bootMeta)});}catch(_e){}})();`;

  const preloadEntries = options.plugins
    .filter((p) => typeof p.preloadSource === "string" && p.preloadSource.length > 0)
    .map(
      (p) => `    {
      slug: ${escapeScriptJson(p.slug)},
      filename: ${escapeScriptJson(p.filename ?? "")},
      dirname: ${escapeScriptJson(p.dirname ?? p.pluginPath ?? "")},
      run: function (require, module, exports, __filename, __dirname, LiteLoader) {
${p.preloadSource}
      },
    }`,
    )
    .join(",\n");

  const rendererEntries = options.plugins
    .filter((p) => typeof p.rendererUrl === "string" && p.rendererUrl.length > 0)
    .map((p) => ({
      slug: p.slug,
      name: p.name ?? p.slug,
      thumb: p.thumb ?? "",
      pluginPath: p.pluginPath ?? "",
      rendererUrl: p.rendererUrl as string,
    }));
  const rendererUrls = rendererEntries.map((p) => p.rendererUrl);

  const vueHelperSnippet = installVueHelper
    ? `(function () {
    if (globalThis.__y7ntVueMountRegistry) return;
    var records = new Map();
    var seq = 1;
    function unmount(id) {
      var rec = records.get(id);
      if (!rec) return false;
      records.delete(id);
      try { if (typeof rec.unmount === "function") rec.unmount(); } catch (_e) {}
      var arr = rec.el && rec.el.__VUE__;
      if (Array.isArray(arr)) {
        var idx = arr.indexOf(rec.comp);
        if (idx >= 0) arr.splice(idx, 1);
      }
      return true;
    }
    globalThis.__y7ntVueMountRegistry = Object.freeze({
      mount: function (el, comp, unmountFn) {
        var id = "y7nt-vue-" + (seq++);
        if (el) {
          if (!Array.isArray(el.__VUE__)) el.__VUE__ = [];
          if (el.__VUE__.indexOf(comp) < 0) el.__VUE__.push(comp);
        }
        records.set(id, { el: el, comp: comp, unmount: unmountFn });
        return id;
      },
      unmount: unmount,
      unmountAll: function () {
        var ids = Array.from(records.keys());
        for (var i = 0; i < ids.length; i++) unmount(ids[i]);
        return ids.length;
      },
      size: function () { return records.size; },
    });
  })();`
    : "";

  const rawBundle = `/* Y7NT preload (0 XHR, 0 sendSync) */
(function () {
  "use strict";
  var __guardKey = Symbol.for(${escapeScriptJson(PRELOAD_GUARD_SYMBOL_KEY)});
  var __global = typeof globalThis === "object" && globalThis !== null ? globalThis : window;
  if (__global[__guardKey]) return;
  Object.defineProperty(__global, __guardKey, { value: true, enumerable: false, configurable: true, writable: false });
  var __bootMeta = Object.freeze(${escapeScriptJson(bootMeta)});
  try { __global.__y7ntBootMeta = __bootMeta; } catch (_bm) {}
  function __deepFreeze(v) {
    if (typeof v !== "object" || v === null || Object.isFrozen(v)) return v;
    Object.freeze(v);
    var ks = Object.keys(v);
    for (var i = 0; i < ks.length; i++) __deepFreeze(v[ks[i]]);
    return v;
  }
  var __rawRequire = typeof require === "function" ? require : undefined;
  var __electron = null;
  if (__rawRequire) { try { __electron = __rawRequire("electron"); } catch (_e) { __electron = null; } }
  if (!__electron && typeof electron === "object" && electron !== null) __electron = electron;
  var __ipcRenderer = __electron && __electron.ipcRenderer;
  var __contextBridge = __electron && __electron.contextBridge;
  var __webUtils = __electron && __electron.webUtils;
  var __webFrame = __electron && __electron.webFrame;
  var __exposedKeys = new Set();
  function __safeExpose(k, v) {
    if (__exposedKeys.has(k)) return;
    __exposedKeys.add(k);
    if (__contextBridge && typeof __contextBridge.exposeInMainWorld === "function") {
      try { __contextBridge.exposeInMainWorld(k, v); return; } catch (_err) {}
    }
    try { Object.defineProperty(__global, k, { value: v, writable: false, configurable: true, enumerable: true }); } catch (_e2) {}
  }
  var __prefix = ${escapeScriptJson(prefix)};
  function __invoke(ch) {
    var a = Array.prototype.slice.call(arguments, 1);
    if (!__ipcRenderer || typeof __ipcRenderer.invoke !== "function") return Promise.reject(new Error("Y7NT IPC unavailable"));
    return __ipcRenderer.invoke.apply(__ipcRenderer, [ch].concat(a));
  }
  function __getPathForFile(f) { return __webUtils && typeof __webUtils.getPathForFile === "function" ? __webUtils.getPathForFile(f) : ""; }
  var __data = ${escapeScriptJson(options.liteLoaderData)};
  var __liteLoader = __deepFreeze({
    versions: __data.versions, os: __data.os, package: __data.package, path: __data.path, plugins: __data.plugins,
    api: {
      config: {
        get: function (s, d) { return __invoke(__prefix + "config:get", s, d || {}); },
        set: function (s, c) { return __invoke(__prefix + "config:set", s, c); },
      },
      plugin: {
        install: function (p) { return __invoke(__prefix + "plugin:install", p); },
        delete: function (s, f, n) { return __invoke(__prefix + "plugin:delete", s, f, Boolean(n)); },
        uninstall: function (s, r) { return __invoke(__prefix + "plugin:uninstall", s, Boolean(r)); },
        disable: function (s, d) { return __invoke(__prefix + "plugin:disable", s, d); },
      },
      openExternal: function (u) { return __invoke(__prefix + "shell:openExternal", u); },
      openPath: function (t) { return __invoke(__prefix + "shell:openPath", t); },
      getPathForFile: __getPathForFile,
    },
  });
  var __y7ntBridge = __deepFreeze({
    version: __bootMeta.version, mode: __bootMeta.mode, versions: __data.versions,
    invoke: function () { return __invoke.apply(null, arguments); },
    getPathForFile: __getPathForFile,
    webUtils: { getPathForFile: __getPathForFile },
    settings: {
      getState: function () { return __invoke("y7nt:settings:getState"); },
      getRouterToken: function () { return __invoke("y7nt:settings:getRouterToken"); },
      togglePlugin: function (s, e) { return __invoke("y7nt:settings:togglePlugin", s, Boolean(e)); },
      openPath: function (k) { return __invoke("y7nt:settings:openPath", k); },
      installPlugin: function (p) { return __invoke("y7nt:settings:installPlugin", p); },
      deletePlugin: function (s, d) { return __invoke("y7nt:settings:deletePlugin", s, Boolean(d)); },
      updateConfig: function (p) { return __invoke("y7nt:settings:updateConfig", p); },
    },
    perf: { getMetrics: function () { return __invoke("y7nt:settings:getPerfMetrics"); } },
  });
  __safeExpose("LiteLoader", __liteLoader);
  __safeExpose("y7nt", __y7ntBridge);
  var __sandboxElectron = __electron ? { contextBridge: { exposeInMainWorld: __safeExpose }, ipcRenderer: __ipcRenderer, webUtils: __webUtils, webFrame: __webFrame } : undefined;
  function __sandboxRequire(id) {
    if (id === "electron") return __sandboxElectron;
    if (__rawRequire) return __rawRequire(id);
    throw new Error("Module unavailable: " + id);
  }
  function __resolveRel(b, r) {
    if (!b) return r;
    var sp = b.indexOf("\\\\") >= 0 ? "\\\\" : "/", ps = b.replace(/\\\\/g, "/").split("/"), ad = r.replace(/\\\\/g, "/").split("/");
    for (var k = 0; k < ad.length; k++) {
      var sg = ad[k];
      if (!sg || sg === ".") continue;
      if (sg === "..") { if (ps.length > 1) ps.pop(); } else ps.push(sg);
    }
    return ps.join(sp);
  }
  function __makePluginRequire(d) {
    return function (id) { return typeof id === "string" && (id.indexOf("./") === 0 || id.indexOf("../") === 0) && d ? __sandboxRequire(__resolveRel(d, id)) : __sandboxRequire(id); };
  }
  var __pluginPreloads = [\n${preloadEntries}\n];
  var __preloadErrors = [], __executedPreloads = [];
  for (var i = 0; i < __pluginPreloads.length; i++) {
    var __p = __pluginPreloads[i], __mod = { exports: {} };
    try { __p.run(__makePluginRequire(__p.dirname), __mod, __mod.exports, __p.filename, __p.dirname, __liteLoader); __executedPreloads.push(__p.slug); }
    catch (err) {
      __preloadErrors.push({ slug: __p.slug, message: err && err.message ? String(err.message) : String(err) });
      if (typeof console === "object" && console && typeof console.error === "function") console.error("[Y7NT preload]", __p.slug, err);
    }
  }
  var __rendererUrls = ${escapeScriptJson(rendererUrls)};
  var __rendererEntries = ${escapeScriptJson(rendererEntries)};
  var __bootMetaCode = ${escapeScriptJson(bootMetaCode)};
  var __vueHookCode = ${escapeScriptJson(options.vueHookSource ?? "")};
  var __vueHelperCode = ${escapeScriptJson(vueHelperSnippet)};
  var __settingsUiUrl = ${escapeScriptJson(settingsUiUrl ?? "")};
  var __settingsUiCode = ${escapeScriptJson(settingsUiSnippet)};
  var __perfBoost = ${escapeScriptJson(perfBoost)};
  var __settingsUiLoaded = false;
  function __runInMainWorld(code) {
    if (__webFrame && typeof __webFrame.executeJavaScript === "function") {
      try { return Promise.resolve(__webFrame.executeJavaScript(code, false)); } catch (_e) {}
    }
    if (typeof document === "object" && document && document.head && typeof document.createElement === "function") {
      try { var s = document.createElement("script"); s.textContent = code; document.head.appendChild(s); } catch (_e2) {}
    }
    return Promise.resolve(undefined);
  }
  function __loadModuleUrl(url) {
    if (__webFrame && typeof __webFrame.executeJavaScript === "function") void __runInMainWorld("import(" + JSON.stringify(url) + ").catch(function(e){console.error('[Y7NT]'," + JSON.stringify(url) + ",e);});");
    else if (typeof document === "object" && document && document.head && typeof document.createElement === "function") { var s = document.createElement("script"); s.type = "module"; s.src = url; document.head.appendChild(s); }
  }
  function __isSettingsRoute() { var l = __global.location; if (!l) return false; return (typeof l.hash === "string" ? l.hash : "").indexOf("#/setting") >= 0 || (typeof l.pathname === "string" ? l.pathname : "").indexOf("/setting") >= 0; }
  function __isBlankPoolRoute() { var l = __global.location; if (!l) return false; var h = typeof l.href === "string" ? l.href : "", hs = typeof l.hash === "string" ? l.hash : "", pn = typeof l.pathname === "string" ? l.pathname : ""; return h === "about:blank" || hs === "#/blank" || hs.indexOf("#/blank?") === 0 || hs.indexOf("#/blank/") === 0 || pn === "/blank"; }
  function __isLightweightWindow() {
    if (!__perfBoost) return false;
    var l = __global.location; if (!l) return false;
    var hs = typeof l.hash === "string" ? l.hash : "", pn = typeof l.pathname === "string" ? l.pathname : "", cb = (hs + " " + pn).trim();
    if (!cb || cb.indexOf("/main") >= 0 || cb.indexOf("/chat") >= 0 || cb.indexOf("/setting") >= 0 || cb.indexOf("/login") >= 0) return false;
    var re = /(?:^|[#\\/?&=_-])(tray|popup|tooltip|notification|splash)(?:$|[#\\/?&=_-])/i;
    return re.test(hs) || re.test(pn);
  }
  var __registryStubCode = "(function(){try{var g=globalThis,c=g.__y7ntRendererRegistry;if(c&&!c.__y7ntStub)return;g.__y7ntPendingPlugins=g.__y7ntPendingPlugins||[];if(!c)Object.defineProperty(g,'__y7ntRendererRegistry',{value:{__y7ntStub:true,register:function(m){m&&m.slug&&g.__y7ntPendingPlugins.push(m)}},configurable:true,writable:true})}catch(e){}})()";
  var __renderersLoaded = false, __vueHelperLoaded = false, __routeListenerAttached = false;
  function __maybeLoadLazySettingsUi() { if (!__settingsUiUrl || __settingsUiLoaded || !__isSettingsRoute()) return false; __settingsUiLoaded = true; __loadModuleUrl(__settingsUiUrl); return true; }
  function __scheduleIdle(fn) { if (typeof __global.requestIdleCallback === "function") __global.requestIdleCallback(fn, { timeout: 120 }); else if (typeof setTimeout === "function") setTimeout(fn, 0); else fn(); }
  function __injectRendererBatch(si) {
    var bs = __perfBoost ? 4 : __rendererEntries.length, ei = Math.min(si + bs, __rendererEntries.length);
    if (__webFrame && typeof __webFrame.executeJavaScript === "function") {
      var c = "(function(){var p=globalThis.__y7ntRChain||Promise.resolve();";
      for (var j = si; j < ei; j++) {
        var e = __rendererEntries[j], m = { slug: e.slug, name: e.name, thumb: e.thumb, pluginPath: e.pluginPath };
        c += "p=p.then(function(){return import(" + JSON.stringify(e.rendererUrl) + ").then(function(mod){var r=globalThis.__y7ntRendererRegistry;if(r&&typeof r.register==='function'){var m=" + JSON.stringify(m) + ";m.module=mod;r.register(m);}}).catch(function(err){console.error('[Y7NT renderer]'," + JSON.stringify(e.rendererUrl) + ",err);});});";
      }
      void __runInMainWorld(c + "globalThis.__y7ntRChain=p;})();");
    } else if (typeof document === "object" && document && document.head && typeof document.createElement === "function") {
      for (var k = si; k < ei; k++) { var s = document.createElement("script"); s.type = "module"; s.async = false; s.src = __rendererEntries[k].rendererUrl; document.head.appendChild(s); }
    }
    if (ei < __rendererEntries.length) __scheduleIdle(function () { __injectRendererBatch(ei); });
  }
  var __skippedLightweight = __isLightweightWindow() || (__perfBoost && __isBlankPoolRoute());
  function __activateForCurrentRoute() {
    if ((__perfBoost && __isBlankPoolRoute()) || __isLightweightWindow()) return false;
    if (__vueHookCode && !__vueHelperLoaded) void __runInMainWorld(__vueHookCode);
    if (__vueHelperCode && !__vueHelperLoaded) { __vueHelperLoaded = true; void __runInMainWorld(__vueHelperCode); }
    else if (__vueHookCode && !__vueHelperLoaded) __vueHelperLoaded = true;
    if (__settingsUiUrl) void __maybeLoadLazySettingsUi();
    else if (__settingsUiCode && !__settingsUiLoaded) { __settingsUiLoaded = true; void __runInMainWorld(__settingsUiCode); }
    if (!__renderersLoaded && __rendererEntries.length > 0) { __renderersLoaded = true; void __runInMainWorld(__registryStubCode); __injectRendererBatch(0); }
    return true;
  }
  function __attachRouteActivationListener() {
    if (__routeListenerAttached || typeof __global.addEventListener !== "function") return;
    __routeListenerAttached = true;
    var onR = function () {
      void __activateForCurrentRoute();
      if ((__renderersLoaded || !__rendererEntries.length) && (!__settingsUiUrl || __settingsUiLoaded) && typeof __global.removeEventListener === "function") {
        __global.removeEventListener("hashchange", onR); __global.removeEventListener("popstate", onR); __routeListenerAttached = false;
      }
    };
    __global.addEventListener("hashchange", onR);
    __global.addEventListener("popstate", onR);
    if (__global.navigation && typeof __global.navigation.addEventListener === "function") { try { __global.navigation.addEventListener("navigatesuccess", onR); } catch (_ne) {} }
  }
  function __injectRenderers() {
    void __runInMainWorld(__bootMetaCode);
    void __activateForCurrentRoute();
    if ((!__renderersLoaded && __rendererEntries.length > 0) || (__settingsUiUrl && !__settingsUiLoaded)) __attachRouteActivationListener();
  }
  if (typeof document === "object" && document !== null) {
    if (document.readyState === "loading" && typeof document.addEventListener === "function") document.addEventListener("DOMContentLoaded", __injectRenderers, { once: true });
    else __injectRenderers();
  }
  Object.defineProperty(__global, Symbol.for("y7nt.preload.report"), {
    value: Object.freeze({ executedPreloads: Object.freeze(__executedPreloads), rendererUrls: Object.freeze(__rendererUrls.slice()), errors: Object.freeze(__preloadErrors), vueHelperInstalled: Boolean(__vueHelperCode), settingsUiLazy: Boolean(__settingsUiUrl), perfBoost: __perfBoost, skippedLightweight: __skippedLightweight, bootMeta: __bootMeta }),
    enumerable: false, configurable: true, writable: false,
  });
})();
`;
  return rawBundle;
}

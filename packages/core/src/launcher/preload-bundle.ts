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
  preloadSource?: string;
  rendererUrl?: string;
}

export interface BuildLivePreloadBundleOptions {
  liteLoaderData: {
    versions: Record<string, string>;
    os: { platform: string };
    package: {
      liteloader: { name: string; version: string };
      qqnt: { version: string };
    };
    path: { root: string; profile: string; data: string; plugins: string };
    plugins: Record<string, unknown>;
  };
  mode: RuntimeMode;
  y7ntVersion?: string;
  plugins: BundlePluginEntry[];
  installVueHelper: boolean;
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
      run: function (require, module, exports, LiteLoader) {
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

  return `/* Y7NT auto-generated live preload bundle (0 sync XHR, 0 core sendSync) */
(function () {
  "use strict";

  var __guardKey = Symbol.for(${escapeScriptJson(PRELOAD_GUARD_SYMBOL_KEY)});
  var __global = typeof globalThis === "object" && globalThis !== null ? globalThis : window;
  if (__global[__guardKey]) return;
  Object.defineProperty(__global, __guardKey, {
    value: true,
    enumerable: false,
    configurable: true,
    writable: false,
  });

  var __bootMeta = Object.freeze(${escapeScriptJson(bootMeta)});
  try { __global.__y7ntBootMeta = __bootMeta; } catch (_bm) {}

  function __deepFreeze(value) {
    if (typeof value !== "object" || value === null) return value;
    if (Object.isFrozen(value)) return value;
    Object.freeze(value);
    var keys = Object.keys(value);
    for (var i = 0; i < keys.length; i++) {
      __deepFreeze(value[keys[i]]);
    }
    return value;
  }

  var __rawRequire = typeof require === "function" ? require : undefined;
  var __electron = null;
  if (__rawRequire) {
    try { __electron = __rawRequire("electron"); } catch (_e) { __electron = null; }
  }
  if (!__electron && typeof electron === "object" && electron !== null) {
    __electron = electron;
  }

  var __ipcRenderer = __electron && __electron.ipcRenderer;
  var __contextBridge = __electron && __electron.contextBridge;
  var __webUtils = __electron && __electron.webUtils;
  var __webFrame = __electron && __electron.webFrame;

  var __exposedKeys = new Set();
  function __safeExpose(key, value) {
    if (__exposedKeys.has(key)) return;
    __exposedKeys.add(key);
    if (__contextBridge && typeof __contextBridge.exposeInMainWorld === "function") {
      try {
        __contextBridge.exposeInMainWorld(key, value);
        return;
      } catch (_err) {
        // Fallback when contextIsolation is disabled
      }
    }
    try {
      Object.defineProperty(__global, key, {
        value: value,
        writable: false,
        configurable: true,
        enumerable: true,
      });
    } catch (_err2) {
      // Ignore readonly global conflict
    }
  }

  var __prefix = ${escapeScriptJson(prefix)};
  function __invoke(channel) {
    var args = Array.prototype.slice.call(arguments, 1);
    if (!__ipcRenderer || typeof __ipcRenderer.invoke !== "function") {
      return Promise.reject(new Error("Y7NT async IPC bridge unavailable"));
    }
    return __ipcRenderer.invoke.apply(__ipcRenderer, [channel].concat(args));
  }

  function __getPathForFile(file) {
    if (__webUtils && typeof __webUtils.getPathForFile === "function") {
      return __webUtils.getPathForFile(file);
    }
    return "";
  }

  var __data = ${escapeScriptJson(options.liteLoaderData)};
  var __liteLoader = __deepFreeze({
    versions: __data.versions,
    os: __data.os,
    package: __data.package,
    path: __data.path,
    plugins: __data.plugins,
    api: {
      config: {
        get: function (slug, defaultConfig) {
          return __invoke(__prefix + "config:get", slug, defaultConfig || {});
        },
        set: function (slug, newConfig) {
          return __invoke(__prefix + "config:set", slug, newConfig);
        },
      },
      plugin: {
        install: function (pluginPath) {
          return __invoke(__prefix + "plugin:install", pluginPath);
        },
        delete: function (slug, flags, now) {
          return __invoke(__prefix + "plugin:delete", slug, flags, Boolean(now));
        },
        uninstall: function (slug, removeData) {
          return __invoke(__prefix + "plugin:uninstall", slug, Boolean(removeData));
        },
        disable: function (slug, disabled) {
          return __invoke(__prefix + "plugin:disable", slug, disabled);
        },
      },
      openExternal: function (url) {
        return __invoke(__prefix + "shell:openExternal", url);
      },
      openPath: function (targetPath) {
        return __invoke(__prefix + "shell:openPath", targetPath);
      },
      getPathForFile: __getPathForFile,
    },
  });

  var __y7ntBridge = __deepFreeze({
    version: __bootMeta.version,
    mode: __bootMeta.mode,
    versions: __data.versions,
    invoke: function (channel) {
      return __invoke.apply(null, arguments);
    },
    getPathForFile: __getPathForFile,
    webUtils: {
      getPathForFile: __getPathForFile,
    },
    settings: {
      getState: function () {
        return __invoke("y7nt:settings:getState");
      },
      getRouterToken: function () {
        return __invoke("y7nt:settings:getRouterToken");
      },
      togglePlugin: function (slug, enabled) {
        return __invoke("y7nt:settings:togglePlugin", slug, Boolean(enabled));
      },
      openPath: function (kindOrPath) {
        return __invoke("y7nt:settings:openPath", kindOrPath);
      },
      installPlugin: function (filePath) {
        return __invoke("y7nt:settings:installPlugin", filePath);
      },
      deletePlugin: function (slug, deleteData) {
        return __invoke("y7nt:settings:deletePlugin", slug, Boolean(deleteData));
      },
      updateConfig: function (patch) {
        return __invoke("y7nt:settings:updateConfig", patch);
      },
    },
    perf: {
      getMetrics: function () {
        return __invoke("y7nt:settings:getPerfMetrics");
      },
    },
  });

  __safeExpose("LiteLoader", __liteLoader);
  __safeExpose("y7nt", __y7ntBridge);

  var __sandboxElectron = __electron
    ? {
        contextBridge: {
          exposeInMainWorld: __safeExpose,
        },
        ipcRenderer: __ipcRenderer,
        webUtils: __webUtils,
        webFrame: __webFrame,
      }
    : undefined;

  function __sandboxRequire(id) {
    if (id === "electron") return __sandboxElectron;
    if (__rawRequire) return __rawRequire(id);
    throw new Error("Module not available in sandboxed Y7NT preload: " + id);
  }

  var __pluginPreloads = [
${preloadEntries}
  ];

  var __preloadErrors = [];
  var __executedPreloads = [];
  for (var i = 0; i < __pluginPreloads.length; i++) {
    var __p = __pluginPreloads[i];
    var __mod = { exports: {} };
    try {
      __p.run(__sandboxRequire, __mod, __mod.exports, __liteLoader);
      __executedPreloads.push(__p.slug);
    } catch (err) {
      __preloadErrors.push({
        slug: __p.slug,
        message: err && err.message ? String(err.message) : String(err),
      });
      if (typeof console === "object" && console && typeof console.error === "function") {
        console.error("[Y7NT preload] plugin preload failed:", __p.slug, err);
      }
    }
  }

  var __rendererUrls = ${escapeScriptJson(rendererUrls)};
  var __rendererEntries = ${escapeScriptJson(rendererEntries)};
  var __bootMetaCode = ${escapeScriptJson(bootMetaCode)};
  var __vueHelperCode = ${escapeScriptJson(vueHelperSnippet)};
  var __settingsUiUrl = ${escapeScriptJson(settingsUiUrl ?? "")};
  var __settingsUiCode = ${escapeScriptJson(settingsUiSnippet)};
  var __perfBoost = ${escapeScriptJson(perfBoost)};
  var __settingsUiLoaded = false;

  function __runInMainWorld(code) {
    if (__webFrame && typeof __webFrame.executeJavaScript === "function") {
      try {
        return Promise.resolve(__webFrame.executeJavaScript(code, false));
      } catch (_e) {}
    }
    if (typeof document === "object" && document && document.head && typeof document.createElement === "function") {
      try {
        var __inline = document.createElement("script");
        __inline.textContent = code;
        document.head.appendChild(__inline);
      } catch (_e2) {}
    }
    return Promise.resolve(undefined);
  }

  function __loadModuleUrl(url, meta) {
    if (__webFrame && typeof __webFrame.executeJavaScript === "function") {
      var __snippet = meta
        ? "import(" + JSON.stringify(url) + ").then(function(mod){" +
          "var reg=globalThis.__y7ntRendererRegistry;" +
          "if(reg&&typeof reg.register==='function'){" +
          "var m=" + JSON.stringify(meta) + ";m.module=mod;reg.register(m);" +
          "}" +
          "}).catch(function(e){console.error('[Y7NT renderer]'," + JSON.stringify(url) + ",e);});"
        : "import(" + JSON.stringify(url) + ").catch(function(e){console.error('[Y7NT settings-ui]'," + JSON.stringify(url) + ",e);});";
      void __runInMainWorld(__snippet);
    } else if (typeof document === "object" && document && document.head && typeof document.createElement === "function") {
      var __script = document.createElement("script");
      __script.type = "module";
      __script.src = url;
      document.head.appendChild(__script);
    }
  }

  function __isSettingsRoute() {
    var loc = __global.location;
    if (!loc) return false;
    var hash = typeof loc.hash === "string" ? loc.hash : "";
    var pathname = typeof loc.pathname === "string" ? loc.pathname : "";
    return hash.indexOf("#/setting") >= 0 || pathname.indexOf("/setting") >= 0;
  }

  function __isBlankPoolRoute() {
    var loc = __global.location;
    if (!loc) return false;
    var href = typeof loc.href === "string" ? loc.href : "";
    var hash = typeof loc.hash === "string" ? loc.hash : "";
    var pathname = typeof loc.pathname === "string" ? loc.pathname : "";
    if (href === "about:blank") return true;
    if (hash === "#/blank" || hash.indexOf("#/blank?") === 0 || hash.indexOf("#/blank/") === 0) return true;
    return pathname === "/blank";
  }

  function __isLightweightWindow() {
    if (!__perfBoost) return false;
    var loc = __global.location;
    if (!loc) return false;
    var hash = typeof loc.hash === "string" ? loc.hash : "";
    var pathname = typeof loc.pathname === "string" ? loc.pathname : "";
    var combined = (hash + " " + pathname).trim();
    if (!combined) return false;
    if (
      combined.indexOf("/main") >= 0 ||
      combined.indexOf("/chat") >= 0 ||
      combined.indexOf("/setting") >= 0 ||
      combined.indexOf("/login") >= 0
    ) {
      return false;
    }
    var re = /(?:^|[#\\/?&=_-])(tray|popup|tooltip|notification|splash)(?:$|[#\\/?&=_-])/i;
    return re.test(hash) || re.test(pathname);
  }

  var __registryStubCode = "(function(){try{var g=globalThis,c=g.__y7ntRendererRegistry;if(c&&!c.__y7ntStub)return;g.__y7ntPendingPlugins=g.__y7ntPendingPlugins||[];if(!c)Object.defineProperty(g,'__y7ntRendererRegistry',{value:{__y7ntStub:true,register:function(m){m&&m.slug&&g.__y7ntPendingPlugins.push(m)}},configurable:true,writable:true})}catch(e){}})()";

  var __renderersLoaded=false,__vueHelperLoaded=false,__routeListenerAttached=false;

  function __maybeLoadLazySettingsUi(){
    if(!__settingsUiUrl||__settingsUiLoaded||!__isSettingsRoute())return false;
    __settingsUiLoaded=true;__loadModuleUrl(__settingsUiUrl,null);return true;
  }

  function __scheduleIdle(fn){
    if(typeof __global.requestIdleCallback==="function")__global.requestIdleCallback(fn,{timeout:120});
    else if(typeof setTimeout==="function")setTimeout(fn,0);
    else fn();
  }

  function __injectRendererBatch(startIndex){
    var batchSize=__perfBoost?4:__rendererEntries.length;
    var endIndex=Math.min(startIndex+batchSize,__rendererEntries.length);
    for(var j=startIndex;j<endIndex;j++){
      var __e=__rendererEntries[j];
      __loadModuleUrl(__e.rendererUrl,{slug:__e.slug,name:__e.name,thumb:__e.thumb,pluginPath:__e.pluginPath});
    }
    if(endIndex<__rendererEntries.length)__scheduleIdle(function(){__injectRendererBatch(endIndex)});
  }

  var __skippedLightweight=__isLightweightWindow()||(__perfBoost&&__isBlankPoolRoute());

  function __activateForCurrentRoute(){
    if((__perfBoost&&__isBlankPoolRoute())||__isLightweightWindow())return false;
    if(__vueHelperCode&&!__vueHelperLoaded){__vueHelperLoaded=true;void __runInMainWorld(__vueHelperCode);}
    if(__settingsUiUrl)void __maybeLoadLazySettingsUi();
    else if(__settingsUiCode&&!__settingsUiLoaded){__settingsUiLoaded=true;void __runInMainWorld(__settingsUiCode);}
    if(!__renderersLoaded&&__rendererEntries.length>0){__renderersLoaded=true;void __runInMainWorld(__registryStubCode);__injectRendererBatch(0);}
    return true;
  }

  function __attachRouteActivationListener(){
    if(__routeListenerAttached||typeof __global.addEventListener!=="function")return;
    __routeListenerAttached=true;
    var __onRoute=function(){
      void __activateForCurrentRoute();
      if((__renderersLoaded||!__rendererEntries.length)&&(!__settingsUiUrl||__settingsUiLoaded)&&typeof __global.removeEventListener==="function"){
        __global.removeEventListener("hashchange",__onRoute);
        __global.removeEventListener("popstate",__onRoute);
        __routeListenerAttached=false;
      }
    };
    __global.addEventListener("hashchange",__onRoute);
    __global.addEventListener("popstate",__onRoute);
    if(__global.navigation&&typeof __global.navigation.addEventListener==="function"){try{__global.navigation.addEventListener("navigatesuccess",__onRoute)}catch(_ne){}}
  }

  function __injectRenderers(){
    void __runInMainWorld(__bootMetaCode);
    void __activateForCurrentRoute();
    if((!__renderersLoaded&&__rendererEntries.length>0)||(__settingsUiUrl&&!__settingsUiLoaded))__attachRouteActivationListener();
  }

  if (typeof document === "object" && document !== null) {
    if (document.readyState === "loading" && typeof document.addEventListener === "function") {
      document.addEventListener("DOMContentLoaded", __injectRenderers, { once: true });
    } else {
      __injectRenderers();
    }
  }

  Object.defineProperty(__global, Symbol.for("y7nt.preload.report"), {
    value: Object.freeze({
      executedPreloads: Object.freeze(__executedPreloads),
      rendererUrls: Object.freeze(__rendererUrls.slice()),
      errors: Object.freeze(__preloadErrors),
      vueHelperInstalled: Boolean(__vueHelperCode),
      settingsUiLazy: Boolean(__settingsUiUrl),
      perfBoost: __perfBoost,
      skippedLightweight: __skippedLightweight,
      bootMeta: __bootMeta,
    }),
    enumerable: false,
    configurable: true,
    writable: false,
  });
})();
`;
}

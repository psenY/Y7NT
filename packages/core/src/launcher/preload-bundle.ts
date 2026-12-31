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
  /** Timeout (ms) when racing renderer `deactivate()`/`disposer()` on reload/unload (default: `2000`). */
  deactivateTimeoutMs?: number;
}

export function escapeScriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

const DEFAULT_PLATFORMS = ["win32", "linux", "darwin"] as const;

function isDefaultPlatforms(val: unknown): boolean {
  return (
    Array.isArray(val) &&
    val.length === 3 &&
    val[0] === DEFAULT_PLATFORMS[0] &&
    val[1] === DEFAULT_PLATFORMS[1] &&
    val[2] === DEFAULT_PLATFORMS[2]
  );
}

interface PrefixCodec {
  table: string[];
  encode(value: string): string;
}

function buildPrefixCodec(
  candidates: readonly string[],
  strings: readonly string[],
): PrefixCodec {
  const unique = new Set<string>();
  for (const raw of candidates) {
    if (typeof raw !== "string" || raw.length < 8) continue;
    const withSep = raw.endsWith("/") || raw.endsWith("\\") ? raw : `${raw}${raw.includes("\\") ? "\\" : "/"}`;
    unique.add(withSep);
    unique.add(raw);
    const norm = raw.replace(/\\/g, "/").replace(/^\/+/, "");
    const normWithSlash = norm.endsWith("/") ? norm : `${norm}/`;
    unique.add(`local:///${normWithSlash}`);
    unique.add(`local:///${norm}`);
  }
  const sortedCandidates = [...unique].sort((a, b) => b.length - a.length);

  // Only keep prefixes used at least twice and whose net byte savings are positive.
  const counts = new Map<string, number>();
  for (const s of strings) {
    if (typeof s !== "string" || s.length < 10) continue;
    for (const p of sortedCandidates) {
      if (s.startsWith(p)) {
        counts.set(p, (counts.get(p) ?? 0) + 1);
        break;
      }
    }
  }
  const table = [...counts.entries()]
    .filter(([p, count]) => count >= 2 && (p.length - 4) * count > p.length + 4)
    .sort(([a], [b]) => b.length - a.length)
    .map(([p]) => p);

  const encode = (value: string): string => {
    if (typeof value !== "string" || value.length === 0) return value;
    for (let i = 0; i < table.length; i++) {
      const p = table[i]!;
      if (value.startsWith(p)) {
        return `$${i}|${value.slice(p.length)}`;
      }
    }
    return value.startsWith("$") ? `$$${value.slice(1)}` : value;
  };

  return { table, encode };
}

function collectPluginStrings(
  llPlugins: Record<string, unknown>,
  preloadItems: readonly BundlePluginEntry[],
  rendererItems: readonly BundlePluginEntry[],
): string[] {
  const out: string[] = [];
  for (const rec of Object.values(llPlugins)) {
    if (!rec || typeof rec !== "object") continue;
    const p = (rec as { path?: Record<string, unknown> }).path;
    if (!p || typeof p !== "object") continue;
    if (typeof p.plugin === "string") out.push(p.plugin);
    if (typeof p.data === "string") out.push(p.data);
    const inj = p.injects;
    if (inj && typeof inj === "object") {
      for (const v of Object.values(inj as Record<string, unknown>)) {
        if (typeof v === "string") out.push(v);
      }
    }
  }
  for (const item of preloadItems) {
    if (typeof item.filename === "string") out.push(item.filename);
    const d = item.dirname ?? item.pluginPath;
    if (typeof d === "string") out.push(d);
  }
  for (const item of rendererItems) {
    if (typeof item.pluginPath === "string") out.push(item.pluginPath);
  }
  return out;
}

function slimLlPlugins(
  llPlugins: Record<string, unknown>,
  encode: (s: string) => string,
): { data: Record<string, unknown>; hydrated: boolean } {
  const keys = Object.keys(llPlugins);
  if (keys.length === 0) return { data: {}, hydrated: false };

  const out: Record<string, unknown> = {};
  for (const slug of keys) {
    const raw = llPlugins[slug];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      out[slug] = raw;
      continue;
    }
    const rec = raw as Record<string, unknown>;
    const copy: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      if (v === undefined) continue;
      if (k === "disabled" && v === false) continue;
      if (k === "incompatible" && v === false) continue;
      if (k === "manifest" && v && typeof v === "object" && !Array.isArray(v)) {
        const mCopy: Record<string, unknown> = {};
        for (const [mk, mv] of Object.entries(v as Record<string, unknown>)) {
          if (mv === undefined) continue;
          if (mk === "manifest_version" && mv === 4) continue;
          if (mk === "type" && mv === "extension") continue;
          if (mk === "slug" && mv === slug) continue;
          if (mk === "platform" && isDefaultPlatforms(mv)) continue;
          mCopy[mk] = mv;
        }
        copy.manifest = mCopy;
        continue;
      }
      if (k === "path" && v && typeof v === "object" && !Array.isArray(v)) {
        const pRec = v as Record<string, unknown>;
        const pCopy: Record<string, unknown> = {};
        for (const [pk, pv] of Object.entries(pRec)) {
          if (pv === undefined) continue;
          if (typeof pv === "string") {
            pCopy[pk] = encode(pv);
          } else if (pk === "injects" && pv && typeof pv === "object" && !Array.isArray(pv)) {
            const injCopy: Record<string, unknown> = {};
            for (const [ik, iv] of Object.entries(pv as Record<string, unknown>)) {
              if (iv === undefined) continue;
              injCopy[ik] = typeof iv === "string" ? encode(iv) : iv;
            }
            pCopy.injects = injCopy;
          } else {
            pCopy[pk] = pv;
          }
        }
        copy.path = pCopy;
        continue;
      }
      copy[k] = v;
    }
    out[slug] = copy;
  }
  return { data: out, hydrated: true };
}

export function buildLivePreloadBundleCode(
  options: BuildLivePreloadBundleOptions,
): string {
  const prefix = options.channelPrefix ?? "y7nt:ll:";
  const y7ntVersion = options.y7ntVersion ?? Y7NT_VERSION;
  const installVueHelper = Boolean(options.installVueHelper);
  const perfBoost = options.perfBoost !== false;
  const deactivateTimeoutMs =
    typeof options.deactivateTimeoutMs === "number" &&
    Number.isFinite(options.deactivateTimeoutMs) &&
    options.deactivateTimeoutMs > 0
      ? Math.floor(options.deactivateTimeoutMs)
      : 2000;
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

  const preloadItems = options.plugins.filter(
    (p) => typeof p.preloadSource === "string" && p.preloadSource.length > 0,
  );
  const rendererItems = options.plugins.filter(
    (p) => typeof p.rendererUrl === "string" && p.rendererUrl.length > 0,
  );

  const dPath = options.liteLoaderData.path;
  const allStrings = collectPluginStrings(options.liteLoaderData.plugins, preloadItems, rendererItems);
  const codec = buildPrefixCodec([dPath.plugins, dPath.data, dPath.profile, dPath.root], allStrings);
  const usePrefixCodec = codec.table.length > 0;
  const enc = usePrefixCodec ? codec.encode : (s: string) => s;

  const slimPlugins = slimLlPlugins(options.liteLoaderData.plugins, enc);
  const compactData = {
    versions: options.liteLoaderData.versions,
    os: options.liteLoaderData.os,
    package: options.liteLoaderData.package,
    path: dPath,
    plugins: slimPlugins.data,
  };

  const preloadEntries = preloadItems
    .map((p) => {
      const f = p.filename ? enc(p.filename) : "";
      const dRaw = p.dirname ?? p.pluginPath ?? "";
      const d = dRaw ? enc(dRaw) : "";
      const parts = [`s:${escapeScriptJson(p.slug)}`];
      if (f) parts.push(`f:${escapeScriptJson(f)}`);
      if (d) parts.push(`d:${escapeScriptJson(d)}`);
      parts.push(
        `r:function(require,module,exports,__filename,__dirname,LiteLoader){\n${p.preloadSource}\n}`,
      );
      return `{${parts.join(",")}}`;
    })
    .join(",\n");

  // Keep `var __rendererEntries = [...]` with literal `slug`/`thumb`/`rendererUrl`
  // for parity callers while omitting default/empty fields and deriving `_RU` at runtime.
  const rendererEntries = rendererItems.map((p) => {
    const entry: Record<string, string> = {
      slug: p.slug,
      rendererUrl: p.rendererUrl as string,
    };
    if (p.name && p.name !== p.slug) entry.name = p.name;
    if (p.thumb) entry.thumb = p.thumb;
    if (p.pluginPath) entry.pluginPath = enc(p.pluginPath);
    return entry;
  });

  const vueHelperSnippet = installVueHelper
    ? `(function(){if(globalThis.__y7ntVueMountRegistry)return;var m=new Map(),q=1;function u(id){var r=m.get(id);if(!r)return false;m.delete(id);try{if(typeof r.unmount==="function")r.unmount();}catch(_){}var a=r.el&&r.el.__VUE__;if(Array.isArray(a)){var i=a.indexOf(r.comp);if(i>=0)a.splice(i,1);}return true;}globalThis.__y7ntVueMountRegistry=Object.freeze({mount:function(el,c,f){var id="y7nt-vue-"+(q++);if(el){if(!Array.isArray(el.__VUE__))el.__VUE__=[];if(el.__VUE__.indexOf(c)<0)el.__VUE__.push(c);}m.set(id,{el:el,comp:c,unmount:f});return id;},unmount:u,unmountAll:function(){var ks=Array.from(m.keys());for(var i=0;i<ks.length;i++)u(ks[i]);return ks.length;},size:function(){return m.size;}});})();`
    : "";

  const prefixHelperCode = usePrefixCodec
    ? `var _PT=${escapeScriptJson(codec.table)};function _XP(s){if(typeof s!=="string"||s.charCodeAt(0)!==36)return s;if(s.charCodeAt(1)===36)return s.slice(1);var i=s.indexOf("|");return i>1?_PT[+s.slice(1,i)]+s.slice(i+1):s;}`
    : `function _XP(s){return s;}`;

  const hydratePluginsCode = slimPlugins.hydrated
    ? `for(var _sk in _D.plugins){var _sp=_D.plugins[_sk];if(_sp&&typeof _sp==="object"){if(!("disabled"in _sp))_sp.disabled=false;if(!("incompatible"in _sp))_sp.incompatible=false;var _sm=_sp.manifest;if(_sm&&typeof _sm==="object"){if(!("manifest_version"in _sm))_sm.manifest_version=4;if(!("type"in _sm))_sm.type="extension";if(!("slug"in _sm))_sm.slug=_sk;if(!("platform"in _sm))_sm.platform=["win32","linux","darwin"];}var _pt=_sp.path;if(_pt&&typeof _pt==="object"){if(typeof _pt.plugin==="string")_pt.plugin=_XP(_pt.plugin);if(typeof _pt.data==="string")_pt.data=_XP(_pt.data);var _pi=_pt.injects;if(_pi&&typeof _pi==="object"){for(var _ik in _pi)if(typeof _pi[_ik]==="string")_pi[_ik]=_XP(_pi[_ik]);}}}}`
    : "";

  const preloadLoopCode =
    preloadItems.length > 0
      ? `var _SE=_E?{contextBridge:{exposeInMainWorld:_X},ipcRenderer:_IR,webUtils:_WU,webFrame:_WF}:undefined;
function _SR(id){if(id==="electron")return _SE;if(_R)return _R(id);throw new Error("Module unavailable: "+id);}
function _RR(b,r){if(!b)return r;var sp=b.indexOf("\\\\")>=0?"\\\\":"/",ps=b.replace(/\\\\/g,"/").split("/"),ad=r.replace(/\\\\/g,"/").split("/");for(var k=0;k<ad.length;k++){var g=ad[k];if(!g||g===".")continue;if(g===".."){if(ps.length>1)ps.pop();}else ps.push(g);}return ps.join(sp);}
var _PP=[\n${preloadEntries}\n],_PE=[],_EX=[];
for(var i=0;i<_PP.length;i++){var _p=_PP[i],_m={exports:{}},_pd=_XP(_p.d||""),_pf=_XP(_p.f||"");try{(function(d){_p.r(function(id){return typeof id==="string"&&(id.indexOf("./")===0||id.indexOf("../")===0)&&d?_SR(_RR(d,id)):_SR(id);},_m,_m.exports,_pf,d,_LL);})(_pd);_EX.push(_p.s);}catch(e){_PE.push({slug:_p.s,message:e&&e.message?String(e.message):String(e)});if(typeof console==="object"&&console&&typeof console.error==="function")console.error("[Y7NT preload]",_p.s,e);}}`
      : `var _PE=[],_EX=[];`;

  const rawBundle = `/* Y7NT preload (0 XHR, 0 sendSync) */
(function(){"use strict";
var _K=Symbol.for(${escapeScriptJson(PRELOAD_GUARD_SYMBOL_KEY)}),_G=typeof globalThis==="object"&&globalThis!==null?globalThis:window;
if(_G[_K])return;
Object.defineProperty(_G,_K,{value:true,enumerable:false,configurable:true,writable:false});
var _M=Object.freeze(${escapeScriptJson(bootMeta)});
try{_G.__y7ntBootMeta=_M;}catch(_){}
var _F=v=>{if(typeof v!=="object"||!v||Object.isFrozen(v))return v;Object.freeze(v);Object.keys(v).forEach(k=>_F(v[k]));return v;};
var _if=v=>typeof v==="function",_is=v=>typeof v==="string",_no=()=>{},_d=()=>Date.now();
var _R=typeof require==="function"?require:undefined,_E=null;
if(_R){try{_E=_R("electron");}catch(_){_E=null;}}
if(!_E&&typeof electron==="object"&&electron!==null)_E=electron;
var _IR=_E&&_E.ipcRenderer,_CB=_E&&_E.contextBridge,_WU=_E&&_E.webUtils,_WF=_E&&_E.webFrame,_EK=new Set();
var _X=(k,v)=>{if(_EK.has(k))return;_EK.add(k);if(_CB&&_if(_CB.exposeInMainWorld)){try{_CB.exposeInMainWorld(k,v);return;}catch(_){}}try{Object.defineProperty(_G,k,{value:v,writable:false,configurable:true,enumerable:true});}catch(_){}};
var _P=${escapeScriptJson(prefix)};
var _I=(ch,...a)=>_IR&&_if(_IR.invoke)?_IR.invoke(ch,...a):Promise.reject(new Error("Y7NT IPC unavailable"));
var _GP=f=>_WU&&_if(_WU.getPathForFile)?_WU.getPathForFile(f):"";
${prefixHelperCode}
var _D=${escapeScriptJson(compactData)};${hydratePluginsCode}
var _LL=_F({versions:_D.versions,os:_D.os,package:_D.package,path:_D.path,plugins:_D.plugins,api:{config:{get:(s,d)=>_I(_P+"config:get",s,d||{}),set:(s,c)=>_I(_P+"config:set",s,c)},plugin:{install:p=>_I(_P+"plugin:install",p),delete:(s,f,n)=>_I(_P+"plugin:delete",s,f,!!n),uninstall:(s,r)=>_I(_P+"plugin:uninstall",s,!!r),disable:(s,d)=>_I(_P+"plugin:disable",s,d)},openExternal:u=>_I(_P+"shell:openExternal",u),openPath:t=>_I(_P+"shell:openPath",t),getPathForFile:_GP}});
var _S="y7nt:settings:",_MK="y7nt:market:",_sf=k=>(...a)=>_I(_S+k,...a),_mf=k=>(...a)=>_I(_MK+k,...a),_YB=_F({version:_M.version,mode:_M.mode,versions:_D.versions,getPathForFile:_GP,webUtils:{getPathForFile:_GP},settings:{getState:_sf("getState"),copyRouterToken:_sf("copyRouterToken"),togglePlugin:(s,e)=>_I(_S+"togglePlugin",s,!!e),reloadPlugin:_sf("reloadPlugin"),relaunchQQ:_sf("relaunchQQ"),openPath:_sf("openPath"),installPlugin:_sf("installPlugin"),deletePlugin:(s,d)=>_I(_S+"deletePlugin",s,!!d),updateConfig:_sf("updateConfig"),grantPermissions:_sf("grantPermissions"),revokePermissions:_sf("revokePermissions"),setPluginConfig:_sf("setPluginConfig"),disableConflicts:_sf("disableConflicts")},market:{list:_mf("list"),refresh:_mf("refresh"),install:_mf("install"),checkUpdates:_mf("checkUpdates"),getSettings:_mf("getSettings"),setSettings:_mf("setSettings")},perf:{getMetrics:_sf("getPerfMetrics")}});
_X("LiteLoader",_LL);_X("y7nt",_YB);
${preloadLoopCode}
var __rendererEntries = ${escapeScriptJson(rendererEntries)};
var _RE=__rendererEntries.map(e=>({slug:e.slug,rendererUrl:e.rendererUrl,name:e.name||e.slug,pluginPath:e.pluginPath?_XP(e.pluginPath):"",thumb:e.thumb||""})),_RU=_RE.map(e=>e.rendererUrl),_VH=${escapeScriptJson(options.vueHookSource ?? "")},_VU=${escapeScriptJson(vueHelperSnippet)},_SU=${escapeScriptJson(settingsUiUrl ?? "")},_SC=${escapeScriptJson(settingsUiSnippet)},_PB=${escapeScriptJson(perfBoost)},_DT=${deactivateTimeoutMs},_SL=0,_RL=0,_RD=0,_VL=0,_RA=0,_HM=0,_RT=new Map(),_LE=new Map(),_CH=new Map(),_BN=[_S,_MK,"y7nt:ll:","y7nt:plugin:","y7nt:vnext:"];
var _FP=c=>{if(!_is(c)||!c||c.length>128||/[\\x00-\\x1f\\x7f\\s]/.test(c))return 0;var l=c.toLowerCase();return _BN.every(p=>l.indexOf(p)!==0);};
var _CL=r=>r&&r.l&&r.l.splice(0).forEach(u=>{try{u()}catch(_){}}),_AB=r=>{try{r&&r.a&&r.a.abort()}catch(_){}_CL(r)};
var _MC=(ch,rc)=>{var A=Array.isArray,iv=new Set(ch&&A(ch.invoke)?ch.invoke.filter(_FP):[]),ev=new Set(ch&&A(ch.events)?ch.events.filter(_FP):[]),ls=rc&&rc.l,o={invoke:(c,...a)=>iv.has(c)?_I(c,...a):Promise.reject(new Error("IPC denied: "+c)),on:(c,fn)=>{if(!ev.has(c)||!_IR||!_if(_IR.on)||!_if(fn)||(ls&&rc.a&&rc.a.signal.aborted))return _no;var w=(_e,...a)=>fn(...a),rm=0,u=()=>{if(rm)return;rm=1;var i=ls?ls.indexOf(u):-1;i>=0&&ls.splice(i,1);try{_IR.removeListener&&_IR.removeListener(c,w)}catch(_){}};_IR.on(c,w);ls&&ls.push(u);return u}};return Object.freeze({invoke:o.invoke,on:o.on,ipc:Object.freeze(o)});};
var _SW=(id,sl)=>{var d=typeof document==="object"&&document;if(!d||!_if(d.querySelectorAll))return;['style[data-y7nt-plugin="'+id.replace(/["\\\\]/g,"\\\\$&")+'"]'].concat(Array.isArray(sl)?sl:[]).forEach(q=>{try{d.querySelectorAll(q).forEach(n=>n.remove?n.remove():n.parentNode&&n.parentNode.removeChild(n))}catch(_){}});};
var _DR=fn=>new Promise(rs=>{var dn=0,tm,f=()=>{if(!dn){dn=1;tm&&clearTimeout(tm);rs()}};tm=typeof setTimeout==="function"?setTimeout(f,_DT):0;try{Promise.resolve(fn()).then(f,f)}catch(_){f()}});
var _GF=m=>m&&(_if(m.deactivate)?m.deactivate:m.default&&_if(m.default.deactivate)?m.default.deactivate:0);
var _UL=(id,sl)=>{var c=_RT.get(id);_RT.delete(id);var df=c?(_if(c.d)?c.d:_GF(c.m)):0;_AB(c);return(df?_DR(df):Promise.resolve()).then(()=>_SW(id,sl));};
var _AK=(ok,id,ep,ms,er)=>{if(!_IR||!_if(_IR.invoke))return;var b={ok:!!ok,pluginId:id,epoch:ep,durationMs:ms};if(er)b.error=String(er);_I("y7nt:vnext:renderer-ack",b).catch(_no)};
var _RN=ev=>{var id=ev.pluginId,ep=ev.epoch,t0=_d(),ds=()=>_d()-t0;if(_LE.get(id)!==ep)return _AK(1,id,ep,0),Promise.resolve();return _UL(id,ev.legacyStyleSelectors).then(()=>{if(ev.action==="unload"||_LE.get(id)!==ep)return _AK(1,id,ep,ds());if(!_is(ev.url)||!ev.url)return _AK(0,id,ep,ds(),"missing url");return import(ev.url).then(mod=>{if(_LE.get(id)!==ep)return _AK(1,id,ep,ds());var act=mod&&(_if(mod.activate)?mod.activate:mod.default&&_if(mod.default.activate)?mod.default.activate:0),ac=typeof AbortController==="function"?new AbortController():0,rec={e:ep,u:ev.url,a:ac,m:mod,l:[]};ac&&ac.signal.addEventListener&&ac.signal.addEventListener("abort",()=>_CL(rec),{once:true});_RT.set(id,rec);if(!act)return _AK(1,id,ep,ds());return Promise.resolve(act(_MC(ev.ipcChannels,rec),ac?{signal:ac.signal}:{})).then(rv=>{var df=_if(rv)?rv:rv&&_if(rv.dispose)?()=>rv.dispose():_GF(mod);if(_LE.get(id)!==ep){_AB(rec);return(df?_DR(df):Promise.resolve()).then(()=>_AK(1,id,ep,ds()))}rec.d=df;_AK(1,id,ep,ds())})}).catch(er=>{var r=_RT.get(id);if(r&&r.e===ep){_AB(r);_SW(id,ev.legacyStyleSelectors);_RT.delete(id)}_AK(0,id,ep,ds(),er&&er.message||er)})})};
var _HL=ev=>{if(!ev||!_is(ev.pluginId)||typeof ev.epoch!=="number")return Promise.resolve();var id=ev.pluginId,pe=_LE.get(id);if(ev.action!=="unload"&&_isL())return _AK(1,id,ev.epoch,0),Promise.resolve();if(pe!==undefined&&ev.epoch<=pe)return _AK(1,id,ev.epoch,0),Promise.resolve();_LE.set(id,ev.epoch);if(pe!==undefined&&ev.epoch>pe)_AB(_RT.get(id));var nx=(_CH.get(id)||Promise.resolve()).then(()=>_RN(ev)),cl=()=>{_CH.get(id)===nx&&_CH.delete(id)};_CH.set(id,nx.then(cl,cl));return nx};
_IR&&_if(_IR.on)&&_IR.on("y7nt:vnext:renderer-lifecycle",(_e,ev)=>_HL(ev));
function _EJ(v){return JSON.stringify(v).replace(/</g,"\\\\u003c").replace(/\\u2028/g,"\\\\u2028").replace(/\\u2029/g,"\\\\u2029");}
function _H(){return typeof document==="object"&&document&&document.head&&_if(document.createElement)?document.head:null;}
function _MW(c){if(_WF&&_if(_WF.executeJavaScript)){try{return Promise.resolve(_WF.executeJavaScript(c,false));}catch(_){}}var h=_H();if(h){try{var s=document.createElement("script");s.textContent=c;h.appendChild(s);}catch(_){}}return Promise.resolve(undefined);}
function _LM(u){if(_WF&&_if(_WF.executeJavaScript))void _MW("import("+_EJ(u)+").catch(function(e){console.error('[Y7NT]',"+_EJ(u)+",e);});");else{var h=_H();if(h){var s=document.createElement("script");s.type="module";s.src=u;h.appendChild(s);}}}
function _isS(){var l=_G.location;return l?(l.hash||"").indexOf("#/setting")>=0||(l.pathname||"").indexOf("/setting")>=0:false;}
function _isB(){var l=_G.location;if(!l)return false;var h=l.href||"",hs=l.hash||"",pn=l.pathname||"";return h==="about:blank"||hs==="#/blank"||hs.indexOf("#/blank?")===0||hs.indexOf("#/blank/")===0||pn==="/blank";}
function _isL(){if(!_PB)return false;var l=_G.location;if(!l)return false;var hr=(l.href||"").toLowerCase(),hs=l.hash||"",pn=l.pathname||"",sr=l.search||"",tt=typeof document==="object"&&document&&document.title||"";if(hr.indexOf("devtools://")===0)return true;var mv=/(?:image[-_]viewer|media[-_]viewer)/i;if(mv.test(pn)||mv.test(hs)||mv.test(sr))return true;var cb=(hs+" "+pn+" "+sr).trim();if(/\\/(main|chat|setting|login)/.test(cb))return false;if(!cb&&!tt)return false;var lw=/(?:^|[#\\/?&=_-])(tray|popup|tooltip|notification|splash)(?:$|[#\\/?&=_-])/i;return lw.test(hs)||lw.test(pn)||lw.test(sr)||lw.test(tt);}
${rendererEntries.length > 0 ? `var _RS="(function(){try{var g=globalThis,c=g.__y7ntRendererRegistry;if(c&&!c.__y7ntStub)return;g.__y7ntPendingPlugins=g.__y7ntPendingPlugins||[];if(!c)Object.defineProperty(g,'__y7ntRendererRegistry',{value:{__y7ntStub:true,register:function(m){m&&m.slug&&g.__y7ntPendingPlugins.push(m)}},configurable:true,writable:true})}catch(e){}})()";` : ``}
function _LS(){if(!_SU||_SL||!_isS())return false;_SL=1;_LM(_SU);return true;}
function _SI(f){if(_if(_G.requestIdleCallback))_G.requestIdleCallback(f,{timeout:120});else if(typeof setTimeout==="function")setTimeout(f,0);else f();}
${rendererEntries.length > 0 ? `function _IB(si){var bs=_PB?4:_RE.length,ei=Math.min(si+bs,_RE.length),last=ei>=_RE.length;if(_WF&&_if(_WF.executeJavaScript)){var c="(function(){var p=globalThis.__y7ntRChain||Promise.resolve();";for(var j=si;j<ei;j++){var e=_RE[j],m={slug:e.slug,name:e.name,thumb:e.thumb,pluginPath:e.pluginPath};c+="p=p.then(function(){return import("+_EJ(e.rendererUrl)+").then(function(mod){var r=globalThis.__y7ntRendererRegistry,m="+_EJ(m)+";m.module=mod;var a=globalThis.__y7ntRenderers||(globalThis.__y7ntRenderers=new Map());if(!a.has(m.slug)){var t=mod&&typeof mod.activate==='function'?mod:(mod&&mod.default&&typeof mod.default.activate==='function'?mod.default:null);if(t){a.set(m.slug,{m:mod,e:0});try{var rv=t.activate();if(rv&&typeof rv.then==='function')rv.catch(function(er){console.error('[Y7NT renderer activate]',m.slug,er);});}catch(er){console.error('[Y7NT renderer activate]',m.slug,er);}}}if(r&&typeof r.register==='function'){r.register(m);}}).catch(function(err){console.error('[Y7NT renderer]',"+_EJ(e.rendererUrl)+",err);});});";}c+=last?"var d=function(){if(globalThis.__y7ntRChain===p)globalThis.__y7ntRChain=undefined;};globalThis.__y7ntRChain=p;p.then(d,d);})();":"globalThis.__y7ntRChain=p;})();";void _MW(c);}else{var h=_H();if(h){for(var k=si;k<ei;k++){var s=document.createElement("script");s.type="module";s.async=false;s.src=_RE[k].rendererUrl;h.appendChild(s);}}}if(!last)_SI(function(){_IB(ei);});}
function _SRN(){if(_RL||!_RE.length)return;_RL=1;_RD=0;void _MW(_RS);_IB(0);}` : `function _SRN(){}`}
var _SK=_isL()||(_PB&&_isB());
var _HMH=()=>{if(_HM||!_IR||!_if(_IR.invoke))return;_HM=1;_I("y7nt:vnext:renderer-manifest").then(ls=>{Array.isArray(ls)&&ls.forEach(m=>{m&&_is(m.pluginId)&&_is(m.url)&&_HL({action:"load",pluginId:m.pluginId,url:m.url,epoch:m.epoch||0,ipcChannels:m.ipcChannels,legacyStyleSelectors:m.legacyStyleSelectors});});}).catch(_no);};
function _ACT(){if((_PB&&_isB())||_isL())return false;_HMH();if(_VH&&!_VL)void _MW(_VH);if(_VU&&!_VL){_VL=1;void _MW(_VU);}else if(_VH&&!_VL)_VL=1;if(_SU)void _LS();else if(_SC&&!_SL){_SL=1;void _MW(_SC);}if(!_RL&&_RE.length>0){var doc=typeof document==="object"&&document;if(_PB&&doc&&doc.visibilityState==="hidden"&&_if(doc.addEventListener)){if(!_RD){_RD=1;var ov=()=>{if(doc.visibilityState==="hidden")return;_if(doc.removeEventListener)&&doc.removeEventListener("visibilitychange",ov);!_isB()&&!_isL()?_SRN():(_RD=0);};doc.addEventListener("visibilitychange",ov);_if(_G.addEventListener)&&_G.addEventListener("pagehide",()=>_if(doc.removeEventListener)&&doc.removeEventListener("visibilitychange",ov),{once:true});}}else _SRN();}return true;}
function _ARL(){if(_RA||!_if(_G.addEventListener))return;_RA=1;var nv=_G.navigation,dt=()=>{if(!_RA)return;_RA=0;if(_if(_G.removeEventListener)){_G.removeEventListener("hashchange",onR);_G.removeEventListener("popstate",onR);_G.removeEventListener("pagehide",dt);_G.removeEventListener("beforeunload",dt);}if(nv&&_if(nv.removeEventListener)){try{nv.removeEventListener("navigatesuccess",onR);}catch(_){}}},onR=()=>{void _ACT();(_RL||!_RE.length)&&(!_SU||_SL)&&dt();};_G.addEventListener("hashchange",onR);_G.addEventListener("popstate",onR);_G.addEventListener("pagehide",dt,{once:true});_G.addEventListener("beforeunload",dt,{once:true});if(nv&&_if(nv.addEventListener)){try{nv.addEventListener("navigatesuccess",onR);}catch(_){}}}
function _INJ(){void _MW("try{globalThis.__y7ntBootMeta=Object.freeze("+_EJ(_M)+");}catch(_){}");void _ACT();if((!_RL&&_RE.length>0)||(_SU&&!_SL))_ARL();}
if(typeof document==="object"&&document!==null){document.readyState==="loading"&&_if(document.addEventListener)?document.addEventListener("DOMContentLoaded",_INJ,{once:true}):_INJ();}
Object.defineProperty(_G,Symbol.for("y7nt.preload.report"),{value:Object.freeze({executedPreloads:Object.freeze(_EX),rendererUrls:Object.freeze(_RU.slice()),errors:Object.freeze(_PE),vueHelperInstalled:Boolean(_VU),settingsUiLazy:Boolean(_SU),perfBoost:_PB,skippedLightweight:_SK,bootMeta:_M}),enumerable:false,configurable:true,writable:false});
})();
`;
  return rawBundle;
}

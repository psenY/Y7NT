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
var _G=typeof globalThis==="object"&&globalThis||window,_K=Symbol.for(${escapeScriptJson(PRELOAD_GUARD_SYMBOL_KEY)}),_O=Object.freeze,_DP=Object.defineProperty,_A=Array.isArray,_PR=Promise,_RV=v=>_PR.resolve(v),_DC=typeof document==="object"&&document,_DF=(k,v,e)=>_DP(_G,k,{value:v,writable:false,configurable:true,enumerable:!!e});
if(_G[_K])return;
_DF(_K,true);
var _M=_O(${escapeScriptJson(bootMeta)});try{_G.__y7ntBootMeta=_M}catch(_){}
var _F=v=>{if(typeof v!=="object"||!v||Object.isFrozen(v))return v;_O(v);Object.keys(v).forEach(k=>_F(v[k]));return v},_if=v=>typeof v==="function",_is=v=>typeof v==="string",_no=()=>{},_d=()=>Date.now(),_R=typeof require==="function"?require:0,_E=0;
if(_R){try{_E=_R("electron")}catch(_){_E=0}}
if(!_E&&typeof electron==="object"&&electron)_E=electron;
var _IR=_E&&_E.ipcRenderer,_CB=_E&&_E.contextBridge,_WU=_E&&_E.webUtils,_WF=_E&&_E.webFrame,_WN=!!(_WF&&_if(_WF.executeJavaScript)),_EK=new Set(),_X=(k,v)=>{if(_EK.has(k))return;_EK.add(k);if(_CB&&_if(_CB.exposeInMainWorld)){try{_CB.exposeInMainWorld(k,v);return}catch(_){}}try{_DF(k,v,1)}catch(_){}},_P=${escapeScriptJson(prefix)},_I=(ch,...a)=>_IR&&_if(_IR.invoke)?_IR.invoke(ch,...a):_PR.reject(new Error("Y7NT IPC unavailable")),_GP=f=>_WU&&_if(_WU.getPathForFile)?_WU.getPathForFile(f):"";
${prefixHelperCode}
var _D=${escapeScriptJson(compactData)};${hydratePluginsCode}
var _lp=k=>(...a)=>_I(_P+k,...a),_LL=_F({versions:_D.versions,os:_D.os,package:_D.package,path:_D.path,plugins:_D.plugins,api:{config:{get:(s,d)=>_I(_P+"config:get",s,d||{}),set:_lp("config:set")},plugin:{install:_lp("plugin:install"),delete:(s,f,n)=>_I(_P+"plugin:delete",s,f,!!n),uninstall:(s,r)=>_I(_P+"plugin:uninstall",s,!!r),disable:_lp("plugin:disable")},openExternal:_lp("shell:openExternal"),openPath:_lp("shell:openPath"),getPathForFile:_GP}});
var _S="y7nt:settings:",_MK="y7nt:market:",_sf=k=>(...a)=>_I(_S+k,...a),_mf=k=>(...a)=>_I(_MK+k,...a),_mo=(f,s,x)=>s.split(",").reduce((o,k)=>(o[k]=f(k),o),x||{}),_YB=_F({version:_M.version,mode:_M.mode,versions:_D.versions,getPathForFile:_GP,webUtils:{getPathForFile:_GP},settings:_mo(_sf,"reloadPlugin,relaunchQQ,openPath,installPlugin,updateConfig,grantPermissions,revokePermissions,setPluginConfig,disableConflicts",{getState:_sf("getState"),copyRouterToken:_sf("copyRouterToken"),togglePlugin:(s,e)=>_I(_S+"togglePlugin",s,!!e),deletePlugin:(s,d)=>_I(_S+"deletePlugin",s,!!d)}),market:_mo(_mf,"list,refresh,install,checkUpdates,getSettings,setSettings"),perf:{getMetrics:_sf("getPerfMetrics")}});
_X("LiteLoader",_LL);_X("y7nt",_YB);
${preloadLoopCode}
var __rendererEntries = ${escapeScriptJson(rendererEntries)};
var _RE=__rendererEntries.map(e=>({slug:e.slug,rendererUrl:e.rendererUrl,name:e.name||e.slug,pluginPath:e.pluginPath?_XP(e.pluginPath):"",thumb:e.thumb||""})),_RU=_RE.map(e=>e.rendererUrl),_VH=${escapeScriptJson(options.vueHookSource ?? "")},_VU=${escapeScriptJson(vueHelperSnippet)},_SU=${escapeScriptJson(settingsUiUrl ?? "")},_SC=${escapeScriptJson(settingsUiSnippet)},_PB=${escapeScriptJson(perfBoost)},_DT=${deactivateTimeoutMs},_SL=0,_RL=0,_RD=0,_VL=0,_RA=0,_HM=0,_NR=0,_RT=new Map(),_LE=new Map(),_CH=new Map(),_TK=new Map(),_BN=[_S,_MK,"y7nt:ll:","y7nt:plugin:","y7nt:vnext:"];
var _FP=c=>{if(!_is(c)||!c||c.length>128||/[\\x00-\\x1f\\x7f\\s]/.test(c))return 0;var l=c.toLowerCase();return _BN.every(p=>l.indexOf(p)!==0)},_AL=ch=>[new Set(ch&&_A(ch.invoke)?ch.invoke.filter(_FP):[]),new Set(ch&&_A(ch.events)?ch.events.filter(_FP):[])];
var _NG=()=>{var c=_G.crypto,b=c&&_if(c.getRandomValues)&&c.getRandomValues(new Uint32Array(4));return b?Array.from(b,x=>x.toString(36)).join("-"):(++_NR)+"-"+_d().toString(36)+"-"+Math.random().toString(36).slice(2)};
var _CL=r=>r&&r.l&&r.l.splice(0).forEach(u=>{try{u()}catch(_){}}),_AB=r=>{if(!r)return;r.ab=1;r.n&&_TK.delete(r.n);try{r.a&&r.a.abort()}catch(_){}_CL(r)};
var _ON=(ev,rc,c,fn)=>{if(!ev.has(c)||!_IR||!_if(_IR.on)||!_if(fn)||(rc&&(rc.ab||rc.a&&rc.a.signal.aborted)))return _no;var ls=rc&&rc.l,w=(_e,...a)=>fn(...a),rm=0,u=()=>{if(rm)return;rm=1;var i=ls?ls.indexOf(u):-1;i>=0&&ls.splice(i,1);try{_IR.removeListener&&_IR.removeListener(c,w)}catch(_){}};_IR.on(c,w);ls&&ls.push(u);return u};
var _HB=_O({i:(n,c,...a)=>{var r=_is(n)&&_TK.get(n);return r&&!r.ab&&r.iv.has(c)?_I(c,...a):_PR.reject(new Error("IPC denied: "+String(c)))},o:(n,c,fn)=>{var r=_is(n)&&_TK.get(n);return r&&!r.ab?_ON(r.ev,r,c,fn):_no}});
_WN&&_X("__y7ntHR",_HB);
var _AK=(ok,id,ep,ms,er)=>{if(!_IR||!_if(_IR.invoke))return;var b={ok:!!ok,pluginId:id,epoch:ep,durationMs:ms};if(er)b.error=String(er);_I("y7nt:vnext:renderer-ack",b).catch(_no)},_MJ=c=>{try{return _RV(_WF.executeJavaScript(c,false))}catch(e){return _PR.reject(e)}};
function _KE(i,p){var g=globalThis,e=g.__y7ntEpoch||(g.__y7ntEpoch=new Map()),r=g.__y7ntRenderers&&g.__y7ntRenderers.get(i);e.set(i,p);try{r&&r.e<p&&r.a&&r.a.abort()}catch(_){}}
function _LF(id,u,ep,sl,dt,n,hb){var g=globalThis,gm=k=>g[k]||(g[k]=new Map()),rm=gm("__y7ntRenderers"),em=gm("__y7ntEpoch"),P=Promise,R=v=>P.resolve(v),fi=v=>typeof v==="function",pk=(m,k)=>m&&(fi(m[k])?m[k]:m.default&&fi(m.default[k])?m.default[k]:0),ab=r=>{try{r&&r.a&&r.a.abort()}catch(_){}},sw=()=>{var d=typeof document==="object"&&document;d&&fi(d.querySelectorAll)&&['style[data-y7nt-plugin="'+id.replace(/["\\\\]/g,"\\\\$&")+'"]'].concat(Array.isArray(sl)?sl:[]).forEach(q=>{try{d.querySelectorAll(q).forEach(x=>x.remove?x.remove():x.parentNode&&x.parentNode.removeChild(x))}catch(_){}})},dr=f=>new P(rs=>{var dn=0,tm,k=()=>{if(!dn){dn=1;tm&&clearTimeout(tm);rs()}};tm=typeof setTimeout==="function"?setTimeout(k,dt):0;try{R(f()).then(k,k)}catch(_){k()}}),ce=em.get(id);if(ce!==void 0&&ep<ce)return R({ok:1,s:1});em.set(id,ep);var c=rm.get(id);c&&c.e<=ep?(rm.delete(id),ab(c)):c=0;var df=c?(fi(c.d)?c.d:pk(c.m,"deactivate")):0;return(df?dr(df):R()).then(()=>{sw();if(!u||em.get(id)!==ep)return{ok:1,s:1};return import(u).then(m=>{if(em.get(id)!==ep)return{ok:1,s:1};var a=pk(m,"activate"),ac=typeof AbortController==="function"?new AbortController():0,r={e:ep,m:m,a:ac};rm.set(id,r);if(!a)return{ok:1};var b=hb||g.__y7ntHR,fz=Object.freeze,o={invoke:(h,...x)=>b?b.i(n,h,...x):P.reject(new Error("IPC denied: "+String(h))),on:(h,f)=>b?b.o(n,h,f):()=>{}};return R(a(fz({invoke:o.invoke,on:o.on,ipc:fz(o)}),ac?{signal:ac.signal}:{})).then(v=>{var d2=fi(v)?v:v&&fi(v.dispose)?()=>v.dispose():pk(m,"deactivate");if(em.get(id)!==ep){ab(r);rm.get(id)===r&&rm.delete(id);return(d2?dr(d2):R()).then(()=>(sw(),{ok:1,s:1}))}r.d=d2;return{ok:1}})}).catch(e=>{var x=rm.get(id);x&&x.e===ep?(rm.delete(id),ab(x),sw()):em.get(id)===ep&&sw();return{ok:0,e:String(e&&e.message||e)}})})}
var _RN=ev=>{var id=ev.pluginId,ep=ev.epoch,t0=_d(),ds=()=>_d()-t0;if(_LE.get(id)!==ep)return _AK(1,id,ep,0),_RV();var ul=ev.action==="unload",mu=ul||!_is(ev.url)||!ev.url?"":ev.url,rc=0,nn="",sl=_A(ev.legacyStyleSelectors)?ev.legacyStyleSelectors:[],cl=()=>{_AB(rc);rc&&_RT.get(id)===rc&&_RT.delete(id)};_AB(_RT.get(id));if(mu){var al=_AL(ev.ipcChannels);nn=_NG();rc={e:ep,u:mu,n:nn,iv:al[0],ev:al[1],l:[],ab:0};_RT.set(id,rc);_TK.set(nn,rc)}else _RT.delete(id);return(_WN?_MJ("("+_LF+")("+_EJ(id)+","+_EJ(mu)+","+ep+","+_EJ(sl)+","+_DT+","+_EJ(nn)+")"):_LF(id,mu,ep,sl,_DT,nn,_HB)).then(rs=>ul?_AK(1,id,ep,ds()):!mu?_AK(0,id,ep,ds(),"missing url"):_LE.get(id)!==ep||rs&&rs.s?(cl(),_AK(1,id,ep,ds())):!rs||!rs.ok?(cl(),_AK(0,id,ep,ds(),rs&&rs.e||"load failed")):_AK(1,id,ep,ds()),er=>{cl();_AK(0,id,ep,ds(),er&&er.message||er)})};
var _HL=ev=>{if(!ev||!_is(ev.pluginId)||typeof ev.epoch!=="number")return _RV();var id=ev.pluginId,pe=_LE.get(id);if(ev.action!=="unload"&&_isL())return _AK(1,id,ev.epoch,0),_RV();if(pe!==undefined&&ev.epoch<=pe)return _AK(1,id,ev.epoch,0),_RV();_LE.set(id,ev.epoch);if(pe!==undefined&&ev.epoch>pe){_AB(_RT.get(id));_WN?_MJ("("+_KE+")("+_EJ(id)+","+ev.epoch+")").catch(_no):_KE(id,ev.epoch)}var nx=(_CH.get(id)||_RV()).then(()=>_RN(ev)),cl=()=>{_CH.get(id)===nx&&_CH.delete(id)};_CH.set(id,nx.then(cl,cl));return nx};
_IR&&_if(_IR.on)&&_IR.on("y7nt:vnext:renderer-lifecycle",(_e,ev)=>_HL(ev));
var _EJ=v=>JSON.stringify(v).replace(/</g,"\\\\u003c").replace(/\\u2028/g,"\\\\u2028").replace(/\\u2029/g,"\\\\u2029"),_H=()=>_DC&&_DC.head&&_if(_DC.createElement)?_DC.head:null,_MW=c=>{if(_WN)return _MJ(c).catch(_no);var h=_H();if(h){try{var s=_DC.createElement("script");s.textContent=c;h.appendChild(s)}catch(_){}}return _RV()},_LM=u=>{if(_WN)void _MW("import("+_EJ(u)+").catch(e=>console.error('[Y7NT]',"+_EJ(u)+",e))");else{var h=_H();if(h){var s=_DC.createElement("script");s.type="module";s.src=u;h.appendChild(s)}}};
var _isS=()=>{var l=_G.location;return l?(l.hash||"").indexOf("#/setting")>=0||(l.pathname||"").indexOf("/setting")>=0:0},_isB=()=>{var l=_G.location;return l?(l.href||"")==="about:blank"||/^#\\/blank(?:[?\\/]|$)/.test(l.hash||"")||(l.pathname||"")==="/blank":0};
var _isL=()=>{if(!_PB)return 0;var l=_G.location;if(!l)return 0;if(!(l.href||"").toLowerCase().indexOf("devtools://"))return 1;var cb=(l.hash||"")+" "+(l.pathname||"")+" "+(l.search||""),tt=_DC&&_DC.title||"";return/(?:image|media)[-_]viewer/i.test(cb)?1:(cb=cb.trim(),/\\/(main|chat|setting|login)/.test(cb)||!cb&&!tt?0:/(?:^|[#\\/?&=_\\s-])(tray|popup|tooltip|notification|splash)(?:$|[#\\/?&=_\\s-])/i.test(cb+" "+tt))};
${rendererEntries.length > 0 ? `var _RS="(function(){try{var g=globalThis,c=g.__y7ntRendererRegistry;if(c&&!c.__y7ntStub)return;g.__y7ntPendingPlugins=g.__y7ntPendingPlugins||[];if(!c)Object.defineProperty(g,'__y7ntRendererRegistry',{value:{__y7ntStub:true,register:function(m){m&&m.slug&&g.__y7ntPendingPlugins.push(m)}},configurable:true,writable:true})}catch(e){}})()";` : ``}
var _LS=()=>!_SU||_SL||!_isS()?0:(_SL=1,_LM(_SU),1),_SI=f=>_if(_G.requestIdleCallback)?_G.requestIdleCallback(f,{timeout:120}):typeof setTimeout==="function"?setTimeout(f,0):f();
${rendererEntries.length > 0 ? `function _IB(si){var bs=_PB?4:_RE.length,ei=Math.min(si+bs,_RE.length),last=ei>=_RE.length;if(_WN){var c="(function(){var p=globalThis.__y7ntRChain||Promise.resolve();";for(var j=si;j<ei;j++){var e=_RE[j],m={slug:e.slug,name:e.name,thumb:e.thumb,pluginPath:e.pluginPath};c+="p=p.then(function(){return import("+_EJ(e.rendererUrl)+").then(function(mod){var r=globalThis.__y7ntRendererRegistry,m="+_EJ(m)+";m.module=mod;var a=globalThis.__y7ntRenderers||(globalThis.__y7ntRenderers=new Map());if(!a.has(m.slug)){var t=mod&&typeof mod.activate==='function'?mod:(mod&&mod.default&&typeof mod.default.activate==='function'?mod.default:null);if(t){var rc={m:mod,e:0};a.set(m.slug,rc);try{var rv=t.activate(),sd=function(v){if(rc.d===void 0)rc.d=typeof v==='function'?v:(v&&typeof v.dispose==='function'?function(){return v.dispose();}:0);};if(rv&&typeof rv.then==='function')rv.then(sd,function(er){console.error('[Y7NT renderer activate]',m.slug,er);});else sd(rv);}catch(er){console.error('[Y7NT renderer activate]',m.slug,er);}}}if(r&&typeof r.register==='function'){r.register(m);}}).catch(function(err){console.error('[Y7NT renderer]',"+_EJ(e.rendererUrl)+",err);});});";}c+=last?"var d=function(){if(globalThis.__y7ntRChain===p)globalThis.__y7ntRChain=undefined;};globalThis.__y7ntRChain=p;p.then(d,d);})();":"globalThis.__y7ntRChain=p;})();";void _MW(c);}else{var h=_H();if(h){for(var k=si;k<ei;k++){var s=_DC.createElement("script");s.type="module";s.async=false;s.src=_RE[k].rendererUrl;h.appendChild(s);}}}if(!last)_SI(function(){_IB(ei);});}
function _SRN(){if(_RL||!_RE.length)return;_RL=1;_RD=0;void _MW(_RS);_IB(0);}` : `function _SRN(){}`}
var _SK=!!(_isL()||_PB&&_isB()),_HMH=()=>{if(_HM||!_IR||!_if(_IR.invoke))return;_HM=1;_I("y7nt:vnext:renderer-manifest").then(ls=>{_A(ls)&&ls.forEach(m=>{m&&_is(m.pluginId)&&_is(m.url)&&_HL({action:"load",pluginId:m.pluginId,url:m.url,epoch:m.epoch||0,ipcChannels:m.ipcChannels,legacyStyleSelectors:m.legacyStyleSelectors})})}).catch(_no)};
function _ACT(){if(_PB&&_isB()||_isL())return 0;_HMH();_VH&&!_VL&&_MW(_VH);_VU&&!_VL?(_VL=1,_MW(_VU)):_VH&&!_VL&&(_VL=1);_SU?_LS():_SC&&!_SL&&(_SL=1,_MW(_SC));if(!_RL&&_RE.length){if(_PB&&_DC&&_DC.visibilityState==="hidden"&&_if(_DC.addEventListener)){if(!_RD){_RD=1;var rv=()=>_if(_DC.removeEventListener)&&_DC.removeEventListener("visibilitychange",ov),ov=()=>{if(_DC.visibilityState!=="hidden"){rv();!_isB()&&!_isL()?_SRN():_RD=0}};_DC.addEventListener("visibilitychange",ov);_if(_G.addEventListener)&&_G.addEventListener("pagehide",rv,{once:true})}}else _SRN()}return 1}
function _ARL(){if(_RA||!_if(_G.addEventListener))return;_RA=1;var n=_G.navigation,ks="hashchange,popstate,pagehide,beforeunload".split(","),c=(m,t,e,f,o)=>{try{t&&_if(t[m])&&t[m](e,f,o)}catch(_){}},dt=()=>{if(!_RA)return;_RA=0;ks.forEach((e,i)=>c("removeEventListener",_G,e,i<2?onR:dt));c("removeEventListener",n,"navigatesuccess",onR)},onR=()=>{void _ACT();(_RL||!_RE.length)&&(!_SU||_SL)&&dt()};ks.forEach((e,i)=>c("addEventListener",_G,e,i<2?onR:dt,i>1?{once:true}:void 0));c("addEventListener",n,"navigatesuccess",onR)}
function _INJ(){void _MW("try{globalThis.__y7ntBootMeta=Object.freeze("+_EJ(_M)+");}catch(_){}");void _ACT();(!_RL&&_RE.length||_SU&&!_SL)&&_ARL()}
_DC&&(_DC.readyState==="loading"&&_if(_DC.addEventListener)?_DC.addEventListener("DOMContentLoaded",_INJ,{once:true}):_INJ());
_DF(Symbol.for("y7nt.preload.report"),_O({executedPreloads:_O(_EX),rendererUrls:_O(_RU.slice()),errors:_O(_PE),vueHelperInstalled:Boolean(_VU),settingsUiLazy:Boolean(_SU),perfBoost:_PB,skippedLightweight:_SK,bootMeta:_M}));
})();
`;
  return rawBundle;
}

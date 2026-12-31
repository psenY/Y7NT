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

  const preloadEntries = options.plugins
    .filter((p) => typeof p.preloadSource === "string" && p.preloadSource.length > 0)
    .map(
      (p) => `{slug:${escapeScriptJson(p.slug)},filename:${escapeScriptJson(p.filename ?? "")},dirname:${escapeScriptJson(p.dirname ?? p.pluginPath ?? "")},run:function(require,module,exports,__filename,__dirname,LiteLoader){\n${p.preloadSource}\n}}`,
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
    ? `(function(){if(globalThis.__y7ntVueMountRegistry)return;var m=new Map(),q=1;function u(id){var r=m.get(id);if(!r)return false;m.delete(id);try{if(typeof r.unmount==="function")r.unmount();}catch(_){}var a=r.el&&r.el.__VUE__;if(Array.isArray(a)){var i=a.indexOf(r.comp);if(i>=0)a.splice(i,1);}return true;}globalThis.__y7ntVueMountRegistry=Object.freeze({mount:function(el,c,f){var id="y7nt-vue-"+(q++);if(el){if(!Array.isArray(el.__VUE__))el.__VUE__=[];if(el.__VUE__.indexOf(c)<0)el.__VUE__.push(c);}m.set(id,{el:el,comp:c,unmount:f});return id;},unmount:u,unmountAll:function(){var ks=Array.from(m.keys());for(var i=0;i<ks.length;i++)u(ks[i]);return ks.length;},size:function(){return m.size;}});})();`
    : "";

  const rawBundle = `/* Y7NT preload (0 XHR, 0 sendSync) */
(function(){
"use strict";
var _K=Symbol.for(${escapeScriptJson(PRELOAD_GUARD_SYMBOL_KEY)}),_G=typeof globalThis==="object"&&globalThis!==null?globalThis:window;
if(_G[_K])return;
Object.defineProperty(_G,_K,{value:true,enumerable:false,configurable:true,writable:false});
var _M=Object.freeze(${escapeScriptJson(bootMeta)});
try{_G.__y7ntBootMeta=_M;}catch(_){}
function _F(v){if(typeof v!=="object"||v===null||Object.isFrozen(v))return v;Object.freeze(v);var k=Object.keys(v);for(var i=0;i<k.length;i++)_F(v[k[i]]);return v;}
var _R=typeof require==="function"?require:undefined,_E=null;
if(_R){try{_E=_R("electron");}catch(_){_E=null;}}
if(!_E&&typeof electron==="object"&&electron!==null)_E=electron;
var _IR=_E&&_E.ipcRenderer,_CB=_E&&_E.contextBridge,_WU=_E&&_E.webUtils,_WF=_E&&_E.webFrame,_EK=new Set();
function _X(k,v){if(_EK.has(k))return;_EK.add(k);if(_CB&&typeof _CB.exposeInMainWorld==="function"){try{_CB.exposeInMainWorld(k,v);return;}catch(_){}}try{Object.defineProperty(_G,k,{value:v,writable:false,configurable:true,enumerable:true});}catch(_){}}
var _P=${escapeScriptJson(prefix)};
function _I(ch){var a=Array.prototype.slice.call(arguments,1);if(!_IR||typeof _IR.invoke!=="function")return Promise.reject(new Error("Y7NT IPC unavailable"));return _IR.invoke.apply(_IR,[ch].concat(a));}
function _GP(f){return _WU&&typeof _WU.getPathForFile==="function"?_WU.getPathForFile(f):"";}
var _D=${escapeScriptJson(options.liteLoaderData)};
var _LL=_F({versions:_D.versions,os:_D.os,package:_D.package,path:_D.path,plugins:_D.plugins,api:{config:{get:function(s,d){return _I(_P+"config:get",s,d||{});},set:function(s,c){return _I(_P+"config:set",s,c);}},plugin:{install:function(p){return _I(_P+"plugin:install",p);},delete:function(s,f,n){return _I(_P+"plugin:delete",s,f,Boolean(n));},uninstall:function(s,r){return _I(_P+"plugin:uninstall",s,Boolean(r));},disable:function(s,d){return _I(_P+"plugin:disable",s,d);}},openExternal:function(u){return _I(_P+"shell:openExternal",u);},openPath:function(t){return _I(_P+"shell:openPath",t);},getPathForFile:_GP}});
var _YB=_F({version:_M.version,mode:_M.mode,versions:_D.versions,invoke:function(){return _I.apply(null,arguments);},getPathForFile:_GP,webUtils:{getPathForFile:_GP},settings:{getState:function(){return _I("y7nt:settings:getState");},getRouterToken:function(){return _I("y7nt:settings:getRouterToken");},togglePlugin:function(s,e){return _I("y7nt:settings:togglePlugin",s,Boolean(e));},openPath:function(k){return _I("y7nt:settings:openPath",k);},installPlugin:function(p){return _I("y7nt:settings:installPlugin",p);},deletePlugin:function(s,d){return _I("y7nt:settings:deletePlugin",s,Boolean(d));},updateConfig:function(p){return _I("y7nt:settings:updateConfig",p);}},perf:{getMetrics:function(){return _I("y7nt:settings:getPerfMetrics");}}});
_X("LiteLoader",_LL);_X("y7nt",_YB);
var _SE=_E?{contextBridge:{exposeInMainWorld:_X},ipcRenderer:_IR,webUtils:_WU,webFrame:_WF}:undefined;
function _SR(id){if(id==="electron")return _SE;if(_R)return _R(id);throw new Error("Module unavailable: "+id);}
function _RR(b,r){if(!b)return r;var sp=b.indexOf("\\\\")>=0?"\\\\":"/",ps=b.replace(/\\\\/g,"/").split("/"),ad=r.replace(/\\\\/g,"/").split("/");for(var k=0;k<ad.length;k++){var g=ad[k];if(!g||g===".")continue;if(g===".."){if(ps.length>1)ps.pop();}else ps.push(g);}return ps.join(sp);}
var _PP=[\n${preloadEntries}\n],_PE=[],_EX=[];
for(var i=0;i<_PP.length;i++){var _p=_PP[i],_m={exports:{}};try{(function(d){_p.run(function(id){return typeof id==="string"&&(id.indexOf("./")===0||id.indexOf("../")===0)&&d?_SR(_RR(d,id)):_SR(id);},_m,_m.exports,_p.filename,_p.dirname,_LL);})(_p.dirname);_EX.push(_p.slug);}catch(e){_PE.push({slug:_p.slug,message:e&&e.message?String(e.message):String(e)});if(typeof console==="object"&&console&&typeof console.error==="function")console.error("[Y7NT preload]",_p.slug,e);}}
var __rendererEntries = ${escapeScriptJson(rendererEntries)};
var _RU=${escapeScriptJson(rendererUrls)},_VH=${escapeScriptJson(options.vueHookSource ?? "")},_VU=${escapeScriptJson(vueHelperSnippet)},_SU=${escapeScriptJson(settingsUiUrl ?? "")},_SC=${escapeScriptJson(settingsUiSnippet)},_PB=${escapeScriptJson(perfBoost)},_SL=false,_RL=false,_RD=false,_VL=false,_RA=false;
function _MW(c){if(_WF&&typeof _WF.executeJavaScript==="function"){try{return Promise.resolve(_WF.executeJavaScript(c,false));}catch(_){}}if(typeof document==="object"&&document&&document.head&&typeof document.createElement==="function"){try{var s=document.createElement("script");s.textContent=c;document.head.appendChild(s);}catch(_){}}return Promise.resolve(undefined);}
function _LM(u){if(_WF&&typeof _WF.executeJavaScript==="function")void _MW("import("+JSON.stringify(u)+").catch(function(e){console.error('[Y7NT]',"+JSON.stringify(u)+",e);});");else if(typeof document==="object"&&document&&document.head&&typeof document.createElement==="function"){var s=document.createElement("script");s.type="module";s.src=u;document.head.appendChild(s);}}
function _isS(){var l=_G.location;return l?(l.hash||"").indexOf("#/setting")>=0||(l.pathname||"").indexOf("/setting")>=0:false;}
function _isB(){var l=_G.location;if(!l)return false;var h=l.href||"",hs=l.hash||"",pn=l.pathname||"";return h==="about:blank"||hs==="#/blank"||hs.indexOf("#/blank?")===0||hs.indexOf("#/blank/")===0||pn==="/blank";}
function _isL(){if(!_PB)return false;var l=_G.location;if(!l)return false;var hr=(l.href||"").toLowerCase(),hs=l.hash||"",pn=l.pathname||"",sr=l.search||"",tt=typeof document==="object"&&document&&document.title||"";if(hr.indexOf("devtools://")===0)return true;var mv=/(?:image[-_]viewer|media[-_]viewer)/i;if(mv.test(pn)||mv.test(hs)||mv.test(sr))return true;var cb=(hs+" "+pn+" "+sr).trim();if(cb.indexOf("/main")>=0||cb.indexOf("/chat")>=0||cb.indexOf("/setting")>=0||cb.indexOf("/login")>=0)return false;if(!cb&&!tt)return false;var re=/(?:^|[#\\/?&=_-])(tray|popup|tooltip|notification|splash)(?:$|[#\\/?&=_-])/i;return re.test(hs)||re.test(pn)||re.test(sr)||re.test(tt);}
var _RS="(function(){try{var g=globalThis,c=g.__y7ntRendererRegistry;if(c&&!c.__y7ntStub)return;g.__y7ntPendingPlugins=g.__y7ntPendingPlugins||[];if(!c)Object.defineProperty(g,'__y7ntRendererRegistry',{value:{__y7ntStub:true,register:function(m){m&&m.slug&&g.__y7ntPendingPlugins.push(m)}},configurable:true,writable:true})}catch(e){}})()";
function _LS(){if(!_SU||_SL||!_isS())return false;_SL=true;_LM(_SU);return true;}
function _SI(f){if(typeof _G.requestIdleCallback==="function")_G.requestIdleCallback(f,{timeout:120});else if(typeof setTimeout==="function")setTimeout(f,0);else f();}
function _IB(si){var bs=_PB?4:__rendererEntries.length,ei=Math.min(si+bs,__rendererEntries.length),last=ei>=__rendererEntries.length;if(_WF&&typeof _WF.executeJavaScript==="function"){var c="(function(){var p=globalThis.__y7ntRChain||Promise.resolve();";for(var j=si;j<ei;j++){var e=__rendererEntries[j],m={slug:e.slug,name:e.name,thumb:e.thumb,pluginPath:e.pluginPath};c+="p=p.then(function(){return import("+JSON.stringify(e.rendererUrl)+").then(function(mod){var r=globalThis.__y7ntRendererRegistry;if(r&&typeof r.register==='function'){var m="+JSON.stringify(m)+";m.module=mod;r.register(m);}}).catch(function(err){console.error('[Y7NT renderer]',"+JSON.stringify(e.rendererUrl)+",err);});});";}c+=last?"var d=function(){if(globalThis.__y7ntRChain===p)globalThis.__y7ntRChain=undefined;};globalThis.__y7ntRChain=p;p.then(d,d);})();":"globalThis.__y7ntRChain=p;})();";void _MW(c);}else if(typeof document==="object"&&document&&document.head&&typeof document.createElement==="function"){for(var k=si;k<ei;k++){var s=document.createElement("script");s.type="module";s.async=false;s.src=__rendererEntries[k].rendererUrl;document.head.appendChild(s);}}if(!last)_SI(function(){_IB(ei);});}
function _SRN(){if(_RL||!__rendererEntries.length)return;_RL=true;_RD=false;void _MW(_RS);_IB(0);}
var _SK=_isL()||(_PB&&_isB());
function _ACT(){if((_PB&&_isB())||_isL())return false;if(_VH&&!_VL)void _MW(_VH);if(_VU&&!_VL){_VL=true;void _MW(_VU);}else if(_VH&&!_VL)_VL=true;if(_SU)void _LS();else if(_SC&&!_SL){_SL=true;void _MW(_SC);}if(!_RL&&__rendererEntries.length>0){if(_PB&&typeof document==="object"&&document&&document.visibilityState==="hidden"&&typeof document.addEventListener==="function"){if(!_RD){_RD=true;var ov=function(){if(document.visibilityState==="hidden")return;if(typeof document.removeEventListener==="function")document.removeEventListener("visibilitychange",ov);if(!_isB()&&!_isL())_SRN();else _RD=false;};document.addEventListener("visibilitychange",ov);if(typeof _G.addEventListener==="function")_G.addEventListener("pagehide",function(){if(typeof document.removeEventListener==="function")document.removeEventListener("visibilitychange",ov);},{once:true});}}else _SRN();}return true;}
function _ARL(){if(_RA||typeof _G.addEventListener!=="function")return;_RA=true;var nv=_G.navigation,dt=function(){if(!_RA)return;_RA=false;if(typeof _G.removeEventListener==="function"){_G.removeEventListener("hashchange",onR);_G.removeEventListener("popstate",onR);_G.removeEventListener("pagehide",dt);_G.removeEventListener("beforeunload",dt);}if(nv&&typeof nv.removeEventListener==="function"){try{nv.removeEventListener("navigatesuccess",onR);}catch(_){}}},onR=function(){void _ACT();if((_RL||!__rendererEntries.length)&&(!_SU||_SL))dt();};_G.addEventListener("hashchange",onR);_G.addEventListener("popstate",onR);_G.addEventListener("pagehide",dt,{once:true});_G.addEventListener("beforeunload",dt,{once:true});if(nv&&typeof nv.addEventListener==="function"){try{nv.addEventListener("navigatesuccess",onR);}catch(_){}}}
function _INJ(){void _MW("try{globalThis.__y7ntBootMeta=Object.freeze("+JSON.stringify(_M)+");}catch(_){}");void _ACT();if((!_RL&&__rendererEntries.length>0)||(_SU&&!_SL))_ARL();}
if(typeof document==="object"&&document!==null){if(document.readyState==="loading"&&typeof document.addEventListener==="function")document.addEventListener("DOMContentLoaded",_INJ,{once:true});else _INJ();}
Object.defineProperty(_G,Symbol.for("y7nt.preload.report"),{value:Object.freeze({executedPreloads:Object.freeze(_EX),rendererUrls:Object.freeze(_RU.slice()),errors:Object.freeze(_PE),vueHelperInstalled:Boolean(_VU),settingsUiLazy:Boolean(_SU),perfBoost:_PB,skippedLightweight:_SK,bootMeta:_M}),enumerable:false,configurable:true,writable:false});
})();
`;
  return rawBundle;
}

/**
 * Standalone clean-room MIT Vue 3 component lifecycle hook for Electron's
 * renderer main world (`#/main`, `#/chat`, and `#/setting`).
 *
 * Independent of lazy `settings-ui.js`. Zero Node imports, zero network
 * requests, zero `setInterval`, zero `XMLHttpRequest`, zero `sendSync`.
 * Idempotent via `Symbol.for("y7nt.vue.hook.installed")`.
 */

export function serializeVueHookSource(): string {
  return `(function(){
"use strict";
var r=typeof globalThis==="object"&&globalThis?globalThis:window;
var g=Symbol.for("y7nt.vue.hook.installed");
if(r[g])return;
Object.defineProperty(r,g,{value:true,enumerable:false,configurable:true,writable:false});
var mSet=r.__y7ntVueMountListeners instanceof Set?r.__y7ntVueMountListeners:(r.__y7ntVueMountListeners=new Set());
var uSet=r.__y7ntVueUnmountListeners instanceof Set?r.__y7ntVueUnmountListeners:(r.__y7ntVueUnmountListeners=new Set());
function host(n){var H=typeof r.HTMLElement==="function"?r.HTMLElement:null,e=n;while(e){if(H?e instanceof H:e.nodeType===1)return e;e=e.parentElement||e.parentNode||(e.nodeType===11&&e.host?e.host:null)||null;}return null;}
function addC(c){var e=c&&c.vnode&&c.vnode.el?host(c.vnode.el):null;if(!e)return null;if(!Array.isArray(e.__VUE__))e.__VUE__=[];if(e.__VUE__.indexOf(c)<0)e.__VUE__.push(c);if(e.classList&&e.classList.add)e.classList.add("vue-component");return e;}
function delC(e,c){if(!e||!Array.isArray(e.__VUE__))return;var i=e.__VUE__.indexOf(c);if(i>=0)e.__VUE__.splice(i,1);if(e.__VUE__.length===0&&e.classList&&e.classList.remove)e.classList.remove("vue-component");}
function call(fn,c){try{fn(c);}catch(_){}}
function emit(k,c){
var reg=r.__y7ntRendererRegistry,rk=k?"dispatchVueMount":"dispatchVueUnmount";
if(reg&&typeof reg[rk]==="function"){call(function(x){reg[rk](x);},c);return;}
var s=k?mSet:uSet,hk=k?"onVueComponentMount":"onVueComponentUnmount";
s.forEach(function(fn){if(typeof fn==="function")call(fn,c);});
var p=r.__y7ntPendingPlugins;
if(Array.isArray(p)){for(var i=0;i<p.length;i++){var fn=p[i]&&p[i].module&&p[i].module[hk];if(typeof fn==="function"&&!s.has(fn))call(fn,c);}}
}
function dM(c){emit(1,c);}function dU(c){emit(0,c);}
r.__y7ntVueHookDispatch={mount:dM,unmount:dU};
function watchProp(obj,flag,prop,onTrue){
if(!obj||obj[flag])return;
try{Object.defineProperty(obj,flag,{value:true,enumerable:false,configurable:true});}catch(_){return;}
var d=Object.getOwnPropertyDescriptor(obj,prop);
if(d&&d.configurable===false)return;
var og=d&&typeof d.get==="function"?d.get:null,os=d&&typeof d.set==="function"?d.set:null;
var v=og?og.call(obj):obj[prop],fired=false;
try{Object.defineProperty(obj,prop,{configurable:true,enumerable:d?!!d.enumerable:true,
get:function(){return og?og.call(this):v;},
set:function(n){v=n;if(os)os.call(this,n);if(!fired&&n){fired=true;onTrue(n);}}});}catch(_){}
}
function watchUnmount(c,ref){watchProp(c,"__y7ntUnmountWatched","isUnmounted",function(){delC(ref.el||host(c.vnode&&c.vnode.el),c);dU(c);});}
function watchMount(c){if(!c||!c.vnode)return;var ref={el:null};watchProp(c.vnode,"__y7ntElWatched","el",function(){ref.el=addC(c);watchUnmount(c,ref);dM(c);});}
var pg=Symbol.for("y7nt.vue.proxy.hooked");
if(r[pg]||typeof r.Proxy!=="function")return;
var P=r.Proxy;
try{
r.Proxy=new P(P,{construct:function(t,a,nt){
try{var f=a&&a[0],c=f&&typeof f==="object"?f._:null;
if(c&&typeof c.uid==="number"&&c.uid>=0){
if(c.vnode&&c.vnode.el){var e=addC(c);watchUnmount(c,{el:e});dM(c);}else{watchMount(c);}
}}catch(_){}
return Reflect.construct(t,a,nt);}});
Object.defineProperty(r,pg,{value:true,enumerable:false,configurable:true});
}catch(_){}
})();`;
}

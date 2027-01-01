import { describe, it } from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { serializeSettingsUiSource } = require("../dist/electron/index.cjs");

function createDom({ hash = "#/setting", pathname = "/setting/settings/common" } = {}) {
  const registry = new Map();
  const observers = [];
  const docListeners = new Map();
  const calls = [];
  const clipboard = [];
  const openExternal = [];

  class MockClassList {
    constructor(el) { this._el = el; this._s = new Set(); }
    _from(v) { this._s = new Set(String(v || "").split(/\s+/).filter(Boolean)); }
    _to() { this._el._attrs.set("class", [...this._s].join(" ")); }
    add(...ns) { for (const n of ns) if (n) this._s.add(n); this._to(); }
    remove(...ns) { for (const n of ns) this._s.delete(n); this._to(); }
    toggle(n, f) { const x = f === undefined ? !this._s.has(n) : Boolean(f); x ? this._s.add(n) : this._s.delete(n); this._to(); return x; }
    contains(n) { return this._s.has(n); }
  }

  class MockTarget {
    constructor() { this._l = new Map(); }
    addEventListener(t, fn) { if (!this._l.has(t)) this._l.set(t, []); this._l.get(t).push(fn); }
    removeEventListener(t, fn) { const a = this._l.get(t); if (a) this._l.set(t, a.filter((f) => f !== fn)); }
    dispatchEvent(ev = {}) {
      if (!ev.target) ev.target = this;
      ev.currentTarget = this;
      if (!ev.preventDefault) ev.preventDefault = () => {};
      if (!ev.stopPropagation) ev.stopPropagation = () => {};
      for (const fn of [...(this._l.get(ev.type) || [])]) fn.call(this, ev);
      if (ev.bubbles && this.parentElement) this.parentElement.dispatchEvent(ev);
      return true;
    }
    click() { this.dispatchEvent({ type: "click", bubbles: true, target: this }); }
    focus() { document.activeElement = this; }
  }

  function matchSel(el, sel) {
    if (!el || el.nodeType !== 1) return false;
    const parts = sel.trim().split(/\s+/);
    if (parts.length > 1) {
      if (!matchSel(el, parts[parts.length - 1])) return false;
      const rest = parts.slice(0, -1).join(" ");
      let p = el.parentElement;
      while (p) { if (matchSel(p, rest)) return true; p = p.parentElement; }
      return false;
    }
    let s = parts[0];
    const notM = s.indexOf(":not(");
    if (notM >= 0 && s.endsWith(")")) {
      if (matchSel(el, s.slice(notM + 5, -1))) return false;
      s = s.slice(0, notM);
    }
    const attrs = [];
    s = s.replace(/\[([^\]=]+)(?:="([^"]*)")?\]/g, (_, k, v) => { attrs.push([k, v]); return ""; });
    const classes = [];
    s = s.replace(/\.([a-zA-Z0-9_-]+)/g, (_, c) => { classes.push(c); return ""; });
    const idM = s.match(/#([a-zA-Z0-9_-]+)/);
    s = s.replace(/#[a-zA-Z0-9_-]+/g, "");
    const tag = s.trim();
    if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
    if (idM && el.id !== idM[1]) return false;
    for (const c of classes) if (!el.classList.contains(c)) return false;
    for (const [k, v] of attrs) {
      if (!el.hasAttribute(k)) return false;
      if (v !== undefined && el.getAttribute(k) !== v) return false;
    }
    return true;
  }

  class MockEl extends MockTarget {
    constructor(tag = "div") {
      super();
      this.nodeType = 1;
      this.tagName = tag.toUpperCase();
      this._attrs = new Map();
      this.classList = new MockClassList(this);
      this.children = [];
      this.childNodes = [];
      this.parentElement = null;
      this.parentNode = null;
      this.style = { setProperty() {}, getPropertyValue() { return ""; } };
      this.shadowRoot = null;
      this._tc = "";
      this._ih = "";
      this.isConnected = true;
      this.value = "";
      this.checked = false;
      this.disabled = false;
    }
    get id() { return this.getAttribute("id") || ""; }
    set id(v) { this.setAttribute("id", v); }
    get className() { return this.getAttribute("class") || ""; }
    set className(v) { this.setAttribute("class", v); this.classList._from(v); }
    get textContent() {
      return this.childNodes.length === 0 ? this._tc : this._tc + this.childNodes.map((c) => c.textContent || "").join("");
    }
    set textContent(v) { this._tc = v == null ? "" : String(v); this.children = []; this.childNodes = []; }
    get innerHTML() { return this._ih; }
    set innerHTML(v) {
      this._ih = String(v || "");
      this.children = [];
      this.childNodes = [];
      const re = /<(h1|h2|input|ul|div|button|span|slot|setting-item|svg)([^>]*)>/gi;
      let m;
      while ((m = re.exec(this._ih)) !== null) {
        const ch = createEl(m[1]);
        const cm = (m[2] || "").match(/class="([^"]+)"/);
        if (cm) ch.className = cm[1];
        this.appendChild(ch);
      }
    }
    attachShadow() {
      if (!this.shadowRoot) { this.shadowRoot = new MockEl("#shadow-root"); this.shadowRoot.adoptedStyleSheets = []; }
      return this.shadowRoot;
    }
    setAttribute(k, v) {
      const p = this._attrs.get(k);
      this._attrs.set(k, String(v));
      if (k === "class") this.classList._from(v);
      if (this.attributeChangedCallback && p !== String(v)) this.attributeChangedCallback(k, p, String(v));
    }
    getAttribute(k) { return this._attrs.has(k) ? this._attrs.get(k) : null; }
    hasAttribute(k) { return this._attrs.has(k); }
    removeAttribute(k) {
      const p = this._attrs.get(k);
      this._attrs.delete(k);
      if (k === "class") this.classList._from("");
      if (this.attributeChangedCallback && p !== undefined) this.attributeChangedCallback(k, p, null);
    }
    toggleAttribute(k, f) { const n = f === undefined ? !this.hasAttribute(k) : Boolean(f); n ? this.setAttribute(k, "") : this.removeAttribute(k); return n; }
    appendChild(c) { if (!c) return c; c.parentElement = this; c.parentNode = this; this.children.push(c); this.childNodes.push(c); if (c.connectedCallback) c.connectedCallback(); return c; }
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter((x) => x !== this);
        this.parentElement.childNodes = this.parentElement.childNodes.filter((x) => x !== this);
      }
      if (this.disconnectedCallback) this.disconnectedCallback();
    }
    closest(s) { let c = this; while (c) { if (matchSel(c, s)) return c; c = c.parentElement; } return null; }
    querySelector(s) { return this.querySelectorAll(s)[0] || null; }
    querySelectorAll(s) {
      const out = [];
      const walk = (n) => {
        for (const ch of n.children) {
          for (const part of s.split(",")) if (matchSel(ch, part)) { out.push(ch); break; }
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    cloneNode(deep) {
      const cp = createEl(this.tagName.toLowerCase());
      for (const [k, v] of this._attrs) cp.setAttribute(k, v);
      cp._tc = this._tc;
      if (deep) for (const ch of this.children) cp.appendChild(ch.cloneNode(true));
      return cp;
    }
  }

  function createEl(tag) {
    const C = registry.get(tag.toLowerCase());
    if (C) { const i = new C(); i.tagName = tag.toUpperCase(); return i; }
    return new MockEl(tag);
  }

  class MockObs {
    constructor(cb) { this.cb = cb; this.active = false; this.disconnected = false; observers.push(this); }
    observe(t) { this.target = t; this.active = true; this.disconnected = false; }
    disconnect() { this.active = false; this.disconnected = true; }
    trigger() { if (this.active) this.cb([], this); }
  }

  const head = createEl("head");
  const body = createEl("body");
  const docEl = createEl("html");
  docEl.appendChild(head);
  docEl.appendChild(body);
  const document = {
    readyState: "complete",
    documentElement: docEl,
    head,
    body,
    activeElement: null,
    createElement: createEl,
    getElementById: (id) => docEl.querySelector(`#${id}`),
    querySelector: (s) => docEl.querySelector(s),
    querySelectorAll: (s) => docEl.querySelectorAll(s),
    addEventListener: (t, fn) => { if (!docListeners.has(t)) docListeners.set(t, []); docListeners.get(t).push(fn); },
    removeEventListener: (t, fn) => { const a = docListeners.get(t); if (a) docListeners.set(t, a.filter((f) => f !== fn)); },
    dispatchKey: (ev) => { for (const fn of [...(docListeners.get("keydown") || [])]) fn(ev); },
  };

  let statePayload = {};
  let marketHandler = async () => ({ ok: true, entries: [] });
  let updatesPayload = { ok: true, updates: [] };
  let marketSettings = { autoCheckUpdates: true, mirrorPreset: "direct", mirrorPrefix: "", autoFallbackMirror: true };

  const sandbox = {
    console, Symbol, Object, Array, Set, Map, Promise, Error, JSON, URL, Reflect, Proxy, Date, RegExp, Number, Math, String, Boolean, parseInt,
    setTimeout: () => 1,
    clearTimeout: () => {},
    HTMLElement: MockEl,
    CustomEvent: class { constructor(t, init = {}) { this.type = t; this.detail = init.detail; } },
    MutationObserver: MockObs,
    CSSStyleSheet: class { replaceSync(t) { this.cssText = t; } },
    customElements: { define: (k, c) => registry.set(k, c), get: (k) => registry.get(k) },
    location: { hash, pathname },
    navigator: { clipboard: { writeText: async (t) => { clipboard.push(t); } } },
    document,
    addEventListener: () => {},
    removeEventListener: () => {},
    LiteLoader: { api: { openExternal: (u) => openExternal.push(u) } },
    y7nt: {
      invoke: async (ch, ...args) => {
        calls.push({ ch, args });
        if (ch === "y7nt:settings:setPluginConfig") return { ok: true };
        if (ch === "y7nt:settings:disableConflicts") return { ok: true, disabled: ["old-plugin"], requiresRestart: true };
        if (ch === "y7nt:market:list" || ch === "y7nt:market:refresh") return marketHandler(ch, args);
        if (ch === "y7nt:market:getSettings") return { ok: true, settings: marketSettings };
        if (ch === "y7nt:market:setSettings") { marketSettings = { ...marketSettings, ...(args[0] || {}) }; return { ok: true, settings: marketSettings }; }
        if (ch === "y7nt:market:checkUpdates") return updatesPayload;
        if (ch === "y7nt:market:install") return { ok: true, id: args[0], version: "0.2.0" };
        return { ok: true };
      },
      settings: {
        getState: async () => statePayload,
        deletePlugin: async (slug, opts) => { calls.push({ ch: "deletePlugin", args: [slug, opts] }); return { ok: true }; },
        togglePlugin: async (slug, en) => { calls.push({ ch: "togglePlugin", args: [slug, en] }); return { ok: true }; },
        updateConfig: async () => ({ ok: true }),
      },
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;

  const mountDom = () => {
    const tab = createEl("div"); tab.classList.add("setting-tab");
    const nav = createEl("div"); nav.classList.add("nav-bar");
    const item = createEl("div"); item.classList.add("nav-item");
    item.appendChild(createEl("div")).className = "q-icon";
    item.appendChild(createEl("div")).className = "name";
    nav.appendChild(item); tab.appendChild(nav);
    const main = createEl("div"); main.classList.add("setting-main");
    main.appendChild(createEl("div")).className = "setting-title";
    const content = createEl("div"); content.classList.add("setting-main__content");
    content.appendChild(createEl("div")).className = "q-scroll-view";
    main.appendChild(content);
    body.appendChild(tab); body.appendChild(main);
  };

  return {
    sandbox, document, observers, calls, clipboard, openExternal, mountDom,
    setState: (s) => { statePayload = s; },
    setMarketHandler: (fn) => { marketHandler = fn; },
    setUpdates: (u) => { updatesPayload = u; },
    getMarketSettings: () => marketSettings,
    run: () => vm.runInNewContext(serializeSettingsUiSource(), sandbox),
    flush: async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); },
  };
}

describe("w3-ui/security-copy-and-budget", () => {
  it("reports exact bytes, parses as valid ES2020, and avoids forbidden APIs and Y7NT 官方", () => {
    const src = serializeSettingsUiSource();
    const raw = Buffer.byteLength(src, "utf8");
    const gz = zlib.gzipSync(Buffer.from(src, "utf8")).length;
    console.log(`[w3-ui] settings-ui size: ${raw} B raw (${(raw / 1024).toFixed(2)} KB) / ${gz} B gz (${(gz / 1024).toFixed(2)} KB)`);
    assert.ok(raw < 140 * 1024, `Expected < 140 KB raw, got ${raw} B`);
    assert.ok(gz < 42 * 1024, `Expected < 42 KB gz, got ${gz} B`);
    assert.doesNotThrow(() => new Function(src));
    assert.equal(/XMLHttpRequest/i.test(src), false);
    assert.equal(/\.sendSync\s*\(/.test(src), false);
    assert.equal(/\bsetInterval\s*\(/.test(src), false);
    assert.equal(src.includes("Y7NT 官方"), false);
    assert.equal(src.includes("Y7NT官方"), false);
    assert.equal(src.includes("官方仓库插件"), true);
    assert.equal(src.includes("同时清理插件数据与已授权权限"), true);
    // Opaque select option & var(--dg) error color
    assert.match(src, /\.y7nt-cfg-select option\{background:var\(--t-bg,#fff\)/);
    assert.match(src, /\.y7nt-cfg-err\{color:var\(--dg\)/);
    // Responsive overflow guards for narrow (~800px) QQNT Settings panes
    assert.match(src, /min-width:0/);
    assert.match(src, /overflow-x:hidden/);
    assert.match(src, /container-type:inline-size/);
    assert.match(src, /@container \(max-width:620px\)/);
    assert.match(src, /\.y7nt-badge\{[^}]*max-width:100%[^}]*text-overflow:ellipsis/);
  });
});

describe("w3-ui/features-and-a11y", () => {
  it("renders vNext settingsPages safely, delete checkbox, pendingRestart, replaces/conflicts chips, and guarded batch disable", async () => {
    const env = createDom();
    env.setState({
      y7ntVersion: "1.0.0",
      mode: "gui",
      securityProfile: "safe",
      versions: { electron: "40.0.0", chrome: "132.0.0", node: "22.0.0" },
      permissions: {
        kernelGrantsActive: false,
        grants: [
          { id: "p-elev", name: "Elev", tier: "elevated", version: "1.0.0", granted: ["network:external"] },
          { id: "p-kern", name: "Kern", tier: "kernel", version: "1.0.0", granted: ["native:read"] },
        ],
      },
      conflicts: [{ vnextId: "vnext-a", vnextName: "VNext A", replacesSlug: "old-plugin", replacesName: "Old Plugin" }],
      settingsPages: [
        {
          id: "ext-page",
          pluginId: "vnext-a",
          title: "扩展页面",
          order: 1,
          icon: "<script>alert(1)</script>",
          pageUrl: "https://example.com/docs",
          fields: [
            { key: "token", label: "令牌", type: "string", minLength: 3, maxLength: 6, pattern: "^[a-z]+$", secret: true },
          ],
        },
      ],
      plugins: [
        {
          slug: "vnext-a",
          name: "VNext A",
          version: "1.0.0",
          pluginFormat: "vnext",
          permissionTier: "safe",
          permissionStatus: "approved",
          pendingRestart: true,
          replaces: ["old-plugin"],
          conflicts: ["old-plugin"],
          configValues: { token: "abc" },
        },
        {
          slug: "old-plugin",
          name: "Old Plugin",
          version: "0.1.0",
          pluginFormat: "v4",
          pendingDelete: false,
        },
      ],
    });
    env.mountDom();
    env.run();
    await env.flush();

    // Y7NT granted permissions section & no status pill when kernelGrantsActive is false
    env.document.querySelector('[data-slug="y7nt"]').click();
    await env.flush();
    const infoView = env.document.querySelector(".y7nt_config_view");
    assert.equal(infoView.querySelector(".y7nt-hero .y7nt-badge").style.display, "none");
    assert.ok(infoView.textContent.includes("已授权权限"));
    assert.ok(infoView.textContent.includes("Elev"));
    assert.ok(infoView.textContent.includes("Kern"));

    // Navigate to 插件管理
    env.document.querySelector('[data-slug="y7nt-plugins"]').click();
    await env.flush();
    const pv = env.document.querySelector(".y7nt_plugins_view");
    assert.ok(pv.textContent.includes("待重启 1"));
    assert.equal(pv.textContent.includes("替代:"), false);
    assert.ok(pv.textContent.includes("冲突: old-plugin"));

    // Clickable 待重启 chip filters
    const pendingChip = pv.querySelector(".y7nt-stat-btn");
    pendingChip.click();
    assert.equal(pv.querySelectorAll(".y7nt-plugin-card").length, 1);
    pendingChip.click();
    assert.equal(pv.querySelectorAll(".y7nt-plugin-card").length, 2);

    // Double-click guarded 一键停用旧插件
    const conflictBtn = pv.querySelector('[data-banner="conflicts"] button');
    conflictBtn.click();
    conflictBtn.click();
    await env.flush();
    const dcCalls = env.calls.filter((c) => c.ch === "y7nt:settings:disableConflicts");
    assert.equal(dcCalls.length, 1);

    // vNext settingsPages renders safely without raw HTML icon injection + validates minLength/pattern + secret toggle
    const pageCard = pv.querySelector('[data-settings-page="ext-page"]');
    assert.ok(pageCard);
    assert.equal(pageCard.innerHTML.includes("<script>"), false);
    pageCard.querySelector(".y7nt-page-head").click();
    const openPageCard = pv.querySelector('[data-settings-page="ext-page"]');
    const cfgInp = openPageCard.querySelector('input[data-cfg-key="token"]');
    assert.ok(cfgInp);
    assert.equal(cfgInp.getAttribute("aria-label"), "令牌");
    cfgInp.value = "12";
    cfgInp.dispatchEvent({ type: "change", target: cfgInp });
    assert.equal(env.calls.some((c) => c.ch === "y7nt:settings:setPluginConfig"), false);
    cfgInp.value = "abcd";
    cfgInp.dispatchEvent({ type: "change", target: cfgInp });
    await env.flush();
    assert.equal(env.calls.some((c) => c.ch === "y7nt:settings:setPluginConfig" && c.args[2] === "abcd"), true);
    const eyeBtn = [...openPageCard.querySelectorAll(".y7nt-cfg-secret button")][0];
    assert.ok(eyeBtn);
    eyeBtn.click();
    assert.equal(cfgInp.type, "text");

    // Delete modal uses accessible checkbox and passes { deleteData, revokePermissions }
    const card = pv.querySelector('.y7nt-plugin-card[data-slug="vnext-a"]');
    const delBtn = [...card.querySelectorAll("button")].find((b) => b.textContent.includes("删除"));
    delBtn.click();
    const delModal = pv.querySelector("setting-modal");
    const cb = delModal.querySelector('input[type="checkbox"]');
    assert.ok(cb);
    cb.checked = true;
    cb.dispatchEvent({ type: "change", target: cb });
    const confirmDel = [...delModal.querySelectorAll("button")].find((b) => b.textContent.includes("确认删除"));
    confirmDel.click();
    await env.flush();
    const delCall = env.calls.find((c) => c.ch === "deletePlugin");
    assert.deepEqual(JSON.parse(JSON.stringify(delCall.args)), ["vnext-a", { deleteData: true, revokePermissions: true }]);

    // Diagnostics export includes pluginFormat, permissionTier, pendingRestart
    env.document.querySelector('[data-slug="y7nt"]').click();
    env.document.querySelector('.y7nt_config_view [data-section="diagnostics"] .y7nt-page-head').click();
    const diagBtn = [...env.document.querySelectorAll(".y7nt_config_view button")].find((b) => b.textContent.includes("复制诊断信息"));
    diagBtn.click();
    await env.flush();
    const diag = JSON.parse(env.clipboard[0]);
    assert.equal(diag.plugins[0].pluginFormat, "vnext");
    assert.equal(diag.plugins[0].permissionTier, "safe");
    assert.equal(typeof diag.plugins[0].pendingRestart, "boolean");

    // SettingSwitch a11y + keyboard toggle
    const sw = env.document.querySelector("setting-switch");
    assert.equal(sw.getAttribute("role"), "switch");
    assert.equal(sw.getAttribute("tabindex"), "0");
    const before = sw.getAttribute("aria-checked");
    sw.dispatchEvent({ type: "keydown", key: " " });
    assert.notEqual(sw.getAttribute("aria-checked"), before);

    // Permission modal MutationObserver disconnects on teardown
    const permModal = env.document.querySelector('setting-modal[data-modal="permissions"]');
    assert.ok(permModal._y7ntCloseObs);
    permModal.remove();
    assert.equal(permModal._y7ntCloseObs, null);
  });

  it("handles store offline recovery, detail modal, batch update, community-v4 warning, search clear, and pendingDelete state", async () => {
    const env = createDom();
    let failMode = false;
    const entries = [
      { id: "off-a", name: "Official A", version: "0.2.0", source: "official", description: "Desc A", license: "MIT", repo: "org/off-a", sha256: "abc123", replaces: ["legacy-a"], permissions: ["fs:plugin-data"] },
      { id: "del-p", name: "Deleted P", version: "1.0.0", source: "official" },
      { id: "comm-b", name: "Community B", version: "1.0.0", source: "community-v4", archived: true, description: "Comm" },
    ];
    env.setState({
      y7ntVersion: "1.0.0",
      mode: "gui",
      securityProfile: "safe",
      versions: { electron: "40", chrome: "132", node: "22" },
      plugins: [{ slug: "del-p", name: "Deleted P", version: "1.0.0", pendingDelete: true, pendingRestart: true }],
    });
    env.setMarketHandler(async () => {
      if (failMode) return { ok: false, error: "network-timeout" };
      return { ok: true, entries, offlineFallback: true, checkedAt: 1735646400000, usedMirror: "direct" };
    });
    env.setUpdates({ ok: true, updates: [{ id: "off-a", name: "Official A", latestVersion: "0.2.0" }] });
    env.mountDom();
    env.run();
    await env.flush();

    // Click 插件商店 tab
    env.document.querySelector('[data-slug="y7nt-market"]').click();
    await env.flush();
    const mv = env.document.querySelector(".y7nt_market_view");
    assert.ok(mv, "market view must mount on click");

    // a11y attributes on market controls
    assert.equal(mv.querySelector('[data-market-preset="1"]').getAttribute("aria-label"), "GitHub 访问方式");
    assert.equal(mv.querySelector('[data-market-mirror="1"]').getAttribute("aria-label"), "自定义镜像前缀");
    assert.equal(mv.querySelector('[data-source="official"]').getAttribute("aria-pressed"), "true");
    assert.equal(mv.querySelector('[data-category="all"]').getAttribute("aria-pressed"), "true");

    // pendingDelete checked before pendingRestart -> disabled 待删除
    const delBtn = mv.querySelector('[data-market-id="del-p"] button');
    assert.equal(delBtn.getAttribute("data-market-state"), "pending-delete");
    assert.equal(delBtn.disabled, true);
    assert.equal(delBtn.textContent, "待删除");

    // Offline warning banner + drawer auto-opens + switch mirror & retry preserves entries on failure
    assert.equal(mv.querySelector('[data-market-settings-toggle="1"]').getAttribute("aria-expanded"), "true");
    assert.equal(mv.querySelector(".y7nt-market-drawer").style.display, "block");
    assert.equal(mv.querySelector('[data-banner="market-offline"]').classList.contains("is-visible"), true);
    failMode = true;
    const refreshBtn = [...mv.querySelectorAll("button")].find((b) => b.textContent === "刷新");
    refreshBtn.click();
    await env.flush();
    assert.ok(mv.querySelectorAll(".y7nt-plugin-card").length > 0, "entries must be preserved on refresh failure");
    failMode = false;
    mv.querySelector('[data-banner="market-offline"] button').click();
    await env.flush();
    assert.equal(env.getMarketSettings().mirrorPreset, "gh-proxy");

    // Batch update button copy & execution
    const updBanner = mv.querySelector('[data-banner="market-updates"]');
    assert.ok(updBanner.textContent.includes("官方仓库插件"));
    assert.ok(updBanner.textContent.includes("全部更新 (1)"));
    updBanner.querySelector("button").click();
    await env.flush();
    assert.equal(env.calls.some((c) => c.ch === "y7nt:market:install" && c.args[0] === "off-a"), true);

    // Search clear button
    const sInp = mv.querySelector('input[type="search"]');
    const sClr = mv.querySelector(".y7nt-search-clear");
    sInp.value = "off-a";
    sInp.dispatchEvent({ type: "input", target: sInp });
    assert.equal(sClr.classList.contains("is-visible"), true);
    sClr.click();
    assert.equal(sInp.value, "");
    assert.equal(sClr.classList.contains("is-visible"), false);

    // Detail modal
    mv.querySelector('[data-market-detail="off-a"]').click();
    const dModal = mv.querySelector('setting-modal[data-modal="market-detail"]');
    assert.equal(dModal.getActive(), true);
    assert.ok(dModal.textContent.includes("MIT"));
    assert.ok(dModal.textContent.includes("abc123"));
    assert.ok(dModal.textContent.includes("legacy-a"));
    dModal.setActive(false);

    // Community-v4 / archived confirm modal (zero green 安全 badge)
    mv.querySelector('[data-source="community-v4"]').click();
    assert.equal(mv.querySelectorAll(".y7nt-badge-ok").length, 0);
    mv.querySelector('[data-market-id="comm-b"] button').click();
    const wModal = mv.querySelector('setting-modal[data-modal="market-confirm"]');
    assert.equal(wModal.getActive(), true);
    assert.ok(wModal.textContent.includes("LLQQNT"));
    assert.ok(wModal.textContent.includes("归档"));
    // Cancel does not install
    [...wModal.querySelectorAll("button")].find((b) => b.textContent.includes("取消")).click();
    assert.equal(env.calls.some((c) => c.ch === "y7nt:market:install" && c.args[0] === "comm-b"), false);
  });

  it("supports copyRouterToken, removed __y7ntActivatedRenderers, 4-code prReasons, manual reload button, batch 3-counter toast, renderSettingsPages focus guard, and relaunchQQ modal", async () => {
    const src = serializeSettingsUiSource();
    assert.equal(src.includes("__y7ntActivatedRenderers"), false, "duplicate __y7ntActivatedRenderers must be removed");
    assert.equal(src.includes("getRouterToken"), false, "raw getRouterToken must be replaced by copyRouterToken");
    assert.equal(src.includes("copyRouterToken"), true);

    const env = createDom();
    const copyCalls = [];
    let relaunchCalls = 0;
    let resolveReload;
    env.sandbox.y7nt.settings.copyRouterToken = async () => {
      copyCalls.push(1);
      return { ok: true };
    };
    env.sandbox.y7nt.settings.relaunchQQ = async () => {
      relaunchCalls += 1;
      return { ok: true };
    };
    env.sandbox.y7nt.settings.reloadPlugin = (slug) =>
      new Promise((resolve) => {
        resolveReload = { slug, resolve };
      });
    env.sandbox.y7nt.settings.togglePlugin = async (slug, en) => {
      env.calls.push({ ch: "togglePlugin", args: [slug, en] });
      return { ok: true, slug, enabled: en, restartRequired: false };
    };
    env.setState({
      y7ntVersion: "1.0.0",
      mode: "gui",
      securityProfile: "bot",
      zeroDisk: true,
      hasRouterToken: true,
      routerUrl: "http://127.0.0.1:9999",
      versions: { electron: "40.0.0", chrome: "132.0.0", node: "22.0.0" },
      settingsPages: [
        {
          id: "live-page",
          pluginId: "vn-ok",
          title: "实时设置页",
          order: 1,
          fields: [{ key: "apiUrl", label: "地址", type: "string" }],
        },
      ],
      plugins: [
        {
          slug: "vn-ok",
          name: "VNext Live",
          version: "1.2.3",
          pluginFormat: "vnext",
          permissionTier: "safe",
          permissionStatus: "approved",
          configValues: { apiUrl: "http://a" },
        },
        {
          slug: "vn-preload",
          name: "VNext Preload",
          version: "1.0.0",
          pluginFormat: "vnext",
          pendingRestart: true,
          restartReason: "preload_changed",
        },
        {
          slug: "vn-kern",
          name: "VNext Kernel",
          version: "1.0.0",
          pluginFormat: "vnext",
          pendingRestart: true,
          restartReason: "tier2_first_activation",
        },
        {
          slug: "vn-fail",
          name: "VNext Fail",
          version: "1.0.0",
          pluginFormat: "vnext",
          pendingRestart: true,
          restartReason: "reload_failed",
        },
        {
          slug: "v4-leg",
          name: "Legacy V4",
          version: "0.9.0",
          pluginFormat: "v4",
          pendingRestart: true,
          restartReason: "v4_compat",
        },
      ],
    });
    env.setUpdates({
      ok: true,
      updates: [
        { id: "u-live", name: "U Live", latestVersion: "2.0.0" },
        { id: "u-pend", name: "U Pend", latestVersion: "2.0.0" },
        { id: "u-fail", name: "U Fail", latestVersion: "2.0.0" },
      ],
    });
    env.setMarketHandler(async () => ({
      ok: true,
      entries: [
        { id: "u-live", name: "U Live", version: "2.0.0", source: "official" },
        { id: "u-pend", name: "U Pend", version: "2.0.0", source: "official" },
        { id: "u-fail", name: "U Fail", version: "2.0.0", source: "official" },
      ],
    }));
    const origInvoke = env.sandbox.y7nt.invoke;
    env.sandbox.y7nt.invoke = async (ch, ...args) => {
      if (ch === "y7nt:market:install") {
        if (args[0] === "u-live") return { ok: true, id: "u-live", version: "2.0.0", restartRequired: false };
        if (args[0] === "u-pend") return { ok: true, id: "u-pend", version: "2.0.0", restartRequired: true, restartReason: "preload_changed" };
        return { ok: false, error: "sha256-mismatch" };
      }
      return origInvoke(ch, ...args);
    };

    env.mountDom();
    env.run();
    await env.flush();

    // 1. copyRouterToken never reads raw token and shows exact toast
    env.document.querySelector('[data-slug="y7nt"]').click();
    const copyBtn = [...env.document.querySelectorAll(".y7nt_config_view button")].find((b) => b.textContent.includes("复制 Token"));
    copyBtn.click();
    await env.flush();
    assert.equal(copyCalls.length, 1);
    assert.ok(env.document.querySelector(".y7nt-toast-stack").textContent.includes("已复制 Local Router Token"));

    // 2. 4-code prReasons badges + tooltips
    env.document.querySelector('[data-slug="y7nt-plugins"]').click();
    await env.flush();
    const pv = env.document.querySelector(".y7nt_plugins_view");
    assert.ok(pv.textContent.includes("待重启 · 预加载"));
    assert.ok(pv.textContent.includes("待重启 · 内核"));
    assert.ok(pv.textContent.includes("待重启 · 回退"));
    assert.ok(pv.textContent.includes("待重启 · v4"));
    assert.equal(pv.querySelector('[data-reload-plugin="v4-leg"]'), null, "v4 plugin card must not render reload button");

    // 3. Per-card manual 热重载 button: idle -> 重载中... -> ok toast
    const vnReloadBtn = pv.querySelector('[data-reload-plugin="vn-ok"]');
    assert.equal(vnReloadBtn.textContent, "热重载");
    vnReloadBtn.click();
    const busyBtn = pv.querySelector('[data-reload-plugin="vn-ok"]');
    assert.equal(busyBtn.textContent, "重载中...");
    assert.equal(busyBtn.disabled, true);
    resolveReload.resolve({ ok: true, id: "vn-ok", reloaded: true, restartRequired: false, durationMs: 37 });
    await env.flush();
    assert.ok(env.document.querySelector(".y7nt-toast-stack").textContent.includes("已热重载 VNext Live v1.2.3（37ms）"));

    // 4. togglePlugin with restartRequired: false MUST NOT add 待重启 badge
    const vnCard = pv.querySelector('.y7nt-plugin-card[data-slug="vn-ok"]');
    vnCard.querySelector("setting-switch").click();
    await env.flush();
    const vnCardAfter = pv.querySelector('.y7nt-plugin-card[data-slug="vn-ok"]');
    assert.equal(vnCardAfter.textContent.includes("待重启"), false);

    // 5. renderSettingsPages focus guard preserves focused input node across refresh
    const pageCard = pv.querySelector('[data-settings-page="live-page"]');
    pageCard.querySelector(".y7nt-page-head").click();
    const liveInp = pv.querySelector('[data-settings-page="live-page"] input[data-cfg-key="apiUrl"]');
    liveInp.focus();
    env.setState({
      y7ntVersion: "1.0.0",
      mode: "gui",
      securityProfile: "bot",
      zeroDisk: true,
      hasRouterToken: true,
      routerUrl: "http://127.0.0.1:9999",
      versions: { electron: "40.0.0", chrome: "132.0.0", node: "22.0.0" },
      settingsPages: [
        {
          id: "live-page",
          pluginId: "vn-ok",
          title: "实时设置页",
          order: 1,
          fields: [{ key: "apiUrl", label: "地址", type: "string" }],
        },
      ],
      plugins: [
        {
          slug: "vn-ok",
          name: "VNext Live",
          version: "1.2.3",
          pluginFormat: "vnext",
          permissionTier: "safe",
          permissionStatus: "approved",
          configValues: { apiUrl: "http://changed" },
        },
      ],
    });
    // Trigger live refreshState() while user input stays focused on the same tab
    vnCardAfter.querySelector("setting-switch").click();
    await env.flush();
    assert.equal(
      pv.querySelector('[data-settings-page="live-page"] input[data-cfg-key="apiUrl"]'),
      liveInp,
      "focused input inside renderSettingsPages must not be replaced",
    );

    // 6. Batch update 3-counter toast
    env.document.querySelector('[data-slug="y7nt-market"]').click();
    await env.flush();
    const mv = env.document.querySelector(".y7nt_market_view");
    mv.querySelector('[data-banner="market-updates"] button').click();
    await env.flush();
    assert.ok(
      env.document.querySelector(".y7nt-toast-stack").textContent.includes("更新完成：已热重载 1 项，待重启 1 项，失败 1 项"),
    );

    // 7. Relaunch button + confirmation modal with --zero-disk note
    const relaunchTrigger = mv.querySelector('[data-relaunch-qq="1"]');
    relaunchTrigger.click();
    const rModal = env.document.querySelector('setting-modal[data-modal="relaunch"]');
    assert.equal(rModal.getActive(), true);
    assert.ok(rModal.textContent.includes("--zero-disk"));
    rModal.querySelector('[data-relaunch-confirm="1"]').click();
    await env.flush();
    assert.equal(relaunchCalls, 1);
  });

  it("refreshState handles { ok: false, error: 'forbidden-sender' } without overwriting store.state", async () => {
    const env = createDom();
    const goodState = {
      y7ntVersion: "1.2.0",
      mode: "gui",
      securityProfile: "safe",
      versions: { electron: "40.0.0", chrome: "132.0.0", node: "22.0.0" },
      plugins: [{ slug: "kept-plugin", name: "Kept Plugin", version: "1.0.0", pluginFormat: "vnext" }],
    };
    env.setState(goodState);
    env.sandbox.y7nt.perf = {
      getMetrics: async () => ({ ok: false, error: "forbidden-sender" }),
    };
    env.mountDom();
    env.run();
    await env.flush();

    // Verify good state rendered
    env.document.querySelector('[data-slug="y7nt-plugins"]').click();
    await env.flush();
    const pvBefore = env.document.querySelector(".y7nt_plugins_view");
    assert.ok(pvBefore.textContent.includes("Kept Plugin"));

    // Now simulate forbidden-sender on refresh via settings.getState
    env.setState({ ok: false, error: "forbidden-sender" });
    // Trigger refreshState through the togglePlugin -> refreshState flow
    const vnCard = pvBefore.querySelector('.y7nt-plugin-card[data-slug="kept-plugin"]');
    vnCard.querySelector("setting-switch").click();
    await env.flush();

    const toastText = env.document.querySelector(".y7nt-toast-stack").textContent;
    assert.ok(toastText.includes("读取状态失败: 页面来源校验未通过，请重启 QQ 后重试"), `expected Chinese forbidden-sender toast, got: ${toastText}`);
    const pvAfter = env.document.querySelector(".y7nt_plugins_view");
    assert.ok(pvAfter.textContent.includes("Kept Plugin"), "store.state/plugins must not be overwritten on error");
    env.document.querySelector('[data-slug="y7nt"]').click();
    await env.flush();
    const infoText = env.document.querySelector(".y7nt_config_view").textContent;
    assert.ok(infoText.includes("读取状态失败: 页面来源校验未通过，请重启 QQ 后重试"), `expected Chinese errorMsg in info view, got: ${infoText}`);
  });

  it("v1.1.2 consistency: elevated upgrade skips modal, fresh elevated install avoids immediate wording, and clearing last pending restart hides banner", async () => {
    const env = createDom();
    const elevatedApproved = {
      slug: "elev-up",
      name: "Elev Approved",
      version: "1.0.0",
      pluginFormat: "vnext",
      permissionTier: "elevated",
      permissionStatus: "approved",
      requestedPermissions: ["network:external"],
      pendingRestart: false,
    };
    const pendingRestartPlugin = {
      slug: "pend-one",
      name: "Pending One",
      version: "1.0.0",
      pluginFormat: "vnext",
      permissionTier: "kernel",
      permissionStatus: "pending-approval",
      requestedPermissions: ["native:read"],
      missingPermissions: ["native:read"],
      pendingRestart: true,
      restartReason: "tier2_first_activation",
    };
    let livePlugins = [elevatedApproved, pendingRestartPlugin];
    env.setState({
      y7ntVersion: "1.2.0",
      mode: "gui",
      securityProfile: "safe",
      versions: { electron: "40.0.0", chrome: "132.0.0", node: "22.0.0" },
      plugins: livePlugins,
    });
    env.setMarketHandler(() => ({
      ok: true,
      entries: [
        {
          id: "elev-up",
          name: "Elev Approved",
          version: "1.1.0",
          source: "official",
          tier: "elevated",
          permissions: ["network:external"],
        },
        {
          id: "elev-new",
          name: "Elev Fresh",
          version: "1.0.0",
          source: "official",
          tier: "elevated",
          permissions: ["network:external"],
        },
      ],
    }));
    const origInvoke = env.sandbox.y7nt.invoke;
    env.sandbox.y7nt.invoke = async (ch, ...args) => {
      if (ch === "y7nt:market:install") {
        if (args[0] === "elev-up") {
          livePlugins = [{ ...elevatedApproved, version: "1.1.0", pendingRestart: false }, pendingRestartPlugin];
          env.setState({
            y7ntVersion: "1.2.0",
            mode: "gui",
            securityProfile: "safe",
            versions: { electron: "40.0.0", chrome: "132.0.0", node: "22.0.0" },
            plugins: livePlugins,
          });
          return {
            ok: true,
            id: "elev-up",
            version: "1.1.0",
            restartRequired: false,
            requiresApproval: false,
            pendingApproval: false,
            pendingReapproval: false,
          };
        }
        if (args[0] === "elev-new") {
          return {
            ok: true,
            id: "elev-new",
            version: "1.0.0",
            restartRequired: false,
            requiresApproval: true,
            pendingApproval: true,
            pendingReapproval: false,
          };
        }
      }
      if (ch === "y7nt:settings:grantPermissions") {
        livePlugins = [
          { ...elevatedApproved, version: "1.1.0", pendingRestart: false },
          { ...pendingRestartPlugin, permissionStatus: "approved", missingPermissions: [], pendingRestart: false },
        ];
        env.setState({
          y7ntVersion: "1.2.0",
          mode: "gui",
          securityProfile: "safe",
          versions: { electron: "40.0.0", chrome: "132.0.0", node: "22.0.0" },
          plugins: livePlugins,
        });
        return { ok: true, requiresRestart: false };
      }
      if (ch === "y7nt:settings:reloadPlugin") {
        livePlugins = livePlugins.map((p) => (p.slug === args[0] ? { ...p, pendingRestart: false } : p));
        env.setState({
          y7ntVersion: "1.2.0",
          mode: "gui",
          securityProfile: "safe",
          versions: { electron: "40.0.0", chrome: "132.0.0", node: "22.0.0" },
          plugins: livePlugins,
        });
        return { ok: true, id: args[0], reloaded: true, restartRequired: false, durationMs: 12 };
      }
      return origInvoke(ch, ...args);
    };

    env.mountDom();
    env.run();
    await env.flush();

    // Go to Market and install update for already-approved elevated plugin
    env.document.querySelector('[data-slug="y7nt-market"]').click();
    await env.flush();
    const mv = env.document.querySelector(".y7nt_market_view");
    const elevUpBtn = mv.querySelector('[data-market-id="elev-up"]').querySelectorAll("button").find((b) => b.textContent.includes("安装") || b.textContent.includes("更新"));
    assert.ok(elevUpBtn, "expected install/update button for elev-up");
    elevUpBtn.click();
    await env.flush();

    // 1. Upgrading already-approved elevated plugin does NOT open approval modal or show restart banner
    const approvalModal = env.document.querySelector('setting-modal[data-modal="permissions"]');
    assert.equal(Boolean(approvalModal && approvalModal.getActive()), false, "approval modal must not open on already-approved upgrade");
    const marketRestartBanner = mv.querySelector('[data-banner="restart"]');
    assert.equal(Boolean(marketRestartBanner && marketRestartBanner.classList.contains("is-visible")), false, "restart banner must not appear when restartRequired is false");

    // 2. Fresh elevated install shows "请确认权限后生效" (NOT "并立即生效")
    const elevNewBtn = mv.querySelector('[data-market-id="elev-new"]').querySelectorAll("button").find((b) => b.textContent.includes("安装"));
    assert.ok(elevNewBtn, "expected install button for elev-new");
    elevNewBtn.click();
    await env.flush();
    const toastAfterNew = env.document.querySelector(".y7nt-toast-stack").textContent;
    assert.ok(toastAfterNew.includes("请确认权限后生效"), `expected approval prompt toast, got: ${toastAfterNew}`);
    assert.equal(toastAfterNew.includes("Elev Fresh v1.0.0 并立即生效"), false, "fresh elevated install must not claim immediate activation");

    // Close the permissions modal triggered by elev-new
    const cancelBtn = approvalModal && approvalModal.querySelectorAll("button").find((b) => b.textContent.includes("取消"));
    if (cancelBtn) cancelBtn.click();
    await env.flush();

    // 3a. Trigger stale banner via restart-required reload on approved plugin, then clear via grantPermissions (requiresRestart: false) on last pending plugin
    env.document.querySelector('[data-slug="y7nt-plugins"]').click();
    await env.flush();
    const pv = env.document.querySelector(".y7nt_plugins_view");
    const pluginsRestartBanner = () => pv.querySelector('[data-banner="restart"]');
    const prevInvoke = env.sandbox.y7nt.invoke;
    env.sandbox.y7nt.invoke = async (ch, ...args) => {
      if (ch === "y7nt:settings:reloadPlugin") {
        livePlugins = livePlugins.map((p) => (p.slug === args[0] ? { ...p, pendingRestart: true, restartReason: "tier2_first_activation" } : p));
        env.setState({
          y7ntVersion: "1.2.0",
          mode: "gui",
          securityProfile: "safe",
          versions: { electron: "40.0.0", chrome: "132.0.0", node: "22.0.0" },
          plugins: livePlugins,
        });
        return { ok: true, id: args[0], reloaded: false, restartRequired: true, restartReason: "tier2_first_activation", durationMs: 5 };
      }
      return prevInvoke(ch, ...args);
    };
    pv.querySelector('[data-reload-plugin="elev-up"]').click();
    await env.flush();
    assert.equal(pluginsRestartBanner().classList.contains("is-visible"), true, "expected restart banner to appear");

    // Clear elev-up via reloadPlugin (restartRequired: false) while pend-one is still pendingRestart -> banner stays visible
    env.sandbox.y7nt.invoke = prevInvoke;
    pv.querySelector('[data-reload-plugin="elev-up"]').click();
    await env.flush();
    assert.equal(pluginsRestartBanner().classList.contains("is-visible"), true, "restart banner must stay visible while pend-one is still pendingRestart");

    // Approve pend-one (requiresRestart: false) -> LAST pending plugin cleared, banner auto-clears!
    const approveBtn = pv.querySelectorAll('.y7nt-plugin-card[data-slug="pend-one"] button').find((b) => b.textContent.includes("授权并启用"));
    assert.ok(approveBtn, "expected 授权并启用 button on pending kernel plugin card");
    approveBtn.click();
    await env.flush();
    const kernelBox = approvalModal.querySelector('[data-confirm-kernel="1"]');
    kernelBox.checked = true;
    kernelBox.dispatchEvent({ type: "change" });
    approvalModal.querySelector('[data-perm-confirm="1"]').click();
    await env.flush();
    assert.equal(pluginsRestartBanner().classList.contains("is-visible"), false, "restart banner must auto-clear after grantPermissions clears last pending plugin");

    // Re-show stale banner via preload_changed reload on elev-up, then clear via reloadPlugin (restartRequired: false)
    env.sandbox.y7nt.invoke = async (ch, ...args) => {
      if (ch === "y7nt:settings:reloadPlugin") {
        return { ok: true, id: args[0], reloaded: false, restartRequired: true, restartReason: "preload_changed", durationMs: 5 };
      }
      return prevInvoke(ch, ...args);
    };
    pv.querySelector('[data-reload-plugin="elev-up"]').click();
    await env.flush();
    assert.equal(pluginsRestartBanner().classList.contains("is-visible"), true, "expected restart banner after preload_changed reload");

    env.sandbox.y7nt.invoke = prevInvoke;
    pv.querySelector('[data-reload-plugin="elev-up"]').click();
    await env.flush();
    assert.equal(pluginsRestartBanner().classList.contains("is-visible"), false, "restart banner must auto-clear after reloadPlugin clears last pending plugin");
  });

  it("v1.1.3 UX: ERR_REPLACES_CONFLICT opens Chinese modal with one-click disable-and-install, and fmtErr translates raw English errors", async () => {
    const env = createDom();
    env.setState({
      y7ntVersion: "1.2.0",
      mode: "gui",
      securityProfile: "safe",
      versions: { electron: "40.0.0", chrome: "132.0.0", node: "22.0.0" },
      plugins: [
        {
          slug: "ll-perf-probe",
          name: "性能探针",
          version: "3.0.0",
          pluginFormat: "v4",
          disabled: false,
        },
      ],
    });
    env.setMarketHandler(() => ({
      ok: true,
      entries: [
        { id: "y7nt.perf-probe", name: "Y7NT 性能探针", version: "1.0.0", source: "official", tier: "safe", replaces: ["ll-perf-probe"] },
        { id: "err-sha", name: "Bad Sha", version: "1.0.0", source: "official", tier: "safe" },
        { id: "err-404", name: "Missing Zip", version: "1.0.0", source: "official", tier: "safe" },
        { id: "err-net", name: "Net Fail", version: "1.0.0", source: "official", tier: "safe" },
        { id: "err-eperm", name: "Locked", version: "1.0.0", source: "official", tier: "safe" },
        { id: "err-sender", name: "Bad Sender", version: "1.0.0", source: "official", tier: "safe" },
      ],
    }));

    const baseInvoke = env.sandbox.y7nt.invoke;
    const installCalls = [];
    env.sandbox.y7nt.invoke = async (ch, ...args) => {
      if (ch === "y7nt:market:install") {
        installCalls.push({ id: args[0], opts: args[1] });
        if (args[0] === "y7nt.perf-probe") {
          if (!args[1]?.allowReplaceConflicts) {
            return {
              ok: false,
              errorCode: "ERR_REPLACES_CONFLICT",
              error: "检测到与已启用的同功能旧插件冲突：ll-perf-probe@3.0.0（停用旧插件后即可安装）",
              conflicts: [
                {
                  targetId: "ll-perf-probe",
                  installedVersion: "3.0.0",
                  replacedBy: "y7nt.perf-probe",
                  replacedByName: "Y7NT 性能探针",
                },
              ],
            };
          }
          return {
            ok: true,
            id: "y7nt.perf-probe",
            version: "1.0.0",
            restartRequired: false,
            disabledConflicts: args[1]?.disableReplaceConflicts ? ["ll-perf-probe"] : [],
            disabledV4Conflicts: args[1]?.disableReplaceConflicts ? ["ll-perf-probe"] : [],
          };
        }
        if (args[0] === "err-sha") return { ok: false, error: "SHA-256 mismatch: expected abc got def" };
        if (args[0] === "err-404") return { ok: false, error: "HTTP 404 Not Found" };
        if (args[0] === "err-net") return { ok: false, error: "TypeError: fetch failed" };
        if (args[0] === "err-eperm") return { ok: false, error: "EPERM: operation not permitted, unlink" };
        if (args[0] === "err-sender") return { ok: false, error: "forbidden-sender" };
      }
      return baseInvoke(ch, ...args);
    };

    env.mountDom();
    env.run();
    await env.flush();

    env.document.querySelector('[data-slug="y7nt-market"]').click();
    await env.flush();
    const mv = env.document.querySelector(".y7nt_market_view");
    assert.ok(mv, "market view should render");

    // 1. Conflict triggers modal, NOT a red toast
    const instBtn = mv.querySelector('[data-market-id="y7nt.perf-probe"]').querySelectorAll("button").find((b) => b.getAttribute("data-market-state") === "install");
    instBtn.click();
    await env.flush();

    const cfModal = mv.querySelector('setting-modal[data-modal="market-conflict"]');
    assert.ok(cfModal, "conflict modal must exist");
    assert.equal(cfModal.getAttribute("data-title"), "发现同功能旧插件");
    assert.equal(cfModal.hasAttribute("is-active"), true, "conflict modal must open");
    assert.ok(cfModal.textContent.includes("性能探针 (ll-perf-probe v3.0.0)"), `expected friendly plugin name, got: ${cfModal.textContent}`);
    const toastEl = env.document.querySelector(".y7nt-toast-stack");
    assert.equal(Boolean(toastEl && toastEl.textContent.includes("安装失败")), false, "must NOT show red failure toast on conflict");

    // 2. Click "停用旧插件并安装" retries with allowReplaceConflicts + disableReplaceConflicts + conflictSlugs
    const disableBtn = cfModal.querySelectorAll("button").find((b) => b.textContent.includes("停用旧插件并安装"));
    assert.ok(disableBtn, "must have 停用旧插件并安装 button");
    disableBtn.click();
    await env.flush();

    assert.equal(cfModal.hasAttribute("is-active"), false, "modal closes after clicking confirm");
    assert.equal(installCalls.length, 2);
    assert.deepEqual(JSON.parse(JSON.stringify(installCalls[1])), {
      id: "y7nt.perf-probe",
      opts: {
        allowReplaceConflicts: true,
        disableReplaceConflicts: true,
        conflictSlugs: ["ll-perf-probe"],
      },
    });
    const toastsAfterInstall = env.document.querySelector(".y7nt-toast-stack").textContent;
    assert.ok(
      toastsAfterInstall.includes("已停用旧插件并安装 Y7NT 性能探针，停用的旧 v4 插件将在重启 QQ 后彻底卸载"),
      `expected v4 uninstall note toast, got: ${toastsAfterInstall}`,
    );

    // 3. Verify fmtErr translates all 5 raw English errors into plain Chinese
    const cases = [
      ["err-sha", "安装包校验和不一致，已中止安装以保护安全"],
      ["err-404", "下载地址不存在 (404)，请刷新列表或切换镜像后重试"],
      ["err-net", "网络连接失败，建议切换加速镜像后重试"],
      ["err-eperm", "插件文件正被占用，请重启 QQ 后重试"],
      ["err-sender", "页面来源校验未通过，请重启 QQ 后重试"],
    ];
    for (const [id, expected] of cases) {
      const b = mv.querySelector(`[data-market-id="${id}"]`).querySelectorAll("button").find((x) => x.getAttribute("data-market-state") === "install");
      b.click();
      await env.flush();
      const t = env.document.querySelector(".y7nt-toast-stack").textContent;
      assert.ok(t.includes(expected), `expected "${expected}" for ${id}, got: ${t}`);
    }
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { build as esbuildBuild } from "esbuild";

const require = createRequire(import.meta.url);
const electronEntryPath = process.env.Y7NT_ELECTRON_MODULE || "../dist/electron/index.cjs";
const launcherEntryPath = process.env.Y7NT_LAUNCHER_BUNDLE || "../dist/launcher.cjs";
const compatBundlePath =
  process.env.Y7NT_COMPAT_BUNDLE ||
  new URL("../../compat-liteloader-v4/dist/index.mjs", import.meta.url).href;
const {
  Y7NT_UI_VERSION,
  SETTING_ELEMENT_TAGS,
  serializeSettingsUiSource,
  serializeVueHookSource,
  createSafeAssetHandler,
  resolveSafeAssetPath,
} = require(electronEntryPath);
const { buildLivePreloadBundleCode } = require(launcherEntryPath);
const compat = await import(
  compatBundlePath.startsWith("file:") ? compatBundlePath : pathToFileURL(compatBundlePath).href
);

function createMockDomEnv({ hash = "", pathname = "/index.html", bootMeta = undefined } = {}) {
  const registry = new Map();
  const events = new Map();
  const observerInstances = [];
  const openExternalCalls = [];
  const openPathCalls = [];
  const clipboardWrites = [];
  let tokenRequestedCount = 0;
  let toggledCalls = [];
  let installCalls = [];
  let deleteCalls = [];

  class MockClassList {
    constructor(el) {
      this._el = el;
      this._set = new Set();
    }
    _syncFromAttr(val) {
      this._set = new Set(String(val || "").split(/\s+/).filter(Boolean));
    }
    _syncToAttr() {
      this._el._attrs.set("class", [...this._set].join(" "));
    }
    add(...names) {
      for (const n of names) if (n) this._set.add(n);
      this._syncToAttr();
    }
    remove(...names) {
      for (const n of names) this._set.delete(n);
      this._syncToAttr();
    }
    toggle(name, force) {
      const next = force === undefined ? !this._set.has(name) : Boolean(force);
      if (next) this._set.add(name);
      else this._set.delete(name);
      this._syncToAttr();
      return next;
    }
    contains(name) {
      return this._set.has(name);
    }
  }

  class MockEventTarget {
    constructor() {
      this._listeners = new Map();
    }
    addEventListener(type, fn, opts) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push({ fn, once: Boolean(opts && opts.once) });
    }
    removeEventListener(type, fn) {
      const list = this._listeners.get(type);
      if (!list) return;
      this._listeners.set(type, list.filter((e) => e.fn !== fn));
    }
    dispatchEvent(event) {
      const ev = event || {};
      if (!ev.target) ev.target = this;
      ev.currentTarget = this;
      if (typeof ev.stopPropagation !== "function") ev.stopPropagation = () => {};
      const list = [...(this._listeners.get(ev.type) || [])];
      for (const entry of list) {
        if (entry.once) this.removeEventListener(ev.type, entry.fn);
        entry.fn.call(this, ev);
      }
      if (ev.bubbles && this.parentElement && typeof this.parentElement.dispatchEvent === "function") {
        this.parentElement.dispatchEvent(ev);
      }
      return true;
    }
    click() {
      this.dispatchEvent({ type: "click", bubbles: true, target: this });
    }
  }

  function matchesSimpleSelector(el, selector) {
    if (!el || el.nodeType !== 1) return false;
    const parts = selector.trim().split(/\s+/);
    if (parts.length > 1) {
      const last = parts[parts.length - 1];
      if (!matchesSimpleSelector(el, last)) return false;
      const rest = parts.slice(0, -1).join(" ");
      let p = el.parentElement;
      while (p) {
        if (matchesSimpleSelector(p, rest)) return true;
        p = p.parentElement;
      }
      return false;
    }
    let s = parts[0];
    let notSel = null;
    const notIdx = s.indexOf(":not(");
    if (notIdx >= 0 && s.endsWith(")")) {
      notSel = s.slice(notIdx + 5, -1);
      s = s.slice(0, notIdx);
    }
    if (notSel && matchesSimpleSelector(el, notSel)) return false;

    const attrMatches = [];
    s = s.replace(/\[([^\]=]+)(?:="([^"]*)")?\]/g, (_, k, v) => {
      attrMatches.push([k, v]);
      return "";
    });
    const classMatches = [];
    s = s.replace(/\.([a-zA-Z0-9_-]+)/g, (_, c) => {
      classMatches.push(c);
      return "";
    });
    const idMatch = s.match(/#([a-zA-Z0-9_-]+)/);
    const idVal = idMatch ? idMatch[1] : null;
    s = s.replace(/#[a-zA-Z0-9_-]+/g, "");
    const tag = s.trim();

    if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
    if (idVal && el.id !== idVal) return false;
    for (const c of classMatches) {
      if (!el.classList.contains(c)) return false;
    }
    for (const [k, v] of attrMatches) {
      if (!el.hasAttribute(k)) return false;
      if (v !== undefined && el.getAttribute(k) !== v) return false;
    }
    return true;
  }

  class MockElement extends MockEventTarget {
    constructor(tagName = "div") {
      super();
      this.nodeType = 1;
      this.tagName = tagName.toUpperCase();
      this._attrs = new Map();
      this.classList = new MockClassList(this);
      this.children = [];
      this.childNodes = [];
      this.parentElement = null;
      this.parentNode = null;
      this.style = {};
      this.shadowRoot = null;
      this._textContent = "";
      this._innerHTML = "";
      this.isConnected = true;
      this.value = "";
      this.files = [];
    }
    get id() {
      return this.getAttribute("id") || "";
    }
    set id(v) {
      this.setAttribute("id", String(v));
    }
    get className() {
      return this.getAttribute("class") || "";
    }
    set className(v) {
      this.setAttribute("class", String(v));
      this.classList._syncFromAttr(v);
    }
    get textContent() {
      if (this.childNodes.length === 0) return this._textContent;
      return (
        this._textContent +
        this.childNodes
          .filter((c) => c && c.nodeType !== 8)
          .map((c) => c.textContent)
          .join("")
      );
    }
    set textContent(v) {
      this._textContent = v == null ? "" : String(v);
      this.children = [];
      this.childNodes = [];
    }
    get innerHTML() {
      return this._innerHTML;
    }
    set innerHTML(v) {
      this._innerHTML = String(v || "");
      // Minimal parser for shadowRoot templates in unit tests
      this.children = [];
      this.childNodes = [];
      const tagRe = /<(h1|h2|input|ul|div|button|span|slot|setting-item|svg)([^>]*)>/gi;
      let m;
      while ((m = tagRe.exec(this._innerHTML)) !== null) {
        const child = createEl(m[1]);
        const attrStr = m[2] || "";
        const classMatch = attrStr.match(/class="([^"]+)"/);
        if (classMatch) child.className = classMatch[1];
        this.appendChild(child);
      }
    }
    attachShadow() {
      if (!this.shadowRoot) {
        this.shadowRoot = new MockElement("#shadow-root");
        this.shadowRoot.adoptedStyleSheets = [];
      }
      return this.shadowRoot;
    }
    setAttribute(k, v) {
      const prev = this._attrs.get(k);
      this._attrs.set(k, String(v));
      if (k === "class") this.classList._syncFromAttr(v);
      if (typeof this.attributeChangedCallback === "function" && prev !== String(v)) {
        this.attributeChangedCallback(k, prev, String(v));
      }
    }
    getAttribute(k) {
      return this._attrs.has(k) ? this._attrs.get(k) : null;
    }
    hasAttribute(k) {
      return this._attrs.has(k);
    }
    removeAttribute(k) {
      const prev = this._attrs.get(k);
      this._attrs.delete(k);
      if (k === "class") this.classList._syncFromAttr("");
      if (typeof this.attributeChangedCallback === "function" && prev !== undefined) {
        this.attributeChangedCallback(k, prev, null);
      }
    }
    toggleAttribute(k, force) {
      const next = force === undefined ? !this.hasAttribute(k) : Boolean(force);
      if (next) this.setAttribute(k, "");
      else this.removeAttribute(k);
      return next;
    }
    appendChild(child) {
      if (!child) return child;
      child.parentElement = this;
      child.parentNode = this;
      this.children.push(child);
      this.childNodes.push(child);
      if (typeof child.connectedCallback === "function") child.connectedCallback();
      return child;
    }
    remove() {
      if (this.parentElement) {
        const idx = this.parentElement.children.indexOf(this);
        if (idx >= 0) this.parentElement.children.splice(idx, 1);
        const idx2 = this.parentElement.childNodes.indexOf(this);
        if (idx2 >= 0) this.parentElement.childNodes.splice(idx2, 1);
      }
      if (typeof this.disconnectedCallback === "function") this.disconnectedCallback();
    }
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (matchesSimpleSelector(cur, selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelector(selector) {
      const all = this.querySelectorAll(selector);
      return all.length > 0 ? all[0] : null;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children) {
          if (matchesSimpleSelector(ch, selector)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    cloneNode(deep = false) {
      const copy = createEl(this.tagName.toLowerCase());
      for (const [k, v] of this._attrs.entries()) copy.setAttribute(k, v);
      copy._textContent = this._textContent;
      if (deep) {
        for (const ch of this.children) copy.appendChild(ch.cloneNode(true));
      }
      return copy;
    }
  }

  function createEl(tagName) {
    const key = tagName.toLowerCase();
    const Ctor = registry.get(key);
    if (Ctor) {
      const inst = new Ctor();
      inst.tagName = key.toUpperCase();
      return inst;
    }
    return new MockElement(key);
  }

  class MockCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.composed = Boolean(init.composed);
      this.detail = init.detail;
    }
  }

  class MockCSSStyleSheet {
    replaceSync(text) {
      this.cssText = text;
    }
  }

  class MockMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.active = false;
      this.disconnected = false;
      observerInstances.push(this);
    }
    observe(target) {
      this.target = target;
      this.active = true;
      this.disconnected = false;
    }
    disconnect() {
      this.active = false;
      this.disconnected = true;
    }
    trigger() {
      if (this.active) this.cb([], this);
    }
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
    createElement: (tag) => createEl(tag),
    getElementById: (id) => docEl.querySelector(`#${id}`),
    querySelector: (sel) => docEl.querySelector(sel),
    querySelectorAll: (sel) => docEl.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const sandbox = {
    console,
    Symbol,
    Object,
    Array,
    Set,
    Map,
    Promise,
    Error,
    JSON,
    URL,
    Reflect,
    Proxy,
    setTimeout: (fn) => {
      void fn;
      return 1;
    },
    clearTimeout: () => {},
    HTMLElement: MockElement,
    CustomEvent: MockCustomEvent,
    CSSStyleSheet: MockCSSStyleSheet,
    MutationObserver: MockMutationObserver,
    customElements: {
      get: (tag) => registry.get(tag.toLowerCase()),
      define: (tag, ctor) => registry.set(tag.toLowerCase(), ctor),
    },
    document,
    location: { hash, pathname },
    navigator: {
      clipboard: {
        writeText: async (text) => {
          clipboardWrites.push(text);
        },
      },
    },
    addEventListener: (type, fn) => {
      if (!events.has(type)) events.set(type, []);
      events.get(type).push(fn);
    },
    removeEventListener: (type, fn) => {
      const list = events.get(type);
      if (list) events.set(type, list.filter((f) => f !== fn));
    },
    navigation: {
      addEventListener: (type, fn) => {
        if (!events.has(`nav:${type}`)) events.set(`nav:${type}`, []);
        events.get(`nav:${type}`).push(fn);
      },
    },
    LiteLoader: {
      api: {
        openExternal: (u) => openExternalCalls.push(u),
        openPath: (p) => openPathCalls.push(p),
      },
    },
    y7nt: {
      version: Y7NT_UI_VERSION,
      getPathForFile: (file) => `resolved:${file?.name ?? ""}`,
      settings: {
        getState: async () => ({
          y7ntVersion: Y7NT_UI_VERSION,
          mode: "gui",
          versions: { electron: "40.2.0", chrome: "144.0.0", node: "24.0.0" },
          profile: "C:\\mock\\profile",
          wrapperHooked: true,
          routerUrl: "http://127.0.0.1:45678",
          hasRouterToken: true,
          milkyLoaded: true,
          milkyVersion: "1.3.0",
          milkyActionsCount: 42,
          plugins: [
            {
              slug: "ipc_interceptor",
              name: "Y7NT Clean-Room IPC Interceptor",
              version: "1.0.0-y7nt",
              type: "framework",
              description: "Shim",
              disabled: false,
              replacedByShim: true,
              virtual: true,
            },
            {
              slug: "lite-tools",
              name: "Lite Tools",
              version: "4.0.6",
              type: "extension",
              description: "Enhancements",
              disabled: false,
              replacedByShim: false,
              virtual: false,
            },
            {
              slug: "disabled-demo",
              name: "Disabled Demo",
              version: "0.2.0",
              type: "theme",
              description: "Off plugin",
              disabled: true,
              replacedByShim: false,
              virtual: false,
            },
          ],
        }),
        copyRouterToken: async () => {
          tokenRequestedCount += 1;
          clipboardWrites.push("COPIED_IN_MAIN");
          return { ok: true };
        },
        togglePlugin: async (slug, enabled) => {
          toggledCalls.push({ slug, enabled });
          return { ok: true, slug, enabled, restartRequired: true };
        },
        openPath: async (kind) => {
          openPathCalls.push(kind);
          return { ok: true, path: kind };
        },
        installPlugin: async (filePath) => {
          installCalls.push(filePath);
          return { ok: true, slug: "demo-zip", name: "Demo Zip", restartRequired: true };
        },
        deletePlugin: async (slug, deleteData) => {
          deleteCalls.push({ slug, deleteData });
          return { ok: true, slug, deleteData, restartRequired: true };
        },
      },
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  if (bootMeta !== undefined) {
    sandbox.__y7ntBootMeta = bootMeta;
  }

  function buildSettingsDom({ titleShape = "span-and-text", nativeLabel = "通用设置" } = {}) {
    const settingTab = createEl("div");
    settingTab.classList.add("setting-tab");
    const navBar = createEl("div");
    navBar.classList.add("nav-bar");
    const nativeItem = createEl("div");
    nativeItem.classList.add("nav-item", "nav-item-active");
    const nativeIcon = createEl("div");
    nativeIcon.classList.add("q-icon");
    const nativeName = createEl("div");
    nativeName.classList.add("name");
    nativeName.textContent = nativeLabel;
    nativeItem.appendChild(nativeIcon);
    nativeItem.appendChild(nativeName);
    navBar.appendChild(nativeItem);
    settingTab.appendChild(navBar);

    const settingMain = createEl("div");
    settingMain.classList.add("setting-main");
    const settingTitle = createEl("div");
    settingTitle.classList.add("setting-title");
    let titleText;
    if (titleShape === "text-and-comment") {
      titleText = { nodeType: 3, textContent: nativeLabel };
      const commentNode = { nodeType: 8, textContent: "" };
      settingTitle.childNodes.push(titleText, commentNode);
    } else if (titleShape === "icon-and-text") {
      const iconDiv = createEl("div");
      iconDiv.classList.add("q-icon");
      settingTitle.appendChild(iconDiv);
      titleText = { nodeType: 3, textContent: nativeLabel };
      settingTitle.childNodes.push(titleText);
    } else if (titleShape === "single-span") {
      const span = createEl("span");
      span.textContent = nativeLabel;
      settingTitle.appendChild(span);
      titleText = span;
    } else if (titleShape === "duplicate-texts") {
      titleText = { nodeType: 3, textContent: "Y7NT" };
      const staleText = { nodeType: 3, textContent: nativeLabel };
      settingTitle.childNodes.push(titleText, staleText);
    } else {
      settingTitle.appendChild(createEl("span"));
      titleText = { nodeType: 3, textContent: nativeLabel };
      settingTitle.childNodes.push(titleText);
    }
    const mainContent = createEl("div");
    mainContent.classList.add("setting-main__content");
    const nativeView = createEl("div");
    nativeView.classList.add("q-scroll-view");
    mainContent.appendChild(nativeView);
    settingMain.appendChild(settingTitle);
    settingMain.appendChild(mainContent);

    body.appendChild(settingTab);
    body.appendChild(settingMain);
    return { settingTab, nativeItem, nativeView, settingTitle, mainContent, titleText };
  }

  function emitWindow(type, ev = {}) {
    for (const fn of events.get(type) || []) fn(ev);
  }

  return {
    sandbox,
    document,
    registry,
    observerInstances,
    openExternalCalls,
    openPathCalls,
    clipboardWrites,
    toggledCalls,
    installCalls,
    deleteCalls,
    getTokenRequestedCount: () => tokenRequestedCount,
    buildSettingsDom,
    emitWindow,
  };
}

describe("settings-ui/source-and-elements", () => {
  it("produces valid ES2020 JS with 0 sync XHR, 0 sendSync, 0 setInterval, 0 hitokoto", () => {
    const src = serializeSettingsUiSource();
    assert.doesNotThrow(() => new Function(src));
    assert.equal(/XMLHttpRequest/i.test(src), false);
    assert.equal(/\.sendSync\s*\(/.test(src), false);
    assert.equal(/\bsetInterval\s*\(/.test(src), false);
    assert.equal(/hitokoto/i.test(src), false);
  });

  it("registers all 12 setting-* custom elements with functional parity", () => {
    const env = createMockDomEnv({ hash: "", pathname: "/main" });
    vm.runInNewContext(serializeSettingsUiSource(), env.sandbox);

    assert.equal(SETTING_ELEMENT_TAGS.length, 12);
    for (const tag of SETTING_ELEMENT_TAGS) {
      assert.ok(env.registry.has(tag), `custom element "${tag}" must be registered`);
    }

    // setting-section
    const section = env.document.createElement("setting-section");
    section.setTitle("基础设置");
    assert.equal(section.shadowRoot.querySelector("h1").textContent, "基础设置");

    // setting-switch (supports [is-active], .is-active, disabled, and clean consumer toggle)
    const sw = env.document.createElement("setting-switch");
    sw.setActive(true);
    assert.equal(sw.getActive(), true);
    assert.equal(sw.hasAttribute("is-active"), true);
    sw.setActive(false);
    assert.equal(sw.getActive(), false);
    sw.addEventListener("click", () => {
      if (!sw.getDisabled()) sw.setActive(!sw.getActive());
    });
    sw.click();
    assert.equal(sw.getActive(), true);
    sw.setDisabled(true);
    sw.click();
    assert.equal(sw.getActive(), true, "disabled switch must not toggle");
    sw.setDisabled(false);
    sw.click();
    assert.equal(sw.getActive(), false);

    // setting-select / setting-option -> custom event "selected" + open/close menu
    const select = env.document.createElement("setting-select");
    const optA = env.document.createElement("setting-option");
    optA.setValue("a");
    optA.textContent = "选项A";
    optA.setSelected(true);
    const optB = env.document.createElement("setting-option");
    optB.setValue("b");
    optB.textContent = "选项B";
    select.appendChild(optA);
    select.appendChild(optB);
    select.connectedCallback();
    assert.equal(optA.getValue(), "a");
    assert.equal(optA.getSelected(), true);
    const menuBtn = select.shadowRoot.querySelector(".menu-button");
    const ul = select.shadowRoot.querySelector("ul");
    menuBtn.click();
    assert.equal(ul.classList.contains("hidden"), false, "menu opens on button click");
    let selectedDetail = null;
    let selectedEvent = null;
    select.addEventListener("selected", (e) => {
      selectedEvent = e;
      selectedDetail = e.detail;
    });
    ul.dispatchEvent({ type: "click", target: optB, bubbles: false });
    assert.equal(optA.getSelected(), false);
    assert.equal(optB.getSelected(), true);
    assert.equal(selectedEvent.bubbles, true);
    assert.equal(selectedEvent.composed, true);
    assert.deepEqual({ ...selectedDetail }, { name: "选项B", value: "b" });
    assert.equal(ul.classList.contains("hidden"), true, "menu closes on selection");
    // Open again and verify outside pointerup closes dropdown
    menuBtn.click();
    assert.equal(ul.classList.contains("hidden"), false);
    env.emitWindow("pointerup", { target: env.document.body });
    assert.equal(ul.classList.contains("hidden"), true, "menu closes on outside pointerup");
    select.disconnectedCallback();

    // setting-list collapsible + MutationObserver disconnects on disconnect
    const obsCountBefore = env.observerInstances.length;
    const list = env.document.createElement("setting-list");
    list.setTitle("折叠组");
    list.setCollapsible(true);
    list.connectedCallback();
    const listObs = env.observerInstances[obsCountBefore];
    assert.ok(listObs && listObs.active, "setting-list installs MutationObserver when connected");
    const headItem = list.shadowRoot.querySelector("setting-item");
    headItem.click();
    assert.equal(list.getActive(), true);
    list.disconnectedCallback();
    assert.equal(listObs.disconnected, true, "setting-list disconnects MutationObserver on disconnect");

    // setting-modal close via .close and backdrop click
    const modal = env.document.createElement("setting-modal");
    modal.setTitle("确认");
    modal.setActive(true);
    modal.connectedCallback();
    modal.shadowRoot.querySelector(".close").click();
    assert.equal(modal.getActive(), false);
    modal.setActive(true);
    modal.shadowRoot.querySelector(".modal").click();
    assert.equal(modal.getActive(), false);
    modal.disconnectedCallback();

    // setting-link: URL -> openExternal, local path -> LiteLoader.api.openPath, kind -> y7nt.settings.openPath
    const link = env.document.createElement("setting-link");
    link.setValue("https://example.com");
    link.connectedCallback();
    link.click();
    assert.deepEqual(env.openExternalCalls, ["https://example.com"]);
    link.setValue("C:\\some\\user\\folder");
    link.click();
    link.setValue("profile");
    link.click();
    assert.deepEqual(env.openPathCalls, ["C:\\some\\user\\folder", "profile"]);
  });
});

describe("settings-ui/injector-and-hooks", () => {
  for (const route of [
    { label: "legacy #/setting", hash: "#/setting", pathname: "/index.html" },
    { label: "QQNT 9.9.33 /setting/settings/common", hash: "", pathname: "/setting/settings/common" },
  ]) {
    it(`mounts Y7NT + plugin tabs, switches cleanly, prevents duplicates, and disconnects MutationObserver on ${route.label}`, async () => {
      const env = createMockDomEnv({ hash: route.hash, pathname: route.pathname });
      vm.runInNewContext(serializeSettingsUiSource(), env.sandbox);

      // Before DOM exists, MutationObserver should be waiting
      assert.equal(env.observerInstances.length, 1);
      assert.equal(env.observerInstances[0].active, true);

      // Register lite-tools before DOM finishes mounting
      let liteToolsView = null;
      env.sandbox.__y7ntRendererRegistry.register({
        slug: "lite-tools",
        name: "Lite Tools",
        thumb: "",
        pluginPath: "C:\\plugins\\lite-tools",
        module: {
          onSettingWindowCreated(view) {
            liteToolsView = view;
          },
        },
      });

      // Now mount QQ settings DOM and fire observer
      const dom = env.buildSettingsDom();
      env.observerInstances[0].trigger();
      await new Promise((r) => setImmediate(r));

      // Observer MUST disconnect immediately after mount
      assert.equal(env.observerInstances[0].disconnected, true);
      assert.equal(env.sandbox.__y7ntRendererRegistry.getSettingsMountState().observerActive, false);
      assert.equal(env.sandbox.__y7ntRendererRegistry.getSettingsMountState().mounted, true);

      // Y7NT 信息 tab MUST be first, 插件管理 second, 插件商店 third, lite-tools fourth
      const navItems = dom.settingTab.querySelectorAll(".y7nt-nav-bar .nav-item");
      assert.equal(navItems.length, 4);
      assert.equal(navItems[0].getAttribute("data-slug"), "y7nt");
      assert.equal(navItems[1].getAttribute("data-slug"), "y7nt-plugins");
      assert.equal(navItems[2].getAttribute("data-slug"), "y7nt-market");
      assert.equal(navItems[3].getAttribute("data-slug"), "lite-tools");
      assert.ok(liteToolsView && liteToolsView.classList.contains("lite-tools"));

      // Re-entry across route changes must NOT duplicate nav bars or tabs
      env.emitWindow("hashchange");
      env.emitWindow("popstate");
      env.emitWindow("nav:navigatesuccess");
      env.sandbox.__y7ntRendererRegistry.mountSettingsNow();
      assert.equal(dom.settingTab.querySelectorAll(".y7nt-nav-bar").length, 1);
      assert.equal(dom.settingTab.querySelectorAll(".y7nt-nav-bar .nav-item").length, 4);

      // Click Y7NT tab -> hides native, shows y7nt info view, updates title & active class
      navItems[0].click();
      const y7ntView = dom.mainContent.querySelector(".y7nt-setting-view");
      assert.equal(dom.nativeView.style.display, "none");
      assert.equal(y7ntView.style.display, "block");
      assert.equal(dom.titleText.textContent, "Y7NT");
      assert.equal(navItems[0].classList.contains("nav-item-active"), true);
      assert.equal(dom.nativeItem.classList.contains("nav-item-active"), false);

      // Token is NOT fetched until explicit Copy Token click
      assert.equal(env.getTokenRequestedCount(), 0);
      const copyBtn = [...y7ntView.querySelectorAll("button")].find((b) =>
        b.textContent.includes("复制 Token"),
      );
      assert.ok(copyBtn, "Copy Token button must exist");
      copyBtn.click();
      await new Promise((r) => setImmediate(r));
      assert.equal(env.getTokenRequestedCount(), 1);
      assert.deepEqual(env.clipboardWrites, ["COPIED_IN_MAIN"]);

      // Click 插件管理 tab -> switches view and updates title cleanly
      navItems[1].click();
      assert.equal(dom.titleText.textContent, "插件管理");
      assert.equal(navItems[1].classList.contains("nav-item-active"), true);
      assert.equal(navItems[0].classList.contains("nav-item-active"), false);

      // Toggle lite-tools switch -> persists + updates live counts + shows restart banner on BOTH pages
      const switches = y7ntView.querySelectorAll("setting-switch");
      assert.ok(switches.length >= 3, "must render switch for all plugins (enabled + disabled)");
      switches[1].click(); // lite-tools
      await new Promise((r) => setImmediate(r));
      assert.deepEqual(env.toggledCalls, [{ slug: "lite-tools", enabled: false }]);
      const pluginsBanner = y7ntView.querySelector(".y7nt-banner");
      assert.equal(pluginsBanner.classList.contains("is-visible"), true);
      assert.equal(y7ntView.querySelector(".y7nt-stat-strip").textContent.includes("待重启 1"), true);

      // File install uses window.y7nt.getPathForFile(file)
      const fileInput = y7ntView.querySelector('input[type="file"]') || [...y7ntView.querySelectorAll("input")].find((el) => el.type === "file");
      assert.ok(fileInput);
      fileInput.files = [{ name: "demo.zip" }];
      fileInput.dispatchEvent({ type: "change", target: fileInput });
      await new Promise((r) => setImmediate(r));
      assert.deepEqual(env.installCalls, ["resolved:demo.zip"]);

      // Switching back to Y7NT shows synced restart banner
      navItems[0].click();
      assert.equal(dom.titleText.textContent, "Y7NT");
      assert.equal(y7ntView.querySelector(".y7nt-banner").classList.contains("is-visible"), true);

      // Switch to lite-tools tab
      navItems[3].click();
      assert.equal(dom.titleText.textContent, "Lite Tools");
      assert.equal(navItems[3].classList.contains("nav-item-active"), true);

      // Switch back to native QQ tab
      dom.nativeItem.click();
      assert.equal(dom.nativeView.style.display, "block");
      assert.equal(y7ntView.style.display, "none");
      assert.equal(dom.titleText.textContent, "通用设置");
      assert.equal(dom.nativeItem.classList.contains("nav-item-active"), true);

      // Late-loaded plugin AFTER mount gets immediate onSettingWindowCreated invocation
      let lateView = null;
      env.sandbox.__y7ntRendererRegistry.register({
        slug: "late-plugin",
        name: "Late Plugin",
        thumb: "",
        pluginPath: "C:\\plugins\\late",
        module: {
          onSettingWindowCreated(view) {
            lateView = view;
          },
        },
      });
      assert.ok(lateView, "late-loaded plugin must receive onSettingWindowCreated immediately");
      assert.equal(dom.settingTab.querySelectorAll(".y7nt-nav-bar .nav-item").length, 5);
    });
  }

  it("uses Y7NT_UI_VERSION = 1.2.1 and reads dynamic bootMeta.version", async () => {
    assert.equal(Y7NT_UI_VERSION, "1.2.1");

    const env = createMockDomEnv({
      hash: "",
      pathname: "/setting/settings/common",
      bootMeta: { version: "0.2.9-custom", installVueHelper: false },
    });
    // Simulate settings IPC returning no explicit y7ntVersion so UI uses bootMeta.version
    env.sandbox.y7nt.settings.getState = async () => ({
      mode: "gui",
      versions: { electron: "40.2.0", chrome: "144.0.0", node: "24.0.0" },
      profile: "C:\\mock\\profile",
      wrapperHooked: true,
      plugins: [],
    });
    vm.runInNewContext(serializeSettingsUiSource(), env.sandbox);
    const dom = env.buildSettingsDom();
    env.sandbox.__y7ntRendererRegistry.mountSettingsNow();
    await new Promise((r) => setImmediate(r));
    const y7ntTab = dom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt"]');
    assert.ok(y7ntTab);
    y7ntTab.click();
    const y7ntView = dom.mainContent.querySelector(".y7nt-setting-view");
    assert.equal(y7ntView.textContent.includes("v0.2.9-custom"), true);
  });

  for (const shape of [
    { id: "text-and-comment", label: '[Text("通用"), Comment("")]' },
    { id: "icon-and-text", label: '[IconDiv, Text("通用")]' },
    { id: "single-span", label: '[Span("通用")]' },
    { id: "duplicate-texts", label: '[Text("Y7NT"), Text("通用")]' },
  ]) {
    it(`updates setting-title cleanly without concatenation for QQNT 9.9.33 shape ${shape.label}`, async () => {
      const env = createMockDomEnv({ hash: "", pathname: "/setting/settings/common" });
      vm.runInNewContext(serializeSettingsUiSource(), env.sandbox);
      const dom = env.buildSettingsDom({ titleShape: shape.id, nativeLabel: "通用" });
      env.sandbox.__y7ntRendererRegistry.mountSettingsNow();
      await new Promise((r) => setImmediate(r));

      const y7ntTab = dom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt"]');
      const pluginsTab = dom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt-plugins"]');
      assert.ok(y7ntTab);
      assert.ok(pluginsTab);

      y7ntTab.click();
      assert.equal(dom.settingTitle.textContent, "Y7NT");

      pluginsTab.click();
      assert.equal(dom.settingTitle.textContent, "插件管理");

      dom.nativeItem.click();
      assert.equal(dom.settingTitle.textContent, "通用");

      y7ntTab.click();
      assert.equal(dom.settingTitle.textContent, "Y7NT");
    });
  }

  it("leaves window.Proxy untouched when installVueHelper is false/unset", () => {
    const envUnset = createMockDomEnv({ hash: "", pathname: "/main" });
    const origProxy1 = envUnset.sandbox.Proxy;
    vm.runInNewContext(serializeSettingsUiSource(), envUnset.sandbox);
    assert.equal(envUnset.sandbox.Proxy, origProxy1);
    assert.equal(envUnset.sandbox[Symbol.for("y7nt.vue.proxy.hooked")], undefined);

    const envFalse = createMockDomEnv({
      hash: "",
      pathname: "/main",
      bootMeta: { version: "0.2.0", installVueHelper: false },
    });
    const origProxy2 = envFalse.sandbox.Proxy;
    vm.runInNewContext(serializeSettingsUiSource(), envFalse.sandbox);
    assert.equal(envFalse.sandbox.Proxy, origProxy2);
    assert.equal(envFalse.sandbox[Symbol.for("y7nt.vue.proxy.hooked")], undefined);
  });

  it("shows 0 status pills and hides router row in safe mode, and shows Bot 模式 + router row in bot mode", async () => {
    const safeEnv = createMockDomEnv({ hash: "", pathname: "/setting/settings/common" });
    safeEnv.sandbox.y7nt.settings.getState = async () => ({
      y7ntVersion: Y7NT_UI_VERSION,
      mode: "gui",
      securityProfile: "safe",
      versions: { electron: "40.2.0", chrome: "144.0.0", node: "24.0.0" },
      profile: "C:\\mock\\profile",
      wrapperHooked: false,
      milkyLoaded: false,
      plugins: [],
    });
    vm.runInNewContext(serializeSettingsUiSource(), safeEnv.sandbox);
    const safeDom = safeEnv.buildSettingsDom();
    safeEnv.sandbox.__y7ntRendererRegistry.mountSettingsNow();
    await new Promise((r) => setImmediate(r));
    safeDom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt"]').click();
    const safeView = safeDom.mainContent.querySelector(".y7nt-setting-view");
    const safePill = safeView.querySelector(".y7nt-hero .y7nt-badge");
    assert.ok(safePill);
    assert.equal(safePill.style.display, "none");
    assert.equal(safeView.textContent.includes("安全模式 · 零内核触碰"), false);
    assert.equal(safeView.textContent.includes("wrapper: 未挂钩"), false);
    assert.equal(safeView.querySelector('[data-row="router"]').style.display, "none");

    const botEnv = createMockDomEnv({ hash: "", pathname: "/setting/settings/common" });
    botEnv.sandbox.y7nt.settings.getState = async () => ({
      y7ntVersion: Y7NT_UI_VERSION,
      mode: "gui",
      securityProfile: "bot",
      versions: { electron: "40.2.0", chrome: "144.0.0", node: "24.0.0" },
      profile: "C:\\mock\\profile",
      wrapperHooked: false,
      milkyLoaded: true,
      milkyVersion: "1.3.0",
      milkyActionsCount: 42,
      plugins: [],
    });
    vm.runInNewContext(serializeSettingsUiSource(), botEnv.sandbox);
    const botDom = botEnv.buildSettingsDom();
    botEnv.sandbox.__y7ntRendererRegistry.mountSettingsNow();
    await new Promise((r) => setImmediate(r));
    botDom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt"]').click();
    const botView = botDom.mainContent.querySelector(".y7nt-setting-view");
    const botPill = botView.querySelector(".y7nt-hero .y7nt-badge");
    assert.equal(botPill.style.display, "inline-flex");
    assert.equal(botPill.classList.contains("y7nt-badge-brand"), true);
    assert.equal(botView.textContent.includes("Bot 模式"), true);
    assert.equal(botView.textContent.includes("wrapper: 未挂钩"), false);
    assert.equal(botView.querySelector('[data-row="router"]').style.display, "flex");
  });

  it("renders 设置 toggles calling updateConfig and collapsible 高级与诊断 card with graceful empty state", async () => {
    const configPatches = [];
    const env = createMockDomEnv({
      hash: "",
      pathname: "/setting/settings/common",
      bootMeta: { version: Y7NT_UI_VERSION, installVueHelper: false, settingsUiLazy: true },
    });
    env.sandbox.y7nt.settings.updateConfig = async (patch) => {
      configPatches.push(patch);
      return { ok: true, restartRequired: true };
    };
    env.sandbox.y7nt.settings.getState = async () => ({
      y7ntVersion: Y7NT_UI_VERSION,
      mode: "gui",
      securityProfile: "safe",
      autoMigrateOnUpdate: true,
      perfBoost: true,
      autoThrottleSlowPlugins: true,
      rendererCssBoost: false,
      versions: { electron: "40.2.0", chrome: "144.0.0", node: "24.0.0" },
      profile: "C:\\mock\\profile",
      wrapperHooked: false,
      plugins: [],
      perf: {
        eventLoopLag: { p50: 1.2, p95: 4.5, max: 18.9 },
        preloadBundleBytes: 9216,
        settingsUiLazy: true,
        plugins: [
          { slug: "lite-tools", calls: 12, avgMs: 2.3, maxMs: 9.1, throttled: false },
          { slug: "heavy-plugin", calls: 5, avgMs: 28.4, maxMs: 41.2, throttled: true },
        ],
      },
    });
    vm.runInNewContext(serializeSettingsUiSource(), env.sandbox);
    const dom = env.buildSettingsDom();
    env.sandbox.__y7ntRendererRegistry.mountSettingsNow();
    await new Promise((r) => setImmediate(r));
    dom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt"]').click();
    const view = dom.mainContent.querySelector(".y7nt-setting-view");

    // Verify diagnostics card starts collapsed and expands cleanly
    const diagCard = view.querySelector('[data-section="diagnostics"]');
    assert.ok(diagCard);
    const diagHead = diagCard.querySelector(".y7nt-page-head");
    const diagBody = diagCard.querySelector(".y7nt-diag-body");
    assert.equal(diagHead.getAttribute("aria-expanded"), "false");
    assert.equal(diagBody.style.display, "none");
    diagHead.click();
    assert.equal(diagHead.getAttribute("aria-expanded"), "true");
    assert.equal(diagBody.style.display, "block");

    // Verify settings and diagnostics labels
    assert.equal(view.textContent.includes("设置"), true);
    assert.equal(view.textContent.includes("高级与诊断"), true);
    assert.equal(view.textContent.includes("主线程延迟"), true);
    assert.equal(view.textContent.includes("预加载脚本体积"), true);
    assert.equal(view.textContent.includes("插件耗时"), true);
    assert.equal(view.textContent.includes("1.2 / 4.5 / 18.9 ms"), true);
    assert.equal(view.textContent.includes("9.0 KB"), true);
    assert.equal(view.textContent.includes("lite-tools"), true);
    assert.equal(view.textContent.includes("heavy-plugin"), true);
    assert.equal(view.textContent.includes("已暂停"), true);
    assert.equal(view.textContent.includes("已熔断"), false);

    // Toggle all 5 switches and verify defaults + updateConfig patches
    const migrateSw = view.querySelector('setting-switch[data-config-key="autoMigrateOnUpdate"]');
    const botSw = view.querySelector('setting-switch[data-config-key="securityProfile"]');
    const perfSw = view.querySelector('setting-switch[data-config-key="perfBoost"]');
    const throttleSw = view.querySelector('setting-switch[data-config-key="autoThrottleSlowPlugins"]');
    const cssSw = view.querySelector('setting-switch[data-config-key="rendererCssBoost"]');
    assert.ok(migrateSw && botSw && perfSw && throttleSw && cssSw);
    assert.equal(migrateSw.hasAttribute("is-active"), true);
    assert.equal(botSw.hasAttribute("is-active"), false);
    migrateSw.click();
    botSw.click();
    perfSw.click();
    throttleSw.click();
    cssSw.click();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(
      configPatches.map((p) => ({ ...p })),
      [
        { autoMigrateOnUpdate: false },
        { securityProfile: "bot" },
        { perfBoost: false },
        { autoThrottleSlowPlugins: false },
        { rendererCssBoost: true },
      ],
    );

    // Empty perf state gracefully shows 暂无采样数据
    const emptyEnv = createMockDomEnv({ hash: "", pathname: "/setting/settings/common" });
    emptyEnv.sandbox.y7nt.settings.getState = async () => ({
      y7ntVersion: Y7NT_UI_VERSION,
      securityProfile: "safe",
      versions: { electron: "40.2.0", chrome: "144.0.0", node: "24.0.0" },
      profile: "C:\\mock\\profile",
      plugins: [],
    });
    vm.runInNewContext(serializeSettingsUiSource(), emptyEnv.sandbox);
    const emptyDom = emptyEnv.buildSettingsDom();
    emptyEnv.sandbox.__y7ntRendererRegistry.mountSettingsNow();
    await new Promise((r) => setImmediate(r));
    emptyDom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt"]').click();
    const emptyView = emptyDom.mainContent.querySelector(".y7nt-setting-view");
    assert.equal(emptyView.textContent.includes("暂无采样数据"), true);
  });

  it("lazily installs Proxy hook ONLY when a plugin registers a vueMount or vueUnmount listener (and skips #/setting & lightweight windows)", () => {
    const env = createMockDomEnv({
      hash: "",
      pathname: "/main",
      bootMeta: { version: Y7NT_UI_VERSION, installVueHelper: true },
    });
    const origProxy = env.sandbox.Proxy;
    vm.runInNewContext(serializeSettingsUiSource(), env.sandbox);
    // MUST stay unhooked until a plugin actually registers a Vue listener
    assert.equal(env.sandbox.Proxy, origProxy);
    assert.equal(env.sandbox[Symbol.for("y7nt.vue.proxy.hooked")], undefined);

    // Registering a plugin WITHOUT Vue hooks must NOT install Proxy hook
    env.sandbox.__y7ntRendererRegistry.register({
      slug: "no-vue-plugin",
      name: "No Vue",
      thumb: "",
      pluginPath: "",
      module: { onSettingWindowCreated() {} },
    });
    assert.equal(env.sandbox.Proxy, origProxy);
    assert.equal(env.sandbox[Symbol.for("y7nt.vue.proxy.hooked")], undefined);

    // Now register a plugin WITH onVueComponentMount/Unmount -> hook installs lazily
    const mounted = [];
    const unmounted = [];
    env.sandbox.__y7ntRendererRegistry.register({
      slug: "vue-listener",
      name: "Vue Listener",
      thumb: "",
      pluginPath: "",
      module: {
        onVueComponentMount: (c) => mounted.push(c.uid),
        onVueComponentUnmount: (c) => unmounted.push(c.uid),
      },
    });
    assert.notEqual(env.sandbox.Proxy, origProxy);
    assert.equal(env.sandbox[Symbol.for("y7nt.vue.proxy.hooked")], true);

    // Normal component mount & unmount splices from el.__VUE__
    const hostEl = env.document.createElement("div");
    const comp = { uid: 7, vnode: { el: hostEl }, isUnmounted: false };
    new env.sandbox.Proxy({ _: comp }, {});
    assert.deepEqual(mounted, [7]);
    assert.equal(hostEl.__VUE__.length, 1);
    assert.equal(hostEl.__VUE__[0], comp);

    comp.isUnmounted = true;
    assert.deepEqual(unmounted, [7]);
    assert.equal(hostEl.__VUE__.length, 0, "unmounted component must be spliced out of el.__VUE__");

    // Detached non-HTMLElement node with null.parentElement must NOT throw
    const orphanNode = { nodeType: 3, parentElement: null, parentNode: null };
    const orphanComp = { uid: 8, vnode: { el: orphanNode }, isUnmounted: false };
    assert.doesNotThrow(() => new env.sandbox.Proxy({ _: orphanComp }, {}));
    orphanComp.isUnmounted = true;

    // On #/setting route, Proxy hook must NEVER install even with a Vue listener
    const settingEnv = createMockDomEnv({
      hash: "#/setting",
      pathname: "/index.html",
      bootMeta: { version: Y7NT_UI_VERSION, installVueHelper: true },
    });
    const settingOrigProxy = settingEnv.sandbox.Proxy;
    vm.runInNewContext(serializeSettingsUiSource(), settingEnv.sandbox);
    settingEnv.sandbox.__y7ntRendererRegistry.onVueComponentMount(() => {});
    assert.equal(settingEnv.sandbox.Proxy, settingOrigProxy);

    // On lightweight transient windows (#/tray, #/tooltip), Proxy hook must NEVER install
    const trayEnv = createMockDomEnv({
      hash: "#/tray",
      pathname: "/index.html",
      bootMeta: { version: Y7NT_UI_VERSION, installVueHelper: true },
    });
    const trayOrigProxy = trayEnv.sandbox.Proxy;
    vm.runInNewContext(serializeSettingsUiSource(), trayEnv.sandbox);
    trayEnv.sandbox.__y7ntRendererRegistry.onVueComponentUnmount(() => {});
    assert.equal(trayEnv.sandbox.Proxy, trayOrigProxy);
  });

  it("removes .vue-component class when last component unmounts and auto-registers module Vue hooks", () => {
    const env = createMockDomEnv({
      hash: "",
      pathname: "/main",
      bootMeta: { version: Y7NT_UI_VERSION, installVueHelper: true },
    });
    vm.runInNewContext(serializeSettingsUiSource(), env.sandbox);
    const mounted = [];
    const unmounted = [];
    env.sandbox.__y7ntRendererRegistry.register({
      slug: "auto-vue-plugin",
      name: "Auto Vue Plugin",
      module: {
        onVueComponentMount: (c) => mounted.push(c.uid),
        onVueComponentUnmount: (c) => unmounted.push(c.uid),
      },
    });
    assert.equal(env.sandbox.__y7ntVueMountListeners.size, 1);
    assert.equal(env.sandbox.__y7ntVueUnmountListeners.size, 1);

    const hostEl = env.document.createElement("div");
    const c1 = { uid: 10, vnode: { el: hostEl }, isUnmounted: false };
    const c2 = { uid: 11, vnode: { el: hostEl }, isUnmounted: false };
    new env.sandbox.Proxy({ _: c1 }, {});
    new env.sandbox.Proxy({ _: c2 }, {});
    assert.deepEqual(mounted, [10, 11]);
    assert.equal(hostEl.classList.contains("vue-component"), true);
    assert.equal(hostEl.__VUE__.length, 2);

    c1.isUnmounted = true;
    assert.deepEqual(unmounted, [10]);
    assert.equal(hostEl.__VUE__.length, 1);
    assert.equal(hostEl.classList.contains("vue-component"), true);

    c2.isUnmounted = true;
    assert.deepEqual(unmounted, [10, 11]);
    assert.equal(hostEl.__VUE__.length, 0);
    assert.equal(hostEl.classList.contains("vue-component"), false);
  });
});

describe("vue-hook/standalone", () => {
  it("emits compact valid ES2020 JS with 0 XHR, 0 sendSync, 0 setInterval", () => {
    const src = serializeVueHookSource();
    assert.doesNotThrow(() => new Function(src));
    assert.equal(/XMLHttpRequest/i.test(src), false);
    assert.equal(/\.sendSync\s*\(/.test(src), false);
    assert.equal(/\bsetInterval\s*\(/.test(src), false);
    const bytes = Buffer.byteLength(src, "utf8");
    assert.ok(bytes > 1000 && bytes <= 4096, `Expected compact vue-hook bundle (<= 4 KB), got ${bytes} bytes`);
  });

  it("works standalone on #/main without settings-ui.js, handles vnode.el assignment, unmount cleanup, detached nodes, non-configurable descriptors, and idempotency", () => {
    const env = createMockDomEnv({ hash: "#/main", pathname: "/index.html" });
    const origProxy = env.sandbox.Proxy;

    // Preload stub buffered a plugin with Vue hooks before vue-hook ran
    const pendingMounted = [];
    const pendingUnmounted = [];
    env.sandbox.__y7ntPendingPlugins = [
      {
        slug: "lite-tools",
        module: {
          onVueComponentMount: (c) => pendingMounted.push(c.uid),
          onVueComponentUnmount: (c) => pendingUnmounted.push(c.uid),
        },
      },
    ];

    vm.runInNewContext(serializeVueHookSource(), env.sandbox);
    const hookedProxy = env.sandbox.Proxy;
    assert.notEqual(hookedProxy, origProxy);
    assert.equal(env.sandbox[Symbol.for("y7nt.vue.hook.installed")], true);
    assert.equal(env.sandbox[Symbol.for("y7nt.vue.proxy.hooked")], true);
    assert.ok(env.sandbox.__y7ntVueHookDispatch);
    assert.ok(env.sandbox.__y7ntVueMountListeners instanceof Set);
    assert.ok(env.sandbox.__y7ntVueUnmountListeners instanceof Set);

    // Loading twice must be strictly idempotent (no double-wrap, no double-fire)
    vm.runInNewContext(serializeVueHookSource(), env.sandbox);
    assert.equal(env.sandbox.Proxy, hookedProxy);

    // Also subscribe directly via shared listener Set
    const directMounted = [];
    const directUnmounted = [];
    env.sandbox.__y7ntVueMountListeners.add((c) => directMounted.push(c.uid));
    env.sandbox.__y7ntVueUnmountListeners.add((c) => directUnmounted.push(c.uid));

    // Deferred mount: vnode.el starts null, then assigned later
    const comp1 = { uid: 1, vnode: { el: null }, isUnmounted: false };
    new env.sandbox.Proxy({ _: comp1 }, {});
    assert.deepEqual(pendingMounted, []);
    assert.deepEqual(directMounted, []);

    const hostEl = env.document.createElement("div");
    comp1.vnode.el = hostEl;
    assert.deepEqual(pendingMounted, [1]);
    assert.deepEqual(directMounted, [1]);
    assert.equal(hostEl.__VUE__.length, 1);
    assert.equal(hostEl.__VUE__[0], comp1);
    assert.equal(hostEl.classList.contains("vue-component"), true);

    // Unmount splices component and removes .vue-component when empty
    comp1.isUnmounted = true;
    assert.deepEqual(pendingUnmounted, [1]);
    assert.deepEqual(directUnmounted, [1]);
    assert.equal(hostEl.__VUE__.length, 0);
    assert.equal(hostEl.classList.contains("vue-component"), false);

    // Detached/non-HTMLElement node must NOT crash on null.parentElement
    const orphanNode = { nodeType: 3, parentElement: null, parentNode: null };
    const orphanComp = { uid: 2, vnode: { el: orphanNode }, isUnmounted: false };
    assert.doesNotThrow(() => new env.sandbox.Proxy({ _: orphanComp }, {}));
    assert.deepEqual(directMounted, [1, 2]);
    orphanComp.isUnmounted = true;
    assert.deepEqual(directUnmounted, [1, 2]);

    // Non-configurable vnode.el / isUnmounted descriptors must NOT throw
    const lockedVnode = {};
    Object.defineProperty(lockedVnode, "el", { value: null, writable: true, configurable: false, enumerable: true });
    const lockedComp = { uid: 3, vnode: lockedVnode };
    Object.defineProperty(lockedComp, "isUnmounted", { value: false, writable: true, configurable: false, enumerable: true });
    assert.doesNotThrow(() => new env.sandbox.Proxy({ _: lockedComp }, {}));

    // Loading settings-ui.js afterward must NOT double-wrap Proxy or double-fire listeners
    vm.runInNewContext(serializeSettingsUiSource(), env.sandbox);
    assert.equal(env.sandbox.Proxy, hookedProxy);
    const hostEl2 = env.document.createElement("div");
    const comp4 = { uid: 4, vnode: { el: hostEl2 }, isUnmounted: false };
    new env.sandbox.Proxy({ _: comp4 }, {});
    assert.deepEqual(pendingMounted, [1, 2, 4]);
    assert.deepEqual(directMounted, [1, 2, 4]);
    comp4.isUnmounted = true;
    assert.deepEqual(pendingUnmounted, [1, 2, 4]);
    assert.deepEqual(directUnmounted, [1, 2, 4]);
    assert.equal(hostEl2.__VUE__.length, 0);
    assert.equal(hostEl2.classList.contains("vue-component"), false);
  });
});

describe("preload-bundle/lazy-settings-and-perf-boost", () => {
  const baseLiteLoaderData = {
    versions: { qqnt: "9.9.33", electron: "40.2.0", y7nt: Y7NT_UI_VERSION },
    os: { platform: "win32" },
    package: {
      liteloader: { name: "LiteLoaderQQNT", version: "1.0.0" },
      qqnt: { version: "9.9.33" },
    },
    path: { root: "C:\\y7nt", profile: "C:\\profile", data: "C:\\profile\\data", plugins: "C:\\profile\\plugins" },
    plugins: {},
  };

  it("emits a tiny (< 15 KB) bundle with NO inlined settings-ui CSS/HTML when settingsUiUrl is provided", () => {
    const bundle = buildLivePreloadBundleCode({
      liteLoaderData: baseLiteLoaderData,
      mode: "gui",
      y7ntVersion: Y7NT_UI_VERSION,
      plugins: [],
      installVueHelper: false,
      settingsUiUrl: "y7nt://internal/settings-ui.js",
      perfBoost: true,
    });
    const byteSize = Buffer.byteLength(bundle, "utf8");
    assert.ok(byteSize < 15 * 1024, `Expected lazy preload bundle < 15 KB, got ${byteSize} bytes`);
    assert.equal(bundle.includes("y7nt-settings-style"), false, "must NOT inline settings-ui CSS");
    assert.equal(bundle.includes("Y7NT 信息"), false, "must NOT inline settings-ui HTML");
    assert.equal(/XMLHttpRequest/i.test(bundle), false);
    assert.equal(/\.sendSync\s*\(/.test(bundle), false);
    assert.equal(/\bsetInterval\s*\(/.test(bundle), false);
  });

  it("lazy-loads settingsUiUrl only on settings route/hashchange, skips lightweight windows, micro-batches plugins by 4, and exposes updateConfig + getMetrics", async () => {
    const plugins = Array.from({ length: 6 }, (_, i) => ({
      slug: `plugin-${i + 1}`,
      rendererUrl: `local:///plugins/plugin-${i + 1}.js`,
    }));
    const bundle = buildLivePreloadBundleCode({
      liteLoaderData: baseLiteLoaderData,
      mode: "gui",
      y7ntVersion: Y7NT_UI_VERSION,
      plugins,
      installVueHelper: false,
      settingsUiUrl: "y7nt://internal/settings-ui.js",
      perfBoost: true,
    });

    function runBundleInWindow({ hash, pathname }) {
      const injected = [];
      const idleQueue = [];
      const listeners = new Map();
      const exposed = {};
      const invoked = [];
      const sandbox = {
        console,
        Symbol,
        Object,
        Array,
        Set,
        Map,
        Promise,
        Error,
        JSON,
        setTimeout: (fn) => { idleQueue.push(fn); return idleQueue.length; },
        requestIdleCallback: (fn) => { idleQueue.push(fn); return idleQueue.length; },
        location: { hash, pathname },
        addEventListener: (type, fn) => {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(fn);
        },
        removeEventListener: (type, fn) => {
          const list = listeners.get(type);
          if (list) listeners.set(type, list.filter((f) => f !== fn));
        },
        require: (id) => {
          if (id === "electron") {
            return {
              contextBridge: { exposeInMainWorld: (k, v) => { exposed[k] = v; } },
              ipcRenderer: {
                invoke: async (ch, ...args) => {
                  invoked.push({ ch, args });
                  return { ok: true };
                },
              },
            };
          }
          throw new Error(`Unexpected require: ${id}`);
        },
        document: {
          readyState: "complete",
          head: { appendChild: (el) => injected.push(el) },
          createElement: (tag) => ({ tag }),
          addEventListener() {},
        },
      };
      sandbox.globalThis = sandbox;
      sandbox.window = sandbox;
      vm.runInNewContext(bundle, sandbox);
      return {
        sandbox,
        injected,
        idleQueue,
        exposed,
        invoked,
        navigate(nextHash) {
          sandbox.location.hash = nextHash;
          for (const fn of [...(listeners.get("hashchange") || [])]) fn({});
        },
      };
    }

    // 1. On #/main: does NOT load settings-ui yet; batches first 4 plugins, schedules remaining 2
    const mainWin = runBundleInWindow({ hash: "#/main", pathname: "/index.html" });
    assert.equal(
      mainWin.injected.some((el) => el.src === "y7nt://internal/settings-ui.js"),
      false,
    );
    assert.equal(
      mainWin.injected.filter((el) => el.type === "module" && el.src.startsWith("local:///")).length,
      4,
    );
    assert.equal(mainWin.idleQueue.length, 1);
    mainWin.idleQueue.shift()();
    assert.equal(
      mainWin.injected.filter((el) => el.type === "module" && el.src.startsWith("local:///")).length,
      6,
    );

    // Navigating to #/setting triggers lazy load once
    mainWin.navigate("#/setting");
    mainWin.navigate("#/setting/common");
    assert.equal(
      mainWin.injected.filter((el) => el.src === "y7nt://internal/settings-ui.js").length,
      1,
    );

    // Exposed IPC helpers
    await mainWin.exposed.y7nt.settings.updateConfig({ perfBoost: false });
    await mainWin.exposed.y7nt.perf.getMetrics();
    assert.deepEqual(mainWin.invoked, [
      { ch: "y7nt:vnext:renderer-manifest", args: [] },
      { ch: "y7nt:settings:updateConfig", args: [{ perfBoost: false }] },
      { ch: "y7nt:settings:getPerfMetrics", args: [] },
    ]);

    // 2. On #/tray lightweight transient window: skips both settings-ui and renderer plugin imports
    const trayWin = runBundleInWindow({ hash: "#/tray", pathname: "/index.html" });
    assert.equal(trayWin.sandbox[Symbol.for("y7nt.preload.report")].skippedLightweight, true);
    assert.equal(trayWin.injected.filter((el) => el.type === "module").length, 0);
  });
});

describe("safe-asset-and-local-protocol/virtual-and-lru", () => {
  it("serves in-memory virtualAssets, caches realpath lookups via bounded LRU, streams large files, and blocks traversal/symlinks", async () => {
    const root = mkdtempSync(join(tmpdir(), "y7nt-safe-asset-"));
    const outside = mkdtempSync(join(tmpdir(), "y7nt-safe-outside-"));
    try {
      compat.clearLocalProtocolCache();

      const assetFile = join(root, "hello.js");
      writeFileSync(assetFile, "export const ok = true;", "utf8");
      const ephemeralFile = join(root, "ephemeral.js");
      writeFileSync(ephemeralFile, "export const tmp = 1;", "utf8");
      const largeFile = join(root, "big.bin");
      const largeContent = Buffer.alloc(300 * 1024, 0x61);
      writeFileSync(largeFile, largeContent);
      const secretFile = join(outside, "secret.txt");
      writeFileSync(secretFile, "top-secret", "utf8");

      const virtualAssets = new Map([
        ["internal/settings-ui.js", { body: "export const ui = '0.7.0';", contentType: "text/javascript; charset=utf-8" }],
      ]);

      const safeHandler = createSafeAssetHandler({
        allowedRoots: [root],
        virtualAssets,
      });

      // Virtual asset served from memory without disk read
      const virtRes = await safeHandler({ url: "y7nt://internal/settings-ui.js" });
      assert.equal(virtRes.status, 200);
      assert.equal(await virtRes.text(), "export const ui = '0.7.0';");
      assert.match(virtRes.headers.get("content-type") ?? "", /javascript/);
      assert.equal(virtRes.headers.get("access-control-allow-origin"), "*");

      // Traversal rejected even when virtualAssets is configured (including raw .. before URL normalization)
      const travRes = await safeHandler({ url: "y7nt://assets/../../etc/passwd" });
      assert.equal(travRes.status, 403);

      // LRU cache avoids repeated disk realpath syscalls and evicts cleanly on ENOENT
      const firstEph = resolveSafeAssetPath("y7nt://assets/ephemeral.js", [root]);
      assert.equal(firstEph.ok, true);
      unlinkSync(ephemeralFile);
      // Still served from LRU cache within TTL
      const cachedEph = resolveSafeAssetPath("y7nt://assets/ephemeral.js", [root]);
      assert.equal(cachedEph.ok, true);
      // Async handler hits ENOENT, evicts cache entry, and returns 404
      const ephRes = await safeHandler({ url: "y7nt://assets/ephemeral.js" });
      assert.equal(ephRes.status, 404);
      const afterEvict = resolveSafeAssetPath("y7nt://assets/ephemeral.js", [root], { requireExists: true });
      assert.equal(afterEvict.ok, false);
      assert.equal(afterEvict.status, 404);

      // Large file (> 256 KB) streams cleanly
      const bigRes = await safeHandler({ url: "y7nt://assets/big.bin" });
      assert.equal(bigRes.status, 200);
      assert.equal(Number(bigRes.headers.get("content-length")), largeContent.byteLength);
      const bigBuf = Buffer.from(await bigRes.arrayBuffer());
      assert.equal(bigBuf.byteLength, largeContent.byteLength);

      // Local protocol handler virtual asset + traversal rejection + LRU cache stats
      const localHandler = compat.createLocalProtocolHandler({
        allowedRoots: [root],
        virtualAssets,
      });
      const localVirt = await localHandler(new Request("local://internal/settings-ui.js"));
      assert.equal(localVirt.status, 200);
      assert.equal(await localVirt.text(), "export const ui = '0.7.0';");
      assert.equal(localVirt.headers.get("access-control-allow-origin"), "*");
      const localTrav = await localHandler(new Request("local://internal/../../etc/passwd"));
      assert.equal(localTrav.status, 403);

      const localUrl = compat.pathToLocalProtocolUrl(assetFile);
      assert.equal((await localHandler(new Request(localUrl))).status, 200);
      const localStats1 = compat.getLocalProtocolCacheStats();
      assert.equal((await localHandler(new Request(localUrl))).status, 200);
      const localStats2 = compat.getLocalProtocolCacheStats();
      assert.ok(localStats2.hits > localStats1.hits, "local protocol LRU cache must hit on repeat loads");

      // Symlink escape rejected with 403 when OS permits symlink creation
      const linkPath = join(root, "escape-link.txt");
      let symlinkCreated = false;
      try {
        symlinkSync(secretFile, linkPath);
        symlinkCreated = true;
      } catch {
        // Windows without Developer Mode may disallow file symlinks
      }
      if (symlinkCreated) {
        const escapeRes = await safeHandler({ url: "y7nt://assets/escape-link.txt" });
        assert.equal(escapeRes.status, 403);
        const localEscape = await localHandler(new Request(compat.pathToLocalProtocolUrl(linkPath)));
        assert.equal(localEscape.status, 403);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("preload-bundle/v061-blank-pool-and-pending-registry", () => {
  function runPreloadWindow({ hash = "#/blank", pathname = "/renderer/index.html", href = undefined } = {}) {
    const injected = [];
    const executedMainWorld = [];
    const idleQueue = [];
    const listeners = new Map();
    const bundle = buildLivePreloadBundleCode({
      liteLoaderData: {
        versions: { y7nt: "0.7.0", qqnt: "9.9.33-51728" },
        os: { platform: "win32" },
        package: { liteloader: { name: "LL", version: "4.0.0" }, qqnt: { version: "9.9.33-51728" } },
        path: { root: "C:\\mock", profile: "C:\\mock", data: "C:\\mock\\data", plugins: "C:\\mock\\plugins" },
        plugins: {},
      },
      mode: "gui",
      y7ntVersion: "0.7.0",
      plugins: [
        { slug: "p1", name: "P1", rendererUrl: "local:///p1.js" },
        { slug: "p2", name: "P2", rendererUrl: "local:///p2.js" },
      ],
      installVueHelper: false,
      settingsUiUrl: "y7nt://internal/settings-ui.js",
      perfBoost: true,
    });
    const sandbox = {
      Symbol, Object, Array, Map, Set, Promise, RegExp, JSON, Error, String, Boolean, Math, Number,
      console: { log() {}, warn() {}, error() {} },
      location: { hash, pathname, href: href ?? `app://./renderer/index.html${hash}` },
      requestIdleCallback: (fn) => idleQueue.push(fn),
      setTimeout: (fn) => idleQueue.push(fn),
      addEventListener: (type, fn) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener: (type, fn) => {
        listeners.get(type)?.delete(fn);
      },
      require: (id) => {
        if (id === "electron") {
          return {
            contextBridge: { exposeInMainWorld() {} },
            ipcRenderer: { invoke: async () => ({ ok: true }) },
          };
        }
        throw new Error(`Unexpected require: ${id}`);
      },
      document: {
        readyState: "complete",
        head: {
          appendChild: (el) => {
            injected.push(el);
            if (el.textContent) {
              executedMainWorld.push(el.textContent);
            }
          },
        },
        createElement: (tag) => ({ tag }),
        addEventListener() {},
      },
    };
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    vm.runInNewContext(bundle, sandbox);
    return {
      sandbox,
      injected,
      executedMainWorld,
      idleQueue,
      navigate(nextHash) {
        sandbox.location.hash = nextHash;
        sandbox.location.href = `app://./renderer/index.html${nextHash}`;
        for (const fn of [...(listeners.get("hashchange") || [])]) fn({});
      },
    };
  }

  it("defers on #/blank pool then activates renderers and lazy settings-ui on hashchange to #/setting", () => {
    const win = runPreloadWindow({ hash: "#/blank" });
    assert.equal(win.sandbox[Symbol.for("y7nt.preload.report")].skippedLightweight, true);
    assert.equal(win.injected.filter((el) => el.type === "module").length, 0);

    win.navigate("#/setting/settings/common");
    assert.equal(
      win.injected.filter((el) => el.src === "y7nt://internal/settings-ui.js").length,
      1,
    );
    assert.equal(
      win.injected.filter((el) => el.type === "module" && el.src.startsWith("local:///")).length,
      2,
    );
    assert.ok(
      win.executedMainWorld.some((code) => code.includes("__y7ntPendingPlugins")),
      "must inject __y7ntPendingPlugins stub before plugin modules",
    );
  });

  it("defers on #/blank pool then activates renderers WITHOUT settings-ui on hashchange to #/main", () => {
    const win = runPreloadWindow({ hash: "#/blank" });
    assert.equal(win.injected.filter((el) => el.type === "module").length, 0);

    win.navigate("#/main");
    assert.equal(
      win.injected.filter((el) => el.src === "y7nt://internal/settings-ui.js").length,
      0,
    );
    assert.equal(
      win.injected.filter((el) => el.type === "module" && el.src.startsWith("local:///")).length,
      2,
    );
  });

  it("drains __y7ntPendingPlugins buffered by the preload stub when settings-ui.js executes", () => {
    const env = createMockDomEnv({
      hash: "#/setting/settings/common",
      pathname: "/renderer/index.html",
      bootMeta: { version: "1.0.0", installVueHelper: false },
    });
    const dom = env.buildSettingsDom();

    // Simulate preload stub installed before settings-ui.js arrives
    vm.runInNewContext(
      `globalThis.__y7ntPendingPlugins = [];
       Object.defineProperty(globalThis, '__y7ntRendererRegistry', {
         value: { __y7ntStub: true, register: function (m) { globalThis.__y7ntPendingPlugins.push(m); } },
         configurable: true, writable: true, enumerable: false
       });`,
      env.sandbox,
    );

    let earlyView = null;
    env.sandbox.__y7ntRendererRegistry.register({
      slug: "early-plugin",
      name: "Early Plugin",
      module: {
        onSettingWindowCreated(view) {
          earlyView = view;
        },
      },
    });
    assert.equal(env.sandbox.__y7ntPendingPlugins.length, 1);

    vm.runInNewContext(serializeSettingsUiSource(), env.sandbox);
    assert.equal(env.sandbox.__y7ntRendererRegistry.__y7ntStub, undefined);
    assert.equal(env.sandbox.__y7ntPendingPlugins.length, 0);
    assert.ok(earlyView, "early buffered plugin must receive onSettingWindowCreated after drain");
    assert.equal(dom.settingTab.querySelectorAll(".y7nt-nav-bar .nav-item").length, 4);
  });

  it("supports 插件管理 search, segmented filter pills, no-match empty state, 清除筛选, and refined delete modal", async () => {
    const env = createMockDomEnv({ hash: "", pathname: "/setting/settings/common" });
    vm.runInNewContext(serializeSettingsUiSource(), env.sandbox);
    const dom = env.buildSettingsDom();
    env.sandbox.__y7ntRendererRegistry.mountSettingsNow();
    await new Promise((r) => setImmediate(r));

    const pluginsTab = dom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt-plugins"]');
    const infoTab = dom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt"]');
    assert.ok(pluginsTab && infoTab);
    pluginsTab.click();
    const view = dom.mainContent.querySelector(".y7nt-setting-view");

    // Initial stats: 3 installed (ipc_interceptor, lite-tools, disabled-demo), 2 enabled, 1 disabled, 0 pending
    const statText = () => view.querySelector(".y7nt-stat-strip").textContent;
    assert.equal(statText().includes("已安装 3"), true);
    assert.equal(statText().includes("已启用 2"), true);
    assert.equal(statText().includes("已禁用 1"), true);
    assert.equal(statText().includes("待重启 0"), true);
    const pendingAuthChip = [...view.querySelectorAll(".y7nt-stat")].find((el) => el.textContent.includes("待授权"));
    assert.ok(pendingAuthChip, "待授权 stat chip must exist");
    assert.equal(pendingAuthChip.style.display, "none", "待授权 chip must stay hidden when count is 0");
    assert.equal(view.querySelectorAll(".y7nt-plugin-card").length, 3);

    // Filter pills: 全部 / 已启用 / 已禁用 / 主题 / 扩展
    const clickFilter = (key) => view.querySelector(`.y7nt-filter-pill[data-filter="${key}"]`).click();
    clickFilter("enabled");
    assert.equal(view.querySelectorAll(".y7nt-plugin-card").length, 2);
    assert.equal(view.querySelector('.y7nt-filter-pill[data-filter="enabled"]').getAttribute("aria-pressed"), "true");

    clickFilter("disabled");
    assert.equal(view.querySelectorAll(".y7nt-plugin-card").length, 1);
    assert.equal(view.querySelector(".y7nt-plugin-card").getAttribute("data-slug"), "disabled-demo");

    clickFilter("theme");
    assert.equal(view.querySelectorAll(".y7nt-plugin-card").length, 1);
    assert.equal(view.querySelector(".y7nt-plugin-card").getAttribute("data-slug"), "disabled-demo");

    clickFilter("extension");
    assert.equal(view.querySelectorAll(".y7nt-plugin-card").length, 1);
    assert.equal(view.querySelector(".y7nt-plugin-card").getAttribute("data-slug"), "lite-tools");

    clickFilter("all");
    assert.equal(view.querySelectorAll(".y7nt-plugin-card").length, 3);

    // Live case-insensitive search across name/slug/description
    const searchInput = view.querySelector(".y7nt-search-input");
    const clearBtn = view.querySelector(".y7nt-search-clear");
    searchInput.value = "ENHANCE";
    searchInput.dispatchEvent({ type: "input", target: searchInput });
    assert.equal(clearBtn.classList.contains("is-visible"), true);
    assert.equal(view.querySelectorAll(".y7nt-plugin-card").length, 1);
    assert.equal(view.querySelector(".y7nt-plugin-card").getAttribute("data-slug"), "lite-tools");

    // No-match empty state + 清除筛选 button
    searchInput.value = "zzz-no-such-plugin";
    searchInput.dispatchEvent({ type: "input", target: searchInput });
    assert.equal(view.querySelectorAll(".y7nt-plugin-card").length, 0);
    assert.equal(view.textContent.includes("未找到匹配的插件"), true);
    const resetBtn = [...view.querySelectorAll("button")].find((b) => b.textContent.includes("清除筛选"));
    assert.ok(resetBtn, "清除筛选 button must be rendered on no-match state");
    resetBtn.click();
    assert.equal(searchInput.value, "");
    assert.equal(clearBtn.classList.contains("is-visible"), false);
    assert.equal(view.querySelectorAll(".y7nt-plugin-card").length, 3);

    // Refined delete modal: arms warning row on checkbox, cancel closes, confirm calls deletePlugin with { deleteData, revokePermissions }
    const liteCard = view.querySelector('.y7nt-plugin-card[data-slug="lite-tools"]');
    const delBtn = [...liteCard.querySelectorAll("button")].find((b) => b.textContent.includes("删除"));
    assert.ok(delBtn);
    delBtn.click();
    const modal = view.querySelector("setting-modal");
    assert.equal(modal.getActive(), true);
    const modalRow = modal.querySelector(".y7nt-modal-row");
    const modalCheckbox = modalRow.querySelector('input[type="checkbox"]');
    assert.ok(modalCheckbox, "delete modal must render an accessible checkbox");
    assert.equal(modalRow.textContent.includes("同时清理插件数据与已授权权限"), true);
    assert.equal(modalRow.classList.contains("is-armed"), false);
    modalCheckbox.checked = true;
    modalCheckbox.dispatchEvent({ type: "change", target: modalCheckbox });
    assert.equal(modalRow.classList.contains("is-armed"), true);

    // Cancel clears without deleting
    const cancelBtn = [...modal.querySelectorAll("button")].find((b) => b.textContent.includes("取消"));
    cancelBtn.click();
    assert.equal(modal.getActive(), false);
    assert.equal(env.deleteCalls.length, 0);

    // Reopen, check cleanup checkbox ON, confirm delete
    delBtn.click();
    assert.equal(modal.getActive(), true);
    assert.equal(modalRow.classList.contains("is-armed"), false);
    assert.equal(modalCheckbox.checked, false);
    modalCheckbox.checked = true;
    modalCheckbox.dispatchEvent({ type: "change", target: modalCheckbox });
    const confirmBtn = [...modal.querySelectorAll("button")].find((b) => b.textContent.includes("确认删除"));
    confirmBtn.click();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(JSON.parse(JSON.stringify(env.deleteCalls)), [
      { slug: "lite-tools", deleteData: { deleteData: true, revokePermissions: true } },
    ]);
    assert.equal(statText().includes("待重启 1"), true);
    assert.equal(view.querySelector(".y7nt-banner").classList.contains("is-visible"), true);

    // Refresh button on Y7NT 信息 syncs both pages
    infoTab.click();
    const refreshBtn = [...view.querySelectorAll("button")].find((b) => b.textContent.includes("刷新"));
    assert.ok(refreshBtn);
    refreshBtn.click();
    await new Promise((r) => setImmediate(r));
    assert.equal(view.querySelector(".y7nt-banner").classList.contains("is-visible"), true);
  });

  it("supports keyboard navigation (/ & Esc), SettingModal a11y + focus restore, drag-and-drop install, rich plugin cards, sanitized diagnostic export, direct-only divider cleanup, and async hook error handling", async () => {
    const env = createMockDomEnv({
      hash: "",
      pathname: "/setting/settings/common",
      bootMeta: { version: Y7NT_UI_VERSION, installVueHelper: false, settingsUiLazy: true },
    });
    // Upgrade mock document with activeElement + keydown dispatch for a11y/keyboard tests
    const docListeners = new Map();
    env.document.activeElement = null;
    env.document.addEventListener = (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    };
    env.document.removeEventListener = (type, fn) => {
      const arr = docListeners.get(type);
      if (arr) docListeners.set(type, arr.filter((f) => f !== fn));
    };
    const emitKey = (key, target = env.document.body) => {
      const ev = { key, target, preventDefault() {}, stopPropagation() {} };
      for (const fn of [...(docListeners.get("keydown") || [])]) fn(ev);
    };

    const secretToken = "TOP_SECRET_DIAG_TOKEN";
    env.sandbox.y7nt.settings.getState = async () => ({
      y7ntVersion: Y7NT_UI_VERSION,
      mode: "gui",
      securityProfile: "bot",
      versions: { electron: "40.2.0", chrome: "144.0.0", node: "24.0.0" },
      profile: "C:\\mock\\profile",
      routerUrl: "http://127.0.0.1:45678",
      hasRouterToken: true,
      routerToken: secretToken,
      uin: "123456789",
      perf: {
        eventLoopLag: { p50: 1.0, p95: 3.0, max: 9.0 },
        preloadBundleBytes: 10240,
        settingsUiLazy: true,
        plugins: [
          { slug: "rich-plugin", calls: 8, avgMs: 26.5, maxMs: 32.0, slowCalls: 3, throttled: false },
        ],
      },
      plugins: [
        {
          slug: "rich-plugin",
          name: "Rich Plugin",
          version: "2.1.0",
          type: "extension",
          description: "Full metadata",
          authors: [{ name: "Bob" }, "Carol"],
          repository: "https://github.com/example/rich-plugin",
          dependencies: ["dep-a", "dep-b"],
          thumb: "local:///thumb.png",
          disabled: false,
        },
        {
          slug: "unsafe-repo",
          name: "Unsafe Repo",
          version: "1.0.0",
          type: "extension",
          repository: "javascript:alert(1)",
          disabled: false,
        },
      ],
    });

    vm.runInNewContext(serializeSettingsUiSource(), env.sandbox);
    const dom = env.buildSettingsDom();

    // Register plugin with rejecting async onSettingWindowCreated (must not crash)
    env.sandbox.__y7ntRendererRegistry.register({
      slug: "async-fail-plug",
      name: "Async Fail",
      module: {
        async onSettingWindowCreated() {
          throw new Error("boom");
        },
      },
    });

    env.sandbox.__y7ntRendererRegistry.mountSettingsNow();
    await new Promise((r) => setImmediate(r));

    // 1. Direct-only SettingList._updateDividers() leaves nested list dividers untouched
    const outerList = env.document.createElement("setting-list");
    const innerList = env.document.createElement("setting-list");
    const nestedDivider = env.document.createElement("setting-divider");
    nestedDivider.setAttribute("data-nested", "1");
    innerList.appendChild(nestedDivider);
    outerList.appendChild(innerList);
    outerList.shadowRoot.querySelector("slot").assignedElements = () => [innerList];
    outerList._updateDividers();
    assert.equal(innerList.children.includes(nestedDivider), true, "nested setting-divider must not be removed by outer list");

    // 2. Sanitized diagnostic export strips token and UIN/account IDs
    const infoTab = dom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt"]');
    const pluginsTab = dom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt-plugins"]');
    infoTab.click();
    const view = dom.mainContent.querySelector(".y7nt-setting-view");
    view.querySelector('[data-section="diagnostics"] .y7nt-page-head').click();
    const diagBtn = [...view.querySelectorAll("button")].find((b) => b.textContent.includes("复制诊断信息"));
    assert.ok(diagBtn, "复制诊断信息 button must exist");
    diagBtn.click();
    await new Promise((r) => setImmediate(r));
    assert.equal(env.clipboardWrites.length, 1);
    const exportedRaw = env.clipboardWrites[0];
    assert.equal(exportedRaw.includes(secretToken), false, "diagnostics must strip router token");
    assert.equal(exportedRaw.includes("123456789"), false, "diagnostics must strip UIN");
    const exported = JSON.parse(exportedRaw);
    assert.equal(exported.securityProfile, "bot");
    assert.equal(exported.plugins.length, 2);

    // 3. Rich plugin cards: authors, safe repo link (blocks javascript:), deps chips, slow-call warning badge
    pluginsTab.click();
    const richCard = view.querySelector('.y7nt-plugin-card[data-slug="rich-plugin"]');
    assert.ok(richCard);
    assert.equal(richCard.textContent.includes("Bob, Carol"), true);
    assert.equal(richCard.textContent.includes("dep-a"), true);
    assert.equal(richCard.textContent.includes("dep-b"), true);
    assert.equal(richCard.textContent.includes("卡顿 3/5"), true);
    const repoLink = richCard.querySelector("a.y7nt-repo-link");
    assert.ok(repoLink && repoLink.getAttribute("href") === "https://github.com/example/rich-plugin");
    const unsafeCard = view.querySelector('.y7nt-plugin-card[data-slug="unsafe-repo"]');
    assert.equal(unsafeCard.querySelector("a.y7nt-repo-link"), null, "javascript: repo URL must be rejected");

    // 4. Drag-and-drop install zone
    const dropzone = view.querySelector(".y7nt-dropzone");
    assert.ok(dropzone);
    dropzone.dispatchEvent({ type: "dragover", preventDefault() {}, dataTransfer: {} });
    assert.equal(dropzone.classList.contains("is-dragover"), true);
    dropzone.dispatchEvent({
      type: "drop",
      preventDefault() {},
      dataTransfer: { files: [{ name: "dropped.zip" }] },
    });
    assert.equal(dropzone.classList.contains("is-dragover"), false);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(env.installCalls, ["resolved:dropped.zip"]);

    // 5. Keyboard navigation: '/' focuses search, 'Esc' clears search or closes modal
    const searchInput = view.querySelector(".y7nt-search-input");
    let focusedCount = 0;
    searchInput.focus = () => {
      focusedCount += 1;
      env.document.activeElement = searchInput;
    };
    emitKey("/", env.document.body);
    assert.equal(focusedCount, 1);
    searchInput.value = "rich";
    searchInput.dispatchEvent({ type: "input", target: searchInput });
    emitKey("Escape", searchInput);
    assert.equal(searchInput.value, "");

    // 6. SettingModal role="dialog", aria-modal="true", Escape close, and focus restoration
    const triggerBtn = env.document.createElement("button");
    let restored = false;
    triggerBtn.focus = () => {
      restored = true;
      env.document.activeElement = triggerBtn;
    };
    env.document.activeElement = triggerBtn;
    const modal = view.querySelector("setting-modal");
    assert.equal(modal.getAttribute("role"), "dialog");
    assert.equal(modal.getAttribute("aria-modal"), "true");
    modal.setActive(true);
    assert.equal(modal.getActive(), true);
    emitKey("Escape", env.document.body);
    assert.equal(modal.getActive(), false);
    assert.equal(restored, true, "closing SettingModal must restore previous focus");
  });
});

describe("settings-ui/compact-tokenizer", () => {
  it("preserves regex literals, division, nested template literals, ASI, string escapes, closures, and object ternaries", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "y7nt-compact-test-"));
    try {
      const compactSrc = fileURLToPath(
        new URL("../src/electron/settings-ui-compact.ts", import.meta.url),
      );
      const compactOut = join(tmp, "settings-ui-compact.mjs");
      await esbuildBuild({
        entryPoints: [compactSrc],
        outfile: compactOut,
        bundle: true,
        platform: "node",
        format: "esm",
        target: "node22",
        logLevel: "silent",
      });
      const { compactSettingsUiSource } = await import(pathToFileURL(compactOut).href);

      // 1. Regex literals after return, (, ,, and if header paren
      const regexCase = `return (function () {
        function matchRet(s) { return /ab[\\]/]c/i.test(s); }
        var arr = [/foo/g, /bar/i];
        var inParen = (/baz/).test("baz");
        var afterIf = false;
        if (inParen) /ok/.test("ok") && (afterIf = true);
        return [matchRet("ab/c"), arr.length, inParen, afterIf];
      })();`;
      const regexOut = compactSettingsUiSource(regexCase);
      assert.doesNotThrow(() => new Function(regexOut));
      assert.deepEqual(new Function(regexOut)(), [true, 2, true, true]);

      // 2. Division after ), ], identifier, number, and postfix ++
      const divCase = `return (function () {
        var numerator = 20;
        var items = [40, 10];
        var count = 10;
        var a = (numerator + 4) / 2;
        var b = items[0] / items[1];
        var c = count++ / 2;
        return [a, b, c, count];
      })();`;
      const divOut = compactSettingsUiSource(divCase);
      assert.doesNotThrow(() => new Function(divOut));
      assert.deepEqual(new Function(divOut)(), [12, 4, 5, 11]);

      // 3. Template literals with ${}, nested templates, and braces inside strings/comments
      const tplCase = "return (function () {\n" +
        "  var who = 'Y7NT';\n" +
        "  var msg = `hi ${who} ${`[${\"}\"} ${ /* } */ 2 + 3}]`} \\`end\\``;\n" +
        "  return msg;\n" +
        "})();";
      const tplOut = compactSettingsUiSource(tplCase);
      assert.doesNotThrow(() => new Function(tplOut));
      assert.equal(new Function(tplOut)(), "hi Y7NT [} 5] `end`");

      // 4. ASI across newlines (restricted return, call/index guard, ++/-- guard, multiline block comment)
      const asiCase = `return (function () {
        function retUndef() {
          return
          { ok: true };
        }
        function retCommentUndef() {
          return /*
          */ 42;
        }
        var x = 1
        var y = 2
        var z = x
        + y
        var obj = { ok: 1 }
        var fn = function (v) { return v + 1; }
        var res = 0
        var inc = 3
        res = inc
        ++inc
        return [retUndef(), retCommentUndef(), z, obj.ok, fn(4), res, inc];
      })();`;
      const asiOut = compactSettingsUiSource(asiCase);
      assert.doesNotThrow(() => new Function(asiOut));
      assert.deepEqual(new Function(asiOut)(), [undefined, undefined, 3, 1, 5, 3, 4]);

      // 5. String escapes, quote-flip safety, object shorthand, and ternary inside object literal
      const strCase = `return (function () {
        var flag = true;
        var truthyVal = "a\\"b";
        var falsyVal = 'c\\'d';
        var mixed = "has \\"double\\" and 'single'";
        var backslash = "end\\\\";
        var shorthand = 7;
        return {
          truthyVal: flag ? truthyVal : falsyVal,
          alt: !flag ? truthyVal : falsyVal,
          mixed: mixed,
          backslash: backslash,
          shorthand,
          plusMinus: 1 + +2 - -3,
        };
      })();`;
      const strOut = compactSettingsUiSource(strCase);
      assert.doesNotThrow(() => new Function(strOut));
      assert.deepEqual(new Function(strOut)(), {
        truthyVal: 'a"b',
        alt: "c'd",
        mixed: "has \"double\" and 'single'",
        backslash: "end\\",
        shorthand: 7,
        plusMinus: 6,
      });

      // 6. Empty statement body semicolon before `}` must be preserved
      const emptySemiCase = `return (function () {
        var n = 0;
        for (var i = 0; i < 3; i++) { if (i === 1) ; }
        while (n++ < 2) { ; }
        var out = 0;
        for (var j = 0; j < 4; j++) if (j === 2) { ; } else out += j;
        return out;
      })();`;
      const emptySemiOut = compactSettingsUiSource(emptySemiCase);
      assert.doesNotThrow(() => new Function(emptySemiOut));
      assert.equal(new Function(emptySemiOut)(), 4);

      // 7. Memoization returns identical reference/value
      const cached = compactSettingsUiSource(strCase);
      assert.equal(cached, strOut);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("settings-ui/m1-3tab-permissions-and-market", () => {
  it("renders kernel warning pill, OneBot v11 copy, permissions ledger, revoke, conflict banner, approval modal (Tier 2 checkbox gate), configSchema form, and market tab install auto-approval", async () => {
    const env = createMockDomEnv({ hash: "", pathname: "/setting/settings/common" });
    const calls = [];
    const mockState = {
      y7ntVersion: Y7NT_UI_VERSION,
      mode: "gui",
      securityProfile: "safe",
      versions: { electron: "40.2.0", chrome: "144.0.0", node: "24.0.0" },
      profile: "C:\\mock\\profile",
      wrapperHooked: false,
      routerUrl: "",
      hasRouterToken: false,
      milkyLoaded: false,
      permissions: {
        kernelGrantsActive: true,
        grants: [
          {
            id: "y7nt-bot-onebot11",
            name: "OneBot v11",
            version: "0.1.0",
            tier: "kernel",
            granted: ["native:service", "router:http"],
          },
        ],
      },
      conflicts: [
        {
          vnextId: "y7nt-essentials",
          vnextName: "Y7NT Essentials",
          replacesSlug: "lite-tools",
          replacesName: "Lite Tools",
        },
      ],
      plugins: [
        {
          slug: "y7nt-bot-onebot11",
          name: "OneBot v11",
          version: "0.1.0",
          type: "extension",
          pluginFormat: "vnext",
          permissionTier: "kernel",
          permissionStatus: "pending-approval",
          requestedPermissions: ["native:service", "router:http"],
          missingPermissions: ["native:service", "router:http"],
          description: "<img src=x onerror=alert(1)> Bot bridge",
          disabled: false,
          configSchema: {
            enabled: { type: "boolean", title: "启用 HTTP", default: true },
            token: { type: "string", title: "访问令牌", secret: true, default: "" },
            port: { type: "integer", title: "端口", default: 3000 },
            mode: { type: "string", title: "模式", enum: ["ws", "http"], default: "ws" },
          },
          configValues: { enabled: true, token: "abc", port: 3000, mode: "ws" },
        },
        {
          slug: "y7nt-reapproval-demo",
          name: "Reapproval Demo",
          version: "1.1.0",
          type: "extension",
          pluginFormat: "vnext",
          permissionTier: "elevated",
          permissionStatus: "pending-reapproval",
          requestedPermissions: ["network:external"],
          addedPermissions: ["network:external"],
          disabled: true,
        },
        {
          slug: "lite-tools",
          name: "Lite Tools",
          version: "4.0.6",
          type: "extension",
          pluginFormat: "v4",
          conflicts: ["y7nt-essentials"],
          disabled: false,
        },
      ],
    };

    const marketEntries = [
      {
        source: "official",
        id: "y7nt-anti-recall",
        name: "Y7NT Anti-Recall",
        version: "0.2.0",
        description: "防撤回扩展",
        category: "privacy",
        tier: "elevated",
        permissions: ["ipc:transform", "storage:account"],
        risks: [],
      },
      {
        source: "community-v4",
        id: "legacy-old",
        name: "Legacy Old",
        version: "1.0.0",
        description: "Old v4 plugin",
        category: "utility",
        archived: true,
        risks: ["setInterval", "sendSync"],
      },
    ];

    env.sandbox.y7nt.settings.getState = async () => mockState;
    env.sandbox.y7nt.invoke = async (ch, ...args) => {
      calls.push({ ch, args });
      if (ch === "y7nt:settings:revokePermissions") return { ok: true, requiresRestart: true };
      if (ch === "y7nt:settings:grantPermissions") return { ok: true, requiresRestart: true };
      if (ch === "y7nt:settings:disableConflicts") return { ok: true };
      if (ch === "y7nt:settings:setPluginConfig") return { ok: true };
      if (ch === "y7nt:market:list" || ch === "y7nt:market:refresh") return { ok: true, entries: marketEntries };
      if (ch === "y7nt:market:getSettings") {
        return { ok: true, settings: { autoCheckUpdates: true, mirrorPrefix: "" } };
      }
      if (ch === "y7nt:market:setSettings") return { ok: true, settings: args[0] };
      if (ch === "y7nt:market:checkUpdates") {
        return {
          ok: true,
          updates: [{ id: "y7nt-anti-recall", installedVersion: "0.1.0", latestVersion: "0.2.0", requiresReapproval: true }],
        };
      }
      if (ch === "y7nt:market:install") {
        return {
          ok: true,
          id: args[0].id,
          version: args[0].version,
          requiresApproval: true,
          permissionTier: "elevated",
          requiredPermissions: ["ipc:transform", "storage:account"],
        };
      }
      return { ok: false, error: "unknown" };
    };

    vm.runInNewContext(serializeSettingsUiSource(), env.sandbox);
    const dom = env.buildSettingsDom();
    env.sandbox.__y7ntRendererRegistry.mountSettingsNow();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    const infoTab = dom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt"]');
    const pluginsTab = dom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt-plugins"]');
    const marketTab = dom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt-market"]');
    assert.ok(infoTab && pluginsTab && marketTab);

    // 1. Y7NT: OneBot v11 copy + kernel warning pill + ledger revoke
    infoTab.click();
    const view = dom.mainContent.querySelector(".y7nt-setting-view");
    assert.ok(view.textContent.includes("OneBot v11"));
    assert.ok(view.textContent.includes("内核权限已启用"));
    assert.ok(view.textContent.includes("已授权权限"));
    const revokeBtn = [...view.querySelectorAll("button")].find((b) => b.textContent.includes("撤销"));
    assert.ok(revokeBtn);
    revokeBtn.click();
    await new Promise((r) => setImmediate(r));
    assert.ok(calls.some((c) => c.ch === "y7nt:settings:revokePermissions" && c.args[0] === "y7nt-bot-onebot11"));

    // 2. 插件管理: badges, XSS safety, conflict banner, approval modal, configSchema
    pluginsTab.click();
    const pluginText = view.textContent;
    assert.equal(
      [...view.querySelectorAll(".y7nt-plugin-card .y7nt-badge")].some((b) => b.textContent === "vNext"),
      false,
      "vNext badge must be removed",
    );
    assert.ok(pluginText.includes("兼容 v4"));
    assert.ok(pluginText.includes("待授权"));
    assert.ok(pluginText.includes("需重审"));
    assert.ok(pluginText.includes("内核权限"));
    assert.ok(pluginText.includes("扩展权限"));
    // XSS check: raw HTML string is preserved as textContent, no <img> injected
    assert.ok(pluginText.includes("<img src=x onerror=alert(1)>"));
    assert.equal(view.querySelectorAll("img").length, 0);

    // Conflict banner -> one-click disable
    const conflictBanner = view.querySelector('[data-banner="conflicts"]');
    assert.ok(conflictBanner && conflictBanner.classList.contains("is-visible"));
    const disableConfBtn = [...conflictBanner.querySelectorAll("button")].find((b) =>
      b.textContent.includes("一键停用旧插件"),
    );
    assert.ok(disableConfBtn);
    disableConfBtn.click();
    await new Promise((r) => setImmediate(r));
    assert.ok(calls.some((c) => c.ch === "y7nt:settings:disableConflicts" && c.args[0] === "y7nt-essentials"));

    // Expand declarative configSchema form & trigger updates
    const cfgToggle = [...view.querySelectorAll("button")].find((b) => b.textContent === "配置");
    assert.ok(cfgToggle);
    cfgToggle.click();
    const cfgWrap = view.querySelector('[data-config-for="y7nt-bot-onebot11"]');
    assert.ok(cfgWrap);
    const secretInput = cfgWrap.querySelector('[data-cfg-key="token"]');
    assert.equal(secretInput.type, "password");
    secretInput.value = "new-secret";
    secretInput.dispatchEvent({ type: "change", target: secretInput });
    const numInput = cfgWrap.querySelector('[data-cfg-key="port"]');
    assert.equal(numInput.type, "number");
    numInput.value = "3001";
    numInput.dispatchEvent({ type: "change", target: numInput });
    const enumSel = cfgWrap.querySelector('[data-cfg-key="mode"]');
    const httpOpt = [...enumSel.children].find((o) => o.textContent === "http");
    assert.ok(httpOpt, "enum option 'http' should exist");
    enumSel.value = httpOpt.value;
    enumSel.dispatchEvent({ type: "change", target: enumSel });
    const boolSw = cfgWrap.querySelector('[data-cfg-key="enabled"]');
    boolSw.click();
    await new Promise((r) => setImmediate(r));
    assert.ok(calls.some((c) => c.ch === "y7nt:settings:setPluginConfig" && c.args[1] === "token" && c.args[2] === "new-secret"));
    assert.ok(calls.some((c) => c.ch === "y7nt:settings:setPluginConfig" && c.args[1] === "port" && c.args[2] === 3001));
    assert.ok(calls.some((c) => c.ch === "y7nt:settings:setPluginConfig" && c.args[1] === "mode" && c.args[2] === "http"));
    assert.ok(calls.some((c) => c.ch === "y7nt:settings:setPluginConfig" && c.args[1] === "enabled" && c.args[2] === false));

    // Tier 2 Permission Approval Modal: button disabled until checkbox checked
    const approveBtn = [...view.querySelectorAll("button")].find((b) => b.textContent.includes("授权并启用"));
    assert.ok(approveBtn);
    approveBtn.click();
    const permModal = dom.mainContent.querySelector('[data-modal="permissions"]');
    assert.ok(permModal && permModal.hasAttribute("is-active"));
    const confirmBtn = permModal.querySelector('[data-perm-confirm="1"]');
    const kernelCheck = permModal.querySelector('[data-confirm-kernel="1"]');
    assert.equal(confirmBtn.disabled, true, "Tier 2 confirm MUST stay disabled until checked");
    kernelCheck.checked = true;
    kernelCheck.dispatchEvent({ type: "change", target: kernelCheck });
    assert.equal(confirmBtn.disabled, false);
    confirmBtn.click();
    await new Promise((r) => setImmediate(r));
    assert.ok(calls.some((c) => c.ch === "y7nt:settings:grantPermissions" && c.args[0] === "y7nt-bot-onebot11"));

    // 3. 插件商店: source tabs, update banner, mirror settings, install auto-opens modal
    marketTab.click();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    const updBanner = view.querySelector('[data-banner="market-updates"]');
    assert.ok(updBanner && updBanner.classList.contains("is-visible"));
    assert.ok(view.textContent.includes("Y7NT Anti-Recall"));

    // GitHub access preset selector, custom mirror prefix & autoFallbackMirror / auto-update toggles
    const drawerToggle = view.querySelector('[data-market-settings-toggle="1"]');
    assert.ok(drawerToggle, "market settings toggle must exist");
    assert.equal(drawerToggle.getAttribute("aria-expanded"), "false");
    assert.equal(view.querySelector(".y7nt-market-drawer").style.display, "none");
    drawerToggle.click();
    assert.equal(drawerToggle.getAttribute("aria-expanded"), "true");
    assert.equal(view.querySelector(".y7nt-market-drawer").style.display, "block");
    const presetSel = view.querySelector('[data-market-preset="1"]');
    assert.ok(presetSel, "GitHub access preset <select> should exist");
    const presetValues = [...presetSel.children].map((o) => o.value);
    assert.deepEqual(presetValues, ["direct", "gh-proxy", "ghfast", "ghproxy-net", "custom"]);
    presetSel.value = "gh-proxy";
    presetSel.dispatchEvent({ type: "change", target: presetSel });
    await new Promise((r) => setImmediate(r));
    assert.ok(calls.some((c) => c.ch === "y7nt:market:setSettings" && c.args[0].mirrorPreset === "gh-proxy" && c.args[0].mirrorPrefix === "https://gh-proxy.com/"));

    presetSel.value = "custom";
    presetSel.dispatchEvent({ type: "change", target: presetSel });
    const mirrorInput = view.querySelector('[data-market-mirror="1"]');
    assert.equal(mirrorInput.style.display, "inline-block");
    mirrorInput.value = "https://ghproxy.example/";
    const saveMirror = [...view.querySelectorAll("button")].find((b) => b.textContent === "保存");
    saveMirror.click();
    const autoFallbackSw = view.querySelector('[data-market-autofallback="1"]');
    assert.ok(autoFallbackSw, "autoFallbackMirror toggle should exist");
    autoFallbackSw.click();
    const autoSw = view.querySelector('[data-market-autoupdate="1"]');
    autoSw.click();
    await new Promise((r) => setImmediate(r));
    assert.ok(calls.some((c) => c.ch === "y7nt:market:setSettings" && c.args[0].mirrorPreset === "custom" && c.args[0].mirrorPrefix === "https://ghproxy.example/"));
    assert.ok(calls.some((c) => c.ch === "y7nt:market:setSettings" && c.args[0].autoFallbackMirror === false));
    assert.ok(calls.some((c) => c.ch === "y7nt:market:setSettings" && c.args[0].autoCheckUpdates === false));

    // Switch to community-v4 -> see archived / setInterval / sendSync chips
    const commBtn = view.querySelector('[data-source="community-v4"]');
    commBtn.click();
    assert.ok(view.textContent.includes("已归档"));
    assert.ok(view.textContent.includes("setInterval"));
    assert.ok(view.textContent.includes("sendSync"));

    // Switch back to official and click install/update -> auto-opens Permission Approval Modal
    view.querySelector('[data-source="official"]').click();
    const marketCard = view.querySelector('[data-market-id="y7nt-anti-recall"]');
    const instBtn = [...marketCard.querySelectorAll("button")].find((b) =>
      b.textContent.includes("更新") || b.textContent.includes("安装"),
    );
    instBtn.click();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.ok(calls.some((c) => c.ch === "y7nt:market:install" && c.args[0] === "y7nt-anti-recall"));
    assert.equal(permModal.hasAttribute("is-active"), true, "market install of Tier 1/2 must auto-open approval modal");
    assert.equal(permModal.querySelector('[data-perm-confirm="1"]').disabled, false, "Tier 1 does not require kernel checkbox");
  });

  it("removes 'Y7NT 官方' and default green '安全' badges, supports array/object/typed-enum/integer schema, and activates vNext renderer modules once", async () => {
    const src = serializeSettingsUiSource();
    assert.equal(src.includes("Y7NT 官方"), false, "source must not contain 'Y7NT 官方'");
    assert.equal(src.includes("Y7NT官方"), false, "source must not contain 'Y7NT官方'");
    assert.equal(src.includes("全部插件运行在安全沙箱"), false, "source must not claim v4 plugins are sandboxed");
    assert.ok(src.includes("官方仓库"));
    assert.ok(src.includes("兼容插件不支持热卸载，重启 QQ 后生效"));
    assert.ok(src.includes("兼容 v4"));
    assert.ok(src.includes("来自 LLQQNT 社区，未经 SHA-256 校验。"));

    const calls = [];
    const statePayload = {
      ok: true,
      mode: "gui",
      safeMode: false,
      version: "1.0.0",
      profile: "C:\\test-profile",
      versions: { node: "22.0.0", electron: "40.0.0" },
      plugins: [
        {
          slug: "vnext-tier0",
          name: "Tier0 Plugin",
          version: "1.0.0",
          pluginFormat: "vnext",
          permissionTier: "safe",
          permissionStatus: "approved",
          disabled: false,
          configSchema: {
            urls: { type: "array", title: "URLs", default: ["ws://a"] },
            extra: { type: "object", title: "Extra", default: { k: 1 } },
            retryCount: { type: "integer", title: "Retries", default: 2, minimum: 0, maximum: 10 },
            level: { type: "enum", title: "Level", enum: [1, 2, 3], default: 2 },
          },
          configValues: {
            urls: ["ws://a"],
            extra: { k: 1 },
            retryCount: 2,
            level: 2,
          },
        },
        {
          slug: "legacy-v4",
          name: "Legacy Community",
          version: "1.0.0",
          pluginFormat: "v4",
          disabled: false,
        },
      ],
      conflicts: [
        { vnextId: "vnext-a", vnextName: "Alpha", replacesSlug: "old-1", replacesName: "Old One" },
        { vnextId: "vnext-a", vnextName: "Alpha", replacesSlug: "old-1", replacesName: "Old One" },
        { vnextId: "vnext-b", vnextName: "Beta", replacesSlug: "old-2", replacesName: "Old Two" },
      ],
      permissions: { kernelGrantsActive: false, grants: [] },
    };

    const marketEntries = [
      {
        source: "official",
        id: "y7nt-tier0",
        name: "Tier0 Store Plugin",
        version: "1.0.0",
        tier: "safe",
        category: "utility",
      },
      {
        source: "community-v4",
        id: "comm-v4",
        name: "Community V4 Plugin",
        version: "1.0.0",
        tier: "community",
        category: "utility",
      },
    ];

    const y7ntBridge = {
      version: "1.0.0",
      mode: "gui",
      invoke: async (ch, ...args) => {
        calls.push({ ch, args });
        if (ch === "y7nt:settings:getState") return statePayload;
        if (ch === "y7nt:market:list" || ch === "y7nt:market:refresh") {
          return {
            ok: true,
            entries: marketEntries,
            official: { usedMirror: "https://gh-proxy.com/", fallbackUsed: true },
          };
        }
        if (ch === "y7nt:market:getSettings") {
          return { ok: true, settings: { autoCheckUpdates: true, mirrorPreset: "direct", mirrorPrefix: "", autoFallbackMirror: true } };
        }
        if (ch === "y7nt:market:checkUpdates") return { ok: true, updates: [] };
        if (ch === "y7nt:settings:setPluginConfig") return { ok: true };
        return { ok: true };
      },
      settings: {
        getState: async () => statePayload,
        setPluginConfig: async (id, k, v) => {
          calls.push({ ch: "y7nt:settings:setPluginConfig", args: [id, k, v] });
          return { ok: true };
        },
      },
    };

    const env = createMockDomEnv({ hash: "#/setting/settings/common" });
    env.sandbox.y7nt = y7ntBridge;
    vm.runInNewContext(src, env.sandbox, { filename: "y7nt-settings-ui.test.js" });
    const sandbox = env.sandbox;
    const dom = env.buildSettingsDom();
    sandbox.__y7ntRendererRegistry.mountSettingsNow();

    // vNext renderer activation now lives exclusively in preload-bundle.ts (no duplicate __y7ntActivatedRenderers in settings-ui)
    let actCount = 0;
    let defActCount = 0;
    sandbox.__y7ntRendererRegistry.register({
      slug: "r-direct",
      module: { activate() { actCount += 1; } },
    });
    sandbox.__y7ntRendererRegistry.register({
      slug: "r-default",
      module: { default: { activate() { defActCount += 1; } } },
    });
    assert.equal(actCount, 0);
    assert.equal(defActCount, 0);
    assert.equal(sandbox.__y7ntActivatedRenderers, undefined);

    // Wait for initial state refresh
    const view = dom.mainContent.querySelector(".y7nt-setting-view");
    const pluginsTab = dom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt-plugins"]');
    pluginsTab.click();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    // Zero green "安全" badge on Tier 0 or v4 installed cards
    const okBadges = [...view.querySelectorAll(".y7nt-badge-ok")].map((el) => el.textContent);
    assert.equal(okBadges.includes("安全"), false, "installed cards must not render default green '安全' badge");

    // Conflict banner shows ALL conflicted vNext plugins and dedupes target names
    const conflictBanner = view.querySelector('[data-banner="conflicts"]');
    assert.ok(conflictBanner && conflictBanner.classList.contains("is-visible"));
    assert.ok(conflictBanner.textContent.includes("Alpha"));
    assert.ok(conflictBanner.textContent.includes("Beta"));
    assert.equal(conflictBanner.textContent.split("Old One").length - 1, 1, "duplicate target name must be deduped");

    // Config schema: array, object, typed enum, integer
    const cfgToggle = [...view.querySelectorAll("button")].find((b) => b.textContent === "配置");
    cfgToggle.click();
    const cfgWrap = view.querySelector('[data-config-for="vnext-tier0"]');
    const arrTa = cfgWrap.querySelector('[data-cfg-key="urls"]');
    assert.equal(arrTa.tagName, "TEXTAREA");
    arrTa.value = "ws://one, ws://two\n\nws://three";
    arrTa.dispatchEvent({ type: "change", target: arrTa });

    const objTa = cfgWrap.querySelector('[data-cfg-key="extra"]');
    assert.equal(objTa.tagName, "TEXTAREA");
    objTa.value = "{bad json";
    objTa.dispatchEvent({ type: "change", target: objTa });
    objTa.value = '{"nested":true}';
    objTa.dispatchEvent({ type: "change", target: objTa });

    const intInp = cfgWrap.querySelector('[data-cfg-key="retryCount"]');
    assert.equal(intInp.getAttribute("min"), "0");
    assert.equal(intInp.getAttribute("max"), "10");
    assert.equal(intInp.getAttribute("step"), "1");
    intInp.value = "2.5";
    intInp.dispatchEvent({ type: "change", target: intInp });
    intInp.value = "5";
    intInp.dispatchEvent({ type: "change", target: intInp });

    const lvlSel = cfgWrap.querySelector('[data-cfg-key="level"]');
    const opt3 = [...lvlSel.children].find((o) => o.textContent === "3");
    lvlSel.value = opt3.value;
    lvlSel.dispatchEvent({ type: "change", target: lvlSel });
    await new Promise((r) => setImmediate(r));

    assert.ok(calls.some((c) => c.ch === "y7nt:settings:setPluginConfig" && c.args[1] === "urls" && JSON.stringify(c.args[2]) === '["ws://one","ws://two","ws://three"]'));
    assert.ok(calls.some((c) => c.ch === "y7nt:settings:setPluginConfig" && c.args[1] === "extra" && c.args[2].nested === true));
    assert.ok(!calls.some((c) => c.ch === "y7nt:settings:setPluginConfig" && c.args[1] === "retryCount" && c.args[2] === 2.5));
    assert.ok(calls.some((c) => c.ch === "y7nt:settings:setPluginConfig" && c.args[1] === "retryCount" && c.args[2] === 5));
    assert.ok(calls.some((c) => c.ch === "y7nt:settings:setPluginConfig" && c.args[1] === "level" && c.args[2] === 3));

    // Store tab keeps "官方仓库" label; card drops redundant badge, shows fallback mirror status, zero "安全" badge
    const marketTab = dom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt-market"]');
    marketTab.click();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.ok(view.textContent.includes("官方仓库"));
    assert.equal(view.querySelector('[data-market-id="y7nt-tier0"]').textContent.includes("官方仓库"), false, "official store card must not repeat 官方仓库 badge");
    assert.equal(view.textContent.includes("Y7NT 官方"), false);
    assert.equal(view.querySelectorAll(".y7nt-badge-ok").length, 0, "store Tier 0 card must not have green '安全' badge");
    const statusEl = view.querySelector('[data-market-status="1"]');
    assert.ok(statusEl && statusEl.textContent.includes("https://gh-proxy.com/"));

    view.querySelector('[data-source="community-v4"]').click();
    assert.equal(view.querySelectorAll(".y7nt-badge-ok").length, 0, "community-v4 store card must not have green '安全' badge");
  });
});

describe("settings-ui/wave1-overhaul", () => {
  it("guards CSS regressions (.y7nt-market-mirror, .y7nt-market-row, select contrast, toast stack, reduced motion) and renames 精华 -> 日常", () => {
    const src = serializeSettingsUiSource();
    // 1. .y7nt-market-mirror MUST NOT use flex: 1 1 260px (caused 260px empty void inside flex-direction:column!)
    const mirrorRule = src.match(/\.y7nt-market-mirror\{[^}]+\}/);
    assert.ok(mirrorRule, ".y7nt-market-mirror rule must exist");
    assert.equal(/flex\s*:\s*1\s+1\s+260px/i.test(mirrorRule[0]), false, ".y7nt-market-mirror must not contain flex:1 1 260px");
    assert.ok(mirrorRule[0].includes("justify-content:space-between"));
    assert.ok(mirrorRule[0].includes("flex:0 0 auto"));

    // 2. Switch rows aligned right
    const rowRule = src.match(/\.y7nt-market-row\{[^}]+\}/);
    assert.ok(rowRule, ".y7nt-market-row rule must exist");
    assert.ok(rowRule[0].includes("justify-content:space-between"));
    assert.ok(rowRule[0].includes("width:100%"));

    // 3. Form controls have visible border and color-scheme
    assert.ok(src.includes("color-scheme:light dark"));
    assert.ok(src.includes(".y7nt-toast-stack{position:fixed"));
    assert.ok(src.includes("prefers-reduced-motion:reduce"));

    // 4. Category pill renamed 精华 -> 日常
    assert.equal(src.includes('"精华"'), false, "category label '精华' must be removed");
    assert.equal(src.includes("'精华'"), false, "category label '精华' must be removed");
    assert.ok(src.includes("日常"), "category label '日常' must be present");

    // 5. Forbidden APIs absent
    assert.equal(/XMLHttpRequest/i.test(src), false);
    assert.equal(/\.sendSync\s*\(/.test(src), false);
    assert.equal(/\bsetInterval\s*\(/.test(src), false);
  });

  it("renders floating toasts with role=status, caps at 3, click dismisses with .is-leaving, hover pauses, and auto-dismisses via timer", async () => {
    const timers = new Map();
    let nextTimerId = 1;
    let fakeNow = 1000;
    const env = createMockDomEnv({ hash: "", pathname: "/setting/settings/common" });
    env.sandbox.Date = { now: () => fakeNow };
    env.sandbox.setTimeout = (fn, ms) => {
      const id = nextTimerId++;
      timers.set(id, { fn, ms, cancelled: false });
      return id;
    };
    env.sandbox.clearTimeout = (id) => {
      const rec = timers.get(id);
      if (rec) rec.cancelled = true;
      timers.delete(id);
    };

    const marketSettingsCalls = [];
    env.sandbox.y7nt.invoke = async (ch, ...args) => {
      if (ch === "y7nt:market:getSettings") return { ok: true, settings: { autoCheckUpdates: true, mirrorPreset: "direct", mirrorPrefix: "", autoFallbackMirror: true } };
      if (ch === "y7nt:market:setSettings") { marketSettingsCalls.push(args[0]); return { ok: true, settings: args[0] }; }
      if (ch === "y7nt:market:list" || ch === "y7nt:market:refresh") return { ok: true, entries: [] };
      if (ch === "y7nt:market:checkUpdates") return { ok: true, updates: [] };
      return { ok: true };
    };

    vm.runInNewContext(serializeSettingsUiSource(), env.sandbox);
    const dom = env.buildSettingsDom();
    env.sandbox.__y7ntRendererRegistry.mountSettingsNow();
    await new Promise((r) => setImmediate(r));

    const marketTab = dom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt-market"]');
    marketTab.click();
    await new Promise((r) => setImmediate(r));

    // Trigger 4 transient toasts via saving mirror settings / clicking refresh
    const view = dom.mainContent.querySelector(".y7nt-setting-view");
    assert.ok(view.textContent.includes("日常"), "market tab must render 日常 category pill");
    assert.equal(view.textContent.includes("精华"), false, "market tab must not render 精华 category pill");
    assert.ok(view.querySelector(".y7nt-market-controls"), "market mirror controls cluster must exist");
    assert.equal(view.querySelectorAll(".y7nt-market-row").length, 2, "both switch rows must use .y7nt-market-row");

    const saveBtn = [...view.querySelectorAll("button")].find((b) => b.textContent === "保存");
    saveBtn.click();
    await new Promise((r) => setImmediate(r));
    saveBtn.click();
    await new Promise((r) => setImmediate(r));
    saveBtn.click();
    await new Promise((r) => setImmediate(r));

    const stack = env.document.body.querySelector(".y7nt-toast-stack");
    assert.ok(stack, "floating toast stack must be mounted on document.body");
    assert.equal(stack.querySelectorAll(".y7nt-toast").length, 3);
    assert.equal(stack.querySelectorAll(".y7nt-toast")[0].getAttribute("role"), "status");

    // 4th toast caps visible count at 3 (evicts oldest)
    saveBtn.click();
    await new Promise((r) => setImmediate(r));
    assert.equal(stack.querySelectorAll(".y7nt-toast").length, 3, "toast stack must cap visible toasts at 3");

    // Click dismisses immediately with .is-leaving
    const firstToast = stack.querySelectorAll(".y7nt-toast")[0];
    firstToast.click();
    assert.equal(firstToast.classList.contains("is-leaving"), true, "clicked toast must receive .is-leaving");

    // Hover pauses timer and mouseleave resumes with remaining time
    const secondToast = stack.querySelectorAll(".y7nt-toast")[1];
    fakeNow += 1500;
    const countBeforeHover = timers.size;
    secondToast.dispatchEvent({ type: "mouseenter" });
    assert.ok(timers.size < countBeforeHover, "mouseenter must pause toast timer");
    secondToast.dispatchEvent({ type: "mouseleave" });
    assert.equal(timers.size, countBeforeHover, "mouseleave must resume toast timer");
    const resumedTimer = [...timers.values()].find((t) => t.ms > 180 && t.ms < 3800);
    assert.ok(resumedTimer && resumedTimer.ms <= 2400 && resumedTimer.ms >= 2200, "resumed timer must use remaining ms");

    // Firing all timers auto-dismisses all remaining toasts
    for (const entry of [...timers.values()]) {
      if (!entry.cancelled) entry.fn();
    }
    for (const entry of [...timers.values()]) {
      if (!entry.cancelled) entry.fn();
    }
    assert.equal(stack.querySelectorAll(".y7nt-toast").length, 0, "auto-dismiss timers must remove toasts cleanly");
    assert.ok(marketSettingsCalls.length >= 4);
  });

  it("drives truthful store button state machine: 安装 -> 安装中... -> 待授权 (opens modal) -> 待重启, plus 更新 v0.2.0 and ✓ 已安装", async () => {
    const env = createMockDomEnv({ hash: "", pathname: "/setting/settings/common" });
    let resolveInstall;
    const mockState = {
      y7ntVersion: Y7NT_UI_VERSION,
      mode: "gui",
      securityProfile: "safe",
      versions: { electron: "40.2.0", chrome: "144.0.0", node: "24.0.0" },
      profile: "C:\\mock\\profile",
      permissions: { kernelGrantsActive: false, grants: [] },
      conflicts: [],
      plugins: [
        {
          slug: "up-to-date",
          name: "Up To Date",
          version: "1.0.0",
          pluginFormat: "vnext",
          permissionTier: "safe",
          permissionStatus: "approved",
          disabled: false,
        },
        {
          slug: "needs-update",
          name: "Needs Update",
          version: "0.1.0",
          pluginFormat: "vnext",
          permissionTier: "safe",
          permissionStatus: "approved",
          disabled: false,
        },
      ],
    };
    const entries = [
      {
        source: "official",
        id: "fresh-tier1",
        name: "Fresh Tier1",
        version: "1.0.0",
        category: "essentials",
        tier: "elevated",
        permissions: ["network:external"],
      },
      {
        source: "official",
        id: "up-to-date",
        name: "Up To Date",
        version: "1.0.0",
        category: "utility",
        tier: "safe",
      },
      {
        source: "official",
        id: "needs-update",
        name: "Needs Update",
        version: "0.2.0",
        category: "privacy",
        tier: "safe",
      },
    ];

    env.sandbox.y7nt.settings.getState = async () => mockState;
    env.sandbox.y7nt.invoke = async (ch, ...args) => {
      if (ch === "y7nt:market:list" || ch === "y7nt:market:refresh") return { ok: true, entries };
      if (ch === "y7nt:market:getSettings") return { ok: true, settings: { autoCheckUpdates: true, mirrorPreset: "direct", mirrorPrefix: "", autoFallbackMirror: true } };
      if (ch === "y7nt:market:checkUpdates") return { ok: true, updates: [] };
      if (ch === "y7nt:market:install") {
        return new Promise((resolve) => {
          resolveInstall = resolve;
        });
      }
      if (ch === "y7nt:settings:grantPermissions") {
        const id = args[0];
        const found = mockState.plugins.find((p) => p.slug === id);
        if (found) {
          found.permissionStatus = "approved";
          found.missingPermissions = [];
          found.pendingRestart = true;
        }
        return { ok: true, requiresRestart: true };
      }
      return { ok: true };
    };

    vm.runInNewContext(serializeSettingsUiSource(), env.sandbox);
    const dom = env.buildSettingsDom();
    env.sandbox.__y7ntRendererRegistry.mountSettingsNow();
    await new Promise((r) => setImmediate(r));

    const marketTab = dom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt-market"]');
    marketTab.click();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    const view = dom.mainContent.querySelector(".y7nt-setting-view");
    const getCardBtn = (id) => view.querySelector(`[data-market-id="${id}"] button`);

    // 1. Up-to-date installed -> disabled "✓ 已安装"
    const upToDateBtn = getCardBtn("up-to-date");
    assert.equal(upToDateBtn.textContent, "✓ 已安装");
    assert.equal(upToDateBtn.disabled, true);

    // 2. Installed v0.1.0 with v0.2.0 available -> "更新 v0.2.0" + "已装 v0.1.0" chip
    const updCard = view.querySelector('[data-market-id="needs-update"]');
    const updBtn = getCardBtn("needs-update");
    assert.equal(updBtn.textContent, "更新 v0.2.0");
    assert.equal(Boolean(updBtn.disabled), false);
    assert.ok(updCard.textContent.includes("已装 v0.1.0"));

    // 3. Not installed -> "安装" -> "安装中..." -> "待授权" -> click opens modal -> approve -> "待重启"
    const freshBtn = getCardBtn("fresh-tier1");
    assert.equal(freshBtn.textContent, "安装");
    assert.equal(Boolean(freshBtn.disabled), false);
    freshBtn.click();

    const busyBtn = getCardBtn("fresh-tier1");
    assert.equal(busyBtn.textContent, "安装中...");
    assert.equal(busyBtn.disabled, true);

    // Resolve install with Tier 1 approval required
    resolveInstall({
      ok: true,
      id: "fresh-tier1",
      version: "1.0.0",
      requiresApproval: true,
      permissionTier: "elevated",
      requiredPermissions: ["network:external"],
    });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    const permModal = dom.mainContent.querySelector('[data-modal="permissions"]');
    assert.equal(permModal.hasAttribute("is-active"), true, "auto-opens modal after Tier 1 install");
    // Cancel modal -> button MUST show amber "待授权" and clicking it re-opens modal!
    const cancelModalBtn = [...permModal.querySelectorAll("button")].find((b) => b.textContent === "取消");
    cancelModalBtn.click();
    assert.equal(permModal.hasAttribute("is-active"), false);

    const pendingAuthBtn = getCardBtn("fresh-tier1");
    assert.equal(pendingAuthBtn.textContent, "待授权");
    assert.equal(Boolean(pendingAuthBtn.disabled), false);
    assert.equal(pendingAuthBtn.classList.contains("y7nt-btn-warn"), true);
    pendingAuthBtn.click();
    assert.equal(permModal.hasAttribute("is-active"), true, "clicking 待授权 opens approval modal");

    // Approve in modal -> button flips to disabled amber-outline "待重启"!
    const confirmBtn = permModal.querySelector('[data-perm-confirm="1"]');
    confirmBtn.click();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    const pendingRestartBtn = getCardBtn("fresh-tier1");
    assert.equal(pendingRestartBtn.textContent, "待重启");
    assert.equal(pendingRestartBtn.disabled, true);
    assert.equal(pendingRestartBtn.classList.contains("y7nt-btn-warn-outline"), true);
    assert.equal(pendingRestartBtn.getAttribute("title"), "首次启用或变更内核权限，需重启 QQ 后生效");
  });
});

describe("settings-ui/wave2-refinements", () => {
  it("keeps toast and modal backgrounds solid/opaque with explicit light & dark tokens and crisp warn-outline/installed contrast", () => {
    const src = serializeSettingsUiSource();

    // 1. .y7nt-toast background has NO rgba transparency and defines solid light/dark rules
    const toastRule = src.match(/\.y7nt-toast\{[^}]+\}/);
    assert.ok(toastRule, ".y7nt-toast rule must exist");
    const toastBg = toastRule[0].match(/background(?:-color)?:([^;}]+)/);
    assert.ok(toastBg && !/rgba\(/i.test(toastBg[1]), `.y7nt-toast background must be opaque (no rgba): ${toastBg?.[1]}`);
    assert.ok(src.includes('.y7nt-toast-stack.y7nt-theme-dark'), "toast dark class override must exist");
    assert.ok(src.includes('[q-theme="dark"] .y7nt-toast-stack'), "toast q-theme=dark override must exist");
    assert.ok(src.includes("#23262b") && src.includes("#eef1f5"), "solid dark surface & text colors must be defined");

    // 2. .y7nt-modal-body and SettingModal Shadow DOM re-define full token set with dark overrides
    const modalBodyRules = [...src.matchAll(/\.y7nt-modal-body\{[^}]+\}/g)].map((m) => m[0]);
    const modalBodyRule = modalBodyRules.find((r) => r.includes("--s:"));
    assert.ok(modalBodyRule, ".y7nt-modal-body token rule must exist");
    for (const tok of ["--s:", "--si:", "--i:", "--i2:", "--bd:", "--bds:", "--dg:", "--dgb:", "--wa:", "--wab:"]) {
      assert.ok(modalBodyRule.includes(tok), `.y7nt-modal-body must define ${tok}`);
    }
    assert.ok(src.includes(":host-context([q-theme="), "SettingModal Shadow DOM must handle q-theme dark");
    assert.ok(src.includes("setting-modal.y7nt-theme-dark .y7nt-modal-body"), "slotted modal body dark override must exist");
    assert.ok(src.includes("color:#b45309"), "light mode warn-outline must use #b45309");
    assert.ok(src.includes("color:#fbbf24"), "dark mode warn-outline must use #fbbf24");
    assert.ok(src.includes("color:#15803d"), "light mode installed button must use #15803d");
    assert.ok(src.includes("color:#4ade80"), "dark mode installed button must use #4ade80");
  });

  it("syncs toast and modal theme class + computed tokens from panel across dark/light switches", async () => {
    const env = createMockDomEnv({ hash: "", pathname: "/setting/settings/common" });
    const styleProps = (obj) => {
      const map = new Map();
      obj.setProperty = (k, v) => map.set(k, v);
      obj.getPropertyValue = (k) => map.get(k) || "";
      obj._map = map;
      return obj;
    };
    const origCreateEl = env.document.createElement;
    env.document.createElement = (tag) => {
      const el = origCreateEl(tag);
      styleProps(el.style);
      return el;
    };

    let activeTheme = "dark";
    env.document.documentElement.setAttribute("q-theme", activeTheme);
    env.sandbox.getComputedStyle = () => ({
      getPropertyValue: (k) => {
        const darkMap = {
          "--s": "rgba(127,127,127,0.07)",
          "--si": "#2c3037",
          "--i": "#eef1f5",
          "--i2": "#a5adb8",
          "--bd": "#3a404a",
          "--bds": "#4c5461",
          "--dg": "#f87171",
          "--dgb": "rgba(248,113,113,0.42)",
          "--wa": "#fbbf24",
          "--wab": "rgba(251,191,36,0.42)",
        };
        const lightMap = {
          "--s": "#ffffff",
          "--si": "#f3f4f6",
          "--i": "#1a1d21",
          "--i2": "#5c6470",
          "--bd": "#d0d5dd",
          "--bds": "#b8c0cc",
          "--dg": "#dc2626",
          "--dgb": "rgba(220,38,38,0.36)",
          "--wa": "#b45309",
          "--wab": "rgba(180,83,9,0.36)",
        };
        return (activeTheme === "dark" ? darkMap : lightMap)[k] || "";
      },
    });
    env.sandbox.y7nt.invoke = async (ch) => {
      if (ch === "y7nt:market:getSettings") return { ok: true, settings: { autoCheckUpdates: true, mirrorPreset: "direct", mirrorPrefix: "", autoFallbackMirror: true } };
      if (ch === "y7nt:market:setSettings") return { ok: true, settings: { autoCheckUpdates: true, mirrorPreset: "direct", mirrorPrefix: "", autoFallbackMirror: true } };
      if (ch === "y7nt:market:list") return { ok: true, entries: [] };
      if (ch === "y7nt:market:checkUpdates") return { ok: true, updates: [] };
      return { ok: true };
    };

    vm.runInNewContext(serializeSettingsUiSource(), env.sandbox);
    const dom = env.buildSettingsDom();
    env.sandbox.__y7ntRendererRegistry.mountSettingsNow();
    await new Promise((r) => setImmediate(r));

    const marketTab = dom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt-market"]');
    marketTab.click();
    await new Promise((r) => setImmediate(r));

    const view = dom.mainContent.querySelector(".y7nt-setting-view");
    const saveBtn = [...view.querySelectorAll("button")].find((b) => b.textContent === "保存");
    saveBtn.click();
    await new Promise((r) => setImmediate(r));

    const stack = env.document.body.querySelector(".y7nt-toast-stack");
    assert.ok(stack, "toast stack must exist");
    assert.equal(stack.classList.contains("y7nt-theme-dark"), true);
    assert.equal(stack.style.getPropertyValue("--s"), "#23262b", "translucent --s must be upgraded to solid dark #23262b");
    assert.equal(stack.style.getPropertyValue("--i"), "#eef1f5");
    assert.equal(stack.style.getPropertyValue("--bds"), "#4c5461");

    // Switch live to light mode and trigger another toast + open modal
    activeTheme = "light";
    env.document.documentElement.setAttribute("q-theme", activeTheme);
    saveBtn.click();
    await new Promise((r) => setImmediate(r));
    assert.equal(stack.classList.contains("y7nt-theme-light"), true);
    assert.equal(stack.classList.contains("y7nt-theme-dark"), false);
    assert.equal(stack.style.getPropertyValue("--s"), "#ffffff");
    assert.equal(stack.style.getPropertyValue("--i"), "#1a1d21");

    const permModal = dom.mainContent.querySelector('[data-modal="permissions"]');
    permModal.setActive(true);
    assert.equal(permModal.classList.contains("y7nt-theme-light"), true);
    assert.equal(permModal.style.getPropertyValue("--s"), "#ffffff");
    activeTheme = "dark";
    env.document.documentElement.setAttribute("q-theme", activeTheme);
    permModal.update();
    assert.equal(permModal.classList.contains("y7nt-theme-dark"), true);
    assert.equal(permModal.style.getPropertyValue("--t-bg"), "#23262b");
  });

  it("fixes hero contradictory pills, disables copy token when !hasToken, hides 已启用 on pending-approval, counts vNext theme under 主题, and resets scrollTop on tab switch", async () => {
    const env = createMockDomEnv({ hash: "", pathname: "/setting/settings/common" });
    let mockState = {
      y7ntVersion: Y7NT_UI_VERSION,
      mode: "gui",
      securityProfile: "safe",
      wrapperHooked: false,
      sessionAttached: false,
      routerUrl: "",
      hasRouterToken: false,
      versions: { electron: "40.2.0", chrome: "144.0.0", node: "24.0.0" },
      profile: "C:\\mock\\profile",
      permissions: { kernelGrantsActive: true, grants: [] },
      conflicts: [],
      plugins: [
        {
          slug: "y7nt-style-studio",
          name: "样式工坊",
          version: "0.2.0",
          pluginFormat: "vnext",
          category: "theme",
          permissionTier: "safe",
          permissionStatus: "approved",
          disabled: false,
        },
        {
          slug: "y7nt-anti-recall",
          name: "防撤回",
          version: "0.2.0",
          pluginFormat: "vnext",
          category: "privacy",
          permissionTier: "elevated",
          permissionStatus: "approved",
          disabled: false,
        },
        {
          slug: "y7nt-bot-onebot11",
          name: "OneBot v11",
          version: "0.2.0",
          pluginFormat: "vnext",
          category: "bot",
          permissionTier: "kernel",
          permissionStatus: "pending-approval",
          requestedPermissions: ["native:service"],
          missingPermissions: ["native:service"],
          disabled: false,
        },
        {
          slug: "y7nt-reauth",
          name: "Reauth Demo",
          version: "0.2.0",
          pluginFormat: "vnext",
          category: "utility",
          permissionTier: "elevated",
          permissionStatus: "pending-reapproval",
          requestedPermissions: ["network:external"],
          disabled: false,
        },
      ],
    };
    env.sandbox.y7nt.settings.getState = async () => mockState;
    env.sandbox.y7nt.invoke = async (ch) => {
      if (ch === "y7nt:market:getSettings") return { ok: true, settings: { autoCheckUpdates: true, mirrorPreset: "direct", mirrorPrefix: "", autoFallbackMirror: true } };
      if (ch === "y7nt:market:list") return { ok: true, entries: [] };
      if (ch === "y7nt:market:checkUpdates") return { ok: true, updates: [] };
      return { ok: true };
    };

    vm.runInNewContext(serializeSettingsUiSource(), env.sandbox);
    const dom = env.buildSettingsDom();
    env.sandbox.__y7ntRendererRegistry.mountSettingsNow();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    const infoTab = dom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt"]');
    const pluginsTab = dom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt-plugins"]');
    const marketTab = dom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt-market"]');
    const view = dom.mainContent.querySelector(".y7nt-setting-view");

    // 1. Hero pill: safe + kernelGrantsActive + !wrapperHooked => single honest pill (NO "零内核触碰")
    infoTab.click();
    const heroText = view.querySelector(".y7nt-hero").textContent;
    assert.equal(heroText.includes("零内核触碰"), false, "hero must not contradict kernelGrantsActive with 零内核触碰");
    assert.ok(heroText.includes("内核权限已启用"));

    // 2. Copy Token button disabled when !hasRouterToken (row visible because kernelGrantsActive is true)
    const copyBtn = [...view.querySelectorAll("button")].find((b) => b.textContent.includes("复制 Token"));
    assert.ok(copyBtn);
    assert.equal(copyBtn.disabled, true, "复制 Token must be disabled when !hasRouterToken");
    assert.equal(copyBtn.getAttribute("title"), "本地接口尚未启动");

    // Switch to kernelHooked + hasRouterToken state and verify copy token re-enables
    mockState = { ...mockState, securityProfile: "bot", wrapperHooked: true, hasRouterToken: true };
    const refreshBtn = [...view.querySelectorAll("button")].find((b) => b.textContent.includes("刷新"));
    refreshBtn.click();
    await new Promise((r) => setImmediate(r));
    assert.ok(view.querySelector(".y7nt-hero").textContent.includes("内核权限已启用"));
    assert.equal(copyBtn.disabled, false, "复制 Token must re-enable when hasRouterToken is true");

    // 3. Scroll reset on tab switch
    view.scrollTop = 420;
    dom.mainContent.scrollTop = 180;
    pluginsTab.click();
    assert.equal(view.scrollTop, 0, "switching to 插件管理 must reset settingView.scrollTop");
    assert.equal(dom.mainContent.scrollTop, 0, "switching to 插件管理 must reset ancestor scrollTop");

    // 4. Stats strip counts pending-approval & pending-reapproval under 待授权 (excluded from 已启用)
    const statStrip = view.querySelector(".y7nt-stat-strip");
    assert.ok(statStrip.textContent.includes("已安装 4"));
    assert.ok(statStrip.textContent.includes("已启用 2"), "pending-approval / pending-reapproval must be excluded from 已启用 count");
    assert.ok(statStrip.textContent.includes("已禁用 0"));
    assert.ok(statStrip.textContent.includes("待授权 2"));
    const authChip = [...statStrip.querySelectorAll(".y7nt-stat")].find((el) => el.textContent.includes("待授权"));
    assert.ok(authChip && authChip.style.display !== "none", "待授权 chip must be visible when > 0");
    const enabledPill = view.querySelector('.y7nt-filter-pill[data-filter="enabled"]');
    assert.equal(enabledPill.querySelector(".y7nt-filter-count").textContent, "2");
    enabledPill.click();
    assert.equal(view.querySelectorAll(".y7nt-plugin-card").length, 2);
    view.querySelector('.y7nt-filter-pill[data-filter="all"]').click();

    // 5. pending-approval and pending-reapproval hide green 已启用 badge
    const onebotCard = view.querySelector('[data-slug="y7nt-bot-onebot11"]');
    assert.ok(onebotCard.textContent.includes("待授权"));
    assert.ok(onebotCard.textContent.includes("内核权限"));
    assert.equal(onebotCard.textContent.includes("已启用"), false, "pending-approval card must not show 已启用");

    const reauthCard = view.querySelector('[data-slug="y7nt-reauth"]');
    assert.ok(reauthCard.textContent.includes("需重审"));
    assert.ok(reauthCard.textContent.includes("扩展权限"));
    assert.equal(reauthCard.textContent.includes("已启用"), false, "pending-reapproval card must not show 已启用");

    // 5. vNext category="theme" counts under 主题, other vNext plugins count under 扩展
    const themePill = view.querySelector('.y7nt-filter-pill[data-filter="theme"]');
    const extPill = view.querySelector('.y7nt-filter-pill[data-filter="extension"]');
    assert.equal(themePill.querySelector(".y7nt-filter-count").textContent, "1", "样式工坊 must count under 主题");
    assert.equal(extPill.querySelector(".y7nt-filter-count").textContent, "3", "other 3 vNext plugins must count under 扩展");
    themePill.click();
    const themeCards = view.querySelectorAll(".y7nt-plugin-card");
    assert.equal(themeCards.length, 1);
    assert.equal(themeCards[0].getAttribute("data-slug"), "y7nt-style-studio");

    // 6. Scroll reset switching to 插件商店
    view.scrollTop = 310;
    marketTab.click();
    assert.equal(view.scrollTop, 0, "switching to 插件商店 must reset settingView.scrollTop");
  });
});

describe("settings-ui/v121-de-ai-and-native-qqnt", () => {
  it("contains zero AI-slop/jargon strings and bumps Y7NT_UI_VERSION to 1.2.1", () => {
    assert.equal(Y7NT_UI_VERSION, "1.2.1");
    const src = serializeSettingsUiSource();
    const forbidden = [
      "零二进制补丁",
      "零内核触碰",
      "遥测概览",
      "推荐 Bot 协议",
      "OneBot v11: 推荐",
      "Settings UI Lazy",
      "Preload Bundle Size",
      "Event-Loop Lag",
      "Profile 路径",
      "Tier 1",
      "Tier 2",
      "Y7NT Clean-Room",
      "Y7NT 官方",
      "Y7NT官方",
    ];
    for (const phrase of forbidden) {
      assert.equal(src.includes(phrase), false, `settings-ui source must NOT contain "${phrase}"`);
    }
  });

  it("enforces Tab 1 (Y7NT) layout, 5-col version strip, conditional router/grants, toggles, and collapsible diagnostics", async () => {
    const patches = [];
    let state = {
      y7ntVersion: "1.2.1",
      mode: "gui",
      securityProfile: "safe",
      autoMigrateOnUpdate: true,
      perfBoost: true,
      autoThrottleSlowPlugins: true,
      rendererCssBoost: false,
      versions: { qqnt: "9.9.39-56224", electron: "40.2.0", chrome: "144.0.0", node: "24.0.0" },
      profile: "C:\\mock\\profile",
      hasRouterToken: false,
      routerUrl: "",
      permissions: { kernelGrantsActive: false, grants: [] },
      perf: {
        eventLoopLag: { p50: 0.8, p95: 2.1, max: 6.4 },
        preloadBundleBytes: 10240,
        plugins: [{ slug: "alpha-ext", calls: 3, avgMs: 1.5, maxMs: 2.2, throttled: false }],
      },
      plugins: [],
    };
    const env = createMockDomEnv({ hash: "", pathname: "/setting/settings/common" });
    env.sandbox.y7nt.settings.getState = async () => state;
    env.sandbox.y7nt.settings.updateConfig = async (patch) => {
      patches.push({ ...patch });
      state = { ...state, ...patch };
      return { ok: true, restartRequired: Boolean(patch.securityProfile || patch.perfBoost !== undefined) };
    };
    vm.runInNewContext(serializeSettingsUiSource(), env.sandbox);
    const dom = env.buildSettingsDom();
    env.sandbox.__y7ntRendererRegistry.mountSettingsNow();
    await new Promise((r) => setImmediate(r));

    assert.equal(dom.settingTab.querySelector(".y7nt-nav-group-label"), null);
    dom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt"]').click();
    const view = dom.mainContent.querySelector(".y7nt-setting-view");

    // 0 status pills in default GUI safe mode
    const heroPill = view.querySelector(".y7nt-hero .y7nt-badge");
    assert.equal(heroPill.style.display, "none");

    // 5-col version strip
    const cells = view.querySelectorAll(".y7nt-version-grid .y7nt-version-cell");
    assert.equal(cells.length, 5);
    assert.deepEqual(
      cells.map((c) => [
        c.querySelector(".y7nt-version-name").textContent,
        c.querySelector(".y7nt-version-val").textContent,
      ]),
      [
        ["Y7NT", "1.2.1"],
        ["QQNT", "9.9.39-56224"],
        ["Electron", "40.2.0"],
        ["Chromium", "144.0.0"],
        ["Node.js", "24.0.0"],
      ],
    );

    // Router row hidden when !hasRouterToken && securityProfile === "safe" && !kernelGrantsActive
    const routerRow = view.querySelector('[data-row="router"]');
    assert.equal(routerRow.style.display, "none");

    // 已授权权限 hidden when grants.length === 0
    const permSec = [...view.querySelectorAll(".y7nt-section")].find((s) => s.textContent.includes("已授权权限"));
    assert.ok(permSec);
    assert.equal(permSec.style.display, "none");

    // autoMigrateOnUpdate defaults ON -> toggles false; securityProfile defaults OFF -> toggles "bot"
    const autoMigrateSw = view.querySelector('setting-switch[data-config-key="autoMigrateOnUpdate"]');
    const botSw = view.querySelector('setting-switch[data-config-key="securityProfile"]');
    assert.equal(autoMigrateSw.hasAttribute("is-active"), true);
    assert.equal(botSw.hasAttribute("is-active"), false);
    autoMigrateSw.click();
    botSw.click();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(patches, [{ autoMigrateOnUpdate: false }, { securityProfile: "bot" }]);

    // After toggling securityProfile to "bot", router row becomes visible
    assert.equal(routerRow.style.display, "flex");

    // Also visible when safe + hasRouterToken: true
    state = { ...state, securityProfile: "safe", hasRouterToken: true, routerUrl: "http://127.0.0.1:43210" };
    [...view.querySelectorAll("button")].find((b) => b.textContent === "刷新").click();
    await new Promise((r) => setImmediate(r));
    assert.equal(routerRow.style.display, "flex");

    // 高级与诊断 starts collapsed and expands cleanly
    const diagCard = view.querySelector('[data-section="diagnostics"]');
    const diagHead = diagCard.querySelector(".y7nt-page-head");
    const diagBody = diagCard.querySelector(".y7nt-diag-body");
    assert.equal(diagHead.getAttribute("aria-expanded"), "false");
    assert.equal(diagBody.style.display, "none");
    diagHead.click();
    assert.equal(diagHead.getAttribute("aria-expanded"), "true");
    assert.equal(diagBody.style.display, "block");
    assert.equal(diagBody.textContent.includes("主线程延迟"), true);
    assert.equal(diagBody.textContent.includes("预加载脚本体积"), true);
    assert.equal(diagBody.textContent.includes("插件耗时"), true);
    assert.ok(diagBody.querySelector('setting-switch[data-config-key="rendererCssBoost"]'));
    assert.ok([...diagBody.querySelectorAll("button")].some((b) => b.textContent.includes("复制诊断信息")));
  });

  it("enforces Tab 2 (插件管理) badge cleanup, v4 reload removal, localized category meta, and conflict badge", async () => {
    const env = createMockDomEnv({ hash: "", pathname: "/setting/settings/common" });
    env.sandbox.y7nt.settings.getState = async () => ({
      y7ntVersion: "1.2.1",
      mode: "gui",
      securityProfile: "safe",
      versions: { qqnt: "9.9.39-56224", electron: "40.2.0", chrome: "144.0.0", node: "24.0.0" },
      profile: "C:\\mock\\profile",
      plugins: [
        {
          slug: "vn-privacy",
          name: "防撤回",
          version: "1.0.0",
          pluginFormat: "vnext",
          category: "privacy",
          permissionTier: "safe",
          permissionStatus: "approved",
          disabled: false,
          conflicts: ["legacy-old"],
          replaces: ["legacy-old"],
        },
        {
          slug: "legacy-old",
          name: "旧插件",
          version: "0.9.0",
          pluginFormat: "v4",
          type: "extension",
          disabled: false,
        },
      ],
    });
    vm.runInNewContext(serializeSettingsUiSource(), env.sandbox);
    const dom = env.buildSettingsDom();
    env.sandbox.__y7ntRendererRegistry.mountSettingsNow();
    await new Promise((r) => setImmediate(r));

    dom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt-plugins"]').click();
    const view = dom.mainContent.querySelector(".y7nt-setting-view");

    // No [vNext] badge, no green [已启用] spam on cards
    assert.equal(
      view.querySelectorAll(".y7nt-plugin-card .y7nt-badge").some((b) => b.textContent === "vNext"),
      false,
    );
    assert.equal(
      view.querySelectorAll(".y7nt-plugin-card .y7nt-badge-ok").some((b) => b.textContent === "已启用"),
      false,
    );
    assert.equal(
      view.querySelectorAll(".y7nt-plugin-card .y7nt-plugin-head").some((h) => h.textContent.includes("已启用")),
      false,
    );

    // No [data-reload-plugin] on v4; active vnext keeps it
    assert.equal(view.querySelector('[data-reload-plugin="legacy-old"]'), null);
    assert.ok(view.querySelector('[data-reload-plugin="vn-privacy"]'));

    // Localized category meta without slug: prefix
    const vnMeta = view.querySelector('.y7nt-plugin-card[data-slug="vn-privacy"] .y7nt-plugin-meta').textContent;
    assert.equal(vnMeta.includes("slug:"), false);
    assert.equal(vnMeta.includes("隐私"), true);
    const v4Meta = view.querySelector('.y7nt-plugin-card[data-slug="legacy-old"] .y7nt-plugin-meta').textContent;
    assert.equal(v4Meta.includes("slug:"), false);
    assert.equal(v4Meta.includes("扩展"), true);

    // 兼容 v4 badge kept on legacy plugins; 冲突: ... kept when non-empty; 待重启 hidden at 0
    assert.ok(view.querySelector('.y7nt-plugin-card[data-slug="legacy-old"]').textContent.includes("兼容 v4"));
    const vnCardText = view.querySelector('.y7nt-plugin-card[data-slug="vn-privacy"]').textContent;
    assert.ok(vnCardText.includes("冲突: legacy-old"));
    assert.equal(vnCardText.includes("替代:"), false);
    assert.equal(view.querySelector(".y7nt-stat-btn").style.display, "none");
  });

  it("enforces Tab 3 (插件商店) collapsible drawer, auto-open on error/offline, and no redundant 官方仓库 card badge", async () => {
    let mode = "ok";
    const env = createMockDomEnv({ hash: "", pathname: "/setting/settings/common" });
    env.sandbox.y7nt.settings.getState = async () => ({
      y7ntVersion: "1.2.1",
      mode: "gui",
      securityProfile: "safe",
      versions: { qqnt: "9.9.39-56224", electron: "40.2.0", chrome: "144.0.0", node: "24.0.0" },
      profile: "C:\\mock\\profile",
      plugins: [],
    });
    env.sandbox.y7nt.invoke = async (ch) => {
      if (ch === "y7nt:market:getSettings") {
        return { ok: true, settings: { autoCheckUpdates: true, mirrorPreset: "direct", mirrorPrefix: "", autoFallbackMirror: true } };
      }
      if (ch === "y7nt:market:checkUpdates") return { ok: true, updates: [] };
      if (ch === "y7nt:market:list" || ch === "y7nt:market:refresh") {
        if (mode === "error") return { ok: false, error: "fetch failed" };
        if (mode === "offline") {
          return {
            ok: true,
            offlineFallback: true,
            entries: [{ id: "off-demo", name: "Off Demo", version: "1.0.0", source: "official", category: "utility" }],
          };
        }
        return {
          ok: true,
          entries: [
            { id: "off-demo", name: "Off Demo", version: "1.0.0", source: "official", category: "utility" },
            { id: "comm-demo", name: "Comm Demo", version: "1.0.0", source: "community-v4", category: "utility" },
          ],
        };
      }
      return { ok: true };
    };
    vm.runInNewContext(serializeSettingsUiSource(), env.sandbox);
    const dom = env.buildSettingsDom();
    env.sandbox.__y7ntRendererRegistry.mountSettingsNow();
    await new Promise((r) => setImmediate(r));

    dom.settingTab.querySelector('.y7nt-nav-bar .nav-item[data-slug="y7nt-market"]').click();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    const view = dom.mainContent.querySelector(".y7nt-setting-view");

    // Drawer starts collapsed and toggles cleanly
    const toggle = view.querySelector('[data-market-settings-toggle="1"]');
    const drawer = view.querySelector(".y7nt-market-drawer");
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.equal(drawer.style.display, "none");
    toggle.click();
    assert.equal(toggle.getAttribute("aria-expanded"), "true");
    assert.equal(drawer.style.display, "block");
    toggle.click();
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.equal(drawer.style.display, "none");

    // No redundant [官方仓库] badge inside official card; no id: prefix in meta
    const offCard = view.querySelector('[data-market-id="off-demo"]');
    assert.equal(offCard.textContent.includes("官方仓库"), false);
    assert.equal(offCard.querySelector(".y7nt-plugin-meta").textContent.includes("id:"), false);
    assert.equal(offCard.querySelector(".y7nt-plugin-meta").textContent.includes("工具"), true);

    // Auto-opens on network error
    mode = "error";
    view.querySelectorAll("button").find((b) => b.textContent === "刷新").click();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(toggle.getAttribute("aria-expanded"), "true");
    assert.equal(drawer.style.display, "block");

    // Collapse manually, then trigger offline fallback -> auto-opens again
    toggle.click();
    assert.equal(drawer.style.display, "none");
    mode = "offline";
    view.querySelectorAll("button").find((b) => b.textContent === "刷新").click();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(toggle.getAttribute("aria-expanded"), "true");
    assert.equal(drawer.style.display, "block");
  });
});

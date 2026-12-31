/**
 * Y7NT clean-room MIT Settings UI, 12 LLQQNT v4 `setting-*` custom elements,
 * renderer hook registry (`onSettingWindowCreated`, `onVueComponentMount`,
 * `onVueComponentUnmount`), and leak-free Vue component proxy.
 *
 * Zero Node imports. Pure ES2020 JavaScript is returned by
 * `serializeSettingsUiSource()` for main-world injection inside the preload
 * bundle with:
 *   - zero external runtime dependencies
 *   - zero network requests
 *   - zero `setInterval`
 *   - zero synchronous IPC / sync requests
 *   - scoped, self-disconnecting `MutationObserver`
 */

import {
  SETTINGS_UI_PANEL_CSS,
  Y7NT_LOGO_SVG,
  Y7NT_PLUGINS_ICON_SVG,
  Y7NT_STORE_SVG,
  Y7NT_DEFAULT_PLUGIN_SVG,
  Y7NT_SHIELD_SVG,
  Y7NT_BOT_SVG,
  Y7NT_SEARCH_SVG,
  Y7NT_CLEAR_SVG,
  Y7NT_UPLOAD_SVG,
  Y7NT_FOLDER_SVG,
  Y7NT_LOG_SVG,
  Y7NT_REFRESH_SVG,
  Y7NT_COPY_SVG,
  Y7NT_TRASH_SVG,
  Y7NT_WARNING_SVG,
  Y7NT_INFO_SVG,
  Y7NT_EMPTY_SVG,
  Y7NT_CHEVRON_DOWN_SVG,
  Y7NT_CLOSE_SVG,
  Y7NT_CHECK_SVG,
} from "./settings-ui-styles";
import { compactSettingsUiSource } from "./settings-ui-compact";

export const Y7NT_UI_VERSION = "1.1.4";

export const SETTING_ELEMENT_TAGS = [
  "setting-section",
  "setting-panel",
  "setting-list",
  "setting-item",
  "setting-select",
  "setting-option",
  "setting-switch",
  "setting-button",
  "setting-text",
  "setting-link",
  "setting-divider",
  "setting-modal",
] as const;

export type SettingElementTag = (typeof SETTING_ELEMENT_TAGS)[number];

let _cachedSettingsUiSource: string | null = null;

/**
 * Returns a self-contained ES2020 IIFE script safe for execution in the
 * Electron renderer main world. Registers all 12 `setting-*` custom elements,
 * installs `globalThis.__y7ntRendererRegistry` + the leak-free Vue component
 * hook proxy, and mounts the 3-page Y7NT v1.1.4 Settings UI (`Y7NT 信息`,
 * `插件管理`, and `插件商店`) on both `#/setting` and `/setting/settings/*` routes.
 */
export function serializeSettingsUiSource(): string {
  if (_cachedSettingsUiSource !== null) return _cachedSettingsUiSource;
  _cachedSettingsUiSource = compactSettingsUiSource(`(function () {
  "use strict";

  var __root = typeof globalThis === "object" && globalThis !== null ? globalThis : window;
  var __guard = Symbol.for("y7nt.settings.ui.loaded");
  if (__root[__guard]) return;
  Object.defineProperty(__root, __guard, {
    value: true,
    enumerable: false,
    configurable: true,
    writable: false,
  });

  var __bootMeta = __root.__y7ntBootMeta || null;
  var Y7NT_VERSION = (__bootMeta && __bootMeta.version) || "${Y7NT_UI_VERSION}";
  var PANEL_CSS = ${JSON.stringify(SETTINGS_UI_PANEL_CSS)};
  var Y7NT_LOGO_SVG = ${JSON.stringify(Y7NT_LOGO_SVG)};
  var PLUGINS_ICON_SVG = ${JSON.stringify(Y7NT_PLUGINS_ICON_SVG)};
  var STORE_ICON_SVG = ${JSON.stringify(Y7NT_STORE_SVG)};
  var DEFAULT_PLUGIN_SVG = ${JSON.stringify(Y7NT_DEFAULT_PLUGIN_SVG)};
  var SHIELD_SVG = ${JSON.stringify(Y7NT_SHIELD_SVG)};
  var BOT_SVG = ${JSON.stringify(Y7NT_BOT_SVG)};
  var SEARCH_SVG = ${JSON.stringify(Y7NT_SEARCH_SVG)};
  var CLEAR_SVG = ${JSON.stringify(Y7NT_CLEAR_SVG)};
  var UPLOAD_SVG = ${JSON.stringify(Y7NT_UPLOAD_SVG)};
  var FOLDER_SVG = ${JSON.stringify(Y7NT_FOLDER_SVG)};
  var LOG_SVG = ${JSON.stringify(Y7NT_LOG_SVG)};
  var REFRESH_SVG = ${JSON.stringify(Y7NT_REFRESH_SVG)};
  var COPY_SVG = ${JSON.stringify(Y7NT_COPY_SVG)};
  var TRASH_SVG = ${JSON.stringify(Y7NT_TRASH_SVG)};
  var WARNING_SVG = ${JSON.stringify(Y7NT_WARNING_SVG)};
  var INFO_SVG = ${JSON.stringify(Y7NT_INFO_SVG)};
  var EMPTY_SVG = ${JSON.stringify(Y7NT_EMPTY_SVG)};
  var CHEVRON_DOWN_SVG = ${JSON.stringify(Y7NT_CHEVRON_DOWN_SVG)};
  var CLOSE_SVG = ${JSON.stringify(Y7NT_CLOSE_SVG)};
  var CHECK_SVG = ${JSON.stringify(Y7NT_CHECK_SVG)};

  // -------------------------------------------------------------------------
  // 1. Clean-room 12 setting-* Custom Elements (LLQQNT v4 API parity)
  // -------------------------------------------------------------------------

  var OBSERVED_ATTRS = [
    "data-title",
    "data-value",
    "data-type",
    "data-direction",
    "is-collapsible",
    "is-selected",
    "is-active",
    "is-disabled",
  ];

  function applyShadowStyles(shadow, cssText) {
    if (!shadow) return;
    var fullCss =
      ":host([is-disabled]){opacity:.38;cursor:not-allowed;pointer-events:none}" +
      ":host(.hidden),.hidden{display:none!important}" +
      cssText;
    try {
      if (
        typeof CSSStyleSheet === "function" &&
        isFn(CSSStyleSheet.prototype.replaceSync) &&
        "adoptedStyleSheets" in shadow
      ) {
        var sheet = new CSSStyleSheet();
        sheet.replaceSync(fullCss);
        shadow.adoptedStyleSheets = [sheet];
        return;
      }
    } catch (_e) {
      // Fallback to inline <style>
    }
    try {
      if (typeof document !== "undefined" && isFn(document.createElement)) {
        var style = document.createElement("style");
        style.textContent = fullCss;
        shadow.appendChild(style);
      }
    } catch (_e2) {}
  }

  function safeToggleAttr(el, name, force) {
    if (isFn(el.toggleAttribute)) {
      el.toggleAttribute(name, Boolean(force));
      return;
    }
    if (force) sa(el,name, "");
    else el.removeAttribute(name);
  }

  function registerSettingElements() {
    var ce = __root.customElements;
    var BaseHtml = __root.HTMLElement;
    if (!ce || !isFn(ce.get) || !isFn(ce.define) || !isFn(BaseHtml)) {
      return false;
    }

    class Y7ntSettingBase extends BaseHtml {
      static get observedAttributes() {
        return OBSERVED_ATTRS;
      }
      constructor() {
        super();
        if (isFn(this.attachShadow)) {
          var sr = this.shadowRoot || this.attachShadow({ mode: "open" });
          if (sr) {
            sr.innerHTML = this.getTemplate();
            applyShadowStyles(sr, this.getStyles());
          }
        }
      }
      connectedCallback() {
        this.update();
      }
      attributeChangedCallback() {
        this.update();
      }
      getTemplate() { return "<slot></slot>"; }
      getStyles() { return ""; }
      update() {}
      setTitle(title) { this.setAttribute("data-title", title == null ? "" : String(title)); }
      getTitle() { return this.getAttribute("data-title"); }
      setValue(value) { this.setAttribute("data-value", value == null ? "" : String(value)); }
      getValue() { return this.getAttribute("data-value"); }
      setType(type) {
        if (type !== "primary" && type !== "secondary") {
          throw new Error("Type must be 'primary' or 'secondary'");
        }
        sa(this,"data-type", type);
      }
      getType() { return this.getAttribute("data-type"); }
      setDirection(direction) {
        if (direction !== "column" && direction !== "row") {
          throw new Error("Direction must be 'column' or 'row'");
        }
        sa(this,"data-direction", direction);
      }
      getDirection() { return this.getAttribute("data-direction"); }
      setCollapsible(collapsible) { safeToggleAttr(this, "is-collapsible", collapsible); }
      getCollapsible() { return this.hasAttribute("is-collapsible"); }
      setSelected(selected) { safeToggleAttr(this, "is-selected", selected); }
      getSelected() { return this.hasAttribute("is-selected"); }
      setActive(active) { safeToggleAttr(this, "is-active", active); }
      getActive() { return this.hasAttribute("is-active"); }
      setDisabled(disabled) { safeToggleAttr(this, "is-disabled", disabled); }
      getDisabled() { return this.hasAttribute("is-disabled"); }
    }

    class SettingSection extends Y7ntSettingBase {
      getTemplate() {
        return "<h1></h1><slot></slot>";
      }
      getStyles() {
        return "h1{margin:0 0 8px;padding:0 16px;color:var(--text_primary,inherit);font-weight:var(--font-bold,600);font-size:min(var(--font_size_3,15px),18px);line-height:min(var(--line_height_3,22px),24px)}";
      }
      update() {
        var h1 = srq(this,"h1");
        if (h1) h1.textContent = this.getTitle() || "";
      }
    }

    class SettingPanel extends Y7ntSettingBase {
      getTemplate() {
        return "<slot></slot>";
      }
      getStyles() {
        return ":host{display:block;margin-bottom:18px;background-color:var(--fill_light_primary,var(--fg_white,rgba(127,127,127,.08)));border-radius:8px;font-size:min(var(--font_size_3,14px),18px);line-height:min(var(--line_height_3,22px),24px)}";
      }
    }

    class SettingItem extends Y7ntSettingBase {
      getTemplate() {
        return "<slot></slot>";
      }
      getStyles() {
        return ":host([data-direction=\\"column\\"]){flex:1;padding:0 10px;text-align:center}:host([data-direction=\\"row\\"]){padding:12px 0;display:flex;justify-content:space-between;align-items:center;gap:12px}";
      }
    }

    class SettingDivider extends Y7ntSettingBase {
      getTemplate() {
        return "<slot></slot>";
      }
      getStyles() {
        return ":host{display:block;background-color:var(--border_secondary,rgba(127,127,127,.16))}:host([data-direction=\\"row\\"]){height:1px;width:100%}:host([data-direction=\\"column\\"]){width:1px;align-self:stretch}";
      }
    }

    class SettingList extends Y7ntSettingBase {
      constructor() {
        super();
        this._observer = null;
        this._onHeadClick = () => {
          this.setActive(!this.getActive());
        };
      }
      connectedCallback() {
        var head = srq(this,"setting-item");
        if (head) {
          off(head,"click", this._onHeadClick);
          on(head,"click", this._onHeadClick);
        }
        if (typeof MutationObserver === "function" && !this._observer) {
          var self = this;
          this._observer = new MutationObserver(function (_records, observer) {
            observer.disconnect();
            self.update();
            if (self._observer && self.isConnected !== false) {
              observer.observe(self, { childList: true });
            }
          });
          this._observer.observe(this, { childList: true });
        }
        this.update();
      }
      disconnectedCallback() {
        var head = srq(this,"setting-item");
        if (head) off(head,"click", this._onHeadClick);
        if (this._observer) {
          this._observer.disconnect();
          this._observer = null;
        }
      }
      getTemplate() {
        return '<setting-item data-direction="row" class="hidden"><h2></h2>' + CHEVRON_DOWN_SVG + '</setting-item><slot></slot>';
      }
      getStyles() {
        return ":host([data-direction=\\"column\\"]){display:block;padding:0 16px}:host([data-direction=\\"row\\"]){display:flex;justify-content:space-between;padding:16px 0}:host([is-collapsible]) slot{display:none!important}:host([is-active]) slot{display:block!important}:host([is-active]) svg{transform:rotate(-180deg)}setting-item{cursor:pointer;font-size:min(var(--font_size_3,14px),18px);line-height:min(var(--line_height_3,22px),24px)}svg{width:16px;height:16px;color:var(--icon_primary,currentColor);transition:transform .2s ease}h2{font:inherit;border:0;margin:0;padding:0;color:var(--text_primary,inherit)}";
      }
      update() {
        var h2 = srq(this,"h2");
        if (h2) h2.textContent = this.getTitle() || "";
        var head = srq(this,"setting-item");
        if (head && head.classList) {
          head.classList.toggle("hidden", !this.getCollapsible());
        }
        this._updateDividers();
      }
      _updateDividers() {
        if (typeof document === "undefined" || !this.shadowRoot) return;
        var slot = this.shadowRoot.querySelector("slot");
        if (!slot || !isFn(slot.assignedElements)) return;
        var direction = this.getDirection() || "column";
        var collapsible = this.getCollapsible();
        var direct = this.children || [];
        var toRemove = [];
        for (var d = 0; d < direct.length; d++) {
          if (direct[d] && String(direct[d].tagName || "").toUpperCase() === "SETTING-DIVIDER") {
            toRemove.push(direct[d]);
          }
        }
        for (var r = 0; r < toRemove.length; r++) {
          if (typeof toRemove[r].remove === "function") toRemove[r].remove();
        }
        var children = slot.assignedElements();
        var dividerDir = direction === "column" ? "row" : "column";
        var applyDirs = function (divider, node) {
          if (isFn(divider.setDirection)) divider.setDirection(dividerDir);
          if (node && isFn(node.setDirection)) node.setDirection(dividerDir);
        };
        for (var i = 0; i < children.length; i++) {
          var node = children[i];
          var shouldBefore = collapsible && i < children.length;
          var shouldAfter = !collapsible && i + 1 < children.length;
          if (!shouldBefore && !shouldAfter) continue;
          var divider = document.createElement("setting-divider");
          if (typeof requestAnimationFrame === "function") {
            requestAnimationFrame(applyDirs.bind(null, divider, node));
          } else {
            applyDirs(divider, node);
          }
          if (shouldBefore && isFn(node.before)) node.before(divider);
          else if (shouldAfter && isFn(node.after)) node.after(divider);
        }
      }
    }

    class SettingOption extends Y7ntSettingBase {
      getTemplate() {
        return "<li><span><slot></slot></span>" + CHECK_SVG + "</li>";
      }
      getStyles() {
        return ":host{display:block}:host([is-selected]) li{background-color:var(--overlay_active,rgba(0,153,255,.14))}:host([is-selected]) svg{display:block}li{display:flex;justify-content:space-between;align-items:center;padding:0 8px;color:var(--text_primary,inherit);font-size:12px;line-height:24px;border-radius:4px;cursor:pointer}li:hover{background-color:var(--overlay_hover,rgba(127,127,127,.12))}li:active{background-color:var(--overlay_pressed,rgba(127,127,127,.2))}span{margin-right:8px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}svg{display:none;flex-shrink:0;width:12px;height:12px;color:var(--icon_primary,currentColor)}";
      }
    }

    class SettingSelect extends Y7ntSettingBase {
      constructor() {
        super();
        this._open = false;
        this._onButtonClick = (event) => {
          sp(event);
          this._toggleMenu();
        };
        this._onPointerUp = (event) => {
          var target = event && event.target;
          if (!target || target === this || (isFn(this.contains) && this.contains(target))) {
            return;
          }
          if (target.tagName !== "SETTING-SELECT") {
            this._closeMenu();
          }
        };
        this._onContextClick = (event) => {
          var opt = event && event.target && (event.target.closest ? event.target.closest("setting-option") : event.target);
          if (!opt || opt.tagName !== "SETTING-OPTION") return;
          if (isFn(opt.getSelected) && !opt.getSelected()) {
            var prev = this.querySelectorAll ? this.querySelectorAll("setting-option[is-selected]") : [];
            for (var i = 0; i < prev.length; i++) {
              if (typeof prev[i].setSelected === "function") prev[i].setSelected(false);
              else prev[i].removeAttribute("is-selected");
            }
            if (isFn(opt.setSelected)) opt.setSelected(true);
            else sa(opt,"is-selected", "");
            var input = srq(this,"input");
            if (input) input.value = opt.textContent || "";
            this._closeMenu();
            if (isFn(this.dispatchEvent) && typeof CustomEvent === "function") {
              this.dispatchEvent(new CustomEvent("selected", {
                bubbles: true,
                composed: true,
                detail: {
                  name: opt.textContent || "",
                  value: isFn(opt.getValue) ? opt.getValue() : opt.getAttribute("data-value"),
                },
              }));
            }
          }
        };
      }
      _toggleMenu() {
        var ul = srq(this,"ul");
        if (!ul) return;
        this._open = !this._open;
        ul.classList.toggle("hidden", !this._open);
        if (this._open) {
          try {
            if (typeof getComputedStyle === "function") {
              ul.style.width = getComputedStyle(this).getPropertyValue("width");
            }
          } catch (_e) {}
          if (isFn(__root.addEventListener)) {
            on(__root,"pointerup", this._onPointerUp);
          }
        } else {
          if (ul.style) ul.style.width = "";
          if (isFn(__root.removeEventListener)) {
            off(__root,"pointerup", this._onPointerUp);
          }
        }
      }
      _closeMenu() {
        if (!this._open) return;
        this._open = false;
        var ul = srq(this,"ul");
        if (ul) {
          cla(ul,"hidden");
          if (ul.style) ul.style.width = "";
        }
        if (isFn(__root.removeEventListener)) {
          off(__root,"pointerup", this._onPointerUp);
        }
      }
      connectedCallback() {
        var btn = srq(this,".menu-button");
        var ul = srq(this,"ul");
        if (btn) {
          off(btn,"click", this._onButtonClick);
          on(btn,"click", this._onButtonClick);
        }
        if (ul) {
          off(ul,"click", this._onContextClick);
          on(ul,"click", this._onContextClick);
        }
        this.update();
      }
      disconnectedCallback() {
        var btn = srq(this,".menu-button");
        var ul = srq(this,"ul");
        if (btn) off(btn,"click", this._onButtonClick);
        if (ul) off(ul,"click", this._onContextClick);
        this._closeMenu();
      }
      getTemplate() {
        return '<div class="menu-button"><input type="text" readonly placeholder="请选择">' + CHEVRON_DOWN_SVG + '</div><ul class="hidden"><slot></slot></ul>';
      }
      getStyles() {
        return ":host{display:block;position:relative;min-width:100px;color:var(--text_primary,inherit);font-size:12px}.menu-button{display:flex;justify-content:space-between;align-items:center;height:24px;padding:0 8px;background:0 0;border:1px solid var(--border_dark,rgba(127,127,127,.35));border-radius:4px;cursor:pointer}.menu-button input{flex:1;width:0;margin-right:6px;padding:0;background:0 0;border:0;outline:0;color:var(--text_primary,inherit);cursor:pointer;overflow:hidden;text-overflow:ellipsis}.menu-button svg{width:14px;height:14px;flex-shrink:0;color:var(--icon_primary,currentColor)}ul{position:absolute;top:calc(100% + 4px);left:0;right:0;display:flex;flex-direction:column;gap:2px;max-height:var(--q-contextmenu-max-height,240px);margin:0;padding:4px;background-color:var(--blur_middle_standard,var(--bg_top_light,#fff));border:1px solid var(--border_secondary,rgba(127,127,127,.25));border-radius:6px;box-shadow:var(--shadow_bg_middle_secondary,0 6px 20px rgba(0,0,0,.16));backdrop-filter:blur(8px);list-style:none;overflow-y:auto;z-index:999}";
      }
      update() {
        var input = srq(this,"input");
        var selected = this.querySelector ? this.querySelector("setting-option[is-selected]") : null;
        if (input) input.value = selected ? (selected.textContent || "") : "";
      }
    }

    class SettingSwitch extends Y7ntSettingBase {
      constructor() {
        super();
        this._onKeyDown = (event) => {
          if (!event || (event.key !== "Enter" && event.key !== " ")) return;
          if (this.getDisabled()) return;
          if (isFn(event.preventDefault)) event.preventDefault();
          if (isFn(this.click)) this.click();
        };
      }
      connectedCallback() {
        sa(this,"role", "switch");
        if (!this.hasAttribute("tabindex")) sa(this,"tabindex", "0");
        off(this,"keydown", this._onKeyDown);
        on(this,"keydown", this._onKeyDown);
        this.update();
      }
      disconnectedCallback() {
        off(this,"keydown", this._onKeyDown);
      }
      update() {
        var active = this.hasAttribute(ACT) || Boolean(this.classList && this.classList.contains(ACT));
        sa(this,"aria-checked", active ? "true" : "false");
      }
      getTemplate() {
        return "<span><slot></slot></span>";
      }
      getStyles() {
        return ":host{display:inline-flex;align-items:center;width:32px;height:18px;padding:3px;box-sizing:border-box;background-color:var(--fill_standard_primary,rgba(127,127,127,.35));border-radius:14px;cursor:pointer;transition:background-color .2s cubic-bezier(.38,0,.24,1)}:host([is-active]),:host(.is-active){background-color:var(--brand_standard,#09f)}:host([is-active]) span,:host(.is-active) span{transform:translateX(14px)}span{display:block;width:12px;height:12px;background:var(--icon_white,#fff);border-radius:6px;box-shadow:0 2px 4px rgba(0,0,0,.12);transition:transform .2s cubic-bezier(.38,0,.24,1)}";
      }
    }

    class SettingButton extends Y7ntSettingBase {
      getTemplate() {
        return "<button type=\\"button\\"><slot></slot></button>";
      }
      getStyles() {
        return ":host{display:inline-block;position:relative;vertical-align:middle}button{display:inline-flex;align-items:center;justify-content:center;gap:4px;background-color:var(--brand_standard,#09f);color:var(--on_brand_primary,#fff);border:1px solid var(--brand_standard,#09f);border-radius:5px;outline:0;font-size:12px;line-height:16px;min-width:60px;margin:0;padding:5px 10px;cursor:pointer;transition:background-color .15s,border-color .15s}button:hover{background-color:var(--nt_brand_standard_2_overlay_hover_brand_2_mix,#1aa3ff)}button:active{background-color:var(--nt_brand_standard_2_overlay_pressed_brand_2_mix,#0080d6)}:host([data-type=\\"secondary\\"]) button{background:0 0;color:var(--text_primary,inherit);border-color:var(--border_dark,var(--fill_standard_primary,rgba(127,127,127,.35)))}:host([data-type=\\"secondary\\"]) button:hover{background-color:var(--overlay_hover,rgba(127,127,127,.12))}:host([data-type=\\"secondary\\"]) button:active{background-color:var(--overlay_pressed,rgba(127,127,127,.2))}";
      }
    }

    class SettingText extends Y7ntSettingBase {
      getTemplate() {
        return "<slot></slot>";
      }
      getStyles() {
        return ":host{display:-webkit-box;word-break:break-word;text-overflow:ellipsis;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;color:var(--text_primary,inherit)}:host([data-type=\\"secondary\\"]){color:var(--text_secondary,rgba(127,127,127,.88));font-size:min(var(--font_size_2,12px),14px);line-height:min(var(--line_height_2,18px),20px);margin-top:2px}";
      }
    }

    class SettingLink extends Y7ntSettingBase {
      constructor() {
        super();
        this._onClick = () => {
          var value = this.getValue();
          if (!value) return;
          var ll = __root.LiteLoader;
          if (!/^[a-zA-Z]:[\\\\/]/.test(value)) {
            try {
              var parsedUrl = new URL(value);
              if (parsedUrl && parsedUrl.protocol && ll && ll.api && isFn(ll.api.openExternal)) {
                ll.api.openExternal(value);
                return;
              }
            } catch (_e) {
              // Treat as local path
            }
          }
          var y7ntKinds = { profile: 1, plugins: 1, data: 1, bootLog: 1, logs: 1, cache: 1 };
          var hasY7ntOpen = Boolean(__root.y7nt && __root.y7nt.settings && isFn(__root.y7nt.settings.openPath));
          var hasLlOpen = Boolean(ll && ll.api && isFn(ll.api.openPath));
          if (y7ntKinds[value] && hasY7ntOpen) {
            __root.y7nt.settings.openPath(value);
          } else if (hasLlOpen) {
            ll.api.openPath(value);
          } else if (hasY7ntOpen) {
            __root.y7nt.settings.openPath(value);
          }
        };
      }
      connectedCallback() {
        off(this,"click", this._onClick);
        on(this,"click", this._onClick);
        this.update();
      }
      disconnectedCallback() {
        off(this,"click", this._onClick);
      }
      getTemplate() {
        return "<slot></slot>";
      }
      getStyles() {
        return ":host{color:var(--text_link,#08e);cursor:pointer;text-decoration:none}:host(:hover){text-decoration:underline}";
      }
      update() {
        if (!this.textContent) {
          this.textContent = this.getValue() || "";
        }
      }
    }

    class SettingModal extends Y7ntSettingBase {
      constructor() {
        super();
        this._prevFocus = null;
        this._wasActive = false;
        this._themeObs = null;
        this._y7ntCloseObs = null;
        this._toggleActive = () => { this.setActive(!this.getActive()); };
        this._onCloseKey = (e) => { if (e && (e.key === "Enter" || e.key === " ")) { pd(e); this._toggleActive(); } };
        this._onKeyDown = (e) => {
          if (!e || !this.getActive()) return;
          if (e.key === "Escape") { sp(e); pd(e); this.setActive(false); return; }
          if (e.key !== "Tab") return;
          var fs = [], cb = srq(this, ".close");
          if (cb) fs.push(cb);
          var ns = this.querySelectorAll ? this.querySelectorAll("button,input,select,textarea,a,[tabindex],setting-switch") : [];
          for (var i = 0; i < ns.length; i++) {
            var n = ns[i];
            if (n && !n.disabled && !(n.hasAttribute && n.hasAttribute("is-disabled")) && !(n.getAttribute && n.getAttribute("tabindex") === "-1") && (!n.style || n.style.display !== "none") && (!n.parentElement || !n.parentElement.style || n.parentElement.style.display !== "none")) fs.push(n);
          }
          if (!fs.length) return;
          var idx = fs.indexOf((typeof document !== "undefined" && document.activeElement) || null);
          if (e.shiftKey ? idx <= 0 : (idx < 0 || idx >= fs.length - 1)) { pd(e); foc(fs[e.shiftKey ? fs.length - 1 : 0]); }
        };
      }
      _stopThemeObs() { if (this._themeObs) { this._themeObs.disconnect(); this._themeObs = null; } }
      connectedCallback() {
        sa(this, "role", "dialog");
        sa(this, "aria-modal", "true");
        var cb = srq(this, ".close"), bd = srq(this, ".modal");
        if (cb) { off(cb, "click", this._toggleActive); on(cb, "click", this._toggleActive); off(cb, "keydown", this._onCloseKey); on(cb, "keydown", this._onCloseKey); }
        if (bd) { off(bd, "click", this._toggleActive); on(bd, "click", this._toggleActive); }
        if (typeof document !== "undefined" && isFn(document.addEventListener)) { off(document, "keydown", this._onKeyDown); on(document, "keydown", this._onKeyDown); }
        this.update();
      }
      disconnectedCallback() {
        var cb = srq(this, ".close"), bd = srq(this, ".modal");
        if (cb) { off(cb, "click", this._toggleActive); off(cb, "keydown", this._onCloseKey); }
        if (bd) off(bd, "click", this._toggleActive);
        if (typeof document !== "undefined" && isFn(document.removeEventListener)) off(document, "keydown", this._onKeyDown);
        this._stopThemeObs();
        if (this._y7ntCloseObs) { this._y7ntCloseObs.disconnect(); this._y7ntCloseObs = null; }
      }
      getTemplate() {
        return '<div class="modal"></div><div class="main"><div class="header"><div class="title"></div><span class="close" role="button" tabindex="0" aria-label="Close">' + CLOSE_SVG + '</span></div><div class="body"><slot></slot></div></div>';
      }
      getStyles() {
        return ":host{display:none;--b:var(--brand_standard,#09f);--s:var(--bg_bottom_standard,#fff);--si:var(--fill_light_primary,#f3f4f6);--bd:var(--border_secondary,#d0d5dd);--bds:var(--border_dark,#b8c0cc);--i:var(--text_primary,#1a1d21);--i2:var(--text_secondary,#5c6470);--dg:#dc2626;--dgb:rgba(220,38,38,.36);--wa:#b45309;--wab:rgba(180,83,9,.36);--t-bg:var(--s);--t-fg:var(--i)}:host-context([q-theme=\\"dark\\"]),:host-context([data-theme=\\"dark\\"]),:host(.y7nt-theme-dark){--s:#23262b;--si:#2c3037;--bd:#3a404a;--bds:#4c5461;--i:#eef1f5;--i2:#a5adb8;--dg:#f87171;--dgb:rgba(248,113,113,.42);--wa:#fbbf24;--wab:rgba(251,191,36,.42)}@media (prefers-color-scheme:dark){:host(:not(.y7nt-theme-light)){--s:#23262b;--si:#2c3037;--bd:#3a404a;--bds:#4c5461;--i:#eef1f5;--i2:#a5adb8;--dg:#f87171;--dgb:rgba(248,113,113,.42);--wa:#fbbf24;--wab:rgba(251,191,36,.42)}}:host([is-active]){display:flex;justify-content:center;align-items:center;position:fixed;inset:0;z-index:5000}.modal{position:fixed;inset:0;background:rgba(0,0,0,.48)}.main{position:relative;display:flex;flex-direction:column;width:min(460px,90vw);max-height:85vh;background:var(--t-bg);color:var(--t-fg);border:1px solid var(--bds);border-radius:10px;box-shadow:0 12px 36px rgba(0,0,0,.28);overflow:hidden;z-index:1}.header{position:relative;flex-shrink:0;height:36px;display:flex;align-items:center;justify-content:center;background:var(--si);color:var(--t-fg);border-bottom:1px solid var(--bd)}.title{font-size:13px;font-weight:600}.close{position:absolute;right:10px;top:50%;width:18px;height:18px;display:inline-flex;align-items:center;justify-content:center;color:var(--icon_primary,currentColor);transform:translateY(-50%);cursor:pointer;border-radius:4px}.close:hover{background:rgba(127,127,127,.14)}.close svg{width:14px;height:14px}.body{flex:1;padding:16px 20px;overflow-y:auto;background:var(--t-bg);color:var(--t-fg)}";
      }
      update() {
        var tt = this.getTitle() || "", te = srq(this, ".title");
        if (te) te.textContent = tt;
        if (tt) sa(this, "aria-label", tt);
        var act = this.getActive();
        if (act && isFn(syncThemeTokens)) syncThemeTokens(this);
        if (act && !this._wasActive) {
          this._prevFocus = (typeof document !== "undefined" && document.activeElement) || null;
          foc(srq(this, ".close"));
          if (typeof MutationObserver === "function" && typeof document !== "undefined" && !this._themeObs) {
            var self = this;
            try {
              this._themeObs = new MutationObserver(function () { if (self.getActive()) syncThemeTokens(self); });
              var oo = { attributes: true, attributeFilter: ["q-theme", "data-theme", "class"] };
              if (document.documentElement) this._themeObs.observe(document.documentElement, oo);
              if (document.body) this._themeObs.observe(document.body, oo);
            } catch (_to) { this._themeObs = null; }
          }
        } else if (!act && this._wasActive) {
          this._stopThemeObs();
          var prev = this._prevFocus;
          this._prevFocus = null;
          foc(prev);
        }
        this._wasActive = act;
      }
    }

    var defs = [
      ["setting-section", SettingSection],
      ["setting-panel", SettingPanel],
      ["setting-list", SettingList],
      ["setting-item", SettingItem],
      ["setting-select", SettingSelect],
      ["setting-option", SettingOption],
      ["setting-switch", SettingSwitch],
      ["setting-button", SettingButton],
      ["setting-text", SettingText],
      ["setting-link", SettingLink],
      ["setting-divider", SettingDivider],
      ["setting-modal", SettingModal],
    ];
    for (var i = 0; i < defs.length; i++) {
      var tag = defs[i][0];
      var ctor = defs[i][1];
      if (!ce.get(tag)) {
        ce.define(tag, ctor);
      }
    }
    return true;
  }

  registerSettingElements();

  // -------------------------------------------------------------------------
  // 2. Renderer Hook Registry + Leak-Free Vue Component Proxy
  // -------------------------------------------------------------------------

  var registryEntries = new Map();
  var vueMountListeners = __root.__y7ntVueMountListeners instanceof Set
    ? __root.__y7ntVueMountListeners
    : (__root.__y7ntVueMountListeners = new Set());
  var vueUnmountListeners = __root.__y7ntVueUnmountListeners instanceof Set
    ? __root.__y7ntVueUnmountListeners
    : (__root.__y7ntVueUnmountListeners = new Set());
  var mountedTabs = {
    settingTab: null,
    navBar: null,
    settingView: null,
    nativeView: null,
    settingTitle: null,
    invokedSlugs: new Set(),
    activeSlug: null,
  };
  var settingsObserver = null;
  var routeWatchersInstalled = false;

  function isLightweightWindow() {
    var loc = __root.location || {};
    var hash = isStr(loc.hash) ? loc.hash : "";
    var pathname = isStr(loc.pathname) ? loc.pathname : "";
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
    var re = /(?:^|[#\\/?&=_-])(tray|popup|tooltip|notification|splash|blank)(?:$|[#\\/?&=_-])/i;
    return re.test(hash) || re.test(pathname);
  }

  function hasVueListeners() {
    if (vueMountListeners.size > 0 || vueUnmountListeners.size > 0) return true;
    var found = false;
    registryEntries.forEach(function (entry) {
      if (found || !entry || !entry.module) return;
      if (
        isFn(entry.module.onVueComponentMount) ||
        isFn(entry.module.onVueComponentUnmount)
      ) {
        found = true;
      }
    });
    return found;
  }

  function safeFindHostElement(node) {
    var HtmlCtor = isFn(__root.HTMLElement) ? __root.HTMLElement : null;
    var el = node;
    while (el) {
      if (HtmlCtor) {
        if (el instanceof HtmlCtor) return el;
      } else if (el.nodeType === 1) {
        return el;
      }
      el = el.parentElement || el.parentNode || null;
    }
    return null;
  }

  function recordVueComponent(component) {
    if (!component || !component.vnode || !component.vnode.el) return null;
    var el = safeFindHostElement(component.vnode.el);
    if (!el) return null;
    if (!Array.isArray(el.__VUE__)) el.__VUE__ = [];
    if (el.__VUE__.indexOf(component) < 0) el.__VUE__.push(component);
    if (el.classList && isFn(el.classList.add)) {
      cla(el,"vue-component");
    }
    return el;
  }

  function spliceVueComponent(el, component) {
    if (!el || !Array.isArray(el.__VUE__)) return;
    var idx = el.__VUE__.indexOf(component);
    if (idx >= 0) el.__VUE__.splice(idx, 1);
    if (el.__VUE__.length === 0 && el.classList && isFn(el.classList.remove)) {
      clr(el,"vue-component");
    }
  }

  function dispatchVue(listeners, hookName, component) {
    listeners.forEach(function (fn) {
      if (!isFn(fn)) return;
      try { fn(component); } catch (err) { logE("[Y7NT renderer] vue listener failed:", hookName, err); }
    });
    registryEntries.forEach(function (entry) {
      var fn = entry && entry.module && entry.module[hookName];
      if (isFn(fn) && !listeners.has(fn)) {
        try { fn(component); } catch (err) { logE("[Y7NT renderer] " + hookName + " failed:", entry.slug, err); }
      }
    });
  }
  function dispatchVueMount(component) { dispatchVue(vueMountListeners, "onVueComponentMount", component); }
  function dispatchVueUnmount(component) { dispatchVue(vueUnmountListeners, "onVueComponentUnmount", component); }

  function watchVueUnmount(component, hostElRef) {
    if (!component || component.__y7ntUnmountWatched) return;
    try {
      Object.defineProperty(component, "__y7ntUnmountWatched", {
        value: true,
        enumerable: false,
        configurable: true,
      });
    } catch (_e) {
      return;
    }
    var currentVal = Boolean(component.isUnmounted);
    var fired = false;
    var desc = Object.getOwnPropertyDescriptor(component, "isUnmounted");
    if (desc && desc.configurable === false) return;
    try {
      Object.defineProperty(component, "isUnmounted", {
        configurable: true,
        enumerable: desc ? Boolean(desc.enumerable) : true,
        get: function () { return currentVal; },
        set: function (next) {
          currentVal = next;
          if (!fired && next) {
            fired = true;
            var el = hostElRef.el || safeFindHostElement(component.vnode && component.vnode.el);
            spliceVueComponent(el, component);
            dispatchVueUnmount(component);
          }
        },
      });
    } catch (_e2) {}
  }

  function watchVueMount(component) {
    if (!component || !component.vnode || component.vnode.__y7ntElWatched) return;
    try {
      Object.defineProperty(component.vnode, "__y7ntElWatched", {
        value: true,
        enumerable: false,
        configurable: true,
      });
    } catch (_e) {
      return;
    }
    var desc = Object.getOwnPropertyDescriptor(component.vnode, "el");
    if (desc && desc.configurable === false) return;
    var currentEl = component.vnode.el || null;
    var fired = false;
    var hostElRef = { el: null };
    try {
      Object.defineProperty(component.vnode, "el", {
        configurable: true,
        enumerable: desc ? Boolean(desc.enumerable) : true,
        get: function () { return currentEl; },
        set: function (next) {
          currentEl = next;
          if (!fired && next) {
            fired = true;
            hostElRef.el = recordVueComponent(component);
            watchVueUnmount(component, hostElRef);
            dispatchVueMount(component);
          }
        },
      });
    } catch (_e2) {}
  }

  function installVueProxyHook() {
    var hookGuard = Symbol.for("y7nt.vue.proxy.hooked");
    var standaloneGuard = Symbol.for("y7nt.vue.hook.installed");
    if (__root[hookGuard] || __root[standaloneGuard]) return false;
    if (isSettingsRoute() || isLightweightWindow()) return false;
    if (!hasVueListeners()) return false;
    if (!isFn(__root.Proxy)) return false;
    var NativeProxy = __root.Proxy;
    var wrappedProxy = new NativeProxy(NativeProxy, {
      construct: function (target, argArray, newTarget) {
        if (hasVueListeners()) {
          var first = argArray && argArray[0];
          var comp = first && first._;
          if (comp && isNum(comp.uid) && comp.uid >= 0) {
            if (comp.vnode && comp.vnode.el) {
              var hostEl = recordVueComponent(comp);
              watchVueUnmount(comp, { el: hostEl });
              dispatchVueMount(comp);
            } else {
              watchVueMount(comp);
            }
          }
        }
        return Reflect.construct(target, argArray, newTarget);
      },
    });
    try {
      __root.Proxy = wrappedProxy;
      Object.defineProperty(__root, hookGuard, {
        value: true,
        enumerable: false,
        configurable: true,
      });
      return true;
    } catch (_e) {
      return false;
    }
  }

  function maybeInstallVueProxyHook() {
    if (!Boolean(__root.__y7ntBootMeta && __root.__y7ntBootMeta.installVueHelper)) {
      return false;
    }
    return installVueProxyHook();
  }

  // -------------------------------------------------------------------------
  // 3. Y7NT v1.1.4 Settings UI (3-page: Y7NT 信息 + 插件管理 + 插件商店)
  // -------------------------------------------------------------------------

  var PERM_INFO = {
    "fs:plugin-data": ["safe", "插件数据", "读写数据目录"],
    "storage:global": ["safe", "全局存储", "读写全局配置"],
    "window:observe": ["safe", "窗口观察", "只读窗口生命周期"],
    "preload:register": ["safe", "Preload", "注册受限脚本"],
    "scheme:register": ["safe", "自定义协议", "注册资源协议"],
    "ipc:observe": ["safe", "IPC 观察", "只读 IPC 事件"],
    "ipc:transform": ["elevated", "IPC 拦截", "拦截修改 IPC"],
    "window:control": ["elevated", "窗口控制", "调整窗口样式尺寸"],
    "network:external": ["elevated", "外部网络", "发起 HTTP/WS 请求"],
    "router:http": ["elevated", "HTTP 路由", "本地 HTTP API"],
    "router:ws": ["elevated", "WS 路由", "本地 WebSocket"],
    "storage:account": ["elevated", "账号存储", "按账号哈希隔离"],
    "native:read": ["kernel", "内核只读", "读 wrapper.node（高危）"],
    "native:listener": ["kernel", "内核监听", "挂载内核事件（高危）"],
    "native:service": ["kernel", "内核服务", "调用内核/Bot（高危）"],
  };

  var PR_INFO = {
    v4_compat: ["待重启 · v4", "LLQQNT v4 插件不支持无损热卸载，重启 QQ 后生效"],
    preload_changed: ["待重启 · 预加载", "预加载脚本 (preload) 或桥接快照已变更，需重启 QQ 重新注入"],
    tier2_first_activation: ["待重启 · 内核", "首次启用或变更内核级权限 (Tier 2)，需重启 QQ 完成挂载"],
    reload_failed: ["待重启 · 回退", "热重载失败（已隔离报错），请查看日志或重启 QQ 恢复"],
  };

  function getPermMeta(perm) {
    if (hasOwn(PERM_INFO, perm)) {
      var row = PERM_INFO[perm];
      return { tier: row[0], label: row[1], desc: row[2] };
    }
    return { tier: "elevated", label: perm, desc: "自定义扩展权限，需确认后启用" };
  }

  var PRESET_DEFS = [
    ["direct", "直连 GitHub", ""],
    ["gh-proxy", "gh-proxy（gh-proxy.com）", "https://gh-proxy.com/"],
    ["ghfast", "ghfast（ghfast.top）", "https://ghfast.top/"],
    ["ghproxy-net", "ghproxy.net", "https://ghproxy.net/"],
    ["custom", "自定义镜像前缀", ""],
  ];

  function inferMirrorPreset(prefix) {
    var p = isStr(prefix) ? prefix.trim() : "";
    if (!p) return "direct";
    var norm = p.endsWith("/") ? p : p + "/";
    for (var i = 1; i < 4; i++) if (norm === PRESET_DEFS[i][2]) return PRESET_DEFS[i][0];
    return "custom";
  }

  function compareSemver(a, b) {
    var parse = function (raw) {
      var s = String(raw || "0.0.0").trim().replace(/^[vV]/, "").split("+")[0];
      var dash = s.indexOf("-");
      var core = (dash >= 0 ? s.slice(0, dash) : s).split(".").map(function (n) {
        var v = parseInt(n, 10);
        return Number.isFinite(v) ? v : 0;
      });
      var pre = dash >= 0 ? s.slice(dash + 1) : "";
      return { core: core, pre: pre };
    };
    var pa = parse(a);
    var pb = parse(b);
    var maxLen = Math.max(pa.core.length, pb.core.length, 3);
    for (var i = 0; i < maxLen; i++) {
      var av = pa.core[i] || 0;
      var bv = pb.core[i] || 0;
      if (av !== bv) return av > bv ? 1 : -1;
    }
    if (!pa.pre && pb.pre) return 1;
    if (pa.pre && !pb.pre) return -1;
    if (pa.pre && pb.pre && pa.pre !== pb.pre) return pa.pre > pb.pre ? 1 : -1;
    return 0;
  }

  function tierLabel(tier) {
    if (tier === "kernel") return "内核权限";
    if (tier === "elevated") return "扩展权限";
    return "标准权限（无需额外授权）";
  }

  function tierBadgeClass(tier) {
    if (tier === "kernel") return "y7nt-badge y7nt-badge-danger";
    if (tier === "elevated") return "y7nt-badge y7nt-badge-warn";
    return "y7nt-badge";
  }

  function invokeBridge(ns, method, channel) {
    var args = Array.prototype.slice.call(arguments, 3);
    var y = __root.y7nt;
    if (y && y[ns] && typeof y[ns][method] === "function") {
      return Promise.resolve(y[ns][method].apply(y[ns], args));
    }
    if (y && isFn(y.invoke)) {
      return Promise.resolve(y.invoke.apply(y, [channel].concat(args)));
    }
    return Promise.resolve({ ok: false, error: ns === "market" ? "market-unavailable" : "ipc-unavailable" });
  }

  function normalizeConfigSchema(raw) {
    if (!raw || typeof raw !== "object") return [];
    var src = raw.properties && typeof raw.properties === "object" && !Array.isArray(raw.properties)
      ? raw.properties
      : raw;
    var out = [];
    var keys = Object.keys(src);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
      var def = src[k];
      if (!def || typeof def !== "object" || Array.isArray(def)) continue;
      out.push({ key: k, def: def });
    }
    return out;
  }

  function injectPanelStyles() {
    if (typeof document === "undefined" || !document.head) return;
    if (document.getElementById && document.getElementById("y7nt-settings-style")) return;
    var style = document.createElement("style");
    style.id = "y7nt-settings-style";
    style.textContent = PANEL_CSS;
    document.head.appendChild(style);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  var isA = Array.isArray;
  var ACT = "is-active";
  var BG = "y7nt-badge y7nt-badge-";
  var BT = "y7nt-btn y7nt-btn-";

  function isFn(v) { return typeof v === "function"; }
  function isStr(v) { return typeof v === "string"; }
  function isNum(v) { return typeof v === "number"; }
  function isObj(v) { return Boolean(v && typeof v === "object"); }
  function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function ha(n, k) { return n.hasAttribute(k); }
  function srq(n, s) { return n && n.shadowRoot ? n.shadowRoot.querySelector(s) : null; }
  function sd(n, v) { n.style.display = v; return n; }
  function tg(n, c, f) { n.classList.toggle(c, Boolean(f)); return n; }
  function cla(n) { for (var i = 1; i < arguments.length; i++) n.classList.add(arguments[i]); return n; }
  function clr(n) { for (var i = 1; i < arguments.length; i++) n.classList.remove(arguments[i]); return n; }
  function tog(n, f) { safeToggleAttr(n, ACT, f); return n; }
  function off(n, ev, fn) { n.removeEventListener(ev, fn); return n; }
  function pd(ev) { if (ev && isFn(ev.preventDefault)) ev.preventDefault(); }
  function sp(ev) { if (ev && isFn(ev.stopPropagation)) ev.stopPropagation(); }
  function foc(n) { if (n && isFn(n.focus)) n.focus(); }
  function logE(a, b, c) { if (typeof console !== "undefined" && console.error) console.error(a, b, c); }
  function mkPills(p, defs, attr, cur, cb) {
    var m = {};
    for (var i = 0; i < defs.length; i++) (function (k, lb) {
      var b = el("button", "y7nt-filter-pill" + (k === cur ? " " + ACT : ""), lb);
      b.type = "button"; sa(b, attr, k); sa(b, "aria-pressed", k === cur ? "true" : "false");
      on(b, "click", function () { cb(k); }); ap(p, b); m[k] = b;
    })(defs[i][0], defs[i][1]);
    return m;
  }
  function mkExtLink(url, text, cls) {
    var a = el("a", cls || "y7nt-repo-link", text);
    sa(a, "href", url); sa(a, "target", "_blank"); sa(a, "rel", "noopener noreferrer");
    on(a, "click", function (ev) { pd(ev); openExt(url); });
    return a;
  }
  function openExt(url) {
    var safe = normalizeSafeHttpUrl(url);
    if (!safe) return;
    var ll = __root.LiteLoader;
    if (ll && ll.api && isFn(ll.api.openExternal)) ll.api.openExternal(safe);
  }
  function fmtHHMM(ms) {
    var d = new Date(ms);
    return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  }
  function fmtErr(raw, code) {
    var m = raw && typeof raw === "object" ? (raw.error || raw.message || "") : (raw || "");
    var c = code || (raw && typeof raw === "object" ? raw.errorCode || raw.code : "") || "";
    var s = String(m || ""), t = c + " " + s;
    if (c === "ERR_REPLACES_CONFLICT" || /replaces currently installed/i.test(s)) return "与已启用的同功能旧插件冲突，请停用旧插件后重试";
    if (c === "ERR_SHA256_MISMATCH" || /SHA-256/i.test(s)) return "安装包校验和不一致，已中止安装以保护安全";
    if (c === "ERR_HTTP_404" || /HTTP 404\\b/i.test(s)) return "下载地址不存在 (404)，请刷新列表或切换镜像后重试";
    if (c === "ERR_NOT_ZIP" || /End of Central Directory|not a valid ZIP/i.test(s)) return "下载内容不是有效压缩包（可能被代理拦截），建议切换镜像重试";
    if (c === "ERR_INVALID_MANIFEST" || /manifest\\.json/i.test(s)) return "安装包缺少有效的插件清单 (manifest.json)";
    if (c === "ERR_TIMEOUT" || /timeout|timed out|aborted/i.test(t)) return "网络请求超时，建议切换加速镜像后重试";
    if (c === "ERR_NETWORK" || /fetch failed|ENOTFOUND|ECONNREFUSED/i.test(t)) return "网络连接失败，建议切换加速镜像后重试";
    if (/EPERM|EBUSY/i.test(s)) return "插件文件正被占用，请重启 QQ 后重试";
    if (/forbidden-sender/i.test(t)) return "页面来源校验未通过，请重启 QQ 后重试";
    if (/market-unavailable/i.test(t)) return "插件市场服务暂不可用";
    return s || "未知错误";
  }
  function makeModal(title, dataModal) {
    var m = el("setting-modal");
    sa(m, "data-title", title);
    if (dataModal) sa(m, "data-modal", dataModal);
    var b = el("div", "y7nt-modal-body");
    ap(m, b);
    return { modal: m, body: b };
  }
  function makeSearchBox(placeholder, ariaLabel, onChange) {
    var box = el("div", "y7nt-search-box");
    ap(box, svgSpan("y7nt-search-icon", SEARCH_SVG));
    var inp = el("input", "y7nt-search-input");
    inp.type = "search";
    sa(inp, "type", "search");
    sa(inp, "placeholder", placeholder);
    sa(inp, "aria-label", ariaLabel);
    var clr = el("button", "y7nt-search-clear");
    clr.type = "button";
    sa(clr, "aria-label", "清空搜索");
    clr.innerHTML = CLEAR_SVG;
    var fire = function () {
      var v = String(inp.value || "");
      tg(clr, "is-visible", v.trim().length > 0);
      onChange(v);
    };
    on(inp, "input", fire);
    on(inp, "search", fire);
    on(clr, "click", function () {
      inp.value = "";
      fire();
      if (isFn(inp.focus)) inp.focus();
    });
    ap(box, inp, clr);
    return { box: box, input: inp, clear: clr };
  }
  function renderConfigFields(wrap, fields, cfgVals, pluginId, ctrl) {
    var vals = isObj(cfgVals) ? cfgVals : {};
    for (var i = 0; i < fields.length; i++) (function (f) {
      var d = f.def || f, key = f.key, title = d.title || d.label || key;
      var row = el("div", "y7nt-cfg-row"), lbl = el("div", "y7nt-policy-text");
      ap(lbl, el("div", "y7nt-policy-title", title));
      if (d.description) ap(lbl, el("div", "y7nt-policy-desc", d.description));
      var cur = hasOwn(vals, key) ? vals[key] : d.default;
      var cw = el("div", "y7nt-cfg-ctrl"), err = sd(el("div", "y7nt-cfg-err"), "none");
      var setErr = function (m) { err.textContent = m || ""; sd(err, m ? "block" : "none"); };
      var save = function (v) { setErr(""); void ctrl.setPluginConfig(pluginId, key, v); };
      var opts = isA(d.enum) ? d.enum : (isA(d.options) ? d.options : null), cEl;
      if (opts) {
        cEl = el("select", "y7nt-cfg-select");
        var rv = opts.map(function (o) { return isObj(o) && hasOwn(o, "value") ? o.value : o; });
        var mi = rv.indexOf(cur);
        for (var j = 0; j < opts.length; j++) {
          var o = opts[j], op = el("option", "", String(isObj(o) && hasOwn(o, "label") ? o.label : rv[j]));
          op.value = String(j);
          if (mi === j || (mi < 0 && String(cur) === String(rv[j]))) op.selected = true;
          ap(cEl, op);
        }
        on(cEl, "change", function () { var x = parseInt(cEl.value, 10); save(x >= 0 && x < rv.length ? rv[x] : cEl.value); });
        ap(cw, cEl);
      } else if (d.type === "boolean") {
        cEl = el("setting-switch"); tog(cEl, Boolean(cur));
        on(cEl, "click", function () { var nv = !ha(cEl, ACT); tog(cEl, nv); save(nv); });
        ap(cw, cEl);
      } else if (d.type === "array" || d.type === "object") {
        var isO = d.type === "object";
        cEl = el("textarea", "y7nt-cfg-textarea" + (isO ? " y7nt-cfg-json" : ""));
        sa(cEl, "placeholder", isO ? "{}" : "每行或逗号分隔");
        try { cEl.value = isO ? (isObj(cur) && !isA(cur) ? JSON.stringify(cur, null, 2) : "{}") : (isA(cur) ? cur.join("\\n") : ""); } catch (_e) { cEl.value = isO ? "{}" : ""; }
        on(cEl, "change", function () {
          if (!isO) return save(String(cEl.value || "").split(/[\\r\\n,]+/).map(function (s) { return s.trim(); }).filter(Boolean));
          var po;
          try { po = JSON.parse(String(cEl.value || "{}")); } catch (_p) { return setErr("JSON 无效"); }
          if (!isObj(po) || isA(po)) return setErr("需为对象");
          save(po);
        });
        ap(cw, cEl);
      } else if (d.type === "number" || d.type === "integer") {
        cEl = el("input", "y7nt-cfg-input"); cEl.type = "number";
        var lo = isNum(d.minimum) ? d.minimum : (isNum(d.min) ? d.min : null);
        var hi = isNum(d.maximum) ? d.maximum : (isNum(d.max) ? d.max : null);
        if (lo !== null) sa(cEl, "min", String(lo));
        if (hi !== null) sa(cEl, "max", String(hi));
        sa(cEl, "step", isNum(d.multipleOf) ? String(d.multipleOf) : (d.type === "integer" ? "1" : "any"));
        cEl.value = cur != null ? String(cur) : "";
        on(cEl, "change", function () {
          var num = Number(cEl.value);
          if (!String(cEl.value).trim() || !Number.isFinite(num)) return setErr("数字无效");
          if (d.type === "integer" && !Number.isInteger(num)) return setErr("需整数");
          if (lo !== null && num < lo) return setErr("最小 " + lo);
          if (hi !== null && num > hi) return setErr("最大 " + hi);
          save(num);
        });
        ap(cw, cEl);
      } else {
        var sec = d.secret === true;
        cEl = el("input", "y7nt-cfg-input"); cEl.type = sec ? "password" : "text";
        if (isNum(d.minLength)) sa(cEl, "minlength", String(d.minLength));
        if (isNum(d.maxLength)) sa(cEl, "maxlength", String(d.maxLength));
        cEl.value = cur != null ? String(cur) : "";
        on(cEl, "change", function () {
          var v = String(cEl.value || "");
          if (isNum(d.minLength) && v.length < d.minLength) return setErr("至少 " + d.minLength + " 字");
          if (isNum(d.maxLength) && v.length > d.maxLength) return setErr("最多 " + d.maxLength + " 字");
          if (isStr(d.pattern) && d.pattern) { try { if (!new RegExp(d.pattern).test(v)) return setErr("格式不符"); } catch (_r) {} }
          save(v);
        });
        if (sec) {
          var sw = el("div", "y7nt-cfg-secret"), eb = makeBtn(BT + "sm", "", "显示");
          on(eb.btn, "click", function () { var sh = cEl.type === "password"; cEl.type = sh ? "text" : "password"; eb.label.textContent = sh ? "隐藏" : "显示"; });
          ap(sw, cEl, eb.btn); ap(cw, sw);
        } else ap(cw, cEl);
      }
      sa(cEl, "data-cfg-key", key); sa(cEl, "aria-label", title);
      ap(cw, err); ap(row, lbl, cw); ap(wrap, row);
    })(fields[i]);
  }

  function ap(p) {
    for (var i = 1; i < arguments.length; i++) p.appendChild(arguments[i]);
    return p;
  }

  function sa(n, k, v) {
    n.setAttribute(k, v);
    return n;
  }

  function on(n, ev, fn) {
    n.addEventListener(ev, fn);
    return n;
  }

  function svgSpan(className, svgHtml) {
    var span = el("span", className);
    sa(span, "aria-hidden", "true");
    span.innerHTML = svgHtml;
    return span;
  }

  function makeBtn(className, iconHtml, labelText) {
    var btn = el("button", className);
    btn.type = "button";
    sa(btn, "type", "button");
    if (iconHtml) ap(btn, svgSpan("", iconHtml));
    var labelEl = el("span", "", labelText || "");
    ap(btn, labelEl);
    return { btn: btn, label: labelEl };
  }

  function makeBanner(extraClass, iconHtml) {
    var bar = el("div", "y7nt-banner" + (extraClass ? " " + extraClass : ""));
    var main = el("div", "y7nt-banner-main");
    var iconWrap = svgSpan("", iconHtml);
    var msgEl = el("span", "");
    ap(main, iconWrap, msgEl);
    ap(bar, main);
    return { bar: bar, icon: iconWrap, text: msgEl };
  }

  function makeSection(title) {
    var sec = el("div", "y7nt-section");
    var head = el("div", "y7nt-section-head");
    ap(head, el("h3", "y7nt-section-title", title));
    ap(sec, head);
    return sec;
  }

  function formatMs(num) {
    return isNum(num) && Number.isFinite(num) ? num.toFixed(1) : "—";
  }

  function getMonogram(name, slug) {
    var raw = String(name || slug || "?").trim();
    if (!raw) return "?";
    var firstCode = raw.charCodeAt(0);
    if (firstCode > 127) return raw.charAt(0);
    var parts = raw.split(/[\s_-]+/).filter(Boolean);
    if (parts.length >= 2) {
      return (parts[0].charAt(0) + parts[1].charAt(0)).toUpperCase();
    }
    return raw.slice(0, 2).toUpperCase();
  }

  function hashTileClass(slug, replacedByShim) {
    if (replacedByShim) return "y7nt-tile-shim";
    var s = String(slug || "");
    var h = 0;
    for (var i = 0; i < s.length; i++) {
      h = (h * 31 + s.charCodeAt(i)) >>> 0;
    }
    return "y7nt-tile-" + (h % 6);
  }

  function extractPerfPlugins(perf) {
    if (!perf || typeof perf !== "object") return [];
    if (isA(perf.plugins)) return perf.plugins;
    if (isA(perf.pluginTimings)) return perf.pluginTimings;
    if (perf.pluginTimings && typeof perf.pluginTimings === "object") {
      return Object.keys(perf.pluginTimings).map(function (k) {
        var rec = perf.pluginTimings[k] || {};
        return Object.assign({ slug: k }, rec);
      });
    }
    return [];
  }

  function normalizeSafeHttpUrl(raw) {
    var s = "";
    if (isStr(raw)) s = raw.trim();
    else if (raw && typeof raw === "object") {
      if (isStr(raw.url)) s = raw.url.trim();
      else if (isStr(raw.repo)) s = raw.repo.trim();
    }
    if (!s) return "";
    if (/^https?:\\/\\//i.test(s)) return s;
    if (/^[a-zA-Z0-9_.-]+\\/[a-zA-Z0-9_.-]+$/.test(s)) return "https://github.com/" + s;
    return "";
  }

  function normalizeThumbUrl(raw) {
    if (!isStr(raw)) return "";
    var s = raw.trim();
    if (!s) return "";
    if (/^(?:local|y7nt|file|https?):\\/\\//i.test(s) || /^data:image\\//i.test(s)) return s;
    return "";
  }

  function formatAuthorsText(raw) {
    if (isStr(raw)) return raw.trim();
    if (!isA(raw)) return "";
    var names = [];
    for (var i = 0; i < raw.length; i++) {
      var item = raw[i];
      if (isStr(item) && item.trim()) names.push(item.trim());
      else if (item && typeof item === "object" && isStr(item.name) && item.name.trim()) {
        names.push(item.name.trim());
      }
    }
    return names.join(", ");
  }

  function stripSensitiveKeys(val) {
    var blocked = /(?:token|secret|password|cookie|authorization|uin|uid|account|qqnum|selfid)/i;
    if (val === null || val === undefined || typeof val !== "object") return val;
    if (isA(val)) return val.map(stripSensitiveKeys);
    var out = {};
    var keys = Object.keys(val);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (blocked.test(k)) continue;
      out[k] = stripSensitiveKeys(val[k]);
    }
    return out;
  }

  function buildSanitizedDiagnostics(store) {
    var state = store.state || {};
    var cfg = state.config && typeof state.config === "object" ? state.config : {};
    var perf = store.perf && typeof store.perf === "object" ? store.perf : {};
    var perfMap = {};
    var arr = extractPerfPlugins(perf);
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] && arr[i].slug) perfMap[arr[i].slug] = arr[i];
    }
    var plugins = (isA(store.plugins) ? store.plugins : []).map(function (p) {
      var lat = perfMap[p.slug] || null;
      return {
        slug: p.slug,
        name: p.name || p.slug,
        version: p.version || "0.0.0",
        type: p.type || "unknown",
        pluginFormat: p.pluginFormat || null,
        permissionTier: p.permissionTier || null,
        disabled: Boolean(p.disabled),
        pendingDelete: Boolean(p.pendingDelete),
        pendingRestart: Boolean(p.pendingRestart || (store.prReasons && store.prReasons.has(p.slug))),
        incompatible: Boolean(p.incompatible),
        calls: lat ? (lat.calls ?? lat.count ?? 0) : 0,
        avgMs: lat ? (lat.avgMs ?? lat.meanMs) : null,
        maxMs: lat ? (lat.maxMs ?? lat.peakMs) : null,
        slowCalls: lat && isNum(lat.slowCalls) ? lat.slowCalls : 0,
        throttled: Boolean(lat && (lat.throttled || lat.isolated)),
      };
    });
    var v = state.versions || {};
    var lag = perf.eventLoopLag || perf.eventLoop || null;
    var payload = {
      exportedAt: new Date().toISOString(),
      y7ntVersion: state.y7ntVersion || Y7NT_VERSION,
      mode: state.mode || "gui",
      securityProfile: state.securityProfile ?? cfg.securityProfile ?? "safe",
      versions: {
        electron: v.electron || null,
        chrome: v.chrome || null,
        node: v.node || null,
      },
      preloadBundleBytes: perf.preloadBundleBytes ?? perf.preloadSizeBytes ?? null,
      settingsUiLazy: Boolean(perf.settingsUiLazy ?? (__bootMeta && __bootMeta.settingsUiLazy)),
      settingsUiBytes: isNum(perf.settingsUiBytes) ? perf.settingsUiBytes : null,
      eventLoopLag: lag ? {
        p50: lag.p50 ?? lag.p50Ms,
        p95: lag.p95 ?? lag.p95Ms,
        max: lag.max ?? lag.maxMs,
      } : null,
      routerActive: Boolean(state.routerUrl),
      milkyLoaded: Boolean(state.milkyLoaded),
      plugins: plugins,
    };
    return JSON.stringify(stripSensitiveKeys(payload), null, 2);
  }

  function copyTextToClipboard(text) {
    if (
      typeof __root.navigator === "object" &&
      __root.navigator &&
      __root.navigator.clipboard &&
      isFn(__root.navigator.clipboard.writeText)
    ) {
      return __root.navigator.clipboard.writeText(text).then(
        function () { return true; },
        function () { return false; },
      );
    }
    try {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      ap(document.body, ta);
      ta.select();
      var ok = isFn(document.execCommand) ? document.execCommand("copy") : false;
      ta.remove();
      return Promise.resolve(ok);
    } catch (_e) {
      return Promise.resolve(false);
    }
  }

  var _toastStackEl = null;
  var _activeToasts = [];
  var THEME_TOKEN_KEYS = ["--s", "--si", "--i", "--i2", "--bd", "--bds", "--dg", "--dgb", "--wa", "--wab", "--ok", "--b", "--bi"];

  function isOpaqueColor(v) {
    if (!v) return false;
    var s = String(v).trim().toLowerCase();
    if (!s || s === "transparent" || s === "initial" || s === "inherit") return false;
    return s.indexOf("rgba(") !== 0 && s.indexOf("hsla(") !== 0;
  }

  function detectDarkTheme(hintEl) {
    var nodes = [hintEl, mountedTabs.settingView, mountedTabs.settingTab];
    if (typeof document !== "undefined") nodes.push(document.body, document.documentElement);
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      while (n && n.nodeType === 1) {
        var qt = isFn(n.getAttribute) ? (n.getAttribute("q-theme") || n.getAttribute("data-theme") || "") : "";
        if (qt === "dark") return true;
        if (qt === "light") return false;
        if (n.classList && isFn(n.classList.contains)) {
          if (n.classList.contains("y7nt-theme-dark") || n.classList.contains("dark")) return true;
          if (n.classList.contains("y7nt-theme-light") || n.classList.contains("light")) return false;
        }
        n = n.parentElement;
      }
    }
    if (isFn(__root.matchMedia)) {
      try {
        var mq = __root.matchMedia("(prefers-color-scheme: dark)");
        if (mq && typeof mq.matches === "boolean") return mq.matches;
      } catch (_e) {}
    }
    return null;
  }

  function syncThemeTokens(targetEl, sourceHint) {
    if (!targetEl) return;
    var panel = sourceHint
      || (mountedTabs.settingView && mountedTabs.settingView.querySelector && mountedTabs.settingView.querySelector(".y7nt-panel"))
      || (typeof document !== "undefined" && document.querySelector && document.querySelector(".y7nt-panel"))
      || null;
    var dark = detectDarkTheme(panel);
    if (targetEl.classList && isFn(targetEl.classList.toggle)) {
      targetEl.classList.toggle("y7nt-theme-dark", dark === true);
      targetEl.classList.toggle("y7nt-theme-light", dark === false);
    }
    var style = targetEl.style;
    if (!style || !isFn(style.setProperty)) return;
    var cs = null;
    if (panel && typeof getComputedStyle === "function") {
      try { cs = getComputedStyle(panel); } catch (_e) { cs = null; }
    }
    var solidBg = "";
    if (cs && isFn(cs.getPropertyValue)) {
      var nativeBg = (cs.getPropertyValue("--bg_bottom_standard") || cs.getPropertyValue("--bg_top_light") || "").trim();
      solidBg = isOpaqueColor(nativeBg) ? nativeBg : (dark === true ? "#23262b" : (dark === false ? "#ffffff" : ""));
      for (var i = 0; i < THEME_TOKEN_KEYS.length; i++) {
        var k = THEME_TOKEN_KEYS[i];
        var v = (cs.getPropertyValue(k) || "").trim();
        if (k === "--s" && !isOpaqueColor(v)) v = solidBg;
        if (v) style.setProperty(k, v);
      }
      var nativeFg = (cs.getPropertyValue("--text_primary") || cs.getPropertyValue("--i") || "").trim();
      var nativeBd = (cs.getPropertyValue("--border_dark") || cs.getPropertyValue("--bds") || cs.getPropertyValue("--border_secondary") || "").trim();
      if (solidBg) style.setProperty("--t-bg", solidBg);
      if (nativeFg) style.setProperty("--t-fg", nativeFg);
      if (nativeBd) style.setProperty("--t-bd", nativeBd);
    } else if (dark === true) {
      style.setProperty("--t-bg", "#23262b");
      style.setProperty("--t-fg", "#eef1f5");
      style.setProperty("--t-bd", "#3c424c");
    } else if (dark === false) {
      style.setProperty("--t-bg", "#ffffff");
      style.setProperty("--t-fg", "#1a1d21");
      style.setProperty("--t-bd", "#d0d5dd");
    }
  }

  function ensureToastStack() {
    if (typeof document === "undefined" || !isFn(document.createElement)) return null;
    if (_toastStackEl && _toastStackEl.isConnected !== false) {
      syncThemeTokens(_toastStackEl);
      return _toastStackEl;
    }
    var existing = document.querySelector ? document.querySelector(".y7nt-toast-stack") : null;
    if (existing) {
      _toastStackEl = existing;
      syncThemeTokens(_toastStackEl);
      return _toastStackEl;
    }
    var host = (document.body && isFn(document.body.appendChild) && document.body)
      || (mountedTabs.settingView && isFn(mountedTabs.settingView.appendChild) && mountedTabs.settingView)
      || (mountedTabs.settingTab && isFn(mountedTabs.settingTab.appendChild) && mountedTabs.settingTab)
      || null;
    if (!host) return null;
    var stack = el("div", "y7nt-toast-stack");
    sa(stack, "aria-live", "polite");
    ap(host, stack);
    _toastStackEl = stack;
    syncThemeTokens(_toastStackEl);
    return stack;
  }

  function removeToastNow(rec) {
    if (!rec || rec.removed) return;
    rec.removed = true;
    if (rec.timer !== null && typeof clearTimeout === "function") {
      clearTimeout(rec.timer);
      rec.timer = null;
    }
    if (rec.leaveTimer !== null && typeof clearTimeout === "function") {
      clearTimeout(rec.leaveTimer);
      rec.leaveTimer = null;
    }
    var idx = _activeToasts.indexOf(rec);
    if (idx >= 0) _activeToasts.splice(idx, 1);
    if (rec.el && isFn(rec.el.remove)) {
      rec.el.remove();
    } else if (rec.el && rec.el.parentElement && isFn(rec.el.parentElement.removeChild)) {
      rec.el.parentElement.removeChild(rec.el);
    }
  }

  function dismissToast(rec, immediate) {
    if (!rec || rec.removed) return;
    if (rec.timer !== null && typeof clearTimeout === "function") {
      clearTimeout(rec.timer);
      rec.timer = null;
    }
    if (immediate) {
      removeToastNow(rec);
      return;
    }
    if (rec.el && rec.el.classList) cla(rec.el,"is-leaving");
    if (typeof setTimeout === "function") {
      rec.leaveTimer = setTimeout(function () { removeToastNow(rec); }, 180);
    } else {
      removeToastNow(rec);
    }
  }

  function showToast(kind, message, opts) {
    var msg = message == null ? "" : String(message).trim();
    if (!msg) return null;
    var stack = ensureToastStack();
    if (!stack) return null;
    var tone = kind === "ok" || kind === "warn" || kind === "danger" ? kind : "info";
    var duration = (opts && isNum(opts.durationMs) && opts.durationMs > 0) ? opts.durationMs : 3800;

    while (_activeToasts.length >= 3) {
      dismissToast(_activeToasts[0], true);
    }

    var iconSvg = tone === "ok" ? CHECK_SVG : (tone === "warn" || tone === "danger" ? WARNING_SVG : INFO_SVG);
    var node = el("div", "y7nt-toast y7nt-toast-" + tone);
    sa(node, "role", "status");
    sa(node, "aria-live", "polite");
    ap(node, svgSpan("", iconSvg), el("span", "", msg));

    var rec = {
      el: node,
      timer: null,
      leaveTimer: null,
      remaining: duration,
      startedAt: 0,
      removed: false,
    };

    var startTimer = function () {
      if (rec.removed || typeof setTimeout !== "function") return;
      rec.startedAt = Date.now();
      rec.timer = setTimeout(function () { dismissToast(rec, false); }, rec.remaining);
    };

    var pauseTimer = function () {
      if (rec.removed || rec.timer === null) return;
      if (typeof clearTimeout === "function") clearTimeout(rec.timer);
      rec.timer = null;
      rec.remaining = Math.max(200, rec.remaining - (Date.now() - rec.startedAt));
    };

    on(node, "mouseenter", pauseTimer);
    on(node, "mouseleave", startTimer);
    on(node, "click", function () { dismissToast(rec, false); });

    _activeToasts.push(rec);
    ap(stack, node);
    startTimer();
    return node;
  }

  function createY7ntController() {
    var listeners = [];
    var approvalHandler = null;
    var relaunchHandler = null;
    var conflictHandler = null;
    var store = {
      state: null,
      perf: null,
      plugins: [],
      sInst: new Map(),
      prReasons: new Map(),
      cfgRestart: false,
      restartMsg: "",
      errorMsg: "",
      mEnt: [],
      mUpd: [],
      mSet: {
        autoCheckUpdates: true,
        mirrorPreset: "direct",
        mirrorPrefix: "",
        autoFallbackMirror: true,
      },
      mMir: "",
      mFb: false,
      mOff: false,
      mWrn: [],
      mCat: 0,
      mSync: "",
      mLd: false,
      mErr: "",
      mBus: false,
    };

    function needR(res) { return Boolean(res && (res.requiresRestart || res.restartRequired)); }
    function addPr(slug, code) {
      if (!slug) return;
      var r = code && hasOwn(PR_INFO, code) ? code : "reload_failed";
      var ls = store.prReasons.get(slug);
      if (!ls) store.prReasons.set(slug, [r]);
      else if (ls.indexOf(r) < 0) ls.push(r);
    }
    function syncRestartBanner() {
      if (store.prReasons.size > 0 || store.cfgRestart) return;
      for (var i = 0; i < store.plugins.length; i++) {
        var p = store.plugins[i];
        if (p && (p.pendingRestart || p.pendingDelete)) return;
      }
      store.restartMsg = "";
    }
    function clrPr(slug) { store.prReasons.delete(slug); syncRestartBanner(); }
    function getPr(slug, p) {
      var out = [], push = function (c) { if (c && out.indexOf(c) < 0) out.push(c); };
      var sv = store.prReasons.get(slug);
      if (sv) for (var i = 0; i < sv.length; i++) push(sv[i]);
      if (p) {
        if (isA(p.restartReasons)) for (var j = 0; j < p.restartReasons.length; j++) push(p.restartReasons[j]);
        if (isStr(p.restartReason) && p.restartReason) push(p.restartReason);
        if (out.length === 0 && p.pendingRestart && p.pluginFormat === "v4") push("v4_compat");
      }
      return out;
    }
    function isPendingR(p) {
      return Boolean(p && (p.pendingDelete || p.pendingRestart || store.prReasons.has(p.slug)));
    }

    function notify() {
      for (var i = 0; i < listeners.length; i++) {
        try {
          listeners[i]();
        } catch (_e) {}
      }
    }

    function openApprovalModal(req) {
      if (approvalHandler && req && req.id) {
        approvalHandler(req);
      }
    }

    function showRestartBanner(msg) {
      store.restartMsg = msg || "变更已保存，重启 QQ 后生效";
      notify();
    }

    function showNotice(msg, tone) {
      if (!msg) return;
      var kind = tone === "danger" ? "danger" : (tone === "warn" ? "warn" : (tone === "ok" ? "ok" : "info"));
      showToast(kind, msg);
    }

    function findPluginIndex(slug) {
      for (var i = 0; i < store.plugins.length; i++) {
        if (store.plugins[i] && store.plugins[i].slug === slug) return i;
      }
      return -1;
    }

    function refreshState() {
      var api = __root.y7nt && __root.y7nt.settings;
      if (!api || !isFn(api.getState)) {
        store.errorMsg = "settings IPC 不可用";
        notify();
        return Promise.resolve();
      }
      store.errorMsg = "";
      return api.getState().then(function (state) {
        if (!state || state.ok === false) {
          store.errorMsg = "读取状态失败: " + fmtErr(state);
          showToast("danger", store.errorMsg);
          notify();
          return;
        }
        store.state = state;
        store.plugins = isA(state.plugins) ? state.plugins.slice() : [];
        syncRestartBanner();
        if (state.perf) {
          store.perf = state.perf;
          notify();
        } else {
          store.perf = null;
          notify();
          var perfApi = __root.y7nt && __root.y7nt.perf;
          if (perfApi && isFn(perfApi.getMetrics)) {
            Promise.resolve(perfApi.getMetrics()).then(function (metrics) {
              if (metrics && metrics.ok !== false) {
                store.perf = metrics;
                notify();
              }
            }).catch(function () {});
          }
        }
      }).catch(function (err) {
        showToast("danger", "读取状态失败: " + fmtErr(err));
      });
    }

    function applyConfigPatch(patch, switchEl, prevActive, restartHint) {
      var api = __root.y7nt && __root.y7nt.settings;
      if (!api || !isFn(api.updateConfig)) {
        tog(switchEl,prevActive);
        showToast("danger", "当前环境不支持在线修改配置（updateConfig 不可用）");
        return;
      }
      Promise.resolve(api.updateConfig(patch)).then(function (res) {
        if (res && res.ok === false) {
          tog(switchEl,prevActive);
          showToast("danger", "保存失败: " + fmtErr(res));
          return;
        }
        if (restartHint || (res && res.restartRequired)) {
          store.cfgRestart = true;
          showRestartBanner("策略已保存，重启 QQ 后生效");
          showToast("warn", "策略已保存，重启 QQ 后生效");
        } else {
          showToast("ok", "策略已保存并生效");
        }
        void refreshState();
      }).catch(function (err) {
        tog(switchEl,prevActive);
        showToast("danger", "保存失败: " + fmtErr(err));
      });
    }

    function togglePlugin(plugin, nextEnabled) {
      var prevDisabled = Boolean(plugin.disabled);
      plugin.disabled = !nextEnabled;
      notify();
      var api = __root.y7nt && __root.y7nt.settings;
      if (!api || !isFn(api.togglePlugin)) return;
      Promise.resolve(api.togglePlugin(plugin.slug, nextEnabled)).then(function (res) {
        if (res && res.ok) {
          var pn = plugin.name || plugin.slug;
          if (needR(res)) {
            addPr(plugin.slug, res.restartReason || (plugin.pluginFormat === "v4" ? "v4_compat" : "reload_failed"));
            var msg = (nextEnabled ? "已启用 " : "已禁用 ") + pn + "，重启 QQ 后生效";
            showRestartBanner(msg);
            showToast("ok", msg);
          } else {
            plugin.pendingRestart = false;
            clrPr(plugin.slug);
            showToast("ok", (nextEnabled ? "已启用 " : "已禁用 ") + pn + "，已实时生效");
            void refreshState();
          }
        } else {
          plugin.disabled = prevDisabled;
          notify();
          showToast("danger", "切换失败: " + fmtErr(res));
        }
      }).catch(function (err) {
        plugin.disabled = prevDisabled;
        notify();
        showToast("danger", "切换失败: " + fmtErr(err));
      });
    }

    function reloadPlugin(plugin) {
      var slug = isStr(plugin) ? plugin : (plugin && plugin.slug);
      var name = (plugin && plugin.name) || slug;
      var ver = (plugin && plugin.version) || "0.0.0";
      var t0 = Date.now();
      return invokeBridge("settings", "reloadPlugin", "y7nt:settings:reloadPlugin", slug).then(function (res) {
        var ms = res && isNum(res.durationMs) ? res.durationMs : Math.max(0, Date.now() - t0);
        if (res && res.ok) {
          if (needR(res)) {
            addPr(slug, res.restartReason || "preload_changed");
            var wm = name + " 需重启 QQ 后生效";
            showRestartBanner(wm);
            showToast("warn", wm, { durationMs: 4500 });
          } else {
            var rIdx = findPluginIndex(slug);
            if (rIdx >= 0) store.plugins[rIdx].pendingRestart = false;
            clrPr(slug);
            showToast("ok", "已热重载 " + name + " v" + ver + "（" + ms + "ms）", { durationMs: 3000 });
          }
          void refreshState();
        } else {
          addPr(slug, (res && res.restartReason) || "reload_failed");
          showToast("danger", "热重载失败 " + name + ": " + fmtErr(res), { durationMs: 6000 });
          notify();
        }
        return res;
      }).catch(function (err) {
        addPr(slug, "reload_failed");
        showToast("danger", "热重载失败 " + name + ": " + fmtErr(err), { durationMs: 6000 });
        notify();
        return { ok: false, error: err && err.message ? err.message : String(err) };
      });
    }

    function openRelaunchModal() { if (relaunchHandler) relaunchHandler(); }
    function relaunchQQ() {
      return invokeBridge("settings", "relaunchQQ", "y7nt:settings:relaunchQQ").then(function (res) {
        if (res && res.ok === false) showToast("danger", "重启失败: " + fmtErr(res), { durationMs: 6000 });
        return res;
      }).catch(function (err) {
        fail("重启失败", err);
        return { ok: false };
      });
    }

    function installFromFile(file) {
      if (!file) return;
      var bridge = __root.y7nt;
      var pathGetter =
        (bridge && isFn(bridge.getPathForFile) && bridge.getPathForFile) ||
        (bridge && bridge.webUtils && isFn(bridge.webUtils.getPathForFile) && bridge.webUtils.getPathForFile);
      var filePath = pathGetter ? pathGetter(file) : "";
      if (!filePath) {
        showToast("danger", "无法解析文件路径（需要 Electron webUtils.getPathForFile）");
        return;
      }
      if (!bridge || !bridge.settings || !isFn(bridge.settings.installPlugin)) return;
      Promise.resolve(bridge.settings.installPlugin(filePath)).then(function (res) {
        if (res && res.ok) {
          var nr = needR(res);
          if (res.slug) {
            if (nr) addPr(res.slug, res.restartReason || (res.format === "v4" ? "v4_compat" : "preload_changed"));
            else clrPr(res.slug);
            store.sInst.set(res.slug, {
              version: res.version || "0.0.0",
              needsApproval: Boolean(res.requiresApproval),
              pendingRestart: nr,
            });
          }
          var iname = res.name || res.slug;
          var msg = nr ? ("已安装 " + iname + "，重启 QQ 后生效") : ("已安装 " + iname + (res.version ? " v" + res.version : "") + " 并立即生效");
          if (nr) showRestartBanner(msg);
          showToast("ok", msg);
          void refreshState().then(function () {
            maybePromptApprovalAfterInstall(res);
          });
        } else {
          showToast("danger", "安装失败: " + (res && res.error ? fmtErr(res) : "无效插件包"));
        }
      }).catch(function (err) {
        fail("安装失败", err);
      });
    }

    function maybePromptApprovalAfterInstall(res) {
      if (!res || !res.slug) return;
      var idx = findPluginIndex(res.slug);
      var installed = idx >= 0 ? store.plugins[idx] : null;
      var perms =
        (installed && isA(installed.missingPermissions) && installed.missingPermissions.length > 0 && installed.missingPermissions) ||
        (installed && isA(installed.requestedPermissions) && installed.requestedPermissions) ||
        (isA(res.requiredPermissions) ? res.requiredPermissions : []);
      var needs =
        Boolean(res.requiresApproval) ||
        Boolean(installed && (installed.permissionStatus === "pending-approval" || installed.permissionStatus === "pending-reapproval"));
      if (needs && perms.length > 0) {
        openApprovalModal({
          id: res.slug,
          name: (installed && installed.name) || res.name || res.slug,
          version: (installed && installed.version) || res.version || "0.0.0",
          tier: (installed && installed.permissionTier) || res.permissionTier || "elevated",
          permissions: perms,
          added: (installed && installed.addedPermissions) || res.addedPermissions || [],
        });
      }
    }

    function grantPermissions(id, permissions, version) {
      return invokeBridge("settings", "grantPermissions", "y7nt:settings:grantPermissions", id, permissions, version).then(function (res) {
        if (res && res.ok) {
          var nr = needR(res);
          var prevSess = store.sInst.get(id);
          store.sInst.set(id, {
            version: version || (prevSess && prevSess.version) || "0.0.0",
            needsApproval: false,
            pendingRestart: nr,
          });
          var idx = findPluginIndex(id);
          if (idx >= 0) {
            store.plugins[idx] = Object.assign({}, store.plugins[idx], {
              permissionStatus: "approved",
              missingPermissions: [],
              addedPermissions: [],
              pendingRestart: nr,
            });
          }
          if (nr) addPr(id, res.restartReason || "tier2_first_activation");
          else clrPr(id);
          if (nr) {
            showRestartBanner("已授权 " + id + "，重启 QQ 后生效");
            showToast("ok", "已授权 " + id + "，重启 QQ 后生效");
          } else {
            showToast("ok", "已授权 " + id + " 并立即生效");
          }
          notify();
          void refreshState();
        } else {
          showToast("danger", "授权失败: " + fmtErr(res));
        }
        return res;
      }).catch(function (err) {
        fail("授权失败", err);
        return { ok: false };
      });
    }

    function revokePermissions(id, permissions) {
      return invokeBridge("settings", "revokePermissions", "y7nt:settings:revokePermissions", id, permissions).then(function (res) {
        if (res && res.ok) {
          var nr = needR(res);
          store.sInst.delete(id);
          var idx = findPluginIndex(id);
          if (idx >= 0) {
            var cur = store.plugins[idx];
            var hasReq = isA(cur.requestedPermissions) && cur.requestedPermissions.length > 0;
            store.plugins[idx] = Object.assign({}, cur, {
              permissionStatus: hasReq ? "pending-approval" : cur.permissionStatus,
              pendingRestart: nr,
            });
          }
          if (nr) addPr(id, res.restartReason || "tier2_first_activation");
          else clrPr(id);
          if (nr) {
            showRestartBanner("已撤销 " + id + " 权限，重启 QQ 后生效");
            showToast("info", "已撤销 " + id + " 权限，重启 QQ 后生效");
          } else {
            showToast("info", "已撤销 " + id + " 权限并立即生效");
          }
          notify();
          void refreshState();
        } else {
          showToast("danger", "撤销失败: " + fmtErr(res));
        }
        return res;
      }).catch(function (err) {
        fail("撤销失败", err);
        return { ok: false };
      });
    }

    function disableConflicts(vnextId, opts) {
      return invokeBridge("settings", "disableConflicts", "y7nt:settings:disableConflicts", vnextId).then(function (res) {
        if (res && res.ok) {
          var ds = isA(res.disabled) ? res.disabled : [];
          var nr = needR(res);
          if (nr) for (var i = 0; i < ds.length; i++) addPr(ds[i], res.restartReason || "v4_compat");
          if (!(opts && opts.silentToast)) {
            if (nr) {
              showRestartBanner("已停用与 " + vnextId + " 冲突的旧插件，重启 QQ 后生效");
              showToast("ok", "已停用冲突旧插件，重启 QQ 后生效");
            } else {
              showToast("ok", "已停用冲突旧插件");
            }
            void refreshState();
          }
        } else if (!(opts && opts.silentToast)) {
          showToast("danger", "停用冲突插件失败: " + fmtErr(res));
        }
        return res;
      }).catch(function (err) {
        if (!(opts && opts.silentToast)) fail("停用冲突插件失败", err);
        return { ok: false };
      });
    }

    function setPluginConfig(id, key, value) {
      return invokeBridge("settings", "setPluginConfig", "y7nt:settings:setPluginConfig", id, key, value).then(function (res) {
        if (res && res.ok === false) {
          showToast("danger", "保存配置失败: " + fmtErr(res));
          return res;
        }
        showToast("ok", "配置已保存（" + id + "." + key + "）");
        void refreshState();
        return res;
      }).catch(function (err) {
        fail("保存配置失败", err);
        return { ok: false };
      });
    }

    function loadMarketList(forceRefresh) {
      store.mBus = true;
      store.mErr = "";
      notify();
      var ch = forceRefresh ? "y7nt:market:refresh" : "y7nt:market:list";
      var m = forceRefresh ? "refresh" : "list";
      return invokeBridge("market", m, ch, m === "refresh" ? { force: true } : undefined).then(function (res) {
        store.mBus = false;
        if (!res || res.ok === false) {
          store.mErr = fmtErr(res, (res && res.errorCode) || "market-unavailable");
          if (forceRefresh) showToast("danger", "刷新失败: " + store.mErr);
        } else {
          store.mEnt = isA(res.entries) ? res.entries : (isA(res.plugins) ? res.plugins : (isA(res) ? res : []));
          var om = res.official || {};
          store.mMir = res.usedMirror || om.usedMirror || "";
          store.mFb = Boolean(res.fallbackUsed || om.fallbackUsed);
          store.mOff = Boolean(res.offlineFallback || om.offlineFallback);
          store.mWrn = isA(res.warnings) ? res.warnings : (isA(om.warnings) ? om.warnings : []);
          var ca = isNum(res.checkedAt) && res.checkedAt > 0 ? res.checkedAt : 0;
          store.mCat = ca;
          store.mSync = ca ? fmtHHMM(ca) : "";
          store.mLd = true;
          if (forceRefresh) {
            showToast(store.mOff ? "warn" : "ok", (store.mOff ? "离线缓存已加载（" : "刷新完成（共 ") + store.mEnt.length + " 项）");
          }
        }
        notify();
      }).catch(function (err) {
        store.mBus = false;
        store.mErr = fmtErr(err);
        if (forceRefresh) showToast("danger", "刷新失败: " + store.mErr);
        notify();
      });
    }

    function switchMirrorAndRetry() {
      var ms = store.mSet || {};
      if ((ms.mirrorPreset || "direct") === "direct") {
        return saveMarketSettings({ mirrorPreset: "gh-proxy", mirrorPrefix: "https://gh-proxy.com/", autoFallbackMirror: true }).then(function () {
          return loadMarketList(true);
        });
      }
      return loadMarketList(true);
    }

    function jumpToTab(slug) {
      var nb = mountedTabs.navBar;
      var item = nb && nb.querySelector ? nb.querySelector('[data-slug="' + slug + '"]') : null;
      if (item && isFn(item.click)) item.click();
    }

    function normalizeMarketSettingsObj(s) {
      var prev = store.mSet;
      var mp = isStr(s.mirrorPrefix) ? s.mirrorPrefix : prev.mirrorPrefix;
      return {
        autoCheckUpdates: s.autoCheckUpdates !== undefined ? Boolean(s.autoCheckUpdates) : prev.autoCheckUpdates !== false,
        mirrorPreset: s.mirrorPreset || (isStr(s.mirrorPrefix) ? inferMirrorPreset(mp) : prev.mirrorPreset) || "direct",
        mirrorPrefix: mp || "",
        autoFallbackMirror: s.autoFallbackMirror !== undefined ? Boolean(s.autoFallbackMirror) : prev.autoFallbackMirror !== false,
      };
    }

    function loadMarketSettings() {
      return invokeBridge("market", "getSettings", "y7nt:market:getSettings").then(function (res) {
        if (res && res.ok !== false) {
          store.mSet = normalizeMarketSettingsObj(res.settings || res);
          notify();
        }
      }).catch(function () {});
    }

    function saveMarketSettings(patch) {
      return invokeBridge("market", "setSettings", "y7nt:market:setSettings", patch).then(function (res) {
        if (res && res.ok !== false) {
          store.mSet = normalizeMarketSettingsObj(res.settings || patch);
          showToast("ok", "镜像设置已保存");
        } else {
          showToast("danger", "保存商店设置失败: " + fmtErr(res));
        }
        notify();
      }).catch(function () {
        showToast("danger", "保存商店设置失败");
      });
    }

    function checkMarketUpdates(force) {
      return invokeBridge("market", "checkUpdates", "y7nt:market:checkUpdates", { force: Boolean(force) }).then(function (res) {
        if (res && res.ok !== false) {
          store.mUpd = isA(res.updates) ? res.updates : (isA(res) ? res : []);
          if (force) {
            if (store.mUpd.length > 0) {
              showToast("info", "发现 " + store.mUpd.length + " 个官方仓库插件可更新");
            } else {
              showToast("ok", "未发现更新，所有插件均为最新版");
            }
          }
          notify();
        } else if (force) {
          showToast("danger", "检查更新失败: " + fmtErr(res));
        }
      }).catch(function (err) {
        if (force) fail("检查更新失败", err);
      });
    }

    function fail(prefix, e) { showToast("danger", prefix + ": " + fmtErr(e)); }

    function installFromMarket(entry, opts) {
      var silent = Boolean(opts && opts.silentToast);
      var targetId = entry && isStr(entry.id) ? entry.id : String(entry || "");
      var iOpts;
      if (opts && opts.allowReplaceConflicts) {
        iOpts = { allowReplaceConflicts: true };
        if (opts.disableReplaceConflicts) iOpts.disableReplaceConflicts = true;
        if (isA(opts.conflictSlugs)) iOpts.conflictSlugs = opts.conflictSlugs;
      }
      var pInst = iOpts
        ? invokeBridge("market", "install", "y7nt:market:install", targetId, iOpts)
        : invokeBridge("market", "install", "y7nt:market:install", targetId);
      return pInst.then(function (res) {
        if (res && res.ok) {
          var installedId = res.id || res.slug || targetId;
          var installedVer = res.version || (entry && entry.version) || "0.0.0";
          var entryTier = entry && (entry.tier === "elevated" || entry.tier === "kernel") ? entry.tier : undefined;
          var reqPerms = res.requiredPermissions || (entry && entry.permissions) || [];
          var hasBackendApproval = typeof res.requiresApproval === "boolean" || typeof res.pendingApproval === "boolean" || typeof res.pendingReapproval === "boolean";
          var needsApproval = hasBackendApproval ? Boolean(res.requiresApproval || res.pendingApproval || res.pendingReapproval) : Boolean(entryTier && reqPerms.length > 0);
          var nr = needR(res);
          var rCode = res.restartReason || ((entry && entry.source === "community-v4") ? "v4_compat" : "preload_changed");
          store.sInst.set(installedId, {
            version: installedVer,
            needsApproval: needsApproval,
            pendingRestart: nr,
            tier: res.permissionTier || entryTier || "elevated",
            permissions: reqPerms,
            added: res.addedPermissions || [],
          });
          var idx = findPluginIndex(installedId);
          var wasInstalled = idx >= 0;
          var syncedRecord = Object.assign({}, wasInstalled ? store.plugins[idx] : {}, {
            slug: installedId,
            name: (entry && entry.name) || (wasInstalled ? store.plugins[idx].name : installedId),
            version: installedVer,
            pluginFormat: (wasInstalled && store.plugins[idx].pluginFormat) || ((entry && (entry.source || "official") === "official") ? "vnext" : "v4"),
            permissionTier: res.permissionTier || entryTier || (wasInstalled ? store.plugins[idx].permissionTier : "safe"),
            permissionStatus: needsApproval ? "pending-approval" : "approved",
            requestedPermissions: reqPerms,
            missingPermissions: needsApproval ? reqPerms : [],
            addedPermissions: res.addedPermissions || [],
            pendingRestart: nr,
          });
          if (wasInstalled) store.plugins[idx] = syncedRecord;
          else store.plugins.push(syncedRecord);
          if (nr) addPr(installedId, rCode);
          else clrPr(installedId);
          if (isA(store.mUpd) && store.mUpd.length > 0) {
            store.mUpd = store.mUpd.filter(function (u) {
              return !u || u.id !== installedId || compareSemver(u.latestVersion, installedVer) > 0;
            });
          }
          var mName = (entry && entry.name) || installedId;
          var disC = isA(res.disabledConflicts) ? res.disabledConflicts : [];
          var disV4 = isA(res.disabledV4Conflicts) ? res.disabledV4Conflicts : [];
          var hasDisV4 = disV4.length > 0;
          for (var di = 0; di < disC.length; di++) {
            var ds = disC[di], dIdx = findPluginIndex(ds);
            var isV4 = disV4.indexOf(ds) >= 0 || (dIdx >= 0 && store.plugins[dIdx].pluginFormat === "v4");
            if (dIdx >= 0) { store.plugins[dIdx].disabled = true; if (isV4) store.plugins[dIdx].pendingRestart = true; }
            if (isV4) { hasDisV4 = true; addPr(ds, "v4_compat"); }
          }
          var rrMap = {
            preload_changed: "预加载脚本已变更，重启 QQ 后生效",
            v4_compat: "LLQQNT v4 插件，重启 QQ 后生效",
            tier2_first_activation: "首次启用内核权限，重启 QQ 后生效",
            reload_failed: "热重载回退，重启 QQ 后生效",
          };
          var rMsg = (wasInstalled ? "已更新 " : "已从商店安装 ") + mName + "（" + (rrMap[rCode] || "重启 QQ 后生效") + "）";
          if (disC.length > 0 && hasDisV4) {
            var dNote = "已停用旧插件并安装 " + mName + "，停用的旧 v4 插件将在重启 QQ 后彻底卸载";
            showRestartBanner(dNote);
            if (!silent) showToast("warn", dNote, { durationMs: 5000 });
          } else if (needsApproval) {
            if (nr) showRestartBanner(rMsg);
            if (!silent) showToast("info", (wasInstalled ? "已更新 " : "已安装 ") + mName + " v" + installedVer + "，请确认权限后生效", { durationMs: 4500 });
          } else if (nr) {
            showRestartBanner(rMsg);
            if (!silent) showToast("warn", rMsg, { durationMs: 4500 });
          } else if (disC.length > 0) {
            if (!silent) showToast("ok", "已停用旧插件并安装 " + mName + " v" + installedVer, { durationMs: 4000 });
          } else {
            if (!silent) showToast("ok", wasInstalled ? ("已更新 " + mName + " 至 v" + installedVer + " 并热重载") : ("已安装 " + mName + " v" + installedVer + " 并立即生效"), { durationMs: 3500 });
          }
          notify();
          void refreshState().then(function () {
            if (!silent) {
              maybePromptApprovalAfterInstall({
                slug: installedId,
                name: (entry && entry.name) || installedId,
                version: installedVer,
                requiresApproval: needsApproval,
                permissionTier: res.permissionTier || entryTier,
                requiredPermissions: reqPerms,
                addedPermissions: res.addedPermissions,
              });
            }
          });
          if (!silent) void checkMarketUpdates(false);
        } else if (res && res.errorCode === "ERR_REPLACES_CONFLICT" && isA(res.conflicts) && res.conflicts.length > 0 && !(opts && opts.allowReplaceConflicts)) {
          if (conflictHandler) conflictHandler({ entry: entry, conflicts: res.conflicts, opts: opts });
          else if (!silent) showToast("danger", "安装失败: " + fmtErr(res));
        } else if (!silent) {
          showToast("danger", "安装失败: " + fmtErr(res));
        }
        return res;
      }).catch(function (err) {
        if (!silent) fail("安装失败", err);
        return { ok: false };
      });
    }

    function deletePlugin(slug, removeData) {
      var api = __root.y7nt && __root.y7nt.settings;
      if (!api || !isFn(api.deletePlugin)) return;
      var checked = Boolean(removeData);
      var callDelete = function () {
        var payload = { deleteData: checked, revokePermissions: checked };
        return Promise.resolve(api.deletePlugin(slug, payload)).catch(function (e) {
          if (e && e.name === "TypeError") return api.deletePlugin(slug, checked);
          throw e;
        });
      };
      callDelete().then(function (res) {
        if (res && res.ok) {
          var nr = needR(res);
          store.sInst.delete(slug);
          var idx = findPluginIndex(slug);
          if (nr) {
            addPr(slug, res.restartReason || "v4_compat");
            if (idx >= 0) store.plugins[idx].pendingDelete = true;
            var msg = "已标记删除 " + slug + "，重启 QQ 后生效";
            showRestartBanner(msg);
            showToast("warn", msg);
          } else {
            if (idx >= 0) store.plugins.splice(idx, 1);
            clrPr(slug);
            showToast("ok", "已删除 " + slug + " 并立即生效");
          }
          void refreshState();
        } else {
          showToast("danger", "删除失败: " + fmtErr(res));
        }
      }).catch(function (err) {
        fail("删除失败", err);
      });
    }

    function copyRouterToken(labelEl) {
      var api = __root.y7nt && __root.y7nt.settings;
      if (!api || !isFn(api.copyRouterToken)) return;
      Promise.resolve(api.copyRouterToken()).then(function (res) {
        var ok = Boolean(res && res.ok);
        showToast(ok ? "ok" : "danger", ok ? "已复制 Local Router Token" : ("复制失败: " + (res && res.error ? fmtErr(res) : "Router 未就绪")));
        if (labelEl) {
          labelEl.textContent = ok ? "已复制" : "复制失败";
          if (typeof setTimeout === "function") {
            setTimeout(function () { labelEl.textContent = "复制 Token"; }, 1800);
          }
        }
      }).catch(function (err) { fail("复制失败", err); });
    }

    function openPath(kind) {
      var api = __root.y7nt && __root.y7nt.settings;
      if (api && isFn(api.openPath)) {
        void api.openPath(kind);
      }
    }

    function copyDiagnostics() {
      var json = buildSanitizedDiagnostics(store);
      copyTextToClipboard(json).then(function (ok) {
        showToast(
          ok ? "ok" : "danger",
          ok ? "已复制诊断信息（已脱敏移除 Token 与账号）" : "复制诊断信息失败，请检查剪贴板权限",
        );
      });
    }

    function syncBanners(restartBanner, noticeBanner) {
      if (store.restartMsg) {
        restartBanner.text.textContent = store.restartMsg;
        cla(restartBanner.bar,"is-visible");
      } else {
        clr(restartBanner.bar,"is-visible");
      }
      if (noticeBanner && noticeBanner.bar && noticeBanner.bar.classList) {
        clr(noticeBanner.bar,"is-visible");
      }
    }

    return {
      store: store,
      subscribe: function (fn) { listeners.push(fn); },
      refreshState: refreshState,
      applyConfigPatch: applyConfigPatch,
      togglePlugin: togglePlugin,
      reloadPlugin: reloadPlugin,
      relaunchQQ: relaunchQQ,
      getPr: getPr,
      isPendingR: isPendingR,
      installFromFile: installFromFile,
      deletePlugin: deletePlugin,
      grantPermissions: grantPermissions,
      revokePermissions: revokePermissions,
      disableConflicts: disableConflicts,
      setPluginConfig: setPluginConfig,
      loadMarketList: loadMarketList,
      switchMirrorAndRetry: switchMirrorAndRetry,
      jumpToTab: jumpToTab,
      loadMarketSettings: loadMarketSettings,
      saveMarketSettings: saveMarketSettings,
      checkMarketUpdates: checkMarketUpdates,
      installFromMarket: installFromMarket,
      setApprovalHandler: function (fn) { approvalHandler = fn; },
      openApprovalModal: openApprovalModal,
      setConflictHandler: function (fn) { conflictHandler = fn; },
      setRelaunchHandler: function (fn) { relaunchHandler = fn; },
      openRelaunchModal: openRelaunchModal,
      copyRouterToken: copyRouterToken,
      copyDiagnostics: copyDiagnostics,
      showNotice: showNotice,
      showToast: showToast,
      openPath: openPath,
      syncBanners: syncBanners,
    };
  }

  function makeRestartBanner(ctrl) {
    var b = makeBanner("", WARNING_SVG);
    sa(b.bar, "data-banner", "restart");
    var rb = makeBtn(BT + "sm y7nt-btn-warn", REFRESH_SVG, "立即重启 QQ");
    sa(rb.btn, "data-relaunch-qq", "1");
    on(rb.btn, "click", function () { ctrl.openRelaunchModal(); });
    ap(b.bar, rb.btn);
    return b;
  }

  function makePolicyRow(policyList, ctrl, title, desc, key, buildPatch, restartHint, defaultVal) {
    var row = el("div", "y7nt-policy-row"), text = el("div", "y7nt-policy-text"), sw = el("setting-switch");
    ap(text, el("div", "y7nt-policy-title", title), el("div", "y7nt-policy-desc", desc));
    sa(sw, "data-config-key", key); tog(sw, Boolean(defaultVal));
    on(sw, "click", function () { var prev = ha(sw, ACT), next = !prev; tog(sw, next); ctrl.applyConfigPatch(buildPatch(next), sw, prev, restartHint); });
    ap(row, text, sw); ap(policyList, row);
    return sw;
  }

  function buildY7ntInfoPanel(view, ctrl) {
    view.textContent = "";
    var root = el("div", "y7nt-panel");

    // 1. Masthead Hero
    var hero = el("div", "y7nt-hero y7nt-masthead");
    var heroTop = el("div", "y7nt-hero-top");
    var heroLeft = el("div", "y7nt-hero-left");
    var logoBox = el("div", "y7nt-hero-logo");
    logoBox.innerHTML = Y7NT_LOGO_SVG;
    var heroText = el("div");
    ap(heroText, el("div", "y7nt-hero-title", "Y7NT 信息"), el("div", "y7nt-hero-sub", "Electron 40+ 宿主 · 零二进制补丁"));
    ap(heroLeft, logoBox, heroText);
    ap(heroTop, heroLeft);
    ap(hero, heroTop);

    var heroPills = el("div", "y7nt-pill-row");
    var versionPill = el("span", BG + "brand y7nt-badge-mono", "v" + Y7NT_VERSION);
    var securityPill = el("span", "y7nt-badge");
    sd(securityPill,"none");
    var kernelWarnPill = el("span", BG + "danger y7nt-badge-shield");
    sd(kernelWarnPill,"none");
    kernelWarnPill.innerHTML = WARNING_SVG;
    ap(kernelWarnPill, el("span", "", "内核权限已授权"));
    var wrapperPill = el("span", "y7nt-badge", "wrapper: ...");
    var milkyPill = el("span", "y7nt-badge", "OneBot v11: 推荐");
    ap(heroPills, versionPill, securityPill, kernelWarnPill, wrapperPill, milkyPill);
    ap(hero, heroPills);
    ap(root, hero);

    // 2. Persistent restart banner (transient messages use floating Toast)
    var restartBanner = makeRestartBanner(ctrl);
    ap(root, restartBanner.bar);

    // 3. Telemetry Ledger (2-column hairline grid)
    var telemetrySec = makeSection("遥测概览");
    var telemetryGrid = el("div", "y7nt-telemetry-grid");

    var lagCell = el("div", "y7nt-telemetry-cell");
    var lagLabel = el("div", "y7nt-perf-label");
    ap(lagLabel, el("span", "", "Event-Loop Lag"), el("span", "", "p50 / p95 / max"));
    var lagVal = el("div", "y7nt-perf-value", "暂无采样数据");
    ap(lagCell, lagLabel, lagVal);

    var preloadCell = el("div", "y7nt-telemetry-cell");
    ap(preloadCell, el("div", "y7nt-perf-label", "Preload Bundle Size"));
    var preloadVal = el("div", "y7nt-perf-value", "暂无采样数据");
    ap(preloadCell, preloadVal);

    var lazyCell = el("div", "y7nt-telemetry-cell");
    ap(lazyCell, el("div", "y7nt-perf-label", "Settings UI Lazy"));
    var lazyVal = el("div", "y7nt-perf-value", (__bootMeta && __bootMeta.settingsUiLazy) ? "已启用（按需加载）" : "内联模式");
    ap(lazyCell, lazyVal);

    var routerCell = el("div", "y7nt-telemetry-cell");
    ap(routerCell, el("div", "y7nt-perf-label", "Local Router"));
    var routerVal = el("div", "y7nt-perf-value", "未启动");
    var routerRow = el("div", "y7nt-router-row");
    var tokenMask = el("span", BG + "mono", "Token: 无");
    var copyToken = makeBtn(BT + "sm", COPY_SVG, "复制 Token");
    copyToken.btn.disabled = true;
    sa(copyToken.btn, "title", "当前处于安全模式，无本地 Router Token");
    on(copyToken.btn, "click", function () {
      ctrl.copyRouterToken(copyToken.label);
    });
    ap(routerRow, tokenMask, copyToken.btn);
    ap(routerCell, routerVal, routerRow);

    ap(telemetryGrid, lagCell, preloadCell, lazyCell, routerCell);
    ap(telemetrySec, telemetryGrid);
    ap(root, telemetrySec);

    // 4. Runtime Details Card
    var metaSec = makeSection("运行时详情");
    var metaCard = el("div", "y7nt-card");
    var metaList = el("div", "y7nt-meta-list");

    function makeMetaRow(label, valueNode) {
      var row = el("div", "y7nt-meta-row");
      ap(row, el("span", "y7nt-meta-key", label), valueNode);
      ap(metaList, row);
    }

    var verVal = el("span", "y7nt-kv-val", "Y7NT v" + Y7NT_VERSION);
    makeMetaRow("框架版本", verVal);

    var envVal = el("span", "y7nt-kv-val", "加载中...");
    makeMetaRow("运行时版本", envVal);

    var profileLink = el("setting-link", "y7nt-kv-val", "...");
    makeMetaRow("Profile 路径", profileLink);

    var milkyVal = el("span", "y7nt-kv-val", "OneBot v11 (y7nt-bot-onebot11) · Milky 可选兼容");
    makeMetaRow("推荐 Bot 协议", milkyVal);

    var vnextSumVal = el("span", "y7nt-kv-val", "0 个");
    makeMetaRow("vNext 插件", vnextSumVal);

    var grantSumVal = el("span", "y7nt-kv-val", "扩展 0 · 内核 0");
    makeMetaRow("权限授权统计", grantSumVal);

    var dailyUpdVal = el("span", "y7nt-kv-val", "已启用");
    makeMetaRow("每日更新检查", dailyUpdVal);

    ap(metaCard, metaList);
    ap(metaSec, metaCard);
    ap(root, metaSec);

    // 4b. Permissions Ledger Section
    var permSec = makeSection("权限管理");
    var permCard = el("div", "y7nt-card");
    var permList = el("div", "y7nt-meta-list");
    var permEmpty = el("div", "y7nt-empty", "当前没有已授予扩展或内核权限的插件（LLQQNT v4 第三方插件不受 Manifest vNext 权限沙箱限制）");
    ap(permCard, permList, permEmpty);
    ap(permSec, permCard);
    ap(root, permSec);

    // 5. Per-Plugin Latency Table
    var perfSec = makeSection("插件延迟排行");
    var perfCard = el("div", "y7nt-card");
    var perfTableWrap = el("div", "y7nt-perf-table-wrap");
    var perfTable = el("table", "y7nt-perf-table");
    var perfThead = el("thead");
    var perfHeadRow = el("tr");
    ap(perfHeadRow, el("th", "", "插件"), el("th", "num", "调用"), el("th", "num", "平均 ms"), el("th", "num", "峰值 ms"), el("th", "", "状态"));
    ap(perfThead, perfHeadRow);
    ap(perfTable, perfThead);
    var perfTbody = el("tbody");
    ap(perfTable, perfTbody);
    ap(perfTableWrap, perfTable);
    var perfEmpty = el("div", "y7nt-empty", "暂无采样数据");
    ap(perfCard, perfTableWrap, perfEmpty);
    ap(perfSec, perfCard);
    ap(root, perfSec);

    // 6. Security & Performance Policy
    var policySec = makeSection("性能与安全策略");
    var policyCard = el("div", "y7nt-card");
    var policyList = el("div", "y7nt-policy-list");

    var safeModeSw = makePolicyRow(policyList, ctrl,
      "安全模式（零内核触碰 / 零端口 / 最低风控面）",
      "关闭 wrapper.node 挂钩与本地 Bot HTTP 端口；切换后需重启 QQ 生效",
      "securityProfile",
      function (next) { return { securityProfile: next ? "safe" : "bot" }; },
      true,
      true,
    );
    var perfBoostSw = makePolicyRow(policyList, ctrl,
      "性能加速（轻量窗口跳过注入 / 分帧加载 / 后台节流）",
      "在托盘/浮窗/提示窗跳过重型脚本，并将渲染插件按每帧 4 个分片懒加载",
      "perfBoost",
      function (next) { return { perfBoost: Boolean(next) }; },
      true,
      true,
    );
    var autoThrottleSw = makePolicyRow(policyList, ctrl,
      "慢插件自动熔断保护（连续阻塞 >25ms 自动隔离）",
      "监控插件 IPC/Hook 阻塞时长，连续超过阈值时自动隔离避免主线程卡顿",
      "autoThrottleSlowPlugins",
      function (next) { return { autoThrottleSlowPlugins: Boolean(next) }; },
      false,
      true,
    );
    var cssBoostSw = makePolicyRow(policyList, ctrl,
      "本地渲染轻量 CSS 优化（contain / content-visibility）",
      "默认关闭；开启后仅向本地渲染层应用 CSS 布局隔离优化，不触碰任何协议",
      "rendererCssBoost",
      function (next) { return { rendererCssBoost: Boolean(next) }; },
      false,
      false,
    );

    ap(policyCard, policyList);
    ap(policySec, policyCard);
    ap(root, policySec);

    // 7. Quick Actions Bar
    var actionsStrip = el("div", "y7nt-actions-strip");
    var leftActions = el("div", "y7nt-btn-group");
    var openPlugins = makeBtn("y7nt-btn", FOLDER_SVG, "插件目录");
    var openData = makeBtn("y7nt-btn", FOLDER_SVG, "数据目录");
    var openLog = makeBtn("y7nt-btn", LOG_SVG, "启动日志");
    var exportDiag = makeBtn("y7nt-btn", COPY_SVG, "复制诊断信息");
    var goPlugins = makeBtn("y7nt-btn", PLUGINS_ICON_SVG, "插件管理");
    var goMarket = makeBtn("y7nt-btn", STORE_ICON_SVG, "插件商店");
    var refresh = makeBtn("y7nt-btn", REFRESH_SVG, "刷新");
    on(openPlugins.btn, "click", function () { ctrl.openPath("plugins"); });
    on(openData.btn, "click", function () { ctrl.openPath("data"); });
    on(openLog.btn, "click", function () { ctrl.openPath("bootLog"); });
    on(exportDiag.btn, "click", function () { ctrl.copyDiagnostics(); });
    on(goPlugins.btn, "click", function () { ctrl.jumpToTab("y7nt-plugins"); });
    on(goMarket.btn, "click", function () { ctrl.jumpToTab("y7nt-market"); });
    on(refresh.btn, "click", function () { void ctrl.refreshState(); });
    ap(leftActions, openPlugins.btn, openData.btn, openLog.btn, exportDiag.btn, goPlugins.btn, goMarket.btn);
    ap(actionsStrip, leftActions, refresh.btn);
    ap(root, actionsStrip);

    function renderPerf(perf) {
      perfTbody.textContent = "";
      if (!perf || typeof perf !== "object") {
        lagVal.textContent = "暂无采样数据";
        preloadVal.textContent = "暂无采样数据";
        lazyVal.textContent = (__bootMeta && __bootMeta.settingsUiLazy) ? "已启用（按需加载）" : "内联模式";
        sd(perfTableWrap,"none");
        sd(perfEmpty,"block");
        return;
      }

      var elLag = perf.eventLoopLag || perf.eventLoop || null;
      if (elLag && typeof elLag === "object") {
        var p50 = elLag.p50 !== undefined ? elLag.p50 : elLag.p50Ms;
        var p95 = elLag.p95 !== undefined ? elLag.p95 : elLag.p95Ms;
        var max = elLag.max !== undefined ? elLag.max : elLag.maxMs;
        lagVal.textContent = formatMs(p50) + " / " + formatMs(p95) + " / " + formatMs(max) + " ms";
      } else {
        lagVal.textContent = "暂无采样数据";
      }

      var bundleBytes =
        isNum(perf.preloadBundleBytes) ? perf.preloadBundleBytes
        : isNum(perf.preloadSizeBytes) ? perf.preloadSizeBytes
        : null;
      if (isNum(perf.preloadBundleKb) && Number.isFinite(perf.preloadBundleKb)) {
        preloadVal.textContent = perf.preloadBundleKb.toFixed(1) + " KB";
      } else if (bundleBytes !== null && Number.isFinite(bundleBytes)) {
        preloadVal.textContent = (bundleBytes / 1024).toFixed(1) + " KB";
      } else {
        preloadVal.textContent = "暂无采样数据";
      }

      var isLazy = perf.settingsUiLazy !== undefined
        ? Boolean(perf.settingsUiLazy)
        : Boolean(__bootMeta && __bootMeta.settingsUiLazy);
      lazyVal.textContent = isLazy ? "已启用（按需加载）" : "内联模式";

      var rawPlugins = extractPerfPlugins(perf);
      if (rawPlugins.length === 0) {
        sd(perfTableWrap,"none");
        sd(perfEmpty,"block");
        return;
      }

      sd(perfTableWrap,"block");
      sd(perfEmpty,"none");
      for (var i = 0; i < rawPlugins.length; i++) {
        var row = rawPlugins[i] || {};
        var tr = el("tr");
        ap(tr, el("td", "y7nt-kv-val", row.slug || row.name || "unknown"));
        var calls = isNum(row.calls) ? row.calls : (isNum(row.count) ? row.count : 0);
        ap(tr, el("td", "num", String(calls)));
        var avg = row.avgMs !== undefined ? row.avgMs : row.meanMs;
        var peak = row.maxMs !== undefined ? row.maxMs : row.peakMs;
        ap(tr, el("td", "num", formatMs(avg)), el("td", "num", formatMs(peak)));
        var statusTd = el("td");
        var isThrottled = Boolean(row.throttled || row.isolated);
        ap(statusTd, el(
          "span",
          "y7nt-badge " + (isThrottled ? "y7nt-badge-danger" : "y7nt-badge-ok"),
          isThrottled ? "已熔断" : (row.status || "正常"),
        ));
        ap(tr, statusTd);
        ap(perfTbody, tr);
      }
    }

    function sync() {
      ctrl.syncBanners(restartBanner);
      if (ctrl.store.errorMsg) {
        envVal.textContent = ctrl.store.errorMsg;
      }
      var state = ctrl.store.state;
      if (state) {
        var cfg = state.config && typeof state.config === "object" ? state.config : {};
        var yv = state.y7ntVersion || Y7NT_VERSION;
        versionPill.textContent = "v" + yv;
        verVal.textContent = "Y7NT v" + yv + (state.mode ? " (" + state.mode + ")" : "");
        var v = state.versions || {};
        envVal.textContent =
          ctrl.store.errorMsg ||
          ("Electron " + (v.electron || "?") +
          " · Chromium " + (v.chrome || "?") +
          " · Node " + (v.node || "?"));
        profileLink.textContent = state.profile || "";
        sa(profileLink, "data-value", "profile");

        var securityProfile = state.securityProfile !== undefined ? state.securityProfile : cfg.securityProfile;
        var isSafeMode = securityProfile === "safe";
        var permsObj = state.permissions && typeof state.permissions === "object" ? state.permissions : null;
        var kernelActive = Boolean(permsObj && permsObj.kernelGrantsActive);
        sd(kernelWarnPill,"none");
        if (kernelActive) {
          var kernelHooked = Boolean(state.wrapperHooked || state.sessionAttached);
          sd(securityPill,"inline-flex");
          securityPill.className = BG + "danger y7nt-badge-shield";
          securityPill.textContent = "";
          securityPill.innerHTML = WARNING_SVG;
          ap(securityPill, el("span", "", kernelHooked ? "内核模式 · 已授权插件" : "内核权限已授权 · 重启后生效"));
          if (isSafeMode) {
            sd(wrapperPill,"none");
            wrapperPill.textContent = "";
          } else {
            sd(wrapperPill,"inline-flex");
            wrapperPill.textContent = state.wrapperHooked ? "wrapper: 已挂钩" : "wrapper: 未挂钩";
            wrapperPill.className = "y7nt-badge " + (state.wrapperHooked ? "y7nt-badge-ok" : "y7nt-badge-warn");
          }
        } else if (isSafeMode) {
          sd(securityPill,"inline-flex");
          securityPill.className = BG + "ok y7nt-badge-shield";
          securityPill.textContent = "";
          securityPill.innerHTML = SHIELD_SVG;
          ap(securityPill, el("span", "", "安全模式 · 零内核触碰"));
          sd(wrapperPill,"none");
          wrapperPill.textContent = "";
        } else if (securityProfile === "bot") {
          sd(securityPill,"inline-flex");
          securityPill.className = BG + "brand y7nt-badge-shield";
          securityPill.textContent = "";
          securityPill.innerHTML = BOT_SVG;
          ap(securityPill, el("span", "", "内核/Bot 模式"));
          sd(wrapperPill,"inline-flex");
          wrapperPill.textContent = state.wrapperHooked ? "wrapper: 已挂钩" : "wrapper: 未挂钩";
          wrapperPill.className = "y7nt-badge " + (state.wrapperHooked ? "y7nt-badge-ok" : "y7nt-badge-warn");
        } else {
          sd(securityPill,"none");
          securityPill.textContent = "";
          sd(wrapperPill,"inline-flex");
          wrapperPill.textContent = state.wrapperHooked ? "wrapper: 已挂钩" : "wrapper: 未挂钩";
          wrapperPill.className = "y7nt-badge " + (state.wrapperHooked ? "y7nt-badge-ok" : "y7nt-badge-warn");
        }

        var mCount = isNum(state.milkyActionsCount) ? state.milkyActionsCount : 0;
        var mVer = state.milkyVersion || "1.3.0";
        if (state.milkyLoaded) {
          milkyPill.textContent = "";
          milkyPill.className = BG + "ok";
          ap(milkyPill, el("span", "y7nt-live-dot"), el("span", "", "OneBot v11 推荐 · Milky v" + mVer));
          milkyVal.textContent = "推荐 OneBot v11 (y7nt-bot-onebot11)；Milky 可选兼容已加载 (" + mCount + " actions)";
        } else if (isSafeMode) {
          milkyPill.textContent = "OneBot v11: 推荐";
          milkyPill.className = BG + "brand";
          milkyVal.textContent = "推荐 OneBot v11 (y7nt-bot-onebot11) · Milky 可选兼容（安全模式零端口）";
        } else {
          milkyPill.textContent = "OneBot v11: 推荐";
          milkyPill.className = "y7nt-badge";
          milkyVal.textContent = "推荐 OneBot v11 (y7nt-bot-onebot11) · Milky 可选兼容（未加载）";
        }

        // Render Permissions Ledger & compact summaries
        var grants = permsObj && isA(permsObj.grants) ? permsObj.grants : [];
        var tier1Count = 0;
        var tier2Count = 0;
        for (var gc = 0; gc < grants.length; gc++) {
          if (grants[gc] && grants[gc].tier === "kernel") tier2Count += 1;
          else if (grants[gc] && grants[gc].tier === "elevated") tier1Count += 1;
        }
        grantSumVal.textContent = "Tier 1 扩展 " + tier1Count + " · Tier 2 内核 " + tier2Count;
        var vnextNames = [];
        for (var vi = 0; vi < ctrl.store.plugins.length; vi++) {
          var vp = ctrl.store.plugins[vi];
          if (vp && vp.pluginFormat === "vnext") vnextNames.push(vp.name || vp.slug);
        }
        vnextSumVal.textContent = vnextNames.length > 0
          ? (vnextNames.length + " 个（" + vnextNames.slice(0, 4).join("、") + (vnextNames.length > 4 ? "…" : "") + "）")
          : "0 个";
        var ms = ctrl.store.mSet || {};
        var updCnt = isA(ctrl.store.mUpd) ? ctrl.store.mUpd.length : 0;
        dailyUpdVal.textContent = (ms.autoCheckUpdates !== false ? "已启用" : "已关闭")
          + (ctrl.store.mSync ? " · 上次 " + ctrl.store.mSync : "")
          + (updCnt > 0 ? " · 可更新 " + updCnt + " 项" : "");
        permList.textContent = "";
        if (grants.length === 0) {
          sd(permList,"none");
          sd(permEmpty,"block");
        } else {
          sd(permList,"flex");
          sd(permEmpty,"none");
          for (var gi = 0; gi < grants.length; gi++) {
            (function (g) {
              var gRow = el("div", "y7nt-ledger-row");
              var gMain = el("div", "y7nt-ledger-main");
              var gHead = el("div", "y7nt-pill-row");
              ap(gHead, el("strong", "", g.name || g.id), el("span", BG + "mono", "v" + (g.version || "0.0.0")), el("span", tierBadgeClass(g.tier), tierLabel(g.tier)));
              var gPerms = el("div", "y7nt-pill-row");
              var list = isA(g.granted) ? g.granted : [];
              for (var pi = 0; pi < list.length; pi++) {
                var pm = getPermMeta(list[pi]);
                ap(gPerms, el("span", "y7nt-chip-dep", pm.label + " (" + list[pi] + ")"));
              }
              ap(gMain, gHead, gPerms);
              var revBtn = makeBtn(BT + "sm y7nt-btn-danger-ghost", "", "撤销");
              on(revBtn.btn, "click", function () {
                void ctrl.revokePermissions(g.id);
              });
              ap(gRow, gMain, revBtn.btn);
              ap(permList, gRow);
            })(grants[gi]);
          }
        }

        var perfBoostVal = state.perfBoost !== undefined ? state.perfBoost : (cfg.perfBoost !== undefined ? cfg.perfBoost : true);
        var autoThrottleVal = state.autoThrottleSlowPlugins !== undefined ? state.autoThrottleSlowPlugins : (cfg.autoThrottleSlowPlugins !== undefined ? cfg.autoThrottleSlowPlugins : true);
        var cssBoostVal = state.rendererCssBoost !== undefined ? state.rendererCssBoost : (cfg.rendererCssBoost !== undefined ? cfg.rendererCssBoost : false);
        tog(safeModeSw,isSafeMode);
        tog(perfBoostSw,Boolean(perfBoostVal));
        tog(autoThrottleSw,Boolean(autoThrottleVal));
        tog(cssBoostSw,Boolean(cssBoostVal));

        var hasToken = Boolean(state.hasRouterToken);
        routerVal.textContent = state.routerUrl || (isSafeMode ? "安全模式（零端口）" : "未启动");
        tokenMask.textContent = hasToken ? "Token: ••••••••" : "Token: 无";
        copyToken.btn.disabled = !hasToken;
        sa(
          copyToken.btn,
          "title",
          hasToken
            ? "复制 Local Router Bearer Token"
            : (isSafeMode ? "当前处于安全模式，无本地 Router Token" : "Router 尚未启动，暂无可用 Token"),
        );
      }
      renderPerf(ctrl.store.perf);
    }

    ctrl.subscribe(sync);
    ap(view, root);
    if (!ctrl.store.mLd) void ctrl.loadMarketSettings();
    sync();
  }

  function buildY7ntPluginsPanel(view, ctrl) {
    view.textContent = "";
    var root = el("div", "y7nt-panel");

    var filterMode = "all";
    var searchQuery = "";
    var pendingDeletePlugin = null;
    var lastListSig = "";

    // 1. Header Bar with live stats + primary Install CTA (also drag-and-drop install zone)
    var header = el("div", "y7nt-plugins-header y7nt-dropzone");
    sa(header, "data-dropzone", "plugins");
    var headerMain = el("div", "y7nt-plugins-header-main");
    ap(headerMain, el("div", "y7nt-hero-title", "插件管理"));
    var statStrip = el("div", "y7nt-stat-strip");

    function makeStat(label, extraClass) {
      var wrap = el("span", "y7nt-stat" + (extraClass ? " " + extraClass : ""));
      ap(wrap, el("span", "", label + " "));
      var num = el("strong", "", "0");
      ap(wrap, num);
      ap(statStrip, wrap);
      return { wrap: wrap, num: num };
    }

    var statInstalled = makeStat("已安装", "");
    var statEnabled = makeStat("已启用", "y7nt-stat-ok");
    var statDisabled = makeStat("已禁用", "");
    var statPendingApproval = makeStat("待授权", "y7nt-stat-warn");
    sd(statPendingApproval.wrap,"none");
    var statPendingBtn = el("button", "y7nt-stat y7nt-stat-btn");
    statPendingBtn.type = "button";
    sa(statPendingBtn, "title", "点击筛选待重启插件");
    ap(statPendingBtn, el("span", "", "待重启 "));
    var statPendingNum = el("strong", "", "0");
    ap(statPendingBtn, statPendingNum);
    ap(statStrip, statPendingBtn);
    var statPending = { wrap: statPendingBtn, num: statPendingNum };
    var statRelaunchBtn = makeBtn(BT + "sm y7nt-btn-warn", REFRESH_SVG, "立即重启 QQ");
    sa(statRelaunchBtn.btn, "data-relaunch-qq", "summary");
    sd(statRelaunchBtn.btn, "none");
    on(statRelaunchBtn.btn, "click", function () { ctrl.openRelaunchModal(); });
    ap(statStrip, statRelaunchBtn.btn);
    ap(headerMain, statStrip);
    on(statPendingBtn, "click", function () {
      var names = [];
      for (var pi = 0; pi < ctrl.store.plugins.length; pi++) {
        var pl = ctrl.store.plugins[pi];
        if (ctrl.isPendingR(pl)) {
          names.push(pl.name || pl.slug);
        }
      }
      if (filterMode === "pending") {
        filterMode = "all";
      } else if (names.length > 0) {
        filterMode = "pending";
        ctrl.showToast("info", "待重启生效：" + names.join("、") + "，请重启 QQ");
      } else {
        ctrl.showToast("info", "当前无待重启插件");
      }
      tg(statPendingBtn, ACT, filterMode === "pending");
      syncFilterPills();
      renderList(true);
    });

    var headerCta = el("div", "y7nt-plugins-header-cta");
    var installBtnObj = makeBtn(BT + "primary", UPLOAD_SVG, "安装本地插件");
    var fileInput = el("input");
    fileInput.type = "file";
    fileInput.accept = ".zip,.json";
    sd(fileInput,"none");
    ap(headerCta, installBtnObj.btn, el("span", "y7nt-plugins-hint", "支持 .zip / manifest.json · 可拖拽至此"), fileInput);

    ap(header, headerMain, headerCta);
    ap(root, header);

    // 2. Persistent banners (transient messages use floating Toast)
    var restartBanner = makeRestartBanner(ctrl);
    var conflictBanner = el("div", "y7nt-banner");
    sa(conflictBanner, "data-banner", "conflicts");
    var conflictMain = el("div", "y7nt-banner-main");
    ap(conflictMain, svgSpan("", WARNING_SVG));
    var conflictText = el("span", "", "");
    ap(conflictMain, conflictText);
    var conflictBtn = makeBtn(BT + "sm", "", "一键停用旧插件");
    var activeConflictVnextIds = [];
    var disablingConflicts = false;
    on(conflictBtn.btn, "click", function () {
      if (disablingConflicts || activeConflictVnextIds.length === 0) return;
      disablingConflicts = true;
      conflictBtn.btn.disabled = true;
      var ids = activeConflictVnextIds.slice();
      Promise.all(ids.map(function (id) { return ctrl.disableConflicts(id, { silentToast: true }); })).then(function (results) {
        disablingConflicts = false;
        conflictBtn.btn.disabled = false;
        var okCount = 0;
        var failCount = 0;
        for (var i = 0; i < results.length; i++) {
          if (results[i] && results[i].ok) okCount += 1;
          else failCount += 1;
        }
        if (okCount > 0) {
          ctrl.showToast(failCount > 0 ? "warn" : "ok", "已停用 " + okCount + " 组冲突旧插件" + (failCount > 0 ? "（失败 " + failCount + " 组）" : "") + "，重启 QQ 后生效");
        } else {
          ctrl.showToast("danger", "停用冲突插件失败");
        }
        void ctrl.refreshState();
      });
    });
    ap(conflictBanner, conflictMain, conflictBtn.btn);
    ap(root, restartBanner.bar, conflictBanner);

    var expandedConfigs = new Set();
    var expandedPages = new Set();
    var reloadingIds = new Set();
    var lastPagesSig = "";

    // 3. Search & Segmented Filter Toolbar
    var toolbar = el("div", "y7nt-toolbar");
    var sbObj = makeSearchBox("搜索插件名称、slug 或描述...", "搜索插件", function (v) {
      searchQuery = v;
      renderList();
    });
    var searchBox = sbObj.box;
    var searchInput = sbObj.input;
    var searchClear = sbObj.clear;

    var filterBar = el("div", "y7nt-filter-bar");
    var filterDefs = [
      ["all", "全部"],
      ["enabled", "已启用"],
      ["disabled", "已禁用"],
      ["theme", "主题"],
      ["extension", "扩展"],
    ];
    var filterButtons = {};
    for (var fi = 0; fi < filterDefs.length; fi++) {
      (function (key, label) {
        var pill = el("button", "y7nt-filter-pill");
        pill.type = "button";
        sa(pill, "type", "button");
        sa(pill, "data-filter", key);
        sa(pill, "aria-pressed", key === filterMode ? "true" : "false");
        if (key === filterMode) cla(pill,ACT);
        ap(pill, el("span", "", label));
        var countEl = el("span", "y7nt-filter-count", "0");
        ap(pill, countEl);
        on(pill, "click", function () {
          filterMode = key;
          tg(statPendingBtn, ACT, false);
          syncFilterPills();
          renderList();
        });
        ap(filterBar, pill);
        filterButtons[key] = { pill: pill, count: countEl };
      })(filterDefs[fi][0], filterDefs[fi][1]);
    }

    ap(toolbar, searchBox, filterBar);
    ap(root, toolbar);

    // 4. Plugin Card List & vNext Settings Pages
    var listEl = el("div", "y7nt-plugin-list");
    var pagesSec = makeSection("扩展设置页");
    var pagesList = el("div", "y7nt-plugin-list");
    ap(pagesSec, pagesList);
    sd(pagesSec, "none");
    ap(root, listEl, pagesSec);

    // 5. Refined Delete Confirmation Modal (accessible checkbox + permission cleanup)
    var dmObj = makeModal("删除插件");
    var deleteModal = dmObj.modal;
    var modalBody = dmObj.body;
    ap(modalBody, el("div", "", "确定要标记删除以下插件？重启 QQ 后生效。"));
    var modalTarget = el("div", "y7nt-modal-target");
    var modalTargetName = el("strong", "", "");
    var modalTargetSep = el("span", "", " ");
    var modalTargetSlug = el("code", "", "");
    ap(modalTarget, modalTargetName, modalTargetSep, modalTargetSlug);
    var deleteDataRow = el("label", "y7nt-modal-row y7nt-modal-check");
    var deleteDataCb = el("input");
    deleteDataCb.type = "checkbox";
    sa(deleteDataCb, "type", "checkbox");
    sa(deleteDataCb, "data-delete-data", "1");
    on(deleteDataCb, "change", function () {
      tg(deleteDataRow, "is-armed", deleteDataCb.checked);
    });
    ap(deleteDataRow, deleteDataCb, el("span", "", "同时清理插件数据与已授权权限"));
    var modalActions = el("div", "y7nt-modal-actions");
    var cancelDel = makeBtn("y7nt-btn", "", "取消");
    var confirmDel = makeBtn(BT + "danger", "", "确认删除");
    ap(modalActions, cancelDel.btn, confirmDel.btn);
    ap(modalBody, modalTarget, deleteDataRow, modalActions);
    ap(root, deleteModal);

    // Wire events
    on(installBtnObj.btn, "click", function () {
      fileInput.click();
    });
    on(fileInput, "change", function () {
      var file = fileInput.files && fileInput.files[0];
      fileInput.value = "";
      ctrl.installFromFile(file);
    });

    // Drag-and-drop .zip / manifest.json install zone
    var setDragOver = function (active) {
      header.classList.toggle("is-dragover", Boolean(active));
    };
    on(header, "dragover", function (ev) {
      pd(ev);
      if (ev && ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
      setDragOver(true);
    });
    on(header, "dragleave", function () {
      setDragOver(false);
    });
    on(header, "drop", function (ev) {
      pd(ev);
      setDragOver(false);
      var files = ev && ev.dataTransfer && ev.dataTransfer.files;
      var file = files && files[0];
      if (!file) return;
      var fname = String(file.name || "").toLowerCase();
      if (fname && !fname.endsWith(".zip") && fname !== "manifest.json" && !fname.endsWith("/manifest.json") && !fname.endsWith("\\manifest.json")) {
        ctrl.showNotice("仅支持拖入 .zip 插件包或 manifest.json", "danger");
        return;
      }
      ctrl.installFromFile(file);
    });

    // Keyboard shortcuts: '/' focuses search in 插件管理; 'Esc' closes modal or clears search
    if (typeof document !== "undefined" && isFn(document.addEventListener)) {
      if (__root.__y7ntPluginsKeyHandler && isFn(document.removeEventListener)) {
        off(document,"keydown", __root.__y7ntPluginsKeyHandler);
      }
      var onPluginsKeyDown = function (ev) {
        if (!ev) return;
        if (mountedTabs.activeSlug !== "y7nt-plugins") return;
        if (ev.key === "Escape") {
          if (deleteModal.hasAttribute(ACT)) {
            pendingDeletePlugin = null;
            tog(deleteModal,false);
            return;
          }
          var focused = (typeof document !== "undefined" && document.activeElement) || ev.target;
          if (focused === searchInput) {
            if (searchInput.value) {
              searchInput.value = "";
              searchQuery = "";
              clr(searchClear,"is-visible");
              renderList();
            } else if (isFn(searchInput.blur)) {
              searchInput.blur();
            }
          }
          return;
        }
        if (ev.key === "/" && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
          var tgt = ev.target || (typeof document !== "undefined" ? document.activeElement : null);
          var tag = tgt && tgt.tagName ? String(tgt.tagName).toUpperCase() : "";
          if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (tgt && tgt.isContentEditable)) {
            return;
          }
          if (isFn(ev.preventDefault)) ev.preventDefault();
          if (isFn(searchInput.focus)) searchInput.focus();
        }
      };
      __root.__y7ntPluginsKeyHandler = onPluginsKeyDown;
      on(document, "keydown", onPluginsKeyDown);
    }

    on(cancelDel.btn, "click", function () {
      pendingDeletePlugin = null;
      tog(deleteModal,false);
    });
    on(confirmDel.btn, "click", function () {
      if (!pendingDeletePlugin) return;
      var targetSlug = pendingDeletePlugin.slug;
      var removeData = Boolean(deleteDataCb.checked);
      pendingDeletePlugin = null;
      tog(deleteModal,false);
      clr(deleteDataRow,"is-armed");
      ctrl.deletePlugin(targetSlug, removeData);
    });

    function syncFilterPills() {
      for (var i = 0; i < filterDefs.length; i++) {
        var key = filterDefs[i][0];
        var active = key === filterMode;
        var entry = filterButtons[key];
        entry.pill.classList.toggle(ACT, active);
        sa(entry.pill, "aria-pressed", active ? "true" : "false");
      }
    }

    function isThemePlugin(p) {
      return p.category === "theme" || p.type === "theme";
    }

    function isExtensionPlugin(p) {
      if (isThemePlugin(p)) return false;
      if (p.type === "extension" || p.pluginFormat === "vnext") return true;
      return !p.type && !p.replacedByShim;
    }

    function isNeedsApproval(p) {
      return Boolean(p && (p.permissionStatus === "pending-approval" || p.permissionStatus === "pending-reapproval"));
    }

    function computeCounts(plugins) {
      var counts = {
        all: plugins.length,
        enabled: 0,
        disabled: 0,
        pendingApproval: 0,
        theme: 0,
        extension: 0,
        pending: 0,
      };
      var pendingSet = new Set();
      ctrl.store.prReasons.forEach(function (_r, slug) {
        pendingSet.add(slug);
      });
      for (var i = 0; i < plugins.length; i++) {
        var p = plugins[i];
        if (!p) continue;
        if (p.pendingDelete || p.pendingRestart) pendingSet.add(p.slug);
        if (p.pendingDelete) {
          // counted in pendingSet only
        } else if (p.disabled) counts.disabled += 1;
        else if (isNeedsApproval(p)) counts.pendingApproval += 1;
        else counts.enabled += 1;
        if (isThemePlugin(p)) counts.theme += 1;
        else if (isExtensionPlugin(p)) counts.extension += 1;
      }
      counts.pending = pendingSet.size;
      return counts;
    }

    function matchesPlugin(p, key, q) {
      if (key === "pending" && !ctrl.isPendingR(p)) return false;
      if (key === "enabled" && (p.disabled || p.pendingDelete || isNeedsApproval(p))) return false;
      if (key === "disabled" && (!p.disabled || p.pendingDelete)) return false;
      if (key === "theme" && !isThemePlugin(p)) return false;
      if (key === "extension" && !isExtensionPlugin(p)) return false;
      if (q) {
        var hay = (
          String(p.name || "") + " " +
          String(p.slug || "") + " " +
          String(p.description || "")
        ).toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    }

    function buildLatencyMap() {
      var map = {};
      var arr = extractPerfPlugins(ctrl.store.perf);
      for (var i = 0; i < arr.length; i++) {
        var rec = arr[i];
        if (rec && rec.slug) map[rec.slug] = rec;
      }
      return map;
    }

    function computeListSignature(plugins, latMap, q) {
      var parts = [filterMode, q];
      ctrl.store.prReasons.forEach(function (rs, slug) {
        parts.push("pr:" + slug + ":" + rs.join(","));
      });
      reloadingIds.forEach(function (slug) {
        parts.push("rl:" + slug);
      });
      for (var i = 0; i < plugins.length; i++) {
        var p = plugins[i];
        if (!p) continue;
        var lat = latMap[p.slug];
        parts.push(
          p.slug + "|" + (p.name || "") + "|" + (p.version || "") + "|" + (p.type || "") + "|" + (p.category || "") + "|" +
          (p.pluginFormat || "") + "|" + (p.permissionTier || "") + "|" + (p.permissionStatus || "") + "|" +
          (p.description || "") + "|" + (p.disabled ? 1 : 0) + "|" + (p.pendingDelete ? 1 : 0) + "|" + (p.pendingRestart ? 1 : 0) + "|" +
          (p.incompatible ? 1 : 0) + "|" + (p.replacedByShim ? 1 : 0) + "|" + (p.virtual ? 1 : 0) + "|" +
          (expandedConfigs.has(p.slug) ? 1 : 0) + "|" + (p.configValues ? JSON.stringify(p.configValues) : "") + "|" +
          (p.error || "") + "|" +
          (isA(p.missingPermissions) ? p.missingPermissions.join(",") : "") + "|" +
          (isA(p.addedPermissions) ? p.addedPermissions.join(",") : "") + "|" +
          (isA(p.replaces) ? p.replaces.join(",") : "") + "|" +
          (isA(p.conflicts) ? p.conflicts.join(",") : "") + "|" +
          formatAuthorsText(p.authors) + "|" + normalizeSafeHttpUrl(p.repository) + "|" +
          (isA(p.dependencies) ? p.dependencies.join(",") : "") + "|" + (p.thumb || "") + "|" +
          (lat ? (lat.calls || lat.count || 0) + ":" + (lat.avgMs ?? lat.meanMs ?? "") + ":" + (lat.slowCalls || 0) + ":" + (lat.throttled || lat.isolated ? 1 : 0) : ""),
        );
      }
      return parts.join("\\x1f");
    }

    function renderList(force) {
      var plugins = ctrl.store.plugins;
      var counts = computeCounts(plugins);
      statInstalled.num.textContent = String(counts.all);
      statEnabled.num.textContent = String(counts.enabled);
      statDisabled.num.textContent = String(counts.disabled);
      statDisabled.wrap.classList.toggle("y7nt-stat-warn", counts.disabled > 0);
      statPendingApproval.num.textContent = String(counts.pendingApproval);
      statPendingApproval.wrap.style.display = counts.pendingApproval > 0 ? "" : "none";
      statPending.num.textContent = String(counts.pending);
      statPending.wrap.classList.toggle("y7nt-stat-warn", counts.pending > 0);
      sd(statRelaunchBtn.btn, counts.pending > 0 ? "inline-flex" : "none");

      for (var fi = 0; fi < filterDefs.length; fi++) {
        var fk = filterDefs[fi][0];
        filterButtons[fk].count.textContent = String(counts[fk]);
      }

      var q = searchQuery.trim().toLowerCase();
      var latMap = buildLatencyMap();
      var sig = computeListSignature(plugins, latMap, q);
      if (!force && sig === lastListSig) return;
      var activeEl = typeof document !== "undefined" ? document.activeElement : null;
      if (!force && activeEl && isFn(activeEl.getAttribute) && activeEl.getAttribute("data-cfg-key")) {
        var apNode = activeEl.parentNode;
        while (apNode && apNode !== listEl) {
          if (isFn(apNode.getAttribute) && apNode.getAttribute("data-config-for")) return;
          apNode = apNode.parentNode;
        }
      }
      lastListSig = sig;

      listEl.textContent = "";
      var matched = [];
      for (var i = 0; i < plugins.length; i++) {
        if (matchesPlugin(plugins[i], filterMode, q)) {
          matched.push(plugins[i]);
        }
      }

      if (plugins.length === 0) {
        var emptyBox = el("div", "y7nt-empty-state");
        ap(emptyBox, svgSpan("", EMPTY_SVG), el("div", "y7nt-empty-title", "尚未安装任何插件"), el("div", "y7nt-empty-desc", "点击“安装本地插件”导入 .zip 压缩包或 manifest.json，或打开插件目录手动放置。"));
        var emptyActs = el("div", "y7nt-empty-actions");
        var emptyInstall = makeBtn(BT + "primary y7nt-btn-sm", UPLOAD_SVG, "安装本地插件");
        var emptyOpenDir = makeBtn(BT + "sm", FOLDER_SVG, "插件目录");
        on(emptyInstall.btn, "click", function () { fileInput.click(); });
        on(emptyOpenDir.btn, "click", function () { ctrl.openPath("plugins"); });
        ap(emptyActs, emptyInstall.btn, emptyOpenDir.btn);
        ap(emptyBox, emptyActs);
        ap(listEl, emptyBox);
        return;
      }

      if (matched.length === 0) {
        var noMatch = el("div", "y7nt-empty-state");
        ap(noMatch, svgSpan("", EMPTY_SVG), el("div", "y7nt-empty-title", "未找到匹配的插件"), el("div", "y7nt-empty-desc", "尝试调整筛选条件或清空搜索关键词。"));
        var nmActs = el("div", "y7nt-empty-actions");
        var clearFilterBtn = makeBtn(BT + "sm", "", "清除筛选");
        on(clearFilterBtn.btn, "click", function () {
          filterMode = "all";
          searchQuery = "";
          searchInput.value = "";
          clr(searchClear,"is-visible");
          syncFilterPills();
          renderList();
        });
        ap(nmActs, clearFilterBtn.btn);
        ap(noMatch, nmActs);
        ap(listEl, noMatch);
        return;
      }

      for (var mi = 0; mi < matched.length; mi++) {
        (function (p) {
          var cfgFields = p.pluginFormat === "vnext" ? normalizeConfigSchema(p.configSchema) : [];
          var hasCfg = cfgFields.length > 0;
          var card = el("div", "y7nt-plugin-card" + (hasCfg ? " y7nt-plugin-card-col" : ""));
          sa(card, "data-slug", p.slug);
          if (p.disabled) cla(card,"y7nt-plugin-disabled");
          if (p.pendingDelete) cla(card,"y7nt-plugin-deleted");
          if (p.incompatible) cla(card,"y7nt-plugin-incompatible");
          var cardTop = hasCfg ? el("div", "y7nt-plugin-card-top") : card;

          var tile = el("div", "y7nt-plugin-tile " + hashTileClass(p.slug, p.replacedByShim));
          var thumbSrc = normalizeThumbUrl(p.thumb);
          if (thumbSrc && !p.replacedByShim) {
            var thumbImg = el("img");
            sa(thumbImg, "src", thumbSrc);
            sa(thumbImg, "alt", "");
            on(thumbImg, "error", function () {
              tile.textContent = getMonogram(p.name, p.slug);
            });
            ap(tile, thumbImg);
          } else if (p.replacedByShim) {
            tile.innerHTML = SHIELD_SVG;
          } else {
            tile.textContent = getMonogram(p.name, p.slug);
          }

          var main = el("div", "y7nt-plugin-main");
          var head = el("div", "y7nt-plugin-head");
          ap(head, el("span", "y7nt-plugin-name", p.name || p.slug), el("span", BG + "mono", "v" + (p.version || "0.0.0")));
          if (p.pluginFormat === "vnext") {
            ap(head, el("span", BG + "brand", "vNext"));
          } else if (p.pluginFormat === "v4") {
            ap(head, el("span", "y7nt-badge", "LLQQNT v4"));
          }
          if (p.type) ap(head, el("span", "y7nt-badge", p.type));
          var needsApproval = isNeedsApproval(p);
          if (p.permissionStatus === "pending-reapproval") {
            ap(head, el("span", BG + "danger", "需重审"));
          } else if (p.permissionStatus === "pending-approval") {
            ap(head, el("span", BG + "warn", "待授权"));
          }
          if (p.permissionTier === "kernel") {
            ap(head, el("span", BG + "danger", "内核权限"));
          } else if (p.permissionTier === "elevated") {
            ap(head, el("span", BG + "warn", "扩展权限"));
          }
          if (p.replacedByShim) {
            ap(head, el("span", BG + "brand", "Y7NT Clean-Room 替代"));
          } else if (p.incompatible) {
            ap(head, el("span", BG + "danger", "不兼容"));
          } else if (p.pendingDelete) {
            ap(head, el("span", BG + "danger", "待删除"));
          } else if (p.disabled) {
            ap(head, el("span", BG + "warn", "已禁用"));
          } else if (!needsApproval) {
            ap(head, el("span", BG + "ok", "已启用"));
          }
          var prCodes = ctrl.getPr(p.slug, p);
          if (!p.pendingDelete && (p.pendingRestart || prCodes.length > 0)) {
            if (prCodes.length === 0) {
              var fbPr = el("span", BG + "warn", "待重启");
              sa(fbPr, "title", "变更将在重启 QQ 后生效");
              ap(head, fbPr);
            } else {
              for (var pri = 0; pri < prCodes.length; pri++) {
                var pMeta = PR_INFO[prCodes[pri]] || ["待重启", "变更将在重启 QQ 后生效"];
                var prEl = el("span", BG + "warn", pMeta[0]);
                sa(prEl, "title", pMeta[1]);
                ap(head, prEl);
              }
            }
          }
          if (isA(p.replaces) && p.replaces.length > 0) {
            var repTxt = "替代: " + p.replaces.join(",");
            var repEl = el("span", BG + "brand y7nt-badge-t", repTxt);
            sa(repEl, "title", repTxt);
            ap(head, repEl);
          }
          if (isA(p.conflicts) && p.conflicts.length > 0) {
            var cflTxt = "冲突: " + p.conflicts.join(",");
            var cflEl = el("span", BG + "danger y7nt-badge-t", cflTxt);
            sa(cflEl, "title", cflTxt);
            ap(head, cflEl);
          }
          var lat = latMap[p.slug];
          if (lat) {
            var avg = lat.avgMs !== undefined ? lat.avgMs : lat.meanMs;
            var throttled = Boolean(lat.throttled || lat.isolated);
            var slowCalls = isNum(lat.slowCalls) ? lat.slowCalls : 0;
            ap(head, el(
              "span",
              "y7nt-badge y7nt-chip-latency " + (throttled ? "y7nt-badge-danger" : ""),
              formatMs(avg) + " ms",
            ));
            if (!throttled && slowCalls > 0) {
              var slowBadge = el(
                "span",
                BG + "warn y7nt-chip-slow",
                "慢调用 " + slowCalls + "/5",
              );
              sa(slowBadge, "title", "已触发 " + slowCalls + " 次慢调用警告，连续 5 次将自动熔断");
              ap(head, slowBadge);
            }
          }
          ap(main, head);
          if (p.description) {
            ap(main, el("div", "y7nt-plugin-desc", p.description));
          }
          var metaLine = el("div", "y7nt-plugin-meta");
          ap(metaLine, el("span", "", "slug: " + p.slug));
          var authorsStr = formatAuthorsText(p.authors);
          if (authorsStr) {
            ap(metaLine, el("span", "", "· 作者: " + authorsStr));
          }
          var repoUrl = normalizeSafeHttpUrl(p.repository);
          if (repoUrl) {
            var repoLink = el("a", "y7nt-repo-link", "仓库");
            sa(repoLink, "href", repoUrl);
            sa(repoLink, "target", "_blank");
            sa(repoLink, "rel", "noopener noreferrer");
            sa(repoLink, "title", repoUrl);
            on(repoLink, "click", function (ev) {
              pd(ev);
              var ll = __root.LiteLoader;
              if (ll && ll.api && isFn(ll.api.openExternal)) {
                ll.api.openExternal(repoUrl);
              }
            });
            ap(metaLine, el("span", "", "·"), repoLink);
          }
          ap(main, metaLine);
          if (isA(p.dependencies) && p.dependencies.length > 0) {
            var depsRow = el("div", "y7nt-plugin-deps");
            ap(depsRow, el("span", "y7nt-meta-key", "依赖:"));
            for (var di = 0; di < p.dependencies.length; di++) {
              if (typeof p.dependencies[di] === "string" && p.dependencies[di].trim()) {
                ap(depsRow, el("span", "y7nt-chip-dep", p.dependencies[di].trim()));
              }
            }
            ap(main, depsRow);
          }

          var actions = el("div", "y7nt-plugin-actions");
          if (needsApproval) {
            var approveBtn = makeBtn(BT + "sm y7nt-btn-primary", "", p.permissionStatus === "pending-reapproval" ? "重新授权" : "授权并启用");
            on(approveBtn.btn, "click", function () {
              ctrl.openApprovalModal({
                id: p.slug,
                name: p.name || p.slug,
                version: p.version || "0.0.0",
                tier: p.permissionTier || "elevated",
                permissions: (isA(p.requestedPermissions) && p.requestedPermissions.length > 0) ? p.requestedPermissions : (p.missingPermissions || []),
                added: p.addedPermissions || [],
              });
            });
            ap(actions, approveBtn.btn);
          }
          if (!p.virtual && !p.pendingDelete && !p.disabled && !needsApproval && (p.pluginFormat === "vnext" || p.pluginFormat === "v4")) {
            var isV4 = p.pluginFormat === "v4";
            var isRl = reloadingIds.has(p.slug);
            var rlBtn = makeBtn(BT + "sm", REFRESH_SVG, isRl ? "重载中..." : "热重载");
            sa(rlBtn.btn, "data-reload-plugin", p.slug);
            if (isV4) {
              rlBtn.btn.disabled = true;
              sa(rlBtn.btn, "title", "LLQQNT v4 插件需重启 QQ");
            } else if (isRl) {
              rlBtn.btn.disabled = true;
            } else {
              on(rlBtn.btn, "click", function () {
                if (reloadingIds.has(p.slug)) return;
                reloadingIds.add(p.slug);
                renderList(true);
                void ctrl.reloadPlugin(p).then(function () {
                  reloadingIds.delete(p.slug);
                  renderList(true);
                });
              });
            }
            ap(actions, rlBtn.btn);
          }
          if (hasCfg) {
            var cfgToggle = makeBtn(BT + "sm", "", expandedConfigs.has(p.slug) ? "收起配置" : "配置");
            on(cfgToggle.btn, "click", function () {
              if (expandedConfigs.has(p.slug)) expandedConfigs.delete(p.slug);
              else expandedConfigs.add(p.slug);
              renderList(true);
            });
            ap(actions, cfgToggle.btn);
          }
          var sw = el("setting-switch");
          var enabled = !p.disabled;
          tog(sw,enabled);
          if (p.replacedByShim && p.virtual) {
            safeToggleAttr(sw, "is-disabled", true);
          } else {
            on(sw, "click", function () {
              if (sw.hasAttribute("is-disabled")) return;
              var nextEnabled = !sw.hasAttribute(ACT);
              ctrl.togglePlugin(p, nextEnabled);
            });
          }
          ap(actions, sw);

          if (!p.virtual) {
            var del = makeBtn(BT + "sm y7nt-btn-danger-ghost", TRASH_SVG, "删除");
            on(del.btn, "click", function () {
              pendingDeletePlugin = p;
              modalTargetName.textContent = p.name || p.slug;
              modalTargetSlug.textContent = p.slug;
              deleteDataCb.checked = false;
              clr(deleteDataRow,"is-armed");
              syncThemeTokens(deleteModal);
              tog(deleteModal,true);
            });
            ap(actions, del.btn);
          }

          ap(cardTop, tile, main, actions);
          if (hasCfg) {
            ap(card, cardTop);
            if (expandedConfigs.has(p.slug)) {
              var cfgWrap = el("div", "y7nt-cfg-wrap");
              sa(cfgWrap, "data-config-for", p.slug);
              renderConfigFields(cfgWrap, cfgFields, p.configValues, p.slug, ctrl);
              ap(card, cfgWrap);
            }
          }
          ap(listEl, card);
        })(matched[mi]);
      }
    }

    function renderSettingsPages(force) {
      var st = ctrl.store.state;
      var pages = st && isA(st.settingsPages) ? st.settingsPages : [];
      var byId = {};
      for (var ip = 0; ip < ctrl.store.plugins.length; ip++) {
        var pl = ctrl.store.plugins[ip];
        if (pl && pl.slug) byId[pl.slug] = pl;
      }
      var pSigParts = [];
      for (var si = 0; si < pages.length; si++) {
        var spg = pages[si];
        if (!spg || !spg.id) continue;
        var spid = spg.pluginId || spg.id;
        var spl = byId[spid];
        pSigParts.push(spg.id + "|" + spid + "|" + (expandedPages.has(spg.id) ? 1 : 0) + "|" + (spl && spl.configValues ? JSON.stringify(spl.configValues) : ""));
      }
      var pSig = pSigParts.join("\\x1f");
      if (!force && pSig === lastPagesSig) return;
      var actEl = typeof document !== "undefined" ? document.activeElement : null;
      if (!force && actEl && isFn(actEl.getAttribute) && actEl.getAttribute("data-cfg-key")) {
        var apNode = actEl.parentNode;
        while (apNode && apNode !== pagesList) {
          if (isFn(apNode.getAttribute) && apNode.getAttribute("data-settings-page")) return;
          apNode = apNode.parentNode;
        }
      }
      var savedScroll = mountedTabs.settingView && isNum(mountedTabs.settingView.scrollTop) ? mountedTabs.settingView.scrollTop : 0;
      lastPagesSig = pSig;
      pagesList.textContent = "";
      if (pages.length === 0) {
        sd(pagesSec, "none");
        return;
      }
      sd(pagesSec, "flex");
      for (var i = 0; i < pages.length; i++) {
        (function (pg) {
          if (!pg || !pg.id) return;
          var pid = pg.pluginId || pg.id;
          var card = el("div", "y7nt-card");
          sa(card, "data-settings-page", pg.id);
          var isOpen = expandedPages.has(pg.id);
          var headBtn = el("button", "y7nt-page-head");
          headBtn.type = "button";
          sa(headBtn, "aria-expanded", isOpen ? "true" : "false");
          var hLeft = el("div", "y7nt-pill-row");
          var iconUrl = normalizeThumbUrl(pg.icon);
          if (iconUrl) {
            var pImg = el("img");
            sa(pImg, "src", iconUrl);
            sa(pImg, "alt", "");
            pImg.style.width = "16px";
            pImg.style.height = "16px";
            ap(hLeft, pImg);
          } else if (isStr(pg.icon) && pg.icon.trim() && pg.icon.indexOf("<") < 0 && pg.icon.indexOf(">") < 0) {
            ap(hLeft, el("span", "y7nt-chip-dep", pg.icon.trim().slice(0, 6)));
          }
          ap(hLeft, el("span", "", pg.title || pg.id), el("span", BG + "mono", pid));
          ap(headBtn, hLeft, el("span", "y7nt-meta-key", isOpen ? "收起" : "展开"));
          on(headBtn, "click", function () {
            if (expandedPages.has(pg.id)) expandedPages.delete(pg.id);
            else expandedPages.add(pg.id);
            renderSettingsPages(true);
          });
          ap(card, headBtn);
          if (isOpen) {
            var body = el("div", "y7nt-cfg-wrap");
            var fields = isA(pg.fields) ? pg.fields : [];
            if (fields.length > 0) {
              var matchPl = byId[pid];
              renderConfigFields(body, fields, matchPl && matchPl.configValues, pid, ctrl);
            }
            var safeUrl = normalizeSafeHttpUrl(pg.pageUrl);
            if (safeUrl) {
              var lnk = el("a", "y7nt-repo-link", "打开扩展页面");
              sa(lnk, "href", safeUrl);
              sa(lnk, "target", "_blank");
              sa(lnk, "rel", "noopener noreferrer");
              on(lnk, "click", function (ev) {
                pd(ev);
                openExt(safeUrl);
              });
              ap(body, lnk);
            }
            ap(card, body);
          }
          ap(pagesList, card);
        })(pages[i]);
      }
      if (mountedTabs.settingView && isNum(mountedTabs.settingView.scrollTop)) mountedTabs.settingView.scrollTop = savedScroll;
    }

    function sync() {
      ctrl.syncBanners(restartBanner);
      var st = ctrl.store.state;
      var conflicts = st && isA(st.conflicts) ? st.conflicts : [];
      if (conflicts.length > 0) {
        var grp = {};
        var order = [];
        for (var ci = 0; ci < conflicts.length; ci++) {
          var c = conflicts[ci];
          if (!c || !c.vnextId) continue;
          if (!grp[c.vnextId]) { grp[c.vnextId] = { n: c.vnextName || c.vnextId, t: [] }; order.push(c.vnextId); }
          var tn = c.replacesName || c.replacesSlug;
          if (tn && grp[c.vnextId].t.indexOf(tn) < 0) grp[c.vnextId].t.push(tn);
        }
        activeConflictVnextIds = order;
        conflictText.textContent = "检测到替代冲突：" + order.map(function (id) { return grp[id].n + " ↔ " + grp[id].t.join("、"); }).join("；") + " 同时启用";
        cla(conflictBanner,"is-visible");
      } else {
        activeConflictVnextIds = [];
        clr(conflictBanner,"is-visible");
      }
      syncFilterPills();
      renderList();
      renderSettingsPages();
    }

    ctrl.subscribe(sync);
    ap(view, root);
    if (!ctrl.store.mLd) void ctrl.loadMarketSettings();
    sync();
  }

  function createRelaunchModal(hostRoot, ctrl) {
    var mo = makeModal("重启 QQ", "relaunch");
    var zdWarn = el("div", "y7nt-modal-target", "检测到 --zero-disk 实验模式，重启后临时态将丢失。");
    sd(zdWarn, "none");
    var acts = el("div", "y7nt-modal-actions");
    var cBtn = makeBtn("y7nt-btn", "", "取消");
    var okBtn = makeBtn(BT + "warn", REFRESH_SVG, "立即重启 QQ");
    sa(okBtn.btn, "data-relaunch-confirm", "1");
    ap(acts, cBtn.btn, okBtn.btn);
    ap(mo.body, el("div", "", "确认立即重启 QQ 以使待重启变更生效？"), zdWarn, acts);
    ap(hostRoot, mo.modal);
    var close = function () { tog(mo.modal, false); };
    on(mo.modal, "click", function (ev) { if (ev && ev.target === mo.modal) close(); });
    on(cBtn.btn, "click", close);
    on(okBtn.btn, "click", function () { close(); void ctrl.relaunchQQ(); });
    ctrl.setRelaunchHandler(function () {
      var st = ctrl.store.state;
      var zd = Boolean(st && (st.zeroDisk || st.launchMode === "zero-disk" || (st.config && st.config.zeroDisk)));
      sd(zdWarn, zd ? "block" : "none");
      syncThemeTokens(mo.modal);
      tog(mo.modal, true);
    });
  }

  function createPermissionModal(hostRoot, ctrl) {
    var modal = el("setting-modal");
    sa(modal, "data-title", "权限授权确认");
    sa(modal, "data-modal", "permissions");
    var body = el("div", "y7nt-modal-body");
    var target = el("div", "y7nt-modal-target");
    var tName = el("strong", "", "");
    var tMeta = el("span", "", "");
    var tTier = el("span", "y7nt-badge", "");
    ap(target, tName, el("span", "", " "), tMeta, el("span", "", " "), tTier);

    var permList = el("div", "y7nt-perm-list");
    var kernelLabel = el("label", "y7nt-perm-check");
    var kernelBox = el("input");
    kernelBox.type = "checkbox";
    sa(kernelBox, "data-confirm-kernel", "1");
    ap(kernelLabel, kernelBox, el("span", "", "我已知晓内核权限风险（允许访问底层 wrapper.node / Bot 服务），同意为此插件授予内核权限。"));

    var actions = el("div", "y7nt-modal-actions");
    var cancelBtn = makeBtn("y7nt-btn", "", "取消");
    var confirmBtn = makeBtn(BT + "primary", "", "同意授权");
    sa(confirmBtn.btn, "data-perm-confirm", "1");
    ap(actions, cancelBtn.btn, confirmBtn.btn);

    ap(body, target, permList, kernelLabel, actions);
    ap(modal, body);
    ap(hostRoot, modal);

    var activeReq = null;
    function close() {
      activeReq = null;
      tog(modal,false);
    }
    on(modal, "click", function (ev) { if (ev && ev.target === modal) close(); });
    on(modal, "close", function () { activeReq = null; });
    if (typeof MutationObserver === "function") {
      try {
        var permObs = new MutationObserver(function () { if (!modal.hasAttribute(ACT)) activeReq = null; });
        permObs.observe(modal, { attributes: true, attributeFilter: [ACT] });
        modal._y7ntCloseObs = permObs;
      } catch (_mo) {}
    }
    on(kernelBox, "change", function () {
      if (activeReq && activeReq.tier === "kernel") {
        confirmBtn.btn.disabled = !kernelBox.checked;
      }
    });
    on(cancelBtn.btn, "click", close);
    on(confirmBtn.btn, "click", function () {
      if (!activeReq) return;
      if (activeReq.tier === "kernel" && !kernelBox.checked) return;
      var req = activeReq;
      close();
      void ctrl.grantPermissions(req.id, req.permissions, req.version);
    });

    ctrl.setApprovalHandler(function (req) {
      activeReq = req;
      var perms = isA(req.permissions) ? req.permissions : [];
      var addedSet = new Set(isA(req.added) ? req.added : []);
      var tier = req.tier || "elevated";
      for (var i = 0; i < perms.length; i++) {
        if (getPermMeta(perms[i]).tier === "kernel") tier = "kernel";
      }
      activeReq.tier = tier;
      tName.textContent = req.name || req.id;
      tMeta.textContent = req.id + " v" + (req.version || "0.0.0");
      tTier.className = tierBadgeClass(tier);
      tTier.textContent = tierLabel(tier);

      permList.textContent = "";
      for (var pi = 0; pi < perms.length; pi++) {
        var p = perms[pi];
        var pm = getPermMeta(p);
        var item = el("div", "y7nt-perm-item");
        var left = el("div", "y7nt-policy-text");
        var titleRow = el("div", "y7nt-pill-row");
        ap(titleRow, el("strong", "", pm.label), el("span", BG + "mono", p));
        if (addedSet.has(p)) {
          ap(titleRow, el("span", BG + "danger", "新增"));
        }
        ap(left, titleRow, el("div", "y7nt-policy-desc", pm.desc));
        ap(item, left, el("span", tierBadgeClass(pm.tier), tierLabel(pm.tier)));
        ap(permList, item);
      }

      kernelBox.checked = false;
      kernelLabel.style.display = tier === "kernel" ? "flex" : "none";
      confirmBtn.btn.disabled = tier === "kernel";
      syncThemeTokens(modal);
      tog(modal,true);
    });
  }

  function buildY7ntMarketPanel(view, ctrl) {
    view.textContent = "";
    var root = el("div", "y7nt-panel");
    var sourceFilter = "official";
    var catFilter = "all";
    var searchQuery = "";
    var installingIds = new Set();

    // 1. Header
    var header = el("div", "y7nt-plugins-header");
    var headerMain = el("div", "y7nt-plugins-header-main");
    ap(headerMain, el("div", "y7nt-hero-title", "插件商店"), el("div", "y7nt-hero-sub", "官方仓库 Manifest vNext 插件（SHA-256 校验）与 LLQQNT v4 社区列表"));
    var headerBtns = el("div", "y7nt-btn-group");
    var checkUpdBtn = makeBtn("y7nt-btn", REFRESH_SVG, "检查更新");
    var refreshBtn = makeBtn(BT + "primary", REFRESH_SVG, "刷新列表");
    on(checkUpdBtn.btn, "click", function () { void ctrl.checkMarketUpdates(true); });
    on(refreshBtn.btn, "click", function () { void ctrl.loadMarketList(true); });
    ap(headerBtns, checkUpdBtn.btn, refreshBtn.btn);
    ap(header, headerMain, headerBtns);
    ap(root, header);

    // 2. Persistent banners (transient messages use floating Toast)
    var updateBanner = makeBanner("y7nt-banner-info", INFO_SVG);
    sa(updateBanner.bar, "data-banner", "market-updates");
    var batchUpdBtn = makeBtn(BT + "sm y7nt-btn-primary", "", "全部更新");
    var batchUpdating = false;
    var pendingUpdEntries = [];
    on(batchUpdBtn.btn, "click", function () {
      if (batchUpdating || pendingUpdEntries.length === 0) return;
      batchUpdating = true;
      batchUpdBtn.btn.disabled = true;
      var queue = pendingUpdEntries.slice();
      var total = queue.length;
      var reloadedCnt = 0;
      var pendingCnt = 0;
      var failCnt = 0;
      var runNext = function (idx) {
        if (idx >= total) {
          batchUpdating = false;
          batchUpdBtn.btn.disabled = false;
          batchUpdBtn.label.textContent = "全部更新 (" + total + ")";
          var bTone = (failCnt > 0 || pendingCnt > 0) ? "warn" : "ok";
          ctrl.showToast(bTone, "更新完成：已热重载 " + reloadedCnt + " 项，待重启 " + pendingCnt + " 项，失败 " + failCnt + " 项", { durationMs: 5000 });
          void ctrl.refreshState();
          void ctrl.checkMarketUpdates(false);
          render();
          return;
        }
        batchUpdBtn.label.textContent = "更新中 (" + (idx + 1) + "/" + total + ")...";
        void ctrl.installFromMarket(queue[idx], { silentToast: true }).then(function (res) {
          if (res && res.ok) {
            if (res.restartRequired || res.requiresRestart) pendingCnt += 1;
            else reloadedCnt += 1;
          } else failCnt += 1;
          runNext(idx + 1);
        });
      };
      runNext(0);
    });
    ap(updateBanner.bar, batchUpdBtn.btn);
    var offlineBanner = makeBanner("", WARNING_SVG);
    sa(offlineBanner.bar, "data-banner", "market-offline");
    var switchRetryBtn = makeBtn(BT + "sm y7nt-btn-warn", REFRESH_SVG, "切换加速镜像并重试");
    on(switchRetryBtn.btn, "click", function () {
      void ctrl.switchMirrorAndRetry();
    });
    ap(offlineBanner.bar, switchRetryBtn.btn);
    var restartBanner = makeRestartBanner(ctrl);
    ap(root, updateBanner.bar, offlineBanner.bar, restartBanner.bar);

    var settingsCard = el("div", "y7nt-card y7nt-market-settings");
    var mirrorWrap = el("div", "y7nt-market-mirror");
    ap(mirrorWrap, el("span", "y7nt-meta-key", "GitHub 访问方式"));
    var mirrorControls = el("div", "y7nt-market-controls");
    var presetDefs = PRESET_DEFS;
    var presetSel = el("select", "y7nt-cfg-select");
    sa(presetSel, "data-market-preset", "1");
    sa(presetSel, "aria-label", "GitHub 访问方式");
    for (var pi = 0; pi < presetDefs.length; pi++) {
      var pOpt = el("option", "", presetDefs[pi][1]);
      pOpt.value = presetDefs[pi][0];
      ap(presetSel, pOpt);
    }
    var mirrorInput = el("input", "y7nt-market-input");
    mirrorInput.type = "text";
    sa(mirrorInput, "placeholder", "https://your-mirror.example/");
    sa(mirrorInput, "data-market-mirror", "1");
    sa(mirrorInput, "aria-label", "自定义镜像前缀");
    sd(mirrorInput,"none");
    var customDraftActive = false;
    var saveMirrorBtn = makeBtn(BT + "sm", "", "保存");
    function getPresetUrl(key) {
      for (var k = 0; k < presetDefs.length; k++) if (presetDefs[k][0] === key) return presetDefs[k][2];
      return "";
    }
    function saveMirrorNow(np, prefix) {
      return ctrl.saveMarketSettings({ mirrorPreset: np, mirrorPrefix: prefix, autoFallbackMirror: autoFallbackSw.hasAttribute(ACT) });
    }
    on(presetSel, "change", function () {
      var np = presetSel.value || "direct";
      customDraftActive = np === "custom";
      mirrorInput.style.display = customDraftActive ? "inline-block" : "none";
      if (customDraftActive) return mirrorInput.focus && mirrorInput.focus();
      var nu = getPresetUrl(np);
      mirrorInput.value = nu;
      saveMirrorNow(np, nu);
    });
    on(saveMirrorBtn.btn, "click", function () {
      var np = presetSel.value || "direct";
      customDraftActive = false;
      saveMirrorNow(np, np === "custom" ? mirrorInput.value.trim() : getPresetUrl(np));
    });
    ap(mirrorControls, presetSel, mirrorInput, saveMirrorBtn.btn);
    ap(mirrorWrap, mirrorControls);

    var fallbackWrap = el("div", "y7nt-market-row");
    ap(fallbackWrap, el("span", "y7nt-meta-key", "直连失败自动回退加速镜像（仍强制 SHA-256 校验）"));
    var autoFallbackSw = el("setting-switch");
    sa(autoFallbackSw, "data-market-autofallback", "1");
    on(autoFallbackSw, "click", function () {
      var next = !autoFallbackSw.hasAttribute(ACT);
      tog(autoFallbackSw,next);
      void ctrl.saveMarketSettings({ autoFallbackMirror: next });
    });
    ap(fallbackWrap, autoFallbackSw);

    var autoWrap = el("div", "y7nt-market-row");
    ap(autoWrap, el("span", "y7nt-meta-key", "每日静默检查官方仓库更新"));
    var autoSw = el("setting-switch");
    sa(autoSw, "data-market-autoupdate", "1");
    on(autoSw, "click", function () {
      var next = !autoSw.hasAttribute(ACT);
      tog(autoSw,next);
      void ctrl.saveMarketSettings({ autoCheckUpdates: next });
    });
    ap(autoWrap, autoSw);
    var mirrorStatus = el("div", "y7nt-market-status");
    sa(mirrorStatus, "data-market-status", "1");
    var mirrorDot = el("span", "y7nt-status-dot");
    var mirrorStatusText = el("span", "", "");
    var mirrorStatusMeta = el("span", "y7nt-market-status-meta", "");
    ap(mirrorStatus, mirrorDot, mirrorStatusText, mirrorStatusMeta);
    sd(mirrorStatus,"none");
    ap(settingsCard, mirrorWrap, fallbackWrap, autoWrap, mirrorStatus);
    ap(root, settingsCard);

    // 4. Source tabs + search + category pills
    var toolbar = el("div", "y7nt-toolbar");
    var srcTabs = el("div", "y7nt-src-tabs");
    var srcBtns = mkPills(srcTabs, [["official", "官方仓库"], ["community-v4", "LLQQNT 社区"]], "data-source", sourceFilter, function (k) { sourceFilter = k; render(); });
    ap(toolbar, srcTabs, makeSearchBox("搜索商店插件...", "搜索商店插件", function (v) { searchQuery = v; render(); }).box);
    ap(root, toolbar);

    var catBar = el("div", "y7nt-filter-bar");
    var catBtns = mkPills(catBar, [["all", "全部"], ["bot", "Bot"], ["essentials", "日常"], ["privacy", "隐私"], ["theme", "主题"], ["utility", "工具"], ["devtools", "开发"]], "data-category", catFilter, function (k) { catFilter = k; render(); });
    ap(root, catBar);

    var listEl = el("div", "y7nt-plugin-list");
    var detailObj = makeModal("插件详情", "market-detail");
    var detailModal = detailObj.modal, detailBody = detailObj.body;
    var warnObj = makeModal("安装风险提示", "market-confirm");
    var warnModal = warnObj.modal, warnText = el("div", "y7nt-modal-target", ""), warnActs = el("div", "y7nt-modal-actions");
    var warnCancel = makeBtn("y7nt-btn", "", "取消"), warnConfirm = makeBtn(BT + "danger", "", "仍要安装"), pendingWarnEntry = null;
    ap(warnActs, warnCancel.btn, warnConfirm.btn); ap(warnObj.body, warnText, warnActs);
    var cfObj = makeModal("发现同功能旧插件", "market-conflict");
    var cfModal = cfObj.modal, cfText = el("div", "y7nt-modal-target", ""), cfList = el("div", "y7nt-perm-list"), cfActs = el("div", "y7nt-modal-actions");
    var cfCancel = makeBtn("y7nt-btn", "", "取消"), cfKeep = makeBtn("y7nt-btn", "", "保留旧插件继续安装"), cfDis = makeBtn(BT + "primary", "", "停用旧插件并安装"), pendingCf = null;
    ap(cfActs, cfCancel.btn, cfKeep.btn, cfDis.btn); ap(cfObj.body, cfText, cfList, cfActs);
    ap(root, listEl, detailModal, warnModal, cfModal);
    on(warnCancel.btn, "click", function () { pendingWarnEntry = null; tog(warnModal, false); });
    on(warnConfirm.btn, "click", function () { var t = pendingWarnEntry; pendingWarnEntry = null; tog(warnModal, false); if (t) startInstall(t); });
    on(cfCancel.btn, "click", function () { pendingCf = null; tog(cfModal, false); });
    on(cfKeep.btn, "click", function () { var t = pendingCf; pendingCf = null; tog(cfModal, false); if (t) startInstall(t.entry, { allowReplaceConflicts: true }); });
    on(cfDis.btn, "click", function () { var t = pendingCf; pendingCf = null; tog(cfModal, false); if (t) startInstall(t.entry, { allowReplaceConflicts: true, disableReplaceConflicts: true, conflictSlugs: t.slugs }); });
    ctrl.setConflictHandler(function (req) {
      var en = req.entry || {}, cs = req.conflicts || [], slugs = [];
      cfText.textContent = "「" + (en.name || en.id || "") + "」与当前已启用的旧插件功能重复，同时开启可能冲突或卡顿：";
      cfList.textContent = "";
      for (var i = 0; i < cs.length; i++) {
        var c = cs[i] || {}, id = c.targetId || "", p = null;
        if (id) slugs.push(id);
        for (var j = 0; j < ctrl.store.plugins.length; j++) if (ctrl.store.plugins[j] && ctrl.store.plugins[j].slug === id) { p = ctrl.store.plugins[j]; break; }
        var ver = c.installedVersion || (p && p.version) || "", lbl = id + (ver ? " v" + ver : "");
        ap(cfList, el("div", "y7nt-perm-item", p && p.name && p.name !== id ? p.name + " (" + lbl + ")" : lbl));
      }
      pendingCf = { entry: en, slugs: slugs };
      syncThemeTokens(cfModal); tog(cfModal, true);
    });

    function openDetailModal(e) {
      detailBody.textContent = "";
      ap(detailBody, el("div", "y7nt-hero-title", e.name || e.id));
      if (e.description) ap(detailBody, el("div", "", e.description));
      var grid = el("div", "y7nt-detail-grid");
      var rows = [["版本", "v" + (e.version || "0.0.0")], ["作者", formatAuthorsText(e.authors || e.author)], ["协议", e.license ? String(e.license) : ""]];
      var link = normalizeSafeHttpUrl(e.homepage || e.repo || e.repository);
      var off = (e.source || "official") === "official";
      rows.push(["SHA-256", e.sha256 ? String(e.sha256) : (off ? "官方仓库校验" : "社区无校验")]);
      if (isA(e.replaces) && e.replaces.length) rows.push(["替代", e.replaces.join("、")]);
      for (var r = 0; r < rows.length; r++) if (rows[r][1]) ap(grid, el("span", "y7nt-detail-k", rows[r][0]), el("span", "y7nt-detail-v", rows[r][1]));
      if (link) ap(grid, el("span", "y7nt-detail-k", "仓库"), mkExtLink(link, link, "y7nt-repo-link y7nt-detail-v"));
      if (isA(e.permissions) && e.permissions.length) {
        var pw = el("div", "y7nt-pill-row");
        for (var k = 0; k < e.permissions.length; k++) ap(pw, el("span", "y7nt-chip-dep", getPermMeta(e.permissions[k]).label + " (" + e.permissions[k] + ")"));
        ap(grid, el("span", "y7nt-detail-k", "权限"), pw);
      }
      var cr = el("div", "y7nt-modal-actions"), cb = makeBtn("y7nt-btn", "", "关闭");
      on(cb.btn, "click", function () { tog(detailModal, false); });
      ap(cr, cb.btn); ap(detailBody, grid, cr);
      sa(detailModal, "data-title", (e.name || e.id) + " 详情");
      syncThemeTokens(detailModal); tog(detailModal, true);
    }

    function startInstall(e, opts) {
      installingIds.add(e.id); render();
      void ctrl.installFromMarket(e, opts).then(function () { installingIds.delete(e.id); render(); });
    }

    function requestInstall(e) {
      var cm = (e.source || "official") === "community-v4", ar = Boolean(e.archived);
      if (!cm && !ar) return startInstall(e);
      warnText.textContent = (e.name || e.id) + "：" + (cm ? "来自 LLQQNT 社区，未经 SHA-256 校验。" : "") + (ar ? "已归档，可能不再维护。" : "");
      pendingWarnEntry = e; syncThemeTokens(warnModal); tog(warnModal, true);
    }

    function render() {
      ctrl.syncBanners(restartBanner);
      var ms = ctrl.store.mSet || {};
      var cp = ms.mirrorPreset || (ms.mirrorPrefix ? "custom" : "direct");
      if (!customDraftActive && (typeof document === "undefined" || document.activeElement !== presetSel)) presetSel.value = cp;
      mirrorInput.style.display = (customDraftActive || presetSel.value === "custom" || cp === "custom") ? "inline-block" : "none";
      if (!customDraftActive && mirrorInput.value !== ms.mirrorPrefix && (typeof document === "undefined" || document.activeElement !== mirrorInput)) mirrorInput.value = ms.mirrorPrefix || "";
      tog(autoFallbackSw,ms.autoFallbackMirror !== false);
      tog(autoSw,ms.autoCheckUpdates !== false);
      var am = ctrl.store.mMir;
      var syncedAt = ctrl.store.mSync || "";
      if (am) {
        mirrorDot.classList.toggle("is-fallback", Boolean(ctrl.store.mFb));
        mirrorStatusText.textContent = (ctrl.store.mFb ? "已自动回退至：" : "当前生效通道：") + am;
        mirrorStatusMeta.textContent = syncedAt ? "同步于 " + syncedAt : "";
        sd(mirrorStatus,"flex");
      } else {
        sd(mirrorStatus,"none");
      }

      var updMap = {};
      var updates = ctrl.store.mUpd || [];
      pendingUpdEntries = [];
      if (updates.length > 0) {
        var ids = [];
        var entMap = {};
        var allEnt = ctrl.store.mEnt || [];
        for (var ei = 0; ei < allEnt.length; ei++) {
          if (allEnt[ei] && allEnt[ei].id) entMap[allEnt[ei].id] = allEnt[ei];
        }
        for (var ui = 0; ui < updates.length; ui++) {
          var u = updates[ui];
          updMap[u.id] = u;
          ids.push(u.id);
          pendingUpdEntries.push(entMap[u.id] || { id: u.id, name: u.name || u.id, source: "official", version: u.latestVersion });
        }
        updateBanner.text.textContent = "发现 " + updates.length + " 个官方仓库插件可更新：" + ids.join("、");
        if (!batchUpdating) batchUpdBtn.label.textContent = "全部更新 (" + updates.length + ")";
        cla(updateBanner.bar,"is-visible");
      } else {
        clr(updateBanner.bar,"is-visible");
      }

      var allEntries = ctrl.store.mEnt || [];
      var showOffline = Boolean(ctrl.store.mOff || (ctrl.store.mErr && allEntries.length > 0) || (isA(ctrl.store.mWrn) && ctrl.store.mWrn.length > 0));
      if (showOffline) {
        var warnMsg = ctrl.store.mErr
          ? ("刷新失败，已保留上次列表（" + ctrl.store.mErr + "）")
          : (ctrl.store.mOff ? "当前处于离线缓存模式" : ctrl.store.mWrn.join("；"));
        offlineBanner.text.textContent = warnMsg;
        switchRetryBtn.btn.disabled = Boolean(ctrl.store.mBus);
        switchRetryBtn.label.textContent = (ms.mirrorPreset || "direct") === "direct" ? "切换加速镜像并重试" : "重试";
        cla(offlineBanner.bar,"is-visible");
      } else {
        clr(offlineBanner.bar,"is-visible");
      }

      for (var sk in srcBtns) {
        tg(srcBtns[sk], ACT, sk === sourceFilter);
        sa(srcBtns[sk], "aria-pressed", sk === sourceFilter ? "true" : "false");
      }
      for (var ck in catBtns) {
        tg(catBtns[ck], ACT, ck === catFilter);
        sa(catBtns[ck], "aria-pressed", ck === catFilter ? "true" : "false");
      }

      listEl.textContent = "";
      if (ctrl.store.mBus && allEntries.length === 0) {
        ap(listEl, el("div", "y7nt-empty", "正在加载插件商店..."));
        return;
      }
      if (ctrl.store.mErr && allEntries.length === 0) {
        var mUnavail = ctrl.store.mErr === "market-unavailable" || ctrl.store.mErr === "插件市场服务暂不可用";
        var errBox = el("div", "y7nt-empty-state");
        ap(errBox, svgSpan("", EMPTY_SVG), el("div", "y7nt-empty-title", mUnavail ? "插件商店模块未加载" : "加载失败"), el("div", "y7nt-empty-desc", mUnavail ? "当前运行环境未包含 @y7nt/plugin-market，请确认安装包完整后重试。" : ctrl.store.mErr));
        var errActs = el("div", "y7nt-empty-actions");
        var retryBtn = makeBtn(BT + "primary y7nt-btn-sm", REFRESH_SVG, "重试");
        on(retryBtn.btn, "click", function () { void ctrl.loadMarketList(true); });
        ap(errActs, retryBtn.btn);
        if ((ms.mirrorPreset || "direct") === "direct" && !mUnavail) {
          var swErrBtn = makeBtn(BT + "sm y7nt-btn-warn", REFRESH_SVG, "切换加速镜像并重试");
          on(swErrBtn.btn, "click", function () { void ctrl.switchMirrorAndRetry(); });
          ap(errActs, swErrBtn.btn);
        }
        ap(errBox, errActs);
        ap(listEl, errBox);
        return;
      }

      var installedMap = {};
      for (var ip = 0; ip < ctrl.store.plugins.length; ip++) {
        var pl = ctrl.store.plugins[ip];
        if (pl && pl.slug) installedMap[pl.slug] = pl;
      }

      var q = searchQuery.trim().toLowerCase();
      var shown = [];
      for (var i = 0; i < allEntries.length; i++) {
        var e = allEntries[i];
        if (!e) continue;
        var src = e.source || "official";
        if (src !== sourceFilter) continue;
        if (catFilter !== "all" && String(e.category || "").toLowerCase() !== catFilter) continue;
        if (q) {
          var hay = (String(e.name || "") + " " + String(e.id || "") + " " + String(e.description || "")).toLowerCase();
          if (hay.indexOf(q) < 0) continue;
        }
        shown.push(e);
      }

      if (shown.length === 0) {
        var emptyBox = el("div", "y7nt-empty-state");
        ap(emptyBox, svgSpan("", EMPTY_SVG), el("div", "y7nt-empty-title", "暂无匹配插件"), el("div", "y7nt-empty-desc", "可切换来源标签、调整分类筛选或点击“刷新列表”。"));
        ap(listEl, emptyBox);
        return;
      }

      for (var mi = 0; mi < shown.length; mi++) {
        (function (e) {
          var card = el("div", "y7nt-plugin-card");
          sa(card, "data-market-id", e.id);
          var tile = el("div", "y7nt-plugin-tile " + hashTileClass(e.id, false));
          tile.textContent = getMonogram(e.name, e.id);

          var main = el("div", "y7nt-plugin-main");
          var head = el("div", "y7nt-plugin-head");
          var nameEl = el("span", "y7nt-plugin-name", e.name || e.id);
          nameEl.style.cursor = "pointer";
          on(nameEl, "click", function () { openDetailModal(e); });
          ap(head, nameEl, el("span", BG + "mono", "v" + (e.version || "0.0.0")));
          var isOfficial = (e.source || "official") === "official";
          ap(head, el("span", isOfficial ? BG + "brand" : "y7nt-badge", isOfficial ? "官方仓库" : "LLQQNT 社区"));
          if (e.tier === "elevated" || e.tier === "kernel") {
            ap(head, el("span", tierBadgeClass(e.tier), tierLabel(e.tier)));
          }
          if (e.archived) ap(head, el("span", BG + "danger", "已归档"));
          var risks = isA(e.risks) ? e.risks : [];
          for (var ri = 0; ri < risks.length; ri++) {
            ap(head, el("span", BG + "warn", String(risks[ri])));
          }
          var upd = updMap[e.id];
          var installedPl = installedMap[e.id] || null;
          var sessPl = (ctrl.store.sInst && ctrl.store.sInst.get(e.id)) || null;
          var installedVer = (installedPl && installedPl.version) || (sessPl && sessPl.version) || "";
          var isInstalled = Boolean(installedPl || sessPl);
          var hasNewerVer = Boolean(upd || (installedVer && e.version && compareSemver(e.version, installedVer) > 0));
          var needsApproval = sessPl
            ? Boolean(sessPl.needsApproval)
            : Boolean(installedPl && (installedPl.permissionStatus === "pending-approval" || installedPl.permissionStatus === "pending-reapproval"));
          var isPendingDelete = Boolean(installedPl && installedPl.pendingDelete);
          var prCodes = ctrl.getPr(e.id, installedPl);
          var isPendingRestart = Boolean(
            isInstalled && !isPendingDelete && !needsApproval && (
              Boolean(installedPl && installedPl.pendingRestart) ||
              prCodes.length > 0 ||
              (!hasNewerVer && Boolean(sessPl && sessPl.pendingRestart))
            )
          );
          if (upd) {
            ap(head, el("span", BG + "brand", "可更新 v" + upd.latestVersion));
            if (upd.requiresReapproval) ap(head, el("span", BG + "danger", "需重审"));
          } else if (hasNewerVer && installedVer) {
            ap(head, el("span", BG + "brand", "已装 v" + installedVer));
          }
          ap(main, head);
          if (e.description) ap(main, el("div", "y7nt-plugin-desc", e.description));
          var metaLine = el("div", "y7nt-plugin-meta");
          ap(metaLine, el("span", "", "id: " + e.id));
          if (e.category) ap(metaLine, el("span", "", "· " + e.category));
          if (installedVer) ap(metaLine, el("span", "", "· 已装 v" + installedVer));
          ap(main, metaLine);

          var actions = el("div", "y7nt-plugin-actions");
          var busy = installingIds.has(e.id);
          var instBtn;
          if (busy) {
            instBtn = makeBtn(BT + "sm", "", "安装中...");
            instBtn.btn.disabled = true;
            sa(instBtn.btn, "data-market-state", "installing");
          } else if (isPendingDelete) {
            instBtn = makeBtn(BT + "sm y7nt-btn-danger-ghost", "", "待删除");
            instBtn.btn.disabled = true;
            sa(instBtn.btn, "data-market-state", "pending-delete");
            sa(instBtn.btn, "title", "已标记删除，重启 QQ 后生效");
          } else if (isInstalled && needsApproval) {
            instBtn = makeBtn(BT + "sm y7nt-btn-warn", "", "待授权");
            sa(instBtn.btn, "data-market-state", "pending-approval");
            sa(instBtn.btn, "title", "点击确认并授予插件权限");
            on(instBtn.btn, "click", function () {
              var reqPerms =
                (installedPl && isA(installedPl.missingPermissions) && installedPl.missingPermissions.length > 0 && installedPl.missingPermissions) ||
                (installedPl && isA(installedPl.requestedPermissions) && installedPl.requestedPermissions.length > 0 && installedPl.requestedPermissions) ||
                (sessPl && isA(sessPl.permissions) && sessPl.permissions.length > 0 && sessPl.permissions) ||
                (isA(e.permissions) ? e.permissions : []);
              ctrl.openApprovalModal({
                id: e.id,
                name: (installedPl && installedPl.name) || e.name || e.id,
                version: installedVer || e.version || "0.0.0",
                tier: (installedPl && installedPl.permissionTier) || (sessPl && sessPl.tier) || e.tier || "elevated",
                permissions: reqPerms,
                added: (installedPl && installedPl.addedPermissions) || (sessPl && sessPl.added) || [],
              });
            });
          } else if (isPendingRestart) {
            var prTip = prCodes.length > 0 && PR_INFO[prCodes[0]] ? PR_INFO[prCodes[0]][1] : "已安装，重启 QQ 后生效";
            instBtn = makeBtn(BT + "sm y7nt-btn-warn-outline", "", "待重启");
            instBtn.btn.disabled = true;
            sa(instBtn.btn, "data-market-state", "pending-restart");
            sa(instBtn.btn, "title", prTip);
          } else if (hasNewerVer) {
            var nextVer = (upd && upd.latestVersion) || e.version || "";
            instBtn = makeBtn(BT + "sm y7nt-btn-primary", "", "更新" + (nextVer ? " v" + nextVer : ""));
            sa(instBtn.btn, "data-market-state", "update");
            on(instBtn.btn, "click", function () {
              requestInstall(e);
            });
          } else if (isInstalled) {
            instBtn = makeBtn(BT + "sm y7nt-btn-installed", "", "✓ 已安装");
            instBtn.btn.disabled = true;
            sa(instBtn.btn, "data-market-state", "installed");
          } else {
            instBtn = makeBtn(BT + "sm y7nt-btn-primary", "", "安装");
            sa(instBtn.btn, "data-market-state", "install");
            on(instBtn.btn, "click", function () {
              requestInstall(e);
            });
          }
          var detailBtn = makeBtn(BT + "sm", "", "详情");
          sa(detailBtn.btn, "data-market-detail", e.id);
          on(detailBtn.btn, "click", function () { openDetailModal(e); });
          ap(actions, instBtn.btn, detailBtn.btn);

          ap(card, tile, main, actions);
          ap(listEl, card);
        })(shown[mi]);
      }
    }

    ctrl.subscribe(render);
    ap(view, root);
    render();
  }

  // -------------------------------------------------------------------------
  // 4. QQ Settings Window Injector (supports #/setting AND /setting/settings/*)
  // -------------------------------------------------------------------------

  function isSettingsRoute() {
    var loc = __root.location || {};
    var hash = isStr(loc.hash) ? loc.hash : "";
    var pathname = isStr(loc.pathname) ? loc.pathname : "";
    return hash.includes("#/setting") || pathname.includes("/setting");
  }

  function updateSettingTitleText(titleEl, text) {
    if (!titleEl) return;
    var nextText = text == null ? "" : String(text);
    var nodes = titleEl.childNodes || titleEl.children || [];
    var textNodes = [];
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n && n.nodeType === 3 && String(n.textContent || "").trim().length > 0) {
        textNodes.push(n);
      }
    }
    if (textNodes.length > 0) {
      textNodes[0].textContent = nextText;
      for (var j = 1; j < textNodes.length; j++) {
        textNodes[j].textContent = "";
      }
      return;
    }
    var firstNonIconTextEl = null;
    var firstNonIconEl = null;
    for (var k = 0; k < nodes.length; k++) {
      var ch = nodes[k];
      if (!ch || ch.nodeType !== 1) continue;
      var isIcon = Boolean(
        (ch.classList && isFn(ch.classList.contains) && ch.classList.contains("q-icon")) ||
        (ch.tagName && String(ch.tagName).toUpperCase() === "SVG")
      );
      if (isIcon) continue;
      if (!firstNonIconEl) firstNonIconEl = ch;
      if (String(ch.textContent || "").trim().length > 0) {
        firstNonIconTextEl = ch;
        break;
      }
    }
    if (firstNonIconTextEl) {
      firstNonIconTextEl.textContent = nextText;
      return;
    }
    if (firstNonIconEl) {
      firstNonIconEl.textContent = nextText;
      return;
    }
    titleEl.textContent = nextText;
  }

  function createNavItem(slug, name, iconHtml, iconUrl, view) {
    var template = mountedTabs.settingTab && mountedTabs.settingTab.querySelector(".nav-item");
    var navItem;
    if (template && isFn(template.cloneNode)) {
      navItem = template.cloneNode(true);
    } else {
      navItem = document.createElement("div");
      navItem.className = "nav-item";
      var iconWrap = document.createElement("div");
      iconWrap.className = "q-icon";
      var nameWrap = document.createElement("div");
      nameWrap.className = "name";
      navItem.appendChild(iconWrap);
      navItem.appendChild(nameWrap);
    }
    if (navItem.classList) {
      clr(navItem,"nav-item-active");
      cla(navItem,"y7nt-nav-item");
    }
    sa(navItem,"data-slug", slug);

    var qIcon = navItem.querySelector ? navItem.querySelector(".q-icon") : null;
    if (qIcon) {
      var safeIconUrl = iconUrl ? normalizeThumbUrl(iconUrl) : "";
      if (iconHtml) {
        qIcon.innerHTML = iconHtml;
      } else if (safeIconUrl) {
        qIcon.textContent = "";
        var img = document.createElement("img");
        img.src = safeIconUrl;
        img.alt = "";
        img.style.width = "18px";
        img.style.height = "18px";
        img.style.objectFit = "contain";
        img.addEventListener("error", function () {
          qIcon.innerHTML = DEFAULT_PLUGIN_SVG;
        });
        qIcon.appendChild(img);
      } else {
        qIcon.innerHTML = DEFAULT_PLUGIN_SVG;
      }
    }

    var nameNode = navItem.querySelector ? navItem.querySelector(".name") : null;
    if (nameNode) nameNode.textContent = name;

    navItem.addEventListener("click", function () {
      if (!mountedTabs.settingView) return;
      mountedTabs.activeSlug = slug;
      mountedTabs.settingView.textContent = "";
      mountedTabs.settingView.appendChild(view);
      if (mountedTabs.nativeView && mountedTabs.nativeView.style) {
        sd(mountedTabs.nativeView,"none");
      }
      if (mountedTabs.settingView.style) {
        sd(mountedTabs.settingView,"block");
      }
      mountedTabs.settingView.scrollTop = 0;
      if (view) view.scrollTop = 0;
      var sc = mountedTabs.settingView.parentElement;
      for (var sh = 0; sc && sh < 4; sh++) {
        if ((isNum(sc.scrollTop) && sc.scrollTop !== 0) || (sc.classList && (sc.classList.contains("content") || sc.classList.contains("setting-main__content") || sc.classList.contains("q-scroll-view")))) {
          sc.scrollTop = 0;
        }
        sc = sc.parentElement;
      }
      updateSettingTitleText(mountedTabs.settingTitle, name);
      var allItems = mountedTabs.settingTab && mountedTabs.settingTab.querySelectorAll
        ? mountedTabs.settingTab.querySelectorAll(".nav-item")
        : [];
      for (var i = 0; i < allItems.length; i++) {
        if (allItems[i].classList) allItems[i].classList.remove("nav-item-active");
      }
      if (navItem.classList) cla(navItem,"nav-item-active");
    });

    if (mountedTabs.navBar) {
      mountedTabs.navBar.appendChild(navItem);
    }
    return navItem;
  }

  function invokePluginSettingsTab(entry) {
    if (!mountedTabs.navBar || !mountedTabs.settingView) return false;
    if (!entry || !entry.module || !isFn(entry.module.onSettingWindowCreated)) {
      return false;
    }
    if (mountedTabs.invokedSlugs.has(entry.slug)) {
      return false;
    }
    mountedTabs.invokedSlugs.add(entry.slug);
    var view = document.createElement("div");
    cla(view,"tab-view", entry.slug);
    var thumbUrl = entry.thumb || "";
    createNavItem(entry.slug, entry.name || entry.slug, thumbUrl ? "" : DEFAULT_PLUGIN_SVG, thumbUrl, view);
    try {
      Promise.resolve(entry.module.onSettingWindowCreated(view)).catch(function (asyncErr) {
        if (typeof console !== "undefined" && console.error) {
          console.error("[Y7NT renderer] async onSettingWindowCreated failed:", entry.slug, asyncErr);
        }
      });
      return true;
    } catch (err) {
      if (typeof console !== "undefined" && console.error) {
        console.error("[Y7NT renderer] onSettingWindowCreated failed:", entry.slug, err);
      }
      return false;
    }
  }

  function disconnectSettingsObserver() {
    if (settingsObserver) {
      settingsObserver.disconnect();
      settingsObserver = null;
    }
  }

  function tryMountSettings() {
    if (typeof document === "undefined" || !isSettingsRoute()) return false;
    var settingTab = document.querySelector(".setting-tab");
    var existingNav = document.querySelector(".setting-tab .nav-bar");
    var mainContent = document.querySelector(".setting-main .setting-main__content");
    if (!settingTab || !existingNav || !mainContent) return false;

    // Idempotent guard: never duplicate tabs on the same DOM container
    if (settingTab.getAttribute("data-y7nt-settings-mounted") === "1") {
      disconnectSettingsObserver();
      return true;
    }
    sa(settingTab,"data-y7nt-settings-mounted", "1");
    disconnectSettingsObserver();
    injectPanelStyles();

    var nativeView = document.querySelector(".setting-main .q-scroll-view:not(.y7nt-setting-view)");
    var settingTitle = document.querySelector(".setting-main .setting-title");

    var navBar = document.createElement("div");
    cla(navBar,"nav-bar", "liteloader", "y7nt-nav-bar");
    navBar.appendChild(el("div", "y7nt-nav-group-label", "Y7NT"));
    var settingView = document.createElement("div");
    cla(settingView,"q-scroll-view", "scroll-view--show-scrollbar", "liteloader", "y7nt-setting-view");
    sd(settingView,"none");

    settingTab.appendChild(navBar);
    mainContent.appendChild(settingView);

    mountedTabs.settingTab = settingTab;
    mountedTabs.navBar = navBar;
    mountedTabs.settingView = settingView;
    mountedTabs.nativeView = nativeView;
    mountedTabs.settingTitle = settingTitle;
    mountedTabs.invokedSlugs = new Set();
    mountedTabs.activeSlug = null;

    // Delegate clicks on native QQ setting nav items to restore native view
    settingTab.addEventListener("click", function (event) {
      var target = event && event.target;
      var navItem = target && isFn(target.closest) ? target.closest(".nav-item") : null;
      if (!navItem) return;
      var parent = navItem.parentElement;
      var isY7ntTab = Boolean(
        parent &&
        parent.classList &&
        (parent.classList.contains("y7nt-nav-bar") || parent.classList.contains("liteloader"))
      );
      if (isY7ntTab) return;
      if (mountedTabs.nativeView && mountedTabs.nativeView.style) {
        sd(mountedTabs.nativeView,"block");
      }
      if (mountedTabs.settingView && mountedTabs.settingView.style) {
        sd(mountedTabs.settingView,"none");
      }
      var nameEl = navItem.querySelector ? navItem.querySelector(".name") : null;
      if (nameEl) updateSettingTitleText(mountedTabs.settingTitle, nameEl.textContent || "");
      var allItems = settingTab.querySelectorAll ? settingTab.querySelectorAll(".nav-item") : [];
      for (var i = 0; i < allItems.length; i++) {
        if (allItems[i].classList) allItems[i].classList.remove("nav-item-active");
      }
      if (navItem.classList) cla(navItem,"nav-item-active");
      mountedTabs.activeSlug = null;
    });

    // 1. Create shared state controller & mount the 3 dedicated Y7NT tabs
    var controller = createY7ntController();
    createPermissionModal(mainContent, controller);
    createRelaunchModal(mainContent, controller);
    var y7ntInfoView = document.createElement("div");
    cla(y7ntInfoView,"tab-view", "y7nt_config_view");
    createNavItem("y7nt", "Y7NT 信息", Y7NT_LOGO_SVG, "", y7ntInfoView);
    buildY7ntInfoPanel(y7ntInfoView, controller);

    var y7ntPluginsView = document.createElement("div");
    cla(y7ntPluginsView,"tab-view", "y7nt_plugins_view");
    createNavItem("y7nt-plugins", "插件管理", PLUGINS_ICON_SVG, "", y7ntPluginsView);
    buildY7ntPluginsPanel(y7ntPluginsView, controller);

    var y7ntMarketView = document.createElement("div");
    cla(y7ntMarketView,"tab-view", "y7nt_market_view");
    var marketNav = createNavItem("y7nt-market", "插件商店", STORE_ICON_SVG, "", y7ntMarketView);
    buildY7ntMarketPanel(y7ntMarketView, controller);
    var marketBooted = false;
    marketNav.addEventListener("click", function () {
      if (!marketBooted) {
        marketBooted = true;
        void controller.loadMarketSettings();
        void controller.loadMarketList(false);
        void controller.checkMarketUpdates(false);
      }
    });

    void controller.refreshState();

    // 2. Invoke onSettingWindowCreated for every already-loaded renderer plugin
    registryEntries.forEach(function (entry) {
      invokePluginSettingsTab(entry);
    });
    return true;
  }

  function ensureSettingsMounted() {
    if (!isSettingsRoute()) {
      disconnectSettingsObserver();
      return;
    }
    if (tryMountSettings()) return;
    if (settingsObserver || typeof MutationObserver !== "function" || typeof document === "undefined") {
      return;
    }
    var target = document.documentElement || document.body;
    if (!target) return;
    settingsObserver = new MutationObserver(function () {
      if (tryMountSettings()) {
        disconnectSettingsObserver();
      }
    });
    settingsObserver.observe(target, { childList: true, subtree: true });
  }

  function installRouteWatchers() {
    if (routeWatchersInstalled) return;
    routeWatchersInstalled = true;
    var onRoute = function () {
      ensureSettingsMounted();
    };
    if (isFn(__root.addEventListener)) {
      on(__root,"hashchange", onRoute);
      on(__root,"popstate", onRoute);
      __root.addEventListener("beforeunload", function () {
        disconnectSettingsObserver();
        if (isFn(__root.removeEventListener)) {
          off(__root,"hashchange", onRoute);
          off(__root,"popstate", onRoute);
        }
      }, { once: true });
    }
    if (__root.navigation && isFn(__root.navigation.addEventListener)) {
      try {
        on(__root.navigation,"navigatesuccess", onRoute);
      } catch (_e) {}
    }
    if (typeof document !== "undefined" && document.readyState === "loading" && isFn(document.addEventListener)) {
      on(document,"DOMContentLoaded", onRoute, { once: true });
    } else {
      ensureSettingsMounted();
    }
  }

  // Expose public registry for preload dynamic imports & tests
  var rendererRegistry = {
    register: function (entry) {
      if (!entry || !entry.slug) return;
      registryEntries.set(entry.slug, entry);
      if (entry.module) {
        if (isFn(entry.module.onVueComponentMount)) vueMountListeners.add(entry.module.onVueComponentMount);
        if (isFn(entry.module.onVueComponentUnmount)) vueUnmountListeners.add(entry.module.onVueComponentUnmount);
      }
      maybeInstallVueProxyHook();
      // Immediate late-invocation when plugin module finishes importing after DOM mount
      if (mountedTabs.settingTab && mountedTabs.settingTab.getAttribute("data-y7nt-settings-mounted") === "1") {
        invokePluginSettingsTab(entry);
      }
    },
    onVueComponentMount: function (fn) {
      if (!isFn(fn)) return function () {};
      vueMountListeners.add(fn);
      maybeInstallVueProxyHook();
      return function () { vueMountListeners.delete(fn); };
    },
    onVueComponentUnmount: function (fn) {
      if (!isFn(fn)) return function () {};
      vueUnmountListeners.add(fn);
      maybeInstallVueProxyHook();
      return function () { vueUnmountListeners.delete(fn); };
    },
    list: function () {
      return Array.from(registryEntries.values());
    },
    dispatchVueMount: dispatchVueMount,
    dispatchVueUnmount: dispatchVueUnmount,
    mountSettingsNow: ensureSettingsMounted,
    getSettingsMountState: function () {
      return {
        mounted: Boolean(
          mountedTabs.settingTab &&
          mountedTabs.settingTab.getAttribute("data-y7nt-settings-mounted") === "1"
        ),
        observerActive: Boolean(settingsObserver),
        invokedSlugs: Array.from(mountedTabs.invokedSlugs),
        activeSlug: mountedTabs.activeSlug,
      };
    },
    dispose: function () {
      disconnectSettingsObserver();
      vueMountListeners.clear();
      vueUnmountListeners.clear();
      registryEntries.clear();
    },
  };

  var __pendingBeforeMount = isA(__root.__y7ntPendingPlugins)
    ? __root.__y7ntPendingPlugins.splice(0, __root.__y7ntPendingPlugins.length)
    : [];

  Object.defineProperty(__root, "__y7ntRendererRegistry", {
    value: Object.freeze(rendererRegistry),
    enumerable: false,
    configurable: true,
    writable: false,
  });

  installRouteWatchers();

  for (var __pi = 0; __pi < __pendingBeforeMount.length; __pi++) {
    try {
      rendererRegistry.register(__pendingBeforeMount[__pi]);
    } catch (_pe) {}
  }
})();`);
  return _cachedSettingsUiSource;
}

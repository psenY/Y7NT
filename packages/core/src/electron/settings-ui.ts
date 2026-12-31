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

export const Y7NT_UI_VERSION = "0.10.2";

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
 * hook proxy, and mounts the 3-page Y7NT v0.10.2 Settings UI (`Y7NT 信息`,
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
        typeof CSSStyleSheet.prototype.replaceSync === "function" &&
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
      if (typeof document !== "undefined" && typeof document.createElement === "function") {
        var style = document.createElement("style");
        style.textContent = fullCss;
        shadow.appendChild(style);
      }
    } catch (_e2) {}
  }

  function safeToggleAttr(el, name, force) {
    if (typeof el.toggleAttribute === "function") {
      el.toggleAttribute(name, Boolean(force));
      return;
    }
    if (force) el.setAttribute(name, "");
    else el.removeAttribute(name);
  }

  function registerSettingElements() {
    var ce = __root.customElements;
    var BaseHtml = __root.HTMLElement;
    if (!ce || typeof ce.get !== "function" || typeof ce.define !== "function" || typeof BaseHtml !== "function") {
      return false;
    }

    class Y7ntSettingBase extends BaseHtml {
      static get observedAttributes() {
        return OBSERVED_ATTRS;
      }
      constructor() {
        super();
        if (typeof this.attachShadow === "function") {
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
        this.setAttribute("data-type", type);
      }
      getType() { return this.getAttribute("data-type"); }
      setDirection(direction) {
        if (direction !== "column" && direction !== "row") {
          throw new Error("Direction must be 'column' or 'row'");
        }
        this.setAttribute("data-direction", direction);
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
        var h1 = this.shadowRoot && this.shadowRoot.querySelector("h1");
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
        var head = this.shadowRoot && this.shadowRoot.querySelector("setting-item");
        if (head) {
          head.removeEventListener("click", this._onHeadClick);
          head.addEventListener("click", this._onHeadClick);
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
        var head = this.shadowRoot && this.shadowRoot.querySelector("setting-item");
        if (head) head.removeEventListener("click", this._onHeadClick);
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
        var h2 = this.shadowRoot && this.shadowRoot.querySelector("h2");
        if (h2) h2.textContent = this.getTitle() || "";
        var head = this.shadowRoot && this.shadowRoot.querySelector("setting-item");
        if (head && head.classList) {
          head.classList.toggle("hidden", !this.getCollapsible());
        }
        this._updateDividers();
      }
      _updateDividers() {
        if (typeof document === "undefined" || !this.shadowRoot) return;
        var slot = this.shadowRoot.querySelector("slot");
        if (!slot || typeof slot.assignedElements !== "function") return;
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
          if (typeof divider.setDirection === "function") divider.setDirection(dividerDir);
          if (node && typeof node.setDirection === "function") node.setDirection(dividerDir);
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
          if (shouldBefore && typeof node.before === "function") node.before(divider);
          else if (shouldAfter && typeof node.after === "function") node.after(divider);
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
          if (event && typeof event.stopPropagation === "function") event.stopPropagation();
          this._toggleMenu();
        };
        this._onPointerUp = (event) => {
          var target = event && event.target;
          if (!target || target === this || (typeof this.contains === "function" && this.contains(target))) {
            return;
          }
          if (target.tagName !== "SETTING-SELECT") {
            this._closeMenu();
          }
        };
        this._onContextClick = (event) => {
          var opt = event && event.target && (event.target.closest ? event.target.closest("setting-option") : event.target);
          if (!opt || opt.tagName !== "SETTING-OPTION") return;
          if (typeof opt.getSelected === "function" && !opt.getSelected()) {
            var prev = this.querySelectorAll ? this.querySelectorAll("setting-option[is-selected]") : [];
            for (var i = 0; i < prev.length; i++) {
              if (typeof prev[i].setSelected === "function") prev[i].setSelected(false);
              else prev[i].removeAttribute("is-selected");
            }
            if (typeof opt.setSelected === "function") opt.setSelected(true);
            else opt.setAttribute("is-selected", "");
            var input = this.shadowRoot && this.shadowRoot.querySelector("input");
            if (input) input.value = opt.textContent || "";
            this._closeMenu();
            if (typeof this.dispatchEvent === "function" && typeof CustomEvent === "function") {
              this.dispatchEvent(new CustomEvent("selected", {
                bubbles: true,
                composed: true,
                detail: {
                  name: opt.textContent || "",
                  value: typeof opt.getValue === "function" ? opt.getValue() : opt.getAttribute("data-value"),
                },
              }));
            }
          }
        };
      }
      _toggleMenu() {
        var ul = this.shadowRoot && this.shadowRoot.querySelector("ul");
        if (!ul) return;
        this._open = !this._open;
        ul.classList.toggle("hidden", !this._open);
        if (this._open) {
          try {
            if (typeof getComputedStyle === "function") {
              ul.style.width = getComputedStyle(this).getPropertyValue("width");
            }
          } catch (_e) {}
          if (typeof __root.addEventListener === "function") {
            __root.addEventListener("pointerup", this._onPointerUp);
          }
        } else {
          if (ul.style) ul.style.width = "";
          if (typeof __root.removeEventListener === "function") {
            __root.removeEventListener("pointerup", this._onPointerUp);
          }
        }
      }
      _closeMenu() {
        if (!this._open) return;
        this._open = false;
        var ul = this.shadowRoot && this.shadowRoot.querySelector("ul");
        if (ul) {
          ul.classList.add("hidden");
          if (ul.style) ul.style.width = "";
        }
        if (typeof __root.removeEventListener === "function") {
          __root.removeEventListener("pointerup", this._onPointerUp);
        }
      }
      connectedCallback() {
        var btn = this.shadowRoot && this.shadowRoot.querySelector(".menu-button");
        var ul = this.shadowRoot && this.shadowRoot.querySelector("ul");
        if (btn) {
          btn.removeEventListener("click", this._onButtonClick);
          btn.addEventListener("click", this._onButtonClick);
        }
        if (ul) {
          ul.removeEventListener("click", this._onContextClick);
          ul.addEventListener("click", this._onContextClick);
        }
        this.update();
      }
      disconnectedCallback() {
        var btn = this.shadowRoot && this.shadowRoot.querySelector(".menu-button");
        var ul = this.shadowRoot && this.shadowRoot.querySelector("ul");
        if (btn) btn.removeEventListener("click", this._onButtonClick);
        if (ul) ul.removeEventListener("click", this._onContextClick);
        this._closeMenu();
      }
      getTemplate() {
        return '<div class="menu-button"><input type="text" readonly placeholder="请选择">' + CHEVRON_DOWN_SVG + '</div><ul class="hidden"><slot></slot></ul>';
      }
      getStyles() {
        return ":host{display:block;position:relative;min-width:100px;color:var(--text_primary,inherit);font-size:12px}.menu-button{display:flex;justify-content:space-between;align-items:center;height:24px;padding:0 8px;background:0 0;border:1px solid var(--border_dark,rgba(127,127,127,.35));border-radius:4px;cursor:pointer}.menu-button input{flex:1;width:0;margin-right:6px;padding:0;background:0 0;border:0;outline:0;color:var(--text_primary,inherit);cursor:pointer;overflow:hidden;text-overflow:ellipsis}.menu-button svg{width:14px;height:14px;flex-shrink:0;color:var(--icon_primary,currentColor)}ul{position:absolute;top:calc(100% + 4px);left:0;right:0;display:flex;flex-direction:column;gap:2px;max-height:var(--q-contextmenu-max-height,240px);margin:0;padding:4px;background-color:var(--blur_middle_standard,var(--bg_top_light,#fff));border:1px solid var(--border_secondary,rgba(127,127,127,.25));border-radius:6px;box-shadow:var(--shadow_bg_middle_secondary,0 6px 20px rgba(0,0,0,.16));backdrop-filter:blur(8px);list-style:none;overflow-y:auto;z-index:999}";
      }
      update() {
        var input = this.shadowRoot && this.shadowRoot.querySelector("input");
        var selected = this.querySelector ? this.querySelector("setting-option[is-selected]") : null;
        if (input) input.value = selected ? (selected.textContent || "") : "";
      }
    }

    class SettingSwitch extends Y7ntSettingBase {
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
              if (parsedUrl && parsedUrl.protocol && ll && ll.api && typeof ll.api.openExternal === "function") {
                ll.api.openExternal(value);
                return;
              }
            } catch (_e) {
              // Treat as local path
            }
          }
          var y7ntKinds = { profile: 1, plugins: 1, data: 1, bootLog: 1, logs: 1, cache: 1 };
          var hasY7ntOpen = Boolean(__root.y7nt && __root.y7nt.settings && typeof __root.y7nt.settings.openPath === "function");
          var hasLlOpen = Boolean(ll && ll.api && typeof ll.api.openPath === "function");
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
        this.removeEventListener("click", this._onClick);
        this.addEventListener("click", this._onClick);
        this.update();
      }
      disconnectedCallback() {
        this.removeEventListener("click", this._onClick);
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
        this._toggleActive = () => {
          this.setActive(!this.getActive());
        };
        this._onKeyDown = (event) => {
          if (event && event.key === "Escape" && this.getActive()) {
            if (typeof event.stopPropagation === "function") event.stopPropagation();
            if (typeof event.preventDefault === "function") event.preventDefault();
            this.setActive(false);
          }
        };
      }
      connectedCallback() {
        this.setAttribute("role", "dialog");
        this.setAttribute("aria-modal", "true");
        var closeBtn = this.shadowRoot && this.shadowRoot.querySelector(".close");
        var backdrop = this.shadowRoot && this.shadowRoot.querySelector(".modal");
        if (closeBtn) {
          closeBtn.removeEventListener("click", this._toggleActive);
          closeBtn.addEventListener("click", this._toggleActive);
        }
        if (backdrop) {
          backdrop.removeEventListener("click", this._toggleActive);
          backdrop.addEventListener("click", this._toggleActive);
        }
        if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
          document.removeEventListener("keydown", this._onKeyDown);
          document.addEventListener("keydown", this._onKeyDown);
        }
        this.update();
      }
      disconnectedCallback() {
        var closeBtn = this.shadowRoot && this.shadowRoot.querySelector(".close");
        var backdrop = this.shadowRoot && this.shadowRoot.querySelector(".modal");
        if (closeBtn) closeBtn.removeEventListener("click", this._toggleActive);
        if (backdrop) backdrop.removeEventListener("click", this._toggleActive);
        if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
          document.removeEventListener("keydown", this._onKeyDown);
        }
      }
      getTemplate() {
        return '<div class="modal"></div><div class="main"><div class="header"><div class="title"></div><span class="close" role="button" tabindex="0" aria-label="Close">' +
          CLOSE_SVG +
          '</span></div><div class="body"><slot></slot></div></div>';
      }
      getStyles() {
        return ":host{display:none;--b:var(--brand_standard,#09f);--s:var(--bg_bottom_standard,var(--fill_light_primary,#ffffff));--si:var(--fill_light_primary,#f3f4f6);--bd:var(--border_secondary,#d0d5dd);--bds:var(--border_dark,#b8c0cc);--i:var(--text_primary,#1a1d21);--i2:var(--text_secondary,#5c6470);--dg:#dc2626;--dgb:rgba(220,38,38,.36);--wa:#b45309;--wab:rgba(180,83,9,.36);--t-bg:var(--bg_bottom_standard,#ffffff);--t-fg:var(--text_primary,#1a1d21)}:host-context([q-theme=\\"dark\\"]),:host-context([data-theme=\\"dark\\"]),:host(.y7nt-theme-dark){--s:#23262b;--si:#2c3037;--bd:#3a404a;--bds:#4c5461;--i:#eef1f5;--i2:#a5adb8;--dg:#f87171;--dgb:rgba(248,113,113,.42);--wa:#fbbf24;--wab:rgba(251,191,36,.42);--t-bg:#23262b;--t-fg:#eef1f5}@media (prefers-color-scheme:dark){:host(:not(.y7nt-theme-light)){--s:#23262b;--si:#2c3037;--bd:#3a404a;--bds:#4c5461;--i:#eef1f5;--i2:#a5adb8;--dg:#f87171;--dgb:rgba(248,113,113,.42);--wa:#fbbf24;--wab:rgba(251,191,36,.42);--t-bg:#23262b;--t-fg:#eef1f5}}:host([is-active]){display:flex;justify-content:center;align-items:center;position:fixed;inset:0;z-index:5000}.modal{position:fixed;inset:0;background-color:rgba(0,0,0,.48)}.main{position:relative;display:flex;flex-direction:column;width:min(460px,90vw);max-height:85vh;background-color:var(--t-bg,var(--s,#ffffff));color:var(--t-fg,var(--i,#1a1d21));border:1px solid var(--bds);border-radius:10px;box-shadow:var(--shadow_bg_middle_primary,0 12px 36px rgba(0,0,0,.28));overflow:hidden;z-index:1}.header{position:relative;flex-shrink:0;height:36px;display:flex;align-items:center;justify-content:center;background-color:var(--si);color:var(--t-fg,var(--i));border-bottom:1px solid var(--bd)}.title{font-size:13px;font-weight:600}.close{position:absolute;right:10px;top:50%;width:18px;height:18px;display:inline-flex;align-items:center;justify-content:center;color:var(--icon_primary,currentColor);transform:translateY(-50%);cursor:pointer;border-radius:4px}.close:hover{background-color:var(--overlay_hover,rgba(127,127,127,.14))}.close svg{width:14px;height:14px}.body{flex:1;padding:16px 20px;overflow-y:auto;background-color:var(--t-bg,var(--s,#ffffff));color:var(--t-fg,var(--i,#1a1d21))}";
      }
      update() {
        var titleText = this.getTitle() || "";
        var titleEl = this.shadowRoot && this.shadowRoot.querySelector(".title");
        if (titleEl) titleEl.textContent = titleText;
        if (titleText) this.setAttribute("aria-label", titleText);
        var isActive = this.getActive();
        if (isActive && typeof syncThemeTokens === "function") {
          syncThemeTokens(this);
        }
        if (isActive && !this._wasActive) {
          this._prevFocus = (typeof document !== "undefined" && document.activeElement) || null;
          var closeBtn = this.shadowRoot && this.shadowRoot.querySelector(".close");
          if (closeBtn && typeof closeBtn.focus === "function") {
            closeBtn.focus();
          }
        } else if (!isActive && this._wasActive) {
          var prev = this._prevFocus;
          this._prevFocus = null;
          if (prev && typeof prev.focus === "function") {
            prev.focus();
          }
        }
        this._wasActive = isActive;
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
    var re = /(?:^|[#\\/?&=_-])(tray|popup|tooltip|notification|splash|blank)(?:$|[#\\/?&=_-])/i;
    return re.test(hash) || re.test(pathname);
  }

  function hasVueListeners() {
    if (vueMountListeners.size > 0 || vueUnmountListeners.size > 0) return true;
    var found = false;
    registryEntries.forEach(function (entry) {
      if (found || !entry || !entry.module) return;
      if (
        typeof entry.module.onVueComponentMount === "function" ||
        typeof entry.module.onVueComponentUnmount === "function"
      ) {
        found = true;
      }
    });
    return found;
  }

  function safeFindHostElement(node) {
    var HtmlCtor = typeof __root.HTMLElement === "function" ? __root.HTMLElement : null;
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
    if (el.classList && typeof el.classList.add === "function") {
      el.classList.add("vue-component");
    }
    return el;
  }

  function spliceVueComponent(el, component) {
    if (!el || !Array.isArray(el.__VUE__)) return;
    var idx = el.__VUE__.indexOf(component);
    if (idx >= 0) el.__VUE__.splice(idx, 1);
    if (el.__VUE__.length === 0 && el.classList && typeof el.classList.remove === "function") {
      el.classList.remove("vue-component");
    }
  }

  function dispatchVueMount(component) {
    vueMountListeners.forEach(function (fn) {
      if (typeof fn !== "function") return;
      try {
        fn(component);
      } catch (err) {
        if (typeof console !== "undefined" && console.error) {
          console.error("[Y7NT renderer] vueMount listener failed:", err);
        }
      }
    });
    registryEntries.forEach(function (entry) {
      var fn = entry && entry.module && entry.module.onVueComponentMount;
      if (typeof fn === "function" && !vueMountListeners.has(fn)) {
        try {
          fn(component);
        } catch (err) {
          if (typeof console !== "undefined" && console.error) {
            console.error("[Y7NT renderer] onVueComponentMount failed:", entry.slug, err);
          }
        }
      }
    });
  }

  function dispatchVueUnmount(component) {
    vueUnmountListeners.forEach(function (fn) {
      if (typeof fn !== "function") return;
      try {
        fn(component);
      } catch (err) {
        if (typeof console !== "undefined" && console.error) {
          console.error("[Y7NT renderer] vueUnmount listener failed:", err);
        }
      }
    });
    registryEntries.forEach(function (entry) {
      var fn = entry && entry.module && entry.module.onVueComponentUnmount;
      if (typeof fn === "function" && !vueUnmountListeners.has(fn)) {
        try {
          fn(component);
        } catch (err) {
          if (typeof console !== "undefined" && console.error) {
            console.error("[Y7NT renderer] onVueComponentUnmount failed:", entry.slug, err);
          }
        }
      }
    });
  }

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
    if (typeof __root.Proxy !== "function") return false;
    var NativeProxy = __root.Proxy;
    var wrappedProxy = new NativeProxy(NativeProxy, {
      construct: function (target, argArray, newTarget) {
        if (hasVueListeners()) {
          var first = argArray && argArray[0];
          var comp = first && first._;
          if (comp && typeof comp.uid === "number" && comp.uid >= 0) {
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
  // 3. Y7NT v0.10.2 Settings UI (3-page: Y7NT 信息 + 插件管理 + 插件商店)
  // -------------------------------------------------------------------------

  var PERM_INFO = {
    "fs:plugin-data": ["safe", "插件数据目录", "读写插件自身数据目录"],
    "storage:global": ["safe", "全局配置存储", "读写非账号隔离全局配置"],
    "window:observe": ["safe", "窗口观察", "监听窗口创建与生命周期（只读）"],
    "preload:register": ["safe", "Preload 注册", "注入受限 preload 脚本"],
    "scheme:register": ["safe", "自定义协议", "注册隔离的自定义资源协议"],
    "ipc:observe": ["safe", "IPC 观察", "只读观察 IPC 消息事件"],
    "ipc:transform": ["elevated", "IPC 拦截修改", "拦截并修改 QQ 进程间 IPC 消息"],
    "window:control": ["elevated", "窗口控制", "调整 QQ 窗口置顶、尺寸与样式"],
    "network:external": ["elevated", "外部网络访问", "向外部地址发起 HTTP/WS 请求"],
    "router:http": ["elevated", "本地 HTTP 路由", "暴露受 Token 保护的本地 HTTP API"],
    "router:ws": ["elevated", "本地 WebSocket 路由", "暴露本地 WebSocket 推送通道"],
    "storage:account": ["elevated", "账号隔离存储", "按登录账号哈希隔离读写数据"],
    "native:read": ["kernel", "内核只读访问", "读取底层 wrapper.node 内核状态（高风险）"],
    "native:listener": ["kernel", "内核事件监听", "挂载底层内核事件监听器（高风险）"],
    "native:service": ["kernel", "内核服务调用", "调用底层内核服务 / Bot 动作（最高风险）"],
  };

  function getPermMeta(perm) {
    if (Object.prototype.hasOwnProperty.call(PERM_INFO, perm)) {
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
    var p = typeof prefix === "string" ? prefix.trim() : "";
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
    if (y && typeof y.invoke === "function") {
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
    return typeof num === "number" && Number.isFinite(num) ? num.toFixed(1) : "—";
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
    if (typeof raw === "string") s = raw.trim();
    else if (raw && typeof raw === "object") {
      if (typeof raw.url === "string") s = raw.url.trim();
      else if (typeof raw.repo === "string") s = raw.repo.trim();
    }
    if (!s) return "";
    if (/^https?:\\/\\//i.test(s)) return s;
    if (/^[a-zA-Z0-9_.-]+\\/[a-zA-Z0-9_.-]+$/.test(s)) return "https://github.com/" + s;
    return "";
  }

  function normalizeThumbUrl(raw) {
    if (typeof raw !== "string") return "";
    var s = raw.trim();
    if (!s) return "";
    if (/^(?:local|y7nt|file|https?):\\/\\//i.test(s) || /^data:image\\//i.test(s)) return s;
    return "";
  }

  function formatAuthorsText(raw) {
    if (typeof raw === "string") return raw.trim();
    if (!isA(raw)) return "";
    var names = [];
    for (var i = 0; i < raw.length; i++) {
      var item = raw[i];
      if (typeof item === "string" && item.trim()) names.push(item.trim());
      else if (item && typeof item === "object" && typeof item.name === "string" && item.name.trim()) {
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
        disabled: Boolean(p.disabled),
        pendingDelete: Boolean(p.pendingDelete),
        incompatible: Boolean(p.incompatible),
        calls: lat ? (lat.calls ?? lat.count ?? 0) : 0,
        avgMs: lat ? (lat.avgMs ?? lat.meanMs) : null,
        maxMs: lat ? (lat.maxMs ?? lat.peakMs) : null,
        slowCalls: lat && typeof lat.slowCalls === "number" ? lat.slowCalls : 0,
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
      settingsUiBytes: typeof perf.settingsUiBytes === "number" ? perf.settingsUiBytes : null,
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
      typeof __root.navigator.clipboard.writeText === "function"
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
      var ok = typeof document.execCommand === "function" ? document.execCommand("copy") : false;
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
        var qt = typeof n.getAttribute === "function" ? (n.getAttribute("q-theme") || n.getAttribute("data-theme") || "") : "";
        if (qt === "dark") return true;
        if (qt === "light") return false;
        if (n.classList && typeof n.classList.contains === "function") {
          if (n.classList.contains("y7nt-theme-dark") || n.classList.contains("dark")) return true;
          if (n.classList.contains("y7nt-theme-light") || n.classList.contains("light")) return false;
        }
        n = n.parentElement;
      }
    }
    if (typeof __root.matchMedia === "function") {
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
    if (targetEl.classList && typeof targetEl.classList.toggle === "function") {
      targetEl.classList.toggle("y7nt-theme-dark", dark === true);
      targetEl.classList.toggle("y7nt-theme-light", dark === false);
    }
    var style = targetEl.style;
    if (!style || typeof style.setProperty !== "function") return;
    var cs = null;
    if (panel && typeof getComputedStyle === "function") {
      try { cs = getComputedStyle(panel); } catch (_e) { cs = null; }
    }
    var solidBg = "";
    if (cs && typeof cs.getPropertyValue === "function") {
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
    if (typeof document === "undefined" || typeof document.createElement !== "function") return null;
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
    var host = (document.body && typeof document.body.appendChild === "function" && document.body)
      || (mountedTabs.settingView && typeof mountedTabs.settingView.appendChild === "function" && mountedTabs.settingView)
      || (mountedTabs.settingTab && typeof mountedTabs.settingTab.appendChild === "function" && mountedTabs.settingTab)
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
    if (rec.el && typeof rec.el.remove === "function") {
      rec.el.remove();
    } else if (rec.el && rec.el.parentElement && typeof rec.el.parentElement.removeChild === "function") {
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
    if (rec.el && rec.el.classList) rec.el.classList.add("is-leaving");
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
    var duration = (opts && typeof opts.durationMs === "number" && opts.durationMs > 0) ? opts.durationMs : 3800;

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
    var store = {
      state: null,
      perf: null,
      plugins: [],
      sessionInstalled: new Map(),
      pendingRestartSlugs: new Set(),
      restartMsg: "",
      errorMsg: "",
      marketEntries: [],
      marketUpdates: [],
      marketSettings: {
        autoCheckUpdates: true,
        mirrorPreset: "direct",
        mirrorPrefix: "",
        autoFallbackMirror: true,
      },
      marketActiveMirror: "",
      marketFallbackUsed: false,
      marketLastSyncedAt: "",
      marketLoaded: false,
      marketError: "",
      marketLoading: false,
    };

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
      if (!api || typeof api.getState !== "function") {
        store.errorMsg = "settings IPC 不可用";
        notify();
        return Promise.resolve();
      }
      store.errorMsg = "";
      return api.getState().then(function (state) {
        if (!state) return;
        store.state = state;
        store.plugins = isA(state.plugins) ? state.plugins.slice() : [];
        if (state.perf) {
          store.perf = state.perf;
          notify();
        } else {
          store.perf = null;
          notify();
          var perfApi = __root.y7nt && __root.y7nt.perf;
          if (perfApi && typeof perfApi.getMetrics === "function") {
            Promise.resolve(perfApi.getMetrics()).then(function (metrics) {
              if (metrics) {
                store.perf = metrics;
                notify();
              }
            }).catch(function () {});
          }
        }
      }).catch(function (err) {
        showToast("danger", "读取状态失败: " + (err && err.message ? err.message : String(err)));
      });
    }

    function applyConfigPatch(patch, switchEl, prevActive, restartHint) {
      var api = __root.y7nt && __root.y7nt.settings;
      if (!api || typeof api.updateConfig !== "function") {
        safeToggleAttr(switchEl, ACT, prevActive);
        showToast("danger", "当前环境不支持在线修改配置（updateConfig 不可用）");
        return;
      }
      Promise.resolve(api.updateConfig(patch)).then(function (res) {
        if (res && res.ok === false) {
          safeToggleAttr(switchEl, ACT, prevActive);
          showToast("danger", "保存失败: " + (res.error || "未知错误"));
          return;
        }
        if (restartHint || (res && res.restartRequired)) {
          showRestartBanner("策略已保存，重启 QQ 后生效");
          showToast("warn", "策略已保存，重启 QQ 后生效");
        } else {
          showToast("ok", "策略已保存并生效");
        }
        void refreshState();
      }).catch(function (err) {
        safeToggleAttr(switchEl, ACT, prevActive);
        showToast("danger", "保存失败: " + (err && err.message ? err.message : String(err)));
      });
    }

    function togglePlugin(plugin, nextEnabled) {
      var prevDisabled = Boolean(plugin.disabled);
      plugin.disabled = !nextEnabled;
      notify();
      var api = __root.y7nt && __root.y7nt.settings;
      if (!api || typeof api.togglePlugin !== "function") return;
      Promise.resolve(api.togglePlugin(plugin.slug, nextEnabled)).then(function (res) {
        if (res && res.ok) {
          store.pendingRestartSlugs.add(plugin.slug);
          var msg = (nextEnabled ? "已启用 " : "已禁用 ") + (plugin.name || plugin.slug) + "，重启 QQ 后生效";
          showRestartBanner(msg);
          showToast("ok", msg);
        } else {
          plugin.disabled = prevDisabled;
          notify();
          showToast("danger", "切换失败: " + ((res && res.error) || "未知错误"));
        }
      }).catch(function (err) {
        plugin.disabled = prevDisabled;
        notify();
        showToast("danger", "切换失败: " + (err && err.message ? err.message : String(err)));
      });
    }

    function installFromFile(file) {
      if (!file) return;
      var bridge = __root.y7nt;
      var pathGetter =
        (bridge && typeof bridge.getPathForFile === "function" && bridge.getPathForFile) ||
        (bridge && bridge.webUtils && typeof bridge.webUtils.getPathForFile === "function" && bridge.webUtils.getPathForFile);
      var filePath = pathGetter ? pathGetter(file) : "";
      if (!filePath) {
        showToast("danger", "无法解析文件路径（需要 Electron webUtils.getPathForFile）");
        return;
      }
      if (!bridge || !bridge.settings || typeof bridge.settings.installPlugin !== "function") return;
      Promise.resolve(bridge.settings.installPlugin(filePath)).then(function (res) {
        if (res && res.ok) {
          if (res.slug) {
            store.pendingRestartSlugs.add(res.slug);
            store.sessionInstalled.set(res.slug, {
              version: res.version || "0.0.0",
              needsApproval: Boolean(res.requiresApproval),
            });
          }
          var msg = "已安装 " + (res.name || res.slug) + "，重启 QQ 后生效";
          showRestartBanner(msg);
          showToast("ok", msg);
          void refreshState().then(function () {
            maybePromptApprovalAfterInstall(res);
          });
        } else {
          showToast("danger", "安装失败: " + ((res && res.error) || "无效插件包"));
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
          store.pendingRestartSlugs.add(id);
          var prevSess = store.sessionInstalled.get(id);
          store.sessionInstalled.set(id, {
            version: version || (prevSess && prevSess.version) || "0.0.0",
            needsApproval: false,
          });
          var idx = findPluginIndex(id);
          if (idx >= 0) {
            store.plugins[idx] = Object.assign({}, store.plugins[idx], {
              permissionStatus: "approved",
              missingPermissions: [],
              addedPermissions: [],
              pendingRestart: true,
            });
          }
          if (res.requiresRestart) {
            showRestartBanner("已授权 " + id + "，重启 QQ 后生效");
            showToast("ok", "已授权 " + id + "，重启 QQ 后生效");
          } else {
            showToast("ok", "已授权 " + id);
          }
          notify();
          void refreshState();
        } else {
          showToast("danger", "授权失败: " + ((res && res.error) || "未知错误"));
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
          store.pendingRestartSlugs.add(id);
          store.sessionInstalled.delete(id);
          var idx = findPluginIndex(id);
          if (idx >= 0) {
            var cur = store.plugins[idx];
            var hasReq = isA(cur.requestedPermissions) && cur.requestedPermissions.length > 0;
            store.plugins[idx] = Object.assign({}, cur, {
              permissionStatus: hasReq ? "pending-approval" : cur.permissionStatus,
              pendingRestart: true,
            });
          }
          if (res.requiresRestart) {
            showRestartBanner("已撤销 " + id + " 权限，重启 QQ 后生效");
            showToast("info", "已撤销 " + id + " 权限，重启 QQ 后生效");
          } else {
            showToast("info", "已撤销 " + id + " 权限");
          }
          notify();
          void refreshState();
        } else {
          showToast("danger", "撤销失败: " + ((res && res.error) || "未知错误"));
        }
        return res;
      }).catch(function (err) {
        fail("撤销失败", err);
        return { ok: false };
      });
    }

    function disableConflicts(vnextId) {
      return invokeBridge("settings", "disableConflicts", "y7nt:settings:disableConflicts", vnextId).then(function (res) {
        if (res && res.ok) {
          showRestartBanner("已停用与 " + vnextId + " 冲突的旧插件，重启 QQ 后生效");
          showToast("ok", "已停用冲突旧插件，重启 QQ 后生效");
          void refreshState();
        } else {
          showToast("danger", "停用冲突插件失败: " + ((res && res.error) || "未知错误"));
        }
        return res;
      }).catch(function (err) {
        fail("停用冲突插件失败", err);
        return { ok: false };
      });
    }

    function setPluginConfig(id, key, value) {
      return invokeBridge("settings", "setPluginConfig", "y7nt:settings:setPluginConfig", id, key, value).then(function (res) {
        if (res && res.ok === false) {
          showToast("danger", "保存配置失败: " + (res.error || "未知错误"));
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
      store.marketLoading = true;
      store.marketError = "";
      notify();
      var ch = forceRefresh ? "y7nt:market:refresh" : "y7nt:market:list";
      var m = forceRefresh ? "refresh" : "list";
      return invokeBridge("market", m, ch, m === "refresh" ? { force: true } : undefined).then(function (res) {
        store.marketLoading = false;
        if (!res || res.ok === false) {
          store.marketError = (res && res.error) || "market-unavailable";
          store.marketEntries = [];
          if (forceRefresh) showToast("danger", "刷新失败: " + store.marketError);
        } else {
          store.marketEntries = isA(res.entries) ? res.entries : (isA(res.plugins) ? res.plugins : (isA(res) ? res : []));
          var om = res.official || {};
          store.marketActiveMirror = res.usedMirror || om.usedMirror || "";
          store.marketFallbackUsed = Boolean(res.fallbackUsed || om.fallbackUsed);
          var d = new Date();
          var hh = String(d.getHours()).padStart(2, "0");
          var mm = String(d.getMinutes()).padStart(2, "0");
          store.marketLastSyncedAt = hh + ":" + mm;
          store.marketLoaded = true;
          if (forceRefresh) showToast("ok", "刷新完成（共 " + store.marketEntries.length + " 项）");
        }
        notify();
      }).catch(function (err) {
        store.marketLoading = false;
        store.marketError = err && err.message ? err.message : String(err);
        if (forceRefresh) showToast("danger", "刷新失败: " + store.marketError);
        notify();
      });
    }

    function normalizeMarketSettingsObj(s) {
      var prev = store.marketSettings;
      var mp = typeof s.mirrorPrefix === "string" ? s.mirrorPrefix : prev.mirrorPrefix;
      return {
        autoCheckUpdates: s.autoCheckUpdates !== undefined ? Boolean(s.autoCheckUpdates) : prev.autoCheckUpdates !== false,
        mirrorPreset: s.mirrorPreset || (typeof s.mirrorPrefix === "string" ? inferMirrorPreset(mp) : prev.mirrorPreset) || "direct",
        mirrorPrefix: mp || "",
        autoFallbackMirror: s.autoFallbackMirror !== undefined ? Boolean(s.autoFallbackMirror) : prev.autoFallbackMirror !== false,
      };
    }

    function loadMarketSettings() {
      return invokeBridge("market", "getSettings", "y7nt:market:getSettings").then(function (res) {
        if (res && res.ok !== false) {
          store.marketSettings = normalizeMarketSettingsObj(res.settings || res);
          notify();
        }
      }).catch(function () {});
    }

    function saveMarketSettings(patch) {
      return invokeBridge("market", "setSettings", "y7nt:market:setSettings", patch).then(function (res) {
        if (res && res.ok !== false) {
          store.marketSettings = normalizeMarketSettingsObj(res.settings || patch);
          showToast("ok", "镜像设置已保存");
        } else {
          showToast("danger", "保存商店设置失败: " + ((res && res.error) || "未知错误"));
        }
        notify();
      }).catch(function () {
        showToast("danger", "保存商店设置失败");
      });
    }

    function checkMarketUpdates(force) {
      return invokeBridge("market", "checkUpdates", "y7nt:market:checkUpdates", { force: Boolean(force) }).then(function (res) {
        if (res && res.ok !== false) {
          store.marketUpdates = isA(res.updates) ? res.updates : (isA(res) ? res : []);
          if (force) {
            if (store.marketUpdates.length > 0) {
              showToast("info", "发现 " + store.marketUpdates.length + " 个官方仓库插件可更新");
            } else {
              showToast("ok", "未发现更新，所有插件均为最新版");
            }
          }
          notify();
        } else if (force) {
          showToast("danger", "检查更新失败: " + ((res && res.error) || "未知错误"));
        }
      }).catch(function (err) {
        if (force) fail("检查更新失败", err);
      });
    }

    function fail(prefix, e) { showToast("danger", prefix + ": " + (e && e.message ? e.message : String(e))); }

    function installFromMarket(entry) {
      var targetId = entry && typeof entry.id === "string" ? entry.id : String(entry || "");
      return invokeBridge("market", "install", "y7nt:market:install", targetId).then(function (res) {
        if (res && res.ok) {
          var installedId = res.id || res.slug || targetId;
          var installedVer = res.version || (entry && entry.version) || "0.0.0";
          var entryTier = entry && (entry.tier === "elevated" || entry.tier === "kernel") ? entry.tier : undefined;
          var reqPerms = res.requiredPermissions || (entry && entry.permissions) || [];
          var needsApproval = Boolean(res.requiresApproval || (entryTier && reqPerms.length > 0));
          store.pendingRestartSlugs.add(installedId);
          store.sessionInstalled.set(installedId, {
            version: installedVer,
            needsApproval: needsApproval,
            tier: res.permissionTier || entryTier || "elevated",
            permissions: reqPerms,
            added: res.addedPermissions || [],
          });
          var idx = findPluginIndex(installedId);
          var syncedRecord = Object.assign({}, idx >= 0 ? store.plugins[idx] : {}, {
            slug: installedId,
            name: (entry && entry.name) || (idx >= 0 ? store.plugins[idx].name : installedId),
            version: installedVer,
            pluginFormat: (idx >= 0 && store.plugins[idx].pluginFormat) || ((entry && (entry.source || "official") === "official") ? "vnext" : "v4"),
            permissionTier: res.permissionTier || entryTier || (idx >= 0 ? store.plugins[idx].permissionTier : "safe"),
            permissionStatus: needsApproval ? "pending-approval" : "approved",
            requestedPermissions: reqPerms,
            missingPermissions: needsApproval ? reqPerms : [],
            addedPermissions: res.addedPermissions || [],
            pendingRestart: true,
          });
          if (idx >= 0) store.plugins[idx] = syncedRecord;
          else store.plugins.push(syncedRecord);
          if (isA(store.marketUpdates) && store.marketUpdates.length > 0) {
            store.marketUpdates = store.marketUpdates.filter(function (u) {
              return !u || u.id !== installedId || compareSemver(u.latestVersion, installedVer) > 0;
            });
          }
          var msg = "已从商店安装 " + ((entry && entry.name) || installedId) + "，重启 QQ 后生效";
          showRestartBanner(msg);
          showToast("ok", msg);
          notify();
          void refreshState().then(function () {
            maybePromptApprovalAfterInstall({
              slug: installedId,
              name: (entry && entry.name) || installedId,
              version: installedVer,
              requiresApproval: needsApproval,
              permissionTier: res.permissionTier || entryTier,
              requiredPermissions: reqPerms,
              addedPermissions: res.addedPermissions,
            });
          });
          void checkMarketUpdates(false);
        } else {
          showToast("danger", "安装失败: " + ((res && res.error) || "未知错误"));
        }
        return res;
      }).catch(function (err) {
        fail("安装失败", err);
        return { ok: false };
      });
    }

    function deletePlugin(slug, removeData) {
      var api = __root.y7nt && __root.y7nt.settings;
      if (!api || typeof api.deletePlugin !== "function") return;
      Promise.resolve(api.deletePlugin(slug, removeData)).then(function (res) {
        if (res && res.ok) {
          store.pendingRestartSlugs.add(slug);
          var idx = findPluginIndex(slug);
          if (idx >= 0) store.plugins[idx].pendingDelete = true;
          var msg = "已标记删除 " + slug + "，重启 QQ 后生效";
          showRestartBanner(msg);
          showToast("warn", msg);
          void refreshState();
        } else {
          showToast("danger", "删除失败: " + ((res && res.error) || "未知错误"));
        }
      }).catch(function (err) {
        fail("删除失败", err);
      });
    }

    function copyRouterToken(labelEl) {
      var api = __root.y7nt && __root.y7nt.settings;
      if (!api || typeof api.getRouterToken !== "function") return;
      Promise.resolve(api.getRouterToken()).then(function (token) {
        if (!token) {
          showToast("danger", "Router 尚未就绪或无可用 Token");
          return;
        }
        copyTextToClipboard(String(token)).then(function (ok) {
          showToast(ok ? "ok" : "danger", ok ? "Bearer Token 已复制到剪贴板" : "复制失败，请检查剪贴板权限");
          if (labelEl) {
            labelEl.textContent = ok ? "已复制" : "复制失败";
            if (typeof setTimeout === "function") {
              setTimeout(function () { labelEl.textContent = "复制 Token"; }, 1800);
            }
          }
        });
      });
    }

    function openPath(kind) {
      var api = __root.y7nt && __root.y7nt.settings;
      if (api && typeof api.openPath === "function") {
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
        restartBanner.bar.classList.add("is-visible");
      } else {
        restartBanner.bar.classList.remove("is-visible");
      }
      if (noticeBanner && noticeBanner.bar && noticeBanner.bar.classList) {
        noticeBanner.bar.classList.remove("is-visible");
      }
    }

    return {
      store: store,
      subscribe: function (fn) { listeners.push(fn); },
      refreshState: refreshState,
      applyConfigPatch: applyConfigPatch,
      togglePlugin: togglePlugin,
      installFromFile: installFromFile,
      deletePlugin: deletePlugin,
      grantPermissions: grantPermissions,
      revokePermissions: revokePermissions,
      disableConflicts: disableConflicts,
      setPluginConfig: setPluginConfig,
      loadMarketList: loadMarketList,
      loadMarketSettings: loadMarketSettings,
      saveMarketSettings: saveMarketSettings,
      checkMarketUpdates: checkMarketUpdates,
      installFromMarket: installFromMarket,
      setApprovalHandler: function (fn) { approvalHandler = fn; },
      openApprovalModal: openApprovalModal,
      copyRouterToken: copyRouterToken,
      copyDiagnostics: copyDiagnostics,
      showNotice: showNotice,
      showToast: showToast,
      openPath: openPath,
      syncBanners: syncBanners,
    };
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
    securityPill.style.display = "none";
    var kernelWarnPill = el("span", BG + "danger y7nt-badge-shield");
    kernelWarnPill.style.display = "none";
    kernelWarnPill.innerHTML = WARNING_SVG;
    ap(kernelWarnPill, el("span", "", "内核权限已授权"));
    var wrapperPill = el("span", "y7nt-badge", "wrapper: ...");
    var milkyPill = el("span", "y7nt-badge", "OneBot v11: 推荐");
    ap(heroPills, versionPill, securityPill, kernelWarnPill, wrapperPill, milkyPill);
    ap(hero, heroPills);
    ap(root, hero);

    // 2. Persistent restart banner (transient messages use floating Toast)
    var restartBanner = makeBanner("", WARNING_SVG);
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

    function makePolicyRow(title, desc, key, buildPatch, restartHint, defaultVal) {
      var row = el("div", "y7nt-policy-row");
      var text = el("div", "y7nt-policy-text");
      ap(text, el("div", "y7nt-policy-title", title), el("div", "y7nt-policy-desc", desc));
      var sw = el("setting-switch");
      sa(sw, "data-config-key", key);
      safeToggleAttr(sw, ACT, Boolean(defaultVal));
      on(sw, "click", function () {
        var prev = sw.hasAttribute(ACT);
        var next = !prev;
        safeToggleAttr(sw, ACT, next);
        ctrl.applyConfigPatch(buildPatch(next), sw, prev, restartHint);
      });
      ap(row, text, sw);
      ap(policyList, row);
      return sw;
    }

    var safeModeSw = makePolicyRow(
      "安全模式（零内核触碰 / 零端口 / 最低风控面）",
      "关闭 wrapper.node 挂钩与本地 Bot HTTP 端口；切换后需重启 QQ 生效",
      "securityProfile",
      function (next) { return { securityProfile: next ? "safe" : "bot" }; },
      true,
      true,
    );
    var perfBoostSw = makePolicyRow(
      "性能加速（轻量窗口跳过注入 / 分帧加载 / 后台节流）",
      "在托盘/浮窗/提示窗跳过重型脚本，并将渲染插件按每帧 4 个分片懒加载",
      "perfBoost",
      function (next) { return { perfBoost: Boolean(next) }; },
      true,
      true,
    );
    var autoThrottleSw = makePolicyRow(
      "慢插件自动熔断保护（连续阻塞 >25ms 自动隔离）",
      "监控插件 IPC/Hook 阻塞时长，连续超过阈值时自动隔离避免主线程卡顿",
      "autoThrottleSlowPlugins",
      function (next) { return { autoThrottleSlowPlugins: Boolean(next) }; },
      false,
      true,
    );
    var cssBoostSw = makePolicyRow(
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
    var refresh = makeBtn("y7nt-btn", REFRESH_SVG, "刷新");
    on(openPlugins.btn, "click", function () { ctrl.openPath("plugins"); });
    on(openData.btn, "click", function () { ctrl.openPath("data"); });
    on(openLog.btn, "click", function () { ctrl.openPath("bootLog"); });
    on(exportDiag.btn, "click", function () { ctrl.copyDiagnostics(); });
    on(refresh.btn, "click", function () { void ctrl.refreshState(); });
    ap(leftActions, openPlugins.btn, openData.btn, openLog.btn, exportDiag.btn);
    ap(actionsStrip, leftActions, refresh.btn);
    ap(root, actionsStrip);

    function renderPerf(perf) {
      perfTbody.textContent = "";
      if (!perf || typeof perf !== "object") {
        lagVal.textContent = "暂无采样数据";
        preloadVal.textContent = "暂无采样数据";
        lazyVal.textContent = (__bootMeta && __bootMeta.settingsUiLazy) ? "已启用（按需加载）" : "内联模式";
        perfTableWrap.style.display = "none";
        perfEmpty.style.display = "block";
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
        typeof perf.preloadBundleBytes === "number" ? perf.preloadBundleBytes
        : typeof perf.preloadSizeBytes === "number" ? perf.preloadSizeBytes
        : null;
      if (typeof perf.preloadBundleKb === "number" && Number.isFinite(perf.preloadBundleKb)) {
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
        perfTableWrap.style.display = "none";
        perfEmpty.style.display = "block";
        return;
      }

      perfTableWrap.style.display = "block";
      perfEmpty.style.display = "none";
      for (var i = 0; i < rawPlugins.length; i++) {
        var row = rawPlugins[i] || {};
        var tr = el("tr");
        ap(tr, el("td", "y7nt-kv-val", row.slug || row.name || "unknown"));
        var calls = typeof row.calls === "number" ? row.calls : (typeof row.count === "number" ? row.count : 0);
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
          "Electron " + (v.electron || "?") +
          " · Chromium " + (v.chrome || "?") +
          " · Node " + (v.node || "?");
        profileLink.textContent = state.profile || "";
        sa(profileLink, "data-value", "profile");

        var securityProfile = state.securityProfile !== undefined ? state.securityProfile : cfg.securityProfile;
        var isSafeMode = securityProfile === "safe";
        var permsObj = state.permissions && typeof state.permissions === "object" ? state.permissions : null;
        var kernelActive = Boolean(permsObj && permsObj.kernelGrantsActive);
        kernelWarnPill.style.display = "none";
        if (kernelActive) {
          var kernelHooked = Boolean(state.wrapperHooked || state.sessionAttached);
          securityPill.style.display = "inline-flex";
          securityPill.className = BG + "danger y7nt-badge-shield";
          securityPill.textContent = "";
          securityPill.innerHTML = WARNING_SVG;
          ap(securityPill, el("span", "", kernelHooked ? "内核模式 · 已授权插件" : "内核权限已授权 · 重启后生效"));
          if (isSafeMode) {
            wrapperPill.style.display = "none";
            wrapperPill.textContent = "";
          } else {
            wrapperPill.style.display = "inline-flex";
            wrapperPill.textContent = state.wrapperHooked ? "wrapper: 已挂钩" : "wrapper: 未挂钩";
            wrapperPill.className = "y7nt-badge " + (state.wrapperHooked ? "y7nt-badge-ok" : "y7nt-badge-warn");
          }
        } else if (isSafeMode) {
          securityPill.style.display = "inline-flex";
          securityPill.className = BG + "ok y7nt-badge-shield";
          securityPill.textContent = "";
          securityPill.innerHTML = SHIELD_SVG;
          ap(securityPill, el("span", "", "安全模式 · 零内核触碰"));
          wrapperPill.style.display = "none";
          wrapperPill.textContent = "";
        } else if (securityProfile === "bot") {
          securityPill.style.display = "inline-flex";
          securityPill.className = BG + "brand y7nt-badge-shield";
          securityPill.textContent = "";
          securityPill.innerHTML = BOT_SVG;
          ap(securityPill, el("span", "", "内核/Bot 模式"));
          wrapperPill.style.display = "inline-flex";
          wrapperPill.textContent = state.wrapperHooked ? "wrapper: 已挂钩" : "wrapper: 未挂钩";
          wrapperPill.className = "y7nt-badge " + (state.wrapperHooked ? "y7nt-badge-ok" : "y7nt-badge-warn");
        } else {
          securityPill.style.display = "none";
          securityPill.textContent = "";
          wrapperPill.style.display = "inline-flex";
          wrapperPill.textContent = state.wrapperHooked ? "wrapper: 已挂钩" : "wrapper: 未挂钩";
          wrapperPill.className = "y7nt-badge " + (state.wrapperHooked ? "y7nt-badge-ok" : "y7nt-badge-warn");
        }

        var mCount = typeof state.milkyActionsCount === "number" ? state.milkyActionsCount : 0;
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

        // Render Permissions Ledger
        var grants = permsObj && isA(permsObj.grants) ? permsObj.grants : [];
        permList.textContent = "";
        if (grants.length === 0) {
          permList.style.display = "none";
          permEmpty.style.display = "block";
        } else {
          permList.style.display = "flex";
          permEmpty.style.display = "none";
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
        safeToggleAttr(safeModeSw, ACT, isSafeMode);
        safeToggleAttr(perfBoostSw, ACT, Boolean(perfBoostVal));
        safeToggleAttr(autoThrottleSw, ACT, Boolean(autoThrottleVal));
        safeToggleAttr(cssBoostSw, ACT, Boolean(cssBoostVal));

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
    statPendingApproval.wrap.style.display = "none";
    var statPending = makeStat("待重启", "");
    ap(headerMain, statStrip);

    var headerCta = el("div", "y7nt-plugins-header-cta");
    var installBtnObj = makeBtn(BT + "primary", UPLOAD_SVG, "安装本地插件");
    var fileInput = el("input");
    fileInput.type = "file";
    fileInput.accept = ".zip,.json";
    fileInput.style.display = "none";
    ap(headerCta, installBtnObj.btn, el("span", "y7nt-plugins-hint", "支持 .zip / manifest.json · 可拖拽至此"), fileInput);

    ap(header, headerMain, headerCta);
    ap(root, header);

    // 2. Persistent banners (transient messages use floating Toast)
    var restartBanner = makeBanner("", WARNING_SVG);
    var conflictBanner = el("div", "y7nt-banner");
    sa(conflictBanner, "data-banner", "conflicts");
    var conflictMain = el("div", "y7nt-banner-main");
    ap(conflictMain, svgSpan("", WARNING_SVG));
    var conflictText = el("span", "", "");
    ap(conflictMain, conflictText);
    var conflictBtn = makeBtn(BT + "sm", "", "一键停用旧插件");
    var activeConflictVnextIds = [];
    on(conflictBtn.btn, "click", function () {
      for (var ci = 0; ci < activeConflictVnextIds.length; ci++) {
        void ctrl.disableConflicts(activeConflictVnextIds[ci]);
      }
    });
    ap(conflictBanner, conflictMain, conflictBtn.btn);
    ap(root, restartBanner.bar, conflictBanner);

    var expandedConfigs = new Set();

    // 3. Search & Segmented Filter Toolbar
    var toolbar = el("div", "y7nt-toolbar");
    var searchBox = el("div", "y7nt-search-box");
    ap(searchBox, svgSpan("y7nt-search-icon", SEARCH_SVG));
    var searchInput = el("input", "y7nt-search-input");
    searchInput.type = "search";
    sa(searchInput, "placeholder", "搜索插件名称、slug 或描述...");
    sa(searchInput, "aria-label", "搜索插件");
    var searchClear = el("button", "y7nt-search-clear");
    searchClear.type = "button";
    sa(searchClear, "type", "button");
    sa(searchClear, "aria-label", "清空搜索");
    searchClear.innerHTML = CLEAR_SVG;
    ap(searchBox, searchInput, searchClear);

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
        if (key === filterMode) pill.classList.add(ACT);
        ap(pill, el("span", "", label));
        var countEl = el("span", "y7nt-filter-count", "0");
        ap(pill, countEl);
        on(pill, "click", function () {
          filterMode = key;
          syncFilterPills();
          renderList();
        });
        ap(filterBar, pill);
        filterButtons[key] = { pill: pill, count: countEl };
      })(filterDefs[fi][0], filterDefs[fi][1]);
    }

    ap(toolbar, searchBox, filterBar);
    ap(root, toolbar);

    // 4. Plugin Card List
    var listEl = el("div", "y7nt-plugin-list");
    ap(root, listEl);

    // 5. Refined Delete Confirmation Modal
    var deleteModal = el("setting-modal");
    sa(deleteModal, "data-title", "删除插件");
    var modalBody = el("div", "y7nt-modal-body");
    ap(modalBody, el("div", "", "确定要标记删除以下插件？重启 QQ 后生效。"));
    var modalTarget = el("div", "y7nt-modal-target");
    var modalTargetName = el("strong", "", "");
    var modalTargetSep = el("span", "", " ");
    var modalTargetSlug = el("code", "", "");
    ap(modalTarget, modalTargetName, modalTargetSep, modalTargetSlug);
    var deleteDataRow = el("div", "y7nt-modal-row");
    ap(deleteDataRow, el("span", "", "同时删除该插件的数据目录"));
    var deleteDataSwitch = el("setting-switch");
    on(deleteDataSwitch, "click", function () {
      var nextActive = !deleteDataSwitch.hasAttribute(ACT);
      safeToggleAttr(deleteDataSwitch, ACT, nextActive);
      deleteDataRow.classList.toggle("is-armed", nextActive);
    });
    ap(deleteDataRow, deleteDataSwitch);
    var modalActions = el("div", "y7nt-modal-actions");
    var cancelDel = makeBtn("y7nt-btn", "", "取消");
    var confirmDel = makeBtn(BT + "danger", "", "确认删除");
    ap(modalActions, cancelDel.btn, confirmDel.btn);
    ap(modalBody, modalTarget, deleteDataRow, modalActions);
    ap(deleteModal, modalBody);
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
      if (ev && typeof ev.preventDefault === "function") ev.preventDefault();
      if (ev && ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
      setDragOver(true);
    });
    on(header, "dragleave", function () {
      setDragOver(false);
    });
    on(header, "drop", function (ev) {
      if (ev && typeof ev.preventDefault === "function") ev.preventDefault();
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
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      if (__root.__y7ntPluginsKeyHandler && typeof document.removeEventListener === "function") {
        document.removeEventListener("keydown", __root.__y7ntPluginsKeyHandler);
      }
      var onPluginsKeyDown = function (ev) {
        if (!ev) return;
        if (mountedTabs.activeSlug !== "y7nt-plugins") return;
        if (ev.key === "Escape") {
          if (deleteModal.hasAttribute(ACT)) {
            pendingDeletePlugin = null;
            safeToggleAttr(deleteModal, ACT, false);
            return;
          }
          var focused = (typeof document !== "undefined" && document.activeElement) || ev.target;
          if (focused === searchInput) {
            if (searchInput.value) {
              searchInput.value = "";
              searchQuery = "";
              searchClear.classList.remove("is-visible");
              renderList();
            } else if (typeof searchInput.blur === "function") {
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
          if (typeof ev.preventDefault === "function") ev.preventDefault();
          if (typeof searchInput.focus === "function") searchInput.focus();
        }
      };
      __root.__y7ntPluginsKeyHandler = onPluginsKeyDown;
      on(document, "keydown", onPluginsKeyDown);
    }

    function onSearchChange() {
      searchQuery = String(searchInput.value || "");
      searchClear.classList.toggle("is-visible", searchQuery.trim().length > 0);
      renderList();
    }
    on(searchInput, "input", onSearchChange);
    on(searchInput, "search", onSearchChange);
    on(searchClear, "click", function () {
      searchInput.value = "";
      searchQuery = "";
      searchClear.classList.remove("is-visible");
      renderList();
      if (typeof searchInput.focus === "function") searchInput.focus();
    });

    on(cancelDel.btn, "click", function () {
      pendingDeletePlugin = null;
      safeToggleAttr(deleteModal, ACT, false);
    });
    on(confirmDel.btn, "click", function () {
      if (!pendingDeletePlugin) return;
      var targetSlug = pendingDeletePlugin.slug;
      var removeData = deleteDataSwitch.hasAttribute(ACT);
      pendingDeletePlugin = null;
      safeToggleAttr(deleteModal, ACT, false);
      deleteDataRow.classList.remove("is-armed");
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
      ctrl.store.pendingRestartSlugs.forEach(function (slug) {
        pendingSet.add(slug);
      });
      for (var i = 0; i < plugins.length; i++) {
        var p = plugins[i];
        if (!p) continue;
        if (p.pendingDelete) pendingSet.add(p.slug);
        else if (p.disabled) counts.disabled += 1;
        else if (isNeedsApproval(p)) counts.pendingApproval += 1;
        else counts.enabled += 1;
        if (isThemePlugin(p)) counts.theme += 1;
        else if (isExtensionPlugin(p)) counts.extension += 1;
      }
      counts.pending = pendingSet.size;
      return counts;
    }

    function matchesPlugin(p, key, q) {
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
      ctrl.store.pendingRestartSlugs.forEach(function (slug) {
        parts.push("pr:" + slug);
      });
      for (var i = 0; i < plugins.length; i++) {
        var p = plugins[i];
        if (!p) continue;
        var lat = latMap[p.slug];
        parts.push(
          p.slug + "|" + (p.name || "") + "|" + (p.version || "") + "|" + (p.type || "") + "|" + (p.category || "") + "|" +
          (p.pluginFormat || "") + "|" + (p.permissionTier || "") + "|" + (p.permissionStatus || "") + "|" +
          (p.description || "") + "|" + (p.disabled ? 1 : 0) + "|" + (p.pendingDelete ? 1 : 0) + "|" +
          (p.incompatible ? 1 : 0) + "|" + (p.replacedByShim ? 1 : 0) + "|" + (p.virtual ? 1 : 0) + "|" +
          (expandedConfigs.has(p.slug) ? 1 : 0) + "|" + (p.configValues ? JSON.stringify(p.configValues) : "") + "|" +
          (p.error || "") + "|" +
          (isA(p.missingPermissions) ? p.missingPermissions.join(",") : "") + "|" +
          (isA(p.addedPermissions) ? p.addedPermissions.join(",") : "") + "|" +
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

      for (var fi = 0; fi < filterDefs.length; fi++) {
        var fk = filterDefs[fi][0];
        filterButtons[fk].count.textContent = String(counts[fk]);
      }

      var q = searchQuery.trim().toLowerCase();
      var latMap = buildLatencyMap();
      var sig = computeListSignature(plugins, latMap, q);
      if (!force && sig === lastListSig) return;
      var activeEl = typeof document !== "undefined" ? document.activeElement : null;
      if (!force && activeEl && typeof activeEl.getAttribute === "function" && activeEl.getAttribute("data-cfg-key")) {
        var apNode = activeEl.parentNode;
        while (apNode && apNode !== listEl) {
          if (typeof apNode.getAttribute === "function" && apNode.getAttribute("data-config-for")) return;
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
          searchClear.classList.remove("is-visible");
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
          if (p.disabled) card.classList.add("y7nt-plugin-disabled");
          if (p.pendingDelete) card.classList.add("y7nt-plugin-deleted");
          if (p.incompatible) card.classList.add("y7nt-plugin-incompatible");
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
          var lat = latMap[p.slug];
          if (lat) {
            var avg = lat.avgMs !== undefined ? lat.avgMs : lat.meanMs;
            var throttled = Boolean(lat.throttled || lat.isolated);
            var slowCalls = typeof lat.slowCalls === "number" ? lat.slowCalls : 0;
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
              if (ev && typeof ev.preventDefault === "function") ev.preventDefault();
              var ll = __root.LiteLoader;
              if (ll && ll.api && typeof ll.api.openExternal === "function") {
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
          safeToggleAttr(sw, ACT, enabled);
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
              safeToggleAttr(deleteDataSwitch, ACT, false);
              deleteDataRow.classList.remove("is-armed");
              syncThemeTokens(deleteModal);
              safeToggleAttr(deleteModal, ACT, true);
            });
            ap(actions, del.btn);
          }

          ap(cardTop, tile, main, actions);
          if (hasCfg) {
            ap(card, cardTop);
            if (expandedConfigs.has(p.slug)) {
              var cfgWrap = el("div", "y7nt-cfg-wrap");
              sa(cfgWrap, "data-config-for", p.slug);
              var cfgVals = p.configValues && typeof p.configValues === "object" ? p.configValues : {};
              for (var ci = 0; ci < cfgFields.length; ci++) {
                (function (f) {
                  var d = f.def;
                  var row = el("div", "y7nt-cfg-row");
                  var lblBox = el("div", "y7nt-policy-text");
                  ap(lblBox, el("div", "y7nt-policy-title", d.title || d.label || f.key));
                  if (d.description) ap(lblBox, el("div", "y7nt-policy-desc", d.description));
                  ap(row, lblBox);
                  var curVal = Object.prototype.hasOwnProperty.call(cfgVals, f.key) ? cfgVals[f.key] : d.default;
                  var ctrlWrap = el("div", "y7nt-cfg-ctrl");
                  var errEl = el("div", "y7nt-cfg-err");
                  errEl.style.display = "none";
                  function setCfgErr(msg) {
                    errEl.textContent = msg || "";
                    errEl.style.display = msg ? "block" : "none";
                  }
                  if (isA(d.enum)) {
                    var sel = el("select", "y7nt-cfg-select");
                    sa(sel, "data-cfg-key", f.key);
                    var mIdx = d.enum.indexOf(curVal);
                    for (var ei = 0; ei < d.enum.length; ei++) {
                      var ov = String(d.enum[ei]);
                      var opt = el("option", "", ov);
                      opt.value = String(ei);
                      if (mIdx === ei || (mIdx < 0 && String(curVal) === ov)) opt.selected = true;
                      ap(sel, opt);
                    }
                    on(sel, "change", function () {
                      var idx = parseInt(sel.value, 10);
                      setCfgErr("");
                      void ctrl.setPluginConfig(p.slug, f.key, idx >= 0 && idx < d.enum.length ? d.enum[idx] : sel.value);
                    });
                    ap(ctrlWrap, sel);
                  } else if (d.type === "boolean") {
                    var csw = el("setting-switch");
                    sa(csw, "data-cfg-key", f.key);
                    safeToggleAttr(csw, ACT, Boolean(curVal));
                    on(csw, "click", function () {
                      var nv = !csw.hasAttribute(ACT);
                      safeToggleAttr(csw, ACT, nv);
                      setCfgErr("");
                      void ctrl.setPluginConfig(p.slug, f.key, nv);
                    });
                    ap(ctrlWrap, csw);
                  } else if (d.type === "array" || d.type === "object") {
                    var isObj = d.type === "object";
                    var ta = el("textarea", isObj ? "y7nt-cfg-textarea y7nt-cfg-json" : "y7nt-cfg-textarea");
                    sa(ta, "data-cfg-key", f.key);
                    sa(ta, "placeholder", isObj ? "{}" : "每行或逗号分隔");
                    if (isObj) {
                      try { ta.value = curVal && typeof curVal === "object" && !isA(curVal) ? JSON.stringify(curVal, null, 2) : "{}"; } catch (_je) { ta.value = "{}"; }
                    } else {
                      ta.value = isA(curVal) ? curVal.join("\\n") : "";
                    }
                    on(ta, "change", function () {
                      if (isObj) {
                        var po;
                        try { po = JSON.parse(String(ta.value || "{}")); } catch (_pe) { setCfgErr("JSON 格式错误"); return; }
                        if (!po || typeof po !== "object" || isA(po)) { setCfgErr("需为 JSON 对象"); return; }
                        setCfgErr("");
                        void ctrl.setPluginConfig(p.slug, f.key, po);
                      } else {
                        var arr = String(ta.value || "").split(/[\\r\\n,]+/).map(function (s) { return s.trim(); }).filter(Boolean);
                        setCfgErr("");
                        void ctrl.setPluginConfig(p.slug, f.key, arr);
                      }
                    });
                    ap(ctrlWrap, ta);
                  } else if (d.type === "number" || d.type === "integer") {
                    var ninp = el("input", "y7nt-cfg-input");
                    ninp.type = "number";
                    sa(ninp, "data-cfg-key", f.key);
                    if (typeof d.minimum === "number") sa(ninp, "min", String(d.minimum));
                    if (typeof d.maximum === "number") sa(ninp, "max", String(d.maximum));
                    sa(ninp, "step", typeof d.multipleOf === "number" ? String(d.multipleOf) : (d.type === "integer" ? "1" : "any"));
                    ninp.value = curVal !== undefined && curVal !== null ? String(curVal) : "";
                    on(ninp, "change", function () {
                      var num = Number(ninp.value);
                      if (!String(ninp.value).trim() || !Number.isFinite(num)) { setCfgErr("请输入有效数字"); return; }
                      if (d.type === "integer" && !Number.isInteger(num)) { setCfgErr("请输入整数"); return; }
                      if (typeof d.minimum === "number" && num < d.minimum) { setCfgErr("不能小于 " + d.minimum); return; }
                      if (typeof d.maximum === "number" && num > d.maximum) { setCfgErr("不能大于 " + d.maximum); return; }
                      setCfgErr("");
                      void ctrl.setPluginConfig(p.slug, f.key, num);
                    });
                    ap(ctrlWrap, ninp);
                  } else {
                    var tinp = el("input", "y7nt-cfg-input");
                    tinp.type = d.secret === true ? "password" : "text";
                    sa(tinp, "data-cfg-key", f.key);
                    tinp.value = curVal !== undefined && curVal !== null ? String(curVal) : "";
                    on(tinp, "change", function () {
                      setCfgErr("");
                      void ctrl.setPluginConfig(p.slug, f.key, tinp.value);
                    });
                    ap(ctrlWrap, tinp);
                  }
                  ap(ctrlWrap, errEl);
                  ap(row, ctrlWrap);
                  ap(cfgWrap, row);
                })(cfgFields[ci]);
              }
              ap(card, cfgWrap);
            }
          }
          ap(listEl, card);
        })(matched[mi]);
      }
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
        conflictBanner.classList.add("is-visible");
      } else {
        activeConflictVnextIds = [];
        conflictBanner.classList.remove("is-visible");
      }
      syncFilterPills();
      renderList();
    }

    ctrl.subscribe(sync);
    ap(view, root);
    sync();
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
      safeToggleAttr(modal, ACT, false);
    }
    on(modal, "click", function (ev) { if (ev && ev.target === modal) close(); });
    on(modal, "close", function () { activeReq = null; });
    if (typeof MutationObserver === "function") {
      try { new MutationObserver(function () { if (!modal.hasAttribute(ACT)) activeReq = null; }).observe(modal, { attributes: true, attributeFilter: [ACT] }); } catch (_mo) {}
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
      safeToggleAttr(modal, ACT, true);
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
    var restartBanner = makeBanner("", WARNING_SVG);
    ap(root, updateBanner.bar, restartBanner.bar);

    var settingsCard = el("div", "y7nt-card y7nt-market-settings");
    var mirrorWrap = el("div", "y7nt-market-mirror");
    ap(mirrorWrap, el("span", "y7nt-meta-key", "GitHub 访问方式"));
    var mirrorControls = el("div", "y7nt-market-controls");
    var presetDefs = PRESET_DEFS;
    var presetSel = el("select", "y7nt-cfg-select");
    sa(presetSel, "data-market-preset", "1");
    for (var pi = 0; pi < presetDefs.length; pi++) {
      var pOpt = el("option", "", presetDefs[pi][1]);
      pOpt.value = presetDefs[pi][0];
      ap(presetSel, pOpt);
    }
    var mirrorInput = el("input", "y7nt-market-input");
    mirrorInput.type = "text";
    sa(mirrorInput, "placeholder", "https://your-mirror.example/");
    sa(mirrorInput, "data-market-mirror", "1");
    mirrorInput.style.display = "none";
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
      safeToggleAttr(autoFallbackSw, ACT, next);
      void ctrl.saveMarketSettings({ autoFallbackMirror: next });
    });
    ap(fallbackWrap, autoFallbackSw);

    var autoWrap = el("div", "y7nt-market-row");
    ap(autoWrap, el("span", "y7nt-meta-key", "每日静默检查官方仓库更新"));
    var autoSw = el("setting-switch");
    sa(autoSw, "data-market-autoupdate", "1");
    on(autoSw, "click", function () {
      var next = !autoSw.hasAttribute(ACT);
      safeToggleAttr(autoSw, ACT, next);
      void ctrl.saveMarketSettings({ autoCheckUpdates: next });
    });
    ap(autoWrap, autoSw);
    var mirrorStatus = el("div", "y7nt-market-status");
    sa(mirrorStatus, "data-market-status", "1");
    var mirrorDot = el("span", "y7nt-status-dot");
    var mirrorStatusText = el("span", "", "");
    var mirrorStatusMeta = el("span", "y7nt-market-status-meta", "");
    ap(mirrorStatus, mirrorDot, mirrorStatusText, mirrorStatusMeta);
    mirrorStatus.style.display = "none";
    ap(settingsCard, mirrorWrap, fallbackWrap, autoWrap, mirrorStatus);
    ap(root, settingsCard);

    // 4. Source tabs + search + category pills
    var toolbar = el("div", "y7nt-toolbar");
    var srcTabs = el("div", "y7nt-src-tabs");
    var srcBtns = {};
    var srcDefs = [["official", "官方仓库"], ["community-v4", "LLQQNT 社区"]];
    for (var si = 0; si < srcDefs.length; si++) {
      (function (k, label) {
        var b = el("button", "y7nt-filter-pill" + (k === sourceFilter ? " is-active" : ""), label);
        b.type = "button";
        sa(b, "data-source", k);
        on(b, "click", function () {
          sourceFilter = k;
          render();
        });
        ap(srcTabs, b);
        srcBtns[k] = b;
      })(srcDefs[si][0], srcDefs[si][1]);
    }
    var searchBox = el("div", "y7nt-search-box");
    ap(searchBox, svgSpan("y7nt-search-icon", SEARCH_SVG));
    var searchInput = el("input", "y7nt-search-input");
    searchInput.type = "search";
    sa(searchInput, "placeholder", "搜索商店插件...");
    on(searchInput, "input", function () {
      searchQuery = String(searchInput.value || "");
      render();
    });
    ap(searchBox, searchInput);
    ap(toolbar, srcTabs, searchBox);
    ap(root, toolbar);

    var catBar = el("div", "y7nt-filter-bar");
    var catBtns = {};
    var catDefs = [
      ["all", "全部"],
      ["bot", "Bot"],
      ["essentials", "日常"],
      ["privacy", "隐私"],
      ["theme", "主题"],
      ["utility", "工具"],
      ["devtools", "开发"],
    ];
    for (var ci = 0; ci < catDefs.length; ci++) {
      (function (k, label) {
        var b = el("button", "y7nt-filter-pill" + (k === catFilter ? " is-active" : ""), label);
        b.type = "button";
        sa(b, "data-category", k);
        on(b, "click", function () {
          catFilter = k;
          render();
        });
        ap(catBar, b);
        catBtns[k] = b;
      })(catDefs[ci][0], catDefs[ci][1]);
    }
    ap(root, catBar);

    // 5. Store cards container
    var listEl = el("div", "y7nt-plugin-list");
    ap(root, listEl);

    function render() {
      ctrl.syncBanners(restartBanner);
      var ms = ctrl.store.marketSettings || {};
      var cp = ms.mirrorPreset || (ms.mirrorPrefix ? "custom" : "direct");
      if (!customDraftActive && (typeof document === "undefined" || document.activeElement !== presetSel)) presetSel.value = cp;
      mirrorInput.style.display = (customDraftActive || presetSel.value === "custom" || cp === "custom") ? "inline-block" : "none";
      if (!customDraftActive && mirrorInput.value !== ms.mirrorPrefix && (typeof document === "undefined" || document.activeElement !== mirrorInput)) mirrorInput.value = ms.mirrorPrefix || "";
      safeToggleAttr(autoFallbackSw, ACT, ms.autoFallbackMirror !== false);
      safeToggleAttr(autoSw, ACT, ms.autoCheckUpdates !== false);
      var am = ctrl.store.marketActiveMirror;
      var syncedAt = ctrl.store.marketLastSyncedAt || "";
      if (am) {
        mirrorDot.classList.toggle("is-fallback", Boolean(ctrl.store.marketFallbackUsed));
        mirrorStatusText.textContent = (ctrl.store.marketFallbackUsed ? "已自动回退至：" : "当前生效通道：") + am;
        mirrorStatusMeta.textContent = syncedAt ? "同步于 " + syncedAt : "";
        mirrorStatus.style.display = "flex";
      } else {
        mirrorStatus.style.display = "none";
      }

      var updMap = {};
      var updates = ctrl.store.marketUpdates || [];
      if (updates.length > 0) {
        var ids = [];
        for (var ui = 0; ui < updates.length; ui++) {
          updMap[updates[ui].id] = updates[ui];
          ids.push(updates[ui].id);
        }
        updateBanner.text.textContent = "发现 " + updates.length + " 个官方插件可更新：" + ids.join("、");
        updateBanner.bar.classList.add("is-visible");
      } else {
        updateBanner.bar.classList.remove("is-visible");
      }

      for (var sk in srcBtns) srcBtns[sk].classList.toggle(ACT, sk === sourceFilter);
      for (var ck in catBtns) catBtns[ck].classList.toggle(ACT, ck === catFilter);

      listEl.textContent = "";
      if (ctrl.store.marketLoading) {
        ap(listEl, el("div", "y7nt-empty", "正在加载插件商店..."));
        return;
      }
      if (ctrl.store.marketError) {
        var errBox = el("div", "y7nt-empty-state");
        ap(errBox, svgSpan("", EMPTY_SVG), el("div", "y7nt-empty-title", ctrl.store.marketError === "market-unavailable" ? "插件商店模块未加载" : "加载失败"), el("div", "y7nt-empty-desc", ctrl.store.marketError === "market-unavailable" ? "当前运行环境未包含 @y7nt/plugin-market，请确认安装包完整后重试。" : ctrl.store.marketError));
        ap(listEl, errBox);
        return;
      }

      var installedMap = {};
      for (var ip = 0; ip < ctrl.store.plugins.length; ip++) {
        var pl = ctrl.store.plugins[ip];
        if (pl && pl.slug) installedMap[pl.slug] = pl;
      }

      var q = searchQuery.trim().toLowerCase();
      var allEntries = ctrl.store.marketEntries || [];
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
          ap(head, el("span", "y7nt-plugin-name", e.name || e.id), el("span", BG + "mono", "v" + (e.version || "0.0.0")));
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
          var sessPl = (ctrl.store.sessionInstalled && ctrl.store.sessionInstalled.get(e.id)) || null;
          var installedVer = (installedPl && installedPl.version) || (sessPl && sessPl.version) || "";
          var isInstalled = Boolean(installedPl || sessPl);
          var hasNewerVer = Boolean(upd || (installedVer && e.version && compareSemver(e.version, installedVer) > 0));
          var needsApproval = sessPl
            ? Boolean(sessPl.needsApproval)
            : Boolean(installedPl && (installedPl.permissionStatus === "pending-approval" || installedPl.permissionStatus === "pending-reapproval"));
          var isPendingRestart = Boolean(
            isInstalled && !needsApproval && (
              Boolean(installedPl && installedPl.pendingRestart) ||
              Boolean(sessPl) ||
              (ctrl.store.pendingRestartSlugs && ctrl.store.pendingRestartSlugs.has(e.id))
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
            instBtn = makeBtn(BT + "sm y7nt-btn-warn-outline", "", "待重启");
            instBtn.btn.disabled = true;
            sa(instBtn.btn, "data-market-state", "pending-restart");
            sa(instBtn.btn, "title", "已安装，重启 QQ 后生效");
          } else if (hasNewerVer) {
            var nextVer = (upd && upd.latestVersion) || e.version || "";
            instBtn = makeBtn(BT + "sm y7nt-btn-primary", "", "更新" + (nextVer ? " v" + nextVer : ""));
            sa(instBtn.btn, "data-market-state", "update");
            on(instBtn.btn, "click", function () {
              installingIds.add(e.id);
              render();
              void ctrl.installFromMarket(e).then(function () {
                installingIds.delete(e.id);
                render();
              });
            });
          } else if (isInstalled) {
            instBtn = makeBtn(BT + "sm y7nt-btn-installed", "", "✓ 已安装");
            instBtn.btn.disabled = true;
            sa(instBtn.btn, "data-market-state", "installed");
          } else {
            instBtn = makeBtn(BT + "sm y7nt-btn-primary", "", "安装");
            sa(instBtn.btn, "data-market-state", "install");
            on(instBtn.btn, "click", function () {
              installingIds.add(e.id);
              render();
              void ctrl.installFromMarket(e).then(function () {
                installingIds.delete(e.id);
                render();
              });
            });
          }
          ap(actions, instBtn.btn);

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
    var hash = typeof loc.hash === "string" ? loc.hash : "";
    var pathname = typeof loc.pathname === "string" ? loc.pathname : "";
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
        (ch.classList && typeof ch.classList.contains === "function" && ch.classList.contains("q-icon")) ||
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
    if (template && typeof template.cloneNode === "function") {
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
      navItem.classList.remove("nav-item-active");
      navItem.classList.add("y7nt-nav-item");
    }
    navItem.setAttribute("data-slug", slug);

    var qIcon = navItem.querySelector ? navItem.querySelector(".q-icon") : null;
    if (qIcon) {
      if (iconHtml) {
        qIcon.innerHTML = iconHtml;
      } else if (iconUrl) {
        qIcon.textContent = "";
        var img = document.createElement("img");
        img.src = iconUrl;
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
        mountedTabs.nativeView.style.display = "none";
      }
      if (mountedTabs.settingView.style) {
        mountedTabs.settingView.style.display = "block";
      }
      mountedTabs.settingView.scrollTop = 0;
      if (view) view.scrollTop = 0;
      var sc = mountedTabs.settingView.parentElement;
      for (var sh = 0; sc && sh < 4; sh++) {
        if ((typeof sc.scrollTop === "number" && sc.scrollTop !== 0) || (sc.classList && (sc.classList.contains("content") || sc.classList.contains("setting-main__content") || sc.classList.contains("q-scroll-view")))) {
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
      if (navItem.classList) navItem.classList.add("nav-item-active");
    });

    if (mountedTabs.navBar) {
      mountedTabs.navBar.appendChild(navItem);
    }
    return navItem;
  }

  function invokePluginSettingsTab(entry) {
    if (!mountedTabs.navBar || !mountedTabs.settingView) return false;
    if (!entry || !entry.module || typeof entry.module.onSettingWindowCreated !== "function") {
      return false;
    }
    if (mountedTabs.invokedSlugs.has(entry.slug)) {
      return false;
    }
    mountedTabs.invokedSlugs.add(entry.slug);
    var view = document.createElement("div");
    view.classList.add("tab-view", entry.slug);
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
    settingTab.setAttribute("data-y7nt-settings-mounted", "1");
    disconnectSettingsObserver();
    injectPanelStyles();

    var nativeView = document.querySelector(".setting-main .q-scroll-view:not(.y7nt-setting-view)");
    var settingTitle = document.querySelector(".setting-main .setting-title");

    var navBar = document.createElement("div");
    navBar.classList.add("nav-bar", "liteloader", "y7nt-nav-bar");
    navBar.appendChild(el("div", "y7nt-nav-group-label", "Y7NT"));
    var settingView = document.createElement("div");
    settingView.classList.add("q-scroll-view", "scroll-view--show-scrollbar", "liteloader", "y7nt-setting-view");
    settingView.style.display = "none";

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
      var navItem = target && typeof target.closest === "function" ? target.closest(".nav-item") : null;
      if (!navItem) return;
      var parent = navItem.parentElement;
      var isY7ntTab = Boolean(
        parent &&
        parent.classList &&
        (parent.classList.contains("y7nt-nav-bar") || parent.classList.contains("liteloader"))
      );
      if (isY7ntTab) return;
      if (mountedTabs.nativeView && mountedTabs.nativeView.style) {
        mountedTabs.nativeView.style.display = "block";
      }
      if (mountedTabs.settingView && mountedTabs.settingView.style) {
        mountedTabs.settingView.style.display = "none";
      }
      var nameEl = navItem.querySelector ? navItem.querySelector(".name") : null;
      if (nameEl) updateSettingTitleText(mountedTabs.settingTitle, nameEl.textContent || "");
      var allItems = settingTab.querySelectorAll ? settingTab.querySelectorAll(".nav-item") : [];
      for (var i = 0; i < allItems.length; i++) {
        if (allItems[i].classList) allItems[i].classList.remove("nav-item-active");
      }
      if (navItem.classList) navItem.classList.add("nav-item-active");
      mountedTabs.activeSlug = null;
    });

    // 1. Create shared state controller & mount the 3 dedicated Y7NT tabs
    var controller = createY7ntController();
    createPermissionModal(mainContent, controller);
    var y7ntInfoView = document.createElement("div");
    y7ntInfoView.classList.add("tab-view", "y7nt_config_view");
    createNavItem("y7nt", "Y7NT 信息", Y7NT_LOGO_SVG, "", y7ntInfoView);
    buildY7ntInfoPanel(y7ntInfoView, controller);

    var y7ntPluginsView = document.createElement("div");
    y7ntPluginsView.classList.add("tab-view", "y7nt_plugins_view");
    createNavItem("y7nt-plugins", "插件管理", PLUGINS_ICON_SVG, "", y7ntPluginsView);
    buildY7ntPluginsPanel(y7ntPluginsView, controller);

    var y7ntMarketView = document.createElement("div");
    y7ntMarketView.classList.add("tab-view", "y7nt_market_view");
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
    if (typeof __root.addEventListener === "function") {
      __root.addEventListener("hashchange", onRoute);
      __root.addEventListener("popstate", onRoute);
      __root.addEventListener("beforeunload", function () {
        disconnectSettingsObserver();
        if (typeof __root.removeEventListener === "function") {
          __root.removeEventListener("hashchange", onRoute);
          __root.removeEventListener("popstate", onRoute);
        }
      }, { once: true });
    }
    if (__root.navigation && typeof __root.navigation.addEventListener === "function") {
      try {
        __root.navigation.addEventListener("navigatesuccess", onRoute);
      } catch (_e) {}
    }
    if (typeof document !== "undefined" && document.readyState === "loading" && typeof document.addEventListener === "function") {
      document.addEventListener("DOMContentLoaded", onRoute, { once: true });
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
        if (typeof entry.module.onVueComponentMount === "function") vueMountListeners.add(entry.module.onVueComponentMount);
        if (typeof entry.module.onVueComponentUnmount === "function") vueUnmountListeners.add(entry.module.onVueComponentUnmount);
        var actSet = __root.__y7ntActivatedRenderers || (__root.__y7ntActivatedRenderers = new Set());
        if (!actSet.has(entry.slug)) {
          var actT = typeof entry.module.activate === "function" ? entry.module : (entry.module.default && typeof entry.module.default.activate === "function" ? entry.module.default : null);
          if (actT) {
            actSet.add(entry.slug);
            try {
              var ar = actT.activate();
              if (ar && typeof ar.then === "function") ar.catch(function (ae) { console.error("[Y7NT]", entry.slug, ae); });
            } catch (ae) { console.error("[Y7NT]", entry.slug, ae); }
          }
        }
      }
      maybeInstallVueProxyHook();
      // Immediate late-invocation when plugin module finishes importing after DOM mount
      if (mountedTabs.settingTab && mountedTabs.settingTab.getAttribute("data-y7nt-settings-mounted") === "1") {
        invokePluginSettingsTab(entry);
      }
    },
    onVueComponentMount: function (fn) {
      if (typeof fn !== "function") return function () {};
      vueMountListeners.add(fn);
      maybeInstallVueProxyHook();
      return function () { vueMountListeners.delete(fn); };
    },
    onVueComponentUnmount: function (fn) {
      if (typeof fn !== "function") return function () {};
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

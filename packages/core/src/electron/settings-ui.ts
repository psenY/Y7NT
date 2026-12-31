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

export const Y7NT_UI_VERSION = "0.9.0";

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
 * hook proxy, and mounts the 2-page Y7NT v0.9.0 Settings UI (`Y7NT 信息` and
 * `插件管理`) on both `#/setting` and `/setting/settings/*` routes.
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
        return ":host{display:none}:host([is-active]){display:flex;justify-content:center;align-items:center;position:fixed;inset:0;z-index:5000}.modal{position:fixed;inset:0;background-color:rgba(0,0,0,.48)}.main{position:relative;display:flex;flex-direction:column;width:min(460px,90vw);max-height:85vh;background-color:var(--bg_top_light,#fff);color:var(--text_primary,#1f1f1f);border:1px solid var(--border_secondary,rgba(127,127,127,.22));border-radius:10px;box-shadow:var(--shadow_bg_middle_primary,0 12px 36px rgba(0,0,0,.24));overflow:hidden;z-index:1}.header{position:relative;flex-shrink:0;height:36px;display:flex;align-items:center;justify-content:center;background-color:var(--bg_bottom_standard,rgba(127,127,127,.06));border-bottom:1px solid var(--border_secondary,rgba(127,127,127,.16))}.title{font-size:13px;font-weight:600}.close{position:absolute;right:10px;top:50%;width:18px;height:18px;display:inline-flex;align-items:center;justify-content:center;color:var(--icon_primary,currentColor);transform:translateY(-50%);cursor:pointer;border-radius:4px}.close:hover{background-color:var(--overlay_hover,rgba(127,127,127,.14))}.close svg{width:14px;height:14px}.body{flex:1;padding:16px 20px;overflow-y:auto}";
      }
      update() {
        var titleText = this.getTitle() || "";
        var titleEl = this.shadowRoot && this.shadowRoot.querySelector(".title");
        if (titleEl) titleEl.textContent = titleText;
        if (titleText) this.setAttribute("aria-label", titleText);
        var isActive = this.getActive();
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
  // 3. Y7NT v0.9.0 Settings UI (2-page: Y7NT 信息 + 插件管理)
  // -------------------------------------------------------------------------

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

  function svgSpan(className, svgHtml) {
    var span = el("span", className);
    span.innerHTML = svgHtml;
    return span;
  }

  function makeBtn(className, iconHtml, labelText) {
    var btn = el("button", className);
    btn.type = "button";
    btn.setAttribute("type", "button");
    if (iconHtml) btn.appendChild(svgSpan("", iconHtml));
    var labelEl = el("span", "", labelText || "");
    btn.appendChild(labelEl);
    return { btn: btn, label: labelEl };
  }

  function makeBanner(extraClass, iconHtml) {
    var bar = el("div", "y7nt-banner" + (extraClass ? " " + extraClass : ""));
    var main = el("div", "y7nt-banner-main");
    var iconWrap = svgSpan("", iconHtml);
    var msgEl = el("span", "");
    main.appendChild(iconWrap);
    main.appendChild(msgEl);
    bar.appendChild(main);
    return { bar: bar, icon: iconWrap, text: msgEl };
  }

  function makeSection(title) {
    var sec = el("div", "y7nt-section");
    var head = el("div", "y7nt-section-head");
    head.appendChild(el("h3", "y7nt-section-title", title));
    sec.appendChild(head);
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
    if (Array.isArray(perf.plugins)) return perf.plugins;
    if (Array.isArray(perf.pluginTimings)) return perf.pluginTimings;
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
    if (!Array.isArray(raw)) return "";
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
    if (Array.isArray(val)) return val.map(stripSensitiveKeys);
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
    var plugins = (Array.isArray(store.plugins) ? store.plugins : []).map(function (p) {
      var lat = perfMap[p.slug] || null;
      return {
        slug: p.slug,
        name: p.name || p.slug,
        version: p.version || "0.0.0",
        type: p.type || "unknown",
        disabled: Boolean(p.disabled),
        pendingDelete: Boolean(p.pendingDelete),
        incompatible: Boolean(p.incompatible),
        calls: lat ? (lat.calls !== undefined ? lat.calls : (lat.count || 0)) : 0,
        avgMs: lat ? (lat.avgMs !== undefined ? lat.avgMs : lat.meanMs) : null,
        maxMs: lat ? (lat.maxMs !== undefined ? lat.maxMs : lat.peakMs) : null,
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
      securityProfile: state.securityProfile !== undefined ? state.securityProfile : (cfg.securityProfile || "safe"),
      versions: {
        electron: v.electron || null,
        chrome: v.chrome || null,
        node: v.node || null,
      },
      preloadBundleBytes: typeof perf.preloadBundleBytes === "number" ? perf.preloadBundleBytes : (typeof perf.preloadSizeBytes === "number" ? perf.preloadSizeBytes : null),
      settingsUiLazy: perf.settingsUiLazy !== undefined ? Boolean(perf.settingsUiLazy) : Boolean(__bootMeta && __bootMeta.settingsUiLazy),
      settingsUiBytes: typeof perf.settingsUiBytes === "number" ? perf.settingsUiBytes : null,
      eventLoopLag: lag ? {
        p50: lag.p50 !== undefined ? lag.p50 : lag.p50Ms,
        p95: lag.p95 !== undefined ? lag.p95 : lag.p95Ms,
        max: lag.max !== undefined ? lag.max : lag.maxMs,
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
      document.body.appendChild(ta);
      ta.select();
      var ok = typeof document.execCommand === "function" ? document.execCommand("copy") : false;
      ta.remove();
      return Promise.resolve(ok);
    } catch (_e) {
      return Promise.resolve(false);
    }
  }

  function createY7ntController() {
    var listeners = [];
    var store = {
      state: null,
      perf: null,
      plugins: [],
      pendingRestartSlugs: new Set(),
      restartMsg: "",
      noticeMsg: "",
      noticeTone: "info",
      errorMsg: "",
    };

    function notify() {
      for (var i = 0; i < listeners.length; i++) {
        try {
          listeners[i]();
        } catch (_e) {}
      }
    }

    function showRestartBanner(msg) {
      store.restartMsg = msg || "变更已保存，重启 QQ 后生效";
      notify();
    }

    function showNotice(msg, tone) {
      store.noticeMsg = msg || "";
      store.noticeTone = tone === "danger" ? "danger" : "info";
      notify();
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
        store.plugins = Array.isArray(state.plugins) ? state.plugins.slice() : [];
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
        showNotice("读取状态失败: " + (err && err.message ? err.message : String(err)), "danger");
      });
    }

    function applyConfigPatch(patch, switchEl, prevActive, restartHint) {
      var api = __root.y7nt && __root.y7nt.settings;
      if (!api || typeof api.updateConfig !== "function") {
        safeToggleAttr(switchEl, "is-active", prevActive);
        showNotice("当前环境不支持在线修改配置（updateConfig 不可用）", "danger");
        return;
      }
      Promise.resolve(api.updateConfig(patch)).then(function (res) {
        if (res && res.ok === false) {
          safeToggleAttr(switchEl, "is-active", prevActive);
          showNotice("保存失败: " + (res.error || "未知错误"), "danger");
          return;
        }
        if (restartHint || (res && res.restartRequired)) {
          showRestartBanner("策略已保存，重启 QQ 后生效");
        } else {
          showNotice("策略已保存并生效", "info");
        }
        void refreshState();
      }).catch(function (err) {
        safeToggleAttr(switchEl, "is-active", prevActive);
        showNotice("保存失败: " + (err && err.message ? err.message : String(err)), "danger");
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
          showRestartBanner((nextEnabled ? "已启用 " : "已禁用 ") + (plugin.name || plugin.slug) + "，重启 QQ 后生效");
        } else {
          plugin.disabled = prevDisabled;
          showNotice("切换失败: " + ((res && res.error) || "未知错误"), "danger");
        }
      }).catch(function (err) {
        plugin.disabled = prevDisabled;
        showNotice("切换失败: " + (err && err.message ? err.message : String(err)), "danger");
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
        showNotice("无法解析文件路径（需要 Electron webUtils.getPathForFile）", "danger");
        return;
      }
      if (!bridge || !bridge.settings || typeof bridge.settings.installPlugin !== "function") return;
      Promise.resolve(bridge.settings.installPlugin(filePath)).then(function (res) {
        if (res && res.ok) {
          if (res.slug) store.pendingRestartSlugs.add(res.slug);
          showRestartBanner("已安装 " + (res.name || res.slug) + "，重启 QQ 后生效");
          void refreshState();
        } else {
          showNotice("安装失败: " + ((res && res.error) || "无效插件包"), "danger");
        }
      }).catch(function (err) {
        showNotice("安装失败: " + (err && err.message ? err.message : String(err)), "danger");
      });
    }

    function deletePlugin(slug, removeData) {
      var api = __root.y7nt && __root.y7nt.settings;
      if (!api || typeof api.deletePlugin !== "function") return;
      Promise.resolve(api.deletePlugin(slug, removeData)).then(function (res) {
        if (res && res.ok) {
          store.pendingRestartSlugs.add(slug);
          for (var i = 0; i < store.plugins.length; i++) {
            if (store.plugins[i] && store.plugins[i].slug === slug) {
              store.plugins[i].pendingDelete = true;
            }
          }
          showRestartBanner("已标记删除 " + slug + "，重启 QQ 后生效");
          void refreshState();
        } else {
          showNotice("删除失败: " + ((res && res.error) || "未知错误"), "danger");
        }
      }).catch(function (err) {
        showNotice("删除失败: " + (err && err.message ? err.message : String(err)), "danger");
      });
    }

    function copyRouterToken(labelEl) {
      var api = __root.y7nt && __root.y7nt.settings;
      if (!api || typeof api.getRouterToken !== "function") return;
      Promise.resolve(api.getRouterToken()).then(function (token) {
        if (!token) {
          showNotice("Router 尚未就绪或无可用 Token", "danger");
          return;
        }
        copyTextToClipboard(String(token)).then(function (ok) {
          showNotice(ok ? "Bearer Token 已复制到剪贴板" : "复制失败，请检查剪贴板权限", ok ? "info" : "danger");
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
        showNotice(
          ok ? "已复制脱敏诊断信息（已移除 Token 与账号信息）" : "复制诊断信息失败，请检查剪贴板权限",
          ok ? "info" : "danger",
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
      if (store.noticeMsg) {
        var isDanger = store.noticeTone === "danger";
        noticeBanner.bar.classList.toggle("y7nt-banner-danger", isDanger);
        noticeBanner.bar.classList.toggle("y7nt-banner-info", !isDanger);
        noticeBanner.icon.innerHTML = isDanger ? WARNING_SVG : INFO_SVG;
        noticeBanner.text.textContent = store.noticeMsg;
        noticeBanner.bar.classList.add("is-visible");
      } else {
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
      copyRouterToken: copyRouterToken,
      copyDiagnostics: copyDiagnostics,
      showNotice: showNotice,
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
    heroText.appendChild(el("div", "y7nt-hero-title", "Y7NT 信息"));
    heroText.appendChild(el("div", "y7nt-hero-sub", "Electron 40+ 宿主 · 零二进制补丁"));
    heroLeft.appendChild(logoBox);
    heroLeft.appendChild(heroText);
    heroTop.appendChild(heroLeft);
    hero.appendChild(heroTop);

    var heroPills = el("div", "y7nt-pill-row");
    var versionPill = el("span", "y7nt-badge y7nt-badge-brand y7nt-badge-mono", "v" + Y7NT_VERSION);
    var securityPill = el("span", "y7nt-badge");
    securityPill.style.display = "none";
    var wrapperPill = el("span", "y7nt-badge", "wrapper: ...");
    var milkyPill = el("span", "y7nt-badge", "Milky: ...");
    heroPills.appendChild(versionPill);
    heroPills.appendChild(securityPill);
    heroPills.appendChild(wrapperPill);
    heroPills.appendChild(milkyPill);
    hero.appendChild(heroPills);
    root.appendChild(hero);

    // 2. Banners
    var restartBanner = makeBanner("", WARNING_SVG);
    var noticeBanner = makeBanner("y7nt-banner-info", INFO_SVG);
    root.appendChild(restartBanner.bar);
    root.appendChild(noticeBanner.bar);

    // 3. Telemetry Ledger (2-column hairline grid)
    var telemetrySec = makeSection("遥测概览");
    var telemetryGrid = el("div", "y7nt-telemetry-grid");

    var lagCell = el("div", "y7nt-telemetry-cell");
    var lagLabel = el("div", "y7nt-perf-label");
    lagLabel.appendChild(el("span", "", "Event-Loop Lag"));
    lagLabel.appendChild(el("span", "", "p50 / p95 / max"));
    var lagVal = el("div", "y7nt-perf-value", "暂无采样数据");
    lagCell.appendChild(lagLabel);
    lagCell.appendChild(lagVal);

    var preloadCell = el("div", "y7nt-telemetry-cell");
    preloadCell.appendChild(el("div", "y7nt-perf-label", "Preload Bundle Size"));
    var preloadVal = el("div", "y7nt-perf-value", "暂无采样数据");
    preloadCell.appendChild(preloadVal);

    var lazyCell = el("div", "y7nt-telemetry-cell");
    lazyCell.appendChild(el("div", "y7nt-perf-label", "Settings UI Lazy"));
    var lazyVal = el("div", "y7nt-perf-value", (__bootMeta && __bootMeta.settingsUiLazy) ? "已启用（按需加载）" : "内联模式");
    lazyCell.appendChild(lazyVal);

    var routerCell = el("div", "y7nt-telemetry-cell");
    routerCell.appendChild(el("div", "y7nt-perf-label", "Local Router"));
    var routerVal = el("div", "y7nt-perf-value", "未启动");
    var routerRow = el("div", "y7nt-router-row");
    var tokenMask = el("span", "y7nt-badge y7nt-badge-mono", "Token: 无");
    var copyToken = makeBtn("y7nt-btn y7nt-btn-sm", COPY_SVG, "复制 Token");
    copyToken.btn.addEventListener("click", function () {
      ctrl.copyRouterToken(copyToken.label);
    });
    routerRow.appendChild(tokenMask);
    routerRow.appendChild(copyToken.btn);
    routerCell.appendChild(routerVal);
    routerCell.appendChild(routerRow);

    telemetryGrid.appendChild(lagCell);
    telemetryGrid.appendChild(preloadCell);
    telemetryGrid.appendChild(lazyCell);
    telemetryGrid.appendChild(routerCell);
    telemetrySec.appendChild(telemetryGrid);
    root.appendChild(telemetrySec);

    // 4. Runtime Details Card
    var metaSec = makeSection("运行时详情");
    var metaCard = el("div", "y7nt-card");
    var metaList = el("div", "y7nt-meta-list");

    function makeMetaRow(label, valueNode) {
      var row = el("div", "y7nt-meta-row");
      row.appendChild(el("span", "y7nt-meta-key", label));
      row.appendChild(valueNode);
      metaList.appendChild(row);
    }

    var verVal = el("span", "y7nt-kv-val", "Y7NT v" + Y7NT_VERSION);
    makeMetaRow("框架版本", verVal);

    var envVal = el("span", "y7nt-kv-val", "加载中...");
    makeMetaRow("运行时版本", envVal);

    var profileLink = el("setting-link", "y7nt-kv-val", "...");
    makeMetaRow("Profile 路径", profileLink);

    var milkyVal = el("span", "y7nt-kv-val", "...");
    makeMetaRow("@y7nt/bot-milky", milkyVal);

    metaCard.appendChild(metaList);
    metaSec.appendChild(metaCard);
    root.appendChild(metaSec);

    // 5. Per-Plugin Latency Table
    var perfSec = makeSection("插件延迟排行");
    var perfCard = el("div", "y7nt-card");
    var perfTableWrap = el("div", "y7nt-perf-table-wrap");
    var perfTable = el("table", "y7nt-perf-table");
    var perfThead = el("thead");
    var perfHeadRow = el("tr");
    perfHeadRow.appendChild(el("th", "", "插件"));
    perfHeadRow.appendChild(el("th", "num", "调用"));
    perfHeadRow.appendChild(el("th", "num", "平均 ms"));
    perfHeadRow.appendChild(el("th", "num", "峰值 ms"));
    perfHeadRow.appendChild(el("th", "", "状态"));
    perfThead.appendChild(perfHeadRow);
    perfTable.appendChild(perfThead);
    var perfTbody = el("tbody");
    perfTable.appendChild(perfTbody);
    perfTableWrap.appendChild(perfTable);
    var perfEmpty = el("div", "y7nt-empty", "暂无采样数据");
    perfCard.appendChild(perfTableWrap);
    perfCard.appendChild(perfEmpty);
    perfSec.appendChild(perfCard);
    root.appendChild(perfSec);

    // 6. Security & Performance Policy
    var policySec = makeSection("性能与安全策略");
    var policyCard = el("div", "y7nt-card");
    var policyList = el("div", "y7nt-policy-list");

    function makePolicyRow(title, desc, key, buildPatch, restartHint, defaultVal) {
      var row = el("div", "y7nt-policy-row");
      var text = el("div", "y7nt-policy-text");
      text.appendChild(el("div", "y7nt-policy-title", title));
      text.appendChild(el("div", "y7nt-policy-desc", desc));
      var sw = el("setting-switch");
      sw.setAttribute("data-config-key", key);
      safeToggleAttr(sw, "is-active", Boolean(defaultVal));
      sw.addEventListener("click", function () {
        var prev = sw.hasAttribute("is-active");
        var next = !prev;
        safeToggleAttr(sw, "is-active", next);
        ctrl.applyConfigPatch(buildPatch(next), sw, prev, restartHint);
      });
      row.appendChild(text);
      row.appendChild(sw);
      policyList.appendChild(row);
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

    policyCard.appendChild(policyList);
    policySec.appendChild(policyCard);
    root.appendChild(policySec);

    // 7. Quick Actions Bar
    var actionsStrip = el("div", "y7nt-actions-strip");
    var leftActions = el("div", "y7nt-btn-group");
    var openPlugins = makeBtn("y7nt-btn", FOLDER_SVG, "插件目录");
    var openData = makeBtn("y7nt-btn", FOLDER_SVG, "数据目录");
    var openLog = makeBtn("y7nt-btn", LOG_SVG, "启动日志");
    var exportDiag = makeBtn("y7nt-btn", COPY_SVG, "复制诊断信息");
    var refresh = makeBtn("y7nt-btn", REFRESH_SVG, "刷新");
    openPlugins.btn.addEventListener("click", function () { ctrl.openPath("plugins"); });
    openData.btn.addEventListener("click", function () { ctrl.openPath("data"); });
    openLog.btn.addEventListener("click", function () { ctrl.openPath("bootLog"); });
    exportDiag.btn.addEventListener("click", function () { ctrl.copyDiagnostics(); });
    refresh.btn.addEventListener("click", function () { void ctrl.refreshState(); });
    leftActions.appendChild(openPlugins.btn);
    leftActions.appendChild(openData.btn);
    leftActions.appendChild(openLog.btn);
    leftActions.appendChild(exportDiag.btn);
    actionsStrip.appendChild(leftActions);
    actionsStrip.appendChild(refresh.btn);
    root.appendChild(actionsStrip);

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
        tr.appendChild(el("td", "y7nt-kv-val", row.slug || row.name || "unknown"));
        var calls = typeof row.calls === "number" ? row.calls : (typeof row.count === "number" ? row.count : 0);
        tr.appendChild(el("td", "num", String(calls)));
        var avg = row.avgMs !== undefined ? row.avgMs : row.meanMs;
        var peak = row.maxMs !== undefined ? row.maxMs : row.peakMs;
        tr.appendChild(el("td", "num", formatMs(avg)));
        tr.appendChild(el("td", "num", formatMs(peak)));
        var statusTd = el("td");
        var isThrottled = Boolean(row.throttled || row.isolated);
        statusTd.appendChild(el(
          "span",
          "y7nt-badge " + (isThrottled ? "y7nt-badge-danger" : "y7nt-badge-ok"),
          isThrottled ? "已熔断" : (row.status || "正常"),
        ));
        tr.appendChild(statusTd);
        perfTbody.appendChild(tr);
      }
    }

    function sync() {
      ctrl.syncBanners(restartBanner, noticeBanner);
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
        profileLink.setAttribute("data-value", "profile");

        var securityProfile = state.securityProfile !== undefined ? state.securityProfile : cfg.securityProfile;
        var isSafeMode = securityProfile === "safe";
        if (isSafeMode) {
          securityPill.style.display = "inline-flex";
          securityPill.className = "y7nt-badge y7nt-badge-ok y7nt-badge-shield";
          securityPill.textContent = "";
          securityPill.innerHTML = SHIELD_SVG;
          securityPill.appendChild(el("span", "", "安全模式 · 零内核触碰"));
          wrapperPill.style.display = "none";
          wrapperPill.textContent = "";
        } else if (securityProfile === "bot") {
          securityPill.style.display = "inline-flex";
          securityPill.className = "y7nt-badge y7nt-badge-brand y7nt-badge-shield";
          securityPill.textContent = "";
          securityPill.innerHTML = BOT_SVG;
          securityPill.appendChild(el("span", "", "内核/Bot 模式"));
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
          milkyPill.className = "y7nt-badge y7nt-badge-ok";
          milkyPill.appendChild(el("span", "y7nt-live-dot"));
          milkyPill.appendChild(el("span", "", "Milky v" + mVer + " · " + mCount));
          milkyVal.textContent = "已加载 · Milky v" + mVer + " · " + mCount + " actions";
        } else if (isSafeMode) {
          milkyPill.textContent = "Milky: 待机";
          milkyPill.className = "y7nt-badge";
          milkyVal.textContent = "安全模式下按需待机（零端口）";
        } else {
          milkyPill.textContent = "Milky: 未加载";
          milkyPill.className = "y7nt-badge y7nt-badge-warn";
          milkyVal.textContent = "未加载";
        }

        var perfBoostVal = state.perfBoost !== undefined ? state.perfBoost : (cfg.perfBoost !== undefined ? cfg.perfBoost : true);
        var autoThrottleVal = state.autoThrottleSlowPlugins !== undefined ? state.autoThrottleSlowPlugins : (cfg.autoThrottleSlowPlugins !== undefined ? cfg.autoThrottleSlowPlugins : true);
        var cssBoostVal = state.rendererCssBoost !== undefined ? state.rendererCssBoost : (cfg.rendererCssBoost !== undefined ? cfg.rendererCssBoost : false);
        safeToggleAttr(safeModeSw, "is-active", isSafeMode);
        safeToggleAttr(perfBoostSw, "is-active", Boolean(perfBoostVal));
        safeToggleAttr(autoThrottleSw, "is-active", Boolean(autoThrottleVal));
        safeToggleAttr(cssBoostSw, "is-active", Boolean(cssBoostVal));

        routerVal.textContent = state.routerUrl || (isSafeMode ? "安全模式（零端口）" : "未启动");
        tokenMask.textContent = state.hasRouterToken ? "Token: ••••••••" : "Token: 无";
      }
      renderPerf(ctrl.store.perf);
    }

    ctrl.subscribe(sync);
    view.appendChild(root);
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
    header.setAttribute("data-dropzone", "plugins");
    var headerMain = el("div", "y7nt-plugins-header-main");
    headerMain.appendChild(el("div", "y7nt-hero-title", "插件管理"));
    var statStrip = el("div", "y7nt-stat-strip");

    function makeStat(label, extraClass) {
      var wrap = el("span", "y7nt-stat" + (extraClass ? " " + extraClass : ""));
      wrap.appendChild(el("span", "", label + " "));
      var num = el("strong", "", "0");
      wrap.appendChild(num);
      statStrip.appendChild(wrap);
      return { wrap: wrap, num: num };
    }

    var statInstalled = makeStat("已安装", "");
    var statEnabled = makeStat("已启用", "y7nt-stat-ok");
    var statDisabled = makeStat("已禁用", "");
    var statPending = makeStat("待重启", "");
    headerMain.appendChild(statStrip);

    var headerCta = el("div", "y7nt-plugins-header-cta");
    var installBtnObj = makeBtn("y7nt-btn y7nt-btn-primary", UPLOAD_SVG, "安装本地插件");
    var fileInput = el("input");
    fileInput.type = "file";
    fileInput.accept = ".zip,.json";
    fileInput.style.display = "none";
    headerCta.appendChild(installBtnObj.btn);
    headerCta.appendChild(el("span", "y7nt-plugins-hint", "支持 .zip / manifest.json · 可拖拽至此"));
    headerCta.appendChild(fileInput);

    header.appendChild(headerMain);
    header.appendChild(headerCta);
    root.appendChild(header);

    // 2. Banners (synced with shared controller)
    var restartBanner = makeBanner("", WARNING_SVG);
    var noticeBanner = makeBanner("y7nt-banner-info", INFO_SVG);
    root.appendChild(restartBanner.bar);
    root.appendChild(noticeBanner.bar);

    // 3. Search & Segmented Filter Toolbar
    var toolbar = el("div", "y7nt-toolbar");
    var searchBox = el("div", "y7nt-search-box");
    searchBox.appendChild(svgSpan("y7nt-search-icon", SEARCH_SVG));
    var searchInput = el("input", "y7nt-search-input");
    searchInput.type = "search";
    searchInput.setAttribute("placeholder", "搜索插件名称、slug 或描述...");
    searchInput.setAttribute("aria-label", "搜索插件");
    var searchClear = el("button", "y7nt-search-clear");
    searchClear.type = "button";
    searchClear.setAttribute("type", "button");
    searchClear.setAttribute("aria-label", "清空搜索");
    searchClear.innerHTML = CLEAR_SVG;
    searchBox.appendChild(searchInput);
    searchBox.appendChild(searchClear);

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
        pill.setAttribute("type", "button");
        pill.setAttribute("data-filter", key);
        pill.setAttribute("aria-pressed", key === filterMode ? "true" : "false");
        if (key === filterMode) pill.classList.add("is-active");
        pill.appendChild(el("span", "", label));
        var countEl = el("span", "y7nt-filter-count", "0");
        pill.appendChild(countEl);
        pill.addEventListener("click", function () {
          filterMode = key;
          syncFilterPills();
          renderList();
        });
        filterBar.appendChild(pill);
        filterButtons[key] = { pill: pill, count: countEl };
      })(filterDefs[fi][0], filterDefs[fi][1]);
    }

    toolbar.appendChild(searchBox);
    toolbar.appendChild(filterBar);
    root.appendChild(toolbar);

    // 4. Plugin Card List
    var listEl = el("div", "y7nt-plugin-list");
    root.appendChild(listEl);

    // 5. Refined Delete Confirmation Modal
    var deleteModal = el("setting-modal");
    deleteModal.setAttribute("data-title", "删除插件");
    var modalBody = el("div", "y7nt-modal-body");
    modalBody.appendChild(el("div", "", "确定要标记删除以下插件？重启 QQ 后生效。"));
    var modalTarget = el("div", "y7nt-modal-target");
    var modalTargetName = el("strong", "", "");
    var modalTargetSep = el("span", "", " ");
    var modalTargetSlug = el("code", "", "");
    modalTarget.appendChild(modalTargetName);
    modalTarget.appendChild(modalTargetSep);
    modalTarget.appendChild(modalTargetSlug);
    var deleteDataRow = el("div", "y7nt-modal-row");
    deleteDataRow.appendChild(el("span", "", "同时删除该插件的数据目录"));
    var deleteDataSwitch = el("setting-switch");
    deleteDataSwitch.addEventListener("click", function () {
      var nextActive = !deleteDataSwitch.hasAttribute("is-active");
      safeToggleAttr(deleteDataSwitch, "is-active", nextActive);
      deleteDataRow.classList.toggle("is-armed", nextActive);
    });
    deleteDataRow.appendChild(deleteDataSwitch);
    var modalActions = el("div", "y7nt-modal-actions");
    var cancelDel = makeBtn("y7nt-btn", "", "取消");
    var confirmDel = makeBtn("y7nt-btn y7nt-btn-danger", "", "确认删除");
    modalActions.appendChild(cancelDel.btn);
    modalActions.appendChild(confirmDel.btn);
    modalBody.appendChild(modalTarget);
    modalBody.appendChild(deleteDataRow);
    modalBody.appendChild(modalActions);
    deleteModal.appendChild(modalBody);
    root.appendChild(deleteModal);

    // Wire events
    installBtnObj.btn.addEventListener("click", function () {
      fileInput.click();
    });
    fileInput.addEventListener("change", function () {
      var file = fileInput.files && fileInput.files[0];
      fileInput.value = "";
      ctrl.installFromFile(file);
    });

    // Drag-and-drop .zip / manifest.json install zone
    var setDragOver = function (active) {
      header.classList.toggle("is-dragover", Boolean(active));
    };
    header.addEventListener("dragover", function (ev) {
      if (ev && typeof ev.preventDefault === "function") ev.preventDefault();
      if (ev && ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
      setDragOver(true);
    });
    header.addEventListener("dragleave", function () {
      setDragOver(false);
    });
    header.addEventListener("drop", function (ev) {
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
          if (deleteModal.hasAttribute("is-active")) {
            pendingDeletePlugin = null;
            safeToggleAttr(deleteModal, "is-active", false);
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
      document.addEventListener("keydown", onPluginsKeyDown);
    }

    function onSearchChange() {
      searchQuery = String(searchInput.value || "");
      searchClear.classList.toggle("is-visible", searchQuery.trim().length > 0);
      renderList();
    }
    searchInput.addEventListener("input", onSearchChange);
    searchInput.addEventListener("search", onSearchChange);
    searchClear.addEventListener("click", function () {
      searchInput.value = "";
      searchQuery = "";
      searchClear.classList.remove("is-visible");
      renderList();
      if (typeof searchInput.focus === "function") searchInput.focus();
    });

    cancelDel.btn.addEventListener("click", function () {
      pendingDeletePlugin = null;
      safeToggleAttr(deleteModal, "is-active", false);
    });
    confirmDel.btn.addEventListener("click", function () {
      if (!pendingDeletePlugin) return;
      var targetSlug = pendingDeletePlugin.slug;
      var removeData = deleteDataSwitch.hasAttribute("is-active");
      pendingDeletePlugin = null;
      safeToggleAttr(deleteModal, "is-active", false);
      deleteDataRow.classList.remove("is-armed");
      ctrl.deletePlugin(targetSlug, removeData);
    });

    function syncFilterPills() {
      for (var i = 0; i < filterDefs.length; i++) {
        var key = filterDefs[i][0];
        var active = key === filterMode;
        var entry = filterButtons[key];
        entry.pill.classList.toggle("is-active", active);
        entry.pill.setAttribute("aria-pressed", active ? "true" : "false");
      }
    }

    function computeCounts(plugins) {
      var counts = {
        all: plugins.length,
        enabled: 0,
        disabled: 0,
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
        else counts.enabled += 1;
        if (p.type === "theme") counts.theme += 1;
        if (p.type === "extension") counts.extension += 1;
      }
      counts.pending = pendingSet.size;
      return counts;
    }

    function matchesPlugin(p, key, q) {
      if (key === "enabled" && (p.disabled || p.pendingDelete)) return false;
      if (key === "disabled" && (!p.disabled || p.pendingDelete)) return false;
      if (key === "theme" && p.type !== "theme") return false;
      if (key === "extension" && p.type !== "extension") return false;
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
          p.slug + "|" + (p.name || "") + "|" + (p.version || "") + "|" + (p.type || "") + "|" +
          (p.description || "") + "|" + (p.disabled ? 1 : 0) + "|" + (p.pendingDelete ? 1 : 0) + "|" +
          (p.incompatible ? 1 : 0) + "|" + (p.replacedByShim ? 1 : 0) + "|" + (p.virtual ? 1 : 0) + "|" +
          formatAuthorsText(p.authors) + "|" + normalizeSafeHttpUrl(p.repository) + "|" +
          (Array.isArray(p.dependencies) ? p.dependencies.join(",") : "") + "|" + (p.thumb || "") + "|" +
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
        emptyBox.appendChild(svgSpan("", EMPTY_SVG));
        emptyBox.appendChild(el("div", "y7nt-empty-title", "尚未安装任何插件"));
        emptyBox.appendChild(el("div", "y7nt-empty-desc", "点击“安装本地插件”导入 .zip 压缩包或 manifest.json，或打开插件目录手动放置。"));
        var emptyActs = el("div", "y7nt-empty-actions");
        var emptyInstall = makeBtn("y7nt-btn y7nt-btn-primary y7nt-btn-sm", UPLOAD_SVG, "安装本地插件");
        var emptyOpenDir = makeBtn("y7nt-btn y7nt-btn-sm", FOLDER_SVG, "插件目录");
        emptyInstall.btn.addEventListener("click", function () { fileInput.click(); });
        emptyOpenDir.btn.addEventListener("click", function () { ctrl.openPath("plugins"); });
        emptyActs.appendChild(emptyInstall.btn);
        emptyActs.appendChild(emptyOpenDir.btn);
        emptyBox.appendChild(emptyActs);
        listEl.appendChild(emptyBox);
        return;
      }

      if (matched.length === 0) {
        var noMatch = el("div", "y7nt-empty-state");
        noMatch.appendChild(svgSpan("", EMPTY_SVG));
        noMatch.appendChild(el("div", "y7nt-empty-title", "未找到匹配的插件"));
        noMatch.appendChild(el("div", "y7nt-empty-desc", "尝试调整筛选条件或清空搜索关键词。"));
        var nmActs = el("div", "y7nt-empty-actions");
        var clearFilterBtn = makeBtn("y7nt-btn y7nt-btn-sm", "", "清除筛选");
        clearFilterBtn.btn.addEventListener("click", function () {
          filterMode = "all";
          searchQuery = "";
          searchInput.value = "";
          searchClear.classList.remove("is-visible");
          syncFilterPills();
          renderList();
        });
        nmActs.appendChild(clearFilterBtn.btn);
        noMatch.appendChild(nmActs);
        listEl.appendChild(noMatch);
        return;
      }

      for (var mi = 0; mi < matched.length; mi++) {
        (function (p) {
          var card = el("div", "y7nt-plugin-card");
          card.setAttribute("data-slug", p.slug);
          if (p.disabled) card.classList.add("y7nt-plugin-disabled");
          if (p.pendingDelete) card.classList.add("y7nt-plugin-deleted");
          if (p.incompatible) card.classList.add("y7nt-plugin-incompatible");

          var tile = el("div", "y7nt-plugin-tile " + hashTileClass(p.slug, p.replacedByShim));
          var thumbSrc = normalizeThumbUrl(p.thumb);
          if (thumbSrc && !p.replacedByShim) {
            var thumbImg = el("img");
            thumbImg.setAttribute("src", thumbSrc);
            thumbImg.setAttribute("alt", "");
            thumbImg.addEventListener("error", function () {
              tile.textContent = getMonogram(p.name, p.slug);
            });
            tile.appendChild(thumbImg);
          } else if (p.replacedByShim) {
            tile.innerHTML = SHIELD_SVG;
          } else {
            tile.textContent = getMonogram(p.name, p.slug);
          }

          var main = el("div", "y7nt-plugin-main");
          var head = el("div", "y7nt-plugin-head");
          head.appendChild(el("span", "y7nt-plugin-name", p.name || p.slug));
          head.appendChild(el("span", "y7nt-badge y7nt-badge-mono", "v" + (p.version || "0.0.0")));
          if (p.type) head.appendChild(el("span", "y7nt-badge", p.type));
          if (p.replacedByShim) {
            head.appendChild(el("span", "y7nt-badge y7nt-badge-brand", "Y7NT Clean-Room 替代"));
          } else if (p.incompatible) {
            head.appendChild(el("span", "y7nt-badge y7nt-badge-danger", "不兼容"));
          } else if (p.pendingDelete) {
            head.appendChild(el("span", "y7nt-badge y7nt-badge-danger", "待删除"));
          } else if (p.disabled) {
            head.appendChild(el("span", "y7nt-badge y7nt-badge-warn", "已禁用"));
          } else {
            head.appendChild(el("span", "y7nt-badge y7nt-badge-ok", "已启用"));
          }
          var lat = latMap[p.slug];
          if (lat) {
            var avg = lat.avgMs !== undefined ? lat.avgMs : lat.meanMs;
            var throttled = Boolean(lat.throttled || lat.isolated);
            var slowCalls = typeof lat.slowCalls === "number" ? lat.slowCalls : 0;
            head.appendChild(el(
              "span",
              "y7nt-badge y7nt-chip-latency " + (throttled ? "y7nt-badge-danger" : ""),
              formatMs(avg) + " ms",
            ));
            if (!throttled && slowCalls > 0) {
              var slowBadge = el(
                "span",
                "y7nt-badge y7nt-badge-warn y7nt-chip-slow",
                "慢调用 " + slowCalls + "/5",
              );
              slowBadge.setAttribute("title", "已触发 " + slowCalls + " 次慢调用警告，连续 5 次将自动熔断");
              head.appendChild(slowBadge);
            }
          }
          main.appendChild(head);
          if (p.description) {
            main.appendChild(el("div", "y7nt-plugin-desc", p.description));
          }
          var metaLine = el("div", "y7nt-plugin-meta");
          metaLine.appendChild(el("span", "", "slug: " + p.slug));
          var authorsStr = formatAuthorsText(p.authors);
          if (authorsStr) {
            metaLine.appendChild(el("span", "", "· 作者: " + authorsStr));
          }
          var repoUrl = normalizeSafeHttpUrl(p.repository);
          if (repoUrl) {
            var repoLink = el("a", "y7nt-repo-link", "仓库");
            repoLink.setAttribute("href", repoUrl);
            repoLink.setAttribute("target", "_blank");
            repoLink.setAttribute("rel", "noopener noreferrer");
            repoLink.setAttribute("title", repoUrl);
            repoLink.addEventListener("click", function (ev) {
              if (ev && typeof ev.preventDefault === "function") ev.preventDefault();
              var ll = __root.LiteLoader;
              if (ll && ll.api && typeof ll.api.openExternal === "function") {
                ll.api.openExternal(repoUrl);
              }
            });
            metaLine.appendChild(el("span", "", "·"));
            metaLine.appendChild(repoLink);
          }
          main.appendChild(metaLine);
          if (Array.isArray(p.dependencies) && p.dependencies.length > 0) {
            var depsRow = el("div", "y7nt-plugin-deps");
            depsRow.appendChild(el("span", "y7nt-meta-key", "依赖:"));
            for (var di = 0; di < p.dependencies.length; di++) {
              if (typeof p.dependencies[di] === "string" && p.dependencies[di].trim()) {
                depsRow.appendChild(el("span", "y7nt-chip-dep", p.dependencies[di].trim()));
              }
            }
            main.appendChild(depsRow);
          }

          var actions = el("div", "y7nt-plugin-actions");
          var sw = el("setting-switch");
          var enabled = !p.disabled;
          safeToggleAttr(sw, "is-active", enabled);
          if (p.replacedByShim && p.virtual) {
            safeToggleAttr(sw, "is-disabled", true);
          } else {
            sw.addEventListener("click", function () {
              if (sw.hasAttribute("is-disabled")) return;
              var nextEnabled = !sw.hasAttribute("is-active");
              ctrl.togglePlugin(p, nextEnabled);
            });
          }
          actions.appendChild(sw);

          if (!p.virtual) {
            var del = makeBtn("y7nt-btn y7nt-btn-sm y7nt-btn-danger-ghost", TRASH_SVG, "删除");
            del.btn.addEventListener("click", function () {
              pendingDeletePlugin = p;
              modalTargetName.textContent = p.name || p.slug;
              modalTargetSlug.textContent = p.slug;
              safeToggleAttr(deleteDataSwitch, "is-active", false);
              deleteDataRow.classList.remove("is-armed");
              safeToggleAttr(deleteModal, "is-active", true);
            });
            actions.appendChild(del.btn);
          }

          card.appendChild(tile);
          card.appendChild(main);
          card.appendChild(actions);
          listEl.appendChild(card);
        })(matched[mi]);
      }
    }

    function sync() {
      ctrl.syncBanners(restartBanner, noticeBanner);
      syncFilterPills();
      renderList();
    }

    ctrl.subscribe(sync);
    view.appendChild(root);
    sync();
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

    // 1. Create shared state controller & mount the 2 dedicated Y7NT tabs
    var controller = createY7ntController();
    var y7ntInfoView = document.createElement("div");
    y7ntInfoView.classList.add("tab-view", "y7nt_config_view");
    createNavItem("y7nt", "Y7NT 信息", Y7NT_LOGO_SVG, "", y7ntInfoView);
    buildY7ntInfoPanel(y7ntInfoView, controller);

    var y7ntPluginsView = document.createElement("div");
    y7ntPluginsView.classList.add("tab-view", "y7nt_plugins_view");
    createNavItem("y7nt-plugins", "插件管理", PLUGINS_ICON_SVG, "", y7ntPluginsView);
    buildY7ntPluginsPanel(y7ntPluginsView, controller);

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
        if (typeof entry.module.onVueComponentMount === "function") {
          vueMountListeners.add(entry.module.onVueComponentMount);
        }
        if (typeof entry.module.onVueComponentUnmount === "function") {
          vueUnmountListeners.add(entry.module.onVueComponentUnmount);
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

  var __pendingBeforeMount = Array.isArray(__root.__y7ntPendingPlugins)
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

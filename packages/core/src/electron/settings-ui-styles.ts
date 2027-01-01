/**
 * Y7NT v1.2.1 Settings UI design tokens, CSS stylesheet, and inline SVG icons.
 *
 * Pure ES2020 string constants with:
 *   - zero Node imports
 *   - zero external dependencies, CDNs, or web fonts
 *   - zero runtime timers, XHR, or synchronous IPC
 *
 * Consumed by `settings-ui.ts` to render the adaptive light/dark 3-page
 * QQNT Settings UI (`Y7NT` + `插件管理` + `插件商店`).
 */

/** Compact geometric Y7 mark for left-nav and masthead. */
export const Y7NT_LOGO_SVG =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none">' +
  '<rect x="2" y="2" width="20" height="20" rx="6" fill="var(--brand_standard,#09f)" fill-opacity="0.14" stroke="var(--brand_standard,#09f)" stroke-width="1.5"/>' +
  '<path d="M6.6 7.6L10.2 12.6V16.6M13.8 7.6L10.2 12.6M13.3 7.6H17.6L14.2 16.6" stroke="var(--brand_standard,#09f)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>' +
  "</svg>";

/** Modular 4-block icon for the `插件管理` left-nav entry. */
export const Y7NT_PLUGINS_ICON_SVG =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none">' +
  '<rect x="3.5" y="3.5" width="7" height="7" rx="2" stroke="currentColor" stroke-width="1.6"/>' +
  '<rect x="13.5" y="3.5" width="7" height="7" rx="2" stroke="currentColor" stroke-width="1.6"/>' +
  '<rect x="3.5" y="13.5" width="7" height="7" rx="2" stroke="currentColor" stroke-width="1.6"/>' +
  '<path d="M17 13.5v7M13.5 17h7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>' +
  "</svg>";

/** Store / marketplace icon for the `插件商店` left-nav entry. */
export const Y7NT_STORE_SVG =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none">' +
  '<path d="M4 9.5L5.6 4.5h12.8L20 9.5M4 9.5h16M4 9.5v9a1.5 1.5 0 001.5 1.5h13a1.5 1.5 0 001.5-1.5v-9M9.5 20v-5.5h5V20" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>' +
  "</svg>";

/** Default fallback icon for plugins without a custom thumbnail. */
export const Y7NT_DEFAULT_PLUGIN_SVG =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none">' +
  '<rect x="3.5" y="3.5" width="17" height="17" rx="5" stroke="currentColor" stroke-opacity="0.7" stroke-width="1.5"/>' +
  '<path d="M9 12h6M12 9v6" stroke="currentColor" stroke-opacity="0.85" stroke-width="1.5" stroke-linecap="round"/>' +
  "</svg>";

/** Shield-check icon for safe mode badge. */
export const Y7NT_SHIELD_SVG =
  '<svg viewBox="0 0 16 16" width="12" height="12" fill="none">' +
  '<path d="M8 1.5l5 2v4.1c0 3.1-2.1 5.7-5 6.9-2.9-1.2-5-3.8-5-6.9V3.5l5-2z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>' +
  '<path d="M5.7 8.1l1.6 1.6 3.2-3.4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>' +
  "</svg>";

/** Node/kernel icon for bot mode badge. */
export const Y7NT_BOT_SVG =
  '<svg viewBox="0 0 16 16" width="12" height="12" fill="none">' +
  '<rect x="2.5" y="4" width="11" height="8.5" rx="2.2" stroke="currentColor" stroke-width="1.35"/>' +
  '<path d="M8 1.8V4M5.8 8.2h.01M10.2 8.2h.01M6 10.4h4" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/>' +
  "</svg>";

/** Search magnifier icon for plugin filter bar. */
export const Y7NT_SEARCH_SVG =
  '<svg viewBox="0 0 16 16" width="14" height="14" fill="none">' +
  '<circle cx="7" cy="7" r="4.5" stroke="currentColor" stroke-width="1.4"/>' +
  '<path d="M10.4 10.4L13.5 13.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>' +
  "</svg>";

/** Compact clear / dismiss icon. */
export const Y7NT_CLEAR_SVG =
  '<svg viewBox="0 0 16 16" width="12" height="12" fill="none">' +
  '<path d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>' +
  "</svg>";

/** Upload/package-install icon for the primary plugin install button. */
export const Y7NT_UPLOAD_SVG =
  '<svg viewBox="0 0 16 16" width="14" height="14" fill="none">' +
  '<path d="M8 10.2V2.8M5.2 5.4L8 2.6l2.8 2.8M2.8 10.5v1.3a1.6 1.6 0 001.6 1.6h7.2a1.6 1.6 0 001.6-1.6v-1.3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>' +
  "</svg>";

/** Folder icon for quick-open directory actions. */
export const Y7NT_FOLDER_SVG =
  '<svg viewBox="0 0 16 16" width="14" height="14" fill="none">' +
  '<path d="M2 4.3A1.3 1.3 0 013.3 3h2.8l1.4 1.6h5.2A1.3 1.3 0 0114 5.9v5.8a1.3 1.3 0 01-1.3 1.3H3.3A1.3 1.3 0 012 11.7V4.3z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/>' +
  "</svg>";

/** Document/log icon for the boot log action. */
export const Y7NT_LOG_SVG =
  '<svg viewBox="0 0 16 16" width="14" height="14" fill="none">' +
  '<rect x="3" y="2" width="10" height="12" rx="1.6" stroke="currentColor" stroke-width="1.35"/>' +
  '<path d="M5.5 5.5h5M5.5 8h5M5.5 10.5h3.2" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/>' +
  "</svg>";

/** Refresh icon for manual telemetry/state reload. */
export const Y7NT_REFRESH_SVG =
  '<svg viewBox="0 0 16 16" width="14" height="14" fill="none">' +
  '<path d="M13 8a5 5 0 11-1.5-3.6L13 6M13 2.8V6h-3.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>' +
  "</svg>";

/** Copy icon for masked Router token copy action. */
export const Y7NT_COPY_SVG =
  '<svg viewBox="0 0 16 16" width="13" height="13" fill="none">' +
  '<rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.5" stroke="currentColor" stroke-width="1.35"/>' +
  '<path d="M3 10.5V4.3A1.3 1.3 0 014.3 3h6.2" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/>' +
  "</svg>";

/** Trash icon for plugin delete ghost button. */
export const Y7NT_TRASH_SVG =
  '<svg viewBox="0 0 16 16" width="13" height="13" fill="none">' +
  '<path d="M2.8 4.2h10.4M6 4.2V2.9a.9.9 0 01.9-.9h2.2a.9.9 0 01.9.9v1.3M4.4 4.2l.6 8.3a1.2 1.2 0 001.2 1.1h3.6a1.2 1.2 0 001.2-1.1l.6-8.3" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>' +
  "</svg>";

/** Warning triangle icon for restart banners and delete warnings. */
export const Y7NT_WARNING_SVG =
  '<svg viewBox="0 0 16 16" width="14" height="14" fill="none">' +
  '<path d="M8 2.2l6 10.8H2L8 2.2z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/>' +
  '<path d="M8 6.4v3.1M8 11.4h.01" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>' +
  "</svg>";

/** Info circle icon for non-blocking notices. */
export const Y7NT_INFO_SVG =
  '<svg viewBox="0 0 16 16" width="14" height="14" fill="none">' +
  '<circle cx="8" cy="8" r="5.8" stroke="currentColor" stroke-width="1.35"/>' +
  '<path d="M8 7.2v3.6M8 5h.01" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>' +
  "</svg>";

/** Calm geometric empty-state illustration for empty / no-match views. */
export const Y7NT_EMPTY_SVG =
  '<svg viewBox="0 0 40 40" width="36" height="36" fill="none">' +
  '<rect x="6" y="10" width="28" height="22" rx="5" stroke="currentColor" stroke-opacity="0.45" stroke-width="1.5"/>' +
  '<path d="M6 17h9l2.2 3h5.6l2.2-3h9" stroke="currentColor" stroke-opacity="0.55" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<path d="M16.5 25.5h7" stroke="currentColor" stroke-opacity="0.35" stroke-width="1.5" stroke-linecap="round"/>' +
  "</svg>";

/** Shared chevron-down icon for `setting-list` / `setting-select`. */
export const Y7NT_CHEVRON_DOWN_SVG =
  '<svg viewBox="0 0 16 16" fill="none">' +
  '<path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>' +
  "</svg>";

/** Shared close icon for `setting-modal`. */
export const Y7NT_CLOSE_SVG =
  '<svg viewBox="0 0 16 16" fill="none">' +
  '<path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>' +
  "</svg>";

/** Shared check icon for `setting-option`. */
export const Y7NT_CHECK_SVG =
  '<svg viewBox="0 0 16 16" fill="none">' +
  '<path d="M2.5 8l3.5 3.5L13.5 4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>' +
  "</svg>";

/**
 * Compact, native QQNT adaptive stylesheet for all 3 Y7NT Settings pages
 * (`data-slug="y7nt"`, `data-slug="y7nt-plugins"`, `data-slug="y7nt-market"`).
 */
export const SETTINGS_UI_PANEL_CSS = [
  '.setting-tab,.y7nt-panel,.y7nt-section,.y7nt-hero,.y7nt-telemetry-cell,.y7nt-meta-list,.y7nt-policy-list,.y7nt-policy-text,.y7nt-plugins-header-main,.y7nt-plugin-list,.y7nt-plugin-main,.y7nt-modal-body,.y7nt-dir-row{display:flex;flex-direction:column}',
  '.setting-tab .nav-bar{flex-shrink:0}',
  '.setting-tab .nav-bar.liteloader.y7nt-nav-bar{display:flex;flex-direction:column;flex:1;gap:2px;margin-top:12px;padding-top:10px;border-top:1px solid var(--border_secondary,rgba(127,127,127,.18));overflow:hidden auto}',
  '.y7nt-nav-item .q-icon svg,.y7nt-plugin-tile svg{width:18px;height:18px;display:block}',
  '.y7nt-nav-item:focus-visible{outline:2px solid var(--brand_standard,#09f);outline-offset:-2px}',
  '.setting-main .q-scroll-view.liteloader.y7nt-setting-view{flex:1;min-width:0;width:100%;max-width:100%;overflow-x:hidden;overflow-y:auto}',
  '.setting-main .q-scroll-view.liteloader.y7nt-setting-view .tab-view{width:100%;max-width:100%;min-width:0;padding:18px 20px 32px;font-size:13px;color:var(--text_primary,inherit);box-sizing:border-box}',
  '.y7nt-panel{--b:var(--brand_standard,#09f);--s:var(--fill_light_primary,rgba(127,127,127,.07));--si:var(--bg_bottom_light,rgba(127,127,127,.11));--t-bg:var(--bg_bottom_standard,#fff);--bd:var(--border_secondary,rgba(127,127,127,.18));--bds:var(--border_dark,rgba(127,127,127,.36));--i:var(--text_primary,inherit);--i2:var(--text_secondary,rgba(127,127,127,.82));--m:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;--ok:color-mix(in srgb,#22c55e 74%,var(--text_primary,#1a1d21));--wa:color-mix(in srgb,#f59e0b 78%,var(--text_primary,#1a1d21));--dg:color-mix(in srgb,#ef4444 82%,var(--text_primary,#1a1d21));--bi:color-mix(in srgb,var(--brand_standard,#09f) 80%,var(--text_primary,#1a1d21));--dgb:rgba(239,68,68,.32);gap:16px;width:100%;max-width:min(820px,100%);min-width:0;container-type:inline-size;overflow-wrap:anywhere;margin:0 auto;padding:2px 0 8px;box-sizing:border-box;color:var(--i)}',
  '.y7nt-panel *,.y7nt-panel *::before,.y7nt-panel *::after{box-sizing:border-box}',
  '.y7nt-panel :is(button,input,select,textarea,setting-button,setting-switch,setting-link):focus-visible{outline:2px solid var(--b);outline-offset:2px;border-radius:6px}',
  '.y7nt-mono{font-family:var(--m);font-variant-numeric:tabular-nums}',
  '.y7nt-card,.y7nt-plugins-header,.y7nt-plugin-card{background:var(--s);border:1px solid var(--bd);border-radius:8px}',
  '.y7nt-card{overflow:hidden}',
  '.y7nt-section{gap:6px}.y7nt-section-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:0 4px}',
  '.y7nt-section-title{margin:0;font-size:12px;font-weight:500;color:var(--i2)}',
  '.y7nt-hero{gap:0;padding:4px 2px 2px}',
  '.y7nt-hero-top,.y7nt-toolbar{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px}',
  '.y7nt-plugins-header{display:flex;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;gap:12px;padding:14px 16px;transition:border-color .14s,background-color .14s}',
  '.y7nt-plugins-header-main{flex:1 1 240px;gap:4px;min-width:0}',
  '.y7nt-plugins-header .y7nt-btn-group{flex:0 0 auto;align-items:center;padding-top:1px}',
  '.y7nt-toolbar{gap:10px}',
  '.y7nt-hero-left{display:flex;align-items:center;gap:10px;flex:1 1 200px;min-width:0}',
  '.y7nt-hero-logo,.y7nt-hero-logo svg{width:32px;height:32px;display:block;flex-shrink:0}',
  '.y7nt-hero-title-row{display:flex;align-items:baseline;flex-wrap:wrap;gap:8px;min-width:0}',
  '.y7nt-hero-title{font-size:17px;font-weight:600;line-height:1.3;letter-spacing:-.01em}',
  '.y7nt-hero-ver{font-size:12px;color:var(--i2);font-family:var(--m);font-variant-numeric:tabular-nums}',
  '.y7nt-hero-sub{font-size:12px;line-height:1.45;color:var(--i2);margin-top:1px}',
  '.y7nt-pill-row,.y7nt-btn-group,.y7nt-router-row,.y7nt-stat-strip,.y7nt-plugin-head,.y7nt-plugin-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px}',
  '.y7nt-btn-group{gap:6px}.y7nt-plugin-meta{gap:2px 10px}.y7nt-stat-strip{gap:12px}',
  '.y7nt-pill-row,.y7nt-plugin-head,.y7nt-plugin-deps,.y7nt-toolbar,.y7nt-card,.y7nt-hero,.y7nt-telemetry-grid,.y7nt-plugins-header,.y7nt-plugins-header-cta,.y7nt-filter-bar,.y7nt-market-controls,.y7nt-dir-head{min-width:0;max-width:100%}',
  '.y7nt-banner,.y7nt-plugin-card,.y7nt-plugin-card-top,.y7nt-cfg-row,.y7nt-meta-row,.y7nt-policy-row,.y7nt-ledger-row,.y7nt-market-row,.y7nt-market-status,.y7nt-dir-head,.y7nt-diag-actions{flex-wrap:wrap;min-width:0;max-width:100%}',
  '.y7nt-badge{display:inline-flex;align-items:center;gap:4px;padding:1px 6px;border-radius:4px;font-size:11px;font-weight:500;line-height:1.5;font-variant-numeric:tabular-nums;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis;color:var(--i2);background:rgba(127,127,127,.11);border:1px solid transparent}',
  '.y7nt-badge-t{display:block}',
  '.y7nt-badge-ok{background:rgba(34,197,94,.11);border-color:rgba(34,197,94,.24);color:var(--ok)}',
  '.y7nt-badge-warn{background:rgba(245,158,11,.12);border-color:rgba(245,158,11,.28);color:#b45309;color:var(--wa)}',
  '.y7nt-badge-brand{background:rgba(0,153,255,.10);border-color:rgba(0,153,255,.22);color:var(--bi)}',
  '.y7nt-badge-danger{background:rgba(239,68,68,.10);border-color:var(--dgb);color:var(--dg)}',
  '.y7nt-badge-mono,.y7nt-chip-latency{font-family:var(--m);font-weight:500}',
  '.y7nt-badge-shield svg{width:12px;height:12px;display:block;flex-shrink:0}',
  '.y7nt-live-dot,.y7nt-status-dot{width:6px;height:6px;border-radius:50%;flex-shrink:0;background:#22c55e}',
  '.y7nt-status-dot.is-fallback{background:#f59e0b}',
  '.y7nt-banner{display:none;align-items:center;justify-content:space-between;gap:10px;padding:9px 14px;border-radius:8px;font-size:12px;line-height:1.45;background:rgba(245,158,11,.11);border:1px solid rgba(245,158,11,.30)}',
  '.y7nt-banner.is-visible{display:flex}',
  '.y7nt-banner-main{display:inline-flex;align-items:center;gap:8px;flex:1 1 200px;min-width:0;word-break:break-word}',
  '.y7nt-banner svg{width:14px;height:14px;flex-shrink:0;color:var(--wa)}',
  '.y7nt-banner-info{background:rgba(0,153,255,.09);border-color:rgba(0,153,255,.24)}.y7nt-banner-info svg{color:var(--bi)}',
  '.y7nt-banner-danger{background:rgba(239,68,68,.10);border-color:var(--dgb)}.y7nt-banner-danger svg{color:var(--dg)}',
  '.y7nt-version-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr))}',
  '.y7nt-version-cell{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;padding:12px 6px;min-width:0;text-align:center}',
  '.y7nt-version-cell+.y7nt-version-cell::before{content:"";position:absolute;left:0;top:12px;bottom:12px;width:1px;background:var(--bd)}',
  '.y7nt-version-name{font-size:12px;font-weight:500;color:var(--i);white-space:nowrap}',
  '.y7nt-version-val{font-size:11px;color:var(--i2);font-family:var(--m);font-variant-numeric:tabular-nums;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '.y7nt-dir-row{gap:6px;padding:12px 16px}',
  '.y7nt-dir-head{display:flex;align-items:center;justify-content:space-between;gap:8px}',
  '.y7nt-path-link{display:block;width:100%;max-width:100%;min-width:0;font-size:12px;line-height:1.45;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left}',
  '.y7nt-telemetry-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));border-bottom:1px solid var(--bd)}',
  '.y7nt-telemetry-cell{gap:4px;padding:12px 16px;min-width:0}',
  '.y7nt-telemetry-cell:nth-child(odd){border-right:1px solid var(--bd)}',
  '.y7nt-perf-label{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11.5px;font-weight:500;color:var(--i2)}',
  '.y7nt-perf-value{font:500 13px/1.35 var(--m);font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '.y7nt-diag-sub{padding:8px 16px 6px;font-size:11.5px;font-weight:500;color:var(--i2);border-bottom:1px solid var(--bd)}',
  '.y7nt-diag-body{border-top:1px solid var(--bd)}',
  '.y7nt-diag-actions{display:flex;align-items:center;gap:8px;padding:11px 16px;border-top:1px solid var(--bd)}',
  '.y7nt-kv-val{font-size:12.5px;min-width:0;max-width:100%;overflow-wrap:anywhere;text-align:right;color:var(--i2)}',
  '.y7nt-perf-table .num,.y7nt-stat strong,.y7nt-filter-count{font-variant-numeric:tabular-nums}',
  '.y7nt-meta-row,.y7nt-policy-row{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:11px 16px;border-bottom:1px solid var(--bd)}',
  '.y7nt-meta-row:last-child,.y7nt-policy-row:last-child,.y7nt-perf-table tbody tr:last-child td{border-bottom:0}',
  '.y7nt-meta-key,.y7nt-policy-desc{font-size:12px;color:var(--i2)}.y7nt-meta-key{flex-shrink:0}',
  '.y7nt-policy-text{gap:2px;flex:1 1 200px;min-width:0}.y7nt-policy-title{font-size:13px;font-weight:500;line-height:1.35}.y7nt-policy-desc{line-height:1.45}',
  '.y7nt-perf-table-wrap{width:100%;overflow-x:auto}.y7nt-perf-table{width:100%;border-collapse:collapse;font-size:12px}',
  '.y7nt-perf-table th,.y7nt-perf-table td{text-align:left;padding:8px 14px;border-bottom:1px solid var(--bd)}',
  '.y7nt-perf-table th{font-size:11px;font-weight:500;color:var(--i2);background:var(--si);white-space:nowrap}',
  '.y7nt-perf-table .num{font-family:var(--m);text-align:right;white-space:nowrap}',
  '.y7nt-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:29px;padding:0 11px;border-radius:6px;font:500 12px/1 inherit;color:var(--i);background:0 0;border:1px solid var(--bds);cursor:pointer;white-space:nowrap;transition:background-color .14s,border-color .14s,color .14s}',
  '.y7nt-btn svg{width:13px;height:13px;display:block;flex-shrink:0}',
  '.y7nt-btn:hover:not(:disabled){background:rgba(127,127,127,.10)}.y7nt-btn:active:not(:disabled){background:rgba(127,127,127,.18)}.y7nt-btn:disabled{opacity:.5;cursor:not-allowed}',
  '.y7nt-btn-sm{height:26px;padding:0 10px;font-size:11.5px;border-radius:5px}',
  '.y7nt-btn-primary{background:var(--b);border-color:var(--b);color:#fff;font-weight:500}',
  '.y7nt-btn-primary:hover:not(:disabled){filter:brightness(1.06)}',
  '.y7nt-btn-primary:active:not(:disabled){filter:brightness(.94)}',
  '.y7nt-btn-warn{background:rgba(245,158,11,.12);border-color:rgba(180,83,9,.38);color:#b45309;color:var(--wa);font-weight:500}',
  '.y7nt-btn-warn:hover:not(:disabled){background:rgba(245,158,11,.20)}',
  '.y7nt-btn-warn-outline{background:rgba(245,158,11,.08);border-color:rgba(180,83,9,.32);color:#b45309;opacity:1}',
  '.y7nt-btn-warn-outline:disabled{opacity:.92}',
  '.y7nt-btn-installed{background:rgba(22,163,74,.08);border-color:rgba(21,128,61,.30);color:#15803d;opacity:1}',
  '.y7nt-btn-installed:disabled{opacity:.92}',
  '.y7nt-btn-danger-ghost{border-color:transparent;color:var(--dg)}.y7nt-btn-danger-ghost:hover:not(:disabled){background:rgba(239,68,68,.10);border-color:var(--dgb)}',
  '.y7nt-btn-danger{background:#dc2626;border-color:#dc2626;color:#fff;font-weight:500}.y7nt-btn-danger:hover:not(:disabled){filter:brightness(1.05)}',
  '.y7nt-dropzone.is-dragover{border:1.5px dashed var(--b);background:rgba(0,153,255,.06)}',
  '.y7nt-plugins-header-cta{display:flex;flex-direction:column;align-items:flex-end;gap:4px;flex:0 0 auto}',
  '.y7nt-plugins-hint{font-size:11px;color:var(--i2)}',
  '.y7nt-plugin-deps{display:flex;flex-wrap:wrap;align-items:center;gap:4px;margin-top:2px}',
  '.y7nt-chip-dep{padding:1px 6px;border-radius:4px;font-size:11px;line-height:1.45;background:var(--si);border:1px solid var(--bd);color:var(--i2)}',
  '.y7nt-repo-link{color:var(--bi);text-decoration:none;cursor:pointer}.y7nt-repo-link:hover{text-decoration:underline}',
  '.y7nt-stat{display:inline-flex;align-items:baseline;gap:4px;font-size:12px;color:var(--i2);font-variant-numeric:tabular-nums}',
  '.y7nt-stat-btn{padding:1px 6px;border:1px solid transparent;border-radius:5px;background:0 0;font:inherit;cursor:pointer}.y7nt-stat-btn:hover{border-color:var(--bd);background:var(--si)}.y7nt-stat-btn.is-active{border-color:var(--wa);background:rgba(245,158,11,.10)}',
  '.y7nt-stat strong{font-size:12.5px;font-weight:600;color:var(--i)}.y7nt-stat-ok strong{color:var(--ok)}.y7nt-stat-warn strong{color:var(--wa)}',
  '.y7nt-search-box{position:relative;display:flex;align-items:center;flex:1 1 160px;min-width:0;max-width:100%}',
  '.y7nt-search-icon{position:absolute;left:9px;display:inline-flex;color:var(--i2);pointer-events:none}',
  '.y7nt-search-input{width:100%;height:30px;padding:0 28px 0 30px;border-radius:6px;border:1px solid var(--bd);background:var(--si);color:var(--i);font:inherit;font-size:12px;outline:none;color-scheme:light dark;transition:border-color .14s}',
  '.y7nt-search-input::placeholder{color:var(--i2);opacity:.78}.y7nt-search-input:hover{border-color:var(--bds)}.y7nt-search-input:focus{border-color:var(--b)}',
  '.y7nt-search-clear{position:absolute;right:5px;display:none;align-items:center;justify-content:center;width:20px;height:20px;padding:0;border:0;border-radius:4px;background:0 0;color:var(--i2);cursor:pointer}',
  '.y7nt-search-clear.is-visible{display:inline-flex}.y7nt-search-clear:hover{background:rgba(127,127,127,.14);color:var(--i)}',
  '.y7nt-filter-bar{display:inline-flex;flex-wrap:wrap;align-items:center;align-self:flex-start;width:fit-content;max-width:100%;gap:2px;padding:3px;border-radius:7px;background:var(--si);border:1px solid var(--bd)}',
  '.y7nt-filter-pill{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 10px;border:0;border-radius:5px;background:0 0;color:var(--i2);font:500 12px inherit;cursor:pointer;transition:background-color .14s,color .14s}',
  '.y7nt-filter-pill:hover{color:var(--i);background:rgba(127,127,127,.08)}',
  '.y7nt-filter-pill.is-active{background:var(--s);color:var(--i);font-weight:600;box-shadow:inset 0 0 0 1px var(--bd)}',
  '.y7nt-filter-count{font-size:10.5px;opacity:.72}',
  '.y7nt-plugin-list{gap:8px}',
  '.y7nt-plugin-card{display:flex;align-items:flex-start;gap:12px;width:100%;padding:13px 15px;transition:border-color .14s}',
  '.y7nt-plugin-card:hover{border-color:var(--bds)}',
  '.y7nt-plugin-tile{--h:205;display:flex;align-items:center;justify-content:center;width:36px;height:36px;flex-shrink:0;border-radius:8px;font-size:13px;font-weight:600;user-select:none;overflow:hidden;background:hsla(var(--h),58%,50%,.12);color:hsl(var(--h),58%,40%);color:color-mix(in srgb,hsl(var(--h),60%,44%) 78%,var(--text_primary,#1a1d21));border:1px solid hsla(var(--h),52%,48%,.18)}',
  '.y7nt-plugin-tile img{width:100%;height:100%;object-fit:cover;display:block}',
  '.y7nt-tile-0{--h:205}.y7nt-tile-1{--h:152}.y7nt-tile-2{--h:262}.y7nt-tile-3{--h:32}.y7nt-tile-4{--h:344}.y7nt-tile-5{--h:184}.y7nt-tile-shim{--h:204}',
  '.y7nt-plugin-main{flex:1 1 200px;min-width:0;gap:3px}.y7nt-plugin-name{font-size:13.5px;font-weight:600;line-height:1.35}',
  '.y7nt-plugin-ver{font-size:11.5px;color:var(--i2);font-family:var(--m);font-variant-numeric:tabular-nums}',
  '.y7nt-plugin-desc{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;font-size:12px;line-height:1.45;color:var(--i2);word-break:break-word}',
  '.y7nt-plugin-meta{font-size:11.5px;color:var(--i2);opacity:.86}',
  '.y7nt-meta-seg{white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}',
  '.y7nt-plugin-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;flex:0 1 auto;max-width:100%;margin-left:auto;padding-top:2px}',
  '.y7nt-plugin-disabled{border-style:dashed}.y7nt-plugin-disabled :is(.y7nt-plugin-tile,.y7nt-plugin-name,.y7nt-plugin-desc){opacity:.54}',
  '.y7nt-plugin-deleted,.y7nt-plugin-incompatible{border-color:var(--dgb)}',
  '.y7nt-plugin-deleted{background:rgba(239,68,68,.04)}.y7nt-plugin-deleted .y7nt-plugin-name{text-decoration:line-through;opacity:.62}.y7nt-plugin-deleted .y7nt-plugin-tile{opacity:.45;filter:grayscale(.7)}',
  '.y7nt-empty{padding:16px 12px;text-align:center;font-size:12px;color:var(--i2)}',
  '.y7nt-empty-state{display:flex;flex-direction:column;align-items:center;gap:8px;padding:28px 20px;text-align:center;border-radius:8px;background:var(--s);border:1px dashed var(--bd);color:var(--i2)}',
  '.y7nt-empty-state svg{width:36px;height:36px;display:block;opacity:.72}.y7nt-empty-title{font-size:13px;font-weight:600;color:var(--i)}.y7nt-empty-desc{max-width:340px;font-size:12px;line-height:1.5}.y7nt-empty-actions{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:4px}',
  '.y7nt-modal-body{--b:var(--brand_standard,#09f);--s:var(--bg_bottom_standard,var(--fill_light_primary,#fff));--si:var(--fill_light_primary,#f3f4f6);--bd:var(--border_secondary,#d0d5dd);--bds:var(--border_dark,#b8c0cc);--i:var(--text_primary,#1a1d21);--i2:var(--text_secondary,#5c6470);--m:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;--ok:#15803d;--wa:#b45309;--wab:rgba(180,83,9,.36);--dg:#dc2626;--dgb:rgba(220,38,38,.36);--bi:color-mix(in srgb,var(--b) 80%,var(--i));gap:12px;font-size:13px;line-height:1.5;background:var(--t-bg,#fff);color:var(--t-fg,#1a1d21)}',
  '.y7nt-modal-target,.y7nt-modal-row{padding:10px 12px;border-radius:6px;font-size:12px;border:1px solid var(--bd);background:var(--si);color:var(--i)}',
  '.y7nt-modal-target code{font-family:var(--m);font-size:11px;opacity:.85}',
  '.y7nt-modal-row{display:flex;align-items:center;justify-content:space-between;gap:12px}.y7nt-modal-row.is-armed{background:rgba(239,68,68,.10);border-color:var(--dgb)}',
  '.y7nt-modal-check{justify-content:flex-start;gap:8px;cursor:pointer}.y7nt-modal-check input{margin:0;flex-shrink:0}',
  '.y7nt-modal-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;margin-top:4px}',
  '.y7nt-detail-grid{display:grid;grid-template-columns:80px minmax(0,1fr);gap:6px 10px;font-size:12px}.y7nt-detail-k{color:var(--i2)}.y7nt-detail-v{word-break:break-word}',
  '.y7nt-perm-list,.y7nt-cfg-wrap{display:flex;flex-direction:column;gap:6px}',
  '.y7nt-perm-item{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding:8px 10px;border-radius:6px;background:var(--si);border:1px solid var(--bd);color:var(--i);font-size:12px}',
  '.y7nt-perm-check{display:flex;align-items:flex-start;gap:8px;padding:9px 11px;border-radius:6px;font-size:12px;line-height:1.45;background:rgba(239,68,68,.09);border:1px solid var(--dgb);color:var(--i);cursor:pointer}',
  '.y7nt-perm-check input{margin-top:2px;flex-shrink:0}',
  '.y7nt-ledger-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 16px;border-bottom:1px solid var(--bd)}.y7nt-ledger-row:last-child{border-bottom:0}',
  '.y7nt-ledger-main{display:flex;flex-direction:column;gap:4px;min-width:0}',
  '.y7nt-cfg-wrap{margin-top:8px;padding:12px 14px;border-radius:6px;background:var(--si);border:1px solid var(--bd)}',
  '.y7nt-cfg-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 0;font-size:12px}',
  '.y7nt-cfg-row>:first-child{flex:1 1 180px;min-width:0}',
  '.y7nt-cfg-ctrl{display:flex;flex-direction:column;align-items:flex-end;gap:4px;flex:0 1 auto;min-width:0;max-width:100%}',
  '.y7nt-cfg-input,.y7nt-cfg-select,.y7nt-market-input,.y7nt-cfg-textarea{height:28px;padding:0 10px;border-radius:5px;border:1px solid var(--bds);background:var(--si);color:var(--i);font:inherit;font-size:12px;outline:none;width:180px;min-width:0;max-width:100%;color-scheme:light dark;transition:border-color .14s}',
  '.y7nt-cfg-select{cursor:pointer;padding-right:8px}',
  '.y7nt-cfg-select option{background:var(--t-bg,#fff);color:var(--i)}',
  '.y7nt-cfg-textarea{height:auto;min-height:54px;padding:6px 10px;resize:vertical;width:220px}',
  '.y7nt-cfg-json{font-family:var(--m);font-size:11px}',
  '.y7nt-cfg-err{color:var(--dg);font-size:11px}',
  '.y7nt-cfg-secret{display:flex;align-items:center;gap:6px;max-width:100%}',
  '.y7nt-page-head{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;padding:11px 16px;border:0;background:0 0;color:var(--i);font:500 13px/1.3 inherit;cursor:pointer;text-align:left}.y7nt-page-head:hover{background:rgba(127,127,127,.05)}',
  '.y7nt-chevron{display:inline-flex;align-items:center;justify-content:center;color:var(--i2);flex-shrink:0}.y7nt-chevron svg{width:14px;height:14px;display:block;transition:transform .16s ease}',
  '.is-open .y7nt-chevron svg{transform:rotate(-180deg)}',
  '.y7nt-cfg-input:hover,.y7nt-cfg-select:hover,.y7nt-market-input:hover,.y7nt-cfg-textarea:hover{border-color:color-mix(in srgb,var(--b) 50%,var(--bds))}',
  '.y7nt-cfg-input:focus,.y7nt-cfg-select:focus,.y7nt-market-input:focus,.y7nt-cfg-textarea:focus{border-color:var(--b)}',
  '.y7nt-market-settings{display:flex;flex-direction:column;gap:0;padding:0}',
  '.y7nt-market-summary{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;padding:9px 14px}',
  '.y7nt-market-summary-left{display:flex;align-items:center;gap:8px;min-width:0;font-size:12px;color:var(--i2)}',
  '.y7nt-market-toggle{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border:1px solid var(--bd);border-radius:5px;background:0 0;color:var(--i2);font:500 11.5px/1 inherit;cursor:pointer;white-space:nowrap}.y7nt-market-toggle:hover{color:var(--i);background:rgba(127,127,127,.08)}',
  '.y7nt-market-toggle svg{width:12px;height:12px;display:block;transition:transform .16s ease}.y7nt-market-toggle.is-open svg{transform:rotate(-180deg)}',
  '.y7nt-market-drawer{padding:0 14px 8px;border-top:1px solid var(--bd)}',
  '.y7nt-market-mirror{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;width:100%;flex:0 0 auto;padding:10px 0 9px}',
  '.y7nt-market-controls{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-left:auto}',
  '.y7nt-market-controls .y7nt-market-input{width:200px;min-width:0;max-width:100%}',
  '.y7nt-market-row{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;padding:9px 0;border-top:1px solid var(--bd);flex:0 0 auto}',
  '.y7nt-market-status{display:flex;align-items:center;gap:8px;width:100%;padding:9px 0 4px;border-top:1px solid var(--bd);font-size:11.5px;color:var(--i2);flex:0 0 auto;font-variant-numeric:tabular-nums}',
  '.y7nt-market-status-meta{margin-left:auto;font-size:11px;opacity:.78}',
  '.y7nt-src-tabs{display:inline-flex;flex-wrap:wrap;max-width:100%;gap:2px;padding:3px;border-radius:7px;background:var(--si);border:1px solid var(--bd)}',
  '.y7nt-plugin-card-col{flex-direction:column;align-items:stretch;gap:8px}',
  '.y7nt-plugin-card-top{display:flex;align-items:flex-start;gap:12px;width:100%}',
  '.y7nt-toast-stack{position:fixed;top:18px;right:20px;z-index:99999;display:flex;flex-direction:column;gap:8px;max-width:min(360px,calc(100vw - 32px));pointer-events:none;--t-bg:var(--bg_bottom_standard,#fff);--t-fg:var(--text_primary,#1a1d21);--t-bd:var(--border_secondary,#d0d5dd)}',
  '.y7nt-toast{pointer-events:auto;display:flex;align-items:center;gap:9px;padding:10px 13px;border-radius:8px;background:var(--t-bg);color:var(--t-fg);border:1px solid var(--t-bd);box-shadow:0 8px 24px rgba(0,0,0,.20);border-left:3px solid #09f;font-size:12.5px;line-height:1.4;cursor:pointer;opacity:1;animation:y7nt-toast-in .2s ease-out;transition:opacity .16s,transform .16s}',
  '.y7nt-toast svg{width:14px;height:14px;flex-shrink:0}',
  '.y7nt-toast-ok{border-left-color:#16a34a}.y7nt-toast-ok svg{color:#16a34a}',
  '.y7nt-toast-info{border-left-color:#09f}.y7nt-toast-info svg{color:#09f}',
  '.y7nt-toast-warn{border-left-color:#d97706}.y7nt-toast-warn svg{color:#d97706}',
  '.y7nt-toast-danger{border-left-color:#dc2626}.y7nt-toast-danger svg{color:#dc2626}',
  '.y7nt-toast.is-leaving{opacity:0;transform:translateX(12px);pointer-events:none}',
  '.y7nt-toast-stack.y7nt-theme-light{--t-bg:#fff;--t-fg:#1a1d21;--t-bd:#d0d5dd}',
  '[q-theme="dark"] .y7nt-toast-stack,[data-theme="dark"] .y7nt-toast-stack,.y7nt-toast-stack.y7nt-theme-dark{--t-bg:#23262b;--t-fg:#eef1f5;--t-bd:#3c424c}',
  ':is([q-theme="dark"],[data-theme="dark"]) .y7nt-panel,.y7nt-panel.y7nt-theme-dark{--t-bg:#23262b}',
  ':is([q-theme="dark"],[data-theme="dark"]) .y7nt-modal-body,setting-modal.y7nt-theme-dark .y7nt-modal-body,.y7nt-modal-body.y7nt-theme-dark{--t-bg:#23262b;--t-fg:#eef1f5;--s:#23262b;--si:#2c3037;--i:#eef1f5;--i2:#a5adb8;--bd:#3a404a;--bds:#4c5461;--ok:#4ade80;--wa:#fbbf24;--wab:rgba(251,191,36,.42);--dg:#f87171;--dgb:rgba(248,113,113,.42);background:#23262b;color:#eef1f5}',
  ':is([q-theme="dark"],[data-theme="dark"],.y7nt-theme-dark) .y7nt-btn-warn-outline{color:#fbbf24;background:rgba(245,158,11,.14);border-color:rgba(251,191,36,.42)}',
  ':is([q-theme="dark"],[data-theme="dark"],.y7nt-theme-dark) .y7nt-btn-installed{color:#4ade80;background:rgba(34,197,94,.12);border-color:rgba(74,222,128,.38)}',
  '@media (prefers-color-scheme:dark){:root:not([q-theme="light"],[data-theme="light"]) .y7nt-panel{--t-bg:#23262b}:root:not([q-theme="light"],[data-theme="light"]) .y7nt-toast-stack:not(.y7nt-theme-light){--t-bg:#23262b;--t-fg:#eef1f5;--t-bd:#3c424c}:root:not([q-theme="light"],[data-theme="light"]) .y7nt-modal-body:not(.y7nt-theme-light){--t-bg:#23262b;--t-fg:#eef1f5;--s:#23262b;--si:#2c3037;--i:#eef1f5;--i2:#a5adb8;--bd:#3a404a;--bds:#4c5461;--ok:#4ade80;--wa:#fbbf24;--wab:rgba(251,191,36,.42);--dg:#f87171;--dgb:rgba(248,113,113,.42);background:#23262b;color:#eef1f5}:root:not([q-theme="light"],[data-theme="light"]) .y7nt-btn-warn-outline{color:#fbbf24;background:rgba(245,158,11,.14);border-color:rgba(251,191,36,.42)}:root:not([q-theme="light"],[data-theme="light"]) .y7nt-btn-installed{color:#4ade80;background:rgba(34,197,94,.12);border-color:rgba(74,222,128,.38)}}',
  '@keyframes y7nt-toast-in{from{opacity:0;transform:translateX(16px)}to{opacity:1;transform:none}}',
  '@container (max-width:620px){.y7nt-toolbar .y7nt-search-box{flex:1 1 100%;width:100%}.y7nt-telemetry-grid{grid-template-columns:1fr}.y7nt-telemetry-cell:nth-child(odd){border-right:0;border-bottom:1px solid var(--bd)}.y7nt-plugins-header-cta{align-items:flex-start}.y7nt-market-controls{margin-left:0}.y7nt-cfg-ctrl{align-items:flex-start}.y7nt-kv-val{text-align:left}}',
  '@container (max-width:480px){.y7nt-version-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.y7nt-version-cell::before{display:none}.y7nt-version-cell{border-bottom:1px solid var(--bd);border-right:1px solid var(--bd)}.y7nt-version-cell:nth-child(2n){border-right:0}.y7nt-version-cell:last-child{grid-column:1 / -1;border-right:0;border-bottom:0}}',
  '@media (prefers-reduced-motion:reduce){.y7nt-panel *,.y7nt-panel *::before,.y7nt-panel *::after,.y7nt-toast-stack *{transition:none!important;animation:none!important}}',
].join("");

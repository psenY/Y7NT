/**
 * hello-gui-plugin — Renderer Status & Settings Panel
 *
 * Demonstrates:
 * - Adaptive QQNT light/dark styling using native CSS custom properties.
 * - Safe DOM construction via `textContent` (no `innerHTML` injection).
 * - Zero `XMLHttpRequest`, zero `sendSync`, zero polling `setInterval`.
 * - Deterministic cleanup via returned disposer function.
 *
 * Clean-room MIT example. Zero external runtime dependencies.
 */

const STYLE_ELEMENT_ID = "y7nt-hello-gui-style";

export const PANEL_CSS = `
.hello-gui-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border-radius: 10px;
  background: var(--fill_light_primary, rgba(127, 127, 127, 0.06));
  border: 1px solid var(--border_secondary, rgba(127, 127, 127, 0.18));
  color: var(--text_primary, inherit);
  font-size: 13px;
  line-height: 1.45;
  box-sizing: border-box;
}
.hello-gui-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.hello-gui-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text_primary, inherit);
}
.hello-gui-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  color: var(--brand_standard, #0099ff);
  background: color-mix(in srgb, var(--brand_standard, #0099ff) 14%, transparent);
  border: 1px solid color-mix(in srgb, var(--brand_standard, #0099ff) 28%, transparent);
}
.hello-gui-greeting {
  margin: 0;
  color: var(--text_secondary, rgba(127, 127, 127, 0.82));
}
.hello-gui-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.hello-gui-input {
  flex: 1;
  min-width: 0;
  padding: 6px 10px;
  border-radius: 6px;
  font: inherit;
  color: var(--text_primary, inherit);
  background: var(--bg_bottom_light, rgba(127, 127, 127, 0.05));
  border: 1px solid var(--border_dark, rgba(127, 127, 127, 0.32));
}
.hello-gui-input:focus-visible {
  outline: 2px solid var(--brand_standard, #0099ff);
  outline-offset: 1px;
}
.hello-gui-button {
  padding: 6px 12px;
  border-radius: 6px;
  border: 1px solid var(--brand_standard, #0099ff);
  background: var(--brand_standard, #0099ff);
  color: #ffffff;
  font: 500 12px/1 inherit;
  cursor: pointer;
  white-space: nowrap;
}
.hello-gui-button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.hello-gui-meta {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  color: var(--text_secondary, rgba(127, 127, 127, 0.82));
}
`.trim();

/**
 * Ensures the adaptive stylesheet is injected at most once.
 * @param {Document} doc
 */
export function ensurePanelStyles(doc) {
  if (!doc?.head || doc.getElementById(STYLE_ELEMENT_ID)) return;
  const style = doc.createElement("style");
  style.id = STYLE_ELEMENT_ID;
  style.textContent = PANEL_CSS;
  doc.head.appendChild(style);
}

/**
 * Mounts the Hello GUI status and settings panel inside `container`.
 *
 * @param {HTMLElement} container
 * @param {{
 *   bridge?: {
 *     getStatus(): Promise<{ greeting?: string; mode?: string; showBadge?: boolean; observedPackets?: number }>;
 *     patchConfig(partial: Record<string, unknown>): Promise<unknown>;
 *     onStatusUpdated?(cb: (status: Record<string, unknown>) => void): () => void;
 *   };
 *   document?: Document;
 * }} [options]
 * @returns {() => void} Disposer that unmounts DOM nodes and listeners.
 */
export function mountHelloGuiPanel(container, options = {}) {
  const doc = options.document ?? container.ownerDocument ?? globalThis.document;
  const bridge = options.bridge ?? globalThis.window?.helloGuiBridge;
  ensurePanelStyles(doc);

  const card = doc.createElement("section");
  card.className = "hello-gui-card";
  card.setAttribute("data-plugin-id", "hello-gui-plugin");

  const header = doc.createElement("div");
  header.className = "hello-gui-header";

  const title = doc.createElement("h3");
  title.className = "hello-gui-title";
  title.textContent = "Hello GUI Plugin";

  const badge = doc.createElement("span");
  badge.className = "hello-gui-badge";
  badge.textContent = "safe mode";

  header.appendChild(title);
  header.appendChild(badge);

  const greetingText = doc.createElement("p");
  greetingText.className = "hello-gui-greeting";
  greetingText.textContent = "Hello from Y7NT";

  const row = doc.createElement("div");
  row.className = "hello-gui-row";

  const input = doc.createElement("input");
  input.className = "hello-gui-input";
  input.type = "text";
  input.placeholder = "Enter greeting prefix…";
  input.value = "Hello from Y7NT";

  const saveBtn = doc.createElement("button");
  saveBtn.className = "hello-gui-button";
  saveBtn.type = "button";
  saveBtn.textContent = "Save";

  row.appendChild(input);
  row.appendChild(saveBtn);

  const meta = doc.createElement("div");
  meta.className = "hello-gui-meta";
  meta.textContent = "Observed packets: 0";

  card.appendChild(header);
  card.appendChild(greetingText);
  card.appendChild(row);
  card.appendChild(meta);
  container.appendChild(card);

  /** @param {Record<string, unknown> | undefined} status */
  function applyStatus(status) {
    if (!status || typeof status !== "object") return;
    if (typeof status.greeting === "string") {
      greetingText.textContent = status.greeting;
      input.value = status.greeting;
    }
    if (typeof status.mode === "string") {
      badge.textContent = `${status.mode} mode`;
    }
    if (typeof status.showBadge === "boolean") {
      badge.hidden = !status.showBadge;
    }
    if (typeof status.observedPackets === "number") {
      meta.textContent = `Observed packets: ${status.observedPackets}`;
    }
  }

  let disposed = false;

  const onSave = async () => {
    const nextGreeting = input.value.trim();
    if (!nextGreeting) return;
    greetingText.textContent = nextGreeting;
    if (!bridge?.patchConfig) return;
    saveBtn.disabled = true;
    try {
      await bridge.patchConfig({ greeting: nextGreeting });
    } catch {
      meta.textContent = "Failed to save greeting";
    } finally {
      if (!disposed) saveBtn.disabled = false;
    }
  };

  saveBtn.addEventListener("click", onSave);

  const offStatus = bridge?.onStatusUpdated
    ? bridge.onStatusUpdated((next) => {
        if (!disposed) applyStatus(next);
      })
    : undefined;

  if (bridge?.getStatus) {
    bridge
      .getStatus()
      .then((status) => {
        if (!disposed) applyStatus(status);
      })
      .catch(() => {
        if (!disposed) meta.textContent = "Status unavailable";
      });
  }

  return () => {
    if (disposed) return;
    disposed = true;
    saveBtn.removeEventListener("click", onSave);
    offStatus?.();
    if (card.parentNode === container) {
      container.removeChild(card);
    }
  };
}

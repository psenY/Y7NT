/**
 * hello-gui-plugin — Async-Only Preload Bridge
 *
 * Rules followed:
 * - Zero synchronous `XMLHttpRequest`.
 * - Zero `ipcRenderer.sendSync(...)`.
 * - Strict `contextBridge.exposeInMainWorld` surface with explicit channel allowlist.
 *
 * Clean-room MIT example. Zero external runtime dependencies.
 */

export const BRIDGE_CHANNEL_PREFIX = "y7nt:hello-gui:";

export const ALLOWED_INVOKE_CHANNELS = Object.freeze([
  `${BRIDGE_CHANNEL_PREFIX}get-status`,
  `${BRIDGE_CHANNEL_PREFIX}get-config`,
  `${BRIDGE_CHANNEL_PREFIX}patch-config`,
]);

export const ALLOWED_EVENT_CHANNELS = Object.freeze([
  `${BRIDGE_CHANNEL_PREFIX}status-updated`,
]);

/**
 * Builds a minimal, frozen async IPC bridge object from Electron's `ipcRenderer`.
 * Keeping this pure allows unit tests to verify the bridge contract without Electron.
 *
 * @param {{
 *   invoke(channel: string, ...args: unknown[]): Promise<unknown>;
 *   on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
 *   removeListener(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
 * }} ipcRenderer
 */
export function createAsyncBridge(ipcRenderer) {
  const invokeSet = new Set(ALLOWED_INVOKE_CHANNELS);
  const eventSet = new Set(ALLOWED_EVENT_CHANNELS);

  /**
   * @param {string} channel
   * @param {...unknown} args
   */
  async function invoke(channel, ...args) {
    if (!invokeSet.has(channel)) {
      throw new Error(`Channel "${channel}" is not allowlisted by hello-gui-plugin`);
    }
    return ipcRenderer.invoke(channel, ...args);
  }

  /**
   * Subscribes to an allowlisted async event and returns a disposer function.
   * @param {string} channel
   * @param {(...args: unknown[]) => void} listener
   */
  function on(channel, listener) {
    if (!eventSet.has(channel)) {
      throw new Error(`Event channel "${channel}" is not allowlisted by hello-gui-plugin`);
    }
    /** @param {unknown} _event @param {...unknown} args */
    const wrapped = (_event, ...args) => {
      listener(...args);
    };
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  }

  return Object.freeze({
    pluginId: "hello-gui-plugin",
    getStatus: () => invoke(`${BRIDGE_CHANNEL_PREFIX}get-status`),
    getConfig: () => invoke(`${BRIDGE_CHANNEL_PREFIX}get-config`),
    /** @param {Record<string, unknown>} partial */
    patchConfig: (partial) => invoke(`${BRIDGE_CHANNEL_PREFIX}patch-config`, partial),
    /** @param {(status: unknown) => void} listener */
    onStatusUpdated: (listener) => on(`${BRIDGE_CHANNEL_PREFIX}status-updated`, listener),
  });
}

/**
 * Installs `window.helloGuiBridge` when executed inside an Electron preload context.
 *
 * @param {{
 *   contextBridge?: { exposeInMainWorld(key: string, api: unknown): void };
 *   ipcRenderer?: Parameters<typeof createAsyncBridge>[0];
 * }} electronApi
 */
export function installPreloadBridge(electronApi) {
  if (!electronApi?.contextBridge || !electronApi?.ipcRenderer) {
    return undefined;
  }
  const bridge = createAsyncBridge(electronApi.ipcRenderer);
  electronApi.contextBridge.exposeInMainWorld("helloGuiBridge", bridge);
  return bridge;
}

// Auto-install only when running inside a real Electron renderer preload environment.
const isElectronPreload =
  typeof process === "object" &&
  process !== null &&
  Boolean(process.versions?.electron) &&
  typeof globalThis.window === "object";

if (isElectronPreload) {
  import("node:module")
    .then(({ createRequire }) => {
      const req = createRequire(import.meta.url);
      installPreloadBridge(req("electron"));
    })
    .catch(() => {
      // Host environment may expose electron differently; fail soft.
    });
}

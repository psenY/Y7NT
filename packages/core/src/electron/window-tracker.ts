/**
 * Dynamic BrowserWindow / WebContents role tracker.
 *
 * Eliminates fragile `webContents.fromId(2)` hardcoding by tracking windows
 * dynamically by logical role, emitting lifecycle events (`created`, `dom-ready`,
 * `closed`), updating roles across navigation/title updates, and auto-cleaning
 * destroyed handles on `closed` / `destroyed`.
 */

import type { EffectDisposer, TrackedWindow, WindowRole } from "@y7nt/sdk";

export type DetailedWindowRole =
  | "main"
  | "login"
  | "settings"
  | "chat"
  | "tray-notification"
  | "tray-menu"
  | "image-viewer"
  | "devtools"
  | "other";

export interface ExtendedTrackedWindow extends TrackedWindow {
  /** Fine-grained QQNT window role classification. */
  readonly detailedRole: DetailedWindowRole;
}

export interface WebContentsLike {
  readonly id: number;
  getURL(): string;
  getTitle(): string;
  isDestroyed(): boolean;
  send(channel: string, ...args: unknown[]): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface BrowserWindowLike {
  readonly id: number;
  readonly webContents: WebContentsLike;
  isDestroyed(): boolean;
  isVisible(): boolean;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface ElectronAppWindowEventsLike {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
}

const trackedWindowObjects = new WeakSet<object>();
const hookedApps = new WeakSet<object>();

export function classifyDetailedWindowRole(
  url: string,
  title = "",
): DetailedWindowRole {
  const lowerUrl = (url || "").toLowerCase();
  const lowerTitle = (title || "").toLowerCase();

  if (lowerUrl.startsWith("devtools://")) {
    return "devtools";
  }
  if (
    lowerUrl.includes("tray-notification") ||
    lowerUrl.includes("msg-notification") ||
    lowerUrl.includes("/notification") ||
    lowerTitle.includes("notification")
  ) {
    return "tray-notification";
  }
  if (
    lowerUrl.includes("tray-menu") ||
    lowerUrl.includes("/tray") ||
    lowerTitle === "tray"
  ) {
    return "tray-menu";
  }
  if (
    lowerUrl.includes("/setting") ||
    lowerUrl.includes("#/setting") ||
    lowerUrl.includes("settings") ||
    lowerTitle.includes("设置") ||
    lowerTitle.includes("settings")
  ) {
    return "settings";
  }
  if (
    lowerUrl.includes("image-viewer") ||
    lowerUrl.includes("image_viewer") ||
    lowerUrl.includes("media-viewer") ||
    lowerUrl.includes("#/image") ||
    lowerTitle.includes("图片查看")
  ) {
    return "image-viewer";
  }
  if (
    lowerUrl.includes("/login") ||
    lowerUrl.includes("#/login") ||
    lowerUrl.includes("quick-login") ||
    lowerTitle.includes("登录")
  ) {
    return "login";
  }
  if (
    lowerUrl.includes("#/chat") ||
    lowerUrl.includes("/chat/") ||
    lowerUrl.includes("aio")
  ) {
    return "chat";
  }
  if (
    lowerUrl.includes("#/main") ||
    lowerUrl.includes("/main/") ||
    lowerUrl.includes("index.html#/main") ||
    lowerTitle === "qq"
  ) {
    return "main";
  }
  return "other";
}

export function mapDetailedRoleToSdkRole(role: DetailedWindowRole): WindowRole {
  switch (role) {
    case "main":
      return "main";
    case "login":
      return "login";
    case "settings":
      return "settings";
    case "chat":
      return "chat";
    case "tray-notification":
    case "tray-menu":
      return "tray-popup";
    case "image-viewer":
      return "media";
    case "devtools":
      return "devtools";
    case "other":
      return "unknown";
  }
}

export function classifyWindowRole(url: string, title = ""): WindowRole {
  return mapDetailedRoleToSdkRole(classifyDetailedWindowRole(url, title));
}

export interface WindowTracker {
  /** Hooks `app.on('browser-window-created', ...)` (WeakSet guarded). */
  attachApp(app: ElectronAppWindowEventsLike): boolean;
  /** Starts tracking a BrowserWindow instance (idempotent). */
  trackWindow(win: BrowserWindowLike): ExtendedTrackedWindow;
  /** Lists all live tracked windows (prunes any destroyed handles automatically). */
  listWindows(): ExtendedTrackedWindow[];
  /** Finds live windows matching an SDK `WindowRole`. */
  getWindowsByRole(role: WindowRole): ExtendedTrackedWindow[];
  /** Finds live windows matching a fine-grained QQNT role. */
  getWindowsByDetailedRole(role: DetailedWindowRole): ExtendedTrackedWindow[];
  /** Returns the primary live window for a role (default: `"main"`). */
  getPrimaryWindow(role?: WindowRole): ExtendedTrackedWindow | undefined;
  /** Finds a live tracked window by BrowserWindow ID. */
  getById(windowId: number): ExtendedTrackedWindow | undefined;
  /** Finds a live tracked window by WebContents ID. */
  getByWebContentsId(webContentsId: number): ExtendedTrackedWindow | undefined;
  /** Subscribes to window creation events. */
  onWindowCreated(handler: (win: TrackedWindow) => void): EffectDisposer;
  /** Subscribes to window `dom-ready` events. */
  onDomReady(handler: (win: ExtendedTrackedWindow) => void): EffectDisposer;
  /** Subscribes to window destruction/close events. */
  onWindowDestroyed(handler: (windowId: number) => void): EffectDisposer;
  /** Cleans up all listeners and internal maps. */
  dispose(): void;
}

interface TrackedEntry {
  win: BrowserWindowLike;
  snapshot: ExtendedTrackedWindow;
  cleanup: () => void;
}

export function createWindowTracker(): WindowTracker {
  const byWindowId = new Map<number, TrackedEntry>();
  const byWebContentsId = new Map<number, TrackedEntry>();

  const createdHandlers = new Set<(win: TrackedWindow) => void>();
  const domReadyHandlers = new Set<(win: ExtendedTrackedWindow) => void>();
  const destroyedHandlers = new Set<(windowId: number) => void>();

  const buildSnapshot = (
    win: BrowserWindowLike,
    createdAt: number,
  ): ExtendedTrackedWindow => {
    const wc = win.webContents;
    const wcId = wc.id;
    const winId = win.id;
    const readUrl = (): string => {
      try {
        return wc.isDestroyed() ? "" : wc.getURL();
      } catch {
        return "";
      }
    };
    const readTitle = (): string => {
      try {
        return wc.isDestroyed() ? "" : wc.getTitle();
      } catch {
        return "";
      }
    };
    const safeIsDestroyed = (): boolean => {
      try {
        return Boolean(win.isDestroyed() || wc.isDestroyed());
      } catch {
        return true;
      }
    };
    const safeIsVisible = (): boolean => {
      try {
        return !win.isDestroyed() && win.isVisible();
      } catch {
        return false;
      }
    };
    return {
      id: winId,
      webContentsId: wcId,
      get role(): WindowRole {
        return classifyWindowRole(readUrl(), readTitle());
      },
      get detailedRole(): DetailedWindowRole {
        return classifyDetailedWindowRole(readUrl(), readTitle());
      },
      get url(): string {
        return readUrl();
      },
      get title(): string {
        return readTitle();
      },
      createdAt,
      isDestroyed: safeIsDestroyed,
      isVisible: safeIsVisible,
      send: (channel: string, ...args: unknown[]) => {
        if (safeIsDestroyed()) {
          return;
        }
        try {
          wc.send(channel, ...args);
        } catch {
          // Ignore send errors on tearing-down webContents.
        }
      },
    };
  };

  const removeEntry = (windowId: number, notify: boolean): void => {
    const entry = byWindowId.get(windowId);
    if (!entry) return;
    byWindowId.delete(windowId);
    try {
      byWebContentsId.delete(entry.snapshot.webContentsId);
    } catch {
      // Safe guard during Electron 40 teardown.
    }
    try {
      entry.cleanup();
    } catch {
      // Safe guard if window/webContents already destroyed.
    }
    if (notify) {
      for (const handler of [...destroyedHandlers]) {
        try {
          handler(windowId);
        } catch {
          // Isolate subscriber errors.
        }
      }
    }
  };

  const pruneDestroyed = (): void => {
    const deadIds: number[] = [];
    for (const [id, entry] of byWindowId) {
      let dead = false;
      try {
        dead = entry.snapshot.isDestroyed();
      } catch {
        dead = true;
      }
      if (dead) {
        deadIds.push(id);
      }
    }
    for (const id of deadIds) {
      removeEntry(id, true);
    }
  };

  const trackWindow = (win: BrowserWindowLike): ExtendedTrackedWindow => {
    const winId = win.id;
    const existing = byWindowId.get(winId);
    if (existing) {
      let existingDestroyed = false;
      try {
        existingDestroyed = existing.snapshot.isDestroyed();
      } catch {
        existingDestroyed = true;
      }
      if (!existingDestroyed) {
        return existing.snapshot;
      }
      if (trackedWindowObjects.has(win)) {
        return existing.snapshot;
      }
      // Dead entry with reused winId: remove stale byWebContentsId mapping & listeners.
      removeEntry(winId, true);
    }

    const wc = win.webContents;
    const wcId = wc.id;
    const createdAt = Date.now();
    const snapshot = buildSnapshot(win, createdAt);

    let cleaned = false;
    let wcListenersAttached = false;
    const onClosed = (): void => {
      removeEntry(winId, true);
    };
    const onDestroyed = (): void => {
      removeEntry(winId, true);
    };
    const onDomReady = (): void => {
      if (snapshot.isDestroyed()) return;
      for (const handler of [...domReadyHandlers]) {
        try {
          handler(snapshot);
        } catch {
          // Isolate subscriber errors.
        }
      }
    };

    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      try {
        win.removeListener?.("closed", onClosed);
      } catch {
        // Ignore teardown errors on destroyed BrowserWindow.
      }
      if (wcListenersAttached) {
        try {
          wc.removeListener?.("destroyed", onDestroyed);
        } catch {
          // Ignore teardown errors on destroyed WebContents.
        }
        try {
          wc.removeListener?.("dom-ready", onDomReady);
        } catch {
          // Ignore teardown errors on destroyed WebContents.
        }
      }
    };

    const entry: TrackedEntry = { win, snapshot, cleanup };
    trackedWindowObjects.add(win);
    byWindowId.set(winId, entry);
    byWebContentsId.set(wcId, entry);

    win.on("closed", onClosed);
    let wcDestroyed = false;
    try {
      wcDestroyed = Boolean(wc.isDestroyed());
    } catch {
      wcDestroyed = true;
    }
    if (!wcDestroyed) {
      wc.on("destroyed", onDestroyed);
      wc.on("dom-ready", onDomReady);
      wcListenersAttached = true;
    }

    for (const handler of [...createdHandlers]) {
      try {
        handler(snapshot);
      } catch {
        // Isolate subscriber errors.
      }
    }

    return snapshot;
  };

  const attachApp = (app: ElectronAppWindowEventsLike): boolean => {
    if (hookedApps.has(app)) {
      return false;
    }
    hookedApps.add(app);
    app.on("browser-window-created", (_event, win) => {
      if (
        win &&
        typeof win === "object" &&
        "id" in win &&
        "webContents" in win
      ) {
        trackWindow(win as BrowserWindowLike);
      }
    });
    return true;
  };

  const listWindows = (): ExtendedTrackedWindow[] => {
    pruneDestroyed();
    return [...byWindowId.values()].map((e) => e.snapshot);
  };

  const getWindowsByRole = (role: WindowRole): ExtendedTrackedWindow[] => {
    return listWindows().filter((w) => w.role === role);
  };

  const getWindowsByDetailedRole = (
    role: DetailedWindowRole,
  ): ExtendedTrackedWindow[] => {
    return listWindows().filter((w) => w.detailedRole === role);
  };

  const getPrimaryWindow = (
    role: WindowRole = "main",
  ): ExtendedTrackedWindow | undefined => {
    const matches = getWindowsByRole(role);
    return matches[0];
  };

  return {
    attachApp,
    trackWindow,
    listWindows,
    getWindowsByRole,
    getWindowsByDetailedRole,
    getPrimaryWindow,
    getById: (windowId) => {
      const entry = byWindowId.get(windowId);
      if (!entry) return undefined;
      let dead = false;
      try {
        dead = entry.snapshot.isDestroyed();
      } catch {
        dead = true;
      }
      if (dead) {
        removeEntry(windowId, true);
        return undefined;
      }
      return entry.snapshot;
    },
    getByWebContentsId: (webContentsId) => {
      const entry = byWebContentsId.get(webContentsId);
      if (!entry) return undefined;
      let dead = false;
      try {
        dead = entry.snapshot.isDestroyed();
      } catch {
        dead = true;
      }
      if (dead) {
        removeEntry(entry.snapshot.id, true);
        return undefined;
      }
      return entry.snapshot;
    },
    onWindowCreated(handler) {
      createdHandlers.add(handler);
      return () => {
        createdHandlers.delete(handler);
      };
    },
    onDomReady(handler) {
      domReadyHandlers.add(handler);
      return () => {
        domReadyHandlers.delete(handler);
      };
    },
    onWindowDestroyed(handler) {
      destroyedHandlers.add(handler);
      return () => {
        destroyedHandlers.delete(handler);
      };
    },
    dispose() {
      const ids = [...byWindowId.keys()];
      for (const id of ids) {
        removeEntry(id, false);
      }
      createdHandlers.clear();
      domReadyHandlers.clear();
      destroyedHandlers.clear();
    },
  };
}

/**
 * Reusable zero-dependency test doubles for Wave 2 packages and plugin tests.
 *
 * Includes:
 * - MockElectron40Session: faithfully models Electron 40 where `setPreloads()`
 *   wipes all `type: "frame"` entries via `unregisterPreloadScript(id)`.
 * - MockBrowserWindow: lightweight BrowserWindow + webContents mock.
 * - MockWrapperNode: models `wrapper.node` exports (`NodeIQQNTWrapperEngine`,
 *   `NodeIQQNTWrapperSession`, `get*Service`, `addKernel*Listener`,
 *   `removeKernel*Listener`, and zero-copy `Buffer` passthrough).
 * - createMockPluginContext: ready-to-use `PluginContext` harness.
 */

import type {
  AccountIsolateStore,
  EffectDisposer,
  LogEntry,
  LogLevel,
  PluginConfigApi,
  PluginContext,
  PluginPaths,
  PluginServiceRegistry,
  RuntimeMode,
  ScopedLogger,
  WatchdogMetrics,
} from "./context";
import type {
  ElectronHostApi,
  IpcBus,
  IpcDirection,
  IpcObserveHandler,
  IpcPacket,
  IpcTransformHandler,
  IpcTransformResult,
  PreloadEntry,
  SchemeDefinition,
  SettingsPageRegistration,
  TrackedWindow,
  UnifiedPreloadRegistry,
  WindowRole,
} from "./electron";
import type { ManifestVNext } from "./manifest";
import type {
  AccountIdentity,
  KernelEventMeta,
  KernelListenerHandler,
  KernelOrigin,
  KernelServiceProxy,
  MulticastHub,
  NativeKernelApi,
  NodeIQQNTWrapperEngineLike,
  NodeIQQNTWrapperSessionLike,
  SessionLifecycleEvents,
  WrapperExports,
} from "./native";
import type {
  HttpMethod,
  PluginRouter,
  RouteHandler,
  RouteOptions,
  WsHandler,
} from "./router";

// ---------------------------------------------------------------------------
// MockElectron40Session
// ---------------------------------------------------------------------------

export interface Electron40PreloadScript {
  id: string;
  type: "frame" | "service-worker";
  filePath: string;
}

export class MockElectron40Session {
  private readonly registeredScripts = new Map<string, Electron40PreloadScript>();
  private legacyPreloads: string[] = [];
  private nextId = 1;
  /** Recorded IDs wiped by `unregisterPreloadScript` (directly or via `setPreloads`). */
  public readonly unregisteredIds: string[] = [];

  registerPreloadScript(script: {
    type: "frame" | "service-worker";
    id?: string;
    filePath: string;
  }): string {
    const id = script.id ?? `y7nt-mock-preload-${this.nextId++}`;
    if (this.registeredScripts.has(id)) {
      throw new Error(`Preload script with id "${id}" is already registered`);
    }
    this.registeredScripts.set(id, {
      id,
      type: script.type,
      filePath: script.filePath,
    });
    return id;
  }

  getPreloadScripts(): Electron40PreloadScript[] {
    return [...this.registeredScripts.values()].map((entry) => ({ ...entry }));
  }

  unregisterPreloadScript(id: string): void {
    if (this.registeredScripts.delete(id)) {
      this.unregisteredIds.push(id);
    }
  }

  /**
   * Matches Electron 40 behavior: calling `setPreloads()` unregisters all
   * `type: "frame"` scripts registered via `registerPreloadScript()`.
   * `type: "service-worker"` entries are preserved.
   */
  setPreloads(preloads: string[]): void {
    const frameIds: string[] = [];
    for (const [id, script] of this.registeredScripts) {
      if (script.type === "frame") {
        frameIds.push(id);
      }
    }
    for (const id of frameIds) {
      this.unregisterPreloadScript(id);
    }
    this.legacyPreloads = [...preloads];
  }

  getPreloads(): string[] {
    return [...this.legacyPreloads];
  }
}

// ---------------------------------------------------------------------------
// MockBrowserWindow
// ---------------------------------------------------------------------------

export class MockWebContents {
  public readonly id: number;
  private url = "about:blank";
  private title = "";
  private destroyed = false;
  public readonly sentMessages: Array<{ channel: string; args: unknown[] }> = [];
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  constructor(id: number, initialUrl = "about:blank", initialTitle = "") {
    this.id = id;
    this.url = initialUrl;
    this.title = initialTitle;
  }

  getURL(): string {
    return this.url;
  }

  setURL(url: string): void {
    this.url = url;
  }

  getTitle(): string {
    return this.title;
  }

  setTitle(title: string): void {
    this.title = title;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  send(channel: string, ...args: unknown[]): void {
    if (this.destroyed) {
      throw new Error(`Cannot send on destroyed webContents #${this.id}`);
    }
    this.sentMessages.push({ channel, args });
  }

  on(event: string, listener: (...args: unknown[]) => void): this {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return this;
  }

  removeListener(event: string, listener: (...args: unknown[]) => void): this {
    this.listeners.get(event)?.delete(listener);
    return this;
  }

  emit(event: string, ...args: unknown[]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of [...set]) {
      listener(...args);
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit("destroyed");
    this.listeners.clear();
  }
}

export class MockBrowserWindow {
  private static nextWindowId = 1;
  private static nextWebContentsId = 1;

  public readonly id: number;
  public readonly webContents: MockWebContents;
  private visible = false;
  private destroyed = false;
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  constructor(options?: {
    id?: number;
    webContentsId?: number;
    url?: string;
    title?: string;
    show?: boolean;
  }) {
    this.id = options?.id ?? MockBrowserWindow.nextWindowId++;
    const wcId = options?.webContentsId ?? MockBrowserWindow.nextWebContentsId++;
    this.webContents = new MockWebContents(wcId, options?.url, options?.title);
    this.visible = options?.show ?? false;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  isVisible(): boolean {
    return this.visible && !this.destroyed;
  }

  show(): void {
    if (this.destroyed) return;
    this.visible = true;
    this.emit("show");
  }

  hide(): void {
    if (this.destroyed) return;
    this.visible = false;
    this.emit("hide");
  }

  on(event: string, listener: (...args: unknown[]) => void): this {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return this;
  }

  removeListener(event: string, listener: (...args: unknown[]) => void): this {
    this.listeners.get(event)?.delete(listener);
    return this;
  }

  emit(event: string, ...args: unknown[]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of [...set]) {
      listener(...args);
    }
  }

  close(): void {
    if (this.destroyed) return;
    this.emit("close");
    this.destroyed = true;
    this.visible = false;
    this.webContents.destroy();
    this.emit("closed");
    this.listeners.clear();
  }
}

// ---------------------------------------------------------------------------
// MockWrapperNode
// ---------------------------------------------------------------------------

export interface MockKernelService {
  readonly serviceName: string;
  readonly listenerMethodAdd: string;
  readonly listenerMethodRemove: string;
  addListener(listener: Record<string, (...args: unknown[]) => unknown>): number;
  removeListener(listenerId: number): boolean;
  emit(eventName: string, ...args: unknown[]): void;
  getListenerCount(): number;
  echoBuffer(buf: Uint8Array): Uint8Array;
  [key: string]: unknown;
}

function createMockKernelService(shortName: string): MockKernelService {
  const fullName = shortName.endsWith("Service") ? shortName : `${shortName}Service`;
  const listenerBase = fullName.replace(/Service$/, "");
  const listenerMethodAdd = `addKernel${listenerBase}Listener`;
  const listenerMethodRemove = `removeKernel${listenerBase}Listener`;

  const listeners = new Map<number, Record<string, (...args: unknown[]) => unknown>>();
  let nextListenerId = 1;

  const service: MockKernelService = {
    serviceName: fullName,
    listenerMethodAdd,
    listenerMethodRemove,
    addListener(listener) {
      const id = nextListenerId++;
      listeners.set(id, listener);
      return id;
    },
    removeListener(listenerId) {
      return listeners.delete(listenerId);
    },
    emit(eventName, ...args) {
      for (const listener of [...listeners.values()]) {
        const fn = listener[eventName];
        if (typeof fn === "function") {
          fn(...args);
        }
      }
    },
    getListenerCount() {
      return listeners.size;
    },
    /** Zero-copy binary passthrough — returns the exact Buffer/Uint8Array reference. */
    echoBuffer(buf: Uint8Array): Uint8Array {
      return buf;
    },
  };

  service[listenerMethodAdd] = service.addListener;
  service[listenerMethodRemove] = service.removeListener;
  return service;
}

export interface MockWrapperNodeOptions {
  services?: string[];
  sessionId?: string;
  accountPath?: string;
  /** When true, also attaches `getNTWrapperSession` onto `exports.NodeIQQNTWrapperSession`. */
  exposeGetNTWrapperSession?: boolean;
}

export class MockWrapperNode {
  public readonly services = new Map<string, MockKernelService>();
  public readonly exports: WrapperExports;
  public readonly engine: NodeIQQNTWrapperEngineLike;
  public readonly session: NodeIQQNTWrapperSessionLike;
  public engineInitCount = 0;
  public sessionInitCount = 0;
  public onlineCount = 0;

  constructor(options?: MockWrapperNodeOptions) {
    const serviceNames = options?.services ?? [
      "Msg",
      "Group",
      "Buddy",
      "RichMedia",
      "Login",
    ];
    for (const name of serviceNames) {
      const svc = createMockKernelService(name);
      this.services.set(svc.serviceName, svc);
    }

    const sessionObj: NodeIQQNTWrapperSessionLike = {
      init: () => {
        this.sessionInitCount++;
        return { ok: true };
      },
      close: () => ({ ok: true }),
      onLine: () => {
        this.onlineCount++;
        return { ok: true };
      },
      offLine: () => ({ ok: true }),
      getSessionId: () => options?.sessionId ?? "mock-session-1",
      getAccountPath: () => options?.accountPath ?? "/mock/account",
    };

    for (const [fullName, svc] of this.services) {
      sessionObj[`get${fullName}`] = () => svc;
    }

    const engineObj: NodeIQQNTWrapperEngineLike = {
      initWithDeskTopConfig: () => {
        this.engineInitCount++;
        return { ok: true };
      },
      initWithMobileConfig: () => {
        this.engineInitCount++;
        return { ok: true };
      },
      readyToShow: () => {},
      getDeviceInfo: () => ({ devType: "mock", osVer: "test" }),
      destroy: () => {},
    };

    this.engine = engineObj;
    this.session = sessionObj;
    this.exports = {
      NodeIQQNTWrapperEngine: {
        get: () => engineObj,
      },
      NodeIQQNTWrapperSession: {
        create: () => sessionObj,
        ...(options?.exposeGetNTWrapperSession
          ? { getNTWrapperSession: () => sessionObj }
          : {}),
      },
    };
  }

  getNTWrapperSession(): NodeIQQNTWrapperSessionLike {
    return this.session;
  }

  getService(name: string): MockKernelService {
    const fullName = name.endsWith("Service") ? name : `${name}Service`;
    let svc = this.services.get(fullName);
    if (!svc) {
      svc = createMockKernelService(name);
      this.services.set(fullName, svc);
      this.session[`get${fullName}`] = () => svc;
    }
    return svc;
  }
}

// ---------------------------------------------------------------------------
// createMockPluginContext
// ---------------------------------------------------------------------------

export interface MockPluginContextBundle<
  TConfig extends Record<string, unknown> = Record<string, unknown>,
> {
  ctx: PluginContext<TConfig>;
  logs: LogEntry[];
  registeredRoutes: Array<{
    method: HttpMethod;
    path: string;
    handler: RouteHandler;
    options?: RouteOptions;
  }>;
  registeredWsRoutes: Array<{
    path: string;
    handler: WsHandler;
    options?: RouteOptions;
  }>;
  registeredStaticRoutes: Array<{
    prefix: string;
    directory: string;
    options?: RouteOptions;
  }>;
  settingsPages: SettingsPageRegistration[];
  schemes: SchemeDefinition[];
  preloads: PreloadEntry[];
  wrapperNode: MockWrapperNode;
  disposeAll(): Promise<void>;
  setAccount(account: AccountIdentity | undefined): void;
}

export function createMockPluginContext<
  TConfig extends Record<string, unknown> = Record<string, unknown>,
>(options?: {
  manifest?: Partial<ManifestVNext>;
  mode?: RuntimeMode;
  initialConfig?: TConfig;
  paths?: Partial<PluginPaths>;
  wrapperNode?: MockWrapperNode;
  account?: AccountIdentity;
}): MockPluginContextBundle<TConfig> {
  const manifest: ManifestVNext = {
    manifestVersion: 2,
    id: options?.manifest?.id ?? "mock-plugin",
    name: options?.manifest?.name ?? "Mock Plugin",
    version: options?.manifest?.version ?? "0.1.0",
    engines: options?.manifest?.engines ?? { y7nt: ">=0.1.0" },
    mode: options?.manifest?.mode ?? ["gui", "headless"],
    platforms: options?.manifest?.platforms ?? ["win32", "linux", "darwin"],
    entry: options?.manifest?.entry ?? { main: "./index.js" },
    ...options?.manifest,
  };

  const mode: RuntimeMode = options?.mode ?? "headless";
  const logs: LogEntry[] = [];
  const disposers: EffectDisposer[] = [];
  const wrapperNode = options?.wrapperNode ?? new MockWrapperNode();
  let currentAccount: AccountIdentity | undefined = options?.account;

  const makeLogger = (scope: string): ScopedLogger => {
    const push = (level: LogLevel, message: string, meta?: unknown) => {
      logs.push({ timestamp: Date.now(), level, scope, message, meta });
    };
    return {
      debug: (m, meta) => push("debug", m, meta),
      info: (m, meta) => push("info", m, meta),
      warn: (m, meta) => push("warn", m, meta),
      error: (m, meta) => push("error", m, meta),
      child: (sub) => makeLogger(`${scope}:${sub}`),
      recent: (limit = 50) => logs.slice(-limit),
    };
  };

  // Config store
  let configData = { ...(options?.initialConfig ?? ({} as TConfig)) } as TConfig;
  const configListeners = new Set<(next: TConfig, prev: TConfig) => void>();
  const config: PluginConfigApi<TConfig> = {
    get: () => ({ ...configData }),
    async set(next) {
      const prev = configData;
      configData = { ...next };
      for (const listener of configListeners) {
        listener({ ...configData }, { ...prev });
      }
    },
    async patch(partial) {
      const prev = configData;
      configData = { ...configData, ...partial };
      for (const listener of configListeners) {
        listener({ ...configData }, { ...prev });
      }
      return { ...configData };
    },
    onChange(handler) {
      configListeners.add(handler);
      return () => {
        configListeners.delete(handler);
      };
    },
  };

  // Services
  const serviceMap = new Map<string, unknown>();
  const services: PluginServiceRegistry = {
    register(serviceId, impl) {
      serviceMap.set(serviceId, impl);
      return () => {
        if (serviceMap.get(serviceId) === impl) {
          serviceMap.delete(serviceId);
        }
      };
    },
    get: <T>(serviceId: string) => serviceMap.get(serviceId) as T | undefined,
    has: (serviceId) => serviceMap.has(serviceId),
    list: () => [...serviceMap.keys()],
  };

  // Unified preload registry
  const preloads: PreloadEntry[] = [];
  const preloadApi: UnifiedPreloadRegistry = {
    register(entry) {
      const idx = preloads.findIndex((p) => p.id === entry.id);
      if (idx >= 0) preloads[idx] = entry;
      else preloads.push(entry);
      return () => {
        const cur = preloads.findIndex((p) => p.id === entry.id);
        if (cur >= 0) preloads.splice(cur, 1);
      };
    },
    list: () => preloads.map((p) => ({ ...p })),
    unregister(id) {
      const cur = preloads.findIndex((p) => p.id === id);
      if (cur < 0) return false;
      preloads.splice(cur, 1);
      return true;
    },
    sync() {},
  };

  // IPC bus
  const observers = new Map<string, Set<{ handler: IpcObserveHandler; direction?: IpcDirection }>>();
  const transforms = new Map<
    string,
    Array<{ handler: IpcTransformHandler; direction?: IpcDirection; priority: number }>
  >();

  const ipc: IpcBus = {
    observe(channel, handler, opts) {
      let set = observers.get(channel);
      if (!set) {
        set = new Set();
        observers.set(channel, set);
      }
      const record = { handler: handler as IpcObserveHandler, direction: opts?.direction };
      set.add(record);
      return () => {
        set?.delete(record);
      };
    },
    transform(channel, handler, opts) {
      let list = transforms.get(channel);
      if (!list) {
        list = [];
        transforms.set(channel, list);
      }
      const record = {
        handler: handler as IpcTransformHandler,
        direction: opts?.direction,
        priority: opts?.priority ?? 0,
      };
      list.push(record);
      list.sort((a, b) => b.priority - a.priority);
      return () => {
        const cur = transforms.get(channel);
        if (!cur) return;
        const idx = cur.indexOf(record);
        if (idx >= 0) cur.splice(idx, 1);
      };
    },
    async emit<TPayload = unknown>(
      packet: IpcPacket<TPayload>,
    ): Promise<IpcTransformResult<TPayload>> {
      const matchKeys = [packet.channel, "*"];
      for (const key of matchKeys) {
        for (const rec of observers.get(key) ?? []) {
          if (rec.direction && rec.direction !== packet.direction) continue;
          await rec.handler(Object.freeze({ ...packet, args: [...packet.args] }));
        }
      }
      let currentArgs: unknown[] = [...packet.args];
      let replaced = false;
      for (const key of matchKeys) {
        for (const rec of transforms.get(key) ?? []) {
          if (rec.direction && rec.direction !== packet.direction) continue;
          const res = await rec.handler({ ...packet, args: [...currentArgs] });
          if (res.action === "drop") {
            return res;
          }
          if (res.action === "replace") {
            currentArgs = [...res.args];
            replaced = true;
          }
        }
      }
      return replaced
        ? { action: "replace", args: currentArgs as TPayload[] }
        : { action: "pass" };
    },
  };

  // Electron host API
  const schemes: SchemeDefinition[] = [];
  const settingsPages: SettingsPageRegistration[] = [];
  const windowCreated = new Set<(win: TrackedWindow) => void>();
  const windowDestroyed = new Set<(windowId: number) => void>();

  const electron: ElectronHostApi = {
    preloads: preloadApi,
    ipc,
    registerScheme(def) {
      schemes.push(def);
      return () => {
        const idx = schemes.indexOf(def);
        if (idx >= 0) schemes.splice(idx, 1);
      };
    },
    listSchemes: () => [...schemes],
    listWindows: () => [],
    getWindowsByRole: (_role: WindowRole) => [],
    onWindowCreated(handler) {
      windowCreated.add(handler);
      return () => {
        windowCreated.delete(handler);
      };
    },
    onWindowDestroyed(handler) {
      windowDestroyed.add(handler);
      return () => {
        windowDestroyed.delete(handler);
      };
    },
    registerSettingsPage(page) {
      settingsPages.push(page);
      return () => {
        const idx = settingsPages.indexOf(page);
        if (idx >= 0) settingsPages.splice(idx, 1);
      };
    },
  };

  // Multicast hub
  const hubSubs = new Map<
    string,
    Set<{ handler: KernelListenerHandler; ignoreOrigins?: KernelOrigin[] }>
  >();

  const hub: MulticastHub = {
    subscribe(serviceName, eventName, handler, opts) {
      const fullName = serviceName.endsWith("Service") ? serviceName : `${serviceName}Service`;
      const key = `${fullName}:${eventName}`;
      let set = hubSubs.get(key);
      if (!set) {
        set = new Set();
        hubSubs.set(key, set);
      }
      const rec = { handler, ignoreOrigins: opts?.ignoreOrigins };
      set.add(rec);
      return () => {
        set?.delete(rec);
      };
    },
    subscribeService(serviceName, listener, opts) {
      const offs: EffectDisposer[] = [];
      const seen = new Set<string>();
      let cursor: object | null = listener;
      while (cursor && cursor !== Object.prototype) {
        for (const eventName of Object.getOwnPropertyNames(cursor)) {
          if (eventName === "constructor" || seen.has(eventName)) continue;
          seen.add(eventName);
          const fn = listener[eventName];
          if (typeof fn !== "function") continue;
          const bound = fn.bind(listener);
          offs.push(
            hub.subscribe(serviceName, eventName, (args, meta) => {
              try {
                const res = bound(...args, meta);
                if (res && typeof (res as PromiseLike<unknown>).then === "function") {
                  Promise.resolve(res).catch(() => {
                    // Isolate async listener rejections inside mock multicast hub
                  });
                }
              } catch {
                // Isolate sync listener errors inside mock multicast hub
              }
            }, opts),
          );
        }
        cursor = Object.getPrototypeOf(cursor);
      }
      return () => {
        for (const off of offs) {
          void off();
        }
      };
    },
    dispatch(serviceName, eventName, args, origin = "kernel") {
      const fullName = serviceName.endsWith("Service") ? serviceName : `${serviceName}Service`;
      const meta: KernelEventMeta = {
        service: fullName,
        event: eventName,
        origin,
        uin: currentAccount?.uin,
        timestamp: Date.now(),
      };
      const set = hubSubs.get(`${fullName}:${eventName}`);
      if (!set) return;
      for (const rec of [...set]) {
        if (rec.ignoreOrigins?.includes(origin)) continue;
        try {
          const res = rec.handler(args, meta);
          if (res && typeof (res as PromiseLike<unknown>).then === "function") {
            Promise.resolve(res).catch(() => {
              // Isolate async handler rejections inside mock multicast hub
            });
          }
        } catch {
          // Isolate sync handler errors inside mock multicast hub
        }
      }
    },
    getSubscriberCount(serviceName) {
      let total = 0;
      const prefix = serviceName
        ? `${serviceName.endsWith("Service") ? serviceName : `${serviceName}Service`}:`
        : undefined;
      for (const [key, set] of hubSubs) {
        if (!prefix || key.startsWith(prefix)) total += set.size;
      }
      return total;
    },
    dispose() {
      hubSubs.clear();
    },
  };

  const lifecycleHandlers = new Map<string, Set<(...args: unknown[]) => void>>();

  const native: NativeKernelApi = {
    get wrapper() {
      return wrapperNode.exports;
    },
    get engine() {
      return wrapperNode.engine;
    },
    get session() {
      return wrapperNode.session;
    },
    get currentAccount() {
      return currentAccount;
    },
    hub,
    getService<TService = Record<string, unknown>>(
      name: string,
    ): KernelServiceProxy<TService> | undefined {
      const raw = wrapperNode.getService(name);
      return {
        name: raw.serviceName,
        raw: raw as unknown as TService,
        call<TResult = unknown>(method: string, args: readonly unknown[] = []): TResult {
          const fn = raw[method];
          if (typeof fn !== "function") {
            throw new Error(`Service ${raw.serviceName} has no method "${method}"`);
          }
          return fn(...args) as TResult;
        },
      };
    },
    onLifecycle<K extends keyof SessionLifecycleEvents>(
      event: K,
      handler: NonNullable<SessionLifecycleEvents[K]>,
    ): EffectDisposer {
      let set = lifecycleHandlers.get(event);
      if (!set) {
        set = new Set();
        lifecycleHandlers.set(event, set);
      }
      const wrapped = handler as unknown as (...args: unknown[]) => void;
      set.add(wrapped);
      return () => {
        set?.delete(wrapped);
      };
    },
    isLoggedIn: () => Boolean(currentAccount),
    listServices: () => [...wrapperNode.services.keys()],
  };

  // Router
  const registeredRoutes: MockPluginContextBundle<TConfig>["registeredRoutes"] = [];
  const registeredWsRoutes: MockPluginContextBundle<TConfig>["registeredWsRoutes"] = [];
  const registeredStaticRoutes: MockPluginContextBundle<TConfig>["registeredStaticRoutes"] = [];

  const registerHttp = (
    method: HttpMethod,
    path: string,
    handler: RouteHandler,
    routeOpts?: RouteOptions,
  ): EffectDisposer => {
    const rec = { method, path, handler, options: routeOpts };
    registeredRoutes.push(rec);
    return () => {
      const idx = registeredRoutes.indexOf(rec);
      if (idx >= 0) registeredRoutes.splice(idx, 1);
    };
  };

  const router: PluginRouter = {
    authBasePath: `/api/plugins/${manifest.id}`,
    publicBasePath: `/plugins/${manifest.id}/api`,
    pageBasePath: `/plugins/${manifest.id}/page`,
    get: (p, h, o) => registerHttp("GET", p, h, o),
    post: (p, h, o) => registerHttp("POST", p, h, o),
    put: (p, h, o) => registerHttp("PUT", p, h, o),
    patch: (p, h, o) => registerHttp("PATCH", p, h, o),
    delete: (p, h, o) => registerHttp("DELETE", p, h, o),
    route: registerHttp,
    ws(path, handler, routeOpts) {
      const rec = { path, handler, options: routeOpts };
      registeredWsRoutes.push(rec);
      return () => {
        const idx = registeredWsRoutes.indexOf(rec);
        if (idx >= 0) registeredWsRoutes.splice(idx, 1);
      };
    },
    static(prefix, directory, routeOpts) {
      const rec = { prefix, directory, options: routeOpts };
      registeredStaticRoutes.push(rec);
      return () => {
        const idx = registeredStaticRoutes.indexOf(rec);
        if (idx >= 0) registeredStaticRoutes.splice(idx, 1);
      };
    },
  };

  // Account isolate stores
  const isolates = new Map<string, AccountIsolateStore>();
  const paths: PluginPaths = {
    pluginDir: options?.paths?.pluginDir ?? `/mock/plugins/${manifest.id}`,
    dataDir: options?.paths?.dataDir ?? `/mock/data/${manifest.id}`,
    configDir: options?.paths?.configDir ?? `/mock/configs/${manifest.id}`,
    cacheDir: options?.paths?.cacheDir ?? `/mock/cache/${manifest.id}`,
    logsDir: options?.paths?.logsDir ?? `/mock/logs/${manifest.id}`,
    accountsDir: options?.paths?.accountsDir ?? `/mock/accounts/${manifest.id}`,
  };

  const isolate = (accountId: string, uid?: string): AccountIsolateStore => {
    const existing = isolates.get(accountId);
    if (existing) return existing;
    const kv = new Map<string, unknown>();
    const isoDisposers: EffectDisposer[] = [];
    const store: AccountIsolateStore = {
      accountId,
      uid,
      dataDir: `${paths.accountsDir}/${accountId}`,
      get: <T>(key: string) => kv.get(key) as T | undefined,
      set: (key, value) => {
        kv.set(key, value);
      },
      delete: (key) => kv.delete(key),
      has: (key) => kv.has(key),
      keys: () => [...kv.keys()],
      clear: () => {
        kv.clear();
        while (isoDisposers.length > 0) {
          const d = isoDisposers.pop();
          void d?.();
        }
      },
      flush: async () => {},
      effect: (dispose) => {
        isoDisposers.push(dispose);
        return () => {
          const idx = isoDisposers.indexOf(dispose);
          if (idx >= 0) isoDisposers.splice(idx, 1);
        };
      },
    };
    isolates.set(accountId, store);
    return store;
  };

  const metrics: WatchdogMetrics = {
    pluginId: manifest.id,
    invocations: 0,
    errors: 0,
    timeouts: 0,
    consecutiveErrors: 0,
    circuitOpen: false,
    lastDurationMs: 0,
    maxDurationMs: 0,
    avgDurationMs: 0,
  };

  const ctx: PluginContext<TConfig> = {
    manifest,
    mode,
    paths,
    logger: makeLogger(manifest.id),
    config,
    services,
    electron,
    native,
    router,
    isolate,
    effect(dispose) {
      disposers.push(dispose);
      return () => {
        const idx = disposers.indexOf(dispose);
        if (idx >= 0) disposers.splice(idx, 1);
      };
    },
    getMetrics: () => ({ ...metrics }),
  };

  return {
    ctx,
    logs,
    registeredRoutes,
    registeredWsRoutes,
    registeredStaticRoutes,
    settingsPages,
    schemes,
    preloads,
    wrapperNode,
    setAccount(account) {
      currentAccount = account;
    },
    async disposeAll() {
      for (const store of isolates.values()) {
        store.clear();
      }
      isolates.clear();
      while (disposers.length > 0) {
        const fn = disposers.pop();
        if (fn) await fn();
      }
      hub.dispose();
      configListeners.clear();
    },
  };
}

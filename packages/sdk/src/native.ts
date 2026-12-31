/**
 * Direct NTQQ kernel (`wrapper.node`) contracts, multicast listener hub,
 * session lifecycle events, and origin tagging for loop prevention.
 */

import type { EffectDisposer } from "./context";

/** Origin tag preventing self-echo loops between UI and Bot traffic. */
export type KernelOrigin = "ui" | "bot" | "host" | "kernel" | (string & {});

export interface KernelEventMeta {
  /** Logical service name (e.g. "MsgService", "GroupService"). */
  service: string;
  /** Listener event method name (e.g. "onRecvMsg"). */
  event: string;
  /** Origin source associated with this event or outbound call. */
  origin: KernelOrigin;
  /** Optional account UIN if known. */
  uin?: string;
  /** Optional session identifier. */
  sessionId?: string;
  /** Timestamp (ms) when dispatched by the host multicast hub. */
  timestamp: number;
  /** True when the event was mirrored from a peer bot/host action. */
  mirrored?: boolean;
}

export interface AccountIdentity {
  uin: string;
  uid?: string;
  nick?: string;
  sessionId?: string;
}

export interface NodeIQQNTWrapperEngineLike {
  initWithDeskTopConfig?(config: Record<string, unknown>, adapter?: unknown): unknown;
  initWithMobileConfig?(config: Record<string, unknown>, adapter?: unknown): unknown;
  initLog?(...args: unknown[]): unknown;
  setLogLevel?(level: number): void;
  readyToShow?(): void;
  getDeviceInfo?(): Record<string, unknown>;
  destroy?(): void;
  [key: string]: unknown;
}

export interface NodeIQQNTWrapperSessionLike {
  init?(...args: unknown[]): unknown;
  close?(...args: unknown[]): unknown;
  onLine?(...args: unknown[]): unknown;
  offLine?(...args: unknown[]): unknown;
  offLineSync?(...args: unknown[]): unknown;
  getSessionId?(): string;
  getAccountPath?(...args: unknown[]): string;
  [key: string]: unknown;
}

export interface WrapperExports {
  NodeIQQNTWrapperEngine?: {
    get(): NodeIQQNTWrapperEngineLike;
    [key: string]: unknown;
  };
  NodeIQQNTWrapperSession?: {
    create?(): NodeIQQNTWrapperSessionLike;
    getNTWrapperSession?(...args: unknown[]): NodeIQQNTWrapperSessionLike | undefined;
    [key: string]: unknown;
  };
  NodeIQQNTStartupSessionWrapper?: {
    create?(): unknown;
    createWithModuleList?(...args: unknown[]): unknown;
    getSessionIdList?(): string[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export type KernelListenerHandler = (
  args: readonly unknown[],
  meta: KernelEventMeta,
) => void | Promise<void>;

export interface KernelServiceProxy<TService = Record<string, unknown>> {
  /** Service identifier (e.g. "MsgService"). */
  readonly name: string;
  /** Underlying raw native service handle (zero-copy access). */
  readonly raw: TService;
  /**
   * Invokes a method on the raw native service while preserving Buffers/Uint8Arrays
   * and recording caller origin for loop prevention.
   */
  call<TResult = unknown>(
    method: string,
    args?: readonly unknown[],
    options?: { origin?: KernelOrigin },
  ): TResult;
}

export interface MulticastHub {
  /**
   * Subscribes to a kernel listener event on a given service via the host's
   * ref-counted multicast proxy (prevents native callback leaks and last-writer-wins).
   */
  subscribe(
    serviceName: string,
    eventName: string,
    handler: KernelListenerHandler,
    options?: {
      /** When true, ignores events originated by the same tag. */
      ignoreOrigins?: KernelOrigin[];
      pluginId?: string;
    },
  ): EffectDisposer;

  /**
   * Subscribes to all events emitted on a service listener interface.
   */
  subscribeService(
    serviceName: string,
    listener: Record<string, (...args: unknown[]) => unknown>,
    options?: {
      ignoreOrigins?: KernelOrigin[];
      pluginId?: string;
    },
  ): EffectDisposer;

  /** Dispatches a synthetic/mirrored event to all registered listeners. */
  dispatch(
    serviceName: string,
    eventName: string,
    args: readonly unknown[],
    origin?: KernelOrigin,
  ): void;

  /** Returns the number of active subscribers for a service (or all services). */
  getSubscriberCount(serviceName?: string): number;

  /** Detaches all native listener handles and clears internal subscriptions. */
  dispose(): void;
}

export interface SessionLifecycleEvents {
  onWrapperLoaded?(wrapper: WrapperExports): void;
  onWrapperEngineInit?(engine: NodeIQQNTWrapperEngineLike): void;
  onSessionCreated?(session: NodeIQQNTWrapperSessionLike, identity?: Partial<AccountIdentity>): void;
  onLogin?(identity: AccountIdentity, session: NodeIQQNTWrapperSessionLike): void;
  onLogout?(identity: Partial<AccountIdentity> & { reason?: string }): void;
  onSessionDestroyed?(identity?: Partial<AccountIdentity>): void;
}

export interface NativeKernelApi {
  /** Raw intercepted `wrapper.node` exports, if loaded. */
  readonly wrapper: WrapperExports | undefined;
  /** Active `NodeIQQNTWrapperEngine` singleton, if initialized. */
  readonly engine: NodeIQQNTWrapperEngineLike | undefined;
  /** Active `NodeIQQNTWrapperSession` instance, if created. */
  readonly session: NodeIQQNTWrapperSessionLike | undefined;
  /** Current logged-in account identity, if available. */
  readonly currentAccount: AccountIdentity | undefined;
  /** Ref-counted multicast hub managing `addKernel*Listener` / `removeKernel*Listener`. */
  readonly hub: MulticastHub;
  /** Resolves a post-session kernel service proxy by short or full name (e.g. "Msg" or "MsgService"). */
  getService<TService = Record<string, unknown>>(name: string): KernelServiceProxy<TService> | undefined;
  /** Registers a lifecycle observer for wrapper/engine/session/login/logout events. */
  onLifecycle<K extends keyof SessionLifecycleEvents>(
    event: K,
    handler: NonNullable<SessionLifecycleEvents[K]>,
  ): EffectDisposer;
  /** Returns true if a session is active and logged in. */
  isLoggedIn(): boolean;
  /** Lists discovered service names on the active session. */
  listServices(): string[];
}

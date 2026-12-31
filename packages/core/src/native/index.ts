/**
 * Layer 1: NTQQ Native Kernel Hook SDK (`wrapper.node`).
 *
 * Exports the HMR-safe relay, basename `process.dlopen` hook, ref-counted
 * multicast listener hub, guarded service/engine/session proxies, session
 * lifecycle state machine, per-account isolate store, dual-bridge origin
 * propagation, and the `createNativeKernelHost` orchestrator factory.
 */

import path from "node:path";
import type {
  AccountIdentity,
  EffectDisposer,
  KernelServiceProxy,
  NativeKernelApi,
  NodeIQQNTWrapperEngineLike,
  NodeIQQNTWrapperSessionLike,
  SessionLifecycleEvents,
  WrapperExports,
} from "@y7nt/sdk";

import {
  DualBridge,
  type DualBridgeOptions,
  type ForwardEventResult,
  type OriginContext,
  type RunOriginInput,
  type SynthesizedIpcEvent,
} from "./dual-bridge";
import {
  assignWrappedExportsInPlace,
  canAssignExports,
  installDlopenHook as installRawDlopenHook,
  isWrapperNodeFilename,
  WRAPPER_NODE_BASENAME,
  type DlopenHookDisposer,
  type InstallDlopenHookOptions,
} from "./dlopen-hook";
import {
  AccountIsolateManager,
  FileAccountIsolateStore,
  sanitizeAccountId,
  sanitizePathSegment,
  type AccountIsolateManagerOptions,
  type AccountIsolateStoreOptions,
  type NamespacedAccountIsolateStore,
} from "./isolate";
import {
  defaultAddMethod,
  defaultListenerClass,
  defaultRemoveMethod,
  firstDefinedCombiner,
  getServiceBaseName,
  lastDefinedCombiner,
  NativeMulticastHub,
  normalizeServiceName,
  type ExtendedKernelEventMeta,
  type ExtendedSubscribeOptions,
  type ListenerTier,
  type MulticastHubOptions,
  type ReturnCombiner,
} from "./multicast-hub";
import {
  bumpRelayGeneration,
  getInitRecord,
  getNativeRelay,
  getRecordedProxy,
  getRelayState,
  hasRelayState,
  markInitialized,
  NATIVE_RELAY_SYMBOL,
  recordProxy,
  resetNativeRelayForTests,
  type DlopenBinding,
  type DlopenHookEvent,
  type DlopenListener,
  type NativeRelay,
  type RelayInitRecord,
  type RelayState,
} from "./relay";
import {
  createKernelServiceProxy,
  KernelContractError,
  parseDjinniArgcError,
  wrapEngineProxy,
  wrapSessionProxy,
  wrapWrapperExports,
  type KernelContractErrorInfo,
  type KernelContractErrorKind,
  type ParsedDjinniArgcError,
  type ServiceProxyOptions,
  type SessionInitObservedEvent,
  type SessionProxyWrapper,
} from "./service-proxy";
import {
  onMsfPush,
  onSendOidbReply,
  onSendSSOReply,
  RAW_PROTOCOL_ARGC,
  sendMsfRequest,
  sendSsoCmdReqByContend,
  sendSSORequest,
  type NodeIKernelECDHServiceLike,
  type NodeIKernelMSFServiceLike,
  type NodeIKernelMsgRawProtocolLike,
  type RawProtocolEventMeta,
  type RawProtocolObserveOptions,
  type RawProtocolObserver,
  type RawProtocolServiceInput,
} from "./raw-protocol";
import {
  classifyServiceTier,
  SessionLifecycleMachine,
  type LoginTransitionInput,
  type LogoutTransitionInput,
  type SessionLifecycleOptions,
  type SessionLifecycleState,
} from "./session-lifecycle";

export {
  // relay
  NATIVE_RELAY_SYMBOL,
  getNativeRelay,
  getRelayState,
  hasRelayState,
  markInitialized,
  getInitRecord,
  recordProxy,
  getRecordedProxy,
  bumpRelayGeneration,
  resetNativeRelayForTests,
  // dlopen-hook
  WRAPPER_NODE_BASENAME,
  isWrapperNodeFilename,
  canAssignExports,
  assignWrappedExportsInPlace,
  // multicast-hub
  NativeMulticastHub,
  normalizeServiceName,
  getServiceBaseName,
  defaultListenerClass,
  defaultAddMethod,
  defaultRemoveMethod,
  lastDefinedCombiner,
  firstDefinedCombiner,
  // service-proxy
  KernelContractError,
  parseDjinniArgcError,
  createKernelServiceProxy,
  wrapEngineProxy,
  wrapSessionProxy,
  wrapWrapperExports,
  // session-lifecycle
  SessionLifecycleMachine,
  classifyServiceTier,
  // isolate
  sanitizePathSegment,
  sanitizeAccountId,
  FileAccountIsolateStore,
  AccountIsolateManager,
  // dual-bridge
  DualBridge,
  // raw-protocol
  RAW_PROTOCOL_ARGC,
  sendMsfRequest,
  sendSSORequest,
  sendSsoCmdReqByContend,
  onMsfPush,
  onSendOidbReply,
  onSendSSOReply,
};

export type {
  // relay
  NativeRelay,
  RelayState,
  RelayInitRecord,
  DlopenHookEvent,
  DlopenListener,
  DlopenBinding,
  // dlopen-hook
  InstallDlopenHookOptions,
  DlopenHookDisposer,
  // multicast-hub
  ListenerTier,
  ReturnCombiner,
  ExtendedKernelEventMeta,
  ExtendedSubscribeOptions,
  MulticastHubOptions,
  // service-proxy
  KernelContractErrorKind,
  KernelContractErrorInfo,
  ParsedDjinniArgcError,
  ServiceProxyOptions,
  SessionInitObservedEvent,
  SessionProxyWrapper,
  // raw-protocol
  NodeIKernelMSFServiceLike,
  NodeIKernelECDHServiceLike,
  NodeIKernelMsgRawProtocolLike,
  RawProtocolServiceInput,
  RawProtocolEventMeta,
  RawProtocolObserver,
  RawProtocolObserveOptions,
  // session-lifecycle
  SessionLifecycleState,
  LoginTransitionInput,
  LogoutTransitionInput,
  SessionLifecycleOptions,
  // isolate
  NamespacedAccountIsolateStore,
  AccountIsolateStoreOptions,
  AccountIsolateManagerOptions,
  // dual-bridge
  OriginContext,
  RunOriginInput,
  SynthesizedIpcEvent,
  ForwardEventResult,
  DualBridgeOptions,
};

export interface NativeKernelHostOptions {
  /** Base profile directory; isolates live under `<profileDir>/accounts/<uin>/`. */
  profileDir?: string;
  /** Explicit override for `<profile>/accounts`. */
  accountsDir?: string;
  /** Custom HMR relay instance (defaults to `globalThis[Symbol.for("y7nt.nativeRelay")]`). */
  relay?: NativeRelay;
  /** Optional `DualBridge` configuration (allowlist is empty by default). */
  bridge?: DualBridgeOptions;
  /** Optional multicast hub combiner / error callbacks. */
  hub?: Pick<MulticastHubOptions, "combineResults" | "onError">;
  /** Optional warning sink for duplicate-init guards and non-fatal drift. */
  onWarn?: (message: string, meta?: Record<string, unknown>) => void;
  /** Optional error sink for lifecycle/hook callbacks. */
  onError?: (error: unknown, scope: string) => void;
  /** Optional observer fired when `rawSession.init(cfg)` / `onLine()` reveals identity. */
  onSessionInitObserved?: (event: SessionInitObservedEvent) => void;
  /** Whether account isolate stores auto-persist atomically on `set`/`delete` (default `true`). */
  isolateAutoPersist?: boolean;
}

export interface NativeKernelHost {
  readonly relay: NativeRelay;
  readonly hub: NativeMulticastHub;
  readonly lifecycle: SessionLifecycleMachine;
  readonly bridge: DualBridge;
  readonly api: NativeKernelApi;
  readonly isEngineAttached: boolean;
  readonly isSessionAttached: boolean;
  getRawEngine(): NodeIQQNTWrapperEngineLike | undefined;
  getRawSession(): NodeIQQNTWrapperSessionLike | undefined;
  installDlopenHook(
    options?: Omit<InstallDlopenHookOptions, "relay">,
  ): DlopenHookDisposer;
  getIsolate(accountId: string, uid?: string): NamespacedAccountIsolateStore;
  attachWrapper(wrapper: WrapperExports): WrapperExports;
  attachEngine(engine: NodeIQQNTWrapperEngineLike): NodeIQQNTWrapperEngineLike;
  attachSession(
    session: NodeIQQNTWrapperSessionLike,
    identity?: string | Partial<AccountIdentity>,
  ): SessionProxyWrapper;
  dispose(): void;
}

/**
 * Factory assembling the complete Layer 1 NTQQ Native Kernel Host.
 */
export function createNativeKernelHost(
  options: NativeKernelHostOptions = {},
): NativeKernelHost {
  const relay = options.relay ?? getNativeRelay();
  const bridge = new DualBridge(options.bridge);

  const accountsDir = options.accountsDir
    ? path.resolve(options.accountsDir)
    : options.profileDir
      ? path.join(path.resolve(options.profileDir), "accounts")
      : path.join(process.cwd(), ".y7nt-accounts");

  const isolateManager = new AccountIsolateManager({
    accountsDir,
    autoPersist: options.isolateAutoPersist,
  });

  const activeDisposers: EffectDisposer[] = [];
  let sessionWrapper: SessionProxyWrapper | undefined;
  let rawSessionRef: NodeIQQNTWrapperSessionLike | undefined;
  let wrappedEngine: NodeIQQNTWrapperEngineLike | undefined;
  let rawEngineRef: NodeIQQNTWrapperEngineLike | undefined;
  let wrappedExports: WrapperExports | undefined;

  const handleSessionInitObserved = (event: SessionInitObservedEvent): void => {
    options.onSessionInitObserved?.(event);
    const activeSession = sessionWrapper?.proxy ?? event.session;
    if (event.uin || event.uid) {
      lifecycle.onLogin({
        uin: event.uin,
        ...(event.uid ? { uid: event.uid } : {}),
        session: activeSession,
      });
    }
  };

  const proxyOptions: ServiceProxyOptions = {
    relay,
    bridge,
    onWarn: options.onWarn,
    onSessionInitObserved: handleSessionInitObserved,
  };

  const hub = new NativeMulticastHub({
    combineResults: options.hub?.combineResults,
    onError:
      options.hub?.onError ??
      ((err, ctx) => options.onError?.(err, `${ctx.service}:${ctx.event}`)),
    tierResolver: classifyServiceTier,
    serviceResolver: (serviceName) => {
      const svc = sessionWrapper?.getService(serviceName);
      return svc?.raw as Record<string, unknown> | undefined;
    },
    contextProvider: () => {
      const originCtx = bridge.getCurrentOrigin();
      const account = lifecycle.account;
      return {
        origin: originCtx?.origin,
        correlationId: originCtx?.correlationId,
        uin: account?.uin,
        sessionId: account?.sessionId,
      };
    },
    onEventDispatched: (service, event, args, meta) => {
      if (meta.source === "native-direct") {
        return;
      }
      bridge.forwardNativeEvent(service, event, args, {
        origin: meta.origin,
        correlationId: meta.correlationId,
        source: meta.source,
      });
    },
  });

  const lifecycle = new SessionLifecycleMachine({
    onError: options.onError,
    onTeardownPostLogin: (identity) => {
      hub.teardownTier("post-login");
      if (identity?.uin) {
        isolateManager.disposeAccount(identity.uin);
      }
    },
    onTeardownPreLogin: () => {
      hub.teardownTier("pre-login");
      sessionWrapper = undefined;
      rawSessionRef = undefined;
    },
  });

  const attachEngine = (
    rawEngine: NodeIQQNTWrapperEngineLike,
  ): NodeIQQNTWrapperEngineLike => {
    const engine = wrapEngineProxy(rawEngine, proxyOptions);
    wrappedEngine = engine;
    rawEngineRef = rawEngine;
    lifecycle.onWrapperEngineInit(engine);
    return engine;
  };

  const attachSession = (
    rawSession: NodeIQQNTWrapperSessionLike,
    identity?: string | Partial<AccountIdentity>,
  ): SessionProxyWrapper => {
    const wrapped = wrapSessionProxy(rawSession, proxyOptions);
    sessionWrapper = wrapped;
    rawSessionRef = rawSession;
    lifecycle.onSessionCreated(wrapped.proxy, identity);
    hub.syncNativeListeners();
    return wrapped;
  };

  const attachWrapper = (rawExports: WrapperExports): WrapperExports => {
    const wrapped = wrapWrapperExports(rawExports, {
      ...proxyOptions,
      onEngine: (engine, rawEngine) => {
        wrappedEngine = engine;
        rawEngineRef = rawEngine;
        lifecycle.onWrapperEngineInit(engine);
      },
      onSession: (sw, rawSession) => {
        sessionWrapper = sw;
        rawSessionRef = rawSession;
        lifecycle.onSessionCreated(sw.proxy);
        hub.syncNativeListeners();
      },
    });
    wrappedExports = wrapped;
    relay.activeWrapper = rawExports;
    lifecycle.onWrapperLoaded(wrapped);
    return wrapped;
  };

  const installDlopenHook = (
    hookOptions: Omit<InstallDlopenHookOptions, "relay"> = {},
  ): DlopenHookDisposer => {
    const disposer = installRawDlopenHook({
      ...hookOptions,
      relay,
      onError: hookOptions.onError ?? ((err, file) => options.onError?.(err, `dlopen:${file}`)),
      wrapExports: (rawExports, event) => {
        const attached = attachWrapper(rawExports);
        const userWrapped = hookOptions.wrapExports?.(attached, event);
        return userWrapped ?? attached;
      },
      onWrapperLoaded: (event) => {
        hookOptions.onWrapperLoaded?.(event);
      },
    });
    activeDisposers.push(disposer);
    return disposer;
  };

  const getIsolate = (
    accountId: string,
    uid?: string,
  ): NamespacedAccountIsolateStore => {
    return isolateManager.getIsolate(accountId, uid);
  };

  const api: NativeKernelApi = {
    get wrapper() {
      return wrappedExports;
    },
    get engine() {
      return wrappedEngine;
    },
    get session() {
      return sessionWrapper?.proxy;
    },
    get currentAccount() {
      return lifecycle.account;
    },
    hub,
    getService<TService = Record<string, unknown>>(
      name: string,
    ): KernelServiceProxy<TService> | undefined {
      return sessionWrapper?.getService<TService>(name);
    },
    onLifecycle<K extends keyof SessionLifecycleEvents>(
      event: K,
      handler: NonNullable<SessionLifecycleEvents[K]>,
    ): EffectDisposer {
      return lifecycle.onLifecycle(event, handler);
    },
    isLoggedIn: () => lifecycle.isLoggedIn(),
    listServices: () => sessionWrapper?.listServices() ?? [],
  };

  let disposed = false;
  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    for (const off of activeDisposers.splice(0).reverse()) {
      try {
        void off();
      } catch (err) {
        options.onError?.(err, "dispose");
      }
    }
    hub.dispose();
    isolateManager.disposeAll();
    lifecycle.dispose();
    bridge.clear();
    sessionWrapper = undefined;
    rawSessionRef = undefined;
    wrappedEngine = undefined;
    rawEngineRef = undefined;
  };

  return {
    relay,
    hub,
    lifecycle,
    bridge,
    api,
    get isEngineAttached() {
      return wrappedEngine !== undefined;
    },
    get isSessionAttached() {
      return sessionWrapper !== undefined;
    },
    getRawEngine: () => rawEngineRef,
    getRawSession: () => rawSessionRef,
    installDlopenHook,
    getIsolate,
    attachWrapper,
    attachEngine,
    attachSession,
    dispose,
  };
}

export { installRawDlopenHook as installDlopenHook };

/**
 * Safe proxies over `NodeIQQNTWrapperEngine`, `NodeIQQNTWrapperSession`, and
 * `get*Service()` (72+ NTQQ kernel services including `getAIService`).
 *
 * Features:
 * - HMR-safe WeakMap guard via `NativeRelay` (never double-wraps singletons).
 * - Duplicate `initWithDeskTopConfig()` / `initWithMobileConfig()` /
 *   `session.init()` guards returning cached results with a safe warning.
 * - Clean `KernelContractError` wrapping for djinni `assertion (argc == N) failed`
 *   errors and missing-method drift.
 * - Zero-copy `Buffer`/`Uint8Array` passthrough.
 * - Optional `DualBridge` `AsyncLocalStorage` origin propagation on calls.
 */

import type {
  KernelOrigin,
  KernelServiceProxy,
  NodeIQQNTWrapperEngineLike,
  NodeIQQNTWrapperSessionLike,
  WrapperExports,
} from "@y7nt/sdk";
import type { DualBridge } from "./dual-bridge";
import { normalizeServiceName } from "./multicast-hub";
import {
  deleteInitRecord,
  getInitRecord,
  getNativeRelay,
  getRecordedProxy,
  getRelayState,
  markInitialized,
  recordProxy,
  type NativeRelay,
} from "./relay";

export type KernelContractErrorKind =
  | "missing-service"
  | "missing-method"
  | "argc-mismatch"
  | "duplicate-init"
  | "native-error";

export interface KernelContractErrorInfo {
  readonly kind: KernelContractErrorKind;
  readonly serviceName: string;
  readonly methodName?: string;
  readonly expectedArgc?: number;
  readonly actualArgc?: number;
  readonly rawMessage: string;
  readonly cause?: unknown;
}

/**
 * Typed error representing contract drift or native assertion failures from
 * `wrapper.node` (djinni `argc` mismatches, missing methods/services, etc.).
 */
export class KernelContractError extends Error {
  public readonly kind: KernelContractErrorKind;
  public readonly serviceName: string;
  public readonly methodName?: string;
  public readonly expectedArgc?: number;
  public readonly actualArgc?: number;
  public readonly rawMessage: string;

  constructor(info: KernelContractErrorInfo) {
    const location = info.methodName
      ? `${info.serviceName}.${info.methodName}`
      : info.serviceName;
    const detail =
      info.kind === "argc-mismatch" && info.expectedArgc !== undefined
        ? `expected ${info.expectedArgc} argument(s)` +
          (info.actualArgc !== undefined ? `, got ${info.actualArgc}` : "")
        : info.rawMessage;
    super(`[KernelContractError:${info.kind}] ${location}: ${detail}`, {
      cause: info.cause,
    });
    this.name = "KernelContractError";
    this.kind = info.kind;
    this.serviceName = info.serviceName;
    this.methodName = info.methodName;
    this.expectedArgc = info.expectedArgc;
    this.actualArgc = info.actualArgc;
    this.rawMessage = info.rawMessage;
  }
}

export interface ParsedDjinniArgcError {
  readonly expectedArgc?: number;
  readonly rawMessage: string;
}

const DJINNI_ARGC_PATTERNS: readonly RegExp[] = [
  /assertion\s*\(\s*argc\s*==\s*(\d+)\s*\)\s*failed/i,
  /needs\s+(\d+)\s+arguments?/i,
  /expected\s+(\d+)\s+arguments?/i,
  /requires?\s+(\d+)\s+arguments?/i,
  /wrong\s+number\s+of\s+arguments?/i,
];

/**
 * Detects djinni / N-API argument-count assertion failures and extracts the
 * expected argument count when present in the error message.
 */
export function parseDjinniArgcError(
  error: unknown,
): ParsedDjinniArgcError | undefined {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : undefined;
  if (!message) {
    return undefined;
  }

  for (const pattern of DJINNI_ARGC_PATTERNS) {
    const match = pattern.exec(message);
    if (match) {
      const expectedArgc =
        match[1] !== undefined ? Number.parseInt(match[1], 10) : undefined;
      return {
        expectedArgc:
          expectedArgc !== undefined && Number.isFinite(expectedArgc)
            ? expectedArgc
            : undefined,
        rawMessage: message,
      };
    }
  }
  return undefined;
}

export interface SessionInitObservedEvent {
  readonly uin: string;
  readonly uid?: string;
  readonly session: NodeIQQNTWrapperSessionLike;
  readonly source: "init" | "onLine";
  readonly rawConfig?: Record<string, unknown>;
}

export interface ServiceProxyOptions {
  relay?: NativeRelay;
  bridge?: DualBridge;
  onWarn?: (message: string, meta?: Record<string, unknown>) => void;
  defaultOrigin?: KernelOrigin;
  onSessionInitObserved?: (event: SessionInitObservedEvent) => void;
  onSessionOffline?: (
    session: NodeIQQNTWrapperSessionLike,
    reason: "offLine" | "close",
  ) => void;
}

function invokeWithContractGuard<TResult>(
  serviceName: string,
  target: Record<string, unknown>,
  methodName: string,
  args: readonly unknown[],
  options?: { origin?: KernelOrigin; bridge?: DualBridge; defaultOrigin?: KernelOrigin },
): TResult {
  const fn = target[methodName];
  if (typeof fn !== "function") {
    throw new KernelContractError({
      kind: "missing-method",
      serviceName,
      methodName,
      rawMessage: `Method "${methodName}" does not exist on ${serviceName}`,
    });
  }

  const execute = (): TResult => {
    try {
      // Zero-copy passthrough: forward `args` elements verbatim (no cloning).
      return fn.apply(target, args as unknown[]) as TResult;
    } catch (err) {
      if (err instanceof KernelContractError) {
        throw err;
      }
      const argcInfo = parseDjinniArgcError(err);
      if (argcInfo) {
        throw new KernelContractError({
          kind: "argc-mismatch",
          serviceName,
          methodName,
          expectedArgc: argcInfo.expectedArgc,
          actualArgc: args.length,
          rawMessage: argcInfo.rawMessage,
          cause: err,
        });
      }
      throw new KernelContractError({
        kind: "native-error",
        serviceName,
        methodName,
        rawMessage: err instanceof Error ? err.message : String(err),
        cause: err,
      });
    }
  };

  if (options?.bridge) {
    const origin =
      options.origin ??
      options.bridge.getCurrentOrigin()?.origin ??
      options.defaultOrigin ??
      "host";
    return options.bridge.runWithOrigin({ origin }, execute);
  }
  return execute();
}

/**
 * Wraps a raw `NodeIKernel*Service` object in a `KernelServiceProxy` with
 * zero-copy `Buffer`/`Uint8Array` passthrough, origin propagation, and
 * `KernelContractError` wrapping. Cached in `NativeRelay` via `WeakMap`.
 */
export function createKernelServiceProxy<TService = Record<string, unknown>>(
  serviceName: string,
  rawService: TService,
  options: ServiceProxyOptions = {},
): KernelServiceProxy<TService> {
  const relay = options.relay ?? getNativeRelay();
  const normalizedName = normalizeServiceName(serviceName);
  const rawObj = rawService as unknown as Record<string, unknown>;

  const cached = getRecordedProxy<KernelServiceProxy<TService>>(rawObj, relay);
  if (cached) {
    return cached;
  }

  const proxy: KernelServiceProxy<TService> = {
    name: normalizedName,
    raw: rawService,
    call<TResult = unknown>(
      method: string,
      args: readonly unknown[] = [],
      callOptions?: { origin?: KernelOrigin },
    ): TResult {
      return invokeWithContractGuard<TResult>(
        normalizedName,
        rawObj,
        method,
        args,
        {
          origin: callOptions?.origin,
          bridge: options.bridge,
          defaultOrigin: options.defaultOrigin,
        },
      );
    },
  };

  return recordProxy(rawObj, proxy, "service", relay);
}

const ENGINE_INIT_KEY = "engine.init";
const SESSION_INIT_KEY = "session.init";

/**
 * Wraps `NodeIQQNTWrapperEngine` with duplicate-init protection for
 * `initWithDeskTopConfig()` and `initWithMobileConfig()` and djinni error
 * wrapping. Stored in `NativeRelay` so HMR never double-wraps.
 */
export function wrapEngineProxy(
  rawEngine: NodeIQQNTWrapperEngineLike,
  options: ServiceProxyOptions = {},
): NodeIQQNTWrapperEngineLike {
  const relay = options.relay ?? getNativeRelay();
  const cached = getRecordedProxy<NodeIQQNTWrapperEngineLike>(rawEngine, relay);
  if (cached) {
    return cached;
  }

  const guardedInit = (
    methodName: "initWithDeskTopConfig" | "initWithMobileConfig",
    args: readonly unknown[],
  ): unknown => {
    const existing = getInitRecord(rawEngine, ENGINE_INIT_KEY, relay);
    if (existing) {
      options.onWarn?.(
        `Skipped duplicate NodeIQQNTWrapperEngine.${methodName}() call; returning cached init result.`,
        { methodName, previousTimestamp: existing.timestamp },
      );
      return existing.result;
    }

    const result = invokeWithContractGuard(
      "NodeIQQNTWrapperEngine",
      rawEngine,
      methodName,
      args,
      { bridge: options.bridge, defaultOrigin: options.defaultOrigin ?? "host" },
    );
    recordInitWithRetryOnFailure(rawEngine, ENGINE_INIT_KEY, result, relay);
    return result;
  };

  const proxy = new Proxy(rawEngine, {
    get(target, prop) {
      const desc = Reflect.getOwnPropertyDescriptor(target, prop);
      if (desc && !desc.configurable && !desc.writable && "value" in desc) {
        return desc.value;
      }
      if (prop === "initWithDeskTopConfig" || prop === "initWithMobileConfig") {
        return (...args: unknown[]) => guardedInit(prop, args);
      }
      // Use `target` as receiver so V8/N-API native getters never throw Illegal invocation.
      const value = Reflect.get(target, prop, target);
      if (typeof value === "function" && typeof prop === "string") {
        return (...args: unknown[]) =>
          invokeWithContractGuard(
            "NodeIQQNTWrapperEngine",
            target,
            prop,
            args,
            {
              bridge: options.bridge,
              defaultOrigin: options.defaultOrigin ?? "host",
            },
          );
      }
      return value;
    },
  });

  return recordProxy(rawEngine, proxy, "engine", relay);
}

function isFailedInitResult(result: unknown): boolean {
  if (!result || typeof result !== "object") {
    return false;
  }
  const rec = result as Record<string, unknown>;
  if (typeof rec.result === "number" && rec.result !== 0) {
    return true;
  }
  if (typeof rec.errCode === "number" && rec.errCode !== 0) {
    return true;
  }
  return false;
}

function recordInitWithRetryOnFailure(
  target: object,
  key: string,
  result: unknown,
  relay: NativeRelay,
): void {
  if (isFailedInitResult(result)) {
    deleteInitRecord(target, key, relay);
    return;
  }
  markInitialized(target, key, result, relay);
  if (
    result !== null &&
    (typeof result === "object" || typeof result === "function") &&
    typeof (result as PromiseLike<unknown>).then === "function"
  ) {
    void (result as PromiseLike<unknown>).then(
      (resolved) => {
        if (isFailedInitResult(resolved)) {
          deleteInitRecord(target, key, relay);
        }
      },
      () => {
        deleteInitRecord(target, key, relay);
      },
    );
  }
}

export interface SessionProxyWrapper {
  readonly raw: NodeIQQNTWrapperSessionLike;
  readonly proxy: NodeIQQNTWrapperSessionLike;
  getService<TService = Record<string, unknown>>(
    name: string,
  ): KernelServiceProxy<TService> | undefined;
  listServices(): string[];
  clearServiceCache(): void;
  disposeObservers(): void;
}

function discoverServiceNames(rawSession: Record<string, unknown>): string[] {
  const names = new Set<string>();
  let cursor: object | null = rawSession;
  while (cursor && cursor !== Object.prototype) {
    for (const key of Object.getOwnPropertyNames(cursor)) {
      if (key.startsWith("get") && key.endsWith("Service") && key.length > 10) {
        if (typeof rawSession[key] === "function") {
          names.add(key.slice(3));
        }
      }
    }
    cursor = Object.getPrototypeOf(cursor);
  }
  return [...names].sort();
}

const SESSION_WRAPPER_META_KEY = Symbol.for("y7nt.sessionProxyWrapper");
const SESSION_INIT_OBSERVERS_META_KEY = Symbol.for("y7nt.sessionInitObservers");
const SESSION_OFFLINE_OBSERVERS_META_KEY = Symbol.for("y7nt.sessionOfflineObservers");
const SESSION_PATCHED_METHODS_KEY = Symbol.for("y7nt.sessionPatchedMethods");
const SESSION_LAST_IDENTITY_KEY = Symbol.for("y7nt.sessionLastIdentity");

type SessionInitObserverFn = (event: SessionInitObservedEvent) => void;
type SessionOfflineObserverFn = (
  session: NodeIQQNTWrapperSessionLike,
  reason: "offLine" | "close",
) => void;

function parsePositiveUin(value: unknown): string {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0
      ? String(Math.trunc(value))
      : "";
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) {
      return "";
    }
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      return Number.isFinite(parsed) && parsed > 0 ? trimmed : "";
    }
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed) && parsed > 0 && !Number.isNaN(parsed)) {
      return String(Math.trunc(parsed));
    }
  }
  return "";
}

function tryCallStringGetter(
  target: Record<string, unknown>,
  method: string,
): string | undefined {
  try {
    const fn = Reflect.get(target, method, target);
    if (typeof fn !== "function") {
      return undefined;
    }
    const val = fn.call(target);
    if (typeof val === "number" && Number.isFinite(val) && val > 0) {
      return String(Math.trunc(val));
    }
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
  } catch {
    // Native getter may fail before init; ignore safely.
  }
  return undefined;
}

function extractIdentityFromConfig(
  rawSession: NodeIQQNTWrapperSessionLike,
  config: unknown,
  fallback?: { uin: string; uid?: string },
): { uin: string; uid?: string; rawConfig?: Record<string, unknown> } | undefined {
  const rec =
    config && typeof config === "object"
      ? (config as Record<string, unknown>)
      : undefined;

  let uin = "";
  let uid: string | undefined;

  if (rec) {
    uin =
      parsePositiveUin(rec.selfUin) ||
      parsePositiveUin(rec.uin) ||
      parsePositiveUin(rec.accountUin);
    const uidCandidate = rec.selfUid ?? rec.uid;
    if (typeof uidCandidate === "string" && uidCandidate.trim().length > 0) {
      uid = uidCandidate.trim();
    }
  }

  if (!uin) {
    uin =
      parsePositiveUin(tryCallStringGetter(rawSession, "getUin")) ||
      fallback?.uin ||
      "";
  }
  if (!uid) {
    uid = tryCallStringGetter(rawSession, "getUid") || fallback?.uid;
  }

  if (!uin && !uid) {
    return undefined;
  }
  return {
    uin,
    ...(uid ? { uid } : {}),
    ...(rec ? { rawConfig: rec } : {}),
  };
}

function findPropertyDescriptor(
  target: object,
  prop: string,
): { owner: object; desc: PropertyDescriptor; isOwn: boolean } | undefined {
  const own = Object.getOwnPropertyDescriptor(target, prop);
  if (own) {
    return { owner: target, desc: own, isOwn: true };
  }
  let proto = Object.getPrototypeOf(target);
  while (proto && proto !== Object.prototype) {
    const desc = Object.getOwnPropertyDescriptor(proto, prop);
    if (desc) {
      return { owner: proto, desc, isOwn: false };
    }
    proto = Object.getPrototypeOf(proto);
  }
  return undefined;
}

function tryPatchNativeMethod(
  target: Record<string, unknown>,
  methodName: string,
  createWrapper: (original: (...args: unknown[]) => unknown) => (...args: unknown[]) => unknown,
  patchedSet: Set<string>,
): boolean {
  if (patchedSet.has(methodName)) {
    return true;
  }

  const found = findPropertyDescriptor(target, methodName);
  if (!found) {
    return false;
  }
  if (!("value" in found.desc) || typeof found.desc.value !== "function") {
    return false;
  }

  const original = found.desc.value as (...args: unknown[]) => unknown;
  const wrapped = createWrapper(original);

  try {
    if (found.isOwn) {
      if (found.desc.writable) {
        target[methodName] = wrapped;
        patchedSet.add(methodName);
        return true;
      }
      if (found.desc.configurable) {
        Object.defineProperty(target, methodName, {
          ...found.desc,
          value: wrapped,
        });
        patchedSet.add(methodName);
        return true;
      }
      // Frozen / non-writable & non-configurable native method: skip safely.
      return false;
    }

    // Method lives on prototype: shadow safely on instance only if extensible.
    if (!Object.isExtensible(target)) {
      return false;
    }
    Object.defineProperty(target, methodName, {
      value: wrapped,
      writable: true,
      configurable: true,
      enumerable: false,
    });
    patchedSet.add(methodName);
    return true;
  } catch {
    return false;
  }
}

function registerAndObserveSessionMethods(
  rawSession: NodeIQQNTWrapperSessionLike,
  options: ServiceProxyOptions,
  relay: NativeRelay,
): () => void {
  const state = getRelayState(rawSession, relay);

  let initObservers = state.meta.get(SESSION_INIT_OBSERVERS_META_KEY) as
    | Set<SessionInitObserverFn>
    | undefined;
  if (!initObservers) {
    initObservers = new Set<SessionInitObserverFn>();
    state.meta.set(SESSION_INIT_OBSERVERS_META_KEY, initObservers);
  }

  let offlineObservers = state.meta.get(SESSION_OFFLINE_OBSERVERS_META_KEY) as
    | Set<SessionOfflineObserverFn>
    | undefined;
  if (!offlineObservers) {
    offlineObservers = new Set<SessionOfflineObserverFn>();
    state.meta.set(SESSION_OFFLINE_OBSERVERS_META_KEY, offlineObservers);
  }

  const initObs = options.onSessionInitObserved;
  const offlineObs = options.onSessionOffline;
  if (initObs) {
    initObservers.add(initObs);
  }
  if (offlineObs) {
    offlineObservers.add(offlineObs);
  }

  const unsubscribe = (): void => {
    if (initObs) {
      initObservers?.delete(initObs);
    }
    if (offlineObs) {
      offlineObservers?.delete(offlineObs);
    }
  };

  let patchedSet = state.meta.get(SESSION_PATCHED_METHODS_KEY) as
    | Set<string>
    | undefined;
  if (!patchedSet) {
    patchedSet = new Set<string>();
    state.meta.set(SESSION_PATCHED_METHODS_KEY, patchedSet);
  }

  const notifyIdentity = (
    source: "init" | "onLine",
    configArg: unknown,
  ): void => {
    const prev = state.meta.get(SESSION_LAST_IDENTITY_KEY) as
      | { uin: string; uid?: string }
      | undefined;
    const extracted = extractIdentityFromConfig(rawSession, configArg, prev);
    if (!extracted) {
      return;
    }
    state.meta.set(SESSION_LAST_IDENTITY_KEY, {
      uin: extracted.uin,
      uid: extracted.uid,
    });
    const event: SessionInitObservedEvent = {
      uin: extracted.uin,
      ...(extracted.uid ? { uid: extracted.uid } : {}),
      session: rawSession,
      source,
      ...(extracted.rawConfig ? { rawConfig: extracted.rawConfig } : {}),
    };
    for (const obs of [...initObservers]) {
      try {
        obs(event);
      } catch (err) {
        options.onWarn?.("Error in onSessionInitObserved callback", {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  };

  const notifyOffline = (reason: "offLine" | "close"): void => {
    for (const obs of [...offlineObservers]) {
      try {
        obs(rawSession, reason);
      } catch (err) {
        options.onWarn?.(`Error in onSessionOffline(${reason}) callback`, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  };

  tryPatchNativeMethod(
    rawSession,
    "init",
    (original) =>
      function y7ntObservedSessionInit(this: unknown, ...args: unknown[]) {
        const result = original.apply(this, args);
        notifyIdentity("init", args[0]);
        return result;
      },
    patchedSet,
  );

  tryPatchNativeMethod(
    rawSession,
    "onLine",
    (original) =>
      function y7ntObservedSessionOnLine(this: unknown, ...args: unknown[]) {
        const result = original.apply(this, args);
        notifyIdentity("onLine", args[0]);
        return result;
      },
    patchedSet,
  );

  tryPatchNativeMethod(
    rawSession,
    "offLine",
    (original) =>
      function y7ntObservedSessionOffLine(this: unknown, ...args: unknown[]) {
        const result = original.apply(this, args);
        notifyOffline("offLine");
        return result;
      },
    patchedSet,
  );

  tryPatchNativeMethod(
    rawSession,
    "close",
    (original) =>
      function y7ntObservedSessionClose(this: unknown, ...args: unknown[]) {
        const result = original.apply(this, args);
        notifyOffline("close");
        return result;
      },
    patchedSet,
  );

  return unsubscribe;
}

/**
 * Wraps `NodeIQQNTWrapperSession` with duplicate `init()` protection,
 * `get*Service()` discovery & caching (including `getAIService`), zero-copy
 * `Buffer`/`Uint8Array` passthrough, safe non-destructive `init`/`onLine`/
 * `offLine`/`close` observation, and `KernelContractError` wrapping.
 */
export function wrapSessionProxy(
  rawSession: NodeIQQNTWrapperSessionLike,
  options: ServiceProxyOptions = {},
): SessionProxyWrapper {
  const relay = options.relay ?? getNativeRelay();
  const stateMap = getRecordedProxy<SessionProxyWrapper>(
    rawSession,
    relay,
  );
  if (
    stateMap &&
    typeof stateMap === "object" &&
    SESSION_WRAPPER_META_KEY in stateMap
  ) {
    // Still register any newly supplied observers without double-wrapping.
    if (options.onSessionInitObserved || options.onSessionOffline) {
      const off = registerAndObserveSessionMethods(rawSession, options, relay);
      const prevDispose = stateMap.disposeObservers;
      (stateMap as { disposeObservers: () => void }).disposeObservers = () => {
        off();
        prevDispose?.();
      };
    }
    return stateMap;
  }

  const serviceCache = new Map<string, KernelServiceProxy>();
  const clearServiceCache = (): void => {
    serviceCache.clear();
  };

  const mergedOptions: ServiceProxyOptions = {
    ...options,
    onSessionOffline: (session, reason) => {
      clearServiceCache();
      deleteInitRecord(rawSession, SESSION_INIT_KEY, relay);
      options.onSessionOffline?.(session, reason);
    },
  };

  const offObservers = registerAndObserveSessionMethods(
    rawSession,
    mergedOptions,
    relay,
  );

  const getService = <TService = Record<string, unknown>>(
    name: string,
  ): KernelServiceProxy<TService> | undefined => {
    const fullName = normalizeServiceName(name);
    const cachedSvc = serviceCache.get(fullName);
    if (cachedSvc) {
      return cachedSvc as KernelServiceProxy<TService>;
    }

    const getterName = `get${fullName}`;
    if (typeof rawSession[getterName] !== "function") {
      return undefined;
    }

    const rawService = invokeWithContractGuard<TService | undefined>(
      "NodeIQQNTWrapperSession",
      rawSession,
      getterName,
      [],
      { bridge: options.bridge, defaultOrigin: options.defaultOrigin ?? "host" },
    );

    if (!rawService || typeof rawService !== "object") {
      return undefined;
    }

    const wrapped = createKernelServiceProxy<TService>(
      fullName,
      rawService,
      options,
    );
    serviceCache.set(fullName, wrapped as KernelServiceProxy);
    return wrapped;
  };

  const proxy = new Proxy(rawSession, {
    get(target, prop) {
      const desc = Reflect.getOwnPropertyDescriptor(target, prop);
      if (desc && !desc.configurable && !desc.writable && "value" in desc) {
        return desc.value;
      }

      if (prop === "init") {
        return (...args: unknown[]) => {
          const existing = getInitRecord(rawSession, SESSION_INIT_KEY, relay);
          if (existing) {
            options.onWarn?.(
              "Skipped duplicate NodeIQQNTWrapperSession.init() call; returning cached init result.",
              { previousTimestamp: existing.timestamp },
            );
            return existing.result;
          }
          const result = invokeWithContractGuard(
            "NodeIQQNTWrapperSession",
            target,
            "init",
            args,
            {
              bridge: options.bridge,
              defaultOrigin: options.defaultOrigin ?? "host",
            },
          );
          recordInitWithRetryOnFailure(rawSession, SESSION_INIT_KEY, result, relay);
          return result;
        };
      }

      // Use `target` as receiver so V8/N-API native getters never throw Illegal invocation.
      const value = Reflect.get(target, prop, target);
      if (typeof prop === "string" && typeof value === "function") {
        return (...args: unknown[]) =>
          invokeWithContractGuard(
            "NodeIQQNTWrapperSession",
            target,
            prop,
            args,
            {
              bridge: options.bridge,
              defaultOrigin: options.defaultOrigin ?? "host",
            },
          );
      }

      return value;
    },
  });

  const wrapper: SessionProxyWrapper = Object.assign(
    {
      raw: rawSession,
      proxy,
      getService,
      listServices: () => discoverServiceNames(rawSession),
      clearServiceCache,
      disposeObservers: offObservers,
    },
    { [SESSION_WRAPPER_META_KEY]: true },
  );

  return recordProxy(rawSession, wrapper, "session", relay);
}

function wrapEngineCtorProxy(
  engineCtor: NonNullable<WrapperExports["NodeIQQNTWrapperEngine"]>,
  options: ServiceProxyOptions & {
    onEngine?: (
      engine: NodeIQQNTWrapperEngineLike,
      rawEngine: NodeIQQNTWrapperEngineLike,
    ) => void;
  },
): NonNullable<WrapperExports["NodeIQQNTWrapperEngine"]> {
  const origCtor = engineCtor as unknown as Record<PropertyKey, unknown>;
  const shadow = function Y7ntNativeCtorShadow() {};
  if ("prototype" in origCtor) {
    shadow.prototype = origCtor.prototype;
  }

  const proxy: NonNullable<WrapperExports["NodeIQQNTWrapperEngine"]> = new Proxy(
    shadow as unknown as NonNullable<WrapperExports["NodeIQQNTWrapperEngine"]>,
    {
      get(_shadow, prop) {
        if (prop === "get") {
          const origGet = Reflect.get(origCtor, prop, origCtor);
          if (typeof origGet !== "function") {
            return origGet;
          }
          return function y7ntWrappedEngineGet(this: unknown, ...args: unknown[]) {
            const rawEngine = (origGet as (...a: unknown[]) => unknown).apply(
              origCtor,
              args,
            ) as NodeIQQNTWrapperEngineLike;
            if (rawEngine && typeof rawEngine === "object") {
              const engineProxy = wrapEngineProxy(rawEngine, options);
              options.onEngine?.(engineProxy, rawEngine);
            }
            // CRITICAL: return the RAW N-API instance so C++ napi_unwrap NEVER fails.
            return rawEngine;
          };
        }
        if (prop === "prototype") {
          return Reflect.get(origCtor, "prototype", origCtor);
        }
        return Reflect.get(origCtor, prop, origCtor);
      },
      construct(_shadow, argArray, newTarget) {
        const rawEngine = Reflect.construct(
          origCtor as unknown as new (...args: unknown[]) => NodeIQQNTWrapperEngineLike,
          argArray,
          ((newTarget as unknown) === proxy ? origCtor : newTarget) as unknown as new (
            ...args: unknown[]
          ) => unknown,
        );
        if (rawEngine && typeof rawEngine === "object") {
          const engineProxy = wrapEngineProxy(rawEngine, options);
          options.onEngine?.(engineProxy, rawEngine);
        }
        // CRITICAL: return the RAW N-API instance so C++ napi_unwrap NEVER fails.
        return rawEngine;
      },
      apply(_shadow, thisArg, argArray) {
        return Reflect.apply(
          origCtor as unknown as (...args: unknown[]) => unknown,
          thisArg === proxy ? origCtor : thisArg,
          argArray,
        );
      },
      getPrototypeOf() {
        return Reflect.getPrototypeOf(origCtor);
      },
      has(_shadow, prop) {
        const shadowDesc = Reflect.getOwnPropertyDescriptor(shadow, prop);
        if (shadowDesc && !shadowDesc.configurable) {
          return true;
        }
        return Reflect.has(origCtor, prop);
      },
      ownKeys() {
        return [
          ...new Set([
            ...Reflect.ownKeys(shadow),
            ...Reflect.ownKeys(origCtor),
          ]),
        ];
      },
      getOwnPropertyDescriptor(_shadow, prop) {
        const shadowDesc = Reflect.getOwnPropertyDescriptor(shadow, prop);
        if (shadowDesc && !shadowDesc.configurable) {
          return shadowDesc;
        }
        const desc = Reflect.getOwnPropertyDescriptor(origCtor, prop);
        if (!desc) {
          return undefined;
        }
        return { ...desc, configurable: true };
      },
    },
  );

  return proxy;
}

function wrapSessionCtorProxy(
  sessionCtor: NonNullable<WrapperExports["NodeIQQNTWrapperSession"]>,
  options: ServiceProxyOptions & {
    onSession?: (
      session: SessionProxyWrapper,
      rawSession: NodeIQQNTWrapperSessionLike,
    ) => void;
  },
): NonNullable<WrapperExports["NodeIQQNTWrapperSession"]> {
  const origCtor = sessionCtor as unknown as Record<PropertyKey, unknown>;
  const shadow = function Y7ntNativeCtorShadow() {};
  if ("prototype" in origCtor) {
    shadow.prototype = origCtor.prototype;
  }

  const interceptFactory = (orig: (...args: unknown[]) => unknown) =>
    function y7ntWrappedSessionFactory(this: unknown, ...args: unknown[]) {
      const rawSession = orig.apply(origCtor, args) as NodeIQQNTWrapperSessionLike;
      if (rawSession && typeof rawSession === "object") {
        const sessionWrapper = wrapSessionProxy(rawSession, options);
        options.onSession?.(sessionWrapper, rawSession);
      }
      // CRITICAL: return the RAW N-API instance so C++ napi_unwrap NEVER fails.
      return rawSession;
    };

  const proxy: NonNullable<WrapperExports["NodeIQQNTWrapperSession"]> = new Proxy(
    shadow as unknown as NonNullable<WrapperExports["NodeIQQNTWrapperSession"]>,
    {
      get(_shadow, prop) {
        if (prop === "create" || prop === "getNTWrapperSession") {
          const orig = Reflect.get(origCtor, prop, origCtor);
          if (typeof orig !== "function") {
            return orig;
          }
          return interceptFactory(orig as (...args: unknown[]) => unknown);
        }
        if (prop === "prototype") {
          return Reflect.get(origCtor, "prototype", origCtor);
        }
        return Reflect.get(origCtor, prop, origCtor);
      },
      construct(_shadow, argArray, newTarget) {
        const rawSession = Reflect.construct(
          origCtor as unknown as new (...args: unknown[]) => NodeIQQNTWrapperSessionLike,
          argArray,
          ((newTarget as unknown) === proxy ? origCtor : newTarget) as unknown as new (
            ...args: unknown[]
          ) => unknown,
        );
        if (rawSession && typeof rawSession === "object") {
          const sessionWrapper = wrapSessionProxy(rawSession, options);
          options.onSession?.(sessionWrapper, rawSession);
        }
        // CRITICAL: return the RAW N-API instance so C++ napi_unwrap NEVER fails.
        return rawSession;
      },
      apply(_shadow, thisArg, argArray) {
        return Reflect.apply(
          origCtor as unknown as (...args: unknown[]) => unknown,
          thisArg === proxy ? origCtor : thisArg,
          argArray,
        );
      },
      getPrototypeOf() {
        return Reflect.getPrototypeOf(origCtor);
      },
      has(_shadow, prop) {
        const shadowDesc = Reflect.getOwnPropertyDescriptor(shadow, prop);
        if (shadowDesc && !shadowDesc.configurable) {
          return true;
        }
        return Reflect.has(origCtor, prop);
      },
      ownKeys() {
        return [
          ...new Set([
            ...Reflect.ownKeys(shadow),
            ...Reflect.ownKeys(origCtor),
          ]),
        ];
      },
      getOwnPropertyDescriptor(_shadow, prop) {
        const shadowDesc = Reflect.getOwnPropertyDescriptor(shadow, prop);
        if (shadowDesc && !shadowDesc.configurable) {
          return shadowDesc;
        }
        const desc = Reflect.getOwnPropertyDescriptor(origCtor, prop);
        if (!desc) {
          return undefined;
        }
        return { ...desc, configurable: true };
      },
    },
  );

  return proxy;
}

/**
 * Safely wraps `wrapper.node` exports with a shadow-target `Proxy` (never
 * shallow-spreading C++ class constructors or bypassing `napi_default = 0`
 * non-configurable read-only native descriptors).
 *
 * Calls to `NodeIQQNTWrapperEngine.get()` / `new NodeIQQNTWrapperEngine()` and
 * `NodeIQQNTWrapperSession.create()` / `getNTWrapperSession()` / `new ...`
 * observe and attach guarded proxies internally while ALWAYS returning the
 * **RAW** N-API instance to the caller (`major.node`) so `napi_unwrap` never fails.
 */
const WRAPPER_CALLBACKS_META_KEY = Symbol.for("y7nt.wrapperCallbacksRef");

interface WrapperCallbacksRef {
  options: ServiceProxyOptions & {
    onEngine?: (
      engine: NodeIQQNTWrapperEngineLike,
      rawEngine: NodeIQQNTWrapperEngineLike,
    ) => void;
    onSession?: (
      session: SessionProxyWrapper,
      rawSession: NodeIQQNTWrapperSessionLike,
    ) => void;
  };
}

export function wrapWrapperExports(
  rawExports: WrapperExports,
  options: ServiceProxyOptions & {
    onEngine?: (
      engine: NodeIQQNTWrapperEngineLike,
      rawEngine: NodeIQQNTWrapperEngineLike,
    ) => void;
    onSession?: (
      session: SessionProxyWrapper,
      rawSession: NodeIQQNTWrapperSessionLike,
    ) => void;
  } = {},
): WrapperExports {
  const relay = options.relay ?? getNativeRelay();
  const state = getRelayState(rawExports, relay);
  const existingRef = state.meta.get(WRAPPER_CALLBACKS_META_KEY) as
    | WrapperCallbacksRef
    | undefined;
  const cached = getRecordedProxy<WrapperExports>(rawExports, relay);
  if (cached) {
    // HMR safety: update active host callbacks so new onEngine/onSession handlers are never dropped.
    if (existingRef) {
      existingRef.options = options;
    } else {
      state.meta.set(WRAPPER_CALLBACKS_META_KEY, { options });
    }
    return cached;
  }

  const callbacksRef: WrapperCallbacksRef = { options };
  state.meta.set(WRAPPER_CALLBACKS_META_KEY, callbacksRef);

  const dynamicOptions: ServiceProxyOptions & {
    onEngine?: (
      engine: NodeIQQNTWrapperEngineLike,
      rawEngine: NodeIQQNTWrapperEngineLike,
    ) => void;
    onSession?: (
      session: SessionProxyWrapper,
      rawSession: NodeIQQNTWrapperSessionLike,
    ) => void;
  } = {
    get relay() {
      return callbacksRef.options.relay;
    },
    get bridge() {
      return callbacksRef.options.bridge;
    },
    get onWarn() {
      return callbacksRef.options.onWarn;
    },
    get defaultOrigin() {
      return callbacksRef.options.defaultOrigin;
    },
    get onSessionInitObserved() {
      return callbacksRef.options.onSessionInitObserved;
    },
    get onSessionOffline() {
      return callbacksRef.options.onSessionOffline;
    },
    onEngine: (engine, rawEngine) => {
      callbacksRef.options.onEngine?.(engine, rawEngine);
    },
    onSession: (session, rawSession) => {
      callbacksRef.options.onSession?.(session, rawSession);
    },
  };

  const origEngineCtor = rawExports.NodeIQQNTWrapperEngine;
  const proxiedEngineCtor =
    origEngineCtor &&
    (typeof origEngineCtor === "object" || typeof origEngineCtor === "function")
      ? wrapEngineCtorProxy(origEngineCtor, dynamicOptions)
      : undefined;

  const origSessionCtor = rawExports.NodeIQQNTWrapperSession;
  const proxiedSessionCtor =
    origSessionCtor &&
    (typeof origSessionCtor === "object" || typeof origSessionCtor === "function")
      ? wrapSessionCtorProxy(origSessionCtor, dynamicOptions)
      : undefined;

  const shadow = Object.create(null) as WrapperExports;
  const wrapped = new Proxy(shadow, {
    get(_shadow, prop) {
      if (prop === "NodeIQQNTWrapperEngine" && proxiedEngineCtor) {
        return proxiedEngineCtor;
      }
      if (prop === "NodeIQQNTWrapperSession" && proxiedSessionCtor) {
        return proxiedSessionCtor;
      }
      return Reflect.get(rawExports, prop, rawExports);
    },
    set(_shadow, prop, value) {
      return Reflect.set(rawExports, prop, value, rawExports);
    },
    has(_shadow, prop) {
      return Reflect.has(rawExports, prop);
    },
    ownKeys() {
      return Reflect.ownKeys(rawExports);
    },
    getPrototypeOf() {
      return Reflect.getPrototypeOf(rawExports);
    },
    defineProperty(_shadow, prop, descriptor) {
      return Reflect.defineProperty(rawExports, prop, descriptor);
    },
    deleteProperty(_shadow, prop) {
      return Reflect.deleteProperty(rawExports, prop);
    },
    getOwnPropertyDescriptor(_shadow, prop) {
      const desc = Reflect.getOwnPropertyDescriptor(rawExports, prop);
      if (!desc) {
        return undefined;
      }
      if (
        prop === "NodeIQQNTWrapperEngine" &&
        proxiedEngineCtor &&
        "value" in desc
      ) {
        return { ...desc, value: proxiedEngineCtor, configurable: true };
      }
      if (
        prop === "NodeIQQNTWrapperSession" &&
        proxiedSessionCtor &&
        "value" in desc
      ) {
        return { ...desc, value: proxiedSessionCtor, configurable: true };
      }
      return { ...desc, configurable: true };
    },
  });

  return recordProxy(rawExports, wrapped, "wrapper", relay);
}

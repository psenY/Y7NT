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
  getInitRecord,
  getNativeRelay,
  getRecordedProxy,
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

export interface ServiceProxyOptions {
  relay?: NativeRelay;
  bridge?: DualBridge;
  onWarn?: (message: string, meta?: Record<string, unknown>) => void;
  defaultOrigin?: KernelOrigin;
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
    markInitialized(rawEngine, ENGINE_INIT_KEY, result, relay);
    return result;
  };

  const proxy = new Proxy(rawEngine, {
    get(target, prop, receiver) {
      if (prop === "initWithDeskTopConfig" || prop === "initWithMobileConfig") {
        return (...args: unknown[]) => guardedInit(prop, args);
      }
      const value = Reflect.get(target, prop, receiver);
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

export interface SessionProxyWrapper {
  readonly raw: NodeIQQNTWrapperSessionLike;
  readonly proxy: NodeIQQNTWrapperSessionLike;
  getService<TService = Record<string, unknown>>(
    name: string,
  ): KernelServiceProxy<TService> | undefined;
  listServices(): string[];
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

/**
 * Wraps `NodeIQQNTWrapperSession` with duplicate `init()` protection,
 * `get*Service()` discovery & caching (including `getAIService`), zero-copy
 * `Buffer`/`Uint8Array` passthrough, and `KernelContractError` wrapping.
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
    return stateMap;
  }

  const serviceCache = new Map<string, KernelServiceProxy>();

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
    get(target, prop, receiver) {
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
          markInitialized(rawSession, SESSION_INIT_KEY, result, relay);
          return result;
        };
      }

      if (typeof prop === "string") {
        const value = Reflect.get(target, prop, receiver);
        if (typeof value === "function") {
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
      }

      return Reflect.get(target, prop, receiver);
    },
  });

  const wrapper: SessionProxyWrapper = Object.assign(
    {
      raw: rawSession,
      proxy,
      getService,
      listServices: () => discoverServiceNames(rawSession),
    },
    { [SESSION_WRAPPER_META_KEY]: true },
  );

  return recordProxy(rawSession, wrapper, "session", relay);
}

/**
 * Convenience helper that safely wraps `wrapper.node` exports so calls to
 * `NodeIQQNTWrapperEngine.get()` and `NodeIQQNTWrapperSession.create()` yield
 * guarded proxies without double-wrapping across HMR reloads.
 */
export function wrapWrapperExports(
  rawExports: WrapperExports,
  options: ServiceProxyOptions & {
    onEngine?: (engine: NodeIQQNTWrapperEngineLike) => void;
    onSession?: (session: SessionProxyWrapper) => void;
  } = {},
): WrapperExports {
  const relay = options.relay ?? getNativeRelay();
  const cached = getRecordedProxy<WrapperExports>(rawExports, relay);
  if (cached) {
    return cached;
  }

  const wrapped: WrapperExports = { ...rawExports };

  if (rawExports.NodeIQQNTWrapperEngine?.get) {
    const engineCtor = rawExports.NodeIQQNTWrapperEngine;
    wrapped.NodeIQQNTWrapperEngine = {
      ...engineCtor,
      get() {
        const engine = wrapEngineProxy(engineCtor.get(), options);
        options.onEngine?.(engine);
        return engine;
      },
    };
  }

  if (rawExports.NodeIQQNTWrapperSession?.create) {
    const sessionCtor = rawExports.NodeIQQNTWrapperSession;
    wrapped.NodeIQQNTWrapperSession = {
      ...sessionCtor,
      create() {
        const raw = sessionCtor.create!();
        const sessionWrapper = wrapSessionProxy(raw, options);
        options.onSession?.(sessionWrapper);
        return sessionWrapper.proxy;
      },
    };
  }

  return recordProxy(rawExports, wrapped, "wrapper", relay);
}

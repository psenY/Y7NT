/**
 * Typed raw-protocol facade over verified live `wrapper.node` methods.
 *
 * Strictly pure JS — zero RVAs, zero SHA256 hashes, zero binary patches.
 * All payloads (`Buffer` / `Uint8Array`) are forwarded zero-copy without
 * cloning or slicing.
 *
 * Covered outbound methods:
 * - `NodeIKernelMSFService.sendMsfRequest` (argc = 4)
 * - `NodeIKernelECDHService.sendSSORequest` (argc = 4)
 * - `NodeIKernelMsgService.sendSsoCmdReqByContend` (argc = 2)
 *
 * Covered non-destructive inbound observers:
 * - `onMsfPush` (argc = 3)
 * - `onSendOidbReply` (argc = 5)
 * - `onSendSSOReply` (argc = 5)
 */

import type { EffectDisposer, KernelServiceProxy } from "@y7nt/sdk";
import { getNativeRelay, type NativeRelay } from "./relay";
import { KernelContractError, parseDjinniArgcError } from "./service-proxy";

export const RAW_PROTOCOL_ARGC = {
  sendMsfRequest: 4,
  sendSSORequest: 4,
  sendSsoCmdReqByContend: 2,
  onMsfPush: 3,
  onSendOidbReply: 5,
  onSendSSOReply: 5,
} as const;

export interface NodeIKernelMSFServiceLike {
  sendMsfRequest?: (...args: unknown[]) => unknown;
  [key: string]: unknown;
}

export interface NodeIKernelECDHServiceLike {
  sendSSORequest?: (...args: unknown[]) => unknown;
  [key: string]: unknown;
}

export interface NodeIKernelMsgRawProtocolLike {
  sendSsoCmdReqByContend?: (...args: unknown[]) => unknown;
  [key: string]: unknown;
}

export type RawProtocolServiceInput<TService> =
  | TService
  | KernelServiceProxy<TService>;

export interface RawProtocolEventMeta {
  readonly method: "onMsfPush" | "onSendOidbReply" | "onSendSSOReply";
  readonly expectedArgc: number;
  readonly timestamp: number;
}

export type RawProtocolObserver = (
  args: readonly unknown[],
  meta: RawProtocolEventMeta,
) => void;

export interface RawProtocolObserveOptions {
  /** Invoked when an observer throws (never breaks the original listener). */
  onError?: (error: unknown, meta: RawProtocolEventMeta) => void;
  /** Optional HMR-safe relay instance (defaults to global relay). */
  relay?: NativeRelay;
}

function isServiceProxy<TService>(
  input: RawProtocolServiceInput<TService>,
): input is KernelServiceProxy<TService> {
  return (
    input !== null &&
    typeof input === "object" &&
    "raw" in input &&
    typeof (input as KernelServiceProxy<TService>).call === "function"
  );
}

function unwrapRawService<TService>(
  input: RawProtocolServiceInput<TService>,
): Record<string, unknown> {
  return (isServiceProxy(input) ? input.raw : input) as Record<string, unknown>;
}

function callRawMethod<TResult>(
  serviceName: string,
  serviceInput: RawProtocolServiceInput<unknown>,
  methodName: string,
  expectedArgc: number,
  args: readonly unknown[],
): TResult {
  const raw = unwrapRawService(serviceInput);
  if (!raw || typeof raw !== "object") {
    throw new KernelContractError({
      kind: "missing-service",
      serviceName,
      methodName,
      rawMessage: `Service "${serviceName}" is unavailable`,
    });
  }

  const fn = raw[methodName];
  if (typeof fn !== "function") {
    throw new KernelContractError({
      kind: "missing-method",
      serviceName,
      methodName,
      rawMessage: `Method "${methodName}" does not exist on ${serviceName}`,
    });
  }

  // Require at least `expectedArgc` arguments while allowing optional trailing NTQQ args.
  if (args.length < expectedArgc) {
    throw new KernelContractError({
      kind: "argc-mismatch",
      serviceName,
      methodName,
      expectedArgc,
      actualArgc: args.length,
      rawMessage: `${serviceName}.${methodName} expects at least ${expectedArgc} argument(s), got ${args.length}`,
    });
  }

  if (isServiceProxy(serviceInput)) {
    return serviceInput.call<TResult>(methodName, args);
  }

  try {
    // Zero-copy passthrough: forward `args` verbatim without cloning Buffers/Uint8Arrays.
    return fn.apply(raw, args as unknown[]) as TResult;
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
        expectedArgc: argcInfo.expectedArgc ?? expectedArgc,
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
}

/**
 * Invokes `NodeIKernelMSFService.sendMsfRequest(cmd, payload, ...rest)` (argc = 4).
 * Preserves `Buffer`/`Uint8Array` payloads zero-copy.
 */
export function sendMsfRequest<TResult = unknown>(
  service: RawProtocolServiceInput<NodeIKernelMSFServiceLike>,
  cmd: string,
  payload: unknown,
  ...rest: unknown[]
): TResult {
  return callRawMethod<TResult>(
    "NodeIKernelMSFService",
    service,
    "sendMsfRequest",
    RAW_PROTOCOL_ARGC.sendMsfRequest,
    [cmd, payload, ...rest],
  );
}

/**
 * Invokes `NodeIKernelECDHService.sendSSORequest(...args)` (argc = 4).
 * Preserves `Buffer`/`Uint8Array` payloads zero-copy.
 */
export function sendSSORequest<TResult = unknown>(
  service: RawProtocolServiceInput<NodeIKernelECDHServiceLike>,
  ...args: unknown[]
): TResult {
  return callRawMethod<TResult>(
    "NodeIKernelECDHService",
    service,
    "sendSSORequest",
    RAW_PROTOCOL_ARGC.sendSSORequest,
    args,
  );
}

/**
 * Invokes `NodeIKernelMsgService.sendSsoCmdReqByContend(cmd, payload)` (argc = 2).
 * Preserves `Buffer`/`Uint8Array` payloads zero-copy.
 */
export function sendSsoCmdReqByContend<TResult = unknown>(
  service: RawProtocolServiceInput<NodeIKernelMsgRawProtocolLike>,
  cmd: string,
  payload: unknown,
  ...rest: unknown[]
): TResult {
  return callRawMethod<TResult>(
    "NodeIKernelMsgService",
    service,
    "sendSsoCmdReqByContend",
    RAW_PROTOCOL_ARGC.sendSsoCmdReqByContend,
    [cmd, payload, ...rest],
  );
}

interface InboundObserverEntry {
  readonly handler: RawProtocolObserver;
  readonly onError?: (error: unknown, meta: RawProtocolEventMeta) => void;
}

interface InboundSlot {
  readonly target: Record<string, unknown>;
  readonly methodName: RawProtocolEventMeta["method"];
  readonly expectedArgc: number;
  readonly observers: Set<InboundObserverEntry>;
  readonly hadOwnDescriptor: boolean;
  readonly originalDescriptor?: PropertyDescriptor;
  readonly originalFn?: (...args: unknown[]) => unknown;
  readonly wrapperFn: (...args: unknown[]) => unknown;
}

function observeInboundMethod(
  targetInput: object,
  methodName: RawProtocolEventMeta["method"],
  expectedArgc: number,
  handler: RawProtocolObserver,
  options?: RawProtocolObserveOptions,
): EffectDisposer {
  const relay = options?.relay ?? getNativeRelay();
  const inboundSlotsByTarget = relay.inboundSlotsByTarget as WeakMap<
    object,
    Map<string, InboundSlot>
  >;

  const target = (
    targetInput &&
    typeof targetInput === "object" &&
    "raw" in targetInput &&
    typeof (targetInput as KernelServiceProxy).call === "function"
      ? (targetInput as KernelServiceProxy).raw
      : targetInput
  ) as Record<string, unknown>;

  if (!target || typeof target !== "object") {
    throw new KernelContractError({
      kind: "missing-service",
      serviceName: "RawProtocolListener",
      methodName,
      rawMessage: `Cannot observe "${methodName}" on non-object target`,
    });
  }

  let map = inboundSlotsByTarget.get(target);
  if (!map) {
    map = new Map<string, InboundSlot>();
    inboundSlotsByTarget.set(target, map);
  }

  let slot = map.get(methodName);
  if (!slot) {
    const ownDesc = Object.getOwnPropertyDescriptor(target, methodName);
    const inheritedValue = ownDesc ? undefined : target[methodName];
    const originalFn =
      ownDesc && "value" in ownDesc && typeof ownDesc.value === "function"
        ? (ownDesc.value as (...args: unknown[]) => unknown)
        : typeof inheritedValue === "function"
          ? (inheritedValue as (...args: unknown[]) => unknown)
          : undefined;

    if (ownDesc && !ownDesc.writable && !ownDesc.configurable) {
      throw new KernelContractError({
        kind: "native-error",
        serviceName: "RawProtocolListener",
        methodName,
        rawMessage: `Cannot install non-destructive observer on non-writable/non-configurable property "${methodName}"`,
      });
    }
    if (!ownDesc && !Object.isExtensible(target)) {
      throw new KernelContractError({
        kind: "native-error",
        serviceName: "RawProtocolListener",
        methodName,
        rawMessage: `Cannot install non-destructive observer on non-extensible target for "${methodName}"`,
      });
    }

    const observers = new Set<InboundObserverEntry>();
    const wrapperFn = function y7ntRawProtocolObserver(
      this: unknown,
      ...args: unknown[]
    ): unknown {
      const meta: RawProtocolEventMeta = Object.freeze({
        method: methodName,
        expectedArgc,
        timestamp: Date.now(),
      });
      // Notify observers safely without copying `args` (zero-copy Buffers/Uint8Arrays).
      for (const entry of [...observers]) {
        try {
          entry.handler(args, meta);
        } catch (err) {
          try {
            entry.onError?.(err, meta);
          } catch {
            // Isolate observer error reporter failures.
          }
        }
      }
      // Preserve original behavior and exact return value.
      if (originalFn) {
        return originalFn.apply(this, args);
      }
      return undefined;
    };

    try {
      if (ownDesc) {
        if (ownDesc.writable) {
          target[methodName] = wrapperFn;
        } else {
          Object.defineProperty(target, methodName, {
            ...ownDesc,
            value: wrapperFn,
          });
        }
      } else {
        Object.defineProperty(target, methodName, {
          value: wrapperFn,
          writable: true,
          configurable: true,
          enumerable: false,
        });
      }
    } catch (err) {
      throw new KernelContractError({
        kind: "native-error",
        serviceName: "RawProtocolListener",
        methodName,
        rawMessage: err instanceof Error ? err.message : String(err),
        cause: err,
      });
    }

    slot = {
      target,
      methodName,
      expectedArgc,
      observers,
      hadOwnDescriptor: Boolean(ownDesc),
      originalDescriptor: ownDesc,
      originalFn,
      wrapperFn,
    };
    map.set(methodName, slot);
  }

  const entry: InboundObserverEntry = {
    handler,
    onError: options?.onError,
  };
  slot.observers.add(entry);

  let disposed = false;
  return () => {
    if (disposed) {
      return;
    }
    disposed = true;

    const currentMap = inboundSlotsByTarget.get(target);
    const currentSlot = currentMap?.get(methodName);
    if (!currentSlot) {
      return;
    }
    currentSlot.observers.delete(entry);
    if (currentSlot.observers.size > 0) {
      return;
    }

    // Last observer disposed: restore original descriptor non-destructively.
    try {
      if (currentSlot.hadOwnDescriptor && currentSlot.originalDescriptor) {
        Object.defineProperty(
          target,
          methodName,
          currentSlot.originalDescriptor,
        );
      } else {
        delete target[methodName];
      }
    } catch {
      // Ignore restore errors if target became frozen after attach.
    }
    currentMap?.delete(methodName);
  };
}

/**
 * Installs a safe, non-destructive observer for `onMsfPush` (argc = 3).
 * Forwards `Buffer`/`Uint8Array` arguments zero-copy and returns an `EffectDisposer`.
 */
export function onMsfPush(
  target: object,
  handler: RawProtocolObserver,
  options?: RawProtocolObserveOptions,
): EffectDisposer {
  return observeInboundMethod(
    target,
    "onMsfPush",
    RAW_PROTOCOL_ARGC.onMsfPush,
    handler,
    options,
  );
}

/**
 * Installs a safe, non-destructive observer for `onSendOidbReply` (argc = 5).
 * Forwards `Buffer`/`Uint8Array` arguments zero-copy and returns an `EffectDisposer`.
 */
export function onSendOidbReply(
  target: object,
  handler: RawProtocolObserver,
  options?: RawProtocolObserveOptions,
): EffectDisposer {
  return observeInboundMethod(
    target,
    "onSendOidbReply",
    RAW_PROTOCOL_ARGC.onSendOidbReply,
    handler,
    options,
  );
}

/**
 * Installs a safe, non-destructive observer for `onSendSSOReply` (argc = 5).
 * Forwards `Buffer`/`Uint8Array` arguments zero-copy and returns an `EffectDisposer`.
 */
export function onSendSSOReply(
  target: object,
  handler: RawProtocolObserver,
  options?: RawProtocolObserveOptions,
): EffectDisposer {
  return observeInboundMethod(
    target,
    "onSendSSOReply",
    RAW_PROTOCOL_ARGC.onSendSSOReply,
    handler,
    options,
  );
}

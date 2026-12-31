/**
 * HMR-safe native relay stored on `globalThis[Symbol.for("y7nt.nativeRelay")]`.
 *
 * Uses `WeakMap<object, RelayState>` so hot reloads never double-wrap or
 * re-initialize `wrapper.node` singletons, while allowing old native handles
 * to be garbage-collected naturally once detached.
 */

import type { WrapperExports } from "@y7nt/sdk";

export const NATIVE_RELAY_SYMBOL: unique symbol = Symbol.for(
  "y7nt.nativeRelay",
) as unknown as typeof NATIVE_RELAY_SYMBOL;

export interface RelayInitRecord {
  readonly initialized: true;
  readonly key: string;
  readonly result: unknown;
  readonly timestamp: number;
}

export interface RelayState {
  /** Init guard records keyed by logical init name (e.g. "engine.init", "session.init"). */
  readonly initRecords: Map<string, RelayInitRecord>;
  /** True once this object has been wrapped by a host proxy. */
  wrapped: boolean;
  /** Optional kind label ("wrapper" | "engine" | "session" | "service"). */
  kind?: string;
  /** Arbitrary HMR-persistent metadata bag scoped to this native object. */
  readonly meta: Map<string | symbol, unknown>;
}

export interface DlopenHookEvent {
  readonly module: { exports?: unknown };
  readonly filename: string;
  readonly flags?: number;
  readonly exports: WrapperExports;
  readonly alreadySeen: boolean;
}

export type DlopenListener = (event: DlopenHookEvent) => void;

export interface DlopenBinding {
  dlopen: (
    module: object,
    filename: string,
    flags?: number,
  ) => void;
}

export interface InstalledDlopenState {
  readonly target: DlopenBinding;
  readonly originalDlopen: DlopenBinding["dlopen"];
  readonly wrappedDlopen: DlopenBinding["dlopen"];
  readonly listeners: Set<DlopenListener>;
}

export interface NativeRelay {
  readonly states: WeakMap<object, RelayState>;
  readonly proxies: WeakMap<object, object>;
  readonly seenWrappers: WeakSet<object>;
  readonly dlopenHooks: WeakMap<object, InstalledDlopenState>;
  readonly inboundSlotsByTarget: WeakMap<object, Map<string, unknown>>;
  activeWrapper: WrapperExports | undefined;
  generation: number;
}

type GlobalWithRelay = typeof globalThis & {
  [NATIVE_RELAY_SYMBOL]?: NativeRelay;
};

function createRelayInstance(): NativeRelay {
  return {
    states: new WeakMap<object, RelayState>(),
    proxies: new WeakMap<object, object>(),
    seenWrappers: new WeakSet<object>(),
    dlopenHooks: new WeakMap<object, InstalledDlopenState>(),
    inboundSlotsByTarget: new WeakMap<object, Map<string, unknown>>(),
    activeWrapper: undefined,
    generation: 1,
  };
}

/**
 * Returns the process-wide HMR-safe `NativeRelay` singleton stored on
 * `globalThis[Symbol.for("y7nt.nativeRelay")]`.
 */
export function getNativeRelay(): NativeRelay {
  const host = globalThis as GlobalWithRelay;
  const existing = host[NATIVE_RELAY_SYMBOL];
  if (existing) {
    return existing;
  }
  const relay = createRelayInstance();
  host[NATIVE_RELAY_SYMBOL] = relay;
  return relay;
}

/**
 * Returns (or lazily allocates) per-object state in the relay's `WeakMap`.
 */
export function getRelayState(
  target: object,
  relay: NativeRelay = getNativeRelay(),
): RelayState {
  let state = relay.states.get(target);
  if (!state) {
    state = {
      initRecords: new Map<string, RelayInitRecord>(),
      wrapped: false,
      meta: new Map<string | symbol, unknown>(),
    };
    relay.states.set(target, state);
  }
  return state;
}

export function hasRelayState(
  target: object,
  relay: NativeRelay = getNativeRelay(),
): boolean {
  return relay.states.has(target);
}

export function markInitialized(
  target: object,
  key: string,
  result: unknown,
  relay: NativeRelay = getNativeRelay(),
): RelayInitRecord {
  const state = getRelayState(target, relay);
  const record: RelayInitRecord = {
    initialized: true,
    key,
    result,
    timestamp: Date.now(),
  };
  state.initRecords.set(key, record);
  return record;
}

export function getInitRecord(
  target: object,
  key: string,
  relay: NativeRelay = getNativeRelay(),
): RelayInitRecord | undefined {
  return relay.states.get(target)?.initRecords.get(key);
}

export function deleteInitRecord(
  target: object,
  key: string,
  relay: NativeRelay = getNativeRelay(),
): boolean {
  return relay.states.get(target)?.initRecords.delete(key) ?? false;
}

export function recordProxy<T extends object>(
  raw: object,
  proxy: T,
  kind?: string,
  relay: NativeRelay = getNativeRelay(),
): T {
  relay.proxies.set(raw, proxy);
  const state = getRelayState(raw, relay);
  state.wrapped = true;
  if (kind) {
    state.kind = kind;
  }
  return proxy;
}

export function getRecordedProxy<T extends object>(
  raw: object,
  relay: NativeRelay = getNativeRelay(),
): T | undefined {
  return relay.proxies.get(raw) as T | undefined;
}

export function bumpRelayGeneration(
  relay: NativeRelay = getNativeRelay(),
): number {
  relay.generation += 1;
  return relay.generation;
}

/**
 * Removes the global relay singleton. Intended strictly for isolated test runs.
 */
export function resetNativeRelayForTests(): void {
  const host = globalThis as GlobalWithRelay;
  delete host[NATIVE_RELAY_SYMBOL];
}

/**
 * Ref-counted `NodeIKernel*Listener` multicast hub.
 *
 * Guarantees AT MOST ONE native listener registration per
 * `(service, listenerClass)` via `addKernel*Listener`, preserves native
 * listener IDs verbatim, auto-calls `removeKernel*Listener(nativeId)` when the
 * ref-count drops to 0, never deep-clones large `Buffer`/`Uint8Array` payloads,
 * provides explicit return-value semantics for non-void callbacks, and isolates
 * thrown/rejected listener errors.
 */

import type {
  EffectDisposer,
  KernelEventMeta,
  KernelListenerHandler,
  KernelOrigin,
  MulticastHub,
} from "@y7nt/sdk";

export type ListenerTier = "pre-login" | "post-login";

export type ReturnCombiner = (results: readonly unknown[]) => unknown;

export interface ExtendedKernelEventMeta extends KernelEventMeta {
  readonly correlationId?: string;
  readonly source?: string;
}

export interface ExtendedSubscribeOptions {
  /** Ignores events whose origin is listed here. */
  ignoreOrigins?: KernelOrigin[];
  /** Owning plugin ID for diagnostics and error attribution. */
  pluginId?: string;
  /** Optional explicit listener class key (defaults to `NodeIKernel<Base>Listener`). */
  listenerClass?: string;
  /** Explicit lifecycle tier for automatic teardown on logout. */
  tier?: ListenerTier;
  /** Custom `addKernel*Listener` method override. */
  addMethod?: string;
  /** Custom `removeKernel*Listener` method override. */
  removeMethod?: string;
}

export interface MulticastHubOptions {
  /** Resolves a raw native service object by normalized service name. */
  serviceResolver?: (serviceName: string) => Record<string, unknown> | undefined;
  /** Classifies a service into `"pre-login"` or `"post-login"` tier. */
  tierResolver?: (serviceName: string) => ListenerTier;
  /** Provides default origin/correlation/account metadata for native events. */
  contextProvider?: () => {
    origin?: KernelOrigin;
    correlationId?: string;
    uin?: string;
    sessionId?: string;
  };
  /** Called whenever a subscriber throws synchronously or rejects asynchronously. */
  onError?: (error: unknown, context: {
    service: string;
    event: string;
    pluginId?: string;
    subscriberId: number;
  }) => void;
  /**
   * Combiner controlling the return value of non-void listener callbacks.
   * Defaults to returning the last non-`undefined` synchronous result.
   */
  combineResults?: ReturnCombiner;
  /** Optional observer invoked after every dispatched event (used by DualBridge). */
  onEventDispatched?: (
    service: string,
    event: string,
    args: readonly unknown[],
    meta: ExtendedKernelEventMeta,
  ) => void;
}

export interface SubscriberEntry {
  readonly id: number;
  readonly service: string;
  readonly listenerClass: string;
  readonly event: string;
  readonly handler: KernelListenerHandler | ((...args: unknown[]) => unknown);
  readonly rawArgMode: boolean;
  readonly ignoreOrigins?: ReadonlySet<KernelOrigin>;
  readonly pluginId?: string;
  readonly tier: ListenerTier;
}

interface NativeSlot {
  readonly key: string;
  readonly service: string;
  readonly listenerClass: string;
  readonly addMethod: string;
  readonly removeMethod: string;
  readonly subscribers: Map<number, SubscriberEntry>;
  readonly eventSubscribers: Map<string, Set<number>>;
  readonly targetObject: Record<string, (...args: unknown[]) => unknown>;
  readonly proxyObject: Record<string, (...args: unknown[]) => unknown>;
  readonly dispatchers: Map<string, (...args: unknown[]) => unknown>;
  rawService?: Record<string, unknown>;
  nativeListenerId?: unknown;
  attached: boolean;
}

export function normalizeServiceName(name: string): string {
  const trimmed = name.trim();
  const withoutGetter = trimmed.startsWith("get") && trimmed.length > 3 && trimmed[3] === trimmed[3]?.toUpperCase()
    ? trimmed.slice(3)
    : trimmed;
  const withoutPrefix = withoutGetter.replace(/^NodeIKernel/, "");
  const withSuffix = withoutPrefix.endsWith("Service")
    ? withoutPrefix
    : `${withoutPrefix}Service`;
  return withSuffix.length > 0
    ? `${withSuffix[0]!.toUpperCase()}${withSuffix.slice(1)}`
    : withSuffix;
}

export function getServiceBaseName(serviceName: string): string {
  return normalizeServiceName(serviceName).replace(/Service$/, "");
}

export function defaultListenerClass(serviceName: string): string {
  return `NodeIKernel${getServiceBaseName(serviceName)}Listener`;
}

export function defaultAddMethod(serviceName: string): string {
  return `addKernel${getServiceBaseName(serviceName)}Listener`;
}

export function defaultRemoveMethod(serviceName: string): string {
  return `removeKernel${getServiceBaseName(serviceName)}Listener`;
}

/** Default non-void callback return combiner: returns the last non-`undefined` value. */
export const lastDefinedCombiner: ReturnCombiner = (results) => {
  for (let i = results.length - 1; i >= 0; i--) {
    if (results[i] !== undefined) {
      return results[i];
    }
  }
  return undefined;
};

/** Alternative combiner: returns the first non-`undefined` value. */
export const firstDefinedCombiner: ReturnCombiner = (results) => {
  for (let i = 0; i < results.length; i++) {
    if (results[i] !== undefined) {
      return results[i];
    }
  }
  return undefined;
};

function makeSlotKey(service: string, listenerClass: string): string {
  return `${service}::${listenerClass}`;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

/**
 * Ref-counted multicast hub implementing `@y7nt/sdk`'s `MulticastHub`
 * plus tier teardown, non-void return semantics, and deferred native attach.
 */
export class NativeMulticastHub implements MulticastHub {
  private readonly slots = new Map<string, NativeSlot>();
  private readonly subIdToSlotKey = new Map<number, string>();
  private readonly explicitServices = new Map<string, Record<string, unknown>>();
  private nextSubscriberId = 1;
  private readonly combineResults: ReturnCombiner;
  private serviceResolver?: MulticastHubOptions["serviceResolver"];
  private readonly tierResolver?: MulticastHubOptions["tierResolver"];
  private contextProvider?: MulticastHubOptions["contextProvider"];
  private readonly onError?: MulticastHubOptions["onError"];
  private onEventDispatched?: MulticastHubOptions["onEventDispatched"];
  private disposed = false;

  constructor(options: MulticastHubOptions = {}) {
    this.serviceResolver = options.serviceResolver;
    this.tierResolver = options.tierResolver;
    this.contextProvider = options.contextProvider;
    this.onError = options.onError;
    this.combineResults = options.combineResults ?? lastDefinedCombiner;
    this.onEventDispatched = options.onEventDispatched;
  }

  public setServiceResolver(
    resolver: MulticastHubOptions["serviceResolver"],
  ): void {
    this.serviceResolver = resolver;
    this.syncNativeListeners();
  }

  public setContextProvider(
    provider: MulticastHubOptions["contextProvider"],
  ): void {
    this.contextProvider = provider;
  }

  public setEventDispatchedObserver(
    observer: MulticastHubOptions["onEventDispatched"],
  ): void {
    this.onEventDispatched = observer;
  }

  public subscribe(
    serviceName: string,
    eventName: string,
    handler: KernelListenerHandler,
    options?: ExtendedSubscribeOptions,
  ): EffectDisposer {
    return this.addSubscriber(serviceName, eventName, handler, false, options);
  }

  public subscribeService(
    serviceName: string,
    listener: Record<string, (...args: unknown[]) => unknown>,
    options?: ExtendedSubscribeOptions,
  ): EffectDisposer {
    const disposers: EffectDisposer[] = [];
    const seen = new Set<string>();

    let cursor: object | null = listener;
    while (cursor && cursor !== Object.prototype) {
      for (const prop of Object.getOwnPropertyNames(cursor)) {
        if (prop === "constructor" || seen.has(prop)) {
          continue;
        }
        seen.add(prop);
        const fn = listener[prop];
        if (typeof fn !== "function") {
          continue;
        }
        disposers.push(
          this.addSubscriber(
            serviceName,
            prop,
            fn.bind(listener),
            true,
            options,
          ),
        );
      }
      cursor = Object.getPrototypeOf(cursor);
    }

    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const off of disposers) {
        void off();
      }
    };
  }

  public dispatch(
    serviceName: string,
    eventName: string,
    args: readonly unknown[],
    origin: KernelOrigin = "kernel",
  ): void {
    this.dispatchInternal(serviceName, eventName, args, origin, true);
  }

  /**
   * Dispatches a synthetic/mirrored event and returns the combined return
   * value produced by non-void listener callbacks.
   */
  public dispatchWithResult(
    serviceName: string,
    eventName: string,
    args: readonly unknown[],
    options?: {
      origin?: KernelOrigin;
      correlationId?: string;
      mirrored?: boolean;
      source?: string;
      listenerClass?: string;
    },
  ): unknown {
    return this.dispatchInternal(
      serviceName,
      eventName,
      args,
      options?.origin ?? "kernel",
      options?.mirrored ?? false,
      options?.correlationId,
      options?.source,
      options?.listenerClass,
    );
  }

  public getSubscriberCount(serviceName?: string): number {
    if (!serviceName) {
      let total = 0;
      for (const slot of this.slots.values()) {
        total += slot.subscribers.size;
      }
      return total;
    }

    const fullName = normalizeServiceName(serviceName);
    let total = 0;
    for (const slot of this.slots.values()) {
      if (slot.service === fullName) {
        total += slot.subscribers.size;
      }
    }
    return total;
  }

  /** Returns the preserved native listener ID for `(service, listenerClass)`, if attached. */
  public getNativeListenerId(
    serviceName: string,
    listenerClass?: string,
  ): unknown {
    const fullName = normalizeServiceName(serviceName);
    const cls = listenerClass ?? defaultListenerClass(fullName);
    return this.slots.get(makeSlotKey(fullName, cls))?.nativeListenerId;
  }

  /** Returns how many active native `addKernel*Listener` registrations exist. */
  public getNativeListenerCount(serviceName?: string): number {
    const fullName = serviceName ? normalizeServiceName(serviceName) : undefined;
    let count = 0;
    for (const slot of this.slots.values()) {
      if (slot.attached && (!fullName || slot.service === fullName)) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * Explicitly binds a raw native service handle and attaches any pending
   * multicast slot for that service.
   */
  public attachService(
    serviceName: string,
    rawService: Record<string, unknown>,
  ): void {
    const fullName = normalizeServiceName(serviceName);
    this.explicitServices.set(fullName, rawService);
    for (const slot of this.slots.values()) {
      if (slot.service === fullName && !slot.attached) {
        this.tryAttachSlot(slot, rawService);
      }
    }
  }

  /** Detaches native listeners for a service without dropping subscriber records. */
  public detachService(serviceName: string): void {
    const fullName = normalizeServiceName(serviceName);
    this.explicitServices.delete(fullName);
    for (const slot of this.slots.values()) {
      if (slot.service === fullName && slot.attached) {
        this.detachSlotNative(slot);
      }
    }
  }

  /** Attempts to attach detached slots or re-attach slots whose raw service handle changed. */
  public syncNativeListeners(): void {
    for (const slot of this.slots.values()) {
      if (slot.subscribers.size === 0) {
        continue;
      }
      const raw = this.resolveRawService(slot.service);
      if (!raw) {
        continue;
      }
      if (slot.attached && slot.rawService !== raw) {
        this.detachSlotNative(slot);
      }
      if (!slot.attached) {
        this.tryAttachSlot(slot, raw);
      }
    }
  }

  /**
   * Removes all subscriptions belonging to the given tier (`"post-login"` or
   * `"pre-login"`), auto-calling `removeKernel*Listener(nativeId)` for any
   * slot whose ref-count drops to 0.
   */
  public teardownTier(tier: ListenerTier): number {
    const toRemove: number[] = [];
    for (const slot of this.slots.values()) {
      for (const entry of slot.subscribers.values()) {
        if (entry.tier === tier) {
          toRemove.push(entry.id);
        }
      }
    }
    for (const subId of toRemove) {
      this.removeSubscriber(subId);
    }
    if (tier === "post-login") {
      for (const serviceName of [...this.explicitServices.keys()]) {
        if (this.resolveTier(serviceName) === "post-login") {
          this.explicitServices.delete(serviceName);
        }
      }
    }
    return toRemove.length;
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const slot of [...this.slots.values()]) {
      this.detachSlotNative(slot);
      slot.subscribers.clear();
      slot.eventSubscribers.clear();
    }
    this.slots.clear();
    this.subIdToSlotKey.clear();
    this.explicitServices.clear();
  }

  private resolveTier(serviceName: string): ListenerTier {
    if (this.tierResolver) {
      return this.tierResolver(serviceName);
    }
    return "post-login";
  }

  private resolveRawService(
    serviceName: string,
  ): Record<string, unknown> | undefined {
    const explicit = this.explicitServices.get(serviceName);
    if (explicit) {
      return explicit;
    }
    return this.serviceResolver?.(serviceName);
  }

  private getOrCreateSlot(
    serviceName: string,
    listenerClass: string,
    addMethod?: string,
    removeMethod?: string,
  ): NativeSlot {
    const key = makeSlotKey(serviceName, listenerClass);
    let slot = this.slots.get(key);
    if (slot) {
      return slot;
    }

    const targetObject: Record<string, (...args: unknown[]) => unknown> = {};
    const dispatchers = new Map<string, (...args: unknown[]) => unknown>();

    const getDispatcher = (
      eventName: string,
    ): ((...args: unknown[]) => unknown) => {
      let fn = dispatchers.get(eventName);
      if (!fn) {
        fn = (...args: unknown[]) => {
          const ctx = this.contextProvider?.();
          return this.dispatchSlot(
            slot!,
            eventName,
            args,
            ctx?.origin ?? "kernel",
            false,
            ctx?.correlationId,
            "native",
          );
        };
        dispatchers.set(eventName, fn);
      }
      return fn;
    };

    const proxyObject = new Proxy(targetObject, {
      get(target, prop, receiver) {
        if (typeof prop === "string") {
          const existing = Reflect.get(target, prop, receiver);
          if (existing !== undefined) {
            return existing;
          }
          if (slot && slot.eventSubscribers.has(prop)) {
            return getDispatcher(prop);
          }
        }
        return Reflect.get(target, prop, receiver);
      },
      has(target, prop) {
        if (typeof prop === "string" && slot?.eventSubscribers.has(prop)) {
          return true;
        }
        return Reflect.has(target, prop);
      },
    });

    slot = {
      key,
      service: serviceName,
      listenerClass,
      addMethod: addMethod ?? defaultAddMethod(serviceName),
      removeMethod: removeMethod ?? defaultRemoveMethod(serviceName),
      subscribers: new Map<number, SubscriberEntry>(),
      eventSubscribers: new Map<string, Set<number>>(),
      targetObject,
      proxyObject,
      dispatchers,
      attached: false,
    };

    this.slots.set(key, slot);
    return slot;
  }

  private ensureEventDispatcher(slot: NativeSlot, eventName: string): void {
    if (eventName in slot.targetObject) {
      return;
    }
    const dispatcher = (...args: unknown[]) => {
      const ctx = this.contextProvider?.();
      return this.dispatchSlot(
        slot,
        eventName,
        args,
        ctx?.origin ?? "kernel",
        false,
        ctx?.correlationId,
        "native",
      );
    };
    slot.dispatchers.set(eventName, dispatcher);
    slot.targetObject[eventName] = dispatcher;
  }

  private addSubscriber(
    serviceName: string,
    eventName: string,
    handler: KernelListenerHandler | ((...args: unknown[]) => unknown),
    rawArgMode: boolean,
    options?: ExtendedSubscribeOptions,
  ): EffectDisposer {
    if (this.disposed) {
      return () => {};
    }

    const fullName = normalizeServiceName(serviceName);
    const listenerClass =
      options?.listenerClass ?? defaultListenerClass(fullName);
    const slot = this.getOrCreateSlot(
      fullName,
      listenerClass,
      options?.addMethod,
      options?.removeMethod,
    );

    const subscriberId = this.nextSubscriberId++;
    const entry: SubscriberEntry = {
      id: subscriberId,
      service: fullName,
      listenerClass,
      event: eventName,
      handler,
      rawArgMode,
      ignoreOrigins: options?.ignoreOrigins
        ? new Set(options.ignoreOrigins)
        : undefined,
      pluginId: options?.pluginId,
      tier: options?.tier ?? this.resolveTier(fullName),
    };

    slot.subscribers.set(subscriberId, entry);
    let eventSet = slot.eventSubscribers.get(eventName);
    if (!eventSet) {
      eventSet = new Set<number>();
      slot.eventSubscribers.set(eventName, eventSet);
    }
    eventSet.add(subscriberId);
    this.subIdToSlotKey.set(subscriberId, slot.key);
    this.ensureEventDispatcher(slot, eventName);

    // Attach AT MOST 1 native listener per (service, listenerClass).
    if (!slot.attached) {
      const rawService = this.resolveRawService(fullName);
      if (rawService) {
        try {
          this.tryAttachSlot(slot, rawService);
        } catch (err) {
          // Clean up subscriber so no zombie entry leaks if native addKernel*Listener throws.
          this.removeSubscriber(subscriberId);
          throw err;
        }
      }
    }

    let removed = false;
    return () => {
      if (removed) {
        return;
      }
      removed = true;
      this.removeSubscriber(subscriberId);
    };
  }

  private removeSubscriber(subscriberId: number): void {
    const slotKey = this.subIdToSlotKey.get(subscriberId);
    if (!slotKey) {
      return;
    }
    this.subIdToSlotKey.delete(subscriberId);

    const slot = this.slots.get(slotKey);
    if (!slot) {
      return;
    }

    const entry = slot.subscribers.get(subscriberId);
    if (!entry) {
      return;
    }

    slot.subscribers.delete(subscriberId);
    const eventSet = slot.eventSubscribers.get(entry.event);
    if (eventSet) {
      eventSet.delete(subscriberId);
      if (eventSet.size === 0) {
        slot.eventSubscribers.delete(entry.event);
        delete slot.targetObject[entry.event];
        slot.dispatchers.delete(entry.event);
      }
    }

    if (slot.subscribers.size === 0) {
      this.detachSlotNative(slot);
      this.slots.delete(slotKey);
    }
  }

  private tryAttachSlot(
    slot: NativeSlot,
    rawService: Record<string, unknown>,
  ): void {
    if (slot.attached) {
      return;
    }
    const addFn = rawService[slot.addMethod];
    if (typeof addFn !== "function") {
      return;
    }
    const listenerId = addFn.call(rawService, slot.proxyObject);
    slot.rawService = rawService;
    slot.nativeListenerId = listenerId;
    slot.attached = true;
  }

  private detachSlotNative(slot: NativeSlot): void {
    if (!slot.attached) {
      return;
    }
    const rawService = slot.rawService;
    const nativeId = slot.nativeListenerId;
    slot.attached = false;
    slot.rawService = undefined;
    slot.nativeListenerId = undefined;

    if (!rawService) {
      return;
    }
    const removeFn = rawService[slot.removeMethod];
    if (typeof removeFn !== "function") {
      return;
    }
    try {
      removeFn.call(rawService, nativeId);
    } catch (err) {
      this.onError?.(err, {
        service: slot.service,
        event: slot.removeMethod,
        subscriberId: 0,
      });
    }
  }

  private dispatchInternal(
    serviceName: string,
    eventName: string,
    args: readonly unknown[],
    origin: KernelOrigin,
    mirrored: boolean,
    correlationId?: string,
    source?: string,
    listenerClass?: string,
  ): unknown {
    const fullName = normalizeServiceName(serviceName);
    const ctx = this.contextProvider?.();
    const resolvedCorrelationId = correlationId ?? ctx?.correlationId;

    if (listenerClass) {
      const slot = this.slots.get(makeSlotKey(fullName, listenerClass));
      if (!slot) {
        return undefined;
      }
      return this.dispatchSlot(
        slot,
        eventName,
        args,
        origin,
        mirrored,
        resolvedCorrelationId,
        source,
      );
    }

    const allResults: unknown[] = [];
    for (const slot of [...this.slots.values()]) {
      if (slot.service !== fullName) {
        continue;
      }
      const res = this.dispatchSlot(
        slot,
        eventName,
        args,
        origin,
        mirrored,
        resolvedCorrelationId,
        source,
        false,
      );
      if (res !== undefined) {
        allResults.push(res);
      }
    }

    const meta = this.buildMeta(
      fullName,
      eventName,
      origin,
      mirrored,
      resolvedCorrelationId,
      source,
    );
    this.notifyEventDispatched(fullName, eventName, args, meta);

    return this.combineResults(allResults);
  }

  private dispatchSlot(
    slot: NativeSlot,
    eventName: string,
    args: readonly unknown[],
    origin: KernelOrigin,
    mirrored: boolean,
    correlationId?: string,
    source?: string,
    emitObserver = true,
  ): unknown {
    // Freeze metadata envelope only — NEVER deep-clone `args` or Buffers/Uint8Arrays.
    const meta = this.buildMeta(
      slot.service,
      eventName,
      origin,
      mirrored,
      correlationId,
      source,
    );

    const subIds = slot.eventSubscribers.get(eventName);
    const results: unknown[] = [];

    if (subIds && subIds.size > 0) {
      for (const subId of [...subIds]) {
        const entry = slot.subscribers.get(subId);
        if (!entry) {
          continue;
        }
        if (entry.ignoreOrigins?.has(origin)) {
          continue;
        }

        try {
          const outcome = entry.rawArgMode
            ? (entry.handler as (...a: unknown[]) => unknown)(...args)
            : (entry.handler as KernelListenerHandler)(args, meta);

          if (isPromiseLike(outcome)) {
            void outcome.then(undefined, (err) => {
              this.onError?.(err, {
                service: slot.service,
                event: eventName,
                pluginId: entry.pluginId,
                subscriberId: entry.id,
              });
            });
          } else {
            results.push(outcome);
          }
        } catch (err) {
          this.onError?.(err, {
            service: slot.service,
            event: eventName,
            pluginId: entry.pluginId,
            subscriberId: entry.id,
          });
        }
      }
    }

    if (emitObserver) {
      this.notifyEventDispatched(slot.service, eventName, args, meta);
    }

    return this.combineResults(results);
  }

  private buildMeta(
    service: string,
    event: string,
    origin: KernelOrigin,
    mirrored: boolean,
    correlationId?: string,
    source?: string,
  ): ExtendedKernelEventMeta {
    const ctx = this.contextProvider?.();
    return Object.freeze({
      service,
      event,
      origin,
      uin: ctx?.uin,
      sessionId: ctx?.sessionId,
      timestamp: Date.now(),
      mirrored: mirrored || undefined,
      correlationId,
      source,
    });
  }

  private notifyEventDispatched(
    service: string,
    event: string,
    args: readonly unknown[],
    meta: ExtendedKernelEventMeta,
  ): void {
    if (!this.onEventDispatched) {
      return;
    }
    try {
      this.onEventDispatched(service, event, args, meta);
    } catch (err) {
      this.onError?.(err, {
        service,
        event,
        subscriberId: -1,
      });
    }
  }
}

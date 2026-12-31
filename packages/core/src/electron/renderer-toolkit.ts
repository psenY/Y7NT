/**
 * Pure renderer toolkit (zero Node imports, safe to serialize into preloads).
 *
 * Provides:
 * - Leak-free Vue component mount/unmount registry that splices unmounted
 *   components out of `el.__VUE__`
 * - Safe DOM ancestor lookup guarding against `null.parentElement` crashes on
 *   SVG, text, and detached nodes
 * - `AbortSignal`-scoped `MutationObserver` helper
 * - Route watcher matching `(location.hash + location.pathname)`
 * - Idempotent DOM mount helper preventing duplicate nav bars / buttons
 */

export interface VueHostElementLike {
  __VUE__?: unknown[];
  parentElement?: VueHostElementLike | null;
  parentNode?: VueHostElementLike | null;
  nodeType?: number;
}

export interface VueMountRecord {
  id: string;
  element: VueHostElementLike;
  component: unknown;
  unmount?: () => void;
}

export interface VueMountRegistry {
  mount(
    element: VueHostElementLike,
    component: unknown,
    options?: {
      id?: string;
      attachToElement?: boolean;
      unmount?: () => void;
    },
  ): string;
  unmount(id: string): boolean;
  unmountAll(): number;
  size(): number;
  list(): VueMountRecord[];
}

/**
 * Safely walks up from `node` until it finds an `HTMLElement` (or `nodeType === 1`
 * when `HTMLElement` is unavailable). Never throws on `null`, SVG, text, or
 * detached nodes.
 */
export function findNearestHtmlElement<T extends VueHostElementLike = VueHostElementLike>(
  node: VueHostElementLike | null | undefined,
  htmlElementCtor?: abstract new (...args: never[]) => unknown,
): T | null {
  const ElementCtor =
    htmlElementCtor ??
    (typeof HTMLElement === "function" ? HTMLElement : undefined);

  let el: VueHostElementLike | null | undefined = node;
  while (el) {
    if (ElementCtor) {
      if (el instanceof ElementCtor) {
        return el as T;
      }
    } else if (el.nodeType === 1) {
      return el as T;
    }
    el = el.parentElement ?? el.parentNode ?? null;
  }
  return null;
}

/**
 * Creates a leak-free Vue component mount registry. Unmounting invokes the
 * optional teardown hook and splices the component reference out of
 * `element.__VUE__`.
 */
export function createVueMountRegistry(): VueMountRegistry {
  const records = new Map<string, VueMountRecord>();
  let nextSeq = 1;

  const spliceFromVueArray = (
    element: VueHostElementLike,
    component: unknown,
  ): void => {
    const vueList = element?.__VUE__;
    if (!Array.isArray(vueList)) {
      return;
    }
    const idx = vueList.indexOf(component);
    if (idx >= 0) {
      vueList.splice(idx, 1);
    }
  };

  const mount: VueMountRegistry["mount"] = (element, component, options) => {
    const id = options?.id ?? `y7nt-vue-${nextSeq++}`;
    if (records.has(id)) {
      unmount(id);
    }
    if (options?.attachToElement !== false && element) {
      if (!Array.isArray(element.__VUE__)) {
        element.__VUE__ = [];
      }
      if (!element.__VUE__.includes(component)) {
        element.__VUE__.push(component);
      }
    }
    records.set(id, {
      id,
      element,
      component,
      unmount: options?.unmount,
    });
    return id;
  };

  const unmount = (id: string): boolean => {
    const rec = records.get(id);
    if (!rec) {
      return false;
    }
    records.delete(id);
    try {
      rec.unmount?.();
    } catch {
      // Do not leave leaked __VUE__ references even if unmount throws.
    }
    spliceFromVueArray(rec.element, rec.component);
    return true;
  };

  const unmountAll = (): number => {
    const ids = [...records.keys()];
    let count = 0;
    for (const id of ids) {
      if (unmount(id)) {
        count += 1;
      }
    }
    return count;
  };

  return {
    mount,
    unmount,
    unmountAll,
    size: () => records.size,
    list: () => [...records.values()],
  };
}

export interface MutationObserverLike {
  observe(target: unknown, options?: MutationObserverInit): void;
  disconnect(): void;
}

export interface ObserveMutationsOptions extends MutationObserverInit {
  signal?: AbortSignal;
  MutationObserverCtor?: new (
    callback: MutationCallback,
  ) => MutationObserverLike;
}

/**
 * Starts a `MutationObserver` scoped to an `AbortSignal`. When the signal
 * aborts (or the returned disposer runs), the observer is disconnected and the
 * abort listener is removed.
 */
export function observeMutations(
  target: unknown,
  callback: MutationCallback,
  options?: ObserveMutationsOptions,
): () => void {
  const signal = options?.signal;
  if (signal?.aborted) {
    return () => {};
  }

  const ObserverCtor =
    options?.MutationObserverCtor ??
    (typeof MutationObserver === "function" ? MutationObserver : undefined);

  if (!ObserverCtor) {
    throw new Error("MutationObserver is not available in this environment");
  }

  const observer = new ObserverCtor(callback);
  const init: MutationObserverInit = {
    childList: options?.childList ?? true,
    subtree: options?.subtree ?? true,
    ...(options?.attributes !== undefined ? { attributes: options.attributes } : {}),
    ...(options?.characterData !== undefined ? { characterData: options.characterData } : {}),
    ...(options?.attributeOldValue !== undefined
      ? { attributeOldValue: options.attributeOldValue }
      : {}),
    ...(options?.characterDataOldValue !== undefined
      ? { characterDataOldValue: options.characterDataOldValue }
      : {}),
    ...(options?.attributeFilter !== undefined
      ? { attributeFilter: options.attributeFilter }
      : {}),
  };

  let stopped = false;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    observer.disconnect();
    signal?.removeEventListener("abort", stop);
  };

  if (signal) {
    signal.addEventListener("abort", stop, { once: true });
  }
  observer.observe(target, init);
  return stop;
}

export interface RouteLocationLike {
  hash: string;
  pathname: string;
}

export interface RouteEventTargetLike {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface RouteWatcherOptions {
  signal?: AbortSignal;
  location?: RouteLocationLike;
  eventTarget?: RouteEventTargetLike;
  /** Optional filter matching `(location.hash + location.pathname)`. */
  match?: string | RegExp | ((route: string) => boolean);
  /** Fire callback immediately with initial route (default: true). */
  immediate?: boolean;
}

export function getCombinedRoute(
  loc?: RouteLocationLike,
): string {
  const source =
    loc ??
    (typeof location === "object" && location !== null
      ? location
      : { hash: "", pathname: "" });
  return `${source.hash ?? ""}${source.pathname ?? ""}`;
}

export function matchesRoute(
  route: string,
  matcher?: string | RegExp | ((route: string) => boolean),
): boolean {
  if (!matcher) return true;
  if (typeof matcher === "string") {
    return route.includes(matcher);
  }
  if (matcher instanceof RegExp) {
    return matcher.test(route);
  }
  return matcher(route);
}

/**
 * Watches route changes using `(location.hash + location.pathname)` so both
 * hash routes (e.g. `#/main/`) and path routes (e.g. `/setting/settings/*`)
 * are matched consistently.
 */
export function watchRoute(
  onChange: (route: string, previous: string | undefined) => void,
  options?: RouteWatcherOptions,
): () => void {
  const signal = options?.signal;
  if (signal?.aborted) {
    return () => {};
  }
  const loc = options?.location;
  const target =
    options?.eventTarget ??
    (typeof window !== "undefined" ? window : undefined);
  const matcher = options?.match;

  let lastRoute: string | undefined;
  let stopped = false;

  const check = (): void => {
    if (stopped) return;
    const current = getCombinedRoute(loc);
    if (current === lastRoute) return;
    const previous = lastRoute;
    lastRoute = current;
    if (matchesRoute(current, matcher)) {
      onChange(current, previous);
    }
  };

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    target?.removeEventListener("hashchange", check);
    target?.removeEventListener("popstate", check);
    signal?.removeEventListener("abort", stop);
  };

  target?.addEventListener("hashchange", check);
  target?.addEventListener("popstate", check);
  signal?.addEventListener("abort", stop, { once: true });

  if (options?.immediate !== false) {
    check();
  }

  return stop;
}

export interface IdempotentContainerLike<TElement> {
  querySelector(selector: string): TElement | null;
  appendChild(node: TElement): unknown;
}

export interface IdempotentElementLike {
  setAttribute(name: string, value: string): void;
}

/**
 * Idempotently mounts an element inside `container` keyed by
 * `data-y7nt-mount-id`. Repeated calls return the existing node without
 * creating duplicate nav bars or buttons.
 */
export function mountIdempotent<TElement extends IdempotentElementLike>(
  container: IdempotentContainerLike<TElement>,
  mountId: string,
  createElement: () => TElement,
): { element: TElement; created: boolean } {
  const safeAttr = mountId.replace(/["\\]/g, "\\$&");
  const existing = container.querySelector(`[data-y7nt-mount-id="${safeAttr}"]`);
  if (existing) {
    return { element: existing, created: false };
  }
  const element = createElement();
  element.setAttribute("data-y7nt-mount-id", mountId);
  container.appendChild(element);
  return { element, created: true };
}

/**
 * Returns a pure JavaScript IIFE snippet implementing the renderer toolkit for
 * direct preload or renderer injection (zero Node APIs, zero sync XHR).
 */
export function serializeRendererToolkitSource(): string {
  return `(function () {
  "use strict";
  function findNearestHtmlElement(node, Ctor) {
    var ElementCtor = Ctor || (typeof HTMLElement === "function" ? HTMLElement : undefined);
    var el = node;
    while (el) {
      if (ElementCtor ? el instanceof ElementCtor : el.nodeType === 1) return el;
      el = el.parentElement || el.parentNode || null;
    }
    return null;
  }
  function createVueMountRegistry() {
    var records = new Map();
    var nextSeq = 1;
    function unmount(id) {
      var rec = records.get(id);
      if (!rec) return false;
      records.delete(id);
      try { if (typeof rec.unmount === "function") rec.unmount(); } catch (_) {}
      var list = rec.element && rec.element.__VUE__;
      if (Array.isArray(list)) {
        var idx = list.indexOf(rec.component);
        if (idx >= 0) list.splice(idx, 1);
      }
      return true;
    }
    return {
      mount: function (element, component, opts) {
        var id = (opts && opts.id) || ("y7nt-vue-" + nextSeq++);
        if (records.has(id)) unmount(id);
        if ((!opts || opts.attachToElement !== false) && element) {
          if (!Array.isArray(element.__VUE__)) element.__VUE__ = [];
          if (element.__VUE__.indexOf(component) < 0) element.__VUE__.push(component);
        }
        records.set(id, { id: id, element: element, component: component, unmount: opts && opts.unmount });
        return id;
      },
      unmount: unmount,
      unmountAll: function () {
        var ids = Array.from(records.keys());
        var count = 0;
        for (var i = 0; i < ids.length; i++) {
          if (unmount(ids[i])) count++;
        }
        return count;
      },
      size: function () { return records.size; },
    };
  }
  function mountIdempotent(container, mountId, createElement) {
    var existing = container.querySelector('[data-y7nt-mount-id="' + String(mountId).replace(/["\\\\]/g, "\\\\$&") + '"]');
    if (existing) return { element: existing, created: false };
    var el = createElement();
    el.setAttribute("data-y7nt-mount-id", mountId);
    container.appendChild(el);
    return { element: el, created: true };
  }
  var root = typeof globalThis === "object" && globalThis !== null ? globalThis : window;
  root.__y7ntRendererToolkit = Object.freeze({
    findNearestHtmlElement: findNearestHtmlElement,
    createVueMountRegistry: createVueMountRegistry,
    mountIdempotent: mountIdempotent,
    getCombinedRoute: function (loc) {
      var s = loc || location;
      return (s.hash || "") + (s.pathname || "");
    },
  });
})();`;
}

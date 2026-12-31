/**
 * Milky v1.3.0 event fanout hub.
 *
 * Subscribes to NTQQ kernel events via `ctx.native.hub` (ref-counted),
 * registers automatic unsubscribe disposers on `ctx.effect`, and delivers
 * mapped Milky v1.3.0 event envelopes to:
 * - Connected WebSocket subscribers (`/ws/plugins/bot-milky/event`)
 * - Optional HTTP Webhook endpoints with `AbortSignal` timeout & bounded retry
 *
 * Clean-room MIT implementation.
 */

import type { EffectDisposer, PluginContext, WsConnection } from "@y7nt/sdk";
import { ntqqEventToMilkyEvents } from "./mapper";
import type { MilkyEventEnvelope, MilkyPluginConfig } from "./types";

export interface MilkyEventDispatcherOptions {
  /** Override `fetch` implementation (for deterministic webhook tests). */
  fetchImpl?: typeof fetch;
  /** Default webhook timeout in ms (overridden by `ctx.config`). */
  webhookTimeoutMs?: number;
  /** Default webhook retry count after initial attempt (overridden by `ctx.config`). */
  webhookMaxRetries?: number;
  /** Default backoff base delay in ms (overridden by `ctx.config`). */
  webhookRetryDelayMs?: number;
  /** Explicit webhook URLs (merged with `ctx.config.get().webhookUrls`). */
  webhookUrls?: readonly string[];
}

export interface MilkyEventDispatcher {
  /** Registers a WebSocket subscriber and removes it on close/error. */
  addWsClient(conn: WsConnection): EffectDisposer;
  /** Fans out a Milky event envelope to all WS clients and configured webhooks. */
  emit(event: MilkyEventEnvelope): Promise<void>;
  /** Returns active WebSocket client count. */
  getWsClientCount(): number;
  /** Returns active kernel hub subscription count created by this dispatcher. */
  getSubscriptionCount(): number;
  /** Unsubscribes all kernel listeners and closes active WS connections. */
  dispose(): void;
}

const SUBSCRIBED_EVENTS: ReadonlyArray<{ service: string; event: string }> = [
  { service: "Msg", event: "onRecvMsg" },
  { service: "Msg", event: "onMsgInfoListUpdate" },
  { service: "Msg", event: "onRecvSysMsg" },
  { service: "Msg", event: "onGroupNudge" },
  { service: "Buddy", event: "onBuddyReqChange" },
  { service: "Group", event: "onGroupNotifiesUpdated" },
  { service: "Group", event: "onGroupMemberIncrease" },
  { service: "Group", event: "onGroupMemberDecrease" },
  { service: "Group", event: "onGroupNudge" },
];

const DEFAULT_WEBHOOK_MAX_CONCURRENCY = 8;
const DEFAULT_WEBHOOK_MAX_QUEUE = 128;
const DEFAULT_WEBHOOK_MAX_BACKOFF_MS = 30_000;
const DEDUP_TTL_MS = 5_000;
const DEDUP_MAX_ENTRIES = 1_024;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (typeof timer.unref === "function") timer.unref();
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function parseRetryAfterMs(headerVal: string | null, maxMs: number): number | undefined {
  if (!headerVal) return undefined;
  const trimmed = headerVal.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(maxMs, Math.round(seconds * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.min(maxMs, Math.max(0, dateMs - Date.now()));
  }
  return undefined;
}

function makeDedupKey(envelope: MilkyEventEnvelope): string | undefined {
  switch (envelope.event_type) {
    case "message_recall": {
      const d = envelope.data as {
        message_scene: string;
        peer_id: number;
        message_seq: number;
        message_id?: string;
      };
      return `recall:${d.message_scene}:${d.peer_id}:${d.message_seq}:${d.message_id ?? ""}`;
    }
    case "group_nudge": {
      const d = envelope.data as {
        group_id: number;
        sender_id: number;
        receiver_id: number;
      };
      return `nudge:${d.group_id}:${d.sender_id}:${d.receiver_id}:${envelope.time}`;
    }
    case "friend_request": {
      const d = envelope.data as { initiator_uid: string; initiator_id: number; comment: string };
      return `freq:${d.initiator_uid || d.initiator_id}:${d.comment}`;
    }
    default:
      return undefined;
  }
}

/**
 * Creates a Milky v1.3.0 event dispatcher bound to `ctx.native.hub`.
 */
export function createMilkyEventDispatcher(
  ctx: PluginContext<MilkyPluginConfig>,
  options?: MilkyEventDispatcherOptions,
): MilkyEventDispatcher {
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const wsClients = new Set<WsConnection>();
  const subDisposers: EffectDisposer[] = [];
  const activeControllers = new Set<AbortController>();
  const dedupCache = new Map<string, number>();
  const webhookQueue: Array<() => Promise<void>> = [];
  let activeWebhooks = 0;
  let disposed = false;

  const isDuplicate = (envelope: MilkyEventEnvelope): boolean => {
    const key = makeDedupKey(envelope);
    if (!key) return false;
    const now = Date.now();
    // Prune expired entries opportunistically when cache grows.
    if (dedupCache.size >= DEDUP_MAX_ENTRIES) {
      for (const [k, exp] of dedupCache) {
        if (exp <= now) dedupCache.delete(k);
      }
      if (dedupCache.size >= DEDUP_MAX_ENTRIES) {
        const oldest = dedupCache.keys().next().value;
        if (oldest !== undefined) dedupCache.delete(oldest);
      }
    }
    const existingExp = dedupCache.get(key);
    if (existingExp !== undefined && existingExp > now) {
      return true;
    }
    dedupCache.set(key, now + DEDUP_TTL_MS);
    return false;
  };

  const pumpWebhookQueue = (): void => {
    while (
      !disposed &&
      activeWebhooks < DEFAULT_WEBHOOK_MAX_CONCURRENCY &&
      webhookQueue.length > 0
    ) {
      const job = webhookQueue.shift()!;
      activeWebhooks += 1;
      void job().finally(() => {
        activeWebhooks -= 1;
        pumpWebhookQueue();
      });
    }
  };

  const enqueueWebhook = (job: () => Promise<void>): void => {
    if (disposed) return;
    if (webhookQueue.length >= DEFAULT_WEBHOOK_MAX_QUEUE) {
      webhookQueue.shift();
      ctx.logger.warn("Milky webhook queue full; dropping oldest pending delivery");
    }
    webhookQueue.push(job);
    pumpWebhookQueue();
  };

  const getWebhookTargets = (): string[] => {
    const cfg = ctx.config.get();
    const urls = new Set<string>([
      ...(options?.webhookUrls ?? []),
      ...(Array.isArray(cfg.webhookUrls) ? cfg.webhookUrls : []),
    ]);
    return [...urls];
  };

  const deliverWebhook = async (
    url: string,
    payload: string,
  ): Promise<void> => {
    if (typeof fetchFn !== "function") return;
    const cfg = ctx.config.get();
    const timeoutMs =
      cfg.webhookTimeoutMs ?? options?.webhookTimeoutMs ?? 5000;
    const maxRetries = Math.max(
      0,
      cfg.webhookMaxRetries ?? options?.webhookMaxRetries ?? 2,
    );
    const retryDelayMs =
      cfg.webhookRetryDelayMs ?? options?.webhookRetryDelayMs ?? 100;

    let lastError: unknown;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (disposed) return;
      const controller = new AbortController();
      activeControllers.add(controller);
      const timeoutTimer = setTimeout(() => {
        controller.abort(new Error(`Webhook timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      if (typeof timeoutTimer.unref === "function") timeoutTimer.unref();

      let retryAfterMs: number | undefined;
      try {
        const resp = await fetchFn(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-milky-version": "1.3.0",
          },
          body: payload,
          signal: controller.signal,
        });
        if (resp.ok) {
          return;
        }
        retryAfterMs = parseRetryAfterMs(
          resp.headers?.get?.("retry-after") ?? null,
          DEFAULT_WEBHOOK_MAX_BACKOFF_MS,
        );
        // Cancel unread response body to free underlying HTTP connection.
        try {
          await resp.body?.cancel?.();
        } catch {
          // Ignore body cancel failure
        }
        lastError = new Error(`Webhook responded with HTTP ${resp.status}`);
        // Do not retry 4xx client errors (except 429)
        if (resp.status >= 400 && resp.status < 500 && resp.status !== 429) {
          break;
        }
      } catch (err) {
        lastError = err;
        if (disposed) return;
      } finally {
        clearTimeout(timeoutTimer);
        activeControllers.delete(controller);
      }

      if (attempt < maxRetries && !disposed) {
        const expDelay = Math.min(
          DEFAULT_WEBHOOK_MAX_BACKOFF_MS,
          retryDelayMs * 2 ** Math.min(attempt, 10),
        );
        const jittered = Math.min(
          DEFAULT_WEBHOOK_MAX_BACKOFF_MS,
          Math.round(expDelay * (0.85 + Math.random() * 0.3)),
        );
        const waitMs = retryAfterMs ?? jittered;
        await sleep(waitMs);
      }
    }

    ctx.logger.warn(`Milky webhook delivery failed for ${url}`, {
      error: lastError instanceof Error ? lastError.message : String(lastError),
    });
  };

  const emit = async (event: MilkyEventEnvelope): Promise<void> => {
    if (disposed) return;
    if (isDuplicate(event)) return;
    const payload = JSON.stringify(event);

    for (const client of [...wsClients]) {
      try {
        client.send(payload);
      } catch (err) {
        wsClients.delete(client);
        ctx.logger.warn("Dropped failing Milky WS client", {
          id: client.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const targets = getWebhookTargets();
    if (targets.length > 0) {
      for (const url of targets) {
        enqueueWebhook(() => deliverWebhook(url, payload));
      }
    }
  };

  // Subscribe to kernel multicast hub events
  for (const { service, event } of SUBSCRIBED_EVENTS) {
    const off = ctx.native.hub.subscribe(
      service,
      event,
      (args) => {
        const rawUin = ctx.native.currentAccount?.uin;
        const parsedSelfId = Number(rawUin);
        const selfId =
          Number.isFinite(parsedSelfId) && parsedSelfId > 0 ? parsedSelfId : 0;
        if (selfId === 0 && !rawUin) {
          ctx.logger.warn("Milky event received while currentAccount is unset; self_id=0", {
            service,
            event,
          });
        }
        const mapped = ntqqEventToMilkyEvents(service, event, args, selfId);
        for (const envelope of mapped) {
          void emit(envelope).catch((err) => {
            ctx.logger.warn("Milky event fanout failed", {
              event_type: envelope.event_type,
              error: err instanceof Error ? err.message : String(err),
            });
          });
        }
      },
      { pluginId: ctx.manifest.id },
    );
    subDisposers.push(off);
  }

  const dispatcher: MilkyEventDispatcher = {
    addWsClient(conn) {
      wsClients.add(conn);
      const offClose = conn.onClose(() => {
        wsClients.delete(conn);
      });
      const offErr = conn.onError(() => {
        wsClients.delete(conn);
      });
      return () => {
        wsClients.delete(conn);
        void offClose();
        void offErr();
      };
    },
    emit,
    getWsClientCount: () => wsClients.size,
    getSubscriptionCount: () => subDisposers.length,
    dispose() {
      if (disposed) return;
      disposed = true;
      while (subDisposers.length > 0) {
        const off = subDisposers.pop();
        if (off) void off();
      }
      webhookQueue.length = 0;
      for (const controller of [...activeControllers]) {
        try {
          controller.abort(new Error("Milky dispatcher disposed"));
        } catch {
          // Ignore abort errors
        }
      }
      activeControllers.clear();
      dedupCache.clear();
      for (const client of [...wsClients]) {
        try {
          client.close(1001, "Plugin unloaded");
        } catch {
          // Ignore close errors during teardown
        }
      }
      wsClients.clear();
    },
  };

  ctx.effect(() => {
    dispatcher.dispose();
  });

  return dispatcher;
}

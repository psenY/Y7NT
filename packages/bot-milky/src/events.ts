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

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (typeof timer.unref === "function") timer.unref();
  });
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
  let disposed = false;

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
      try {
        const signal = AbortSignal.timeout(timeoutMs);
        const resp = await fetchFn(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-milky-version": "1.3.0",
          },
          body: payload,
          signal,
        });
        if (resp.ok) {
          return;
        }
        lastError = new Error(`Webhook responded with HTTP ${resp.status}`);
        // Do not retry 4xx client errors (except 429)
        if (resp.status >= 400 && resp.status < 500 && resp.status !== 429) {
          break;
        }
      } catch (err) {
        lastError = err;
      }

      if (attempt < maxRetries) {
        await sleep(retryDelayMs * (attempt + 1));
      }
    }

    ctx.logger.warn(`Milky webhook delivery failed for ${url}`, {
      error: lastError instanceof Error ? lastError.message : String(lastError),
    });
  };

  const emit = async (event: MilkyEventEnvelope): Promise<void> => {
    if (disposed) return;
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
      await Promise.allSettled(targets.map((url) => deliverWebhook(url, payload)));
    }
  };

  // Subscribe to kernel multicast hub events
  for (const { service, event } of SUBSCRIBED_EVENTS) {
    const off = ctx.native.hub.subscribe(
      service,
      event,
      (args) => {
        const parsedSelfId = Number(ctx.native.currentAccount?.uin);
        const selfId =
          Number.isFinite(parsedSelfId) && parsedSelfId > 0 ? parsedSelfId : 0;
        const mapped = ntqqEventToMilkyEvents(service, event, args, selfId);
        for (const envelope of mapped) {
          void emit(envelope);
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

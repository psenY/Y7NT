/**
 * Milky v1.3.0 event fanout hub.
 *
 * Subscribes to NTQQ kernel events via `ctx.native.hub` (ref-counted),
 * registers automatic unsubscribe disposers on `ctx.effect`, and delivers
 * mapped Milky v1.3.0 event envelopes to:
 * - Connected WebSocket subscribers (`/ws/plugins/bot-milky/event`)
 * - Connected SSE subscribers (`/api/plugins/bot-milky/event`)
 * - Optional HTTP Webhook endpoints with `AbortSignal` timeout & bounded retry
 *
 * Clean-room MIT implementation.
 */

import type { EffectDisposer, PluginContext, WsConnection } from "@y7nt/sdk";
import { ntqqEventToMilkyEvents } from "./mapper";
import type { MilkyEventEnvelope, MilkyPluginConfig } from "./types";

/** Minimal structural contract for an SSE subscriber (supports HostRouter SseConnection & raw streams). */
export interface MilkySseClient {
  readonly id: string;
  /** Sends a Milky event envelope formatted as SSE. */
  sendEvent(event: MilkyEventEnvelope, payloadJson: string): boolean | void;
  /** Sends an SSE keepalive comment (`: ping\n\n`). */
  sendPing?(): boolean | void;
  /** Closes/ends the SSE stream. */
  close(): void;
  /** Registers a close/disconnect listener. */
  onClose?(handler: () => void): EffectDisposer | void;
  /** Registers a stream error listener. */
  onError?(handler: (err: Error) => void): EffectDisposer | void;
  /** Queued bytes waiting to flush (`res.writableLength` or `conn.bufferedAmount`). */
  readonly writableLength?: number;
  /** True once the underlying stream has ended or been destroyed. */
  readonly closed?: boolean;
}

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
  /** SSE keepalive comment interval in ms (`0` disables; default: 15000). */
  ssePingIntervalMs?: number;
  /** Max buffered bytes allowed for an SSE client before dropping (default: 1 MiB). */
  sseMaxBufferedBytes?: number;
  /** Optional WS ping interval in ms when transport supports `ping()` (`0` disables; default: 30000). */
  wsPingIntervalMs?: number;
  /** Max buffered bytes allowed for a WS client before dropping (default: 4 MiB). */
  wsMaxBufferedBytes?: number;
}

export interface MilkyEventDispatcher {
  /** Registers a WebSocket subscriber and removes it on close/error. */
  addWsClient(conn: WsConnection): EffectDisposer;
  /** Registers an SSE subscriber with keepalive ping & backpressure guard. */
  addSseClient(client: MilkySseClient): EffectDisposer;
  /** Fans out a Milky event envelope to all WS/SSE clients and configured webhooks. */
  emit(event: MilkyEventEnvelope): Promise<void>;
  /** Returns active WebSocket client count. */
  getWsClientCount(): number;
  /** Returns active SSE client count. */
  getSseClientCount(): number;
  /** Returns active kernel hub subscription count created by this dispatcher. */
  getSubscriptionCount(): number;
  /** Unsubscribes all kernel listeners and closes active WS/SSE connections. */
  dispose(): void;
}

const SUBSCRIBED_EVENTS: ReadonlyArray<{ service: string; event: string }> = [
  { service: "Msg", event: "onRecvMsg" },
  { service: "Msg", event: "onMsgInfoListUpdate" },
  { service: "Msg", event: "onRecvSysMsg" },
  { service: "Msg", event: "onGroupNudge" },
  { service: "Msg", event: "onKickedOffLine" },
  { service: "Msg", event: "onBotOffline" },
  { service: "Session", event: "onKickedOffLine" },
  { service: "Session", event: "onBotOffline" },
  { service: "Login", event: "onKickedOffLine" },
  { service: "Buddy", event: "onBuddyReqChange" },
  { service: "Group", event: "onGroupNotifiesUpdated" },
  { service: "Group", event: "onGroupMemberIncrease" },
  { service: "Group", event: "onGroupMemberDecrease" },
  { service: "Group", event: "onGroupNudge" },
  { service: "Group", event: "onGroupAdminChange" },
  { service: "Group", event: "onGroupMute" },
  { service: "Group", event: "onMemberShutUp" },
  { service: "Group", event: "onShutUp" },
  { service: "Group", event: "onGroupWholeMute" },
  { service: "Group", event: "onGroupAllShutUp" },
  { service: "Group", event: "onGroupShutUp" },
  { service: "Group", event: "onGroupNameChange" },
  { service: "Group", event: "onGroupDetailInfoChange" },
];

const DEFAULT_WEBHOOK_MAX_CONCURRENCY = 8;
const DEFAULT_WEBHOOK_MAX_QUEUE = 128;
const DEFAULT_WEBHOOK_MAX_BACKOFF_MS = 30_000;
const DEFAULT_SSE_PING_INTERVAL_MS = 15_000;
const DEFAULT_SSE_MAX_BUFFERED_BYTES = 1024 * 1024; // 1 MiB
const DEFAULT_WS_PING_INTERVAL_MS = 30_000;
const DEFAULT_WS_MAX_BUFFERED_BYTES = 4 * 1024 * 1024; // 4 MiB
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
    case "bot_offline": {
      const d = envelope.data as { reason: string };
      return `offline:${d.reason}:${envelope.time}`;
    }
    case "group_admin_change": {
      const d = envelope.data as { group_id: number; user_id: number; is_set: boolean };
      return `gadmin:${d.group_id}:${d.user_id}:${d.is_set}:${envelope.time}`;
    }
    case "group_mute": {
      const d = envelope.data as { group_id: number; user_id: number; duration: number };
      return `gmute:${d.group_id}:${d.user_id}:${d.duration}:${envelope.time}`;
    }
    case "group_whole_mute": {
      const d = envelope.data as { group_id: number; is_mute: boolean };
      return `gwmute:${d.group_id}:${d.is_mute}:${envelope.time}`;
    }
    case "group_name_change": {
      const d = envelope.data as { group_id: number; new_group_name: string };
      return `gname:${d.group_id}:${d.new_group_name}:${envelope.time}`;
    }
    default:
      return undefined;
  }
}

/**
 * Formats a Milky event envelope according to the standard SSE wire format.
 */
export function formatMilkySseEvent(eventType: string, payloadJson: string): string {
  return `event: ${eventType}\ndata: ${payloadJson}\n\n`;
}

/**
 * Creates a Milky v1.3.0 event dispatcher bound to `ctx.native.hub`.
 */
export function createMilkyEventDispatcher(
  ctx: PluginContext<MilkyPluginConfig>,
  options?: MilkyEventDispatcherOptions,
): MilkyEventDispatcher {
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const wsClients = new Map<WsConnection, () => void>();
  const sseClients = new Map<MilkySseClient, () => void>();
  const subDisposers: EffectDisposer[] = [];
  const activeControllers = new Set<AbortController>();
  const dedupCache = new Map<string, number>();
  const webhookQueue: Array<() => Promise<void>> = [];
  let ssePingTimer: ReturnType<typeof setInterval> | undefined;
  let activeWebhooks = 0;
  let disposed = false;

  const getSsePingIntervalMs = (): number => {
    const cfg = ctx.config.get();
    const raw = cfg.ssePingIntervalMs ?? options?.ssePingIntervalMs ?? DEFAULT_SSE_PING_INTERVAL_MS;
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  };

  const getSseMaxBufferedBytes = (): number => {
    const cfg = ctx.config.get();
    const raw =
      cfg.sseMaxBufferedBytes ?? options?.sseMaxBufferedBytes ?? DEFAULT_SSE_MAX_BUFFERED_BYTES;
    return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_SSE_MAX_BUFFERED_BYTES;
  };

  const getWsPingIntervalMs = (): number => {
    const cfg = ctx.config.get();
    const raw = cfg.wsPingIntervalMs ?? options?.wsPingIntervalMs ?? DEFAULT_WS_PING_INTERVAL_MS;
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  };

  const getWsMaxBufferedBytes = (): number => {
    const cfg = ctx.config.get();
    const raw =
      cfg.wsMaxBufferedBytes ?? options?.wsMaxBufferedBytes ?? DEFAULT_WS_MAX_BUFFERED_BYTES;
    return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_WS_MAX_BUFFERED_BYTES;
  };

  const dropWsClient = (client: WsConnection, closeCode?: number, reason?: string): void => {
    const cleanup = wsClients.get(client);
    if (cleanup) {
      wsClients.delete(client);
      cleanup();
    }
    if (closeCode !== undefined) {
      try {
        client.close(closeCode, reason ?? "");
      } catch {
        // Ignore close errors
      }
    }
  };

  const stopSsePingTimerIfIdle = (): void => {
    if (sseClients.size === 0 && ssePingTimer !== undefined) {
      clearInterval(ssePingTimer);
      ssePingTimer = undefined;
    }
  };

  const dropSseClient = (client: MilkySseClient, shouldClose = false): void => {
    const cleanup = sseClients.get(client);
    if (cleanup) {
      sseClients.delete(client);
      cleanup();
    }
    stopSsePingTimerIfIdle();
    if (shouldClose) {
      try {
        client.close();
      } catch {
        // Ignore close errors
      }
    }
  };

  const ensureSsePingTimer = (): void => {
    if (disposed || ssePingTimer !== undefined || sseClients.size === 0) return;
    const intervalMs = getSsePingIntervalMs();
    if (intervalMs <= 0) return;
    ssePingTimer = setInterval(() => {
      if (disposed || sseClients.size === 0) {
        stopSsePingTimerIfIdle();
        return;
      }
      const maxBuffered = getSseMaxBufferedBytes();
      for (const client of [...sseClients.keys()]) {
        if (client.closed) {
          dropSseClient(client, false);
          continue;
        }
        if (
          typeof client.writableLength === "number" &&
          client.writableLength > maxBuffered
        ) {
          ctx.logger.warn("Dropped slow Milky SSE client during keepalive", {
            id: client.id,
            writableLength: client.writableLength,
            maxBuffered,
          });
          dropSseClient(client, true);
          continue;
        }
        try {
          client.sendPing?.();
        } catch (err) {
          ctx.logger.warn("Dropped failing Milky SSE client during keepalive", {
            id: client.id,
            error: err instanceof Error ? err.message : String(err),
          });
          dropSseClient(client, true);
        }
      }
    }, intervalMs);
    if (typeof ssePingTimer.unref === "function") ssePingTimer.unref();
  };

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

    const wsMaxBuffered = getWsMaxBufferedBytes();
    for (const client of [...wsClients.keys()]) {
      if (client.readyState !== undefined && client.readyState >= 2) {
        dropWsClient(client);
        continue;
      }
      if (client.readyState === 0) {
        continue;
      }
      if (
        typeof client.bufferedAmount === "number" &&
        client.bufferedAmount > wsMaxBuffered
      ) {
        ctx.logger.warn("Dropped slow Milky WS client due to backpressure", {
          id: client.id,
          bufferedAmount: client.bufferedAmount,
          maxBuffered: wsMaxBuffered,
        });
        dropWsClient(client, 1008, "Slow consumer");
        continue;
      }
      try {
        client.send(payload);
      } catch (err) {
        ctx.logger.warn("Dropped failing Milky WS client", {
          id: client.id,
          error: err instanceof Error ? err.message : String(err),
        });
        dropWsClient(client);
      }
    }

    const sseMaxBuffered = getSseMaxBufferedBytes();
    for (const client of [...sseClients.keys()]) {
      if (client.closed) {
        dropSseClient(client, false);
        continue;
      }
      if (
        typeof client.writableLength === "number" &&
        client.writableLength > sseMaxBuffered
      ) {
        ctx.logger.warn("Dropped slow Milky SSE client due to backpressure", {
          id: client.id,
          writableLength: client.writableLength,
          maxBuffered: sseMaxBuffered,
        });
        dropSseClient(client, true);
        continue;
      }
      try {
        client.sendEvent(event, payload);
      } catch (err) {
        ctx.logger.warn("Dropped failing Milky SSE client", {
          id: client.id,
          error: err instanceof Error ? err.message : String(err),
        });
        dropSseClient(client, true);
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
      if (disposed) {
        try {
          conn.close(1001, "Plugin unloaded");
        } catch {
          // Ignore close error
        }
        return () => {};
      }

      let alive = true;
      let pingTimer: ReturnType<typeof setInterval> | undefined;
      let offPong: EffectDisposer | undefined;
      const supportsPing = typeof conn.ping === "function";
      const supportsOnPong = typeof conn.onPong === "function";
      const pingIntervalMs = getWsPingIntervalMs();

      const cleanup = (): void => {
        if (pingTimer !== undefined) {
          clearInterval(pingTimer);
          pingTimer = undefined;
        }
        if (offPong) {
          void offPong();
          offPong = undefined;
        }
        void offClose();
        void offErr();
      };

      const offClose = conn.onClose(() => {
        dropWsClient(conn);
      });
      const offErr = conn.onError(() => {
        dropWsClient(conn);
      });

      if (supportsPing && pingIntervalMs > 0) {
        if (supportsOnPong) {
          offPong = conn.onPong!(() => {
            alive = true;
          });
        }
        pingTimer = setInterval(() => {
          if (disposed || !wsClients.has(conn)) {
            if (pingTimer !== undefined) {
              clearInterval(pingTimer);
              pingTimer = undefined;
            }
            return;
          }
          if (conn.readyState !== undefined && conn.readyState >= 2) {
            dropWsClient(conn);
            return;
          }
          if (supportsOnPong && !alive) {
            ctx.logger.warn("Dropped Milky WS client after pong timeout", { id: conn.id });
            dropWsClient(conn, 1001, "Pong timeout");
            return;
          }
          alive = false;
          try {
            conn.ping!();
          } catch (err) {
            ctx.logger.warn("Dropped failing Milky WS client during ping", {
              id: conn.id,
              error: err instanceof Error ? err.message : String(err),
            });
            dropWsClient(conn, 1001, "Ping failed");
          }
        }, pingIntervalMs);
        if (typeof pingTimer.unref === "function") pingTimer.unref();
      }

      wsClients.set(conn, cleanup);
      return () => {
        dropWsClient(conn);
      };
    },
    addSseClient(client) {
      if (disposed || client.closed) {
        try {
          client.close();
        } catch {
          // Ignore close error
        }
        return () => {};
      }

      let offClose: EffectDisposer | void;
      let offErr: EffectDisposer | void;
      const cleanup = (): void => {
        if (typeof offClose === "function") void offClose();
        if (typeof offErr === "function") void offErr();
        offClose = undefined;
        offErr = undefined;
      };

      sseClients.set(client, cleanup);
      offClose = client.onClose?.(() => {
        dropSseClient(client, false);
      });
      offErr = client.onError?.(() => {
        dropSseClient(client, true);
      });
      ensureSsePingTimer();

      return () => {
        dropSseClient(client, false);
      };
    },
    emit,
    getWsClientCount: () => wsClients.size,
    getSseClientCount: () => sseClients.size,
    getSubscriptionCount: () => subDisposers.length,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (ssePingTimer !== undefined) {
        clearInterval(ssePingTimer);
        ssePingTimer = undefined;
      }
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
      for (const [client, cleanup] of [...wsClients]) {
        cleanup();
        try {
          client.close(1001, "Plugin unloaded");
        } catch {
          // Ignore close errors during teardown
        }
      }
      wsClients.clear();
      for (const [client, cleanup] of [...sseClients]) {
        cleanup();
        try {
          client.close();
        } catch {
          // Ignore close errors during teardown
        }
      }
      sseClients.clear();
    },
  };

  ctx.effect(() => {
    dispatcher.dispose();
  });

  return dispatcher;
}

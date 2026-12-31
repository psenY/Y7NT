/**
 * echo-bot-milky — Pure Node 22+ Milky v1.3.0 Echo Bot
 *
 * Connects to Y7NT's `@y7nt/bot-milky` HTTP action endpoint
 * (`/api/plugins/bot-milky/api/:action`) and receives events over either:
 * - WebSocket (`/ws/plugins/bot-milky/event`, default)
 * - SSE (`/api/plugins/bot-milky/event`, `Y7NT_TRANSPORT=sse`)
 *
 * Environment variables (no hardcoded tokens or UINs):
 * - `Y7NT_URL`:       Base loopback URL of the Y7NT host (e.g. `http://127.0.0.1:5140`)
 * - `Y7NT_TOKEN`:     Bearer token from your local Y7NT runtime
 * - `Y7NT_TRANSPORT`: `"ws"` (default) or `"sse"`
 * - `Y7NT_PREFIX`:    Echo reply prefix (default: `"[echo] "`)
 *
 * Requires the Y7NT host to run with `securityProfile: "bot"` and Milky enabled.
 * Clean-room MIT example. Zero external runtime dependencies.
 */

import { pathToFileURL } from "node:url";

export const MILKY_API_PREFIX = "/api/plugins/bot-milky/api";
export const MILKY_WS_EVENT_PATH = "/ws/plugins/bot-milky/event";
export const MILKY_SSE_EVENT_PATH = "/api/plugins/bot-milky/event";

/**
 * Normalizes and validates bot runtime configuration from environment variables.
 *
 * @param {Readonly<Record<string, string | undefined>>} [env]
 */
export function buildMilkyConfig(env = process.env) {
  const rawUrl = (env.Y7NT_URL ?? "http://127.0.0.1:5140").trim();
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid Y7NT_URL: "${rawUrl}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Y7NT_URL must use http:// or https:// (got "${parsed.protocol}")`);
  }

  const baseUrl = rawUrl.replace(/\/+$/, "");
  const transport = (env.Y7NT_TRANSPORT ?? "ws").trim().toLowerCase();
  if (transport !== "ws" && transport !== "sse") {
    throw new Error(`Y7NT_TRANSPORT must be "ws" or "sse" (got "${transport}")`);
  }

  return Object.freeze({
    baseUrl,
    token: (env.Y7NT_TOKEN ?? "").trim(),
    transport,
    prefix: env.Y7NT_PREFIX ?? "[echo] ",
    requestTimeoutMs: 10_000,
    backoffBaseMs: 500,
    backoffMaxMs: 30_000,
  });
}

/**
 * Builds the HTTP URL for a Milky v1.3.0 action call.
 *
 * @param {string} baseUrl
 * @param {string} action
 */
export function buildActionUrl(baseUrl, action) {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  const cleanAction = action.trim();
  if (!/^[a-z0-9_]+$/i.test(cleanAction)) {
    throw new Error(`Invalid Milky action name: "${action}"`);
  }
  return `${normalizedBase}${MILKY_API_PREFIX}/${encodeURIComponent(cleanAction)}`;
}

/**
 * Builds the WebSocket or SSE event stream URL for `@y7nt/bot-milky`.
 *
 * @param {string} baseUrl
 * @param {"ws" | "sse"} [transport]
 */
export function buildEventStreamUrl(baseUrl, transport = "ws") {
  const parsed = new URL(baseUrl);
  if (transport === "sse") {
    parsed.pathname = `${parsed.pathname.replace(/\/+$/, "")}${MILKY_SSE_EVENT_PATH}`;
    parsed.search = "";
    return parsed.toString();
  }
  parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  parsed.pathname = `${parsed.pathname.replace(/\/+$/, "")}${MILKY_WS_EVENT_PATH}`;
  parsed.search = "";
  return parsed.toString();
}

/**
 * Builds request headers without ever embedding a fallback/hardcoded token.
 *
 * @param {string | undefined} token
 * @param {Record<string, string>} [extra]
 */
export function buildAuthHeaders(token, extra = {}) {
  /** @type {Record<string, string>} */
  const headers = { ...extra };
  const trimmed = typeof token === "string" ? token.trim() : "";
  if (trimmed.length > 0) {
    headers.authorization = `Bearer ${trimmed}`;
  }
  return headers;
}

/**
 * Computes capped exponential reconnect backoff delay in milliseconds.
 *
 * @param {number} attempt Zero-based consecutive failure count.
 * @param {{ baseMs?: number; maxMs?: number; jitterRatio?: number; randomFn?: () => number }} [opts]
 */
export function computeBackoffMs(attempt, opts = {}) {
  const baseMs = opts.baseMs ?? 500;
  const maxMs = opts.maxMs ?? 30_000;
  const jitterRatio = opts.jitterRatio ?? 0.2;
  const randomFn = opts.randomFn ?? Math.random;
  const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt));
  const jitter = exp * jitterRatio * randomFn();
  return Math.min(maxMs, Math.round(exp + jitter));
}

/**
 * Parses complete Server-Sent Events frames from a streaming text buffer.
 * Comment lines (e.g. `: ping`) are ignored cleanly.
 *
 * @param {string} buffer
 * @returns {{ events: Array<{ event: string; data: string }>; rest: string }}
 */
export function parseSseChunk(buffer) {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const parts = normalized.split("\n\n");
  const rest = parts.pop() ?? "";
  /** @type {Array<{ event: string; data: string }>} */
  const events = [];

  for (const block of parts) {
    if (!block.trim()) continue;
    let eventName = "message";
    /** @type {string[]} */
    const dataLines = [];
    for (const line of block.split("\n")) {
      if (line.startsWith(":")) continue; // keepalive comment
      if (line.startsWith("event:")) {
        eventName = line.slice("event:".length).trim() || "message";
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice("data:".length).trimStart());
      }
    }
    if (dataLines.length > 0) {
      events.push({ event: eventName, data: dataLines.join("\n") });
    }
  }

  return { events, rest };
}

/**
 * Extracts concatenated plain text from Milky v1.3.0 message segments.
 *
 * @param {unknown} segments
 */
export function extractPlainText(segments) {
  if (!Array.isArray(segments)) return "";
  const parts = [];
  for (const seg of segments) {
    if (
      seg &&
      typeof seg === "object" &&
      seg.type === "text" &&
      seg.data &&
      typeof seg.data.text === "string"
    ) {
      parts.push(seg.data.text);
    }
  }
  return parts.join("").trim();
}

/**
 * Builds the Milky echo action payload for an incoming `message_receive` envelope.
 * Returns `null` for non-message events, self-authored messages, or empty text.
 *
 * @param {Record<string, unknown>} envelope
 * @param {{ prefix?: string }} [options]
 */
export function buildEchoRequest(envelope, options = {}) {
  if (!envelope || envelope.event_type !== "message_receive") return null;
  const data = /** @type {Record<string, unknown> | undefined} */ (envelope.data);
  if (!data || typeof data !== "object") return null;

  const selfId = Number(envelope.self_id ?? 0);
  const senderId = Number(data.sender_id ?? 0);
  const peerId = Number(data.peer_id ?? 0);
  if (!Number.isFinite(peerId) || peerId <= 0) return null;
  if (selfId > 0 && senderId === selfId) return null; // Avoid self-echo loops.

  const text = extractPlainText(data.segments);
  if (!text) return null;

  const prefix = options.prefix ?? "[echo] ";
  const replySegments = [{ type: "text", data: { text: `${prefix}${text}` } }];

  if (data.message_scene === "group") {
    return {
      action: "send_group_message",
      params: { group_id: peerId, message: replySegments },
    };
  }
  if (data.message_scene === "friend") {
    return {
      action: "send_private_message",
      params: { user_id: peerId, message: replySegments },
    };
  }
  return null;
}

/**
 * Invokes a Milky v1.3.0 HTTP action via Node 22 `fetch`.
 *
 * @param {ReturnType<typeof buildMilkyConfig>} config
 * @param {string} action
 * @param {Record<string, unknown>} [params]
 * @param {{ fetchImpl?: typeof fetch; signal?: AbortSignal }} [options]
 */
export async function callMilkyAction(config, action, params = {}, options = {}) {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const url = buildActionUrl(config.baseUrl, action);
  const timeoutSignal = AbortSignal.timeout(config.requestTimeoutMs);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;

  const res = await fetchFn(url, {
    method: "POST",
    headers: buildAuthHeaders(config.token, {
      "content-type": "application/json",
    }),
    body: JSON.stringify(params),
    signal,
  });

  if (!res.ok) {
    await res.body?.cancel?.();
    throw new Error(`Milky action "${action}" failed with HTTP ${res.status}`);
  }

  const envelope = await res.json();
  if (envelope?.status !== "ok") {
    throw new Error(
      `Milky action "${action}" returned retcode ${envelope?.retcode}: ${envelope?.message ?? "unknown error"}`,
    );
  }
  return envelope.data;
}

function sleep(ms, signal) {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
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

/**
 * Creates a managed echo bot controller supporting WebSocket and SSE streams,
 * exponential reconnect backoff, and deterministic shutdown.
 *
 * @param {ReturnType<typeof buildMilkyConfig>} config
 * @param {{
 *   fetchImpl?: typeof fetch;
 *   WebSocketImpl?: typeof WebSocket;
 *   logger?: Pick<Console, "info" | "warn" | "error">;
 * }} [deps]
 */
export function createEchoBot(config, deps = {}) {
  const fetchFn = deps.fetchImpl ?? globalThis.fetch;
  const WebSocketCtor = deps.WebSocketImpl ?? globalThis.WebSocket;
  const log = deps.logger ?? console;
  const controller = new AbortController();
  /** @type {{ close(): void } | undefined} */
  let activeWs;
  let stopped = false;

  async function handleEvent(rawJson) {
    let envelope;
    try {
      envelope = JSON.parse(rawJson);
    } catch {
      log.warn("[echo-bot] Ignoring malformed JSON event frame");
      return;
    }
    const req = buildEchoRequest(envelope, { prefix: config.prefix });
    if (!req) return;
    try {
      await callMilkyAction(config, req.action, req.params, {
        fetchImpl: fetchFn,
        signal: controller.signal,
      });
    } catch (err) {
      if (!controller.signal.aborted) {
        log.error(`[echo-bot] Failed to send echo: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  function connectWsOnce(url) {
    return new Promise((resolve) => {
      if (typeof WebSocketCtor !== "function") {
        throw new Error("Node 22+ global WebSocket is unavailable; try Y7NT_TRANSPORT=sse");
      }
      // Note: Node 22 undici WebSocket supports `{ headers }` as the 2nd argument.
      const ws = new WebSocketCtor(url, {
        headers: buildAuthHeaders(config.token),
      });
      activeWs = ws;
      let opened = false;
      let settled = false;

      const finish = () => {
        if (settled) return;
        settled = true;
        if (activeWs === ws) activeWs = undefined;
        resolve({ opened });
      };

      ws.addEventListener("open", () => {
        opened = true;
        log.info(`[echo-bot] Connected (WS) to ${url}`);
      });

      ws.addEventListener("message", (event) => {
        if (typeof event.data === "string") {
          void handleEvent(event.data);
        }
      });

      ws.addEventListener("error", () => {
        finish();
      });

      ws.addEventListener("close", () => {
        finish();
      });
    });
  }

  async function connectSseOnce(url) {
    const res = await fetchFn(url, {
      method: "GET",
      headers: buildAuthHeaders(config.token, {
        accept: "text/event-stream",
      }),
      signal: controller.signal,
    });
    if (!res.ok || !res.body) {
      await res.body?.cancel?.();
      throw new Error(`SSE stream failed with HTTP ${res.status}`);
    }
    log.info(`[echo-bot] Connected (SSE) to ${url}`);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (!controller.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parsed = parseSseChunk(buffer);
        buffer = parsed.rest;
        for (const frame of parsed.events) {
          await handleEvent(frame.data);
        }
      }
    } finally {
      reader.releaseLock();
    }
    return { opened: true };
  }

  async function start() {
    if (!config.token) {
      log.warn("[echo-bot] Y7NT_TOKEN is empty; authenticated Y7NT routes will reject requests.");
    }
    const url = buildEventStreamUrl(config.baseUrl, config.transport);
    let attempt = 0;

    while (!stopped && !controller.signal.aborted) {
      let opened = false;
      try {
        const outcome =
          config.transport === "sse"
            ? await connectSseOnce(url)
            : await connectWsOnce(url);
        opened = outcome.opened;
      } catch (err) {
        if (!controller.signal.aborted) {
          log.warn(`[echo-bot] Stream error: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      if (stopped || controller.signal.aborted) break;
      attempt = opened ? 0 : attempt + 1;
      const delayMs = computeBackoffMs(attempt, {
        baseMs: config.backoffBaseMs,
        maxMs: config.backoffMaxMs,
      });
      log.info(`[echo-bot] Reconnecting in ${delayMs}ms (attempt ${attempt + 1})...`);
      await sleep(delayMs, controller.signal);
    }
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    controller.abort();
    try {
      activeWs?.close();
    } catch {
      // Ignore close errors during shutdown.
    }
    activeWs = undefined;
  }

  return { start, stop };
}

async function main() {
  const config = buildMilkyConfig(process.env);
  const bot = createEchoBot(config);

  const onSignal = (sig) => {
    console.info(`\n[echo-bot] Received ${sig}, shutting down cleanly...`);
    bot.stop();
  };

  process.once("SIGINT", () => onSignal("SIGINT"));
  process.once("SIGTERM", () => onSignal("SIGTERM"));

  await bot.start();
}

const isEntrypoint =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  main().catch((err) => {
    console.error(`[echo-bot] Fatal: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}

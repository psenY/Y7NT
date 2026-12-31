/**
 * @y7nt/bot-milky
 *
 * Reference Milky v1.3.0 Bot plugin for Y7NT.
 * Mounts authenticated HTTP action routes at `/api/plugins/bot-milky/api/:action`,
 * authenticated WebSocket event streaming at `/ws/plugins/bot-milky/event`,
 * and authenticated SSE event streaming at `/api/plugins/bot-milky/event`.
 *
 * Clean-room MIT implementation.
 */

import type {
  EffectDisposer,
  PluginContext,
  PluginLifecycleHooks,
  RouteOptions,
  RouterRequest,
  RouterResponse,
} from "@y7nt/sdk";
import { createMilkyActionRegistry, type MilkyActionRegistry } from "./actions";
import {
  createMilkyEventDispatcher,
  formatMilkySseEvent,
  type MilkyEventDispatcher,
  type MilkyEventDispatcherOptions,
  type MilkySseClient,
} from "./events";
import {
  MILKY_PROTOCOL_VERSION,
  MilkyError,
  type MilkyApiResponse,
  type MilkyPluginConfig,
} from "./types";

export * from "./types";
export * from "./mapper";
export * from "./actions";
export * from "./events";

export interface MilkyPluginInstance {
  readonly actions: MilkyActionRegistry;
  readonly events: MilkyEventDispatcher;
  dispose(): void;
}

/** Structural contract matching HostRouter's optional `SseConnection`. */
interface HostSseConnectionLike {
  readonly id: string;
  readonly path?: string;
  readonly authenticated?: boolean;
  readonly closed?: boolean;
  readonly bufferedAmount?: number;
  send(event: string, data: unknown, id?: string): boolean;
  comment?(text?: string): boolean;
  close(): void;
  onClose(handler: () => void): EffectDisposer;
}

interface RouterWithOptionalSse {
  sse?(
    path: string,
    handler: (conn: HostSseConnectionLike) => void | Promise<void>,
    options?: RouteOptions,
  ): EffectDisposer;
}

interface SseWritableLike {
  write(chunk: string): boolean | void;
  end?(): void;
  flushHeaders?(): void;
  on?(event: string, listener: (...args: unknown[]) => void): void;
  off?(event: string, listener: (...args: unknown[]) => void): void;
  removeListener?(event: string, listener: (...args: unknown[]) => void): void;
  readonly writableLength?: number;
  readonly destroyed?: boolean;
  readonly writableEnded?: boolean;
}

function sendOk(res: RouterResponse, data: unknown): void {
  const envelope: MilkyApiResponse = {
    status: "ok",
    retcode: 0,
    data,
  };
  res.status(200).json(envelope);
}

function sendError(res: RouterResponse, err: unknown): void {
  if (err instanceof MilkyError) {
    const envelope: MilkyApiResponse = {
      status: "failed",
      retcode: err.retcode,
      message: err.message,
    };
    res.status(err.statusCode).json(envelope);
    return;
  }
  const message = err instanceof Error ? err.message : String(err);
  const envelope: MilkyApiResponse = {
    status: "failed",
    retcode: -500,
    message,
  };
  res.status(500).json(envelope);
}

function extractParams(req: RouterRequest): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(req.query)) {
    out[k] = v;
  }
  if (req.body && typeof req.body === "object" && !Array.isArray(req.body)) {
    Object.assign(out, req.body);
  }
  return out;
}

function adaptHostSseConnection(conn: HostSseConnectionLike): MilkySseClient {
  return {
    id: conn.id,
    get closed() {
      return Boolean(conn.closed);
    },
    get writableLength() {
      return conn.bufferedAmount;
    },
    sendEvent(event) {
      return conn.send(event.event_type, event);
    },
    sendPing() {
      return conn.comment ? conn.comment("ping") : true;
    },
    close() {
      conn.close();
    },
    onClose(handler) {
      return conn.onClose(handler);
    },
  };
}

function detachStreamListener(
  stream: SseWritableLike,
  eventName: string,
  listener: (...args: unknown[]) => void,
): void {
  if (typeof stream.off === "function") {
    stream.off(eventName, listener);
  } else if (typeof stream.removeListener === "function") {
    stream.removeListener(eventName, listener);
  }
}

function adaptWritableSseStream(id: string, stream: SseWritableLike): MilkySseClient {
  return {
    id,
    get closed() {
      return Boolean(stream.destroyed || stream.writableEnded);
    },
    get writableLength() {
      return stream.writableLength;
    },
    sendEvent(event, payloadJson) {
      return stream.write(formatMilkySseEvent(event.event_type, payloadJson));
    },
    sendPing() {
      return stream.write(": ping\n\n");
    },
    close() {
      if (!stream.destroyed && !stream.writableEnded) {
        stream.end?.();
      }
    },
    onClose(handler) {
      if (typeof stream.on !== "function") return () => {};
      const listener = () => handler();
      stream.on("close", listener);
      return () => detachStreamListener(stream, "close", listener);
    },
    onError(handler) {
      if (typeof stream.on !== "function") return () => {};
      const listener = (err: unknown) => {
        handler(err instanceof Error ? err : new Error(String(err)));
      };
      stream.on("error", listener);
      return () => detachStreamListener(stream, "error", listener);
    },
  };
}

/**
 * Instantiates and mounts the Milky v1.3.0 plugin onto a Y7NT `PluginContext`.
 */
export function attachMilkyPlugin(
  ctx: PluginContext<MilkyPluginConfig>,
  eventOptions?: MilkyEventDispatcherOptions,
): MilkyPluginInstance {
  const actions = createMilkyActionRegistry(ctx);
  const events = createMilkyEventDispatcher(ctx, eventOptions);
  let nextSseId = 1;

  const handleAction = async (req: RouterRequest, res: RouterResponse): Promise<void> => {
    const action = req.params.action;
    if (!action) {
      sendError(res, new MilkyError("Missing :action route parameter", -400, 400));
      return;
    }
    try {
      const data = await actions.execute(action, extractParams(req));
      sendOk(res, data);
    } catch (err) {
      sendError(res, err);
    }
  };

  // Authenticated HTTP action routes: /api/plugins/bot-milky/api/:action
  const offPost = ctx.router.post("/api/:action", handleAction, { auth: true });
  const offGet = ctx.router.get("/api/:action", handleAction, { auth: true });

  // Action discovery route
  const offList = ctx.router.get(
    "/actions",
    (_req, res) => {
      sendOk(res, {
        milky_version: MILKY_PROTOCOL_VERSION,
        actions: actions.list(),
      });
    },
    { auth: true },
  );

  // Authenticated WebSocket event route: /ws/plugins/bot-milky/event
  const offWs = ctx.router.ws(
    "/event",
    (conn) => {
      events.addWsClient(conn);
    },
    { auth: true },
  );

  // Authenticated SSE event route: /api/plugins/bot-milky/event
  const routerWithSse = ctx.router as unknown as RouterWithOptionalSse;
  const offSse =
    typeof routerWithSse.sse === "function"
      ? routerWithSse.sse(
          "/event",
          (conn) => {
            if (conn.authenticated === false) {
              conn.close();
              return;
            }
            events.addSseClient(adaptHostSseConnection(conn));
          },
          { auth: true },
        )
      : ctx.router.get(
          "/event",
          (req, res) => {
            if (!req.authenticated) {
              sendError(res, new MilkyError("Unauthorized", -401, 401));
              return;
            }
            const stream = (
              typeof (res as unknown as SseWritableLike).write === "function"
                ? res
                : (res as unknown as { raw?: SseWritableLike }).raw
            ) as SseWritableLike | undefined;
            if (!stream || typeof stream.write !== "function") {
              sendError(
                res,
                new MilkyError(
                  "SSE streaming is not supported by the host router response",
                  -501,
                  501,
                ),
              );
              return;
            }
            res
              .status(200)
              .header("Content-Type", "text/event-stream; charset=utf-8")
              .header("Cache-Control", "no-cache")
              .header("Connection", "keep-alive")
              .header("X-Accel-Buffering", "no");
            stream.flushHeaders?.();
            events.addSseClient(adaptWritableSseStream(`sse-${nextSseId++}`, stream));
          },
          { auth: true },
        );

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    void offPost();
    void offGet();
    void offList();
    void offWs();
    void offSse();
    events.dispose();
  };

  ctx.effect(dispose);
  ctx.logger.info(`Milky v${MILKY_PROTOCOL_VERSION} plugin activated`, {
    actions: actions.list().length,
    routerAuthBase: ctx.router.authBasePath,
  });

  return { actions, events, dispose };
}

/**
 * Factory creating a Y7NT `PluginLifecycleHooks` object for `@y7nt/bot-milky`.
 */
export function createMilkyPlugin(
  eventOptions?: MilkyEventDispatcherOptions,
): PluginLifecycleHooks<MilkyPluginConfig> {
  let instance: MilkyPluginInstance | undefined;
  return {
    activate(ctx) {
      instance = attachMilkyPlugin(ctx, eventOptions);
    },
    deactivate() {
      instance?.dispose();
      instance = undefined;
    },
  };
}

export function activate(ctx: PluginContext<MilkyPluginConfig>): void {
  attachMilkyPlugin(ctx);
}

export function deactivate(): void {
  // All subscriptions and routes are cleaned up automatically via `ctx.effect`.
}

export default {
  activate,
  deactivate,
};

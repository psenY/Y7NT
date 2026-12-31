/**
 * @y7nt/bot-milky
 *
 * Reference Milky v1.3.0 Bot plugin for Y7NT.
 * Mounts authenticated HTTP action routes at `/api/plugins/bot-milky/api/:action`
 * and authenticated WebSocket event streaming at `/ws/plugins/bot-milky/event`.
 *
 * Clean-room MIT implementation.
 */

import type { PluginContext, PluginLifecycleHooks, RouterRequest, RouterResponse } from "@y7nt/sdk";
import { createMilkyActionRegistry, type MilkyActionRegistry } from "./actions";
import {
  createMilkyEventDispatcher,
  type MilkyEventDispatcher,
  type MilkyEventDispatcherOptions,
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

/**
 * Instantiates and mounts the Milky v1.3.0 plugin onto a Y7NT `PluginContext`.
 */
export function attachMilkyPlugin(
  ctx: PluginContext<MilkyPluginConfig>,
  eventOptions?: MilkyEventDispatcherOptions,
): MilkyPluginInstance {
  const actions = createMilkyActionRegistry(ctx);
  const events = createMilkyEventDispatcher(ctx, eventOptions);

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

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    void offPost();
    void offGet();
    void offList();
    void offWs();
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

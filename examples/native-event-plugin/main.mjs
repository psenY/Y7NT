/**
 * native-event-plugin — Native Kernel Hub + AccountIsolateStore + Router Example
 *
 * IMPORTANT:
 * Requires `securityProfile: "bot"` (or `mode: "headless"`) for `ctx.native`
 * and `ctx.router`. Under the default GUI `securityProfile: "safe"`, both
 * APIs may be unattached — this plugin checks defensively and falls back
 * cleanly without throwing.
 *
 * Clean-room MIT example. Zero external runtime dependencies.
 */

const DEFAULT_MAX_RECENT_EVENTS = 20;

/**
 * Resolves the active `AccountIsolateStore` without leaking data across accounts.
 * @param {import("@y7nt/sdk").PluginContext<{ maxRecentEvents?: number }>} ctx
 * @param {string | undefined} uin
 * @param {string | undefined} uid
 */
function getAccountStore(ctx, uin, uid) {
  if (!uin) return undefined;
  return ctx.isolate(uin, uid);
}

/**
 * @param {import("@y7nt/sdk").PluginContext<{ maxRecentEvents?: number }>} ctx
 */
export function activate(ctx) {
  const log = ctx.logger.child("native-events");
  const hasNativeHub = Boolean(ctx.native && typeof ctx.native.hub?.subscribeService === "function");
  const hasRouter = Boolean(ctx.router && typeof ctx.router.get === "function");

  if (!hasNativeHub) {
    log.warn(
      'ctx.native.hub is unattached (likely running in "safe" securityProfile). ' +
        'Set securityProfile: "bot" to enable native kernel subscriptions.',
    );
  } else {
    const offMsgService = ctx.native.hub.subscribeService(
      "Msg",
      {
        /**
         * @param {unknown} rawMessages
         * @param {import("@y7nt/sdk").KernelEventMeta | undefined} meta
         */
        onRecvMsg(rawMessages, meta) {
          const accountUin = meta?.uin ?? ctx.native.currentAccount?.uin;
          const accountUid = ctx.native.currentAccount?.uid;
          const store = getAccountStore(ctx, accountUin, accountUid);
          if (!store) return;

          const countDelta = Array.isArray(rawMessages) ? rawMessages.length : 1;
          const prevCount = Number(store.get("messageCount") ?? 0);
          store.set("messageCount", prevCount + countDelta);

          const cfg = ctx.config.get();
          const maxRecent =
            typeof cfg.maxRecentEvents === "number" && cfg.maxRecentEvents > 0
              ? Math.min(200, Math.floor(cfg.maxRecentEvents))
              : DEFAULT_MAX_RECENT_EVENTS;

          const recent = Array.isArray(store.get("recentEvents"))
            ? [...store.get("recentEvents")]
            : [];
          recent.push({
            service: meta?.service ?? "MsgService",
            event: meta?.event ?? "onRecvMsg",
            origin: meta?.origin ?? "kernel",
            count: countDelta,
            timestamp: meta?.timestamp ?? Date.now(),
          });
          if (recent.length > maxRecent) {
            recent.splice(0, recent.length - maxRecent);
          }
          store.set("recentEvents", recent);
        },
      },
      {
        pluginId: ctx.manifest.id,
        ignoreOrigins: ["bot"],
      },
    );
    ctx.effect(offMsgService);

    log.info("Subscribed to MsgService via ctx.native.hub.subscribeService");
  }

  if (!hasRouter) {
    log.warn(
      'ctx.router is unattached (likely running in "safe" securityProfile). ' +
        "Skipping custom HTTP route registration.",
    );
    return;
  }

  // Authenticated GET route: /api/plugins/native-event-plugin/stats
  ctx.effect(
    ctx.router.get(
      "/stats",
      (_req, res) => {
        const account = ctx.native?.currentAccount;
        const store = getAccountStore(ctx, account?.uin, account?.uid);
        res.status(200).json({
          ok: true,
          nativeAttached: hasNativeHub,
          loggedIn: Boolean(account),
          subscriberCount: hasNativeHub ? ctx.native.hub.getSubscriberCount("Msg") : 0,
          messageCount: Number(store?.get("messageCount") ?? 0),
          recentEvents: Array.isArray(store?.get("recentEvents"))
            ? store.get("recentEvents")
            : [],
        });
      },
      { auth: true },
    ),
  );

  // Authenticated POST route: /api/plugins/native-event-plugin/reset
  ctx.effect(
    ctx.router.post(
      "/reset",
      (_req, res) => {
        const account = ctx.native?.currentAccount;
        const store = getAccountStore(ctx, account?.uin, account?.uid);
        if (store) {
          store.set("messageCount", 0);
          store.set("recentEvents", []);
        }
        res.status(200).json({ ok: true, reset: Boolean(store) });
      },
      { auth: true },
    ),
  );

  log.info("Mounted custom routes", {
    stats: `${ctx.router.authBasePath}/stats`,
    reset: `${ctx.router.authBasePath}/reset`,
  });
}

export function deactivate() {
  // All subscriptions and routes are disposed automatically via `ctx.effect(...)`.
}

export default {
  activate,
  deactivate,
};

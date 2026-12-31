/**
 * hello-gui-plugin — Main Process Entrypoint
 *
 * Demonstrates:
 * - Safe-mode awareness (never requires `ctx.native` or `ctx.router`).
 * - LIFO cleanup registration via `ctx.effect(...)`.
 * - Structured scoped logging via `ctx.logger.child(...)`.
 * - Declarative settings page registration and targeted IPC observation.
 *
 * Clean-room MIT example. Zero external runtime dependencies.
 */

import { join } from "node:path";

/**
 * @param {import("@y7nt/sdk").PluginContext<{ greeting?: string; showBadge?: boolean }>} ctx
 */
export function activate(ctx) {
  const log = ctx.logger.child("main");
  const startedAt = Date.now();
  let observedPackets = 0;

  // Determine whether the host is running under the default `safe` profile.
  // In `safe` mode, `ctx.native` / `ctx.router` are intentionally unattached;
  // GUI plugins should stick to `ctx.electron`, `ctx.config`, and `ctx.services`.
  const hasNative = Boolean(ctx.native && ctx.native.isLoggedIn?.() !== undefined);
  const profileHint = hasNative ? "extended" : "safe";

  log.info("Activating hello-gui-plugin", {
    mode: ctx.mode,
    profileHint,
    pluginId: ctx.manifest.id,
  });

  // 1. Register a lightweight status service for peer plugins.
  const getStatus = () => {
    const cfg = ctx.config.get();
    return {
      pluginId: ctx.manifest.id,
      version: ctx.manifest.version,
      mode: ctx.mode,
      greeting: typeof cfg.greeting === "string" ? cfg.greeting : "Hello from Y7NT",
      showBadge: cfg.showBadge !== false,
      observedPackets,
      uptimeMs: Math.max(0, Date.now() - startedAt),
    };
  };

  ctx.effect(() => {
    log.info("LIFO cleanup complete", { observedPackets });
  });

  ctx.effect(ctx.services.register("hello-gui.status", { getStatus }));

  // 2. React to configuration changes without polling timers.
  ctx.effect(
    ctx.config.onChange((next, prev) => {
      if (next.greeting !== prev.greeting || next.showBadge !== prev.showBadge) {
        log.debug("Configuration updated", {
          greetingChanged: next.greeting !== prev.greeting,
          showBadge: next.showBadge !== false,
        });
      }
    }),
  );

  // 3. Register GUI-only integrations when running in `gui` mode.
  if (ctx.mode === "gui" && ctx.electron) {
    // Register the async-only preload bridge through Electron 40's unified registry.
    ctx.effect(
      ctx.electron.preloads.register({
        id: `${ctx.manifest.id}:preload`,
        type: "frame",
        filePath: join(ctx.paths.pluginDir, "preload.mjs"),
        ownerId: ctx.manifest.id,
        priority: 10,
      }),
    );

    // Declare a schema-driven settings page matching `manifest.json#configSchema`.
    ctx.effect(
      ctx.electron.registerSettingsPage({
        id: ctx.manifest.id,
        title: "Hello GUI",
        order: 50,
        fields: [
          {
            key: "greeting",
            type: "string",
            title: "Greeting Prefix",
            default: "Hello from Y7NT",
          },
          {
            key: "showBadge",
            type: "boolean",
            title: "Show Mode Badge",
            default: true,
          },
        ],
      }),
    );

    // Targeted read-only IPC observer (prefer explicit channels over "*" wildcards).
    ctx.effect(
      ctx.electron.ipc.observe(
        "IPC_DOWN_2",
        () => {
          observedPackets += 1;
        },
        { direction: "down", pluginId: ctx.manifest.id },
      ),
    );
  }

  // Last registered effect runs FIRST on deactivation (LIFO order).
  ctx.effect(() => {
    log.debug("Stopping hello-gui-plugin observers");
  });
}

/**
 * Optional explicit deactivation hook.
 * All resources registered via `ctx.effect(...)` are disposed automatically in LIFO order.
 */
export function deactivate() {
  // Intentionally empty — cleanup is owned by `ctx.effect(...)`.
}

export default {
  activate,
  deactivate,
};

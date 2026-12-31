# Plugin Development Guide

This guide covers building native Y7NT plugins against **Manifest vNext** and **`@y7nt/sdk`**.

## 1. Plugin Manifest (`manifest.json`)

Every Y7NT plugin declares a Manifest vNext descriptor (`manifestVersion: 2`):

```json
{
  "manifestVersion": 2,
  "id": "my-hello-plugin",
  "name": "Hello Y7NT",
  "version": "1.0.0",
  "description": "Minimal Y7NT plugin example",
  "engines": {
    "y7nt": ">=0.1.0",
    "node": ">=22.0.0"
  },
  "mode": ["gui", "headless"],
  "platforms": ["win32", "linux", "darwin"],
  "entry": {
    "main": "./dist/index.mjs"
  },
  "permissions": ["native:listener", "router:http", "storage:account"],
  "services": {
    "provides": [],
    "required": [],
    "optional": ["ipc_interceptor"]
  },
  "configSchema": {
    "greeting": {
      "type": "string",
      "title": "Greeting Prefix",
      "default": "Hello"
    }
  }
}
```

The full Draft 2020-12 JSON Schema is exported from `@y7nt/sdk/schema` as `MANIFEST_VNEXT_JSON_SCHEMA`.

## 2. Main Entrypoint & Lifecycle

A plugin exports `activate(ctx)` (and optional `deactivate(ctx)`). Always attach cleanup callbacks via `ctx.effect(...)` so hot-reloading and unloading never leak listeners, routes, or timers.

```ts
import type { PluginContext } from "@y7nt/sdk";

interface HelloConfig extends Record<string, unknown> {
  greeting: string;
}

export function activate(ctx: PluginContext<HelloConfig>): void {
  ctx.logger.info("Activating my-hello-plugin", { mode: ctx.mode });

  // 1. Subscribe to NTQQ kernel events via the ref-counted multicast hub
  const offMsg = ctx.native.hub.subscribe(
    "Msg",
    "onRecvMsg",
    (args, meta) => {
      ctx.logger.debug("Observed kernel message", {
        origin: meta.origin,
        service: meta.service,
      });
    },
    { pluginId: ctx.manifest.id, ignoreOrigins: ["bot"] },
  );
  ctx.effect(offMsg);

  // 2. Mount an authenticated HTTP route on the host's single local server
  // Full path: /api/plugins/my-hello-plugin/ping
  const offRoute = ctx.router.get(
    "/ping",
    (_req, res) => {
      const { greeting = "Hello" } = ctx.config.get();
      res.status(200).json({ ok: true, message: `${greeting} from Y7NT!` });
    },
    { auth: true },
  );
  ctx.effect(offRoute);

  // 3. Per-account isolated storage (auto-cleaned on logout)
  if (ctx.native.currentAccount) {
    const store = ctx.isolate(
      ctx.native.currentAccount.uin,
      ctx.native.currentAccount.uid,
    );
    store.set("lastActivatedAt", Date.now());
  }
}

export function deactivate(): void {
  // All registered ctx.effect() disposers run automatically in LIFO order.
}
```

## 3. Observing & Transforming IPC

Use `ctx.electron.ipc` instead of monkey-patching `ipcMain` or `webContents.send`:

```ts
// Read-only tap (receives frozen packet snapshot)
ctx.effect(
  ctx.electron.ipc.observe("IPC_DOWN_2", (packet) => {
    ctx.logger.debug("Downstream packet", { channel: packet.channel });
  }, { direction: "down", pluginId: ctx.manifest.id }),
);

// Ordered middleware transform (pass | replace | drop)
ctx.effect(
  ctx.electron.ipc.transform("IPC_UP_2", (packet) => {
    if (shouldFilter(packet.args)) {
      return { action: "drop", reason: "filtered by policy" };
    }
    return { action: "pass" };
  }, { direction: "up", priority: 10, pluginId: ctx.manifest.id }),
);
```

## 4. Declarative Settings Pages (GUI Mode)

Instead of injecting fragile DOM mutations into QQNT's settings window, register a declarative schema page:

```ts
if (ctx.mode === "gui") {
  ctx.effect(
    ctx.electron.registerSettingsPage({
      id: ctx.manifest.id,
      title: "Hello Y7NT",
      fields: [
        { key: "greeting", type: "string", title: "Greeting Prefix", default: "Hello" },
      ],
    }),
  );
}
```

## 5. Sharing Services Between Plugins

```ts
// Provider
ctx.effect(ctx.services.register("my.formatter", { format: (s: string) => s.trim() }));

// Consumer
const fmt = ctx.services.get<{ format(s: string): string }>("my.formatter");
```

Declare dependencies in `manifest.services.required` or `manifest.services.optional` so the host activates providers first.

## 6. Testing with `@y7nt/sdk/testing`

Y7NT ships zero-dependency mocks (`MockElectron40Session`, `MockBrowserWindow`, `MockWrapperNode`, `createMockPluginContext`) so you can run fast contract tests under `node --test` without launching QQNT:

```mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createMockPluginContext } from "@y7nt/sdk/testing";
import { activate } from "./dist/index.mjs";

test("plugin unsubscribes cleanly on unload", async () => {
  const bundle = createMockPluginContext({ manifest: { id: "my-hello-plugin" } });
  activate(bundle.ctx);
  assert.ok(bundle.ctx.native.hub.getSubscriberCount() > 0);

  await bundle.disposeAll();
  assert.equal(bundle.ctx.native.hub.getSubscriberCount(), 0);
});
```

## Best Practices

- **Never block the main thread:** avoid `fs.*Sync` on hot paths, `XMLHttpRequest`, and `ipcRenderer.sendSync`.
- **Keep `Buffer` / `Uint8Array` zero-copy:** do not base64-encode or deep-clone large media payloads when passing them through native services.
- **Always dispose resources:** wrap listeners, timers, routes, and sockets with `ctx.effect(...)`.
- **Respect permissions & zero external runtime deps** when publishing plugins for the core workspace.

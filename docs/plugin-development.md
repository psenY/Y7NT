# Plugin Development Guide

This guide covers building native Y7NT plugins against **Manifest vNext** and **`@y7nt/sdk`**.

To scaffold a starter plugin targeting `>=0.10.0` and `typescript: "^7.1.2"`, run:

```bash
y7nt init my-hello-plugin --ui   # or --bot
```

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
    "y7nt": ">=0.10.0",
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

The full Draft 2020-12 JSON Schema is exported from `@y7nt/sdk/schema` as `MANIFEST_VNEXT_JSON_SCHEMA`. At runtime, `manifest-validator.ts` also rejects prototype-pollution keys (`__proto__`, `constructor`, `prototype`) in `configSchema` and nested `properties` (max nesting depth `16`).

### Safe Slug & ID Rules

For both Manifest vNext `id` values and LiteLoaderQQNT v4 `slug` values, Y7NT enforces strict safe-identifier rules (`isSafePluginSlug()`):

- Must match `/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/`.
- Must **not** contain `..`, `/`, `\`, NUL bytes, or equal `.` / `..`.
- Invalid slugs are rejected during discovery, config access, archive installation, deletion, and CLI `y7nt plugin` commands.

## 2. Security Profiles & 3-Tier Permissions

Understand how the **3-tier Permission Manager** (`configs/y7nt-permissions.json`) and security profiles govern capabilities so your plugin degrades gracefully:

| Tier | Permissions | Behavior |
| --- | --- | --- |
| **Tier 0 — `safe`** | `fs:plugin-data`, `storage:global`, `window:observe`, `preload:register`, `scheme:register`, `ipc:observe` | Automatically granted in default `safe` mode |
| **Tier 1 — `elevated`** | `ipc:transform`, `window:control`, `network:external`, `router:http`, `router:ws`, `storage:account` | Explicit approval required (`pending-approval` / `pending-reapproval` on upgrade) |
| **Tier 2 — `kernel`** | `native:read`, `native:listener`, `native:service` | High-risk approval required; **selective kernel activation** keeps `safe` mode intact until approved |

| Capability | `safe` (GUI Default) | `bot` (Opt-In / Headless / Approved `kernel`) |
| --- | --- | --- |
| GUI / Electron preload / `local://` / `y7nt://` | Available | Available |
| `ctx.electron.ipc` (targeted per-channel) | Available | Available |
| `process.dlopen` / `wrapper.node` (`ctx.native`) | **Disabled** | Available |
| Local HTTP/SSE/WS router (`ctx.router`) | **Disabled (0 TCP ports)** | Available (`127.0.0.1`, Bearer auth, optional `sse?`) |
| `@y7nt/bot-milky` / `@y7nt/daemon` bridge | **Not mounted / skipped** | Available when enabled |

Optional Manifest vNext fields added in `v0.10.0`:
- `category`: `"store" | "essentials" | "privacy" | "theme" | "devtools" | "utility" | "bot"`
- `replaces`: array of legacy/conflicting plugin IDs (surfaces one-click disablement in Settings UI and gates `@y7nt/plugin-market` installs)
- `securityProfile`: `"safe" | "bot"`

GUI extensions should work without touching `ctx.native` or `ctx.router`. Bot plugins should declare `mode: ["headless"]` (or `securityProfile: "bot"` and guide users to approve permissions via `y7nt plugin grant <id> --all` or the Settings UI).

## 3. Main Entrypoint & Lifecycle

A plugin exports `activate(ctx)` (and optional `deactivate(ctx)`). Always attach cleanup callbacks via `ctx.effect(...)` so hot-reloading and unloading never leak listeners, routes, or timers.

```ts
import type { PluginContext } from "@y7nt/sdk";

interface HelloConfig extends Record<string, unknown> {
  greeting: string;
}

export function activate(ctx: PluginContext<HelloConfig>): void {
  ctx.logger.info("Activating my-hello-plugin", { mode: ctx.mode });

  // 1. Subscribe to NTQQ kernel events via the ref-counted multicast hub (bot profile)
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

  // 2. Mount an authenticated HTTP route on the host's single local server (bot profile)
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

## 4. Observing & Transforming IPC

Use `ctx.electron.ipc` instead of monkey-patching `ipcMain` or `webContents.send`. Prefer **targeted channels** over `"*"` wildcards so the host keeps its zero-allocation `IpcPacketPredicate` fast path active:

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

## 5. `local://` Protocol Assets (Range, Media & WASM)

Plugins serving static assets, audio/video, fonts, or WebAssembly over `local://` (including `local://root` and `local://profile` authorities) benefit from:

- **`Range: bytes=...` & `HEAD` support:** Returns `206 Partial Content`, `416 Range Not Satisfiable`, `Accept-Ranges: bytes`, and `Content-Range` for both disk-backed and virtual assets.
- **Strict file checks:** `403` for directories, `404` for other non-file entries, symlink-safe root containment via `resolveRealPathWithAncestors()`.
- **Extended MIME & passive-media allowlist:** `.otf`, `.eot`, `.opus`, `.aac`, `.mkv`, `.mov`, plus `.wasm` with `corsEnabled: true` on `LOCAL_SCHEME_PRIVILEGES`.

## 6. Dependencies, Topology & Duplicate Handling

Declare dependencies in `manifest.services.required` / `manifest.services.optional` (or `dependencies` in legacy manifest v4) so the host activates providers first:

```ts
// Provider
ctx.effect(ctx.services.register("my.formatter", { format: (s: string) => s.trim() }));

// Consumer
const fmt = ctx.services.get<{ format(s: string): string }>("my.formatter");
```

The manifest v4 discovery pipeline sorts entries deterministically, resolves duplicate slugs by highest semver (`compareSemver`), and surfaces structured warnings for `duplicates`, `cycles`, `missingDependencies`, and `disabledDependencies`.

## 7. Declarative Settings Pages & Diagnostics

In GUI mode, register a declarative schema page rather than injecting fragile DOM mutations:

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

Diagnostics built into the **3-tab Settings UI** (`Y7NT 信息` / `插件管理` / `插件商店`) help you troubleshoot performance and bug reports without leaking user secrets:
- **Slow-call warnings:** Plugin cards display `慢调用 N/5` before hitting the automatic 5-consecutive-slow-call (`> 25 ms`) circuit breaker (30 s cooldown).
- **`复制诊断信息`:** Located in **Y7NT 信息**, exports a sanitized JSON report containing versions, `securityProfile`, bundle metrics, event-loop lag, and plugin summaries while recursively stripping tokens, secrets, cookies, authorization headers, and `uin`/`uid`/account IDs.

## 8. Testing with `@y7nt/sdk/testing`

Y7NT ships zero-dependency mocks (`MockElectron40Session`, `MockBrowserWindow`, `MockWrapperNode`, `createMockPluginContext`) for fast contract tests under `node --test`:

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

## 9. Runnable Starter Examples

Explore the 3 zero-dependency MIT starter projects under [`examples/`](../examples/README.md):

- [`examples/hello-gui-plugin`](../examples/hello-gui-plugin/README.md) — `safe`-mode GUI plugin (`ctx.effect`, async preload, theme-aware renderer)
- [`examples/echo-bot-milky`](../examples/echo-bot-milky/README.md) — Node 22+ Milky v1.3.0 client supporting WebSocket and SSE `/event`
- [`examples/native-event-plugin`](../examples/native-event-plugin/README.md) — `bot`-mode kernel subscriber + `AccountIsolateStore` + custom router endpoint

Verify all examples locally with `npm run test:examples`.

## Best Practices

- **Never block the main thread:** avoid `fs.*Sync` on hot paths, `XMLHttpRequest`, and `ipcRenderer.sendSync`.
- **Keep `Buffer` / `Uint8Array` zero-copy:** do not base64-encode or deep-clone large media payloads when passing them through native services.
- **Always dispose resources:** wrap listeners, timers, routes, and sockets with `ctx.effect(...)`.
- **Respect permissions & zero external runtime deps** when publishing plugins for the core workspace.

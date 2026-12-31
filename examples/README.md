# Y7NT Developer Examples

Runnable, zero-dependency MIT starter templates demonstrating native Y7NT plugin development and external Milky v1.3.0 Bot integration.

> **Requirements:** Node.js `>= 22.0.0`. No external runtime dependencies are required by any example.

| Example | Mode / Profile | What It Demonstrates |
| --- | --- | --- |
| [`hello-gui-plugin/`](./hello-gui-plugin) | `gui` / **`safe`** (default) | Manifest vNext, `activate(ctx)`, LIFO `ctx.effect` cleanup, safe-mode awareness, `ctx.logger`, async-only preload bridge, adaptive QQNT light/dark renderer panel |
| [`echo-bot-milky/`](./echo-bot-milky) | External client / **`bot`** | Pure Node 22+ Milky v1.3.0 HTTP + WebSocket/SSE client using `Y7NT_URL` / `Y7NT_TOKEN`, exponential reconnect backoff, echo handler, clean `SIGINT` shutdown |
| [`native-event-plugin/`](./native-event-plugin) | `headless` or `gui` / **`bot`** | `ctx.native.hub.subscribeService`, `AccountIsolateStore`, authenticated `ctx.router` HTTP routes, graceful fallback when `ctx.native` / `ctx.router` are unattached in `safe` mode |

## Verify All Examples

From the Y7NT repository root:

```bash
node --test examples/examples.test.mjs
```

The test suite validates:

1. Every `manifest.json` passes `@y7nt/core` `validateManifest()` and matches `MANIFEST_VNEXT_JSON_SCHEMA` (`additionalProperties: false`).
2. Every `.mjs` file passes Node syntax checking (`node --check`).
3. `hello-gui-plugin` and `native-event-plugin` activate, handle events/routes, and tear down cleanly against `@y7nt/sdk/testing` (`createMockPluginContext`).
4. `echo-bot-milky` builds valid request URLs, headers, SSE frames, reconnect backoff delays, and echo payloads with zero hardcoded tokens.

## Security Profiles Reminder

- **`safe` (default GUI profile):** Blocks `wrapper.node` (`ctx.native`) and opens `0` TCP ports (`ctx.router` is unattached). GUI extensions like `hello-gui-plugin` work out of the box.
- **`bot` (opt-in / headless profile):** Explicitly opt in via `securityProfile: "bot"`, `mode: "headless"`, or `Y7NT_SECURITY_PROFILE=bot` when using `native-event-plugin` or `@y7nt/bot-milky` with `echo-bot-milky`.

## License

MIT — see the repository [LICENSE](../LICENSE).

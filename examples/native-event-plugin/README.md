# Native Event Stats Plugin

Demonstrates native NTQQ kernel event subscription, per-account isolated storage, and authenticated custom HTTP routes.

> **Required Security Profile: `bot`**
>
> Under the default GUI `securityProfile: "safe"`, `ctx.native` (`wrapper.node`) and `ctx.router` are intentionally disabled (0 TCP ports). Enable Bot mode explicitly with `securityProfile: "bot"`, `mode: "headless"`, or `Y7NT_SECURITY_PROFILE=bot`.
>
> When activated in `safe` mode, this plugin detects that `ctx.native.hub` / `ctx.router` are unattached, logs a clear warning, and returns cleanly without throwing.

## What It Demonstrates

1. **`ctx.native.hub.subscribeService("Msg", listener, { ignoreOrigins: ["bot"] })`**
   - Ref-counted multicast subscription cleaned up automatically via `ctx.effect(...)`.
2. **`AccountIsolateStore` (`ctx.isolate(uin, uid)`)**
   - Keeps per-account `messageCount` and bounded `recentEvents` metadata isolated and auto-cleared on logout/unload.
   - Stores only sanitized summaries (no raw tokens, secrets, or cloned media `Buffer`s).
3. **`ctx.router` Authenticated HTTP Routes**
   - `GET /api/plugins/native-event-plugin/stats` (`auth: true`)
   - `POST /api/plugins/native-event-plugin/reset` (`auth: true`)

## Testing

```bash
node --test examples/examples.test.mjs
```

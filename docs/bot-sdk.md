# Bot SDK Reference (OneBot v11 Primary & Milky v1.3.0 Compat)

Y7NT treats Bots as **first-class plugins** running on the same native kernel hub and host server as GUI extensions.

> **Recommended Bot Protocol (`v0.10.0`):** For new Bot deployments, Y7NT recommends **OneBot v11** via the official **`y7nt-bot-onebot11`** plugin in **[`psenY/Y7NT-Plugins`](https://github.com/psenY/Y7NT-Plugins)** (`category: "bot"`, Tier 2 `kernel` permission, install with `y7nt plugin install official/y7nt-bot-onebot11` and approve with `y7nt plugin grant y7nt-bot-onebot11 --all`).
>
> The in-tree [`@y7nt/bot-milky`](../packages/bot-milky) package (clean-room MIT implementation of **[Milky v1.3.0](https://github.com/SaltifyDev/milky)**) remains maintained as an **optional legacy/compatibility protocol adapter**.

> **Security Profile & Permission Requirement:** Bot plugins and the local HTTP/SSE/WS router are **not mounted** under the default GUI `securityProfile: "safe"` with unapproved kernel permissions. In `v0.10.0`, Tier 2 `kernel` plugins (`native:read`, `native:listener`, `native:service`) use **selective kernel activation** after explicit approval (`y7nt plugin grant <id> --all` or Settings UI modal); alternatively, opt into global Bot mode with `securityProfile: "bot"`, `mode: "headless"`, `enableMilky: true`, `Y7NT_SECURITY_PROFILE=bot`, or `Y7NT_ENABLE_MILKY=1`.

## Primary Bot Plugin: OneBot v11 (`y7nt-bot-onebot11`)

Installed from the built-in **`插件商店`** tab (`@y7nt/plugin-market`, SHA-256 verified) or via CLI:

```bash
y7nt plugin install official/y7nt-bot-onebot11
y7nt plugin permissions y7nt-bot-onebot11
y7nt plugin grant y7nt-bot-onebot11 --all
```

Key characteristics:
- Packaged as a clean-room MIT **Manifest vNext (`manifestVersion: 2`)** plugin in `psenY/Y7NT-Plugins`.
- Declares `securityProfile: "bot"` and Tier 2 `kernel` permissions so default GUI users stay isolated in `safe` mode unless explicitly granted.
- Integrates with the standard OneBot v11 ecosystem (Koishi, NoneBot2, AstrBot, etc.) directly over Y7NT's native kernel hub and authenticated local router.

---

## Optional Compat Protocol: Milky v1.3.0 (`@y7nt/bot-milky`)

## Mount Paths & Authentication

All routes are mounted on the host's single loopback HTTP/SSE/WS server (`127.0.0.1`) with host-managed **Bearer token authentication** (`auth: true`, verified via fixed 32-byte SHA-256 digest `crypto.timingSafeEqual`):

- **HTTP Actions:** `POST /api/plugins/bot-milky/api/:action` (also accepts `GET`)
- **Action Discovery:** `GET /api/plugins/bot-milky/actions`
- **SSE Events:** `GET /api/plugins/bot-milky/event` (`text/event-stream; charset=utf-8`, Bearer header or `?token=`)
- **WebSocket Events:** `WS /ws/plugins/bot-milky/event` (hardened optional `ping()`/`onPong()` keepalive & `bufferedAmount` backpressure)

Every HTTP response uses the standard Milky envelope:

```json
{ "status": "ok", "retcode": 0, "data": { ... } }
```

or on error (with matching HTTP status code and typed `MilkyError` `retcode`):

```json
{ "status": "failed", "retcode": -501, "message": "Native method \"RichMediaService.createGroupFileFolder\" is unavailable" }
```

| Error Condition | HTTP Status | `retcode` |
| --- | --- | --- |
| Invalid or missing parameter | `400` | `-400` |
| Unknown action or entity not found | `404` | `-404` |
| Native kernel service/method unavailable | `501` | `-501` |
| Account not logged in | `503` | `-503` |

## Action Categories (Milky v1.3.0 — 42 Actions)

| Category | Implemented Actions |
| --- | --- |
| **`system`** (2) | `get_login_info`, `get_impl_info` |
| **`message`** (9) | `send_private_message`, `send_group_message`, `get_message`, `get_history_messages`, `mark_message_as_read`, `get_forwarded_messages` *(w4)*, `get_resource_temp_url` *(w4)*, `recall_private_message`, `recall_group_message` |
| **`friend`** (8) | `get_friend_list`, `get_friend_info`, `send_friend_nudge`, `get_user_profile` *(w4)*, `get_friend_requests` *(w4)*, `accept_friend_request`, `reject_friend_request`, `delete_friend` |
| **`group`** (15) | `get_group_list`, `get_group_info`, `get_group_member_list`, `get_group_member_info`, `set_group_name`, `set_group_member_card`, `set_group_member_mute`, `set_group_whole_mute`, `set_group_member_admin`, `kick_group_member`, `quit_group`, `set_group_member_special_title` *(w4)*, `get_group_announcements` *(w4)*, `send_group_announcement` *(w4)*, `send_group_nudge` |
| **`file`** (8) | `upload_group_file`, `get_group_files`, `get_group_file_download_url`, `delete_group_file`, `create_group_file_folder`, `rename_group_file_folder` *(w4)*, `delete_group_file_folder` *(w4)*, `move_group_file` *(w4)* |

All 10 actions added in Wave 4 *(w4)* — as well as earlier optional actions — return typed `MilkyError(-501, 501)` cleanly if the underlying QQNT `wrapper.node` build lacks the corresponding native method, `-400` on invalid params, and `-503` when not logged in. `accept_friend_request` supports optional `is_filtered`, and `get_login_info` safely falls back `nickname` to `""`.

### Action Hardening & Fidelity Notes

- **Origin tagging & zero-copy binary:** All outbound native calls pass `{ origin: "bot" }` to prevent echo loops with UI listeners. Binary media calls (`upload_group_file` with `file_buffer`) preserve `Buffer` / `Uint8Array` references **zero-copy**.
- **UIN → NTQQ `uid` resolution:** Peer lookups and `mention` segments resolve numeric `user_id` (UIN) via `BuddyService.getUidByUin` / `getBuddyInfo` and populate `at_nt_uid`.
- **Precision & strict validation:** Preserves `> 2^53` `msgId` string precision, returns `-400` on unknown `message_scene` (valid: `"friend"`, `"group"`, `"temp"`), handles wrapped/`Map` shapes in `get_group_member_list`, and normalizes `get_group_files` entities.
- **`get_friend_list` compatibility:** Keeps the V1 → V2 3-argument fallback contract when NTQQ reports a Djinni `argc-mismatch` (`expectedArgc === 3`).
- **`upload_group_file` URI guards:** Accepts `file_buffer`, `file://` (rejects NUL bytes and `..` traversal), or `base64://` (enforces `64 MiB` cap and rejects NUL bytes). Rejects unsupported schemes with `-400`.

## Message Segments

Pure bidirectional mappers (`milkySegmentsToNtqqElements` / `ntqqElementsToMilkySegments`) support all 10 Milky v1.3.0 segment types:

`text` · `mention` · `mention_all` · `face` · `reply` · `image` · `record` · `video` · `file` · `forward`

Media segments (`image`, `record`, `video`, `file`) preserve an optional in-process `buffer?: Uint8Array` reference without cloning.

## Events (12 Event Types) & Transports

Subscribed through `ctx.native.hub` (ref-counted, auto-unsubscribed on unload via `ctx.effect`):

| Milky `event_type` | NTQQ Kernel Source(s) |
| --- | --- |
| `message_receive` | `MsgService:onRecvMsg` |
| `message_recall` | `MsgService:onMsgInfoListUpdate` (revoke tip / `recallTime`) |
| `friend_request` | `BuddyService:onBuddyReqChange`, `MsgService:onRecvSysMsg` |
| `group_join_request` | `GroupService:onGroupNotifiesUpdated` |
| `group_member_increase` | `GroupService:onGroupMemberIncrease` |
| `group_member_decrease` | `GroupService:onGroupMemberDecrease` |
| `group_nudge` | `MsgService:onGroupNudge`, `GroupService:onGroupNudge` |
| `bot_offline` *(w4)* | `Msg`/`Session`/`Login:onKickedOffLine`, `Msg`/`Session:onBotOffline` |
| `group_admin_change` *(w4)* | `GroupService:onGroupAdminChange` |
| `group_mute` *(w4)* | `GroupService:onGroupMute`, `onMemberShutUp`, `onShutUp` |
| `group_whole_mute` *(w4)* | `GroupService:onGroupWholeMute`, `onGroupAllShutUp`, `onGroupShutUp` |
| `group_name_change` *(w4)* | `GroupService:onGroupNameChange`, `onGroupDetailInfoChange` |

Event pipeline & transport hardening:
- **SSE `/event` stream:** Uses optional `ctx.router.sse("/event", ..., { auth: true })` (from `@y7nt/sdk` `SseConnection` / `SseRouteOptions`) with streaming `GET /event` fallback. Broadcasts `event: <event_type>\ndata: <json>\n\n`, sends `: ping\n\n` keepalives on an unref'd timer cleaned up on disconnect/`ctx.effect`, and drops slow consumers above `1 MiB` (`writableLength`/`bufferedAmount`).
- **WS transport hardening:** Feature-detects optional `ping()`/`onPong()` keepalive (unref'd timer, pong timeout closes `1001`), checks `readyState`, and closes slow consumers above `4 MiB` (`bufferedAmount`, code `1008`).
- Filters `MsgService:onRecvSysMsg` and `GroupService:onGroupNotifiesUpdated` by notification type and status.
- Bounded TTL deduplication in `events.ts` suppresses duplicate `message_recall`, `group_nudge`, and `friend_request` emissions.
- Catches rejected `emit()` promises and logs missing `currentAccount` cleanly instead of dropping events silently.

See [examples/echo-bot-milky](../examples/echo-bot-milky/README.md) for a runnable Node 22+ client supporting both WebSocket and SSE.

Each event is wrapped in:

```json
{
  "time": 1735600010,
  "self_id": 10001,
  "event_type": "message_receive",
  "data": { ... }
}
```

## Split-Process Daemon Mode & Bridge Resilience

Start the out-of-process daemon and opt a QQNT instance into thin-bridge mode:

```bash
y7nt daemon start --profile <dir> --standalone
y7nt daemon status --profile <dir>
Y7NT_DAEMON=1 # passed to QQNT host; falls back to in-process if daemon is unreachable
y7nt daemon stop --profile <dir>
```

Multi-QQ routing & bridge resilience:
- Route Milky actions to a specific instance via daemon pipe RPC `milky.execute` with `targetInstanceId` or `targetUin` (`FRAME_BINARY` carries raw media buffers with zero Base64 inflation).
- On POSIX, the daemon UDS directory uses `0o700`, socket uses `0o600`, and stale socket files are verified via PID + live connect probe before unlink.
- `@y7nt/core/bridge` reconnects continuously with bounded exponential backoff + jitter, guards concurrent `connect()` calls with `connectingPromise`, monitors connection liveness with a heartbeat watchdog timeout, handles frames coalesced after `handshake_ack`, and degrades fail-soft on oversized or unserializable (`Map`/`BigInt`/circular) payloads without crashing the host or aborting queued events.

## Optional HTTP Webhooks

Configure webhooks via plugin config (`MilkyPluginConfig`):

```json
{
  "webhookUrls": ["http://127.0.0.1:8080/milky/events"],
  "webhookTimeoutMs": 5000,
  "webhookMaxRetries": 2,
  "webhookRetryDelayMs": 100
}
```

Delivery hardening:
- Sends `content-type: application/json` and `x-milky-version: 1.3.0`.
- Uses `AbortSignal.timeout(webhookTimeoutMs)` plus a plugin-scoped `AbortController` aborted immediately on `dispose()`.
- Retries transient failures (`5xx`, `429`, network errors) with exponential backoff + jitter and capped `Retry-After` respect up to `webhookMaxRetries`; stops immediately on non-retryable `4xx` responses.
- Calls `resp.body?.cancel()` on non-OK responses to avoid connection pool leaks.
- Bounds delivery pressure with a concurrency queue (`max 8` in-flight, `queue 128`).

## Building Custom Bot Plugins

To build another protocol adapter (e.g., OneBot, Koishi, or custom RPC):

1. Depend only on `@y7nt/sdk`.
2. Subscribe to kernel events via `ctx.native.hub.subscribe(...)` and pass disposers to `ctx.effect(...)`.
3. Call `ctx.native.getService("Msg" | "Buddy" | "Group" | "RichMedia")` with `{ origin: "bot" }`.
4. Mount HTTP/WS endpoints via `ctx.router` with `{ auth: true }`.
5. Test deterministically against `MockWrapperNode` from `@y7nt/sdk/testing`.

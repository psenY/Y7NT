# Bot SDK & Milky v1.3.0 Reference

Y7NT treats Bots as **first-class plugins** running on the same native kernel hub and host server as GUI extensions. [`@y7nt/bot-milky`](../packages/bot-milky) is the clean-room MIT reference implementation of the **[Milky v1.3.0](https://github.com/SaltifyDev/milky)** protocol.

## Mount Paths & Authentication

All routes are mounted on the host's single loopback HTTP/WS server with host-managed **Bearer token authentication** (`auth: true`):

- **HTTP Actions:** `POST /api/plugins/bot-milky/api/:action` (also accepts `GET`)
- **Action Discovery:** `GET /api/plugins/bot-milky/actions`
- **WebSocket Events:** `WS /ws/plugins/bot-milky/event`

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

## Action Categories (Milky v1.3.0)

| Category | Implemented Actions |
| --- | --- |
| **`system`** | `get_login_info`, `get_impl_info` |
| **`message`** | `send_private_message`, `send_group_message`, `get_message`, `recall_private_message`, `recall_group_message` |
| **`friend`** | `get_friend_list`, `get_friend_info`, `send_friend_nudge`, `accept_friend_request`, `reject_friend_request` |
| **`group`** | `get_group_list`, `get_group_info`, `get_group_member_list`, `get_group_member_info`, `set_group_name`, `set_group_member_card`, `set_group_member_mute`, `quit_group`, `send_group_nudge` |
| **`file`** | `upload_group_file`, `get_group_files`, `get_group_file_download_url`, `delete_group_file`, `create_group_file_folder` |

All outbound native calls pass `{ origin: "bot" }` to prevent echo loops with UI listeners. Binary media calls (such as `upload_group_file` with `file_buffer`) preserve `Buffer` / `Uint8Array` references **zero-copy**.

## Message Segments

Pure bidirectional mappers (`milkySegmentsToNtqqElements` / `ntqqElementsToMilkySegments`) support all 10 Milky v1.3.0 segment types:

`text` · `mention` · `mention_all` · `face` · `reply` · `image` · `record` · `video` · `file` · `forward`

Media segments (`image`, `record`, `video`, `file`) preserve an optional in-process `buffer?: Uint8Array` reference without cloning.

## Events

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

Each event is wrapped in:

```json
{
  "time": 1735600010,
  "self_id": 10001,
  "event_type": "message_receive",
  "data": { ... }
}
```

## Split-Process Daemon Mode (`v0.5.0`)

Start the out-of-process daemon and opt a QQNT instance into thin-bridge mode:

```bash
y7nt daemon start --profile <dir> --standalone
y7nt daemon status --profile <dir>
Y7NT_DAEMON=1 # passed to QQNT host; falls back to in-process if daemon is unreachable
y7nt daemon stop --profile <dir>
```

When multiple QQ bridge instances connect to a single daemon, Milky actions can be routed to a specific instance via the daemon pipe RPC `milky.execute` with `targetInstanceId` or `targetUin` (and `FRAME_BINARY` carries raw media buffers with zero Base64 inflation).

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

Deliveries include `content-type: application/json` and `x-milky-version: 1.3.0`, use `AbortSignal.timeout(webhookTimeoutMs)`, retry transient failures (`5xx`, `429`, network errors) with linear backoff up to `webhookMaxRetries`, and stop immediately on non-retryable `4xx` responses.

## Building Custom Bot Plugins

To build another protocol adapter (e.g., OneBot, Koishi, or custom RPC):

1. Depend only on `@y7nt/sdk`.
2. Subscribe to kernel events via `ctx.native.hub.subscribe(...)` and pass disposers to `ctx.effect(...)`.
3. Call `ctx.native.getService("Msg" | "Buddy" | "Group" | "RichMedia")` with `{ origin: "bot" }`.
4. Mount HTTP/WS endpoints via `ctx.router` with `{ auth: true }`.
5. Test deterministically against `MockWrapperNode` from `@y7nt/sdk/testing`.

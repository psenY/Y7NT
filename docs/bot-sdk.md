# Bot SDK 参考（OneBot v11 主力首选 & Milky v1.3.0 可选兼容）

Y7NT 将 Bot 视为**一等公民插件**，与 GUI 扩展共享同一套原生内核多播中心与宿主服务。

> **主力首选 Bot 协议（`v0.10.0`）：** 新建 Bot 部署统一推荐官方插件仓库 **[`psenY/Y7NT-Plugins`](https://github.com/psenY/Y7NT-Plugins)** 中的 **OneBot v11** 插件 **`y7nt-bot-onebot11`**（`category: "bot"`，Tier 2 `内核权限`，通过 `y7nt plugin install official/y7nt-bot-onebot11` 安装并执行 `y7nt plugin grant y7nt-bot-onebot11 --all` 授权）。
>
> 仓库内置的 [`@y7nt/bot-milky`](../packages/bot-milky) 包（**[Milky v1.3.0](https://github.com/SaltifyDev/milky)** 的净室 MIT 实现）仅作为**可选兼容协议**保留维护。

> **安全模式与权限说明：** 在默认桌面 GUI `securityProfile: "safe"` 且未授权内核权限时，Bot 插件与本地 HTTP/SSE/WS 路由均**不会挂载**。`v0.10.0` 支持**选择性内核激活**：对 Tier 2 `内核权限`（`native:read`, `native:listener`, `native:service`）插件显式授权（`y7nt plugin grant <id> --all` 或通过设置面板弹窗）即可启用；也可通过 `securityProfile: "bot"`、`mode: "headless"`、`enableMilky: true`、`Y7NT_SECURITY_PROFILE=bot` 或 `Y7NT_ENABLE_MILKY=1` 启用全局 Bot 模式。

---

## 主力首选：OneBot v11（`y7nt-bot-onebot11`）

通过内置 **`插件商店`** 标签页（`@y7nt/plugin-market`，强制 SHA-256 校验）或 CLI 安装并授权：

```bash
# 安装官方插件仓库中的 OneBot v11 插件（支持 --mirror direct|gh-proxy|ghfast|ghproxy-net|<url>）
y7nt plugin install official/y7nt-bot-onebot11
y7nt plugin permissions y7nt-bot-onebot11
y7nt plugin grant y7nt-bot-onebot11 --all
```

### 挂载路径

`y7nt-bot-onebot11` 在宿主本地路由（`HostRouter`）上使用 `{ auth: false }` 注册（由插件自身 `accessToken` 管控鉴权），实际挂载路径为：

- **HTTP Action 端点：** `/plugins/y7nt-bot-onebot11/api/onebot/v11/:action`
- **WebSocket 端点：** `/ws/plugins/y7nt-bot-onebot11/ws`

> 请勿假设挂载在根路径 `/onebot/v11`；所有客户端（如 Koishi、NoneBot2、AstrBot 等）均应指向上述插件命名空间路径。

### 核心特征

- 属于官方插件仓库 `psenY/Y7NT-Plugins` 中的净室 MIT **Manifest vNext（`manifestVersion: 2`）** 插件。
- 声明 `securityProfile: "bot"` 与 Tier 2 `内核权限`，确保默认 GUI 用户在未显式授权前维持在 `safe` 模式。
- 可在插件设置面板通过 `configSchema` 调整 `enableHttp`、`enableWs`、`reverseWsUrls`、`accessToken`、`heartbeatIntervalMs`、`messageFormat`、`webhookUrls` 与 `webhookSecret` 等配置。

---

## 可选兼容协议：Milky v1.3.0（`@y7nt/bot-milky`）

以下说明适用于仍需使用 **Milky v1.3.0** 协议的兼容场景。

### 挂载路径与鉴权

全部路由挂载在宿主单一本地回环 HTTP/SSE/WS 服务器（`127.0.0.1`）上，使用宿主托管的 **Bearer Token 鉴权**（`auth: true`，固定 32 字节 SHA-256 摘要 `crypto.timingSafeEqual`）：

- **HTTP Actions：** `POST /api/plugins/bot-milky/api/:action`（亦支持 `GET`）
- **Action 发现：** `GET /api/plugins/bot-milky/actions`
- **SSE 事件流：** `GET /api/plugins/bot-milky/event`（`text/event-stream; charset=utf-8`，支持 Bearer Header 或 `?token=`）
- **WebSocket 事件流：** `WS /ws/plugins/bot-milky/event`（支持可选 `ping()`/`onPong()` 心跳与 `bufferedAmount` 背压）

成功响应统一采用 Milky 信封格式：

```json
{ "status": "ok", "retcode": 0, "data": { ... } }
```

失败响应（附带对应 HTTP 状态码与类型化 `MilkyError` `retcode`）：

```json
{ "status": "failed", "retcode": -501, "message": "Native method \"RichMediaService.createGroupFileFolder\" is unavailable" }
```

| 错误场景 | HTTP 状态码 | `retcode` |
| --- | --- | --- |
| 参数无效或缺失 | `400` | `-400` |
| 未知 action 或实体不存在 | `404` | `-404` |
| 原生内核服务/方法不可用 | `501` | `-501` |
| 账号未登录 | `503` | `-503` |

### Action 分类清单（Milky v1.3.0 —— 42 个 Actions）

| 分类 | 已实现 Actions |
| --- | --- |
| **`system`** (2) | `get_login_info`, `get_impl_info` |
| **`message`** (9) | `send_private_message`, `send_group_message`, `get_message`, `get_history_messages`, `mark_message_as_read`, `get_forwarded_messages` *(w4)*, `get_resource_temp_url` *(w4)*, `recall_private_message`, `recall_group_message` |
| **`friend`** (8) | `get_friend_list`, `get_friend_info`, `send_friend_nudge`, `get_user_profile` *(w4)*, `get_friend_requests` *(w4)*, `accept_friend_request`, `reject_friend_request`, `delete_friend` |
| **`group`** (15) | `get_group_list`, `get_group_info`, `get_group_member_list`, `get_group_member_info`, `set_group_name`, `set_group_member_card`, `set_group_member_mute`, `set_group_whole_mute`, `set_group_member_admin`, `kick_group_member`, `quit_group`, `set_group_member_special_title` *(w4)*, `get_group_announcements` *(w4)*, `send_group_announcement` *(w4)*, `send_group_nudge` |
| **`file`** (8) | `upload_group_file`, `get_group_files`, `get_group_file_download_url`, `delete_group_file`, `create_group_file_folder`, `rename_group_file_folder` *(w4)*, `delete_group_file_folder` *(w4)*, `move_group_file` *(w4)* |

若底层 QQNT `wrapper.node` 构建版本缺少对应原生方法，所有 *(w4)* 及可选 action 均会干净地返回 `MilkyError(-501, 501)`；参数非法返回 `-400`；未登录返回 `-503`。`accept_friend_request` 支持可选 `is_filtered`，`get_login_info` 中 `nickname` 安全回退为 `""`。

### Action 加固与兼容细节

- **来源标记与零拷贝二进制：** 所有出站原生调用携带 `{ origin: "bot" }` 防止回环；`upload_group_file` 传入 `file_buffer` 时**零拷贝**透传 `Buffer` / `Uint8Array`。
- **UIN → NTQQ `uid` 解析：** 会话查找与 `mention` 消息段通过 `BuddyService.getUidByUin` / `getBuddyInfo` 自动解析数字 `user_id` 并填充 `at_nt_uid`。
- **精度与严格校验：** 保留大于 `2^53` 的 `msgId` 字符串精度；未知 `message_scene` 返回 `-400`（合法值：`"friend"`、`"group"`、`"temp"`）。
- **`get_friend_list` 兼容：** 当 NTQQ 报 Djinni `argc-mismatch`（`expectedArgc === 3`）时自动回退至 3 参数 V2 签名。
- **`upload_group_file` URI 防护：** 支持 `file_buffer`、`file://`（拒绝 NUL 与 `..` 越界）或 `base64://`（限制 `64 MiB` 并拒绝 NUL），其余协议返回 `-400`。

### 消息段

双向纯函数映射（`milkySegmentsToNtqqElements` / `ntqqElementsToMilkySegments`）完整支持 10 种 Milky v1.3.0 消息段：

`text` · `mention` · `mention_all` · `face` · `reply` · `image` · `record` · `video` · `file` · `forward`

媒体段（`image`、`record`、`video`、`file`）支持直接保留进程内 `buffer?: Uint8Array` 引用而不做深拷贝。

### 事件（12 类）与传输方式

通过 `ctx.native.hub` 订阅（引用计数，随 `ctx.effect` 自动卸载）：

| Milky `event_type` | NTQQ 内核源 |
| --- | --- |
| `message_receive` | `MsgService:onRecvMsg` |
| `message_recall` | `MsgService:onMsgInfoListUpdate`（撤回提示 / `recallTime`） |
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

事件信封示例：

```json
{
  "time": 1735600010,
  "self_id": 10001,
  "event_type": "message_receive",
  "data": { ... }
}
```

配套示例参见 [examples/echo-bot-milky](../examples/echo-bot-milky/README.md)（支持 WebSocket 与 SSE `/event`）。

### 分进程守护进程模式与瘦桥韧性

```bash
y7nt daemon start --profile <dir> --standalone
y7nt daemon status --profile <dir>
Y7NT_DAEMON=1 # 传入 QQNT 宿主环境变量；守护进程不可达时自动回退至进程内模式
y7nt daemon stop --profile <dir>
```

支持通过 `milky.execute` 携带 `targetInstanceId` 或 `targetUin` 实现多 QQ 路由（`FRAME_BINARY` 零 Base64 传输媒体缓冲）。POSIX 下 UDS 目录权限为 `0o700`、socket 为 `0o600`，并通过 PID 与实时连接探测识别陈旧文件。`@y7nt/core/bridge` 具备持续指数退避+抖动重连、`connectingPromise` 防重入、心跳看门狗以及对异常/超大负载的柔性降级。

### 可选 HTTP Webhooks

在插件配置（`MilkyPluginConfig`）中设置：

```json
{
  "webhookUrls": ["http://127.0.0.1:8080/milky/events"],
  "webhookTimeoutMs": 5000,
  "webhookMaxRetries": 2,
  "webhookRetryDelayMs": 100
}
```

投递加固：附加 `x-milky-version: 1.3.0`；结合 `AbortSignal.timeout` 与卸载即中止的插件级 `AbortController`；对 `5xx`、`429` 与网络错误按指数退避+抖动及 `Retry-After` 重试（非重试型 `4xx` 立即终止）；非 OK 响应调用 `resp.body?.cancel()` 释放连接池；并发限制为最大 `8` 并发 / `128` 队列深度。

---

## 构建自定义 Bot 插件

如需开发其他协议适配（如自定义 RPC、Koishi 等）：

1. 仅依赖 `@y7nt/sdk`。
2. 通过 `ctx.native.hub.subscribe(...)` 订阅内核事件并将释放函数传入 `ctx.effect(...)`。
3. 以 `{ origin: "bot" }` 调用 `ctx.native.getService("Msg" | "Buddy" | "Group" | "RichMedia")`。
4. 通过 `ctx.router` 挂载 HTTP/SSE/WS 路由（按需设置 `{ auth: true }`）。
5. 使用 `@y7nt/sdk/testing` 中的 `MockWrapperNode` 编写确定性测试。

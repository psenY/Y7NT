# Echo Bot（Milky v1.3.0 可选兼容协议示例）

零依赖的 Node.js `>= 22.0.0` 客户端示例，通过 HTTP + WebSocket（或 SSE）连接 Y7NT 的可选兼容协议插件 `@y7nt/bot-milky` 并自动回声收到的文本消息。

> **生态说明：** 新建 QQ Bot 部署主力推荐官方插件仓库 `psenY/Y7NT-Plugins` 中的 **OneBot v11（`y7nt-bot-onebot11`）**（挂载路径 `/plugins/y7nt-bot-onebot11/api/onebot/v11/:action` 与 `/ws/plugins/y7nt-bot-onebot11/ws`）。本示例仅演示可选兼容协议 **Milky v1.3.0** 的接入方式。

> **安全模式要求：** `@y7nt/bot-milky` 在默认 GUI `securityProfile: "safe"` 下不会挂载。请通过 `securityProfile: "bot"`（或 `mode: "headless"` / `Y7NT_SECURITY_PROFILE=bot`）启动 Y7NT 并启用 Milky。

## 环境变量

严禁在源码中硬编码 Bearer Token 或 QQ 号，请通过环境变量配置：

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `Y7NT_URL` | `http://127.0.0.1:5140` | Y7NT 宿主本地回环基础 URL |
| `Y7NT_TOKEN` | *(空)* | 宿主生成的 Bearer Token（`Authorization: Bearer <token>`） |
| `Y7NT_TRANSPORT` | `ws` | 事件流传输方式：`ws`（WebSocket）或 `sse`（Server-Sent Events） |
| `Y7NT_PREFIX` | `"[echo] "` | 回声文本消息前缀 |

## 快速运行

### PowerShell（Windows）

```powershell
$env:Y7NT_URL = "http://127.0.0.1:5140"
$env:Y7NT_TOKEN = "<your-local-bearer-token>"
$env:Y7NT_TRANSPORT = "ws" # 或 "sse"
node examples/echo-bot-milky/bot.mjs
```

### POSIX（Linux / macOS）

```bash
Y7NT_URL="http://127.0.0.1:5140" \
Y7NT_TOKEN="<your-local-bearer-token>" \
Y7NT_TRANSPORT="ws" \
node examples/echo-bot-milky/bot.mjs
```

按 `Ctrl+C`（`SIGINT`）即可优雅关闭连接。

## 使用的端点

- **Actions：** `POST /api/plugins/bot-milky/api/send_private_message` 与 `send_group_message`
- **WebSocket 事件流：** `WS /ws/plugins/bot-milky/event`
- **SSE 事件流：** `GET /api/plugins/bot-milky/event`

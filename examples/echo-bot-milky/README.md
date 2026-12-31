# Echo Bot (Milky v1.3.0)

Zero-dependency Node.js `>= 22.0.0` client that connects to Y7NT's `@y7nt/bot-milky` plugin over HTTP + WebSocket (or SSE) and echoes incoming text messages.

> **Security Profile Requirement:** `@y7nt/bot-milky` is disabled under the default GUI `securityProfile: "safe"`. Start your Y7NT host with `securityProfile: "bot"` (or `mode: "headless"` / `Y7NT_SECURITY_PROFILE=bot`) and Milky enabled.

## Environment Variables

Never hardcode Bearer tokens or QQ UINs in source files. Configure the bot via environment variables:

| Variable | Default | Description |
| --- | --- | --- |
| `Y7NT_URL` | `http://127.0.0.1:5140` | Base loopback URL of the Y7NT host server |
| `Y7NT_TOKEN` | *(empty)* | Host-generated Bearer token (`Authorization: Bearer <token>`) |
| `Y7NT_TRANSPORT` | `ws` | Event stream transport: `ws` (WebSocket) or `sse` (Server-Sent Events) |
| `Y7NT_PREFIX` | `"[echo] "` | Prefix prepended to echoed text replies |

## Quickstart

### PowerShell (Windows)

```powershell
$env:Y7NT_URL = "http://127.0.0.1:5140"
$env:Y7NT_TOKEN = "<your-local-bearer-token>"
$env:Y7NT_TRANSPORT = "ws" # or "sse"
node examples/echo-bot-milky/bot.mjs
```

### POSIX (Linux / macOS)

```bash
Y7NT_URL="http://127.0.0.1:5140" \
Y7NT_TOKEN="<your-local-bearer-token>" \
Y7NT_TRANSPORT="ws" \
node examples/echo-bot-milky/bot.mjs
```

Press `Ctrl+C` (`SIGINT`) for clean shutdown.

## Endpoints Used

- **Actions:** `POST /api/plugins/bot-milky/api/send_private_message` and `send_group_message`
- **WebSocket events:** `WS /ws/plugins/bot-milky/event`
- **SSE events:** `GET /api/plugins/bot-milky/event`

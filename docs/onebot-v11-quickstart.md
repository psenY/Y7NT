# OneBot v11 快速对接指南（NoneBot2 / Koishi / AstrBot）

本指南帮助你在几分钟内将 **NoneBot2**、**Koishi** 或 **AstrBot** 接入官方插件仓库 [`psenY/Y7NT-Plugins`](https://github.com/psenY/Y7NT-Plugins) 提供的 **`y7nt-bot-onebot11`** 插件。

> **端点路径说明：** `y7nt-bot-onebot11` 挂载在 Y7NT 宿主单一本地回环路由器（`127.0.0.1`）的插件命名空间下，**不是**根路径 `/onebot/v11`：
>
> - **HTTP API（Action）：** `http://127.0.0.1:<PORT>/plugins/y7nt-bot-onebot11/api/onebot/v11`（以及 `GET/POST .../onebot/v11/:action`）
> - **正向 WebSocket：** `ws://127.0.0.1:<PORT>/ws/plugins/y7nt-bot-onebot11/ws`
> - **反向 WebSocket：** 由 `y7nt-bot-onebot11` 主动连接你在 `reverseWsUrls` 中填报的地址（例如 `ws://127.0.0.1:8080/onebot/v11/ws`）

---

## 第一步：安装插件并授权 Tier 2 内核权限

`y7nt-bot-onebot11` 声明了 `securityProfile: "bot"` 与 **Tier 2 `内核权限`**（`native:read`、`native:listener`、`native:service`）。在用户显式授权前，Y7NT 默认保持 `safe` 安全模式，该插件不会接触原生 `wrapper.node` 也不会监听任何端口。

### 方式 A：CLI 安装与授权（推荐）

```bash
# 1. 从官方插件仓库安装（国内网络可加 --mirror gh-proxy）
y7nt plugin install official/y7nt-bot-onebot11 --mirror gh-proxy

# 2. 查看所需权限详情
y7nt plugin permissions y7nt-bot-onebot11

# 3. 显式授予 Tier 2 内核权限与所需扩展权限
y7nt plugin grant y7nt-bot-onebot11 --all

# 4. 查看运行状态与宿主回环端口（<PORT>）
y7nt status
```

### 方式 B：设置面板 UI 安装与授权

1. 打开 QQNT 设置 → **Y7NT** → **`插件商店`**，搜索并安装 **`OneBot v11`（`y7nt-bot-onebot11`）**（安装过程强制校验 SHA-256）。
2. 切换到 **`插件管理`**，找到状态为 **`待授权`** 的 **`OneBot v11`**，点击权限授权按钮，在授权弹窗中确认风险并同意授权。
3. 如界面提示 **`待重启`**，重启 QQNT 使内核插件激活生效。
4. 在 **`Y7NT 信息`** 页面确认宿主路由状态与监听端口 **`<PORT>`**。

---

## 第二步：配置 `accessToken` 与传输模式

在 **`插件管理`** → **`OneBot v11`** 的声明式配置表单中（或直接编辑 `<profile>/configs/y7nt-bot-onebot11/config.json`）设置配置：

```json
{
  "enableHttp": true,
  "enableWs": true,
  "reverseWsUrls": [
    "ws://127.0.0.1:8080/onebot/v11/ws"
  ],
  "accessToken": "请替换为足够长的随机密钥",
  "heartbeatIntervalMs": 30000,
  "messageFormat": "array",
  "webhookUrls": [],
  "webhookSecret": ""
}
```

> **鉴权方式：** 设置 `accessToken` 后，`y7nt-bot-onebot11` 同时支持以下任意一种方式传入令牌，并使用 **SHA-256 + `crypto.timingSafeEqual`** 做恒定时间比对（缺失返回 HTTP `401` / WS `4001`，错误返回 HTTP `403` / WS `4003`）：
>
> - 请求头：`Authorization: Bearer <accessToken>`
> - 请求头：`access_token: <accessToken>`
> - 查询参数：`?access_token=<accessToken>`
>
> 若配置了 `webhookUrls` 与 `webhookSecret`，HTTP POST 事件上报将附带 HMAC-SHA1 签名头 `X-Signature: sha1=<hex>`。

---

## 第三步：对接 Bot 框架（复制即用）

请将以下示例中的 `<PORT>` 替换为 `y7nt status` 或 `Y7NT 信息` 显示的实际本地端口，将 `<YOUR_TOKEN>` 替换为上一步配置的 `accessToken`。

### 1. NoneBot2（`nonebot-adapter-onebot`）

安装适配器：

```bash
pip install nonebot-adapter-onebot
```

#### 反向 WebSocket（推荐）

在 `y7nt-bot-onebot11` 的 `reverseWsUrls` 中填入：

```json
["ws://127.0.0.1:8080/onebot/v11/ws"]
```

在 NoneBot2 项目 `.env` / `.env.prod` 中配置：

```dotenv
DRIVER=~fastapi+~httpx+~websockets
HOST=127.0.0.1
PORT=8080
ONEBOT_ACCESS_TOKEN=<YOUR_TOKEN>
```

#### HTTP API（配合调用测试 / 主动推送）

```bash
curl -X POST "http://127.0.0.1:<PORT>/plugins/y7nt-bot-onebot11/api/onebot/v11/get_login_info" \
  -H "Authorization: Bearer <YOUR_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{}'
```

在 NoneBot2 中注册适配器（`bot.py`）：

```python
import nonebot
from nonebot.adapters.onebot.v11 import Adapter as OneBotV11Adapter

nonebot.init()
driver = nonebot.get_driver()
driver.register_adapter(OneBotV11Adapter)
nonebot.load_from_toml("pyproject.toml")

if __name__ == "__main__":
    nonebot.run()
```

---

### 2. Koishi（`@koishijs/plugin-adapter-onebot`）

安装适配器插件：

```bash
npm install @koishijs/plugin-adapter-onebot
```

#### 方式 A：正向 WebSocket（Koishi 主动连 Y7NT）

在 Koishi `koishi.yml` 中添加：

```yaml
plugins:
  adapter-onebot:
    protocol: ws
    endpoint: ws://127.0.0.1:<PORT>/ws/plugins/y7nt-bot-onebot11/ws
    token: <YOUR_TOKEN>
```

#### 方式 B：反向 WebSocket（Y7NT 主动连 Koishi，推荐）

在 Koishi `koishi.yml` 中添加：

```yaml
plugins:
  adapter-onebot:
    protocol: ws-reverse
    path: /onebot/v11/ws
    token: <YOUR_TOKEN>
```

并确保 Koishi 监听在 `127.0.0.1:5140`（按实际端口替换），同时将 `y7nt-bot-onebot11` 的 `reverseWsUrls` 设为：

```json
["ws://127.0.0.1:5140/onebot/v11/ws"]
```

---

### 3. AstrBot

在 AstrBot WebUI → **消息平台** → **新增适配器** → 选择 **OneBot v11（`aiocqhttp` / 反向 WebSocket）**：

| 配置项 | 填写值 |
| --- | --- |
| 适配器类型 | OneBot v11（反向 WebSocket） |
| 反向 WebSocket 监听主机 | `127.0.0.1` |
| 反向 WebSocket 监听端口 | `6199`（按你的实际设置填写） |
| 反向 WebSocket 路径 | `/ws`（以 AstrBot 界面提示为准） |
| `access_token` | `<YOUR_TOKEN>` |

在 `y7nt-bot-onebot11` 的 `reverseWsUrls` 中填入对应完整地址：

```json
["ws://127.0.0.1:6199/ws"]
```

保存并重启或重载 `y7nt-bot-onebot11` 后，即可在 AstrBot 日志中看到上线事件（`meta_event.lifecycle.connect`）。

---

## 快速自检（HTTP API）

```bash
# 获取登录账号信息
curl -sS "http://127.0.0.1:<PORT>/plugins/y7nt-bot-onebot11/api/onebot/v11/get_login_info" \
  -H "Authorization: Bearer <YOUR_TOKEN>"

# 根 POST 格式（必须包含 action 字段，缺失将返回 HTTP 400）
curl -sS -X POST "http://127.0.0.1:<PORT>/plugins/y7nt-bot-onebot11/api/onebot/v11" \
  -H "Authorization: Bearer <YOUR_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"action":"get_status","params":{}}'
```

---

## 安全注意事项

1. **严格仅绑定本地回环（`127.0.0.1`）：** Y7NT 宿主路由器默认仅监听 `127.0.0.1`，切勿在未配置反向代理 TLS 与强鉴权的情况下将端口直接暴露至公网或局域网。
2. **务必设置非空强 `accessToken`：** 当 `accessToken` 为空时，插件会在启动日志中打印警告，任何本机进程都能无鉴权调用 HTTP/WS 接口。建议至少使用 24 位随机字符串（如 `node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"`）。
3. **跨账号安全清理：** `y7nt-bot-onebot11` 在账号登出（`onLogout`）时会自动清空 `PeerIdCache` 与事件去重缓存，避免跨账号串号残留。
4. **随时可撤销权限：** 如需临时停用 Bot 内核访问，可在设置面板或执行 `y7nt plugin revoke y7nt-bot-onebot11 --all` 立即撤销授权。
5. **合规提醒：** 请勿在公开 Issue、日志截图或诊断报告中贴出真实 `accessToken`、`webhookSecret`、UIN/UID 或群消息内容。

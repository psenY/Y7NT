# Native Event 统计示例插件

演示如何订阅 NTQQ 原生内核事件、使用按账号隔离存储以及挂载鉴权 HTTP 路由。

> **所需安全模式与权限：`bot`（含 `内核权限` 与 `扩展权限`）**
>
> 在默认 GUI `securityProfile: "safe"` 下，`ctx.native`（`wrapper.node`）与 `ctx.router` 默认禁用（开放 0 个 TCP 端口）。如需启用，请显式授权相关权限，或通过 `securityProfile: "bot"`、`mode: "headless"`、`Y7NT_SECURITY_PROFILE=bot` 开启 Bot 模式。
>
> 在 `safe` 模式下激活时，本插件会检测到 `ctx.native.hub` / `ctx.router` 未挂载，输出清晰告警并安全返回，不会抛出异常。

## 演示内容

1. **`ctx.native.hub.subscribeService("Msg", listener, { ignoreOrigins: ["bot"] })`**
   - 引用计数多播订阅，通过 `ctx.effect(...)` 在卸载时自动清理。
2. **`AccountIsolateStore`（`ctx.isolate(uin, uid)`）**
   - 按账号隔离保存 `messageCount` 与有界 `recentEvents` 摘要，并在登出/卸载时自动清理。
   - 仅记录脱敏后的元数据摘要（不存储令牌、密钥或深拷贝媒体 `Buffer`）。
3. **`ctx.router` 鉴权 HTTP 路由**
   - `GET /api/plugins/native-event-plugin/stats`（`auth: true`）
   - `POST /api/plugins/native-event-plugin/reset`（`auth: true`）

## 运行测试

```bash
node --test examples/examples.test.mjs
```

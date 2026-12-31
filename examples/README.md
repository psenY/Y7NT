# Y7NT 开发示例

本目录包含 3 个可运行、零外部依赖的 MIT 示例模板，演示原生 Y7NT 插件开发与外部 Bot 协议接入。

> **环境要求：** Node.js `>= 22.0.0`。所有示例均无外部运行时依赖。

| 示例 | 模式 / 安全策略 | 演示内容 |
| --- | --- | --- |
| [`hello-gui-plugin/`](./hello-gui-plugin) | `gui` / **`safe`**（默认） | Manifest vNext、`activate(ctx)`、LIFO `ctx.effect` 清理、默认 `safe` 模式感知、`ctx.logger`、纯异步预加载桥、自适应 QQNT 亮/暗色渲染面板 |
| [`echo-bot-milky/`](./echo-bot-milky) | 外部客户端 / **`bot`** | 纯 Node 22+ **可选兼容协议 Milky v1.3.0** HTTP + WebSocket/SSE 客户端（环境变量 `Y7NT_URL`/`Y7NT_TOKEN`、指数退避重连、回声处理、`SIGINT` 优雅退出）。*新建 Bot 场景推荐官方插件仓库 `psenY/Y7NT-Plugins` 中的 `y7nt-bot-onebot11`（OneBot v11）。* |
| [`native-event-plugin/`](./native-event-plugin) | `headless` 或 `gui` / **`bot`** | `ctx.native.hub.subscribeService`、`AccountIsolateStore`、带鉴权的 `ctx.router` HTTP 路由，以及在 `safe` 模式下 `ctx.native`/`ctx.router` 未挂载时的安全降级 |

## 验证全部示例

在 Y7NT 仓库根目录执行：

```bash
node --test examples/examples.test.mjs
```

测试套件会验证：

1. 每个 `manifest.json` 均通过 `@y7nt/core` `validateManifest()` 并严格符合 `MANIFEST_VNEXT_JSON_SCHEMA`（`additionalProperties: false`）。
2. 每个 `.mjs` 文件均通过 Node 语法检查（`node --check`）。
3. `hello-gui-plugin` 与 `native-event-plugin` 可在 `@y7nt/sdk/testing`（`createMockPluginContext`）下正常激活、处理事件/路由并干净卸载。
4. `echo-bot-milky` 正确构建请求 URL、鉴权头、SSE 帧、重连退避延迟与回声载荷，且不含任何硬编码令牌。

## 安全模式提醒

- **`safe`（GUI 默认模式）：** 不挂钩 `wrapper.node`（`ctx.native`），且开放 `0` 个 TCP 端口（`ctx.router` 未挂载）。像 `hello-gui-plugin` 这类标准权限 GUI 插件可开箱即用。
- **`bot`（显式启用 / Headless 模式）：** 运行 `native-event-plugin` 或配合 `echo-bot-milky` 使用可选兼容协议 `@y7nt/bot-milky` 时，需通过 `securityProfile: "bot"`、`mode: "headless"` 或 `Y7NT_SECURITY_PROFILE=bot` 显式开启。

## 许可证

MIT — 详见仓库根目录 [LICENSE](../LICENSE)。

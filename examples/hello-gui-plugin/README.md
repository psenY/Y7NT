# Hello GUI 示例插件

面向默认 `safe` 模式、零外部依赖的最小 Y7NT GUI 插件模板。

## 文件说明

| 文件 | 用途 |
| --- | --- |
| [`manifest.json`](./manifest.json) | Manifest vNext（`manifestVersion: 2`，`engines.y7nt: ">=0.8.0"`），声明 `permissions`（均为标准权限，无需额外授权）、`services` 与 `configSchema` |
| [`main.mjs`](./main.mjs) | `activate(ctx)` 生命周期、LIFO `ctx.effect` 清理、`safe` 模式感知、`ctx.logger.child`、声明式设置页与定向 `ctx.electron.ipc.observe` |
| [`preload.mjs`](./preload.mjs) | 纯异步 `contextBridge` IPC 桥（零 `XMLHttpRequest`、零 `ipcRenderer.sendSync`） |
| [`renderer.mjs`](./renderer.mjs) | 复用 QQNT CSS 变量（`--brand_standard`、`--fill_light_primary`、`--border_secondary`、`--text_primary`、`--text_secondary`、`--bg_bottom_light`）的自适应亮/暗色面板 |

> **关于 Manifest vNext 能力声明：** 在 Y7NT Manifest vNext（`MANIFEST_VNEXT_JSON_SCHEMA`，`additionalProperties: false`）中，宿主能力声明于 `permissions`（服务依赖声明于 `services`），不使用单独的 `capabilities` 字段。

## 默认 `safe` 模式行为

本示例仅请求**标准权限（无需额外授权）**，可在默认 `securityProfile: "safe"` 下直接运行：

- 不接触 `ctx.native`（`wrapper.node`）。
- 不在 `ctx.router` 挂载任何路由或开放端口。
- 仅定向观察 `IPC_DOWN_2`，不使用通配符 `"*"` 拦截。
- 不使用 `setInterval` 轮询定时器。

## 运行测试

```bash
node --test examples/examples.test.mjs
```

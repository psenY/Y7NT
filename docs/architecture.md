# 五层架构总览

Y7NT 采用**五层模块化 monorepo 架构**，严格解耦宿主生命周期仲裁、原生内核集成、插件沙箱与协议/兼容扩展。

```mermaid
flowchart TD
    L4A["Layer 4: @y7nt/compat-liteloader-v4<br/>(LLQQNT v4 + Range/Zip/Slug 加固 + ipc_interceptor)"]
    L4B["Layer 4: psenY/Y7NT-Plugins（6 个官方插件仓库 vNext 插件）<br/>(主力首选 y7nt-bot-onebot11 + 5 个标准/扩展权限插件)"]
    L4C["Layer 4: @y7nt/bot-milky（可选兼容协议）& examples/"]
    L3["Layer 3: 插件运行时、@y7nt/sdk、@y7nt/plugin-market、@y7nt/daemon & @y7nt/cli<br/>(三级 PermissionManager、双轨加载器、双源商店、SSE/WS 路由)"]
    L2["Layer 2: Electron 40+ 宿主仲裁层<br/>(UnifiedPreloadRegistry、零通配符 compat-ipc、三标签页设置面板)"]
    L1["Layer 1: NTQQ 原生内核 Hook<br/>(dlopen 拦截、WeakMap 中继、多播中心、选择性内核激活)"]
    L0["Layer 0: Boot & Guard 启动守卫层<br/>(BootstrapAdapter、Profile 隔离、QQEX 守卫、BootLogger 2 MB 轮转)"]

    L4A --> L3
    L4B --> L3
    L4C --> L3
    L3 --> L2
    L3 --> L1
    L2 --> L0
    L1 --> L0
```

## 层级汇总

| 层级 | 包 / 路径 | 核心组件 |
| --- | --- | --- |
| **Layer 0 — Boot & Guard** | `@y7nt/core` (`boot/`, `launcher/runtime-state.ts`) | `BootstrapAdapter`、Profile 隔离、`QQEX.exe` 守卫、更新监测、`BootLogger`（2,000 行缓冲 + 2 MB `.1` 轮转）。 |
| **Layer 1 — Native Kernel Hook** | `@y7nt/core` (`native/`) | 纯 JS `process.dlopen` 拦截（仅在已授权 `内核权限` 插件或 `bot` 模式下选择性激活）、HMR 安全 `WeakMap` 中继、引用计数多播中心、`AccountIsolateStore`（`writeGeneration` 守卫）、`onSessionOffline` 缓存清理。 |
| **Layer 2 — Electron 40+ Arbiter** | `@y7nt/core` (`electron/`, `launcher/`) | `UnifiedPreloadRegistry`、`LOCAL_SCHEME_PRIVILEGES`（`corsEnabled: true`）、零通配符 `compat-ipc` + `IpcPacketPredicate`、`settings-ui-compact`、懒加载三标签页 `y7nt://internal/settings-ui.js`（`107,797 B` raw / `29,128 B` gz）、动态 `setBackgroundThrottling`。 |
| **Layer 3 — Plugin Runtime, Market, Daemon & CLI** | `@y7nt/sdk`, `@y7nt/core` (`runtime/`, `bridge/`), `@y7nt/plugin-market`, `@y7nt/daemon`, `@y7nt/cli` | Manifest vNext（防原型污染）、三级 `PermissionManager`（`configs/y7nt-permissions.json`）、vNext+v4 双轨加载器、`replaces` 冲突检查、双源商店（ETag、GitHub 镜像预设与失败自动回退、每日静默检查、强制 SHA-256 校验）、`PluginContext`、`ctx.effect` LIFO 清理、滑动窗口 `HDRHistogram`、有界 `PluginWatchdog`（`maxPlugins = 256`）、HTTP/SSE/WS 回环路由、UDS/Named-Pipe 守护进程、完整 CLI。 |
| **Layer 4 — Extensions & Protocols** | `@y7nt/compat-liteloader-v4`, `psenY/Y7NT-Plugins`, `@y7nt/bot-milky`, `examples/` | Slug/ZIP/拓扑/Range 加固的 LLQQNT v4 适配层、**6 个官方插件仓库 Manifest vNext 插件**（以 **`y7nt-bot-onebot11` OneBot v11** 为主力首选）、可选兼容 Milky v1.3.0 插件（**42 actions**、**12 events**、SSE `/event`、加固 WS/Webhooks）与 3 个可运行示例。 |

## Layer 0 — 启动与守卫层（`@y7nt/core/boot`）

- **`BootstrapAdapter`**：通用宿主入口接口，将 Y7NT 与具体启动机制解耦；公开仓库绝不含二进制补丁器或签名绕过。
- **进程守卫**：区分 QQNT 主桌面进程与辅助进程（如 `QQEX.exe --loadapp=exApp`），确保钩子与运行时仅挂载到目标进程。
- **Profile 隔离**：分离插件代码、全局持久化数据、配置、日志、缓存以及按账号隔离的存储（`<profile>/accounts/<sanitized-uin>/`）。
- **缓冲轮转启动日志（`BootLogger`）**：异步批量 `fs.promises.appendFile` 写入，缓冲上限 `2,000` 行，单文件上限 `2 MB`（轮转为 `.1`），在 `beforeExit`/`exit`/`dispose()` 时同步落盘。
- **更新监测**：平滑感知版本变化，不篡改安装目录二进制文件。

## Layer 1 — 原生内核 Hook 层（`@y7nt/core/native`）

默认 GUI `safe` 模式下**完全不激活**，仅在 `securityProfile === "bot"` 或存在已授权 `内核权限` 插件时启用：

- **纯 JS `process.dlopen` 拦截器**：按文件名匹配 `wrapper.node`（`path.basename(filename).toLowerCase() === "wrapper.node"`），不依赖脆弱的 RVA 或硬编码哈希；每个监听器具备独立 `onError` 隔离。
- **HMR 安全中继**：在 `globalThis[Symbol.for("y7nt.nativeRelay")]` 上以 `WeakMap` 保存包装状态与 `inboundSlotsByTarget`，支持热重载重绑 `onEngine`/`onSession` 回调。
- **引用计数多播中心**：每个 `(service, listenerClass)` 最多注册**一个**原生 `NodeIKernel*Listener`；支持原型链方法订阅、`Buffer` / `Uint8Array` **零拷贝**透传、`addFn.call` 异常回滚、`rawService` 变更时在 `syncNativeListeners()` 自动重挂，引用计数归零时自动注销。
- **服务代理与会话生命周期**：防范重复 `initWithDeskTopConfig()` / `session.init()` 调用（绝不缓存失败或非零错误码结果）；在 `onSessionOffline` 时清空 `serviceCache` 并触发 `lifecycle.onLogout`/`onSessionDestroyed`；处理同 UIN 重新登录重置；为 `initObservers`/`offlineObservers` 提供注销函数。
- **双层来源桥与 `AccountIsolateStore`**：通过 `AsyncLocalStorage` 传播 `{ origin, correlationId }` 消除自回环；`isolate.ts` 使用 `writeGeneration` 守卫防止异步落盘覆盖并发写入，并在 `dispose()` 同步刷新脏数据。
- **原始协议辅助模块（`raw-protocol.ts`）**：封装 `sendSSORequest`、`sendMsfRequest`、`sendSsoCmdReqByContend` 及回包/推送监听，并带 Djinni `argc` 守卫（`args.length >= expectedArgc`）。

## 分进程守护进程（`@y7nt/daemon`）

可选的跨进程运行模式（`Y7NT_DAEMON=1` + `y7nt daemon start|status|stop`），将 Layer 3 置于 `QQ.exe` 进程之外：

- **传输与帧格式（`packages/daemon/src/transport.ts`）：**
  - Windows Named Pipe（`\\.\pipe\y7nt-daemon-<sha256-12>`）或 POSIX UDS（`<profile>/.cache/y7nt-daemon.sock`），目录 `0o700`、socket `0o600`，unlink 前执行 PID + 实时连接存活探测。
  - 9 字节二进制帧头 `[1B type][4B uint32BE metaLen][4B uint32BE bodyLen][metaUTF8][rawBinaryBody]`，支持 `FRAME_JSON (0x01)`、`FRAME_BINARY (0x02)`（零 Base64，`writeFrameVectored` `cork`/`uncork`）及 `FRAME_FILE_REF (0x03)`（`isValidFileRef()` 拒绝 NUL 与 `..`）。
  - 强制限制 `maxFrameBytes`（默认 `32 MiB`）、`maxMetaBytes`（默认 `1 MiB`，`JSON.parse` 前检查）、认证前解码上限（`64 KiB`）与 `maxConnections`（默认 `64`）。
- **安全校验**：强制 CSPRNG 握手令牌并通过 `crypto.timingSafeEqual` 验证，原子写入 `<profile>/configs/y7nt-daemon.json`（POSIX `0o600`），绝不写入日志或 `DaemonStatus`。
- **多 QQ 实例注册表**：按 `instanceId` 与 `uin` 管理多个 QQ 瘦桥（`@y7nt/core/bridge`），经 `AsyncLocalStorage` 路由 `native.invoke`、`native.getLoginInfo`、`ipc.emit`、`bridge.ping` 与 `milky.execute`。
- **高可用瘦桥（`@y7nt/core/bridge`）：** 持续指数退避 + 抖动重连、`connectingPromise` 并发锁、心跳看门狗、处理 `handshake_ack` 后粘包帧，以及对超大或不可序列化（`Map`/`BigInt`/循环引用）负载的柔性降级；启动不可达时自动回退至进程内模式。
- **零重启 QQ HMR 与优雅关停：** 关闭服务端前先清理守护进程状态文件，并带 `shutdownTimeoutMs`（默认 `5 s`）与 unref 兜底退出。

## Layer 2 — Electron 40+ 宿主仲裁层

- **`UnifiedPreloadRegistry`**：按稳定 ID 管理宿主、QQNT 与插件预加载脚本，在任意传统 `setPreloads()` 调用后自动恢复受管项。
- **精简懒加载预加载包（`preload-bundle.ts`）：** 空懒加载包为 **`9,870 B`**（7 插件实测 **`32,390 B`**），零同步 XHR、零 `sendSync`，支持默认值/`_PP` 省略、前缀编码、扩展轻量窗口守卫（`location.search`、`document.title`、`devtools://`、`image-viewer`、`media-viewer`）、隐藏窗口延后注入以及字节/SHA-256 跳过写入。
- **Ready 前协议权限合并：** 在 Electron `ready` 前合并 `local://`（`corsEnabled: true`）与 `y7nt://`（`bypassCSP`, CORS）；`y7nt://internal/settings-ui.js` 通过 `lazyVirtualAssets` 异步按需读取，避免常驻约 114 KB 堆内存。
- **零通配符 `compat-ipc` 与 `IpcPacketPredicate`：** `anyList` 与 `cmdMap` 为空时仅注册定向频道监听器（按需自动升降级）。`IpcPacketPredicate` 在 `AsyncLocalStorage.run`、`Set`、`Date.now()`、`slice()` 与 `Object.freeze()` **之前**完成过滤。
- **窗口追踪器与动态节流：** O(1) `getById`/`getByWebContentsId` 查询且不持有已销毁句柄；在 `dom-ready`/`did-navigate`/`did-navigate-in-page` 上动态评估节流：`main`/`chat`/`tray-notification`/`tray-menu` 始终保持 `setBackgroundThrottling(false)`，仅对 `settings`/`image-viewer`/`devtools`/`login`（且未显式传入 `webPreferences.backgroundThrottling: false`）执行节流，对 `other` 窗口池保留 QQNT 原生配置。
- **压缩三标签页设置面板（`settings-ui-compact.ts`）：** 零依赖 ES2020 tokenizer 压缩 + Shadow DOM 样式压缩（**`107,797 B` raw / `29,128 B` gz**），提供 **`Y7NT 信息`**、**`插件管理`** 与 **`插件商店`**，涵盖权限提示徽标与授权弹窗、`replaces` 冲突一键禁用、声明式 `configSchema` 表单、拖拽安装、键盘导航（`/`、`Esc`）、无障碍弹窗、富插件卡片（含实时 `慢调用` 告警）与脱敏 `复制诊断信息`。

## Layer 3 — 插件运行时、`@y7nt/sdk`、`@y7nt/plugin-market` 与 `@y7nt/cli`

- **Manifest vNext（`manifestVersion: 2`）：** Draft 2020-12 JSON Schema，涵盖 `engines`、`mode`（`gui` | `headless`）、`platforms`、`entry`、`schemes`、`permissions`、`category`、`replaces`、`securityProfile`、`services`（`provides`/`required`/`optional`）与 `configSchema`。
- **三级 `PermissionManager`（`runtime/permission-manager.ts`）：** 原子持久化 `<profile>/configs/y7nt-permissions.json`（`schemaVersion: 1`），区分 `标准权限（无需额外授权）`、`扩展权限` 与 `内核权限`，管控 `待授权`/`需重审` 与选择性内核激活。
- **内置插件商店（`@y7nt/plugin-market`）：** 支持官方插件仓库 `psenY/Y7NT-Plugins`（`registry.json`）与社区 LLQQNT v4 双源、强制 HTTPS、ETag/TTL 缓存（`y7nt-market-cache.json`，`6 h`）、GitHub 加速镜像预设与失败自动回退、每日静默更新检查（`y7nt-market.json`，`24 h`）、`replaces` 冲突检测及强制 SHA-256 校验安装。
- **`PluginContext` 与 `ctx.effect`：** 提供 `paths`、`logger`（O(1) 环形缓冲 `LogStore`）、`config`（`randomUUID()` 异步原子写）、`services`、`electron`、`native`、`router`、`isolate(accountId, uid?)`、`effect(dispose)`（LIFO 卸载）与 `getMetrics()`。
- **单一本地 HTTP/SSE/WS 路由：** 严格绑定 `127.0.0.1`，采用固定 32 字节 SHA-256 摘要 `crypto.timingSafeEqual` Bearer 鉴权、流式 `413` 限制与超时配置；挂载 `/api/plugins/<id>`（含 `sse()` / `SseConnection`）及 `/ws/plugins/<id>`（RFC 6455 `ping`/`pong`/`onPong`/`bufferedAmount`/`readyState`；`safe` 模式下禁用）。
- **性能剖析与有界看门狗：** 基于 `perf_hooks.monitorEventLoopDelay` 的滑动窗口 `HDRHistogram`（默认 `60 s`，保留 `bootMax`）；慢调用自动限流（连续 5 次 `> 25 ms`，冷却 `30 s`）；`PluginWatchdog` 上限 `maxPlugins = 256`。
- **统一 CLI（`@y7nt/cli`）：** `init`、`doctor --profile`、`status`、`config`、`logs`（脱敏）、`plugin list|enable|disable|permissions|grant|revoke|install|remove|audit`（支持 `official/<id> --mirror --registry`）、`link`/`unlink`、`migrate`、`launch --zero-disk` 与 `daemon start|status|stop`。

## Layer 4 — 扩展与协议适配层

- **`@y7nt/compat-liteloader-v4`：** 解析 `manifest_version: 4` 插件，提供 `isSafePluginSlug()`、语义化版本去重、依赖拓扑警告、加固 ZIP 解压、`resolveRealPathWithAncestors()` 越界防护、`local://` `Range`（`206`/`416`）/`HEAD`/扩展媒体 MIME、`ShadowRoot.host` 遍历的 `vue-hook` 以及净室 `ipc_interceptor`。
- **`psenY/Y7NT-Plugins`（6 个官方插件仓库 Manifest vNext 插件）：** **`y7nt-bot-onebot11`**（`bot` / `内核权限` —— 主力首选 **OneBot v11** Bot 插件，挂载路径 `/plugins/y7nt-bot-onebot11/api/onebot/v11/:action` 与 `/ws/plugins/y7nt-bot-onebot11/ws`）、`y7nt-essentials`（`扩展权限`）、`y7nt-anti-recall`（`扩展权限`）、`y7nt-style-studio`（`标准权限（无需额外授权）`）、`y7nt-devtools`（`标准权限（无需额外授权）`）与 `y7nt-utilities`（`扩展权限`）。
- **`@y7nt/bot-milky`：** 可选兼容 **Milky v1.3.0** Bot 协议插件（5 大分类共 **42 个 action**、10 种消息段、**12 类去重事件**、SSE `/event`、WS ping/pong/背压、UIN→`uid` 解析以及带限流重试的 HTTP Webhooks）。

## 零依赖约束

每个 `@y7nt/*` 包均保持**零外部运行时依赖**（仅限 Node.js 22/24 内置模块与 `@y7nt/*` 工作区包），通过以下指令自动校验：

```bash
npm run audit:compliance
```

该脚本自动拦截禁止的二进制产物（`.dll`、`.exe`、`.node`、`.so`、`.dylib`）、代理 DLL 文件名、传染性协议（`GPL`、`LGPL`、`AGPL`）及外部运行时依赖。

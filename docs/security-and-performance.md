# 安全模式与性能架构（Y7NT v0.10.2）

Y7NT 默认采用严格的 **`safe` 安全模式**，并结合**三级权限管理器**（`标准权限（无需额外授权）` / `扩展权限` / `内核权限`，支持升级需重审与选择性内核激活）、强制 SHA-256 校验的官方插件仓库商店（`@y7nt/plugin-market`）、带 `IpcPacketPredicate` 的零通配符 O(1) IPC 快速路径、懒加载虚拟化的**三标签页设置面板**（`settings-ui-compact.ts`）、动态窗口节流、有界内存结构以及实时插件性能监控。

---

## 1. 坦诚的风险声明（不做虚假承诺）

任何第三方加载器、主题引擎或客户端修改工具都无法在专有桌面软件上诚实承诺「**100% 零封号风险**」。账号风控策略完全由软件厂商控制且不透明。

Y7NT 能够承诺的是**尽可能缩减技术暴露面**，并对每种模式实际触及与未触及的能力保持完全透明。

### 本地只读静态扫描摘要（`QQNT 9.9.33-51728`）

对本地 `QQNT 9.9.33-51728` 安装文件执行只读字符串扫描的结果如下：

| 模式 | 命中数 | 备注 |
| --- | ---: | --- |
| `LiteLoader` | **0** | 扫描的二进制中未出现引用 |
| `IpcInterceptor` | **0** | 扫描的二进制中未出现引用 |
| `NapCat` | **0** | 扫描的二进制中未出现引用 |
| `Chronocat` | **0** | 扫描的二进制中未出现引用 |
| `QWQNT` | **0** | 扫描的二进制中未出现引用 |
| `getPreloadScripts` | **0** | 扫描的二进制中未出现引用 |
| `o3` (`major.node`) | **953** | 原生安全/遥测模块中存在 |
| `o3` (`QQNT.dll`) | **751** | 核心原生模块中存在 |

> **结论：** 尽管在该版本的静态扫描中未观察到加载器名称字符串黑名单，QQNT 内部的原生遥测模块（`o3`）依然处于活跃状态。挂钩 `wrapper.node`、开启本地控制端口或执行自动化协议操作始终比纯被动 UI 定制具有更高的行为/启发式风险。

---

## 2. `safe` 与 `bot` 安全模式对比

| 能力 | `safe`（GUI 默认） | `bot`（显式启用 / Headless） |
| --- | --- | --- |
| `process.dlopen` / `wrapper.node` 拦截 | **禁用（零接触）** | 启用（影子代理） |
| 本地 HTTP/SSE/WS Bearer 路由（`127.0.0.1`） | **禁用（0 TCP 端口）** | 启用（随机或指定端口，SHA-256 `timingSafeEqual`，流式 `413` 限制） |
| Bot 协议插件（如 `y7nt-bot-onebot11` 或可选 `@y7nt/bot-milky`） | **不挂载** | 启用或经用户显式授权 `内核权限` 后选择性激活 |
| `@y7nt/daemon` 分进程瘦桥 | **跳过** | 在 `Y7NT_DAEMON=1` 时启用 |
| 常驻通配符 `"*"` `onSessionInitComplete` 观察器 | **跳过** | 启用（首次 `emitLogin` 后自动卸载） |
| Electron 40 预加载与协议仲裁 | 启用（`local://`、`y7nt://`、`corsEnabled: true`） | 启用（`local://`、`y7nt://`、`corsEnabled: true`） |
| LLQQNT v4 UI/主题插件与设置面板 | 按需懒加载启用 | 按需懒加载启用 |
| 零通配符 IPC 快速路径 + `IpcPacketPredicate` | 启用（`auditPassThrough: false`） | 启用（`auditPassThrough: false`） |
| 事件循环与单插件性能剖析器 | 启用（默认开启慢调用自动限流） | 启用（默认开启慢调用自动限流） |

### 徽标展示与第三方插件安全策略

- Y7NT 默认**不给**普通插件或第三方 LLQQNT v4 插件贴「安全」背书徽标；
- 仅在需要额外权限（`扩展权限`、`内核权限`、`待授权`、`需重审`）或检测到具体风险/问题（`已归档`、`setInterval`、`sendSync`、`.node`、`冲突`、`慢调用`）时展示提示徽标；
- 对于仅声明基础能力的插件，权限栏明确注明「**标准权限（无需额外授权）**」。

### `securityProfile` 解析优先级

1. 显式传入的 `options.securityProfile`（`"safe"` 或 `"bot"`）
2. 环境变量 `Y7NT_SECURITY_PROFILE`（`"safe"` 或 `"bot"`）
3. 显式 Bot 意图标记（`mode === "headless"`、`enableMilky: true`、`dlopenTarget !== undefined`、`Y7NT_ENABLE_NATIVE=1`、`Y7NT_ENABLE_MILKY=1` 或 `Y7NT_DAEMON=1`）→ `"bot"`
4. 持久化配置 `<profile>/configs/y7nt-config.json` 中的 `securityProfile`
5. 默认值：**`"safe"`**

持久化配置示例（`<profile>/configs/y7nt-config.json`）：

```json
{
  "securityProfile": "safe",
  "perfBoost": true,
  "autoThrottleSlowPlugins": true,
  "rendererCssBoost": false
}
```

以上四个选项均可在设置面板的 **性能与安全策略** 卡片中调整，或通过 **`y7nt config list|get|set|reset --profile <dir>`** 修改（开启 `securityProfile: "bot"` 时 CLI 会输出显式风险提醒）；更改 `securityProfile` 或 `perfBoost` 后需重启 QQ 生效。

---

## 3. 性能工程与实测基准

以下数据均实测自 `v0.10.2` 测试套件（`packages/core/test/perf-benchmark.test.mjs`、`packages/core/test/settings-ui.test.mjs`、`packages/core/test/launcher.test.mjs`、`scripts/bundle-size-summary.mjs`）：

### IPC 热路径与零通配符谓词

| 基准项 | 实测结果 | 预算 / 说明 |
| --- | ---: | --- |
| 未命中快速路径（`10,000` 次 `wc.send`，`auditPassThrough: false`） | **`1.17 ms`**（`0.12 µs/packet`） | 预算 `< 50 ms`，0 审计分配 |
| 50 插件 / 100 `cmdName` 压测（`10,000` 混合包，1,000 命中） | **`5.78 ms`**（`0.58 µs/packet`） | 预算 `< 150 ms`（v0.6.0 为 `11.70 ms`），0 丢包/损坏 |
| 空预加载模板（`buildPreloadBundleCode({ entries: [] })`） | **`2,241 B` raw / `844 B` gz** | 由 `scripts/bundle-size-summary.mjs` 实测 |
| 压缩三标签页设置面板（`settings-ui-compact.ts`） | **`124,754 B` raw / `34,902 B` gz** | 含 `Y7NT 信息`/`插件管理`/`插件商店`、悬浮 Toast 通知栈、权限弹窗与 `configSchema` 表单 |

核心优化手段：
- **零通配符 `compat-ipc`：** `anyList` 与 `cmdMap` 为空时仅注册按频道定向的监听器（随监听变化自动升降级）。
- **零分配 `IpcPacketPredicate`：** 在 `AsyncLocalStorage.run`、`new Set()`、`Date.now()`、`slice()` 与 `Object.freeze()` 之前先行过滤。
- **单监听器快路径：** `session.emit` 对单个监听函数跳过数组分配；`compat-ipc` 在清理时避免克隆 Map；环形审计缓冲区为 O(1) 索引并在 `dispose()` 时释放。

### 预加载包、懒加载设置面板与窗口节流

- **懒加载 `y7nt://internal/settings-ui.js`：** 仅在打开设置路由时经 `lazyVirtualAssets` 异步读取，消除约 114 KB 的常驻堆内存占用。
- **零依赖 ES2020 tokenizer 压缩器（`settings-ui-compact.ts`）：** O(n) 词法级移除注释、空行与多余空白，完整保留正则、模板字符串与 ASI 语义。
- **跳过冗余写入与瘦身编码：** 默认字段省略、前缀编码、字节比对与 SHA-256 跳过写入。
- **扩展轻量窗口守卫：** 对 `location.search`、`document.title`、`devtools://`、`image-viewer`、`media-viewer` 跳过重型注入；隐藏窗口（`document.visibilityState === "hidden"`）延后初始化批次。
- **动态 `setBackgroundThrottling`：** 在 `dom-ready`/`did-navigate`/`did-navigate-in-page` 上根据窗口角色动态设置：`main`/`chat`/`tray-notification`/`tray-menu` 始终保持 `setBackgroundThrottling(false)`，确保托盘消息浮窗与菜单正常完成首次绘制和尺寸上报；仅对 `settings`/`image-viewer`/`devtools`/`login` 且未显式声明 `webPreferences.backgroundThrottling: false` 的窗口启用节流，对 `other`（预热窗口池/`lightWindow`/`hiddenWindow`/音视频通话等）保留 QQNT 原生设置。
- **非裁剪 `rendererCssBoost`：** 可选极简 CSS 加速采用非裁剪的 `contain: style;`（取代早期可能裁剪浮层/下拉菜单的 `contain: layout style;`）。

### 有界内存、异步 I/O 与实时性能剖析

- **`BootLogger` 日志轮转（`runtime-state.ts`）：** 异步批量写入，缓冲上限 **`2,000` 行**，单文件上限 **`2 MB`**（轮转为 `.1`），退出或销毁时同步落盘。
- **异步原子配置与隔离存储：** `plugin-manager.ts` 与 `isolate.ts` 使用 `randomUUID()` 临时文件 + 原子重命名，`isolate.ts` 附带 `writeGeneration` 守卫防止并发写入丢失脏标记。
- **滑动窗口 `HDRHistogram`（`perf-profiler.ts`）：** 基于 `perf_hooks.monitorEventLoopDelay({ resolution: 20 })`，按 `windowMs`（默认 `60,000 ms`）轮转并保留 `bootMax`。
- **慢调用自动熔断：** 开启 `autoThrottleSlowPlugins` 后，连续 **5 次慢调用（`> 25 ms`）** 将临时限流并在 **30 s** 后自动恢复；插件卡片提前显示 `慢调用 N/5` 预警。
- **有界 `LogStore` 与 `PluginWatchdog`：** O(1) 环形缓冲；`PluginWatchdog` 最多跟踪 `256` 个插件状态。
- **协议资源服务：** 有界 LRU realpath 缓存（`maxEntries = 512`, `ttlMs = 30_000 ms`）、异步 `fs/promises` 读取、`Range`（`206`/`416`）/`HEAD` 以及超过 `256 KB` 文件的 `Readable.toWeb` 流式响应。

---

## 4. QQNT 本地安全提速建议

以下建议**不触及任何 QQ 协议**，保持最低暴露面：

1. **桌面 GUI 日常使用保持 `securityProfile: "safe"`。** 如需运行 Bot，建议使用独立 Headless Profile 或显式启用 `bot` 模式/按需授权 `y7nt-bot-onebot11`。
2. **保持 `perfBoost: true`。** 让轻量/隐藏窗口跳过或延后重型注入，同时保持 `main`/`chat`/`tray-notification`/`tray-menu` 与 `other` 原生窗口不被强制节流，仅对 `settings`/`image-viewer`/`devtools`/`login` 按需开启 Chromium `setBackgroundThrottling(true)`。
3. **保持 `autoThrottleSlowPlugins: true`。** 防止异常第三方 UI 插件拖慢 QQ 主线程。
4. **按需开启 `rendererCssBoost`（默认 `false`）。** 仅在 `main`/`chat` 窗口应用非裁剪的 `contain: style;`；若个别主题出现布局异常请立即关闭。
5. **善用诊断命令：** 定期运行 `y7nt doctor`、`y7nt status`、`y7nt logs` 与 `y7nt plugin audit`，核查 `<profile>/configs/`、`securityProfile`、守护进程状态、脱敏启动日志与插件风险项。

# 兼容性矩阵

> 对应 Y7NT **`v1.1.0`（插件热重载正式版）**：**7 个工作区包**（含 `@y7nt/plugin-market`）、**`HotReloadCoordinator` 原子热重载协调器**、**零预加载 Manifest vNext 架构**（`ipcChannels` + 隔离世界能力注入 + `y7nt://plugins/<id>/`，官方 5 款 GUI 插件精简 **`26,857 B` / `26.23 KiB`** `preload.cjs`）、**4 码 `待重启` 分类与逐卡片「热重载」**、`y7nt plugin reload` / `y7nt dev --watch`、**三标签页设置面板（`136,298 B` / `133.10 KiB` raw，`40,543 B` / `39.59 KiB` gz；空懒加载 `preload` `11,684 B` / `11.41 KiB` raw）**、配套官方插件仓库 **`psenY/Y7NT-Plugins`**（**6 个 Manifest vNext 插件 `1.1.0`**，以 **`y7nt-bot-onebot11`** 为主力首选）；经 **301/301** Y7NT 测试、**91/91** `Y7NT-Plugins` 测试、**9/9** 50 周期浸泡泄漏门禁（`.cjs +997.7 KiB`、`.mjs +1,141.4 KiB`、监听器/句柄/定时器净增 `0`）与 **`39.1 ms`** 6 插件批量热重载实测验证。

## 运行时与平台支持

| 组件 | 版本 / 目标 | 状态 |
| --- | --- | --- |
| **Node.js** | `>= 22.0.0`（Node 22 LTS 与 Node 24） | 支持 |
| **Electron** | `40+`（`registerPreloadScript` / `getPreloadScripts`） | 目标环境并已提供模拟测试（`MockElectron40Session`） |
| **QQNT** | `9.9.33-51728`（基线参考） | 目标环境（按文件名匹配 `dlopen`，不依赖硬编码偏移） |
| **Windows (`win32`)** | Windows 10 / 11 (x64) | 支持（`install.ps1`、注册表 QQNT 自动探测、Named Pipe 守护进程、`local:///` 编码、`ZipFile` 安装） |
| **Linux (`linux`)** | x64 / arm64 | 支持（`install.sh`、`/opt/QQ` / `/usr/share/qq` / Flatpak 自动探测、POSIX UDS `0o700`/`0o600`） |
| **macOS (`darwin`)** | x64 / arm64 | 设计支持（`install.sh`、`/Applications` 与 `~/Applications` 探测、POSIX UDS 与 `resolveRealPathWithAncestors`） |

## 工作区包与特性矩阵（7 个包）

| 包名 | 许可证 | 外部运行时依赖 | 核心能力 |
| --- | --- | --- | --- |
| `@y7nt/sdk` | MIT | `0` | Manifest vNext Schema（`category`、`replaces`、`securityProfile`）、三级权限辅助函数、`SseConnection`/`SseRouteOptions`/可选 `sse?`、守护进程线协议类型、Mock 测试工具 |
| `@y7nt/core` | MIT | `0` | 启动层、`safe`/`bot` 模式（`safe` 0 TCP / 0 `wrapper.node`）、`HotReloadCoordinator`、零预加载 `y7nt://plugins/<id>/` 显式路由（`realpath`/ADS/`no-store`/`?hmr=`）、`copyRouterToken`、三级 `PermissionManager`（含 `deleteGrant`）、`registerHostService` 与 `y7nt:perf`、vNext+v4 双轨加载器、4 码 `待重启` 与 `relaunchQQ`、零通配符 IPC + `IpcPacketPredicate`、压缩**三标签页设置面板（`133.10 KiB` raw / `39.59 KiB` gz）**、空懒加载 `preload`（**`11.41 KiB` raw**） |
| `@y7nt/plugin-market` | MIT | `0` | 双源注册表（官方插件仓库 `psenY/Y7NT-Plugins` + 社区 LLQQNT v4）、15 分钟 ETag/TTL 缓存与 `no-store` 强制刷新、GitHub 加速镜像预设/自动回退、`main`→`master` 404 回退、`ERR_NOT_ZIP` 代理错误页识别、解包前 `manifest.json` 校验与回滚、每日静默更新检查、强制 SHA-256 校验 |
| `@y7nt/compat-liteloader-v4` | MIT | `0` | Manifest v4、`isSafePluginSlug`、`compareSemver` 去重、拓扑警告、`Range`/`HEAD`/扩展 MIME `local://`、`ipc_interceptor`、`ShadowRoot` `vue-hook` |
| `@y7nt/bot-milky` | MIT | `0` | 可选兼容协议 **Milky v1.3.0**：5 大分类 **42 个 action**、10 种消息段、**12 类去重事件**、**SSE `/event`**、WS ping/pong/背压、UIN→`uid` 解析、加固 Webhooks |
| `@y7nt/daemon` | MIT | `0` | Named-Pipe/UDS（`0o700`/`0o600`）、`timingSafeEqual` 鉴权、`maxMetaBytes`/`maxConnections`、`FRAME_BINARY`/`FRAME_FILE_REF`、多 QQ 路由、结构化 `daemon.reloadPlugin` |
| `@y7nt/cli` | MIT | `0` | `setup`、`init`、`doctor [--fix|--strict|--profile]`、`status`、`config`、`logs`（脱敏）、`plugin list\|enable\|disable\|reload\|permissions\|grant\|revoke\|install [official/<id>]\|update\|remove\|audit`、`dev --watch`、`market list`、`link`/`unlink [--force]`、`migrate`、`launch --zero-disk`、`daemon start\|status\|stop` |
| `examples/` | MIT | `0` | 3 个可运行示例（`hello-gui-plugin`、`echo-bot-milky`、`native-event-plugin`）+ `npm run test:examples` |

## GitHub 访问方式与镜像预设兼容性

| 访问方式 | 预设值 | 前缀 URL | 自动回退策略 | SHA-256 校验 |
| --- | --- | --- | --- | --- |
| **直连 GitHub** | `direct` | *(无前缀)* | 默认开启，网络错误/超时/`5xx`/`408`/`429`/`ERR_NOT_ZIP` 时自动尝试预设 | 官方插件仓库与便携发布包强制校验（失败即终止） |
| **`gh-proxy` 加速** | `gh-proxy` | `https://gh-proxy.com/` | 支持作为主选或回退目标 | 官方插件仓库与便携发布包强制校验（失败即终止） |
| **`ghfast` 加速** | `ghfast` | `https://ghfast.top/` | 支持作为主选或回退目标 | 官方插件仓库与便携发布包强制校验（失败即终止） |
| **`ghproxy.net` 加速** | `ghproxy-net` | `https://ghproxy.net/` | 支持作为主选或回退目标 | 官方插件仓库与便携发布包强制校验（失败即终止） |
| **自定义镜像前缀** | `--mirror https://your-proxy.example/` | 用户指定的 `https://` 前缀 | 仅允许 `https://`（回环测试允许 `http://`）；失败时按配置回退 | 官方插件仓库与便携发布包强制校验（失败即终止） |

> 即使开启**直连失败自动回退**，官方插件仓库与便携发布包的安装流程**始终强制执行 SHA-256 校验**，哈希缺失或不匹配时立即中止（Fail-Closed），绝不降低安全底线。

## LiteLoaderQQNT 官方 89 款插件列表审计

针对 **89 款 LiteLoaderQQNT 插件列表**的审计结果（历史基线 `v0.8.0` 及后续兼容加固）：

| 审计项 | 数量 | Y7NT 处理方式 |
| --- | ---: | --- |
| 列表条目总数 | **89** | 端到端审计 |
| 仓库/条目仍存在 | **84** | 5 个条目上游已移除或不可达 |
| 合法 `manifest_version: 4` | **82** | 直接通过 `parseManifestV4` 解析 |
| 原生 `.node` 扩展 | **0** | 审计列表中无原生 ABI 阻断项 |
| WebAssembly (`.wasm`) 资源 | **2** | 通过启用 `corsEnabled: true` 与 MIME 映射的 `local://` 正常加载 |
| 非标准 `thumbnail` 别名 | **8** | `manifest-v4.ts` 与 `compat-loader.ts` 已兼容 `thumb` 与 `thumbnail` |
| 重复 slug（`euphony`） | **1** | 确定性 `readdirSync` + `compareSemver()` 自动选用更高版本并输出 `duplicates` 警告 |

## 本地 15 款插件生态审计

对任意 LiteLoaderQQNT 插件目录运行只读审计脚本：

```bash
node scripts/compat-ecosystem-audit.mjs <pluginsDir>
```

最近一次验证结果（15 款本地插件，`readOnly=true`，**`0` 项 `BLOCKED_BY_Y7NT_GAP`**）：

| 状态 | 数量 |
| --- | ---: |
| `FULL` | `2` |
| `FULL_WITH_PLUGIN_CAVEAT` | `10` |
| `PARTIAL_BY_ARCHITECTURE` | `1` |
| `SKIPPED_REPLACED` | `1` |
| `BLOCKED_BY_PLUGIN_DEP` | `1` |
| **`BLOCKED_BY_Y7NT_GAP`** | **`0`** |

## `local://` 协议与典型场景兼容性

| 能力 / 场景 | 状态 | 说明 |
| --- | --- | --- |
| `Range: bytes=...`（`206`、`416`、`Accept-Ranges`、`Content-Range`） | 支持 | 兼容磁盘文件与虚拟资产 |
| `HEAD` 请求 | 支持 | 仅返回响应头与长度，不传输正文流 |
| 非文件目标路径 | 已防护 | 目录返回 `403`，其他非文件返回 `404` |
| 扩展 MIME 与被动媒体白名单 | 支持 | `.otf`、`.eot`、`.opus`、`.aac`、`.mkv`、`.mov`（以及 `.wasm`、图片、字体、CSS/JS） |
| CORS 与域解析 | 支持 | `LOCAL_SCHEME_PRIVILEGES` 启用 `corsEnabled: true`；支持 `local://root` 与 `local://profile` |
| `lite-tools`（`dependencies: ["ipc_interceptor"]`） | 就绪 | 由宿主净室 MIT `ipc_interceptor` 服务提供；建议一次性监听传递 `timeoutMs` |
| `LiteLoaderQQNT-HK-Theme`（`type: "theme"`） | 就绪 | 纯渲染端 manifest v4；`local:///` 正确处理空格、`#`、`%` 与 Unicode |
| `LiteLoaderQQNT-Kill-Update`（`platform: ["win32"]`） | 就绪 | 在非 Windows 平台上自动标记 `incompatible: true` |
| 传统 `sendSync` / 同步 XHR 调用方 | 已拦截 | 预加载仅暴露冻结的异步 API；需迁移至 `await LiteLoader.api.*` |
| 传染性协议依赖（`qwqnt-ipc-interceptor`） | 已替代 | 宿主内置净室 MIT `ipc_interceptor` 服务 |

## 官方插件仓库兼容性（`psenY/Y7NT-Plugins` `v1.1.0`）

| 插件 ID | 分类 | 目标版本 | 权限级别 | 状态 |
| --- | --- | --- | --- | --- |
| **`y7nt-bot-onebot11`** | `bot` | `1.1.0` | `内核权限`（Tier 2，按需授权） | 主力首选 **OneBot v11** Bot 插件（重载发送 RFC 6455 `1012 Service Restart`，禁用/关机保持 `1001`/`1000`；详见 [onebot-v11-quickstart.md](onebot-v11-quickstart.md)） |
| `y7nt-essentials` | `essentials` | `1.1.0` | `扩展权限`（Tier 1） | 零预加载 `ipcChannels`（4 invoke / 1 event）、`data-y7nt-plugin` 3 样式清理、`{ signal }` |
| `y7nt-anti-recall` | `privacy` | `1.1.0` | `扩展权限`（Tier 1） | 零预加载 `ipcChannels`（3 invoke / 2 events）、`data-y7nt-plugin`、防御式 `removeHandler` |
| `y7nt-style-studio` | `theme` | `1.1.0` | `标准权限（无需额外授权）`（Tier 0） | 零预加载 `ipcChannels`（7 invoke / 1 event）、扩展设置页原生渲染、卸载清空样式 |
| `y7nt-devtools` | `devtools` | `1.1.0` | `标准权限（无需额外授权）`（Tier 0） | 零预加载 `ipcChannels`（10 invoke / 0 events）、完整对接 `y7nt:perf`、防御式 `removeHandler` |
| `y7nt-utilities` | `utility` | `1.1.0` | `扩展权限`（Tier 1） | 零预加载 `ipcChannels`（4 invoke / 1 event）、`lstat` 符号链接防护与 `{ signal }` |

> 第三方 LLQQNT v4 插件与普通插件在界面中默认**不会**获得绿色「安全」背书徽标；仅当需要额外权限（`扩展权限` / `内核权限` / `待授权` / `需重审`）或检测到问题/风险（`已归档`、`setInterval`、`sendSync`、`.node`、`冲突`、`慢调用`）时展示提示徽标。

## Bot 协议兼容性

| 协议 | 版本 | 状态 | 说明 |
| --- | --- | --- | --- |
| **OneBot** | `v11` | **主力首选（`y7nt-bot-onebot11` `1.1.0`）** | 官方插件仓库 `psenY/Y7NT-Plugins` 提供；`内核权限` 按需授权，强制 SHA-256 校验，重载发送 `1012 Service Restart`；路径 `/plugins/y7nt-bot-onebot11/api/onebot/v11/:action` 与 `/ws/plugins/y7nt-bot-onebot11/ws` |
| **Milky** | `v1.3.0` | 可选兼容协议（`@y7nt/bot-milky`） | 5 大分类 **42 个 action**；10 种消息段；**12 类去重事件**；**SSE `/event`** + 加固 WS ping/pong/背压；Bearer 鉴权；加固 Webhooks |
| **自定义协议** | 任意 | 通过 `@y7nt/sdk` 支持 | 直接基于 `ctx.native.hub` 与 `ctx.router` 构建 |

## 已知限制（`v1.1.0`）

- **LLQQNT v4 热重载边界：** 传统 `manifest_version: 4` 插件受限于自身全局副作用与无隔离契约，暂不支持热重载，变更时统一标记为 `待重启 · v4`（`v4_compat`），需重启 QQ 生效。
- **需重启的 vNext 变更：** 插件变更 `entry.preload`（`preload_changed`）、首次激活 Tier 2 内核权限（`tier2_first_activation`）或热重载回退失败（`reload_failed`）时需重启 QQ。
- **`.mjs` 连续热重载提示：** Node.js/V8 ESM 模块图无法主动驱逐缓存；`y7nt dev --watch` 在单会话连续 50 次 `.mjs` 重载后会提示刷新窗口或重启进程（50 周期浸泡实测 `.mjs +1,141.4 KiB`、`.cjs +997.7 KiB`，均通过泄漏门禁）。
- 原生 `wrapper.node` 方法签名可能因 QQNT 构建版本而异；`y7nt-bot-onebot11` 已针对 `9.9.33` 做参数回退与 `{ result }` 校验，`@y7nt/bot-milky` 在缺少底层方法时会返回类型化 `MilkyError(-501, 501)`，不会导致宿主崩溃。
- `y7nt launch --zero-disk` 仍处于**实验阶段**：仅向子进程注入 `NODE_OPTIONS`，绝不修改全局环境变量或 `app_launcher/index.js`。
- `scripts/compat-ecosystem-audit.mjs` 需要显式传入 `<pluginsDir>` 参数。
- 实际接入 QQNT 桌面端需使用 `y7nt setup` / `y7nt link` 或自定义 `BootstrapAdapter`；公开仓库刻意不包含二进制补丁器与 DLL 代理。

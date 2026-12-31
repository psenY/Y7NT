# Y7NT

**面向 QQNT 的模块化、净室 MIT 协议 Electron 40+ 与 NTQQ 内核原生插件及 Bot 框架。**

Y7NT 以单一、零外部运行时依赖的宿主架构取代脆弱的猴子补丁与相互冲突的多重加载器，在同一宿主下安全并行运行 **GUI 桌面扩展**、**官方插件仓库 Manifest vNext 插件**、**传统 LiteLoaderQQNT manifest v4 插件**以及**原生协议 Bot（主力首选 `y7nt-bot-onebot11` OneBot v11，同时保留可选兼容协议 `@y7nt/bot-milky` Milky v1.3.0）**，避免预加载脚本相互覆盖、IPC 监听器泄漏或争抢原生 `wrapper.node` 单例。

> **当前版本：** `v0.10.2`（详见 [CHANGELOG.md](CHANGELOG.md)）—— 默认严格 **`safe` 安全模式**、**三级权限管理器**（`标准权限（无需额外授权）` / `扩展权限` / `内核权限`，支持升级需重审与选择性内核激活）、**Manifest vNext + v4 双轨加载器**、**`replaces` 冲突检测**、声明式 `configSchema` 设置表单、内置 **`@y7nt/plugin-market`**（双源商店、15 分钟 ETag 缓存与 `no-store` 强制刷新、GitHub 访问方式与镜像预设/自动回退、每日静默更新检查、强制 SHA-256 校验）、**三标签页设置面板**（`Y7NT 信息` / `插件管理` / `插件商店`，悬浮 Toast 通知栈与完整按钮状态机，**`124,754 B` raw / `34,902 B` gz**）、**7 个工作区包**、**`247` 项自动化测试**（`237` 工作区 + `10` 示例）、配套 **`psenY/Y7NT-Plugins`** 官方插件仓库（**6 个 Manifest vNext 插件**，以 **`y7nt-bot-onebot11`** 为核心）、完整 CLI（`init|doctor|status|config|logs|plugin|market|link|unlink|migrate|launch|daemon`）、零通配符 O(1) IPC 快速路径（`1.17 ms / 10k` 未命中、`5.78 ms / 10k` 50 插件/100 `cmdName`）、精简懒加载预加载包、3 个可运行 **`examples/`** 示例以及 **Node 22+24 × Ubuntu+Windows 四矩阵 CI**。

---

## 核心特性

- **默认 `safe` 安全模式与三级权限管理：** 桌面 GUI 配置默认采用 `securityProfile: "safe"`——不接触 `process.dlopen` / `wrapper.node`，不在 `127.0.0.1` 监听任何 TCP 端口，也不安装常驻通配符 IPC 观察器。插件能力划分为 **Tier 0 `safe`（标准权限，无需额外授权）**、**Tier 1 `elevated`（扩展权限）** 与 **Tier 2 `kernel`（内核权限）**，授权记录持久化于 `configs/y7nt-permissions.json`。扩展/内核权限须经用户显式授权（升级新增敏感权限时标记为 `需重审`），并通过**选择性内核激活**在未授权内核插件前保持 `safe` 模式不变。
- **第三方插件徽标与安全透明度：** 默认**不给**普通插件或第三方 LLQQNT v4 插件贴「安全」背书徽标，避免产生误导性的安全承诺。UI 仅在插件需要额外权限（`扩展权限` / `内核权限` / `待授权` / `需重审`）或检测到具体问题与风险（`已归档`、`setInterval`、`sendSync`、`.node`、`冲突`、`慢调用`）时展示对应提示徽标；仅声明基础能力的插件在权限说明中注明「标准权限（无需额外授权）」。
- **内置插件商店（`@y7nt/plugin-market`）与 `psenY/Y7NT-Plugins`：** 支持同时浏览并安装来自**官方插件仓库 `psenY/Y7NT-Plugins`**（`registry.json`）与 **LLQQNT v4 社区列表**的插件，内置 ETag/TTL 磁盘缓存、直连与多镜像预设、直连失败自动回退、每日静默更新检查、**强制 SHA-256 校验**、原子化暂存 ZIP 安装以及 **`replaces` 冲突检测**与一键禁用。
- **主力首选 Bot 协议 —— OneBot v11（`y7nt-bot-onebot11`）：** QQ Bot 场景主力推荐来自官方插件仓库 [`psenY/Y7NT-Plugins`](https://github.com/psenY/Y7NT-Plugins) 的 **`y7nt-bot-onebot11`** 插件（`bot` 分类 / `内核权限`，通过 `y7nt plugin install official/y7nt-bot-onebot11` 安装，挂载路径为 `/plugins/y7nt-bot-onebot11/api/onebot/v11/:action` 与 `/ws/plugins/y7nt-bot-onebot11/ws`）。仓库内置的 **`@y7nt/bot-milky`**（**Milky v1.3.0**：42 个 action、12 类事件、SSE `/event`、加固 WS）作为**可选兼容协议**保留维护。
- **零通配符 O(1) IPC 与懒加载预加载：** 按频道定向注册的 `compat-ipc` 监听器配合零分配 `IpcPacketPredicate`，实测未命中 `wc.send` 耗时 **`1.17 ms / 10k`**，50 插件 / 100 `cmdName` 压测耗时 **`5.78 ms / 10k`**（v0.10.2）。三标签页设置面板通过 `y7nt://internal/settings-ui.js` 懒加载（经零依赖 ES2020 tokenizer 压缩后为 **`124,754 B` raw / `34,902 B` gz**）。详见 [docs/security-and-performance.md](docs/security-and-performance.md)。
- **Electron 40+ 原生架构：** 基于 `registerPreloadScript` / `getPreloadScripts` 仲裁、ready 前合并 `registerSchemesAsPrivileged`（为 `local://` 与 `y7nt://` 启用 `corsEnabled: true`），生成沙箱兼容的预加载脚本，**零同步 XHR**、**零 `sendSync`**。
- **NTQQ 原生内核接入与多播中心：** 纯 JS `process.dlopen` 拦截 `wrapper.node`，配合引用计数 `NodeIKernel*Listener` 多播中心、零拷贝 `Buffer` / `Uint8Array` 透传、重复初始化守卫、`onSessionOffline` 缓存清理及 `AsyncLocalStorage` 来源标记以消除自回环。
- **Manifest vNext + LiteLoaderQQNT v4 双轨兼容：** 并行加载原生 Manifest vNext（`manifestVersion: 2`）与传统 `manifest_version: 4` 插件（`@y7nt/compat-liteloader-v4`，经 **89 款官方插件列表审计**与 15 款本地插件审计验证，`0` 项 `BLOCKED_BY_Y7NT_GAP`），支持 `local://` `Range`（`206`/`416`）/ `HEAD` / 扩展媒体 MIME、加固 ZIP 解压与净室 `ipc_interceptor`。
- **加固分进程守护进程（`@y7nt/daemon`）：** 可选的跨进程 Named-Pipe（Windows）/ POSIX UDS（`0o700`/`0o600` + 存活探测防劫持）守护进程（`Y7NT_DAEMON=1` + `y7nt daemon start|status|stop`），具备 `timingSafeEqual` CSPRNG 握手、`FRAME_BINARY` 零 Base64 二进制帧、多 QQ 路由、零重启 QQ 的 HMR 与指数退避+抖动持续重连。
- **零外部运行时依赖：** 每个 `@y7nt/*` 包仅依赖 Node.js 22/24 标准库及工作区内部包，由 `npm run audit:compliance` 自动强制校验。

---

## GitHub 访问方式与加速镜像

为保障不同网络环境下都能稳定访问官方插件仓库、社区列表及发布包，Y7NT 提供以下 GitHub 访问策略：

| 访问方式 | 预设值 / 参数 | 说明 / 前缀地址 |
| --- | --- | --- |
| **直连 GitHub** | `direct` | 直接请求 `github.com` / `raw.githubusercontent.com` / `codeload.github.com` / `objects.githubusercontent.com`（不加前缀） |
| **`gh-proxy` 加速** | `gh-proxy` | `https://gh-proxy.com/` |
| **`ghfast` 加速** | `ghfast` | `https://ghfast.top/` |
| **`ghproxy.net` 加速** | `ghproxy-net` | `https://ghproxy.net/` |
| **自定义镜像前缀** | `--mirror https://your-proxy.example/` | 仅允许 `https://`（本地测试允许 `http://127.0.0.1` / `localhost`），避免重复拼接前缀 |

- **直连失败自动回退（默认开启）：** 当直连或当前选定镜像出现网络错误、超时、HTTP `5xx`（或 `408`/`429`）时，自动按序回退至其余可用预设（如 `direct` → `gh-proxy` → `ghfast` → `ghproxy-net`）。
- **绝不降低安全底线：** 自动回退**始终强制执行官方插件仓库的 SHA-256 校验**；一旦出现 SHA-256 校验不匹配或哈希缺失，**立即终止并报错（Fail-Closed）**，绝不尝试回退到其他源绕过校验。
- 命令行示例：

```bash
# 直连 GitHub 安装（失败时默认自动回退至可用加速镜像）
y7nt plugin install official/y7nt-bot-onebot11 --mirror direct

# 使用内置加速镜像预设
y7nt plugin install official/y7nt-bot-onebot11 --mirror gh-proxy
y7nt plugin install official/y7nt-bot-onebot11 --mirror ghfast
y7nt plugin install official/y7nt-bot-onebot11 --mirror ghproxy-net

# 使用自定义 HTTPS 镜像前缀
y7nt plugin install official/y7nt-bot-onebot11 --mirror https://your-proxy.example/
```

---

## 官方插件仓库套件（`psenY/Y7NT-Plugins`）

配套官方插件仓库 **[`psenY/Y7NT-Plugins`](https://github.com/psenY/Y7NT-Plugins)** 提供 6 个净室 MIT **Manifest vNext** 插件，可直接通过设置面板 **`插件商店`** 或 `y7nt plugin install official/<id>` 安装：

| 插件 ID | 分类 | 权限级别 | 定位 |
| --- | --- | --- | --- |
| **`y7nt-bot-onebot11`** | `bot` | `内核权限`（按需授权） | **主力首选 Bot 协议插件（OneBot v11）** |
| `y7nt-essentials` | `essentials` | `扩展权限` | 日常桌面增强套件 |
| `y7nt-anti-recall` | `privacy` | `扩展权限` | 防撤回消息保护 |
| `y7nt-style-studio` | `theme` | `标准权限（无需额外授权）` | 主题与视觉样式工坊 |
| `y7nt-devtools` | `devtools` | `标准权限（无需额外授权）` | 开发者调试与性能检查面板 |
| `y7nt-utilities` | `utility` | `扩展权限` | 按需二维码识别、可选翻译与便捷保存工具 |

---

## 五层架构概览

| 层级 | 包 / 目录 | 核心职责 |
| --- | --- | --- |
| **Layer 0 — Boot & Guard** | `@y7nt/core` (`boot/`) | 通用 `BootstrapAdapter` 接口、Profile/路径隔离、`QQEX.exe` 进程守卫、更新监测、`BootLogger` 2 MB 轮转日志。 |
| **Layer 1 — Native Kernel Hook** | `@y7nt/core` (`native/`) | 纯 JS `process.dlopen` 拦截、HMR 安全 `WeakMap` 中继、引用计数多播中心、`AccountIsolateStore`、双层来源标记桥、`onSessionOffline` 清理。 |
| **Layer 2 — Electron 40 Arbiter** | `@y7nt/core` (`electron/`, `launcher/`) | 统一预加载注册表、ready 前协议权限合并、零通配符 `compat-ipc` + `IpcPacketPredicate`、窗口生命周期追踪、`settings-ui-compact`、懒加载三标签页 `y7nt://internal/settings-ui.js`。 |
| **Layer 3 — Plugin Runtime, Market & SDK** | `@y7nt/sdk`, `@y7nt/core`, `@y7nt/plugin-market`, `@y7nt/daemon`, `@y7nt/cli` | Manifest vNext Schema（防原型污染）、三级 `PermissionManager`、vNext+v4 双轨加载器、`PluginContext`、`ctx.effect` LIFO 清理、双源插件商店与 SHA-256 校验、滑动窗口 `HDRHistogram`、有界看门狗、HTTP/SSE/WS 路由、分进程守护进程与完整 CLI。 |
| **Layer 4 — Extensions & Protocols** | `@y7nt/compat-liteloader-v4`, `@y7nt/bot-milky`, `psenY/Y7NT-Plugins` | LiteLoaderQQNT manifest v4 适配层、**OneBot v11（`y7nt-bot-onebot11`）** 主力 Bot 插件与其他 5 个官方插件、以及可选 Milky v1.3.0 兼容协议适配（`@y7nt/bot-milky`）。 |

完整设计参见 [docs/architecture.md](docs/architecture.md)。

---

## 工作区包清单（7 个）

- [`@y7nt/sdk`](packages/sdk) — 共享 TypeScript 契约、Manifest vNext JSON Schema、三级权限辅助函数与零依赖测试工具（`@y7nt/sdk/testing`）。
- [`@y7nt/core`](packages/core) — 宿主运行时（Boot、Native Kernel Hook、Electron 40 仲裁、三级 `PermissionManager`、双轨加载器、插件运行时、三标签页设置面板、守护进程瘦桥）。
- [`@y7nt/plugin-market`](packages/plugin-market) — 双源插件商店（官方插件仓库 `psenY/Y7NT-Plugins` + 社区 LLQQNT v4）、ETag 缓存、镜像预设与自动回退、每日静默更新检查、`replaces` 冲突检查及 SHA-256 校验安装器。
- [`@y7nt/compat-liteloader-v4`](packages/compat-liteloader-v4) — LiteLoaderQQNT `manifest_version: 4` 插件净室 MIT 适配层。
- [`@y7nt/bot-milky`](packages/bot-milky) — 可选兼容 **Milky v1.3.0** Bot 协议插件（新 Bot 场景主力推荐官方插件仓库中的 **`y7nt-bot-onebot11`**）。
- [`@y7nt/daemon`](packages/daemon) — 跨进程 Named-Pipe / UDS 守护进程，承载 Layer 3 运行时、多 QQ 实例路由、零 Base64 二进制帧与零 QQ 重启 HMR。
- [`@y7nt/cli`](packages/cli) — 命令行工具（`init`、`doctor`、`status`、`config`、`logs`、`plugin` 含 `permissions|grant|revoke|install official/<id>|update|audit`、`market list`、`link`、`unlink`、`migrate`、`launch --zero-disk`、`daemon start|status|stop`）。
- [`examples/`](examples/README.md) — 3 个可运行零依赖示例工程（`hello-gui-plugin`、`echo-bot-milky`、`native-event-plugin`），由 `npm run test:examples` 校验。

---

## 快速开始

**环境要求：** Node.js `>= 22.0.0`（支持 Node 22 LTS 与 Node 24）。

```bash
git clone https://github.com/psenY/Y7NT.git
cd Y7NT
npm install
npm run build
npm run typecheck
npm test
npm run test:examples
npm run audit:compliance
```

（`v0.10.2` 共计 **`247`** 项自动化测试：`237` 工作区 + `10` 示例。）

### 常用 CLI 命令

```bash
y7nt --version                                      # 查看当前版本 (0.10.2)
y7nt init [dir] [--bot | --ui]                      # 创建目标版本 >=0.10.2 的插件脚手架
y7nt doctor [--qq-dir <dir>] [--profile <dir>]      # 只读诊断（优先识别 configs/ 与 logs/）
y7nt status [--qq-dir <dir>] [--profile <dir>]      # 汇总宿主、Profile、守护进程、权限、路由与插件状态
y7nt config list|get|set|reset [--profile <dir>]    # 管理 configs/y7nt-config.json（严格参数校验）
y7nt logs [--profile <dir>] [--lines N] [--level L] # 查看脱敏后的 logs/y7nt-boot.log 尾部
y7nt plugin list|enable|disable|remove|audit        # 插件生命周期管理与只读兼容性/风险扫描
y7nt plugin permissions <id> [--profile <dir>]      # 查看插件声明、已授与待授权权限
y7nt plugin grant <id> [--all | --perm <p>]         # 授权扩展权限或内核权限
y7nt plugin revoke <id> [--all | --perm <p>]        # 撤销已授予权限
y7nt plugin install <zip|manifest|dir|official/id>  # 安装本地包或 SHA-256 校验的官方仓库插件（支持 --mirror/--registry）
y7nt plugin update [<id>] [--profile <dir>]         # 检查并更新已安装的官方仓库插件
y7nt market list [--source official|community]      # 浏览官方仓库或社区插件列表（支持 --category/--mirror）
y7nt link --app-dir <resources/app> --entry <js>    # 管理 app_launcher/index.js（保留 .bak-y7nt 备份）
y7nt unlink --app-dir <resources/app>               # 还原原始 app_launcher/index.js
y7nt migrate --from <dir> [--to <dir>] [--dry-run]  # 非破坏性迁移 LiteLoaderQQNT Profile
y7nt launch --zero-disk --qq <QQ.exe> [--dry-run]   # 实验性：仅对子进程注入 NODE_OPTIONS 启动
y7nt daemon start|status|stop [--profile <dir>]     # 分进程守护进程控制（--standalone[=false]）
```

定向运行兼容层、插件商店与 Milky 兼容契约测试：

```bash
node --test packages/compat-liteloader-v4/test/compat.test.mjs packages/plugin-market/test/market.test.mjs packages/bot-milky/test/milky.test.mjs
```

---

## 合规与边界声明

Y7NT 是严格遵循 **MIT 协议的净室软件**，公开仓库遵循以下原则：

- **不包含**亦不分发腾讯 QQNT 二进制文件、`.dll` / `.exe` / `.node` 产物或专有资源。
- **不提供**二进制补丁器、DLL 代理劫持、签名/完整性绕过工具或逆向协议凭据。
- **不复制**任何传染性协议代码（`GPL`、`LGPL`、`AGPL`）。所有兼容垫片（含 `@y7nt/compat-liteloader-v4` 中的 `ipc_interceptor` 服务）、插件商店（`@y7nt/plugin-market`）及协议适配（含 `@y7nt/bot-milky` 与 `psenY/Y7NT-Plugins`）均为净室 MIT 实现。
- 仅暴露通用 `BootstrapAdapter` 接口与标准宿主契约。使用者须自行遵守相关软件协议与当地法律法规。

支持版本、安全模型与漏洞报告流程详见 [SECURITY.md](SECURITY.md)。

---

## 文档导航

- [更新日志（CHANGELOG.md）](CHANGELOG.md)
- [安全与合规策略（SECURITY.md）](SECURITY.md)
- [安全模式与性能架构（v0.10.2）](docs/security-and-performance.md)
- [五层架构总览](docs/architecture.md)
- [插件开发指南](docs/plugin-development.md)
- [Bot SDK 参考（OneBot v11 主力首选 & Milky v1.3.0 可选兼容）](docs/bot-sdk.md)
- [从 LiteLoaderQQNT 迁移](docs/migration-from-llqqnt.md)
- [兼容性矩阵](docs/compatibility-matrix.md)

---

## 致谢

- **[LiteLoaderQQNT](https://github.com/LiteLoaderQQNT/LiteLoaderQQNT)**（MIT）—— 开创性的 QQNT 插件生态与 `manifest_version: 4` 规范，为 Y7NT 兼容层提供了重要参考。
- **[Milky](https://github.com/SaltifyDev/milky)**（MIT）—— 简洁开放的 v1.3.0 Bot 协议规范，由 `@y7nt/bot-milky` 提供可选兼容实现。

## 许可证

[MIT](LICENSE) © Y7NT Contributors

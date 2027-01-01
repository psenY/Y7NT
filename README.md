# Y7NT

**面向 QQNT 的模块化、净室 MIT 协议 Electron 40+ 与 NTQQ 内核原生插件及 Bot 框架。**

Y7NT 以单一、零外部运行时依赖的宿主架构取代脆弱的猴子补丁与相互冲突的多重加载器，在同一宿主下安全并行运行 **GUI 桌面扩展**、**官方插件仓库 Manifest vNext 插件**、**传统 LiteLoaderQQNT manifest v4 插件**以及**原生协议 Bot（主力首选 `y7nt-bot-onebot11` OneBot v11，同时保留可选兼容协议 `@y7nt/bot-milky` Milky v1.3.0）**，避免预加载脚本相互覆盖、IPC 监听器泄漏或争抢原生 `wrapper.node` 单例。

> **当前版本：`v1.2.0`（新版 QQNT 兼容与零二进制补丁持久化版）**（详见 [CHANGELOG.md](CHANGELOG.md)）—— 正式上线**签名安全 `resources/app.asar` 引导垫片**与**三层跨版本持久化守护**（适配 QQNT `9.9.39-56224+`，零修改 `QQ.exe` / `QQNT.dll` / `application.asar` / `package.json`），支持 `y7nt setup --persist`、`y7nt persist enable|status|disable`、智能 `y7nt launch` 与 `y7nt doctor --fix`，并修复渲染进程热重载 `y7nt:` 协议主世界 ESM `import()`（保留隔离世界 nonce 鉴权 IPC 白名单）。继续保持 `v1.1.x` 的 **`HotReloadCoordinator`**、**零预加载（Zero-Preload）Manifest vNext 架构**、默认严格 **`safe` 安全模式**（0 TCP 端口 / 0 `wrapper.node`）、**三级权限管理器**与**零外部运行时依赖**。

---

## 一键安装（便携发布包 `v1.2.0`）

> 零专有二进制文件，安装脚本会**先下载 `checksums.txt` 并执行严格 SHA-256 校验（失败关闭）**，校验通过后才解压并自动运行 `y7nt setup`。前置要求：**Node.js `>= 22.0.0`**。

### Windows（PowerShell 5.1+）

```powershell
# 直连 GitHub（下载失败时自动按序尝试加速镜像，仍强制 SHA-256 校验）
iex "& { $(irm https://raw.githubusercontent.com/psenY/Y7NT/v1.2.0/scripts/install.ps1) } -Version v1.2.0"

# 国内网络推荐使用 gh-proxy 加速镜像
iex "& { $(irm https://gh-proxy.com/https://raw.githubusercontent.com/psenY/Y7NT/v1.2.0/scripts/install.ps1) } -Version v1.2.0 -Mirror gh-proxy"
```

### Linux / macOS（POSIX `sh` / `bash`）

```bash
# 直连 GitHub（下载失败时自动按序尝试加速镜像，仍强制 SHA-256 校验）
curl -fsSL https://raw.githubusercontent.com/psenY/Y7NT/v1.2.0/scripts/install.sh | sh -s -- --version v1.2.0

# 国内网络推荐使用 gh-proxy 加速镜像
curl -fsSL https://gh-proxy.com/https://raw.githubusercontent.com/psenY/Y7NT/v1.2.0/scripts/install.sh | sh -s -- --version v1.2.0 --mirror gh-proxy
```

> 也支持手动传入 `-InstallDir` / `--install-dir`、`-Profile` / `--profile`、`-QqDir` / `--qq-dir` 或 `-SkipSetup` / `--skip-setup`，以及自定义 HTTPS 镜像前缀（`-Mirror https://your-proxy.example/` 或 `--mirror https://your-proxy.example/`）。

### 源码构建（开发者 / 备选方式）

```bash
git clone https://github.com/psenY/Y7NT.git
cd Y7NT
npm ci
npm run build
npm run typecheck
npm test
npm run test:examples
npm run audit:compliance
```

---

## 新手引导流程（`setup` / `doctor` / `status`）

安装完成后，按以下三步完成环境初始化与日常排障：

```bash
# 1. 一键初始化：自动探测 QQNT（Windows 注册表/常见目录、Linux、macOS）、
#    创建 <profile>/{plugins,data,configs,logs}，优先链接签名安全的 resources/app.asar 垫片
y7nt setup --dry-run          # 先预览（不写盘）
y7nt setup --persist          # 正式初始化并同时启用跨版本持久化守护（如未自动识别可加 --qq-dir <目录>）

# 2. 诊断与自动修复：QQNT 自动更新 versions/config.json 后可一键重连并同步全部有效版本
y7nt doctor                   # 只读体检（不输出明文 Token）
y7nt doctor --fix             # 自动补齐缺失目录、升级/重连启动器并同步所有有效 QQNT 版本
y7nt doctor --strict          # 异常时返回退出码 1，适合脚本/CI 检查

# 3. 查看运行总览：宿主模式、Profile、已加载 vNext 插件、内核授权激活状态与权限统计
y7nt status
```

如需回滚，执行 `y7nt unlink --app-dir <QQNT根目录或resources/app>` 即可移除 Y7NT 管理的 `resources/app.asar` 垫片（或对旧版 `app_launcher` 布局还原 `.bak-y7nt` 备份；若目标已被 QQNT 更新覆盖且不含 Y7NT 标记，默认会拒绝覆盖以保护新版本，除非显式传入 `--force`）。

---

## 跨版本持久化与新版 QQNT（`9.9.39+`）兼容

新版 QQNT（`9.9.39-56224+`）收紧了程序签名校验并拦截 `NODE_OPTIONS=--require`，传统的二进制补丁或 DLL 劫持容易触发签名校验失败、被安全软件拦截并在每次 QQ 更新后失效。Y7NT 全程采用**零二进制补丁、零 DLL 劫持**方案，通过纯 JS 打包的独立 **`resources/app.asar` 引导垫片**接入宿主，**从不修改** `QQ.exe`、`QQNT.dll`、`resources/app/package.json`、`application.asar`、`wrapper.node` 或 `major.node`。

为避免 QQNT 后台更新或重装后丢失加载入口，Y7NT 提供三层零二进制补丁持久化守护：

1. **运行时自动迁移（`CrossVersionMigrator`）：** 由配置项 **`autoMigrateOnUpdate`**（默认 `true`，可通过 `y7nt config set autoMigrateOnUpdate true|false` 调整）控制，在 QQ 运行期间监听 `versions/` 与 `readyVersion`，于重启前自动为新版本原子写入 `resources/app.asar` 垫片。
2. **离线更新/重装守护（`y7nt persist`）：** 在 `<profile>/configs/` 写入零依赖同步脚本 `y7nt-sync.cjs` 与静默启动器 `y7nt-launch.vbs`（Windows）/ `y7nt-launch.sh`（Linux/macOS）；Windows 下默认注册 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\Y7NTAutoSync` 登录同步并备份接管用户可写快捷方式（若公共桌面 `QQ.lnk` 无写权限则保持原文件不动，回退创建用户桌面 `QQ (Y7NT).lnk`）。
3. **自愈启动与一键修复：** **`y7nt launch`** 每次启动原版签名 `QQ.exe` 前自动同步全部有效版本；**`y7nt doctor --fix`** 可一键补齐目录、升级/重连启动器并同步版本。

```bash
y7nt setup --persist                                # 初始化并一键启用跨版本守护
y7nt persist enable [--no-autostart] [--no-shortcuts] [--dry-run]
y7nt persist status                                 # 查看守护、登录自启与快捷方式接管状态
y7nt persist disable                                # 移除登录自启并按备份还原快捷方式
y7nt launch                                         # 自愈同步所有版本后启动原版签名 QQ.exe
y7nt doctor --fix                                   # 异常或离线大版本更新后一键修复
```

---

## 核心特性与安全架构

- **插件热重载正式版（`HotReloadCoordinator`）：**
  - 按插件独立互斥锁（per-plugin lock）、单调递增 `epoch`、`swapping` 屏障（重载期间 `y7nt://plugins/` 返回 `503` + `Retry-After: 1`）、按入口 SHA-256 差异比对、`onBeforeSwap` / `onAfterSwap` / `onRollback` 原子回滚钩子、CJS 子树 `require.cache` 精准驱逐（绝不驱逐 `node_modules/@y7nt/*` 或 Node/Electron 内置模块）以及 `HostRouter.closePluginConnections(1012)`（禁用/卸载时发送 `1001`）。
  - 6 款官方插件连续批量热重载实测 **`39.1 ms`**；50 周期浸泡测试通过全部 **9/9 项泄漏门禁**（`.cjs` `+997.7 KiB`，`.mjs` `+1,141.4 KiB`，监听器 / IPC 句柄 / 定时器净增均为 `0`）。
- **零预加载（Zero-Preload）Manifest vNext 架构：**
  - GUI 插件无需再携带 `preload.cjs`，只需在 `manifest.json` 中声明精确的 `ipcChannels: { invoke, events }`（禁止宿主管控前缀），由宿主在隔离世界注入最小作用域能力桥 `{ invoke, on, ipc }`；已移除无作用域 `window.y7nt.invoke`，并将渲染端 `getRouterToken` 替换为宿主主进程直接写入剪贴板的 `copyRouterToken`。
  - 新增显式 **`y7nt://plugins/<id>/`** 协议路由（`realpath` 固定、防符号链接逃逸与 win32 NTFS ADS `:` 注入、`Cache-Control: no-store`、`?hmr=<epoch>` 绕过 `codeCache`）；渲染端统一采用 `activate(toolkit, { signal })` / `deactivate()` 与 `<style data-y7nt-plugin="<id>">` 标签清理（生命周期超时 **`2,000 ms`**，异常自动 abort 并退订监听）。官方插件仓库 5 款 GUI 插件共精简 **`26,857 B`（`26.23 KiB`）** 的 `preload.cjs` 产物。
- **诚实安全边界与 4 码 `待重启` 体验：**
  - 默认严格 **`safe` 安全模式**：0 TCP 监听端口、0 `wrapper.node` 加载、不挂载 Bot 协议服务。
  - 明确区分 4 类 `待重启` 原因码：`v4_compat`（`待重启 · v4`，诚实声明 LLQQNT v4 插件需重启 QQ）、`preload_changed`（`待重启 · 预加载`）、`tier2_first_activation`（`待重启 · 内核`）、`reload_failed`（`待重启 · 回退`）。
  - 设置面板提供**逐卡片「热重载」按钮**（v4 卡片禁用并提示原因）、批量更新**三计数汇总 Toast**（`已热重载 X 项，待重启 Y 项，失败 Z 项`）、`renderSettingsPages` 焦点/光标/滚动保持守卫，以及 **`[立即重启 QQ]`**（`relaunchQQ`，含 `--zero-disk` 提示与零 Shell 注入参数传递）。
- **三级权限管理器（`PermissionManager`）：** 授权记录持久化于 `<profile>/configs/y7nt-permissions.json`（原子 temp+rename 写入，升级新增敏感权限时自动卸载旧版本并切为 `需重审`）：
  - **Tier 0 `safe`（标准权限，无需额外授权）：** `fs:plugin-data`、`storage:global`、`window:observe`、`preload:register`、`scheme:register`、`ipc:observe`；
  - **Tier 1 `elevated`（扩展权限）：** `ipc:transform`、`window:control`、`network:external`、`router:http`、`router:ws`、`storage:account`，须用户显式授权；
  - **Tier 2 `kernel`（内核权限）：** `native:read`、`native:listener`、`native:service`，须高风险显式授权，**选择性内核激活**在未授权前保持 `safe` 模式不受影响。
- **插件风险透明度（不做默认「安全」背书）：** 默认**不给**普通插件或第三方 LLQQNT v4 插件贴绿色「安全」徽标。UI 仅在插件需要额外权限（`扩展权限` / `内核权限` / `待授权` / `需重审`）或检测到具体风险（`已归档`、`setInterval`、`sendSync`、`.node`、`冲突`、`慢调用`）时展示提示徽标；基础能力统一说明为「标准权限（无需额外授权）」。
- **Manifest vNext + LLQQNT v4 双轨加载器：** 并行加载原生 Manifest vNext（`manifestVersion: 2`）与传统 `manifest_version: 4` 插件（`@y7nt/compat-liteloader-v4`，经 89 款官方插件列表审计与 15 款本地插件审计验证，`0` 项 `BLOCKED_BY_Y7NT_GAP`）。支持 `replaces` 冲突检测与一键停用旧插件、声明式 `configSchema` 表单，以及在 **`插件管理`** 中原生渲染插件通过 `ctx.electron.registerSettingsPage` 注册的**扩展设置页**。
- **内置插件商店（`@y7nt/plugin-market`）：**
  - 双源浏览并安装**官方插件仓库 [`psenY/Y7NT-Plugins`](https://github.com/psenY/Y7NT-Plugins)**（`registry.json`）与 **LLQQNT v4 社区列表**；
  - 15 分钟 ETag/TTL 磁盘缓存、强制刷新（`cache: "no-store"`）、每日静默更新检查、插件详情弹窗、**批量「全部更新 (N)」** 以及离线/网络异常时的**「切换加速镜像并重试」**横幅；
  - **强制 SHA-256 校验（Fail-Closed）：** 官方插件仓库归档解包前必须通过注册表 `sha256` 校验，镜像回退与 URL 兜底（如 `main` → `master` `404`）均严格位于校验循环之内，哈希缺失或不匹配立即中止；ZIP 解包校验魔数（拦截代理返回的 HTML 错误页）并在替换前校验 `manifest.json`，失败自动回滚。
- **主力首选 Bot 协议 —— OneBot v11（`y7nt-bot-onebot11`）：** QQ Bot 场景主力推荐官方插件仓库 [`psenY/Y7NT-Plugins`](https://github.com/psenY/Y7NT-Plugins) 中的 **`y7nt-bot-onebot11`**（`bot` 分类 / `内核权限`），热重载时通过 RFC 6455 **`1012 Service Restart`** 关闭正向/反向 WebSocket 连接（禁用/关机保持 `1001`/`1000`），完整对接教程见 **[docs/onebot-v11-quickstart.md](docs/onebot-v11-quickstart.md)**（涵盖 NoneBot2 / Koishi / AstrBot 复制即用配置）。仓库内置的 **`@y7nt/bot-milky`**（Milky v1.3.0）作为可选兼容协议保留维护。
- **零通配符 O(1) IPC 与懒加载预加载：** 按频道定向注册的 `compat-ipc` 监听器配合零分配 `IpcPacketPredicate`，三标签页设置面板通过 `y7nt://internal/settings-ui.js` 懒加载（经零依赖 ES2020 tokenizer 压缩后为 **`136,298 B`（`133.10 KiB`）raw / `40,543 B`（`39.59 KiB`）gz**，预算 `<= 140 KiB raw / <= 42 KiB gz`），主窗口空懒加载预加载 **`11,684 B`（`11.41 KiB`）raw**，零 `sendSync`、零同步 XHR、零 `setInterval` 轮询。
- **零外部运行时依赖与合规红线：** 每个 `@y7nt/*` 包仅依赖 Node.js 22/24 标准库及工作区内部包，由 `npm run audit:compliance` 自动强制校验；仓库不含任何专有二进制文件或二进制补丁器。

---

## 架构概览

```mermaid
flowchart TB
  subgraph L0["Layer 0 — Boot & Guard (@y7nt/core/boot)"]
    Boot["BootstrapAdapter / Profile 隔离 / 进程守卫 / BootLogger"]
  end
  subgraph L1["Layer 1 — Native Kernel Hook (@y7nt/core/native)"]
    Native["纯 JS dlopen 拦截 / 多播中心 / AccountIsolateStore (仅 bot 模式或已授权内核插件)"]
  end
  subgraph L2["Layer 2 — Electron 40 Arbiter (@y7nt/core/electron)"]
    Arbiter["预加载仲裁 / 零通配符 compat-ipc / 懒加载三标签页设置面板"]
  end
  subgraph L3["Layer 3 — Runtime, Market & CLI"]
    Runtime["PluginManager / HotReloadCoordinator / PermissionManager / HostRouter"]
    Market["@y7nt/plugin-market (双源 / 镜像回退 / SHA-256 Fail-Closed)"]
    CLI["@y7nt/cli (setup / doctor / status / plugin reload / dev --watch)"]
  end
  subgraph L4["Layer 4 — Plugins & Protocols"]
    Official["官方仓库 psenY/Y7NT-Plugins (OneBot v11 及 5 款桌面插件)"]
    Compat["@y7nt/compat-liteloader-v4 (LLQQNT v4 双轨兼容)"]
    Milky["@y7nt/bot-milky (可选 Milky v1.3.0 兼容)"]
  end

  Boot --> Native
  Boot --> Arbiter
  Native --> Runtime
  Arbiter --> Runtime
  CLI --> Runtime
  Market --> Runtime
  Runtime --> Official
  Runtime --> Compat
  Runtime --> Milky
```

完整分层设计见 [docs/architecture.md](docs/architecture.md)。

---

## GitHub 访问方式与加速镜像

为保障不同网络环境下都能稳定下载官方插件仓库、社区列表及便携发布包，安装脚本、CLI 与插件商店均支持统一预设：

| 访问方式 | 预设值 / 参数 | 说明 / 前缀地址 |
| --- | --- | --- |
| **直连 GitHub** | `direct` | 直接请求 `github.com` / `raw.githubusercontent.com` / `codeload.github.com` / `objects.githubusercontent.com` |
| **`gh-proxy` 加速** | `gh-proxy` | `https://gh-proxy.com/` |
| **`ghfast` 加速** | `ghfast` | `https://ghfast.top/` |
| **`ghproxy.net` 加速** | `ghproxy-net` | `https://ghproxy.net/` |
| **自定义镜像前缀** | `--mirror https://your-proxy.example/` | 仅允许 `https://`（本地测试允许 `http://127.0.0.1` / `localhost`） |

- **直连失败自动回退（默认开启）：** 当网络异常、超时、HTTP `5xx`/`408`/`429` 或镜像返回非 ZIP 错误页（`ERR_NOT_ZIP`）时，自动按序尝试其余可用预设。
- **绝不降低安全底线：** 自动回退**始终强制执行官方插件仓库的 SHA-256 校验**；一旦哈希缺失或不匹配，立即**失败关闭（Fail-Closed）**并报错，绝不跳过校验。

```bash
# 命令行浏览商店并安装官方插件仓库插件
y7nt market list --source official --mirror gh-proxy
y7nt plugin install official/y7nt-bot-onebot11 --mirror gh-proxy
y7nt plugin update --all --mirror direct
```

---

## 官方插件仓库套件（`psenY/Y7NT-Plugins`）

配套官方插件仓库 **[`psenY/Y7NT-Plugins`](https://github.com/psenY/Y7NT-Plugins)**（`v1.1.0`）提供 6 个净室 MIT **Manifest vNext** 插件（5 款 GUI 插件全面迁移至零预加载 `ipcChannels` 架构，共消除 **`26,857 B` / `26.23 KiB`** 的 `preload.cjs`；`y7nt-bot-onebot11` 支持重载时 RFC 6455 `1012 Service Restart`）：

| 插件 ID | 分类 | 权限级别 | 定位 |
| --- | --- | --- | --- |
| **`y7nt-bot-onebot11`** | `bot` | `内核权限`（按需授权） | **主力首选 Bot 协议插件（OneBot v11，重载发送 `1012 Service Restart`）** |
| `y7nt-essentials` | `essentials` | `扩展权限` | 日常桌面增强套件（零预加载、直链、置顶、Markdown、精简、隐私模式） |
| `y7nt-anti-recall` | `privacy` | `扩展权限` | 防撤回消息保护（零预加载、LRU 有界缓存、灰条撤回兼容与历史弹窗） |
| `y7nt-style-studio` | `theme` | `标准权限（无需额外授权）` | 主题、壁纸与热重载 CSS 片段工坊（零预加载） |
| `y7nt-devtools` | `devtools` | `标准权限（无需额外授权）` | 开发者调试、实时 `y7nt:perf` 性能瀑布与脱敏诊断导出（零预加载） |
| `y7nt-utilities` | `utility` | `扩展权限` | 本地二维码识别、按需划词翻译与安全快捷保存（零预加载） |

---

## 工作区包清单（7 个）

- [`@y7nt/sdk`](packages/sdk) — 共享 TypeScript 契约、Manifest vNext Schema、三级权限辅助函数与 `@y7nt/sdk/testing` 模拟工具。
- [`@y7nt/core`](packages/core) — 宿主运行时（Boot、Native Kernel Hook、Electron 40 仲裁、`y7nt://plugins/<id>/` 显式路由、`HotReloadCoordinator`、三级 `PermissionManager`、双轨加载器、`y7nt:perf` 宿主服务、三标签页设置面板、守护进程瘦桥）。
- [`@y7nt/plugin-market`](packages/plugin-market) — 双源插件商店（官方插件仓库 + 社区 LLQQNT v4）、ETag 缓存、镜像预设与自动回退、每日静默更新检查、解包前清单校验、回滚与强制 SHA-256 校验。
- [`@y7nt/compat-liteloader-v4`](packages/compat-liteloader-v4) — LiteLoaderQQNT `manifest_version: 4` 插件净室 MIT 适配层。
- [`@y7nt/bot-milky`](packages/bot-milky) — 可选兼容 **Milky v1.3.0** Bot 协议插件（新 Bot 场景主力推荐官方插件仓库中的 **`y7nt-bot-onebot11`**）。
- [`@y7nt/daemon`](packages/daemon) — 跨进程 Named-Pipe / UDS 守护进程，承载 Layer 3 运行时、多 QQ 实例路由、零 Base64 二进制帧与结构化 `daemon.reloadPlugin`。
- [`@y7nt/cli`](packages/cli) — 命令行工具（`setup`、`init`、`doctor [--fix|--strict]`、`status`、`config`、`logs`、`plugin`、`plugin reload`、`dev --watch`、`market list`、`link`、`unlink [--force]`、`migrate`、`launch --zero-disk`、`daemon`）。
- [`examples/`](examples/README.md) — 3 个可运行零依赖示例工程（`hello-gui-plugin`、`echo-bot-milky`、`native-event-plugin`）。

---

## 常用 CLI 命令速查

```bash
y7nt --version                                      # 查看当前版本
y7nt setup [--qq-dir <dir>] [--persist] [--dry-run] # 一键初始化 Profile 并链接签名安全 app.asar 垫片（可选启用守护）
y7nt persist enable|status|disable [--dry-run]      # 管理跨版本持久化守护（同步脚本、自启与快捷方式包装）
y7nt doctor [--fix] [--strict] [--profile <dir>]    # 体检 / 自动修复并同步版本 / 严格退出码检查
y7nt status [--qq-dir <dir>] [--profile <dir>]      # 汇总宿主、vNext 插件、内核授权状态与权限统计
y7nt init [dir] [--bot | --ui]                      # 创建目标版本 >=1.0.0 的插件脚手架
y7nt config list|get|set|reset [--profile <dir>]    # 管理 configs/y7nt-config.json
y7nt logs [--profile <dir>] [--lines N] [--level L] # 查看脱敏后的 logs/y7nt-boot.log 尾部
y7nt plugin list|enable|disable|remove|audit        # 插件生命周期管理与风险扫描
y7nt plugin reload <id> [--profile <dir>] [--json]  # 热重载插件（退出码 0 成功 / 2 待重启 / 1 失败；--hmr-url 仅限 Header Bearer）
y7nt dev --watch <pluginDir> [--debounce-ms 250]    # 监听构建产物并防抖热重载（含稳态探测与 EBUSY 重试）
y7nt plugin permissions <id> [--profile <dir>]      # 查看插件声明、已授与待授权权限
y7nt plugin grant <id> [--all | --perm <p>]         # 授权扩展权限或内核权限
y7nt plugin revoke <id> [--all | --perm <p>]        # 撤销已授予权限
y7nt plugin install <zip|manifest|dir|official/id>  # 安装本地包或 SHA-256 校验的官方仓库插件
y7nt plugin update [<id>|--all] [--mirror <preset>] # 检查并更新已安装的官方仓库插件
y7nt market list [--source official|community]      # 浏览官方仓库或社区插件列表
y7nt link --app-dir <dir> --entry <js> [--mode auto|app-asar|app-launcher]  # 默认写入签名安全 app.asar 垫片
y7nt unlink --app-dir <dir> [--force]               # 移除垫片或还原原始 app_launcher/index.js
y7nt migrate --from <dir> [--to <dir>] [--dry-run]  # 非破坏性迁移 LiteLoaderQQNT Profile
y7nt launch [--qq <QQ.exe> | --qq-dir <dir>]        # 默认自愈同步所有版本后启动原版签名 QQ.exe
y7nt launch --zero-disk --qq <QQ.exe> [--dry-run]   # 实验性（QQNT.dll 拦截 NODE_OPTIONS）
y7nt daemon start|status|stop [--profile <dir>]     # 分进程守护进程控制
```

---

## 文档导航与社区

- **[OneBot v11 快速对接指南（NoneBot2 / Koishi / AstrBot）](docs/onebot-v11-quickstart.md)**
- [更新日志（CHANGELOG.md）](CHANGELOG.md)
- [贡献指南（CONTRIBUTING.md）](CONTRIBUTING.md)
- [安全与合规策略（SECURITY.md）](SECURITY.md)
- [安全模式与性能架构](docs/security-and-performance.md)
- [五层架构总览](docs/architecture.md)
- [插件开发指南（含 `y7nt:perf` 与 `registerSettingsPage`）](docs/plugin-development.md)
- [Bot SDK 参考（OneBot v11 & Milky v1.3.0）](docs/bot-sdk.md)
- [从 LiteLoaderQQNT 迁移](docs/migration-from-llqqnt.md)
- [兼容性矩阵](docs/compatibility-matrix.md)
- [官方插件仓库 `psenY/Y7NT-Plugins`](https://github.com/psenY/Y7NT-Plugins)

---

## 合规声明、致谢与许可证

- **净室 MIT 合规：** Y7NT 不包含亦不分发任何腾讯 QQNT 二进制文件、`.dll` / `.exe` / `.node` / `.asar` 产物、二进制补丁器、签名绕过或传染性协议（`GPL` / `LGPL` / `AGPL`）代码。安全边界与漏洞报告流程详见 [SECURITY.md](SECURITY.md)。
- **致谢：** [LiteLoaderQQNT](https://github.com/LiteLoaderQQNT/LiteLoaderQQNT)（MIT，为 `manifest_version: 4` 兼容层提供规范参考）；[Milky](https://github.com/SaltifyDev/milky)（MIT，由 `@y7nt/bot-milky` 提供可选兼容实现）。
- **许可证：** [MIT](LICENSE) © Y7NT Contributors

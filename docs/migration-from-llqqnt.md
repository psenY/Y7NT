# 从 LiteLoaderQQNT 迁移

Y7NT 为现有 LiteLoaderQQNT 插件提供两条迁移路径：

1. **直接兼容运行（最快）：** 通过 `@y7nt/compat-liteloader-v4` 直接加载已有 `manifest_version: 4` 插件。
2. **原生迁移（长期推荐）：** 迁移至 Manifest vNext（`manifestVersion: 2`）与 `@y7nt/sdk`。

## 底层架构变更对照

| 传统 LLQQNT 模式 | QQNT 9.9.33+ / Electron 40+ 下的问题 | Y7NT 方案 |
| --- | --- | --- |
| `session.setPreloads()` 猴子补丁 | Electron 40 调用 `setPreloads()` 会清空 `type: "frame"` 预加载脚本，引发弹窗重注册风暴 | 基于 `registerPreloadScript` / `getPreloadScripts` 的 `UnifiedPreloadRegistry` |
| 预加载中的同步 `XMLHttpRequest` / `ipcRenderer.sendSync` | 阻塞主线程/渲染线程，且在沙箱预加载中直接失效 | 深度冻结的 `globalThis.LiteLoader` 快照 + 纯异步 `ipcRenderer.invoke` |
| 外部 `qwqnt-ipc-interceptor` 插件（`GPL-3.0` / `AGPL-3.0-only`） | 全局 `isProxySession` 标志跨窗口污染；悬空监听器导致内存泄漏 | 净室 MIT `ipc_interceptor` 服务，接入零通配符 `compat-ipc`，按窗口隔离并支持可选 `timeoutMs` TTL |
| 简陋的 `local:///` URL 解码 | 在 Windows 空格、`#`、`%`、Unicode 下异常；易受 `..` 或符号链接父目录越界影响 | `resolveRealPathWithAncestors()` 边界校验 + `Range`（`206`/`416`）、`HEAD`、扩展媒体/字体/`.wasm` MIME 与 `corsEnabled: true` |
| 重复 slug / 未排序目录扫描 | 两个目录共享同一 `slug`（如 `euphony`）时加载顺序不确定 | 排序 `readdirSync` + `compareSemver()`（择高版本）+ `duplicates` / `cycles` / `missingDependencies` / `disabledDependencies` 警告 |
| 未校验的插件 slug / 简陋 ZIP 解压 | 路径穿越（`..`、`/`、`\`）、Zip-Slip 与符号链接逃逸 | `isSafePluginSlug()` + 同级目录原子暂存安装 + `5,000` 条目 / `256 MB` 上限 + 失败关闭的 `python3 zipfile` / 9 列 `unzip -Z -l` 回退 |
| 目录扫描使用 `dirent.path` | 触发 Node 24 `DEP0178` 弃用告警 | 显式目录路径拼接 |
| 热路径 `fs.*Sync` / 未释放窗口引用 | 长时间运行后导致托盘弹窗卡顿数秒 | 绑定生命周期的 `ctx.effect` 清理、异步缓存配置与不持有已销毁句柄的窗口追踪器 |

## GitHub 访问方式与镜像加速

在安装官方插件仓库（`psenY/Y7NT-Plugins`）插件或拉取社区列表时，可通过 `--mirror` 或设置面板 **`插件商店`** 选择以下访问方式：

| 访问方式 | 预设值 | 前缀 URL |
| --- | --- | --- |
| **直连 GitHub** | `direct` | 直接请求 GitHub 源站（无前缀） |
| **`gh-proxy` 加速** | `gh-proxy` | `https://gh-proxy.com/` |
| **`ghfast` 加速** | `ghfast` | `https://ghfast.top/` |
| **`ghproxy.net` 加速** | `ghproxy-net` | `https://ghproxy.net/` |
| **自定义镜像前缀** | `--mirror https://your-proxy.example/` | 用户指定的 `https://` 前缀（回环测试允许 `http://`） |

- **直连失败自动回退（默认开启）：** 当直连或选定镜像发生网络错误、超时、HTTP `5xx`/`408`/`429` 时，自动按序回退至其余可用预设。
- **始终强制 SHA-256 校验：** 自动回退**绝不会跳过或弱化官方插件仓库的 SHA-256 校验**；摘要不匹配或缺失时立即失败关闭并停止安装，绝不降低安全底线。

```bash
# 直连 GitHub（失败时默认自动回退至可用加速镜像）
y7nt plugin install official/y7nt-essentials --mirror direct

# 使用内置加速镜像预设
y7nt plugin install official/y7nt-essentials --mirror gh-proxy
y7nt plugin install official/y7nt-essentials --mirror ghfast
y7nt plugin install official/y7nt-essentials --mirror ghproxy-net

# 使用自定义 HTTPS 镜像前缀
y7nt plugin install official/y7nt-essentials --mirror https://your-proxy.example/
```

## 使用 CLI 迁移与管理插件

所有只读诊断命令默认脱敏敏感令牌：

```bash
# 1. 非破坏性迁移（绝不修改或删除 --from 目录）
y7nt migrate --from <old-llqqnt-dir> --to <y7nt-profile-dir> [--skip-redirect-pic] [--dry-run]

# 2. 对指定 Profile 执行只读诊断（优先识别 configs/ 与 logs/，兼容 data/ 回退）
y7nt doctor --profile <y7nt-profile-dir> [--qq-dir <dir>] [--json]

# 3. 查看统一状态快照（QQNT、启动器链接、securityProfile、守护进程/实例、路由、插件数量）
y7nt status [--qq-dir <dir>] [--profile <y7nt-profile-dir>] [--json]

# 4. 查看或更新 configs/y7nt-config.json（严格校验，开启 bot 模式时显式提醒）
y7nt config list|get|set|reset [--profile <y7nt-profile-dir>] [--json]

# 5. 查看脱敏后的 logs/y7nt-boot.log 尾部（自动剥离 Bearer/token/authorization 模式）
y7nt logs [--profile <y7nt-profile-dir>] [--lines N] [--level INFO|WARN|ERROR] [--json]

# 6. 插件生命周期、权限、官方插件仓库安装与只读兼容性/风险扫描
y7nt plugin list [--profile <dir>] [--json]
y7nt plugin audit [--profile <dir>] [--json]
y7nt plugin permissions <id> [--profile <dir>] [--json]
y7nt plugin grant <id> [--all | --perm <p>] [--profile <dir>] [--json]
y7nt plugin revoke <id> [--all | --perm <p>] [--profile <dir>] [--json]
y7nt plugin enable <slug> [--profile <dir>] [--json]
y7nt plugin disable <slug> [--profile <dir>] [--json]
y7nt plugin install <path.zip|manifest.json|dir|official/<id>> [--mirror <preset|url>] [--registry <url>] [--profile <dir>] [--json]
y7nt plugin remove <slug> [--profile <dir>] [--delete-data] [--immediate] [--json]
```

> `y7nt plugin remove` 默认将删除请求写入 `data/LiteLoader/config.json`（`deleting_plugins`）；附加 `--immediate` 可立即删除，附加 `--delete-data` 可同时清理插件数据与缓存。

## 在三标签页设置面板中管理插件

打开 QQNT 设置中的 **Y7NT → 插件管理** 或 **Y7NT → 插件商店**：

- **`插件商店`（官方插件仓库 + 社区列表）：** 同时浏览官方插件仓库 `psenY/Y7NT-Plugins` 与 LLQQNT v4 社区列表，支持切换 GitHub 访问方式/镜像预设、检查更新以及经 SHA-256 校验安装官方插件仓库插件。
- **第三方插件徽标透明度：** 默认**不给**普通插件或第三方 LLQQNT v4 插件贴「安全」背书徽标；仅在需要额外权限（`扩展权限` / `内核权限` / `待授权` / `需重审`）或检测到具体风险（`已归档`、`setInterval`、`sendSync`、`.node`、`冲突`、`慢调用`）时显示提示徽标。基础权限插件注明「标准权限（无需额外授权）」。
- **`replaces` 冲突处理：** 当 Manifest vNext 插件声明 `replaces: ["legacy-slug"]` 且旧插件已安装时，Y7NT 会标记冲突并在 UI 中提供**一键禁用**（或在商店安装时弹窗确认）。
- **三级权限授权：** 通过弹窗直接授予或撤销 `扩展权限` / `内核权限`（新增敏感权限时标记 `需重审`）。
- **声明式 `configSchema` 表单：** 声明了 `configSchema` 的 vNext 插件会自动渲染原生设置控件，无需脆弱的 HTML 注入。
- **拖拽安装：** 将 `.zip` 或 `manifest.json` 拖入列表放置区（`.y7nt-dropzone`），经 `installPluginFromFile()` 原子暂存并支持失败回滚。
- **键盘导航与无障碍弹窗：** 按 `/` 聚焦搜索框，按 `Esc` 关闭弹窗或清空搜索；`SettingModal` 设置 `role="dialog"`、`aria-modal="true"` 并在关闭后恢复焦点。
- **富插件卡片与脱敏诊断：** 展示 `thumb`（兼容 `thumbnail` 别名）、`authors`、`http(s):` 白名单 `repository` 链接、`dependencies` 徽章以及 `慢调用 N/5` 预警；在 **Y7NT 信息** 中点击 **`复制诊断信息`** 可导出已剥离令牌与账号 ID 的 JSON 报告。

## 以编程方式运行现有 `manifest_version: 4` 插件

```ts
import { createLiteLoaderCompatAdapter } from "@y7nt/compat-liteloader-v4";

const adapter = createLiteLoaderCompatAdapter({
  ctx,
  paths: {
    root: profileRoot,
    profile: profileRoot,
    data: path.join(profileRoot, "data"),
    plugins: path.join(profileRoot, "plugins"),
  },
  versions: {
    qqnt: "9.9.33-51728",
    electron: process.versions.electron,
  },
});
```

### 已支持的 `manifest_version: 4` 字段

- `slug`（经 `isSafePluginSlug` 校验）、`name`、`version`、`type`（`extension` | `theme` | `framework`）
- `platform`（`win32` | `windows` | `linux` | `darwin` | `macos`）
- `dependencies`（拓扑排序；`ipc_interceptor` 由宿主虚拟提供；对 `cycles`、`missingDependencies`、`disabledDependencies` 发出警告）
- `injects.{main, preload, renderer}`
- `description`、`authors`、`repository`、`icon`、`thumb`（及非标准 `thumbnail` 别名）

### 生命周期钩子映射

| LLQQNT 钩子 | Y7NT 兼容钩子 |
| --- | --- |
| `onBrowserWindowCreated(win)` | `adapter.onBrowserWindowCreated(trackedWin)` |
| `onSettingWindowCreated(win)` | `adapter.onSettingWindowCreated(trackedWin)` |
| `onLogin(uid)` | `adapter.onLogin(identityOrUid)` |
| `LiteLoader.api.config.get/set` | 异步 `ipcRenderer.invoke("y7nt:ll:config:get/set", ...)` |
| `LiteLoader.api.openExternal(url)` | `safeOpenExternal()`（仅限 `http:`、`https:`、`mailto:`） |
| `local:///` 自定义协议 | `adapter.handleLocalRequest(req)` / `adapter.resolveLocalUrl(url)` |

### 使用 `ipc_interceptor` 的插件作者注意

通过 `interceptIpcSend` 或 `interceptIpcReceive` 等待回复时，请显式传入 `timeoutMs`（或依赖宿主 `defaultTimeoutMs`），以便对方无响应时监听器能自动过期释放，并务必在卸载时调用返回的 disposer 函数。

## 迁移至 Manifest vNext（`manifestVersion: 2`）

| LLQQNT v4 | Y7NT Manifest vNext |
| --- | --- |
| `manifest_version: 4` | `manifestVersion: 2` |
| `slug` | `id`（小写 kebab-case / 反向域名） |
| `injects` | `entry` |
| `platform` | `platforms`（`win32` \| `linux` \| `darwin`） |
| `dependencies` | `services.required` / `services.optional` |
| 手动注入设置页 HTML | `configSchema` + `ctx.electron.registerSettingsPage()` |
| 全局 `data/<slug>` | `ctx.paths.dataDir` 或按账号隔离 `ctx.isolate(uin, uid)` |

可使用 `@y7nt/compat-liteloader-v4` 中的 `convertManifestV4ToVNext(manifest)` 快速生成新清单，或使用 `y7nt init` 创建模板工程。

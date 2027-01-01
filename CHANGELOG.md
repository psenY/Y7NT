# 更新日志（Changelog）

本文件记录 Y7NT 的全部重要变更。

格式遵循 [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)，版本号遵循[语义化版本规范（SemVer）](https://semver.org/spec/v2.0.0.html)。

## [Unreleased]

## [1.2.2] - 2027-01-01

修复 QQNT `9.9.39+` 托盘图标悬停消息浮窗消失问题，并修复 `compat-ipc` 对 `lite-tools@4.1.0` `replace` 参数格式的兼容缺陷。

### Fixed
- **修复托盘消息浮窗与隐藏窗口被强制节流（`packages/core/src/launcher/electron-bridge.ts`）：** 此前 `applyBackgroundThrottling` 在 `perfBoost` 模式下对所有非 `main`/`chat` 窗口调用 `setBackgroundThrottling(true)`，导致隐藏创建的 `TrayNotificationWindow`（`#/tray-notification`）、`TrayMenuWindow`（`#/tray-menu`）以及预热 `#/blank` 窗口池、`lightWindow`、`hiddenWindow`、`exBaseEmptyWindow` 和音视频通话窗口在 Chromium 中挂起首次绘制（`first-contentful-paint`），阻断 `trayApi.layoutNotificationWindow` → `showInactive()` 链路。现改为对 `main`/`chat`/`tray-notification`/`tray-menu` 保持 `setBackgroundThrottling(false)`，仅对 `settings`/`image-viewer`/`devtools`/`login` 且未显式声明 `webPreferences.backgroundThrottling: false` 的窗口启用节流，对 `other` 窗口保留 QQNT 原生配置。
- **补齐页内路由监听（`packages/core/src/launcher/electron-bridge.ts`）：** 在 `dom-ready`、`did-navigate` 之外新增 `did-navigate-in-page` 监听并在销毁/分离时同步移除，确保从 `#/blank` 池页内切换到 `#/tray-notification`、`#/tray-menu` 等路由的窗口也能及时应用正确的节流策略。
- **修复 `compat-ipc` `replace` 返回完整参数数组时的参数错位（`packages/core/src/launcher/compat-ipc.ts`）：** 新增 `normalizeLegacyReplacedArgs`，兼容上游 `qwqnt-ipc-interceptor` 与 `lite-tools@4.1.0` 的 `interceptIpcSend` 返回 `[channel, ...payload]` 及 `interceptIpcReceive` 返回 `[event, internal, channel, payloadArgs]` 的契约，避免向 `ipc-bus` 重复传入频道名导致下游参数右移。

### Verified
- 更新 `llqqnt-v4-parity.test.mjs` 覆盖 `tray-notification`/`tray-menu`/`other`/显式 `backgroundThrottling: false` 与 `#/blank` → `#/tray-notification` 页内路由回归用例，并在 `perf-benchmark.test.mjs` 新增 `lite-tools@4.1.0` `replace` 参数归一化回归测试。

## [1.2.1] - 2027-01-01

设置面板去 AI 化与原生 QQNT 风格改版：围绕日常使用重构信息层级与交互文案，对齐 QQNT / LiteLoaderQQNT 原生设置页视觉习惯，减少视觉噪音并让关键开关更直白可控。

### Changed
- **导航与信息架构重构：** 顶部标签精简为 `Y7NT`、`插件管理`、`插件商店` 三页；`Y7NT` 首页顶部采用 5 列 LiteLoaderQQNT 风格版本信息条（含 `QQNT` 版本），移除营销文案、多余徽标胶囊及冗余 KPI / 遥测统计卡片。
- **直白中文设置与渐进披露：** 将运行与安全选项改为通俗中文文案，新增可即时生效的 `跟随 QQ 更新` 开关，并将模式切换改为更直观的反向开关 `启用 Bot 与底层协议支持`；`本地接口 / 复制 Token` 仅在本地接口启用时按需展示；`高级与诊断` 区域默认折叠。
- **插件管理与插件商店降噪：** 精简插件卡片信息密度与操作排版；插件商店的镜像源设置改为可折叠条，默认保持界面清爽。
- **中文无衬线字体规范：** 统一设置面板为原生感中文无衬线字体栈，提升与 QQNT 主界面的融合度与阅读舒适度。

## [1.2.0] - 2027-01-01

新版 QQNT 兼容与零二进制补丁持久化版：引入签名安全 `resources/app.asar` 引导垫片与三层跨版本持久化守护，全面适配 QQNT `9.9.39-56224+`，并修复渲染进程热重载 `y7nt:` 协议 ESM 导入报错。

### Added
- **签名安全 `resources/app.asar` 引导垫片（`packages/core/src/boot/mini-asar.ts`, `packages/cli/src/link.ts`）：** 纯 JS Chromium Pickle / ASAR v1 打包与原子写入，仅写入独立的 `resources/app.asar` 垫片，**零修改** `QQ.exe`、`QQNT.dll`、`resources/app/package.json`、`application.asar`、`wrapper.node` 与 `major.node`，完全适配新版 QQNT `9.9.39-56224+` 与腾讯数字签名校验。
- **三层零二进制补丁跨版本持久化机制：**
  1. **运行时自动迁移（`CrossVersionMigrator`）：** 由 `autoMigrateOnUpdate`（默认 `true`）控制，监听 `versions/` 目录与 `readyVersion` 变更，在 QQ 重启前自动为新版本生成 `resources/app.asar` 垫片；
  2. **离线更新/重装守护（`y7nt persist enable|status|disable`）：** 在 `<profile>/configs/` 维护零依赖自愈同步脚本 `y7nt-sync.cjs` 与静默启动器 `y7nt-launch.vbs` / `y7nt-launch.sh`；Windows 下注册 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\Y7NTAutoSync` 登录同步并备份接管用户可写快捷方式，公共桌面不可写时保持原文件不动并回退创建用户桌面 `QQ (Y7NT).lnk`；
  3. **一键自愈与状态诊断：** 智能 `y7nt launch` 在启动原版签名 `QQ.exe` 前自动同步全部有效版本；`y7nt doctor --fix` 自动补齐目录、重连/升级启动器并同步版本；`y7nt setup --persist` 初始化时一键启用跨版本守护。

### Fixed
- **修复渲染进程热重载 `y7nt:` 协议 ESM 导入报错（`packages/core/src/launcher/preload-bundle.ts`）：** 改由 `webFrame.executeJavaScript` 在主世界执行动态 `import()`（避免预加载隔离环境报错），同时在预加载隔离世界保留带 128-bit nonce 鉴权的 IPC 白名单桥（不暴露原始 `ipcRenderer` 或无作用域 `invoke`/`on`，epoch 推进、卸载或激活失败时立即吊销 nonce 并移除监听）；统一启动加载与热重载的 `deactivate()` / disposer / `<style data-y7nt-plugin>` 清理路径。

### Verified
- 新增 `mini-asar.test.mjs`、`cross-version.test.mjs`、`persist.test.mjs` 及 `hr-protocol-preload.test.mjs` 双世界主世界热重载与 nonce 鉴权测试。

## [1.1.4] - 2027-01-01

界面排版修复版：修复约 800px 窄窗口 QQNT 设置页中的横向溢出与右侧裁切问题，并改用容器查询（`@container`）实现窄屏自适应布局。

### Fixed
- **窄窗口防溢出约束（`packages/core/src/electron/settings-ui-styles.ts`）：** 为 `.y7nt-setting-view`、`.tab-view` 与 `.y7nt-panel` 增加 `min-width: 0`、`max-width: 100%` 与 `overflow-x: hidden`，并将 `overflow-wrap: anywhere` 与 `flex-wrap: wrap` 应用到卡片、横幅、插件行、配置行、输入控件及统计键值等容器，消除约 800px QQNT 窗口下的横向滚动条与右侧按钮裁切。
- **徽章省略号与悬停提示（`packages/core/src/electron/settings-ui-styles.ts`, `packages/core/src/electron/settings-ui.ts`）：** 为 `.y7nt-badge` 增加 `max-width: 100%`、`overflow: hidden` 与 `text-overflow: ellipsis`（配 `.y7nt-badge-t{display:block}`），并为「替代: …」「冲突: …」徽章补充 `title` 属性以在悬停时查看完整列表。
- **容器查询响应式布局（`packages/core/src/electron/settings-ui-styles.ts`）：** 为 `.y7nt-panel` 启用 `container-type: inline-size`，将 `@media (max-width: 600px)` 迁移为 `@container (max-width: 620px)`，在 QQNT 右侧设置栏变窄时自动切换为单列布局并左对齐操作控件。

### Verified
- 新增 `w3-ui.test.mjs` CSS 断言（`min-width:0`、`overflow-x:hidden`、`container-type:inline-size`、`@container (max-width:620px)` 及 `.y7nt-badge` 省略号），并通过 Chromium `800×760` 实测零横向溢出。

## [1.1.3] - 2027-01-01

交互体验与错误处理增强版：支持同功能旧插件冲突一键停用并安装，已停用旧插件不再误报冲突，并将全量用户可见错误提示统一翻译为直白中文。

### Added
- **结构化冲突错误 `ERR_REPLACES_CONFLICT`（`packages/plugin-market/src/{types.ts,registry.ts,index.ts}`）：** 在 `MarketErrorCode` 中新增 `"ERR_REPLACES_CONFLICT"`，`InstalledPluginInfo` 新增可选 `disabled?: boolean`，`MarketError` 新增可选 `conflicts?: ReplacesConflict[]`；`installResolved()` 检测到冲突时抛出带中文提示与 `conflicts` 列表的 `MarketError`。
- **同功能旧插件一键处理弹窗（`packages/core/src/electron/settings-ui.ts`）：** 安装遇 `ERR_REPLACES_CONFLICT` 时不再弹出红色失败提示，而是弹出「发现同功能旧插件」确认窗，提供「停用旧插件并安装」「保留旧插件继续安装」「取消」三个选项，并展示友好的插件名称与版本；停用的旧 v4 插件自动标记 `v4_compat` 并提示重启后彻底卸载。
- **全量中文错误翻译 `fmtErr(raw, code)`（`packages/core/src/electron/settings-ui.ts`）：** 覆盖 `ERR_REPLACES_CONFLICT`、`ERR_SHA256_MISMATCH`、`ERR_HTTP_404`、`ERR_NOT_ZIP`、`ERR_INVALID_MANIFEST`、`ERR_TIMEOUT`、`ERR_NETWORK`、`EPERM`/`EBUSY`、`forbidden-sender` 与 `market-unavailable`。

### Fixed
- **跳过已停用旧插件的冲突检测（`packages/plugin-market/src/registry.ts`, `packages/core/src/launcher.ts`）：** `checkReplacesConflicts()` 跳过 `plugin.disabled === true` 的条目；`launcher.ts` 的 `getInstalledPlugins()` 为 vNext 与 v4 插件实时注入 `disabled` 状态。
- **冲突选项与结构化错误透传（`packages/core/src/launcher/compat-loader.ts`）：** `callMarket()` 保留 `MarketError` 的 `errorCode` 与 `conflicts`；`y7nt:market:install` 支持 `disableReplaceConflicts: true` 与 `conflictSlugs`，安装成功后按安全白名单停用旧插件并返回 `disabledConflicts`（不阻碍新 vNext 插件实时热启用）。

### Verified
- 新增 `market.test.mjs` 已停用冲突忽略与 `ERR_REPLACES_CONFLICT` 断言，以及 `w3-ui.test.mjs` 冲突弹窗一键停用安装与全量 `fmtErr` 中文翻译回归测试。

## [1.1.2] - 2027-01-01

一致性热修版：消除插件热重载「立即生效」与待重启黄色横幅之间的矛盾提示，补齐商店安装授权布尔值契约，并支持插件移除 `preload` 迁移至零预加载 `ipcChannels` 时平滑热升级。

### Fixed
- **移除 `preload` 时平滑热重载（`packages/core/src/launcher/hot-reload.ts`）：** 保持 `diffEntryHashes(prev, next).preloadChanged` 纯函数语义不变；在 `onAfterSwap` 与 `reloadPlugin` 中仅当 `diff.preloadChanged && nextHashes.preload !== undefined`（新增或修改 `preload`）时返回 `preload_changed` 要求重启，移除 `preload` 时实时热重载 `main` 与 `renderer`（`restartRequired: false`）。
- **市场安装显式返回授权布尔值（`packages/core/src/launcher/compat-loader.ts`）：** `y7nt:market:install` 在 `reloadRes` 与 `afterSwapResult` 分支均显式返回布尔值 `requiresApproval`、`pendingApproval` 与 `pendingReapproval`，防止前端回退推断误弹授权窗口。
- **待重启横幅自动清零与互斥提示（`packages/core/src/electron/settings-ui.ts`）：** 新增 `store.cfgRestart` 与 `syncRestartBanner()`（在 `clrPr` 与 `refreshState` 调用），当无待重启插件且无配置待重启时自动清空 `store.restartMsg`；`installFromMarket` 严格遵循后端授权布尔值并采用互斥的三分支提示（需确认权限 / 需重启附原因 / 热重载立即生效）。

### Verified
- 新增 `hr-coordinator.test.mjs` 预加载新增/修改/移除回归测试及 `w3-ui.test.mjs` 授权升级、首次安装提示与横幅自动清零回归测试。

## [1.1.1] - 2027-01-01

紧急修复版：修复真实 QQNT `9.9.33-51728` 使用 `app://./renderer/index.html#/setting` 加载设置页时被宿主 IPC 来源白名单拦截的问题，并强化拒绝日志与设置页错误状态处理。

### Fixed
- **允许 QQNT 渲染器协议访问宿主 IPC（`packages/core/src/launcher/hot-reload.ts`）：** 在 `ALLOWED_HOST_IPC_SCHEMES` 中新增 `app:`、`appimg:`、`application:`、`qqnt:`（同时继续严格拒绝 `http:`、`https:`、`data:`、`blob:`、`javascript:`、`ws:`、`wss:`），并更新 JSDoc 说明。
- **拒绝来源去重告警日志（`packages/core/src/launcher/compat-loader.ts`, `packages/core/src/launcher.ts`）：** `addHostHandle` 在 `!isHostIpcSenderAllowed(ev)` 时按 `channel + protocol` 去重输出脱敏后的 `WARN` 启动日志（剥离查询参数/片段并对 `data:`/`javascript:`/`blob:` 脱敏），避免未来 QQNT 协议变化时静默失败。
- **设置页 `refreshState` 错误处理（`packages/core/src/electron/settings-ui.ts`）：** 当 `getState()` 返回空值或 `{ ok: false }` 时写入 `store.errorMsg`、弹出 danger Toast 并保留已有 `store.state` 不被覆盖；同时忽略 `perfApi.getMetrics()` 返回的 `{ ok: false }` 错误对象。

### Verified
- 新增 `hr-coordinator.test.mjs` 协议白名单/黑名单回归测试及 `w3-ui.test.mjs` `forbidden-sender` 状态保留回归测试。

## [1.1.0] - 2026-12-31

Y7NT **插件热重载正式版**：引入 **`HotReloadCoordinator`** 原子协调器、**零预加载（Zero-Preload）Manifest vNext 架构**与 **`y7nt://plugins/<id>/`** 显式路由、**4 码 `待重启` 原因分类与设置面板热重载 UX**、开发者 **`y7nt plugin reload`** 与 **`y7nt dev --watch`** 工作流，并通过全量 **301/301** 测试、**91/91** `Y7NT-Plugins` 测试及 **9/9** 50 周期浸泡泄漏门禁验证。

### Added
- **`HotReloadCoordinator` 宿主热重载协调器（`@y7nt/core`）：**
  - 按插件独立互斥锁（`withPluginLock`）、单调递增 `epoch`、`swapping` 屏障（重载期间拦截 `y7nt://plugins/` 请求并返回 `503` + `Retry-After: 1`）与按入口 SHA-256 差异比对。
  - 支持 `onBeforeSwap` / `onAfterSwap` / `onRollback` 原子回滚钩子；精准驱逐 CJS 传递依赖子树 `require.cache`（跳过 `node:*`、`electron` 与 `node_modules/@y7nt/*`）。
  - 集成 `HostRouter.closePluginConnections`，重载时发送 RFC 6455 **`1012`**（禁用/卸载发送 **`1001`**）。
- **零预加载（Zero-Preload）Manifest vNext 架构（`@y7nt/core`, `@y7nt/sdk`）：**
  - 新增 `manifest.json` **`ipcChannels: { invoke, events }`** 声明规范（拒绝宿主管控前缀），在隔离世界中按插件注入最小作用域能力桥 `{ invoke, on, ipc }`（不暴露无作用域 `window.y7nt.invoke` 或原始 `ipcRenderer`）。
  - 新增显式 **`y7nt://plugins/<id>/`** 协议路由：`realpath` 固定防逃逸、拦截 win32 NTFS ADS `:` 分段、全程 `Cache-Control: no-store`，并通过 `?hmr=<epoch>` 绕过 `codeCache`。
  - 渲染端 HMR 契约统一为具名 `activate(toolkit, { signal })` / `deactivate()` + `<style data-y7nt-plugin="<id>">` 自动清扫（**`2,000 ms`** 超时保护；不再在主世界重复加载由协调器托管的 vNext 渲染器）。
  - 配合官方插件仓库 `Y7NT-Plugins` 迁移，累计移除 5 款 GUI 插件 **`26,857 B`（`26.23 KiB`）** 的 `dist/preload.cjs`。
- **热重载设置面板 UX 与安全加固（`@y7nt/core`）：**
  - 引入 **4 码 `待重启` 原因分类**（`prReasons: Map<slug, ReasonCode[]>`）：`v4_compat`（`待重启 · v4`）、`preload_changed`（`待重启 · 预加载`）、`tier2_first_activation`（`待重启 · 内核`）、`reload_failed`（`待重启 · 回退`），各附中文提示说明并诚实界定 LLQQNT v4 插件需重启 QQ。
  - 新增**逐卡片「热重载」按钮**（v4 卡片禁用并提示原因）、批量更新**三计数汇总 Toast**（`更新完成：已热重载 X 项，待重启 Y 项，失败 Z 项`）、`renderSettingsPages` 焦点/光标/滚动保持守卫，以及 **`[立即重启 QQ]`**（`relaunchQQ`，含 `--zero-disk` 警示与零 Shell 注入启动参数构造）。
  - 新增 `packages/core/test/hr-50cycle-soak.test.mjs`（**9/9** 泄漏门禁）与扩展 `packages/core/test/cross-repo-vnext-e2e.test.mjs`（零预加载、`ipcChannels`、权限升级拦截、`1012` 关闭码与 **39.1 ms** 6 插件批量热重载）。
- **开发者 CLI 热重载工作流与守护进程对齐（`@y7nt/cli`, `@y7nt/daemon`）：**
  - 新增 **`y7nt plugin reload <id> [--profile <dir>] [--hmr-url <ws://127.0.0.1:...>] [--token <bearer>] [--json]`**：默认走 `DaemonPipeClient`，可选回环 WS 仅接受请求头 `Authorization: Bearer`（严禁 `?token=` 与非回环地址）；结构化退出码 `0`（已热重载）/ `2`（待重启）/ `1`（失败）。
  - 新增 **`y7nt dev --watch <pluginDir> [--profile <dir>] [--debounce-ms 250]`**：忽略 `node_modules`/`.git`/`*.tmp`/`*.swp`/`*.bak`、滚动防抖、构建就绪稳态探测（`manifest.json` 合法、入口 `size > 0`、`mtimeMs+size` 跨 `120 ms` 稳定）、`EBUSY`/`EACCES` 退避重试（`100/250/500 ms`）以及单会话 50 次 `.mjs` 重载提示。
  - `@y7nt/daemon` 的 `daemon.reloadPlugin` 返回结构化 `{ ok, id, status, reason?, durationMs, error? }`（兼容原有字段）。

### Changed
- **剪贴板 Token 安全边界：** 将渲染端 `getRouterToken` 替换为宿主主进程剪贴板操作 **`copyRouterToken`**，杜绝明文 Token 进入渲染进程。
- **预算与体积实测：** `settings-ui` 移除重复 `__y7ntActivatedRenderers` 后实测 **`136,298 B`（`133.10 KiB`）raw / `40,543 B`（`39.59 KiB`）gz**（预算 `<= 140 KiB raw / <= 42 KiB gz`；gz9 `40,419 B` / `39.47 KiB`）；空懒加载 `preload` 实测 **`11,684 B`（`11.41 KiB`）raw / `4,565 B`（`4.46 KiB`）gz**。
- **严格 `safe` 模式不变：** 维持默认 0 TCP 监听端口、0 `wrapper.node` 加载与无默认绿色「安全」背书徽标策略。
- **文档与版本矩阵同步：** 更新 `README.md`、`docs/plugin-development.md` 与 `docs/compatibility-matrix.md` 至 `v1.1.0`。

### Fixed
- 修复 `settings-ui.ts` 卡片操作栏重复渲染 `[data-reload-plugin]`（「热重载」）按钮的问题（现每个卡片精确渲染 1 个按钮）。
- 修复 `launcher.ts` 中由 `HotReloadCoordinator` 托管的零预加载 vNext 渲染器同时被 `compat.bundlePluginEntries` 在主世界重复加载（`toolkit === undefined`）的问题。
- 修复 `hot-reload.ts` 权限升级前置拦截时插件状态落为 `"discovered"` 而非 `"pending-reapproval"` / `"pending-approval"` 的问题，并修正 `deactivatePluginAndDeps` 对禁用/卸载误发 `1012` 的问题（改为 `reload` 发 `1012`、其他发 `1001`）。
- 修复 `hot-reload.ts` Windows `Start-Process -ArgumentList` 含空格/引号参数拆分问题，改用标准 `CommandLineToArgvW` 环境变量引号转义（零 Shell 注入）。
- 修复 `preload-bundle.ts` 在 `activate()` 抛错/拒绝时未中止 `AbortSignal` 与未清扫 `<style data-y7nt-plugin>` 的泄漏、未在卸载时自动退订 `toolkit.on` 监听器的泄漏，以及同 `epoch` 重复回放问题。
- 修复 `electron-bridge.ts` 未拦截 win32 NTFS ADS `:` 分段的问题，并将 `plugin-manager.ts` 的 `clearPluginRequireCache` 跳过规则从 `/(?:^|\/)@y7nt\//` 收紧至 `/(?:^|\/)node_modules\/@y7nt\//`。
- 修复 `compat-loader.ts` 与 `launcher.ts` 省略 falsy `pendingRestart` 与活跃插件 `installed` 字段的问题，现显式输出布尔值 `pendingRestart` 与 `installed: true`。
- 修复 `settings-ui.ts` 操作回调无条件标为 `pendingRestart` 的问题，统一遵循后端返回的 `requiresRestart` / `restartReason`。

### Verified
- **Y7NT 工作区测试：** **301/301 通过**（`105` 套件，`0` 失败，`0` 跳过，`9,362.7 ms`）。
- **官方插件仓库 `Y7NT-Plugins`：** **91/91 通过**（`28` 套件，`0` 失败，`0` 跳过，`937 ms`），`verify:registry` 全部 6 个归档校验通过。
- **50 周期浸泡泄漏门禁（`hr-50cycle-soak.test.mjs`）：** **9/9 通过**（`.cjs` `heapUsed` `+997.7 KiB` / `17.41 KiB/cycle`，`.mjs` `+1,141.4 KiB` / `20.36 KiB/cycle`，`EventEmitter` / `SettingsRegistry` / `IpcInterceptor` / `ipcMain` / 活跃定时器净增均为 `0`，协议缓存驱逐至 `0`，`LogStore` 封顶 `1,000`）。
- **6 插件批量热重载（`cross-repo-vnext-e2e.test.mjs`）：** **`39.1 ms`**。
- **合规与打包校验：** `npm run audit:compliance`、`npm ci --dry-run --ignore-scripts`、`npm run check:pack` 与 `npm run test:examples`（`10/10`）全部通过。

## [1.0.0] - 2026-12-31

Y7NT 首个面向公众的正式发布版本：补齐一键便携安装脚本与自动发布流水线、`y7nt setup` / `doctor --fix --strict` 新手引导闭环、插件市场解包校验与离线/镜像恢复、宿主 `y7nt:perf` 与原生 `扩展设置页` 渲染、全面无障碍与主题打磨，以及跨仓库 6 款真实官方插件端到端联调。

### Added
- **便携发布包流水线与跨平台一键安装脚本（Wave 2）：**
  - 新增 `scripts/build-portable.mjs`：打包全部 7 个 `@y7nt/*` 工作区包至 `node_modules/@y7nt/*`、生成 `bin/y7nt.{cmd,ps1}` 与 `bin/y7nt`，强制执行零专有二进制检查与脱离 monorepo 冒烟测试，输出 `y7nt-v<version>-portable.{zip,tar.gz}` 与 `checksums.txt`。
  - 新增 `.github/workflows/release.yml`：推送 `v*` 标签自动运行校验、构建便携包并发布 GitHub Release。
  - 新增 `scripts/install.ps1`（Windows PowerShell 5.1+）与 `scripts/install.sh`（POSIX `sh`）：支持 `direct`、`gh-proxy`、`ghfast`、`ghproxy-net` 与自定义 HTTPS 镜像前缀回退，解压前强制校验 SHA-256（失败关闭），完成后自动调用 `y7nt setup`。
- **CLI 新手引导与诊断增强（`@y7nt/cli`, Wave 2）：**
  - 新增 `y7nt setup [--qq-dir <dir>] [--profile <dir>] [--entry <path>] [--dry-run] [--json]` 一键初始化向导。
  - `y7nt doctor` 新增 `--fix`（自动补齐缺失目录并在 QQNT 更新 `versions/config.json` 后重连启动器）与 `--strict`（检测异常时返回退出码 `1`）。
  - 增强 Windows（只读注册表 `HKLM\SOFTWARE\Tencent\QQNT`、`Uninstall\QQ`、`WOW6432Node` 与 `%LOCALAPPDATA%`）、Linux（`/usr/share/qq`、Flatpak）与 macOS（`~/Applications`）QQNT 自动探测。
  - `y7nt status` 新增展示 `loadedVNextPlugins` 与 `kernelGrantsActive`。
- **宿主服务与运行时能力扩展（`@y7nt/core`, Wave 2）：**
  - `PluginManager` 新增持久化 `registerHostService()`；启动器注册 **`y7nt:perf`** 宿主服务（提供 `getSnapshot`、`getEventLoopSnapshot`/`getEventLoopStats` 与合并指标列表 `listPluginMetrics`/`getAllPluginMetrics`/`getWatchdogMetrics`）。
  - `PermissionManager` 新增 `deleteGrant()` 支持卸载时彻底清理授权记录。
  - 接入 `updater-watch.ts` 检测 `versions/config.json` 版本变化并记录 `versionsConfigSnapshot`；默认 `safe` GUI 模式下启用每日静默更新检查调度（`scheduleDailyCheck`）。
- **设置面板原生扩展设置页与商店体验升级（`@y7nt/core`, Wave 3）：**
  - 在 **`插件管理`** 中原生渲染插件通过 `ctx.electron.registerSettingsPage` 注册的折叠式 **`扩展设置页`** 卡片（经 `sanitizeSettingsPages` 消毒并复用 `renderConfigFields`）。
  - **`插件商店`** 新增插件详情弹窗与 `详情` 按钮、**批量 `全部更新 (N)`**（防连点与汇总 Toast）、离线/网络异常横幅与 **`切换加速镜像并重试`** 一键恢复按钮、`community-v4` / `已归档` 安装确认弹窗以及搜索清空按钮。
  - 卸载确认弹窗将原开关升级为可访问复选框 **`同时清理插件数据与已授权权限`**（传递 `{ deleteData, revokePermissions }`）。
  - **`Y7NT 信息`** 新增已加载 vNext 插件列表、Tier 1/2 授权计数、每日更新检查状态及快捷跳转按钮。
  - **`插件管理`** 新增可点击 `待重启` 统计筛选与引导提示、`替代`/`冲突` 标签与防连点 **`一键停用旧插件`**。
- **开源规范与新文档（Wave 2 / Wave 4）：**
  - 新增 `CONTRIBUTING.md`、`.github/ISSUE_TEMPLATE/{bug_report,feature_request}.yml`、`.github/PULL_REQUEST_TEMPLATE.md` 以及 **[docs/onebot-v11-quickstart.md](docs/onebot-v11-quickstart.md)**（NoneBot2 / Koishi / AstrBot 对接指南）。
  - 新增 `packages/cli/test/cli-wave2.test.mjs`、`packages/core/test/w2-runtime.test.mjs`、`packages/core/test/w3-ui.test.mjs` 与 **`packages/core/test/cross-repo-vnext-e2e.test.mjs`**（端到端加载 `psenY/Y7NT-Plugins` 全部 6 款真实构建插件）。

### Changed
- **CLI 文案全面中文化：** `y7nt --help` 全面采用中文优先说明，统一使用「官方仓库」/「官方插件仓库」；`installOfficialPlugin` 在检测到 `replaces` 冲突时打印提示。
- **设置面板懒加载预算调整：** 在保持主窗口空预加载严格 `< 15 KB` 的前提下，将懒加载 `settings-ui` 预算更新为 **`140 KB` raw / `42 KB` gz**（Wave 3 实测 **`130,669 B` raw / `38,722 B` gz**，冷压缩 `62.71 ms`、缓存 `0.0017 ms`）。
- **文档与兼容性矩阵同步：** `docs/plugin-development.md` 升级 `engines.y7nt` 指南至 `>=1.0.0` 并补全 `y7nt:perf` 与 `registerSettingsPage` 说明；`docs/compatibility-matrix.md` 同步官方插件目标版本至 `1.0.0`；`README.md` 全面升级为 `v1.0.0` 公开主页并新增 Mermaid 架构图。
- **工程配置补齐：** `tsconfig.base.json` 补齐 `@y7nt/plugin-market` 路径别名；`scripts/bundle-size-summary.mjs` 纳入 `packages/plugin-market/dist/index.mjs`。

### Fixed
- **插件市场健壮性与防错（`@y7nt/plugin-market`, Wave 2）：**
  - 新增解包前 `validateStagedManifest()` 校验，失败时安全回滚并标记 `rolledBack: true`；
  - 社区 v4 插件缺少 `zipUrl`/`branch` 时在 HTTP `404` 下自动回退 `main` → `master`；
  - 新增 ZIP 魔数检查拦截返回 HTTP `200` HTML 的故障镜像（抛出 `ERR_NOT_ZIP` 并触发回退，SHA-256 始终在回退循环外强制执行）；
  - 放宽 `PLUGIN_ID_RE` 兼容合法大小写插件 ID，同时严格拒绝 `__proto__`、`constructor`、`prototype`；
  - 修复 `activate(ctx)` `profileDir` 推导错误并提供幂等 `dispose()` 清理调度定时器；
  - 记录请求 `attempts` 与 `errorCode`，修复 `fetchDualRegistry()` 中 `usedMirror` 来源取值错误。
- **启动器与预加载安全修复（`@y7nt/core`, `@y7nt/cli`, Wave 2）：**
  - `linkLauncher` 校验入口文件存在并支持 QQNT 根目录；`unlinkLauncher` 在文件缺少 `LAUNCHER_MARKER` 时默认拒绝覆盖（需 `--force`）；
  - `runtime-state.ts` 增加单调 `writeSeq` 守卫防止过期异步写覆盖同步快照；`mountMilkyPlugin()` 改为仅定向加载 `bot-milky`；
  - `preload-bundle.ts` 的 `escapeScriptJson()` 补全 `<`、`\u2028`、`\u2029` 转义；
  - `compat-loader.ts` 支持 `revokePermissions` 与延迟删除持久化并在 `togglePlugin` / `deletePlugin` 中等待异步副作用。
- **设置面板压缩器与无障碍修复（`@y7nt/core`, Wave 3）：**
  - 修复 `settings-ui-compact.ts` 中局部绑定短名长度相等时可能遮蔽外层已重命名变量的潜在 bug，新增安全 CSS 字符串压缩、连续 `var` 合并等优化；
  - 补齐 `SettingSwitch` / `SettingModal` 键盘操作、焦点陷阱、主题实时 `MutationObserver` 断开与暗/亮 `<select option>` 不透明背景令牌；
  - 修复商店卡片 `pendingDelete` 与 `pendingRestart` 优先级冲突，以及诊断导出补全 `pluginFormat` / `permissionTier` / `pendingRestart`。

## [0.10.2] - 2026-12-31

视觉全面焕新、商店按钮状态机完善、暗/亮不透明主题令牌与 CLI 商店/更新命令维护版本。已通过 **`247` 项自动化测试**（`237` 工作区 + `10` 示例，`0` 失败）。

### Added
- **悬浮 Toast 通知栈与主题同步（`settings-ui.ts`, `settings-ui-styles.ts`）：** 新增右上角悬浮 Toast 通知栈（最多 3 条、悬停暂停、点击关闭、`prefers-reduced-motion` 适配），配合暗/亮不透明主题令牌（暗色表面 `#23262b`、高亮文本 `#f0f2f5`、显式 `opacity:1` 与 `y7nt-toast-in` 入场动画防半透明叠底）并随面板实时同步暗/亮主题。
- **商店完整按钮状态机（`settings-ui.ts`, `launcher.ts`, `compat-loader.ts`）：** 完整覆盖 `安装` / `安装中` / `待授权` / `待重启` / `更新 vX.Y.Z` / `✓ 已安装` 状态转换，并在安装完成后即时回写 `pendingRestart: true`。
- **CLI 新增 `y7nt plugin update` 与 `y7nt market list`（`@y7nt/cli`）：** 支持命令行浏览官方仓库/社区列表（含分类筛选、镜像预设与自动回退）以及一键检查并更新已安装插件。

### Changed
- **商店缓存策略收紧（`@y7nt/plugin-market`）：** 将默认缓存 TTL 从 `6 h` 降至 **`15 min`**，强制刷新（`force: true` / `refresh()`）时附带 `cache: "no-store"` 并剥离 `If-None-Match` 以彻底绕过缓存，同时透传 `usedMirror` / `fallbackUsed` / `checkedAt` / `offlineFallback`。
- **分类文案调整（`settings-ui.ts`）：** 将商店/插件分类标签 `精华` 调整为 `日常`。
- **版本同步：** 根包、全部 **7 个工作区包**（含内部 `@y7nt/*` 依赖与 `package-lock.json`）、`Y7NT_VERSION`、`Y7NT_UI_VERSION` 与 `@y7nt/plugin-market` manifest 统一升级至 **`0.10.2`**。

### Fixed
- **设置面板视觉与布局修复（`settings-ui.ts`, `settings-ui-styles.ts`）：**
  - 修复商店设置卡片出现约 260px 空白的布局 bug；
  - 优化 `<select>` 在暗/亮模式下的对比度与开关控件右对齐；
  - 增加顶部留白（`padding:20px 20px 32px`），防止内容边缘被裁切；
  - 修复暗色模式下授权弹窗出现白底白字的问题（补全 Shadow DOM 与 `.y7nt-modal-body` 的完整暗色令牌及 `setting-modal.y7nt-theme-dark` 覆盖）。
- **状态展示与交互细节修复（`settings-ui.ts`）：**
  - 修复 Hero 区域矛盾徽标；
  - 当 `!hasToken`（无 Token）时禁用复制 Token 按钮；
  - `pending-approval` 状态下隐藏 `已启用` 徽标；
  - 修复 `主题` 分类计数遗漏 vNext 主题插件的问题；
  - 切换设置标签页时自动将滚动位置重置至顶部（`scrollTop = 0`）。
- **设置面板与测试：** 序列化 `settings-ui` 实测 **`124,754 B` raw / `34,902 B` gz**，全部 **`247`** 项自动化测试通过（`237` 工作区 + `10` 示例）。

## [0.10.1] - 2026-12-31

Wave B 体验、安全透明度、跨仓库兼容性与全文档中文化维护版本。已通过 **`237` 项自动化测试**（`227` 工作区 + `10` 示例，`0` 失败）。

### Added
- **GitHub 访问方式预设与直连失败自动回退（`@y7nt/plugin-market`, `@y7nt/cli`, `@y7nt/core`）：**
  - 新增 `direct`（直连 GitHub）、`gh-proxy`（`https://gh-proxy.com/`）、`ghfast`（`https://ghfast.top/`）、`ghproxy-net`（`https://ghproxy.net/`）以及自定义 HTTPS 前缀（`custom` / `--mirror <url>`）预设，统一改写 `github.com`、`raw.githubusercontent.com`、`codeload.github.com`、`objects.githubusercontent.com` 且避免重复拼接前缀。
  - 新增 `autoFallbackMirror`（默认开启，CLI 支持 `--no-auto-fallback-mirror`），在网络错误、超时、`5xx`、`408`、`429` 时自动按序回退至其余预设并反馈 `usedMirror`/`fallbackUsed`；**始终在回退循环外强制执行 SHA-256 校验**，哈希缺失或不匹配立即终止（Fail-Closed）。
  - 设置面板 **`插件商店`** 将原裸输入框升级为「GitHub 访问方式」下拉选择与「直连失败自动回退加速镜像（仍强制 SHA-256 校验）」开关。
- **全文档中文优先：** 将根目录 `README.md`、`SECURITY.md`、`CHANGELOG.md`、`docs/` 全部文档及 `examples/` 示例说明统一为中文优先表达，并在文档与 `@y7nt/sdk` 中导出 `PERMISSION_TIER_LABELS`（Tier 0 标注为 `标准权限（无需额外授权）`）。

### Changed
- **统一「官方仓库」文案：** 清理源码、设置面板、文档与更新日志中的「Y7NT 官方」表述，统一为「官方仓库」/「官方插件仓库」。
- **移除默认「安全」背书徽标：** 不再给普通插件、Tier 0 插件或第三方 LLQQNT v4 插件默认贴绿色「安全」徽标，也不再向 v4 记录写入伪造的 `permissionTier: "safe"` / `permissionStatus: "approved"`（CLI 返回中性 `tier: "v4-legacy"`、`status: "not-applicable"`）；UI 仅在需要额外权限（`扩展权限`/`内核权限`/`待授权`/`需重审`）或检测到具体风险时显示对应徽标。
- **商店缓存与元数据严谨化（`@y7nt/plugin-market`）：** 严格分离权限层级 `entry.tier` 与 `securityProfile`，透传 `author`/`license`/`homepage`，修复跨镜像切换时的 `canonicalUrl` 缓存键、重定向时剥离 `If-None-Match`、10 MiB JSON 体积上限，并避免离线回退错误推进 `lastCheckedAt`。
- **版本同步：** 根包、全部 **7 个工作区包**（含内部 `@y7nt/*` 依赖与 `package-lock.json`）、`Y7NT_VERSION`、`Y7NT_UI_VERSION` 与 `@y7nt/plugin-market` manifest 统一升级至 **`0.10.1`**。

### Fixed
- **跨仓库 vNext 渲染器激活（`preload-bundle.ts`, `settings-ui.ts`）：** 通过 `globalThis.__y7ntActivatedRenderers` 保证每窗口仅执行一次 `mod.activate?.()` / `mod.default?.activate?.()`，并隔离同步/异步异常。
- **`deleting_plugins.remove_data`（`compat-loader.ts`, `@y7nt/cli`）：** 完整兼容 `{ delete_self, delete_data, remove_data }` 字段。
- **防伪造（Anti-Spoofing）安装校验（`@y7nt/plugin-market`, `compat-loader.ts`, `settings-ui.ts`）：** `install()` / `installById()` 强制核验官方仓库条目（拒绝篡改 `zipUrl`/`sha256` 及伪装为 `community-v4` 的官方插件 ID），设置面板仅传递规范化插件 ID。
- **声明式 `configSchema` 表单增强（`settings-ui.ts`）：** 支持 `array`（逗号/换行分隔）、`object`（JSON 校验与行内错误提示）、带类型索引的 `enum`（`string`/`number`/`boolean`）、`integer`/`number` 范围与步长校验及输入框焦点保持。
- **实时 `ctx.config.onChange`（`plugin-manager.ts`, `launcher.ts`）：** 新增 `notifyConfigChange()`，确保 `onSetPluginConfig` 更新内存缓存并安全触发插件监听器。
- **`multicast-hub` 服务名规范化（`multicast-hub.ts`）：** `normalizeServiceName()` 首字母大写归一化，确保 `msg`、`msgService`、`NodeIKernelMsgService`、`getMsgService` 统一映射为 `MsgService`。
- **CLI `revoke` / `grant` 与生命周期边界（`@y7nt/cli`, `launcher.ts`, `plugin-manager.ts`）：** 对不存在插件执行 `revoke` 或 `grant --perm` 时返回错误并 **exit 1**；避免为 Tier 0 无 `--perm` 写入空授权；部分撤销状态与 `PermissionManager` 对齐（`pending-reapproval`）；为未打包的 `preload`/`renderer` 扩展权限插件授权时标记 `requiresRestart: true` 并恢复挂起依赖；修复 `reloadPlugin` 对已禁用状态的尊重与激活失败保留 `suspendedBy`。
- **设置面板弹窗与多冲突提示（`settings-ui.ts`）：** 修复弹窗关闭清理 `activeReq`、`computeListSignature` 状态键完整度及多冲突插件去重显示与一键禁用。
- **设置面板与测试：** 经 ES2020 tokenizer 压缩后 `settings-ui` 实测 **`106,965 B` raw / `30,714 B` gz**（严守 `< 110 KB raw` / `< 30 KiB gz` 预算），全部 **`237`** 项自动化测试通过（`227` 工作区 + `10` 示例）。

## [0.10.0] - 2026-12-31

Milestones 1–3 正式发布：**三级权限管理器**、**Manifest vNext + LLQQNT v4 双轨加载器**、**内置 `@y7nt/plugin-market` 插件商店**、**三标签页设置面板**、CLI 权限与商店工具，以及配套官方插件仓库 **[`psenY/Y7NT-Plugins`](https://github.com/psenY/Y7NT-Plugins)**（**6 个 Manifest vNext 插件**，以 **`y7nt-bot-onebot11`** 为主力首选）。已通过 **`230` 项自动化测试**（`220` 工作区 + `10` 示例，`0` 失败）。

### Added
- **三级权限管理器（`@y7nt/sdk`, `@y7nt/core`, `@y7nt/cli`）：**
  - 将权限划分为 **Tier 0 `标准权限（无需额外授权）`**（`fs:plugin-data`, `storage:global`, `window:observe`, `preload:register`, `scheme:register`, `ipc:observe`）、**Tier 1 `扩展权限`**（`ipc:transform`, `window:control`, `network:external`, `router:http`, `router:ws`, `storage:account`）与 **Tier 2 `内核权限`**（`native:read`, `native:listener`, `native:service`）。
  - 新增 `PermissionManager`（`packages/core/src/runtime/permission-manager.ts`），将授权原子写入 `<profile>/configs/y7nt-permissions.json`（`schemaVersion: 1`），支持安全插件 ID 校验、`待授权`（`pending-approval`）拦截，以及插件升级新增敏感权限时自动切为 **`需重审`（`pending-reapproval`）**。
  - 在 `@y7nt/sdk` 中新增 `classifyManifestTier()`、`classifyPermissionTier()`、`getRequiredApprovalPermissions()`、`getPermissionDescription()` 以及 Manifest vNext 扩展字段（`category`、`replaces`、`securityProfile`、`configSchema` 增强）。
- **Manifest vNext + v4 双轨加载器与选择性内核激活（`@y7nt/core`）：**
  - 启动器与 `compat-loader.ts` 支持并行发现原生 Manifest vNext（`manifestVersion: 2`）与传统 LiteLoaderQQNT `manifest_version: 4` 插件。
  - **选择性内核激活：** 在用户显式授权 `内核权限` 插件前，默认 `securityProfile: "safe"` 保持不变；仅对已授权的内核插件按需启用内核能力。
  - **`replaces` 冲突检测：** 当 vNext 插件声明替代某个已安装的传统/冲突插件时，在设置面板标记冲突并提供一键禁用，并在商店安装前进行确认拦截。
  - **声明式 `configSchema` 设置表单：** 根据 Manifest vNext 的 `configSchema` 自动渲染原生设置控件（支持 `secret` 脱敏与防原型污染守卫）。
- **内置插件商店（`@y7nt/plugin-market` —— 第 7 个工作区包）：**
  - 双源注册表客户端，同时支持**官方插件仓库 `psenY/Y7NT-Plugins`**（`registry.json`）与 **LLQQNT v4 社区列表**，强制 HTTPS（本地回环测试例外）、重定向限制（`5`）、ETag/TTL 磁盘缓存（`y7nt-market-cache.json`，默认 `6 h`）以及 GitHub 加速镜像前缀改写。
  - **每日静默更新检查**（`24 h` 周期，unref 单次调度），状态持久化于 `y7nt-market.json`。
  - 加固 ZIP 安装器：官方插件仓库归档强制 **SHA-256 校验**、Zip-Slip/符号链接拒绝、同级目录原子交换以及 `replaces` 冲突门控。
- **三标签页设置面板（`packages/core/src/electron/settings-ui.ts`, `settings-ui-styles.ts`）：**
  - 由原 2 页扩展为 **3 个标签页**：**`Y7NT 信息`**、**`插件管理`** 与 **`插件商店`**。
  - 新增权限徽标与授权/撤销弹窗、`replaces` 冲突警示与一键禁用、声明式 `configSchema` 表单、商店浏览/搜索/镜像配置/更新检查及一键安装。
  - 经 ES2020 tokenizer 压缩后实测体积：**`107,797 B` raw / `29,128 B` gz**（`cold 32.85 ms`, `cached 0.0010 ms`）。
- **CLI 权限与官方插件仓库命令（`@y7nt/cli`）：**
  - 新增 `y7nt plugin permissions <id>`、`y7nt plugin grant <id> [--all | --perm <p>]`、`y7nt plugin revoke <id> [--all | --perm <p>]`。
  - 扩展 `y7nt plugin install` 支持 **`official/<id>`** 以及 `--mirror <url>`、`--registry <url>` 参数（含强制 SHA-256 校验与安装后权限授权提示）。
  - 更新 `y7nt status` 与 `y7nt plugin list`，展示已授权扩展/内核权限数量及 ID。
- **配套官方插件仓库 —— `psenY/Y7NT-Plugins`（6 个 Manifest vNext 插件）：**
  - **`y7nt-bot-onebot11`**（`bot` / `内核权限`）—— **主力首选 Bot 协议插件（OneBot v11）**，替代 Milky 作为默认推荐方案。
  - **`y7nt-essentials`**（`safe` / `扩展权限`）—— 日常桌面增强套件。
  - **`y7nt-anti-recall`**（`safe` / `扩展权限`）—— 防撤回消息保护。
  - **`y7nt-style-studio`**（`safe` / `标准权限（无需额外授权）`）—— 主题与视觉样式工坊。
  - **`y7nt-devtools`**（`safe` / `标准权限（无需额外授权）`）—— 开发者调试与性能检查面板。
  - **`y7nt-utilities`**（`safe` / `扩展权限`）—— 按需二维码识别、可选翻译与便捷保存工具。

### Changed
- 文档中的主力 Bot 协议推荐切换至 **OneBot v11（`y7nt-bot-onebot11`）**；`@y7nt/bot-milky`（**Milky v1.3.0**，42 actions、12 events）作为可选兼容协议包保留维护。
- 更新 `y7nt init` 模板与运行时/UI 版本常量（`Y7NT_VERSION`、`Y7NT_UI_VERSION`），将根包及全部 **7 个工作区包**（含内部 `@y7nt/*` 依赖与 `package-lock.json`）统一升级至 **`0.10.0`**。
- 更新 `audit:compliance`、`build.mjs` 与 `typecheck.mjs`，覆盖包括 `@y7nt/plugin-market` 在内的全部 7 个工作区包。

## [0.9.0] - 2026-12-31

汇总 Waves 2–6 加固、功能扩展、可靠性打磨与 CI 集成（总计 **210 项测试**：`200` 工作区 + `10` 示例，`0` 失败）。

### Wave 6 — 可靠性、POSIX/系统调用打磨与确定性测试
- 消除 `scheme-registry.ts`、`local-protocol.ts` 与 `router.ts` 中的 `existsSync` TOCTOU 竞态（直接采用 `statSync`/`realpathSync` 处理 `ENOENT`/`ENOTDIR`，POSIX 区分大小写、`win32` 忽略大小写）。
- `PluginManager.reload()` 在停用当前运行插件**之前**先行解析校验 `manifest.json`，避免错误重载杀死在线插件。
- `window-tracker.ts` 增加守卫，防止在已销毁的 `WebContents` 上绑定或移除监听器。
- `@y7nt/daemon` 中 `hashProfileRoot()` / `resolveDaemonPipePath()` 在 POSIX 保留大小写、在 `win32` 忽略大小写。
- 修复 CLI `validateZipEntryName()` 在 `win32` 上的大小写不敏感路径包含检查。
- 将测试套件中脆弱的 sleep 断言替换为确定性 `waitFor()` 辅助函数（`200/200` 工作区 + `10/10` 示例）。

### Wave 5 — ES2020 Tokenizer 压缩器、实时慢调用接入、启动优化与 SDK SSE 契约
- `settings-ui-compact.ts` 升级为完整零依赖 ES2020 tokenizer 压缩器（兼容正则、模板字符串与 ASI）：设置面板压缩至 **`82,306 B` raw / `22,181 B` gz**。
- 将实时 `slowCalls` 统计接入插件卡片，并打磨启动辅助模块（`bootstrap-adapter.ts`、`process-guard.ts`、`profile.ts`、`updater-watch.ts`、`compat-loader.ts`、`electron-bridge.ts`）。
- 在 `@y7nt/sdk` 中导出 `SseConnection`、`SseHandler`、`SseRouteOptions` 与可选 `PluginRouter.sse?`，对齐 `HostRouter`。
- 将 `npm run test:examples` 接入 **四矩阵 CI**（Node 22 + 24 × Ubuntu + Windows）。

### Wave 4 — Milky v1.3.0 补完、路由 SSE/WS、CLI 工具增强与示例工程
- **Milky v1.3.0（`@y7nt/bot-milky`）：**
  - action 从 32 扩展至 **42**（新增 `get_user_profile`、`get_friend_requests`、`set_group_member_special_title`、`get_group_announcements`、`send_group_announcement`、`rename_group_file_folder`、`delete_group_file_folder`、`move_group_file`、`get_forwarded_messages`、`get_resource_temp_url`；`accept_friend_request` 支持 `is_filtered`；`get_login_info` 中 `nickname` 默认回退为 `""`）。
  - 事件从 7 类扩展至 **12 类**（新增 `bot_offline`、`group_admin_change`、`group_mute`、`group_whole_mute`、`group_name_change`，含去重与安全字段解析）。
  - 新增 **SSE `/event`** 端点（`/api/plugins/bot-milky/event`），支持 `: ping` 心跳、断连/`ctx.effect` 清理与 `1 MiB` 背压保护。
  - 加固 **WS 传输**：特性探测可选 `ping()`/`onPong()` 心跳、`readyState` 校验与 `4 MiB` 背压断开（`1008`）。
- **路由 SSE/WS 与安全加固（`@y7nt/core`, `@y7nt/sdk`）：**
  - 实现 RFC 6455 `WsConnection` 的 `bufferedAmount`、`readyState`、`ping()`、`pong()`、`onPong()`（125 B 控制帧保护）以及 `HostRouter.sse()`。
  - 将长度相关的 Bearer 校验替换为固定 32 字节 **SHA-256 摘要** `crypto.timingSafeEqual`。
  - `readRequestBody` 增加早期 `Content-Length` 校验与**流式 `413` 请求体限制**（`Connection: close`）以及超时选项。
  - `manifest-validator.ts`（深度上限 `16`）与 `settings-registry.ts` 增加原型污染防护；修复 `fiber-scope.ts`、`preload-registry.ts` 与 `scheme-registry.ts` 边界问题。
- **预加载包瘦身（`@y7nt/core/launcher`）：** 空懒加载包从 `10,676 B` 降至 **`9,870 B`**（**−7.6%**）；7 插件实测 **`32,390 B`**。
- **CLI 工具增强（`@y7nt/cli`）：** 修正 `doctor`/`status` 优先读取 `<profile>/configs/` 与 `<profile>/logs/`；新增 **`y7nt config <list|get|set|reset>`**、脱敏 **`y7nt logs`** 与只读 **`y7nt plugin audit`**。
- **示例工程与 CI（`examples/`, `.github/workflows/ci.yml`）：** 新增 3 个可运行零依赖 MIT 示例及 `examples/examples.test.mjs`（**10/10**）。

### Wave 2 & Wave 3 — 零通配符 IPC、安全加固、混沌 E2E 与发布规范
- 移除 `compat-ipc` 常驻通配符 `"*"` 观察器，新增零分配 `IpcPacketPredicate`。
- 基于 `dom-ready`/`did-navigate` 动态评估 `setBackgroundThrottling`，`rendererCssBoost` 改用非裁剪 `contain: style;`；懒加载 `y7nt://internal/settings-ui.js` 并支持字节比对/SHA-256 跳过写入。
- 新增有界 `BootLogger`（2,000 行缓冲 + 2 MB `.1` 轮转）、O(1) `LogStore` 环形缓冲、上限 256 的 `PluginWatchdog`、保留 `bootMax` 的滑动窗口 `HDRHistogram` 以及 `randomUUID()` 异步原子写。
- 强制 `isSafePluginSlug()`、同级目录原子暂存安装与回滚、`resolveRealPathWithAncestors()`、`safeOpenExternal()` 白名单、`compareSemver()` 去重、拓扑警告、加固 ZIP 解压、`local://` `Range`（`206`/`416`）/`HEAD`/扩展媒体 MIME + `corsEnabled: true` 以及 `ShadowRoot.host` 遍历。
- 加固 `@y7nt/daemon`、`@y7nt/core/bridge` 与原生内核 hook。
- 新增 Wave 3 混沌加固 E2E 套件、各包独立 `LICENSE`、`npm run check:pack` 与四矩阵 CI。
- 修复 `parseFlags()`、新增 `--version`/`-v`、更新 `y7nt init` 模板、完善设置面板快捷键（`/` 与 `Esc`）、ARIA 弹窗、拖拽安装、富卡片（含 `慢调用 N/5`）与脱敏 `复制诊断信息`。

## [0.8.0] - 2026-12-31

Commit `5ae0308`：修复 Ubuntu CI 兼容性；应用 **89 款官方 LiteLoaderQQNT 插件列表审计**发现的修复（84 存在、82 v4、0 `.node`、2 `.wasm`、8 `thumbnail` 别名、1 `euphony` 重名）；设置面板重构为双页布局；全包升级至 `0.8.0`。

## [0.7.0] - 2026-12-31

Commit `a2d7987`：对齐 LiteLoaderQQNT manifest v4 规范；支持独立 `vue-hook` 注册表；支持 `local://root` 与 `local://profile`；引入 15 款本地插件审计脚手架（`scripts/compat-ecosystem-audit.mjs`）。

## [0.6.1] - 2026-12-31

Commit `d92fd2f`：恢复 QQNT `#/blank` 窗口池上的设置面板与插件懒注入；为 `y7nt://` 协议增加 `bypassCSP` 与 CORS 支持。

## [0.6.0] - 2026-12-31

Commit `8969862`：引入默认严格 **`safe` 安全模式**与持久化 `y7nt-config.json`；实现 O(1) 索引 `compat-ipc` 分发、懒加载 `y7nt://internal/settings-ui.js` 与带慢调用自动限流的实时性能剖析器。

## [0.5.1] - 2026-12-31

Commit `68a2c8e`：在 `@y7nt/core` 与 `@y7nt/bot-milky` 中通过影子代理与双重 `dlopen` 导出补丁挂载在线 `wrapper.node` 引擎/会话。

## [0.5.0] - 2026-12-31

Commit `235bc52`：新增 **`@y7nt/daemon`** 分进程守护进程（二进制帧、CSPRNG 握手、多 QQ 路由、零重启 QQ HMR）、`@y7nt/core/bridge` 瘦桥与 `y7nt daemon start|status|stop`。

## [0.2.0] - 2026-12-31

Commits `3a69bd0`, `e5879b7`, `940db5c`, `436bcdb`：新增 Electron 40 QQNT `launcher.cjs`、Y7NT 设置面板与 12 个 `setting-*` 组件、N-API 安全 `wrapper.node` 拦截、`raw-protocol` 辅助模块以及 CLI `migrate` / `launch --zero-disk`。

## [0.1.0] - 2026-12-31

Commit `b585786`：Y7NT 五层架构 monorepo 首个净室 MIT 版本（`@y7nt/sdk`, `@y7nt/core`, `@y7nt/compat-liteloader-v4`, `@y7nt/bot-milky`, `@y7nt/cli`），零外部运行时依赖并配备 `scripts/audit-compliance.mjs` 合规审计。

# 安全与合规策略

## 合规红线

Y7NT 是一个**干净、通用、采用 MIT 协议**的模块化插件与 Bot 宿主框架，面向 Electron 40+ 及 NTQQ 风格宿主。

本仓库严格禁止以下内容：

1. **专有二进制文件**：严禁包含腾讯 / QQNT 二进制文件、`.asar` 归档、`.dll`、`.exe`、`.node`、`.so` 或 `.dylib` 文件。
2. **二进制补丁与绕过**：严禁包含 `QQNT.dll` 补丁器、`WINMM.dll` / `VERSION.dll` / `dbghelp.dll` 代理加载器、Authenticode/RSA 签名绕过或反作弊/防篡改绕过工具。
3. **协议破解与签名服务**：严禁捆绑发包签名服务、凭据窃取工具或专有加解密/签名绕过实现。
4. **传染性开源协议污染**：严禁引入 GPL / LGPL / AGPL 代码或依赖。所有 `@y7nt/*` 包均保持**零外部运行时依赖**（仅使用 Node.js 22/24 标准库），开发工具亦限定于宽松协议（MIT / Apache-2.0 / BSD / ISC）。

CI 中通过 `npm run audit:compliance` 自动强制检查上述边界。

## 支持版本

| 版本 | 支持状态 |
| --- | --- |
| `0.10.x`（当前分支） | 支持 |
| `< 0.10.0` | 不再支持，请升级至 `0.10.x` |

## 安全模型：`safe` 与 `bot` 模式

桌面 GUI 配置默认采用 **`securityProfile: "safe"`** 以最大限度缩减攻击面与特征面：

- **`safe`（GUI 默认）：** 不接触 `process.dlopen` / `wrapper.node`，不在 `127.0.0.1` 监听任何 TCP 端口，不挂载 `@y7nt/bot-milky`，跳过 `@y7nt/daemon` 瘦桥，也不安装常驻通配符 IPC 观察器。
- **`bot`（显式启用 / Headless）：** 仅通过 `options.securityProfile: "bot"`、`Y7NT_SECURITY_PROFILE=bot`、显式 Bot 意图参数（`mode: "headless"`、`enableMilky: true`、`dlopenTarget`、`Y7NT_ENABLE_NATIVE=1`、`Y7NT_ENABLE_MILKY=1`、`Y7NT_DAEMON=1`）或 `<profile>/configs/y7nt-config.json` 持久化配置开启。

完整对比矩阵与风险声明详见 [docs/security-and-performance.md](docs/security-and-performance.md)。

## 三级权限管理与第三方插件透明度

Y7NT `v0.10.0` 通过持久化**三级权限管理器**（`<profile>/configs/y7nt-permissions.json`，`schemaVersion: 1`，原子 temp+rename 写入 + 安全插件 ID 校验）管控敏感能力：

| 级别 | 权限项 | 执行策略 |
| --- | --- | --- |
| **Tier 0 — `标准权限（无需额外授权）`** | `fs:plugin-data`, `storage:global`, `window:observe`, `preload:register`, `scheme:register`, `ipc:observe` | 在默认 `safe` 模式下自动允许，无需额外授权 |
| **Tier 1 — `扩展权限`（`elevated`）** | `ipc:transform`, `window:control`, `network:external`, `router:http`, `router:ws`, `storage:account` | 需用户显式授权（授权前标记为 `待授权` / `pending-approval`） |
| **Tier 2 — `内核权限`（`kernel`）** | `native:read`, `native:listener`, `native:service` | 需高风险显式授权；**选择性内核激活**在未授权前保持 `safe` 模式不受影响 |

- **升级需重审：** 插件升级后若新增任意未曾授权的 `扩展权限` 或 `内核权限`，状态自动切为 `需重审`（`pending-reapproval`），必须重新经用户确认（通过设置面板弹窗或 `y7nt plugin grant <id>`）。
- **随时撤销：** 用户可在设置面板或通过 `y7nt plugin permissions|grant|revoke <id>` 随时审查或撤销授权。
- **第三方插件徽标策略（不做默认「安全」背书）：** Y7NT 默认**不给**普通插件或第三方 LLQQNT v4 插件贴「安全」徽标，避免暗示未经人工代码审计的插件绝对无害。界面仅在以下情形展示提示徽标：
  - 需要额外权限：`扩展权限`、`内核权限`、`待授权`、`需重审`；
  - 检测到问题或风险：`已归档`、`setInterval`、`sendSync`、`.node`、`冲突`、`慢调用`。
  - 对于仅需基础能力的插件，统一注明「**标准权限（无需额外授权）**」。

## 插件商店校验与 GitHub 访问安全策略（`@y7nt/plugin-market`）

- **官方插件仓库强制 SHA-256 校验：** 来自官方插件仓库 `psenY/Y7NT-Plugins`（`registry.json`）的归档包在安装前**必须通过注册表提供的 SHA-256 摘要校验**；缺失哈希或摘要不匹配时立即**失败关闭（Fail-Closed）**，严禁安装。
- **HTTPS 与重定向限制：** 所有非回环地址的注册表与下载链接均强制使用 **`https://`**（重定向次数上限为 `5`）。
- **GitHub 访问方式与自动回退：**
  - 支持 **直连 GitHub**（`direct`）；
  - 支持内置加速镜像预设：**`gh-proxy`**（`https://gh-proxy.com/`）、**`ghfast`**（`https://ghfast.top/`）、**`ghproxy.net`**（预设键 `ghproxy-net`，前缀 `https://ghproxy.net/`）；
  - 支持**自定义 HTTPS 镜像前缀**（`--mirror https://your-proxy.example/`，仅限 `https://`，本地回环测试例外）；
  - **直连失败自动回退（默认开启）：** 仅在网络异常、超时、HTTP `5xx`/`408`/`429` 时尝试其他镜像预设。**绝对禁止在 SHA-256 校验失败时触发回退，始终强制执行哈希校验，绝不降低安全底线。**
- **统一归档安全管线：** 官方插件仓库与社区插件共享 Zip-Slip / 符号链接 / 体积上限解压防线，若存在 `replaces` 冲突则在用户确认前阻止安装。

## 运行时安全防线

- **安全插件 ID/Slug 校验：** `isSafePluginSlug()` 强制匹配 `/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/`，在清单发现、配置持久化、删除、CLI 与归档安装各环节拒绝 `..`、`/`、`\`、`.` 及 NUL 字节。
- **根目录限定与符号链接逃逸防护：** `isPathWithinRoots()` 与 CLI `isStrictChildPath()` 通过 `resolveRealPathWithAncestors()` 向上溯源至最近存在的祖先目录并执行 `realpathSync`，阻断父级符号链接越界。
- **加固 `.zip` 解压：** `@y7nt/core`（`installPluginFromFile`）与 `@y7nt/cli`（`y7nt plugin install`）均拒绝 Zip-Slip、符号链接（`0xA000` / `S_IFLNK` / `l`）、NUL 字节，限制最多 `5,000` 条目 / `256 MB`，过滤 `__MACOSX`，并对 `python3 zipfile` / 9 列 `unzip -Z -l` 回退采用失败关闭策略。安装先暂存至同级目录再原子交换，失败自动回滚。
- **`openExternal` 协议白名单：** `safeOpenExternal()` 仅允许 `http:`、`https:`、`mailto:`；设置面板插件卡片的 `repository` 链接仅允许 `http://` 与 `https://`。
- **上传 URI 防护：** `@y7nt/bot-milky` 的 `upload_group_file` 拒绝 `file://` URI 中的 NUL 字节与 `..` 越界，并对 `base64://` 负载限制最大 `64 MiB`。
- **本地 HTTP/SSE/WS 路由隔离：** 严格绑定 `127.0.0.1`，`/api/plugins/*`（含 SSE `/event`）与 `/ws/plugins/*` 采用固定 32 字节 **SHA-256 摘要** `crypto.timingSafeEqual` 校验 Bearer Token（消除长度时序侧信道）。支持早期 `Content-Length` 检查与**流式 `413` 请求体限制**（`Connection: close`）、`headersTimeout` / `requestTimeout` / `keepAliveTimeout` 及防 CRLF 注入的 SSE `event`/`id` 格式化。
- **原型污染 Schema 防护：** `manifest-validator.ts` 拒绝 `configSchema` 及嵌套 `properties` 中的 `__proto__`、`constructor`、`prototype` 键（最大嵌套深度 `16`）；`settings-registry.ts` 在 `object` 字段中同样拒绝上述危险键。
- **守护进程传输加固（`@y7nt/daemon`）：**
  - POSIX UDS 目录权限为 `0o700`，socket 文件权限为 `0o600`，unlink 前通过 PID 存活与实时连接探测确认陈旧文件，防止 socket 劫持。
  - Windows Named Pipe 按 Profile 哈希隔离（`\\.\pipe\y7nt-daemon-<sha256-12>`）。
  - 强制 CSPRNG 握手令牌并通过 `crypto.timingSafeEqual` 验证，原子写入 `<profile>/configs/y7nt-daemon.json`（POSIX `0o600`）。
  - 帧与 DoS 限制：`maxFrameBytes`（默认 `32 MiB`）、`JSON.parse` 前校验 `maxMetaBytes`（默认 `1 MiB`）、认证前严格解码上限（`64 KiB`）、`maxConnections`（默认 `64`），以及 `isValidFileRef()` 拒绝 NUL 与 `..`。
- **令牌与隐私脱敏：**
  - `y7nt doctor`、`y7nt status`、`y7nt logs` 及 `DaemonStatus` 绝不输出明文路由或守护进程令牌（仅返回布尔值 `hasRouterToken`、剥离凭据与查询参数的回环 URL，并脱敏 `Bearer` / `"token":"..."` / `token=` / `authorization:` 日志模式）。
  - 设置面板的 **`复制诊断信息`** 会递归剥离 `token`、`secret`、`password`、`cookie`、`authorization`、`uin`、`uid`、`account`、`qqnum`、`selfid` 等敏感字段后再导出 JSON。
- **故障隔离与账号清理：** 所有插件钩子、监听器与中间件均在错误与超时边界内执行（连续 5 次慢调用 `> 25 ms` 自动限流）。按账号隔离的存储按身份（`uin`/`uid`）独立存放，并在登出/卸载时清理。
- **渲染端卫生：** 生成的预加载脚本与设置面板均不包含 `XMLHttpRequest`、`ipcRenderer.sendSync` 或 `setInterval` 轮询定时器。

## 报告安全漏洞

如发现安全问题（例如插件加载路径穿越、Zip-Slip 绕过、IPC 提权、HTTP/WS 路由鉴权绕过、守护进程 socket 劫持或日志泄密）：

- 请在 GitHub 创建 **私密安全公告（Private Security Advisory）**（`psenY/Y7NT` -> Security -> Advisories），避免在公开 Issue 中披露利用细节。
- 请附上受影响的包名、最小复现步骤以及预期/实际行为。
- 我们将力争在 7 天内响应并确认。

# 插件开发指南

本指南介绍如何基于 **Manifest vNext** 与 **`@y7nt/sdk`** 开发原生 Y7NT 插件（宿主当前版本 **`v1.1.0`**，基础契约兼容 `>=1.0.0`；**零预加载 `ipcChannels` 与渲染端 HMR** 需宿主 **`>=1.1.0`**）。

使用以下命令快速创建插件脚手架：

```bash
y7nt init my-hello-plugin --ui   # 或 --bot
```

## 1. 插件清单（`manifest.json`）

每个原生 Y7NT 插件需提供 Manifest vNext 描述文件（`manifestVersion: 2`）：

```json
{
  "manifestVersion": 2,
  "id": "my-hello-plugin",
  "name": "Hello Y7NT",
  "version": "1.0.0",
  "description": "最小 Y7NT 插件示例",
  "engines": {
    "y7nt": ">=1.0.0",
    "node": ">=22.0.0"
  },
  "mode": ["gui", "headless"],
  "platforms": ["win32", "linux", "darwin"],
  "entry": {
    "main": "./dist/index.mjs",
    "renderer": "./dist/renderer.js"
  },
  "ipcChannels": {
    "invoke": ["my-hello-plugin:get-state"],
    "events": ["my-hello-plugin:state-updated"]
  },
  "permissions": ["native:listener", "router:http", "storage:account"],
  "services": {
    "provides": [],
    "required": [],
    "optional": ["ipc_interceptor"]
  },
  "configSchema": {
    "greeting": {
      "type": "string",
      "title": "问候前缀",
      "default": "Hello"
    }
  }
}
```

完整的 Draft 2020-12 JSON Schema 由 `@y7nt/sdk/schema` 导出为 `MANIFEST_VNEXT_JSON_SCHEMA`。运行时 `manifest-validator.ts` 会拒绝 `configSchema` 及嵌套 `properties` 中的原型污染键（`__proto__`、`constructor`、`prototype`，最大嵌套深度 `16`）。

### 安全 Slug / ID 规则

Manifest vNext `id` 与 LiteLoaderQQNT v4 `slug` 均受 `isSafePluginSlug()` 严格约束：

- 必须匹配 `/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/`；
- **禁止**包含 `..`、`/`、`\`、NUL 字节，或等于 `.` / `..`；
- 商店安装器额外拒绝 `__proto__`、`constructor`、`prototype` 等保留名（不区分大小写），并在替换旧目录前验证解压后的 `manifest.json`。

## 2. 安全模式与三级权限模型

合理声明权限有助于插件在默认 `safe` 模式下平滑降级：

| 级别 | 权限项 | 行为说明 |
| --- | --- | --- |
| **Tier 0 — `标准权限（无需额外授权）`** | `fs:plugin-data`, `storage:global`, `window:observe`, `preload:register`, `scheme:register`, `ipc:observe` | 在默认 `safe` 模式下自动允许，无需额外授权 |
| **Tier 1 — `扩展权限`（`elevated`）** | `ipc:transform`, `window:control`, `network:external`, `router:http`, `router:ws`, `storage:account` | 需用户显式授权（授权前为 `待授权`，升级新增敏感权限时为 `需重审`） |
| **Tier 2 — `内核权限`（`kernel`）** | `native:read`, `native:listener`, `native:service` | 需高风险显式授权；**选择性内核激活**在未授权前保持 `safe` 模式不受影响 |

> **徽标规则提示：** 设置面板默认**不给**普通插件或第三方 LLQQNT v4 插件贴绿色「安全」背书徽标，仅在需要额外权限（`扩展权限` / `内核权限` / `待授权` / `需重审`）或检测到风险特征（`已归档`、`setInterval`、`sendSync`、`.node`、`冲突`、`慢调用`）时展示提示徽标；基础权限统一注明「标准权限（无需额外授权）」。

| 能力 | `safe`（GUI 默认） | `bot`（显式启用 / Headless / 已授权 `内核权限`） |
| --- | --- | --- |
| GUI / Electron preload / `local://` / `y7nt://` | 可用 | 可用 |
| `ctx.electron.ipc`（按频道定向） | 可用 | 可用 |
| `process.dlopen` / `wrapper.node`（`ctx.native`） | **禁用** | 可用 |
| 本地 HTTP/SSE/WS 路由（`ctx.router`） | **禁用（0 端口）** | 可用（`127.0.0.1`，Bearer 鉴权，可选 `sse?`） |
| `@y7nt/bot-milky` / `@y7nt/daemon` 瘦桥 | **不挂载 / 跳过** | 开启后可用 |

可选清单字段：
- `category`：`"store" | "essentials" | "privacy" | "theme" | "devtools" | "utility" | "bot"`
- `replaces`：声明本插件替代的旧/冲突插件 ID 数组（用于设置面板一键停用旧插件与商店/CLI 安装提示）
- `securityProfile`：`"safe" | "bot"`
- `ipcChannels`：`{ invoke: string[]; events: string[] }` —— **v1.1.0 零预加载架构**必填（GUI 插件无需 `entry.preload`），精确白名单声明渲染端允许调用与订阅的 IPC 频道；**严禁**使用宿主管控前缀 `y7nt:settings:`、`y7nt:market:`、`y7nt:ll:`、`y7nt:plugin:`、`y7nt:vnext:`。

> **严格 `safe` 模式不变式：** 桌面 GUI 默认保持 0 TCP 监听端口、0 `wrapper.node` 加载、无默认绿色「安全」背书徽标；渲染端不再暴露无作用域 `window.y7nt.invoke`，并将 `getRouterToken` 替换为宿主主进程剪贴板操作 `copyRouterToken`。

## 3. 主入口与生命周期

插件导出 `activate(ctx)`（及可选 `deactivate(ctx)`）。请务必通过 `ctx.effect(...)` 注册全部清理函数，确保热重载与卸载时不泄漏监听器、路由或定时器。

```ts
import type { PluginContext } from "@y7nt/sdk";

interface HelloConfig extends Record<string, unknown> {
  greeting: string;
}

export function activate(ctx: PluginContext<HelloConfig>): void {
  ctx.logger.info("Activating my-hello-plugin", { mode: ctx.mode });

  // 1. 通过引用计数多播中心订阅 NTQQ 内核事件（bot 模式或已授权内核权限）
  const offMsg = ctx.native.hub.subscribe(
    "Msg",
    "onRecvMsg",
    (args, meta) => {
      ctx.logger.debug("Observed kernel message", {
        origin: meta.origin,
        service: meta.service,
      });
    },
    { pluginId: ctx.manifest.id, ignoreOrigins: ["bot"] },
  );
  ctx.effect(offMsg);

  // 2. 在宿主单一本地服务器上挂载鉴权 HTTP 路由
  // auth: true（默认）完整路径：/api/plugins/my-hello-plugin/ping
  // auth: false       完整路径：/plugins/my-hello-plugin/api/ping
  const offRoute = ctx.router.get(
    "/ping",
    (_req, res) => {
      const { greeting = "Hello" } = ctx.config.get();
      res.status(200).json({ ok: true, message: `${greeting} from Y7NT!` });
    },
    { auth: true },
  );
  ctx.effect(offRoute);

  // 3. 按账号隔离存储（登出时自动清理）
  if (ctx.native.currentAccount) {
    const store = ctx.isolate(
      ctx.native.currentAccount.uin,
      ctx.native.currentAccount.uid,
    );
    store.set("lastActivatedAt", Date.now());
  }
}

export function deactivate(): void {
  // 所有通过 ctx.effect() 注册的清理函数将按 LIFO 顺序自动执行。
}
```

## 4. 观察与拦截 IPC

请使用 `ctx.electron.ipc`，不要直接猴子补丁 `ipcMain` 或 `webContents.send`。优先指定具体频道名，避免使用通配符 `"*"`，以便宿主维持零分配 `IpcPacketPredicate` 快速路径：

```ts
// 只读观察（接收冻结的数据包快照）
ctx.effect(
  ctx.electron.ipc.observe("IPC_DOWN_2", (packet) => {
    ctx.logger.debug("Downstream packet", { channel: packet.channel });
  }, { direction: "down", pluginId: ctx.manifest.id }),
);

// 有序中间件变换（pass | replace | drop）
ctx.effect(
  ctx.electron.ipc.transform("IPC_UP_2", (packet) => {
    if (shouldFilter(packet.args)) {
      return { action: "drop", reason: "filtered by policy" };
    }
    return { action: "pass" };
  }, { direction: "up", priority: 10, pluginId: ctx.manifest.id }),
);
```

## 5. `local://` 协议静态资源（Range、媒体与 WASM）

通过 `local://`（含 `local://root` 与 `local://profile`）提供资源时具备以下特性：

- **`Range: bytes=...` 与 `HEAD`：** 同时支持磁盘与虚拟资产，正确返回 `206`、`416`、`Accept-Ranges: bytes` 与 `Content-Range`。
- **严格文件检查：** 目录返回 `403`，其他非文件返回 `404`，经 `resolveRealPathWithAncestors()` 阻止符号链接逃逸。
- **扩展 MIME 与 CORS：** 支持 `.otf`、`.eot`、`.opus`、`.aac`、`.mkv`、`.mov` 与 `.wasm`，`LOCAL_SCHEME_PRIVILEGES` 默认启用 `corsEnabled: true`。

## 6. 依赖、拓扑排序与宿主服务（含 `y7nt:perf`）

在 `manifest.services.required` / `manifest.services.optional`（或传统 manifest v4 的 `dependencies`）中声明依赖，宿主会优先激活服务提供方：

```ts
// 提供服务
ctx.effect(ctx.services.register("my.formatter", { format: (s: string) => s.trim() }));

// 消费服务
const fmt = ctx.services.get<{ format(s: string): string }>("my.formatter");
```

manifest v4 发现管线会确定性排序目录，按最高语义化版本（`compareSemver`）消解重复 slug，并输出 `duplicates`、`cycles`、`missingDependencies`、`disabledDependencies` 结构化警告。

### 宿主内置性能服务：`y7nt:perf`

从 `v1.0.0` 起，宿主启动器通过 `PluginManager.registerHostService("y7nt:perf", ...)` 注册了持久化（不随单个插件卸载而销毁）的性能遥测服务，可供 `y7nt-devtools` 或自定义诊断插件按需读取：

```ts
interface HostPerfService {
  /** 完整性能快照（含 eventLoopLag 与 plugins 摘要） */
  getSnapshot(): {
    eventLoopLag?: { p50: number; p95: number; max: number; samples: number };
    plugins?: Array<{
      pluginId: string;
      calls: number;
      avgMs: number;
      maxMs: number;
      slowCalls: number;
      throttled: boolean;
    }>;
  };
  /** 事件循环延迟统计（getEventLoopStats 为兼容别名） */
  getEventLoopSnapshot(): unknown;
  getEventLoopStats(): unknown;
  /** 合并 PerfProfiler 与 Watchdog 后的插件指标列表（以下三者等价） */
  listPluginMetrics(): Array<{
    pluginId: string;
    invocations: number;
    errors: number;
    timeouts: number;
    circuitOpen: boolean;
    lastDurationMs: number;
    maxDurationMs: number;
    avgDurationMs: number;
    slowCalls: number;
    throttled: boolean;
  }>;
  getAllPluginMetrics(): unknown[];
  getWatchdogMetrics(): unknown[];
}

const perf = ctx.services.get<HostPerfService>("y7nt:perf");
if (perf) {
  const snapshot = perf.getSnapshot();
  const rows = perf.listPluginMetrics();
  ctx.logger.debug("Host perf snapshot", { count: rows.length, snapshot });
}
```

> 请仅在用户主动触发或调试时**按需调用** `y7nt:perf`，切勿在插件中使用 `setInterval` 轮询。

## 7. 原生扩展设置页（`ctx.electron.registerSettingsPage`）与诊断信息

在 GUI 模式下，推荐通过 `configSchema` 或 `ctx.electron.registerSettingsPage(...)` 注册声明式设置页，宿主会在 **`插件管理`** 标签页的 **「扩展设置页」** 区域将其**原生渲染为可折叠卡片**（无需自行注入 DOM，也不会干扰传统 LLQQNT v4 设置页）：

```ts
if (ctx.mode === "gui") {
  ctx.effect(
    ctx.electron.registerSettingsPage({
      id: ctx.manifest.id,
      title: "Hello Y7NT",
      icon: "local:///path/to/icon.png", // 仅允许安全协议或纯文本短标识，拒绝 HTML/SVG 标签
      order: 10,
      fields: [
        { key: "greeting", type: "string", title: "问候前缀", default: "Hello" },
      ],
      pageUrl: "https://github.com/psenY/Y7NT-Plugins", // 可选：仅允许安全 http/https 外链
    }),
  );
}
```

宿主渲染与消毒行为（`sanitizeSettingsPages`）：
- **图标安全校验：** `icon` 仅允许 `local:`、`y7nt:`、`http:`、`https:` 图片 URL（经 `normalizeThumbUrl` 净化）或不含 `<` / `>` 的短文本标识，彻底拒绝内联 HTML/SVG；
- **复用表单引擎：** `fields` 直接复用 `renderConfigFields()` 渲染（支持 `string` / `number` / `integer` / `boolean` / `enum` / `array` / `object`、`secret` 显隐切换、`minLength`/`maxLength`/`pattern` 校验与无障碍 `aria-label`）；
- **安全外链：** `pageUrl` 经 `normalizeSafeHttpUrl()` 过滤后渲染为「打开扩展页面」外链；
- **自动清理：** 卸载插件或 `ctx.effect` 执行销毁后，对应折叠卡片自动从 **`插件管理`** 移除。

**三标签页设置面板**（`Y7NT 信息` / `插件管理` / `插件商店`）同时内置：
- **慢调用预警：** 插件卡片在触发连续 5 次慢调用（`> 25 ms`）熔断（冷却 `30 s`）前显示 `慢调用 N/5`。
- **`复制诊断信息`：** 在 **`Y7NT 信息`** 中导出脱敏 JSON 报告（含版本号、`securityProfile`、`pluginFormat`、`permissionTier`、`pendingRestart`、包体积、事件循环延迟与插件列表，自动剥离令牌、密码、Cookie 与账号 ID）。

## 8. 使用 `@y7nt/sdk/testing` 编写测试

Y7NT 内置零依赖模拟工具（`MockElectron40Session`、`MockBrowserWindow`、`MockWrapperNode`、`createMockPluginContext`），便于在 `node --test` 下进行快速契约测试：

```mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createMockPluginContext } from "@y7nt/sdk/testing";
import { activate } from "./dist/index.mjs";

test("plugin unsubscribes cleanly on unload", async () => {
  const bundle = createMockPluginContext({ manifest: { id: "my-hello-plugin" } });
  activate(bundle.ctx);
  assert.ok(bundle.ctx.native.hub.getSubscriberCount() > 0);

  await bundle.disposeAll();
  assert.equal(bundle.ctx.native.hub.getSubscriberCount(), 0);
});
```

## 9. 零预加载（Zero-Preload）与热重载开发（`v1.1.0`）

从 **`v1.1.0`** 起，Y7NT 提供由 **`HotReloadCoordinator`** 驱动的完整插件热重载闭环。官方插件仓库 5 款 GUI 插件已全面移除 `preload.cjs`（共精简 **`26,857 B` / `26.23 KiB`**），改用隔离世界能力注入与 `y7nt://plugins/<id>/` 显式路由。

### 9.1 宿主热重载协调器（`HotReloadCoordinator`）

- **串行与屏障：** 单插件独立互斥锁（per-plugin lock）、单调递增 `epoch` 与 `swapping` 屏障（重载期间 `y7nt://plugins/<id>/` 返回 `503` + `Retry-After: 1`）。
- **原子替换与回滚：** 按入口文件 SHA-256 差异判定变更范围（若 `preload` 变更则标记 `preload_changed` 待重启）；提供 `onBeforeSwap`、`onAfterSwap`、`onRollback` 钩子。
- **彻底缓存与连接清理：** 精准驱逐 CJS 传递依赖子树 `require.cache`（绝不驱逐 `node:*`、`electron`、`node_modules/@y7nt/*`）；重载时通过 `HostRouter.closePluginConnections(1012)` 关闭插件 WebSocket 连接（禁用/卸载发送 `1001`）。
- **主入口重载原因：** 插件主入口可通过 `ctx.lifecycleReason` 判断当前停用是否为 `"reload"`。例如 **`y7nt-bot-onebot11`** 在 `ctx.lifecycleReason === "reload"` 时向正向/反向 WS 客户端发送 RFC 6455 **`1012 Service Restart`**，而在禁用/关机时保持 **`1001` / `1000`**。
- **防御式 IPC 注册：** 在主入口注册 `ipcMain.handle(ch, ...)` 前，建议先调用 `ipcMain.removeHandler?.(ch)`，避免极端场景残留旧句柄。

### 9.2 `y7nt://plugins/<id>/` 显式路由与渲染端 HMR 契约

- **安全路由：** `y7nt://plugins/<id>/` 执行 `realpath` 固定防符号链接逃逸、拦截 win32 NTFS ADS `:` 分段、全程附加 `Cache-Control: no-store`，并通过 `?hmr=<epoch>` 绕过 `codeCache`。
- **隔离世界能力桥：** 宿主向渲染端 `activate(toolkit, { signal })` 注入仅限 `manifest.json` `ipcChannels` 白名单的 `{ invoke, on, ipc }`，不暴露原始 `ipcRenderer`、不暴露 `window.y7nt.plugin(id)` 或无作用域 `window.y7nt.invoke`。
- **渲染端编写规范：**

```ts
interface RendererToolkit {
  invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T>;
  on(channel: string, listener: (...args: unknown[]) => void): () => void;
}

export async function activate(
  toolkit: RendererToolkit,
  options?: { signal?: AbortSignal },
): Promise<void> {
  const state = await toolkit.invoke("my-hello-plugin:get-state");
  if (options?.signal?.aborted) return;

  const style = document.createElement("style");
  style.id = "my-hello-plugin-style";
  style.setAttribute("data-y7nt-plugin", "my-hello-plugin");
  style.textContent = "/* 样式内容 */";
  document.head.appendChild(style);
  void state;
}

export function deactivate(): void {
  document.querySelectorAll('style[data-y7nt-plugin="my-hello-plugin"]').forEach((el) => el.remove());
}
```

- **超时与泄漏防护：** 渲染端生命周期执行限时 **`2,000 ms`**；若 `activate()` 抛错或被拒绝，宿主会自动 abort `signal`、退订该记录下全部 `toolkit.on` 监听器并清扫 `data-y7nt-plugin` 样式标签；同 `epoch` 重复回放将被自动忽略。

### 9.3 四码 `待重启` 原因分类

| 原因码 | UI 徽标 | 说明 |
| --- | --- | --- |
| `v4_compat` | `待重启 · v4` | 诚实边界：传统 LLQQNT v4 插件不支持热重载，变更需重启 QQ |
| `preload_changed` | `待重启 · 预加载` | 插件新增或变更了 `entry.preload` 入口，需重启 QQ 重新注册预加载脚本 |
| `tier2_first_activation` | `待重启 · 内核` | 首次授权 Tier 2 内核权限插件，需重启 QQ 启用底层内核挂钩 |
| `reload_failed` | `待重启 · 回退` | 热重载异常回退或权限升级拦截（旧版已卸载且新代码未执行），建议重启 QQ 恢复 |

设置面板支持逐卡片「热重载」（v4 卡片禁用并提示 `LLQQNT v4 插件需重启 QQ`）、批量更新三计数 Toast、`renderSettingsPages` 焦点/光标/滚动守卫，以及 **`[立即重启 QQ]`**（`relaunchQQ`）。

### 9.4 开发者 CLI 工作流

```bash
# 手动热重载单个插件（默认通过 DaemonPipeClient；退出码：0 已热重载 / 2 待重启 / 1 失败）
y7nt plugin reload my-hello-plugin --profile <dir> --json

# 可选回环 WebSocket 触发（仅接受 Header Authorization: Bearer，拒绝 ?token= 与非回环地址）
y7nt plugin reload my-hello-plugin --hmr-url ws://127.0.0.1:PORT/path --token <bearer>

# 监听源码/构建产物自动热重载（忽略 node_modules/.git/*.tmp/*.swp/*.bak）
# 内置 250ms 滚动防抖、120ms 稳态探测（manifest JSON 合法且入口 size > 0）、EBUSY/EACCES 退避重试
# 单会话累计 50 次 .mjs 重载后提示刷新窗口或重启进程以释放 V8 模块缓存
y7nt dev --watch ./my-hello-plugin --profile <dir> --debounce-ms 250
```

## 10. 可运行示例工程

参考 [`examples/`](../examples/README.md) 下的 3 个零依赖 MIT 示例：

- [`examples/hello-gui-plugin`](../examples/hello-gui-plugin/README.md) —— `safe` 模式 GUI 插件（`ctx.effect`、异步预加载、自适应主题变量）
- [`examples/echo-bot-milky`](../examples/echo-bot-milky/README.md) —— 可选兼容 Milky v1.3.0 的 Node 22+ 客户端（支持 WebSocket 与 SSE `/event`）
- [`examples/native-event-plugin`](../examples/native-event-plugin/README.md) —— `bot` 模式内核事件订阅 + `AccountIsolateStore` + 鉴权路由

本地运行 `npm run test:examples` 即可验证全部示例。

## 最佳实践

- **绝不阻塞主线程：** 避免在热路径调用 `fs.*Sync`、`XMLHttpRequest`、`ipcRenderer.sendSync` 或常驻 `setInterval`。
- **保持 `Buffer` / `Uint8Array` 零拷贝：** 传递媒体缓冲时不要进行 Base64 编码或深拷贝。
- **始终释放资源：** 将监听器、定时器、路由、socket 与 `registerSettingsPage` 注册到 `ctx.effect(...)`。
- **遵循最小权限原则：** 仅声明业务实际所需的权限，避免滥用 `扩展权限` 或 `内核权限`。

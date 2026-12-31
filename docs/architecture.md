# Architecture Overview

Y7NT is structured as a **5-layer modular monorepo** with strict separation between host lifecycle arbitration, native kernel integration, plugin sandboxing, and protocol/compatibility extensions.

```mermaid
flowchart TD
    L4A["Layer 4: @y7nt/compat-liteloader-v4<br/>(LLQQNT v4 + Range/Zip/Slug Hardening + ipc_interceptor)"]
    L4B["Layer 4: psenY/Y7NT-Plugins (6 Official vNext Plugins)<br/>(y7nt-bot-onebot11 Primary + 5 Safe/Elevated Plugins)"]
    L4C["Layer 4: @y7nt/bot-milky (Optional Compat) & examples/"]
    L3["Layer 3: Plugin Runtime, @y7nt/sdk, @y7nt/plugin-market, @y7nt/daemon & @y7nt/cli<br/>(3-Tier PermissionManager, Dual-Track Loader, Dual Registry, SSE/WS Router)"]
    L2["Layer 2: Electron 40+ Host Arbiter<br/>(UnifiedPreloadRegistry, compat-ipc Zero-Wildcard, 3-Tab Settings UI)"]
    L1["Layer 1: NTQQ Native Kernel Hook<br/>(dlopen Hook, WeakMap Relay, Multicast Hub, Selective Kernel Activation)"]
    L0["Layer 0: Boot & Guard<br/>(BootstrapAdapter, Profile Isolation, QQEX Guard, BootLogger 2 MB Rotation)"]

    L4A --> L3
    L4B --> L3
    L4C --> L3
    L3 --> L2
    L3 --> L1
    L2 --> L0
    L1 --> L0
```

## Layer Summary

| Layer | Package / Path | Key Components |
| --- | --- | --- |
| **Layer 0 — Boot & Guard** | `@y7nt/core` (`boot/`, `launcher/runtime-state.ts`) | `BootstrapAdapter`, profile isolation, `QQEX.exe` guard, updater watch, `BootLogger` (2,000-line cap, 2 MB `.1` rotation). |
| **Layer 1 — Native Kernel Hook** | `@y7nt/core` (`native/`) | Pure-JS `process.dlopen` hook (selective activation on approved `kernel` plugins or `bot` profile), HMR-safe `WeakMap` relay, ref-counted multicast hub, `AccountIsolateStore` (`writeGeneration` guard), `onSessionOffline` cache teardown. |
| **Layer 2 — Electron 40+ Arbiter** | `@y7nt/core` (`electron/`, `launcher/`) | `UnifiedPreloadRegistry`, `LOCAL_SCHEME_PRIVILEGES` (`corsEnabled: true`), `compat-ipc` zero-wildcard `IpcPacketPredicate`, `settings-ui-compact`, lazy 3-tab `y7nt://internal/settings-ui.js` (`107,797 B` raw / `29,128 B` gz), dynamic `setBackgroundThrottling`. |
| **Layer 3 — Plugin Runtime, Market, Daemon & CLI** | `@y7nt/sdk`, `@y7nt/core` (`runtime/`, `bridge/`), `@y7nt/plugin-market`, `@y7nt/daemon`, `@y7nt/cli` | Manifest vNext (`__proto__`/`constructor`/`prototype` guards), 3-tier `PermissionManager` (`configs/y7nt-permissions.json`), dual-track vNext+v4 loader, `replaces` conflict checks, dual-registry market (ETag, mirror proxy, daily silent check, SHA-256 ZIP verify), `PluginContext`, `ctx.effect` LIFO teardown, windowed `HDRHistogram`, bounded `PluginWatchdog` (`maxPlugins = 256`), HTTP/SSE/WS loopback router, UDS/Named-Pipe daemon, `init`/`doctor`/`status`/`config`/`logs`/`plugin` (`permissions\|grant\|revoke\|install official/<id>\|audit`)/`link`/`unlink`/`migrate`/`launch`/`daemon`. |
| **Layer 4 — Extensions & Protocols** | `@y7nt/compat-liteloader-v4`, `psenY/Y7NT-Plugins`, `@y7nt/bot-milky`, `examples/` | Safe slug/zip/topology/Range-hardened LLQQNT v4 adapter, **6 official Manifest vNext plugins** led by **`y7nt-bot-onebot11` (OneBot v11)**, optional Milky v1.3.0 compat plugin (**42 actions**, **12 events**, SSE `/event`, hardened WS/webhooks), and 3 runnable starter examples. |

## Layer 0 — Boot & Guard (`@y7nt/core/boot`)

- **`BootstrapAdapter`**: Generic host-entry interface decoupling Y7NT from any specific launcher mechanism. The public repo never ships binary patchers or signature bypasses.
- **Process Guard**: Distinguishes the primary QQNT desktop process from helper processes (such as `QQEX.exe --loadapp=exApp`) so hooks and plugin runtimes only attach where intended.
- **Profile Isolation**: Separates plugin code, persistent global data, configs, logs, caches, and per-account isolated stores (`<profile>/accounts/<sanitized-uin>/`).
- **Buffered Rotating Boot Logger (`BootLogger`)**: Asynchronous batched `fs.promises.appendFile` logging capped at `2,000` buffered lines with `2 MB` log rotation (`.1`) and synchronous flush on `beforeExit`/`exit`/`dispose()`.
- **Updater Watch**: Detects version updates cleanly without mutating installation binaries.

## Layer 1 — Native Kernel Hook (`@y7nt/core/native`)

Only activated when `securityProfile === "bot"` (never touched in default `safe` GUI mode):

- **Pure-JS `process.dlopen` Interceptor**: Matches `wrapper.node` by basename (`path.basename(filename).toLowerCase() === "wrapper.node"`) without brittle RVA or SHA256 pinning. Per-listener `onError` isolation chains `wrapExports` safely even if a prior listener throws.
- **HMR-Safe Relay**: Stores wrapped state and `inboundSlotsByTarget` behind `globalThis[Symbol.for("y7nt.nativeRelay")]` with `WeakMap` tracking; rebinds `onEngine`/`onSession` callbacks on cached proxies for HMR safety.
- **Ref-Counted Multicast Hub**: Registers **at most one** native `NodeIKernel*Listener` per `(service, listenerClass)`, supports prototype-chain methods in `subscribeService`, passes `Buffer` / `Uint8Array` payloads **zero-copy**, cleans up on `addFn.call` throw, re-attaches slots in `syncNativeListeners()` when `rawService` changes, and unregisters when ref-count reaches `0`.
- **Service Proxy & Session Lifecycle**: Guards duplicate `initWithDeskTopConfig()` / `session.init()` calls (never caches rejected or non-zero-error-code `init()` results), wires `onSessionOffline` to clear `serviceCache` and run `lifecycle.onLogout`/`onSessionDestroyed`, handles same-UIN re-login resets, and provides unsubscribe disposers for `initObservers`/`offlineObservers`.
- **Dual-Layer Origin Bridge & `AccountIsolateStore`**: `AsyncLocalStorage` propagates `{ origin, correlationId }` to eliminate self-echo loops. `isolate.ts` uses a `writeGeneration` guard so async flushes never clobber concurrent writes and flushes dirty state synchronously on `dispose()`.
- **Raw Protocol Helpers (`raw-protocol.ts`)**: Typed helpers for `sendSSORequest`, `sendMsfRequest`, `sendSsoCmdReqByContend`, and reply/push observers with Djinni `argc` guards (`args.length >= expectedArgc`).

## Split-Process Out-of-Process Daemon (`@y7nt/daemon`)

Opt-in split-process architecture (`Y7NT_DAEMON=1` + `y7nt daemon start|status|stop`) running Layer 3 outside `QQ.exe`:

- **Transport & Framing (`packages/daemon/src/transport.ts`)**:
  - Windows Named Pipe (`\\.\pipe\y7nt-daemon-<sha256-12>`) or POSIX UDS (`<profile>/.cache/y7nt-daemon.sock`) with `0o700` dir / `0o600` socket permissions and PID + live-connect stale probing before unlink.
  - 9-byte binary header `[1B type][4B uint32BE metaLen][4B uint32BE bodyLen][metaUTF8][rawBinaryBody]` supporting `FRAME_JSON (0x01)`, `FRAME_BINARY (0x02)` (zero Base64 inflation via `writeFrameVectored` `cork`/`uncork`), and `FRAME_FILE_REF (0x03)` (`isValidFileRef()` rejects NUL and `..` traversal).
  - Enforces `maxFrameBytes` (default `32 MiB`), `maxMetaBytes` (default `1 MiB`) before `JSON.parse`, tight pre-auth decoder limit (`64 KiB`), and `maxConnections` (default `64`).
- **Security**: Mandatory CSPRNG handshake token verified via `crypto.timingSafeEqual`, stored atomically at `<profile>/configs/y7nt-daemon.json` (`0o600` on POSIX), never logged and never exposed in `DaemonStatus`.
- **Multi-QQ Instance Registry**: Tracks multiple thin in-QQ bridges (`@y7nt/core/bridge`) by `instanceId` and `uin`, routing `native.invoke`, `native.getLoginInfo`, `ipc.emit`, `bridge.ping`, and `milky.execute` via `AsyncLocalStorage`. Cleans up `serviceProxyCache` on disconnect/replacement and handles duplicate `instanceId` eviction without disturbing `primaryInstanceId`.
- **Resilient Thin Bridge (`@y7nt/core/bridge`)**: Continuous exponential-backoff + jitter reconnect (no permanent reconnect death), `connectingPromise` race guard, heartbeat watchdog timeout, coalesced frame handling after `handshake_ack`, and fail-soft encoding for oversized or unserializable (`Map`/`BigInt`/circular) payloads. Falls back to in-process mode if unreachable at boot.
- **Zero-QQ-Restart HMR & Graceful Shutdown**: Removes daemon state before closing the server with `shutdownTimeoutMs` (default `5 s`) and an unref'd exit fallback.

## Layer 2 — Electron 40+ Host Arbiter

- **`UnifiedPreloadRegistry`**: Tracks all host, QQNT, and plugin preload entries by stable ID and re-applies managed entries after any legacy `setPreloads()` call.
- **Lazy Preload Bundle (`preload-bundle.ts`)**: Generates a slimmed **`9,870 B`** empty lazy preload bundle (**`32,390 B`** live 7-plugin) with zero sync XHR and zero `sendSync`, default/`_PP` omission, prefix codec for non-`__rendererEntries` fields, expanded lightweight window guards (`location.search`, `document.title`, `devtools://`, `image-viewer`, `media-viewer`), hidden-window batch deferral, and byte-equals / SHA-256 skip-write checks.
- **Pre-Ready Scheme Merging**: Merges `local://` (with `corsEnabled: true`) and `y7nt://` (`bypassCSP`, CORS) privileges before Electron emits `ready`. `y7nt://internal/settings-ui.js` is served lazily via `lazyVirtualAssets` async `readFile` (dropping ~114 KB permanent heap pin).
- **Zero-Wildcard `compat-ipc` & `IpcPacketPredicate`**: Targeted per-channel listeners replace permanent `"*"` observers in `safe` mode (auto-promoting/downgrading as listeners change). `IpcPacketPredicate` runs before `AsyncLocalStorage.run`, `Set`, `Date.now()`, `slice()`, and `Object.freeze()` across `wc.send`, `wc.emit`, and `session.emit`.
- **Window Tracker & Dynamic Throttling**: O(1) `getById`/`getByWebContentsId` lookups without retaining destroyed handles. Evaluates `setBackgroundThrottling(role !== "main" && role !== "chat")` dynamically on `dom-ready`/`did-navigate`.
- **Compacted 3-Tab Settings UI (`settings-ui-compact.ts`)**: Zero-dependency ES2020 tokenizer compactor + compacted Shadow DOM CSS (**`107,797 B` raw / `29,128 B` gz**), delivering **`Y7NT 信息`**, **`插件管理`**, and **`插件商店`** with 3-tier permission badges & approval/revoke modals, `replaces` conflict one-click disable, declarative `configSchema` forms, drag-and-drop install, keyboard nav (`/` & `Esc`), accessible modals, richer plugin cards (with live `slowCalls` warnings), and sanitized `复制诊断信息` export.

## Layer 3 — Plugin Runtime, `@y7nt/sdk`, `@y7nt/plugin-market` & `@y7nt/cli`

- **Manifest vNext (`manifestVersion: 2`)**: Draft 2020-12 JSON Schema covering `engines`, `mode` (`gui` | `headless`), `platforms`, `entry`, `schemes`, `permissions`, `category`, `replaces`, `securityProfile`, `services` (`provides` / `required` / `optional`), and `configSchema`.
- **3-Tier `PermissionManager` (`runtime/permission-manager.ts`)**: Persists `<profile>/configs/y7nt-permissions.json` (`schemaVersion: 1`) atomically, classifying capabilities into `safe` (Tier 0), `elevated` (Tier 1), and `kernel` (Tier 2). Enforces `pending-approval` / `pending-reapproval` on upgrade and drives selective kernel activation.
- **Built-in Plugin Market (`@y7nt/plugin-market`)**: Dual-source registry (`psenY/Y7NT-Plugins` official `registry.json` + community LLQQNT v4), HTTPS enforcement, ETag/TTL cache (`y7nt-market-cache.json`, `6 h`), optional HTTPS GitHub mirror prefix, daily silent update check (`y7nt-market.json`, `24 h`), `replaces` conflict detection, and SHA-256-verified ZIP installation.
- **`PluginContext` & `ctx.effect`**: Provides `paths`, `logger` (O(1) ring-buffered `LogStore`), `config` (async atomic `randomUUID()` temp-nonce writes), `services`, `electron`, `native`, `router`, `isolate(accountId, uid?)`, `effect(dispose)` (LIFO teardown), and `getMetrics()`.
- **Single Local HTTP/SSE/WS Router**: Loopback-bound (`127.0.0.1`) Bearer-authenticated server (fixed 32-byte SHA-256 digest `crypto.timingSafeEqual`, streaming `413` body limit, `headersTimeout`/`requestTimeout`/`keepAliveTimeout`) under `/api/plugins/<id>` (incl. `sse()` / `SseConnection`) and `/ws/plugins/<id>` (RFC 6455 `ping`/`pong`/`onPong`/`bufferedAmount`/`readyState`; disabled in `safe` mode).
- **Schema & Runtime Hygiene**: `manifest-validator.ts` and `settings-registry.ts` reject `__proto__`/`constructor`/`prototype` keys (schema depth cap `16`); `fiber-scope.ts` clears disposed parent refs; `preload-registry.ts` handles empty-string partitions; `scheme-registry.ts` skips caching when `maxEntries <= 0`.
- **Profiler & Bounded Watchdog**: `perf_hooks.monitorEventLoopDelay` rolling `windowMs` (default `60 s`) `HDRHistogram` preserving `bootMax` + `resetWindow()`, slow-call auto-throttling (`5` consecutive calls `> 25 ms`, `30 s` cooldown), and `PluginWatchdog` capped at `maxPlugins = 256` with ring-buffered latency samples.
- **Unified CLI (`@y7nt/cli`)**: `init`, `doctor --profile`, `status`, `config`, `logs` (redacted), `plugin list|enable|disable|permissions|grant|revoke|install|remove|audit` (including `install official/<id> --mirror --registry`), `link`/`unlink`, `migrate`, `launch --zero-disk`, and `daemon start|status|stop` (resolving real `configs/` and `logs/` paths with `data/` fallback).

## Layer 4 — Extensions & Protocol Adapters

- **`@y7nt/compat-liteloader-v4`**: Parses `manifest_version: 4` plugins with strict `isSafePluginSlug()`, deterministic semver duplicate resolution, dependency topology warnings, hardened zip extraction, `resolveRealPathWithAncestors()` containment, `local://` `Range` (`206`/`416`) / `HEAD` / extended media MIME support, `ShadowRoot.host` traversal in `vue-hook`, and clean-room `ipc_interceptor`.
- **`psenY/Y7NT-Plugins` (6 Official Manifest vNext Plugins)**: **`y7nt-bot-onebot11`** (`bot` / `kernel` — primary recommended **OneBot v11** Bot plugin), `y7nt-essentials` (`elevated`), `y7nt-anti-recall` (`elevated`), `y7nt-style-studio` (`safe`), `y7nt-devtools` (`safe`), and `y7nt-utilities` (`elevated`).
- **`@y7nt/bot-milky`**: Optional legacy/compatibility **Milky v1.3.0** Bot protocol plugin with **42 actions** across 5 categories, 10 message segment types, **12 deduplicated events**, SSE `/event`, WS ping/pong/backpressure, UIN→`uid` resolution, and bounded retry/concurrency HTTP Webhooks.

## Zero-Dependency Design

Every `@y7nt/*` package has **zero external runtime dependencies** (only Node.js 22/24 built-ins and `@y7nt/*` workspace packages). Compliance is verified automatically via:

```bash
npm run audit:compliance
```

The audit rejects forbidden binary artifacts (`.dll`, `.exe`, `.node`, `.so`, `.dylib`), proxy filenames (`winmm.dll`, `dbghelp.dll`, etc.), copyleft licenses (`GPL`, `LGPL`, `AGPL`), and external runtime dependencies.

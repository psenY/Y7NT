# Architecture Overview

Y7NT is structured as a **5-layer modular monorepo** with strict separation between host lifecycle arbitration, native kernel integration, plugin sandboxing, and protocol/compatibility extensions.

```mermaid
flowchart TD
    L4A["Layer 4: @y7nt/compat-liteloader-v4<br/>(LLQQNT manifest v4 + clean-room ipc_interceptor)"]
    L4B["Layer 4: @y7nt/bot-milky<br/>(Milky v1.3.0 HTTP/WS Bot Plugin)"]
    L4C["Layer 4: Custom Y7NT Plugins"]
    L3["Layer 3: Plugin Runtime & @y7nt/sdk<br/>(Manifest vNext, PluginContext, ctx.effect, Router, Watchdog)"]
    L2["Layer 2: Electron 40+ Host Arbiter<br/>(UnifiedPreloadRegistry, Scheme Merger, IPC Bus, Window Tracker)"]
    L1["Layer 1: NTQQ Native Kernel Hook<br/>(process.dlopen Hook, WeakMap Relay, Multicast Hub, AccountIsolate)"]
    L0["Layer 0: Boot & Guard<br/>(BootstrapAdapter, Profile Isolation, QQEX Guard, Updater Watch)"]

    L4A --> L3
    L4B --> L3
    L4C --> L3
    L3 --> L2
    L3 --> L1
    L2 --> L0
    L1 --> L0
```

## Layer 0 — Boot & Guard (`@y7nt/core/boot`)

- **`BootstrapAdapter`**: Generic host-entry interface decoupling Y7NT from any specific launcher mechanism. The public repo never ships binary patchers or signature bypasses.
- **Process Guard**: Distinguishes the primary QQNT desktop process from helper processes (such as `QQEX.exe --loadapp=exApp`) so hooks and plugin runtimes only attach where intended.
- **Profile Isolation**: Separates plugin code, persistent global data, configs, logs, caches, and per-account isolated stores (`<profile>/accounts/<sanitized-uin>/`).
- **Updater Watch**: Detects version updates cleanly without mutating installation binaries.

## Layer 1 — Native Kernel Hook (`@y7nt/core/native`)

Modern QQNT versions load `wrapper.node` dynamically via `process.dlopen` from `major.node`. Layer 1 provides a clean, version-resilient boundary:

- **Pure-JS `process.dlopen` Interceptor**: Matches `wrapper.node` by basename (`path.basename(filename).toLowerCase() === "wrapper.node"`) without brittle RVA or SHA256 pinning.
- **HMR-Safe Relay**: Stores wrapped state behind `globalThis[Symbol.for("y7nt.nativeRelay")]` with `WeakMap` tracking so hot reloads never double-wrap singletons or trigger duplicate `init*` calls.
- **Ref-Counted Multicast Hub**: Registers **at most one** native `NodeIKernel*Listener` per `(service, listenerClass)` via `addKernel*Listener`, fans out events to arbitrary subscribers with `try/catch` error isolation, passes `Buffer` / `Uint8Array` payloads **zero-copy by reference**, and automatically calls `removeKernel*Listener` when subscriber ref-count returns to `0`.
- **Service Proxy & Error Boundary**: Guards duplicate `initWithDeskTopConfig()` / `session.init()` calls and wraps runtime djinni `argc` assertion mismatches in typed errors.
- **Session Lifecycle State Machine**: Separates pre-login services (`Engine`, `Login`, `System`, `DeviceInfo`) from post-login services (`Msg`, `Group`, `Buddy`, `RichMedia`, etc.), tearing down post-login subscriptions automatically on logout or account switch.
- **Dual-Layer Origin Bridge**: Uses `AsyncLocalStorage` to propagate `{ origin, correlationId }` across Bot and UI paths, preventing blind double-emission of events `wrapper.node` already echoes to `major.node`.

## Layer 2 — Electron 40+ Host Arbiter

Electron 40 introduces `session.registerPreloadScript({ type: "frame" })` / `getPreloadScripts()` where legacy `session.setPreloads()` calls **wipe all registered frame preload scripts**. Layer 2 solves this at the host level:

- **`UnifiedPreloadRegistry`**: Tracks all host, QQNT, and plugin preload entries by stable ID, filters conflicts, and re-applies managed entries after any `setPreloads()` call.
- **Zero-Sync-XHR Generated Preloads**: Inline preload shims expose frozen metadata and route all bridge calls asynchronously through `ipcRenderer.invoke` — eliminating main-thread stalls, `XMLHttpRequest`, `sendSync`, and sandboxed `require()` failures.
- **Pre-Ready Scheme Merging**: Merges custom protocol scheme privileges from all plugins before Electron emits `ready`.
- **Non-Stacking IPC Bus**: Replaces ad-hoc `Proxy` chains with a structured `observe` (read-only frozen snapshot) and priority-ordered `transform` (`pass` / `replace` / `drop`) pipeline.
- **Window Lifecycle Tracker**: Tracks live windows by logical role (`main`, `login`, `settings`, `tray-popup`, `chat`, `media`) without retaining destroyed `BrowserWindow` handles.

## Layer 3 — Plugin Runtime & `@y7nt/sdk`

- **Manifest vNext (`manifestVersion: 2`)**: Validated via a zero-dependency JSON Schema (Draft 2020-12) covering `engines`, `mode` (`gui` | `headless`), `platforms`, `entry`, `schemes`, `permissions`, `services` (`provides` / `required` / `optional`), and declarative `configSchema`.
- **`PluginContext`**: Provides `paths`, `logger` (ring-buffered structured logs), `config`, `services`, `electron`, `native`, `router`, `isolate(accountId, uid?)`, `effect(dispose)`, and `getMetrics()`.
- **Deterministic Teardown (`ctx.effect`)**: Every listener, timer, route, service registration, and preload entry returns an `EffectDisposer` executed in LIFO order on deactivate, hot-reload, or shutdown.
- **Single Local HTTP/WS Router**: All plugins share one loopback-bound server (`127.0.0.1`) with host-managed Bearer authentication under `/api/plugins/<id>` and `/ws/plugins/<id>`.
- **Watchdog & Circuit Breaker**: Tracks per-plugin invocation counts, errors, timeouts, and latency metrics (`WatchdogMetrics`).

## Layer 4 — Extensions & Protocol Adapters

- **`@y7nt/compat-liteloader-v4`**: Parses `manifest_version: 4` plugins, converts them to Manifest vNext records, serves a frozen zero-sync `LiteLoader` preload snapshot, resolves `local:///` URLs safely with traversal guards, and registers a clean-room MIT `ipc_interceptor` service with per-window state and optional TTL cleanup.
- **`@y7nt/bot-milky`**: Reference **Milky v1.3.0** Bot protocol plugin translating all 5 action categories, 10 message segment types, and 7 core events over the Bearer-authenticated `PluginRouter` and optional HTTP Webhooks.

## Zero-Dependency Design

Every `@y7nt/*` package has **zero external runtime dependencies** (only Node.js 22/24 built-ins and `@y7nt/*` workspace types). Compliance is verified automatically via:

```bash
npm run audit:compliance
```

The audit rejects forbidden binary artifacts (`.dll`, `.exe`, `.node`, `.so`, `.dylib`), proxy filenames (`winmm.dll`, `dbghelp.dll`, etc.), copyleft licenses (`GPL`, `LGPL`, `AGPL`), and external runtime dependencies.

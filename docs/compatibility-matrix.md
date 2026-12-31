# Compatibility Matrix

> Reflects Y7NT `v0.5.0` design targets, live `wrapper.node` support, split-process daemon, and automated test coverage.

## Runtime & Platform Support

| Component | Version / Target | Status |
| --- | --- | --- |
| **Node.js** | `>= 22.0.0` (Node 22 LTS & Node 24) | Supported & tested |
| **Electron** | `40+` (`registerPreloadScript` / `getPreloadScripts`) | Target & mocked (`MockElectron40Session`) |
| **QQNT** | `9.9.33-51728` (baseline reference) | Target (version-resilient `dlopen` basename match) |
| **Windows (`win32`)** | Windows 10 / 11 (x64) | Supported (incl. Windows `local:///` encoding) |
| **Linux (`linux`)** | x64 / arm64 | Design supported (POSIX paths tested) |
| **macOS (`darwin`)** | x64 / arm64 | Design supported |

## Packages & Feature Matrix

| Package | License | External Runtime Deps | Test Coverage |
| --- | --- | --- | --- |
| `@y7nt/sdk` | MIT | `0` | Contract, daemon wire types, & mock harness tests |
| `@y7nt/core` | MIT | `0` | Boot, Native Kernel Hook (incl. `raw-protocol`), Electron 40, Settings UI, Thin Daemon Bridge |
| `@y7nt/compat-liteloader-v4` | MIT | `0` | Manifest v4, preload shim, IPC interceptor, `local:///`, adapter tests |
| `@y7nt/bot-milky` | MIT | `0` | 5 action categories, 10 segments, 7 events, WS/Webhook, unload ref-count |
| `@y7nt/daemon` | MIT | `0` | Named-Pipe/UDS transport, auth, 256 KB binary, `FRAME_FILE_REF`, multi-QQ routing, HMR, heartbeat eviction |
| `@y7nt/cli` | MIT | `0` | `init`, `doctor`, `link`/`unlink`, `migrate`, `launch --zero-disk` (experimental), `daemon start\|status\|stop` |

## LiteLoaderQQNT v4 Fixture Compatibility

| Fixture / Pattern | Status | Notes |
| --- | --- | --- |
| `lite-tools` (`dependencies: ["ipc_interceptor"]`) | Compat layer ready | Uses clean-room MIT `ipc_interceptor` service; add `timeoutMs` on one-shot listeners to avoid leaks |
| `LiteLoaderQQNT-HK-Theme` (`type: "theme"`) | Compat layer ready | Renderer-only manifest v4 converts cleanly; `local:///` supports spaces, `#`, `%`, Unicode |
| `LiteLoaderQQNT-Kill-Update` (`platform: ["win32"]`) | Compat layer ready | Marked `incompatible: true` on non-Windows hosts automatically |
| Legacy plugins calling `sendSync` / sync XHR | Intentionally blocked | Preload shim exposes frozen async APIs only; migrate callers to `await LiteLoader.api.*` |
| Legacy plugins with copyleft deps (`qwqnt-ipc-interceptor`) | Replaced | Host provides clean-room MIT `ipc_interceptor` service instead |

## Bot Protocol Compatibility

| Protocol | Version | Status | Notes |
| --- | --- | --- | --- |
| **Milky** | `v1.3.0` | Reference plugin (`@y7nt/bot-milky`) | `system`, `message`, `friend`, `group`, `file` actions; 10 segments; 7 events; Bearer auth; optional Webhooks |
| **Custom Protocols** | Any | Supported via `@y7nt/sdk` | Build directly on `ctx.native.hub` + `ctx.router` |

## Known Limitations (`v0.5.0`)

- Native `wrapper.node` method signatures may vary across QQNT builds; `@y7nt/bot-milky` returns typed `MilkyError(-501, 501)` when an underlying service method is absent rather than crashing the host.
- `y7nt launch --zero-disk` is **experimental**: it sets child-scoped `NODE_OPTIONS` only and never modifies global environment variables or `app_launcher/index.js`.
- Real QQNT desktop integration requires a user-supplied `BootstrapAdapter` or `y7nt link`; the public repository intentionally omits binary patchers and DLL proxies.

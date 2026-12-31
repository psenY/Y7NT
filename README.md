# Y7NT

**A modular, clean-room MIT Electron 40+ & NTQQ kernel-native plugin and Bot framework for QQNT.**

Y7NT replaces brittle monkey-patching and competing plugin loaders with a single, zero-runtime-dependency host architecture that runs **GUI desktop extensions**, **legacy LiteLoaderQQNT manifest v4 plugins**, and **protocol-native Bots (Milky v1.3.0 and custom SDK plugins)** side by side without clobbering preloads, leaking IPC listeners, or racing native `wrapper.node` singletons.

> **Status:** `v0.8.0` (`[Unreleased]` Wave 2–3 hardening — see [CHANGELOG.md](CHANGELOG.md)) — Default strict **`safe` security profile** (zero `wrapper.node` hook, zero local TCP port, zero protocol touch on GUI profiles), zero-wildcard O(1) IPC fast path (`1.40 ms / 10k` unmatched, `6.00 ms / 10k` 50-plugin/100-`cmdName`), **`10.1 KB`** empty lazy preload bundle (`y7nt://internal/settings-ui.js`), compacted 2-page Settings UI (**`101.8 KB` raw / `25.7 KB` gz**), official 89-plugin registry audit parity, full CLI (`init|doctor|status|plugin|link|unlink|migrate|launch|daemon`), and opt-in `bot` mode with `wrapper.node` Shadow-Target Proxy, Milky v1.3.0, and hardened split-process daemon (`@y7nt/daemon`).

---

## Why Y7NT?

- **Safe-by-Default GUI Mode:** GUI profiles default to `securityProfile: "safe"` — `process.dlopen`/`wrapper.node` is untouched, zero TCP ports open on `127.0.0.1`, and no permanent wildcard IPC observer is installed. Bot features are strictly opt-in (`securityProfile: "bot"`, `headless` mode, `enableMilky: true`, or `Y7NT_SECURITY_PROFILE=bot`).
- **Zero-Wildcard O(1) IPC & Lazy Preload:** Targeted per-channel `compat-ipc` listeners and zero-allocation `IpcPacketPredicate` yield **`1.40 ms / 10k`** unmatched `wc.send` and **`6.00 ms / 10k`** across 50 plugins / 100 `cmdName` handlers. Empty lazy preload bundle is **`10,384 B` (10.1 KB)**; the redesigned 2-page Settings UI is served lazily via `y7nt://internal/settings-ui.js` (**`101,844 B` raw / `25,694 B` gz** compacted with zero runtime dependencies). See [docs/security-and-performance.md](docs/security-and-performance.md).
- **Electron 40+ Native:** Built around `registerPreloadScript` / `getPreloadScripts` arbitration, merged pre-ready `registerSchemesAsPrivileged` (with `corsEnabled: true` on `local://` and `y7nt://`), and sandbox-safe generated preloads with **zero synchronous XHR** and **zero `sendSync`**.
- **Direct NTQQ Kernel Access + Multicast Hub:** Pure-JS `process.dlopen` interception for `wrapper.node` with a ref-counted `NodeIKernel*Listener` multicast hub, zero-copy `Buffer` / `Uint8Array` passthrough, duplicate-init guards, `onSessionOffline` cache teardown, and `AsyncLocalStorage` origin tagging to eliminate self-echo loops.
- **First-Class Bot SDK:** Reference **Milky v1.3.0** Bot plugin (`@y7nt/bot-milky`) with 32 actions across 5 categories, 10 message segment types, 7 deduplicated events, UIN→`uid` resolution, bounded webhook retry/concurrency queue, and Bearer-authenticated local HTTP/WS routing (`/api/plugins/bot-milky/api/:action` and `/ws/plugins/bot-milky/event`).
- **LiteLoaderQQNT v4 Compatibility:** Clean-room adapter (`@y7nt/compat-liteloader-v4`) validated against the **89-plugin official registry audit** (84 exist, 82 v4, 0 `.node`, 2 `.wasm`, 8 `thumbnail` alias, 1 `euphony` duplicate slug resolved by semver) and local 15-plugin audit harness (`0` `BLOCKED_BY_Y7NT_GAP`), with `local://` `Range` (`206`/`416`) / `HEAD` / extended media MIME support, hardened zip extraction, and clean-room `ipc_interceptor`.
- **Hardened Split-Process Daemon (`@y7nt/daemon`):** Optional out-of-process Named-Pipe (Windows) / POSIX UDS (`0o700`/`0o600`, live-probe stale check) daemon (`Y7NT_DAEMON=1` + `y7nt daemon start|status|stop`) with `timingSafeEqual` CSPRNG handshake, `FRAME_BINARY` zero-Base64 framing, multi-QQ routing, zero-QQ-restart HMR, and continuous exponential-backoff+jitter bridge reconnect.
- **Full CLI & Settings UI:** `y7nt init|doctor|status|plugin|link|unlink|migrate|launch|daemon` with `--profile` live checks, redacted router status, and safe slug/Zip-Slip validation. Settings UI offers drag-and-drop `.zip`/`manifest.json` install, keyboard nav (`/` & `Esc`), accessible modals, richer plugin cards with slow-call warnings (`慢调用 N/5`), and one-click sanitized `复制诊断信息` export.
- **Zero External Runtime Dependencies:** Every `@y7nt/*` package depends exclusively on Node.js 22/24 stdlib and `@y7nt/*` workspace packages. Enforced automatically by `npm run audit:compliance`.

---

## 5-Layer Architecture

| Layer | Package / Path | Responsibility |
| --- | --- | --- |
| **Layer 0 — Boot & Guard** | `@y7nt/core` (`boot/`) | Generic `BootstrapAdapter` interface, profile/path isolation, `QQEX.exe` process guard, updater watch, `BootLogger` 2 MB rotation. |
| **Layer 1 — Native Kernel Hook** | `@y7nt/core` (`native/`) | Pure-JS `process.dlopen` hook, HMR-safe `WeakMap` relay, ref-counted multicast listener hub, `AccountIsolateStore`, dual-layer origin bridge, `onSessionOffline` teardown. |
| **Layer 2 — Electron 40 Arbiter** | `@y7nt/core` (`electron/`, `launcher/`) | Unified preload registry, pre-ready scheme merging, zero-wildcard `compat-ipc` with `IpcPacketPredicate`, window lifecycle tracker, `settings-ui-compact`, lazy `y7nt://internal/settings-ui.js`. |
| **Layer 3 — Plugin Runtime & SDK** | `@y7nt/sdk`, `@y7nt/core`, `@y7nt/daemon`, `@y7nt/cli` | Manifest vNext schema, `PluginContext`, `ctx.effect` LIFO teardown, windowed `HDRHistogram` profiler, bounded watchdog, single HTTP/WS router, split-process daemon, full CLI. |
| **Layer 4 — Extensions & Protocols** | `@y7nt/compat-liteloader-v4`, `@y7nt/bot-milky` | LiteLoaderQQNT manifest v4 compatibility adapter (slug/zip/topology/Range hardened) and Milky v1.3.0 Bot protocol plugin (32 actions, hardened webhooks). |

See [docs/architecture.md](docs/architecture.md) for the full design overview.

---

## Workspace Packages

- [`@y7nt/sdk`](packages/sdk) — Shared TypeScript contracts, Manifest vNext JSON Schema, and zero-dependency test harness (`@y7nt/sdk/testing`).
- [`@y7nt/core`](packages/core) — Host runtime layers (Boot, Native Kernel Hook, Electron 40 Arbiter, Plugin Runtime, Settings UI, Thin Daemon Bridge).
- [`@y7nt/compat-liteloader-v4`](packages/compat-liteloader-v4) — Clean-room MIT adapter for LiteLoaderQQNT `manifest_version: 4` plugins.
- [`@y7nt/bot-milky`](packages/bot-milky) — Reference **Milky v1.3.0** Bot protocol plugin built on `@y7nt/sdk`.
- [`@y7nt/daemon`](packages/daemon) — Split-process Named-Pipe / UDS daemon hosting Layer 3 runtime, multi-QQ bridge registry, zero-Base64 binary framing, and zero-QQ-restart HMR.
- [`@y7nt/cli`](packages/cli) — Command-line tooling (`init`, `doctor`, `status`, `plugin`, `link`, `unlink`, `migrate`, `launch --zero-disk`, `daemon start|status|stop`).

---

## Quick Start

**Requirements:** Node.js `>= 22.0.0` (Node 22 LTS & Node 24 supported).

```bash
git clone https://github.com/psenY/Y7NT.git
cd Y7NT
npm install
npm run build
npm run typecheck
npm test
npm run audit:compliance
```

### CLI Commands

```bash
y7nt --version                                      # Print installed Y7NT version (0.8.0)
y7nt init [dir] [--bot | --ui]                      # Scaffold a plugin targeting >=0.8.0
y7nt doctor [--qq-dir <dir>] [--profile <dir>]      # Read-only diagnostics (live daemon/runtime/plugins)
y7nt status [--qq-dir <dir>] [--profile <dir>]      # Unified host, profile, daemon, router & plugin status
y7nt plugin list|enable|disable|install|remove      # Safe plugin lifecycle management (--profile, --json)
y7nt link --app-dir <resources/app> --entry <js>    # Manage app_launcher/index.js with .bak-y7nt backup
y7nt unlink --app-dir <resources/app>               # Restore original app_launcher/index.js
y7nt migrate --from <dir> [--to <dir>] [--dry-run]  # Non-destructive profile migration
y7nt launch --zero-disk --qq <QQ.exe> [--dry-run]   # EXPERIMENTAL child-scoped NODE_OPTIONS launcher
y7nt daemon start|status|stop [--profile <dir>]     # Split-process daemon control (--standalone[=false])
```

To run the compatibility adapter and Milky plugin contract tests directly:

```bash
node --test packages/compat-liteloader-v4/test/compat.test.mjs packages/bot-milky/test/milky.test.mjs
```

---

## Compliance & Scope Boundary

Y7NT is strictly **MIT-licensed, clean-room software**. The public repository:

- **Does NOT** include or redistribute Tencent QQNT binaries, `.dll` / `.exe` / `.node` artifacts, or proprietary assets.
- **Does NOT** ship binary patchers, DLL proxy hijackers, signature/integrity bypasses, or reverse-engineered protocol credentials.
- **Does NOT** copy or vendor copyleft code (`GPL`, `LGPL`, `AGPL`). All compatibility shims (including the `ipc_interceptor` service in `@y7nt/compat-liteloader-v4`) and protocol adapters (including `@y7nt/bot-milky`) are clean-room MIT implementations.
- Exposes only a generic `BootstrapAdapter` interface and standard host contracts. Users are responsible for complying with applicable software terms and local laws.

See [SECURITY.md](SECURITY.md) for supported versions, security model, and vulnerability reporting.

---

## Documentation

- [Changelog](CHANGELOG.md)
- [Security & Compliance Policy](SECURITY.md)
- [Security Profiles & Performance Architecture (v0.8.0+)](docs/security-and-performance.md)
- [Architecture Overview](docs/architecture.md)
- [Plugin Development Guide](docs/plugin-development.md)
- [Bot SDK & Milky v1.3.0 Reference](docs/bot-sdk.md)
- [Migrating from LiteLoaderQQNT](docs/migration-from-llqqnt.md)
- [Compatibility Matrix](docs/compatibility-matrix.md)

---

## Credits & Acknowledgments

- **[LiteLoaderQQNT](https://github.com/LiteLoaderQQNT/LiteLoaderQQNT)** (MIT) — Pioneering QQNT plugin ecosystem and `manifest_version: 4` specification that inspired Y7NT's compatibility layer.
- **[Milky](https://github.com/SaltifyDev/milky)** (MIT) — Open, clean v1.3.0 Bot protocol specification implemented by `@y7nt/bot-milky`.

## License

[MIT](LICENSE) © Y7NT Contributors

# Y7NT

**A modular, clean-room MIT Electron 40+ & NTQQ kernel-native plugin and Bot framework for QQNT.**

Y7NT replaces brittle monkey-patching and competing plugin loaders with a single, zero-runtime-dependency host architecture that runs **GUI desktop extensions**, **legacy LiteLoaderQQNT manifest v4 plugins**, and **protocol-native Bots (Milky v1.3.0 and custom SDK plugins)** side by side without clobbering preloads, leaking IPC listeners, or racing native `wrapper.node` singletons.

> **Status:** `v0.6.0` — Default strict **`safe` security profile** (zero `wrapper.node` hook, zero local TCP port, zero protocol touch on GUI profiles), zero-allocation IPC fast path (`0.74 ms / 10k`), lazy `12.5 KB` preload bundle (`y7nt://internal/settings-ui.js`), live Event-Loop & per-plugin profiler, persistent `y7nt-config.json`, and opt-in `bot` mode with `wrapper.node` Shadow-Target Proxy, Milky v1.3.0, and split-process daemon (`@y7nt/daemon`).

---

## Why Y7NT?

- **Safe-by-Default GUI Mode (`v0.6.0`):** GUI profiles default to `securityProfile: "safe"` — `process.dlopen`/`wrapper.node` is untouched, zero TCP ports open on `127.0.0.1`, and no permanent wildcard IPC observer is installed. Bot features are strictly opt-in (`securityProfile: "bot"`, `headless` mode, `enableMilky: true`, or `Y7NT_SECURITY_PROFILE=bot`).
- **Low-Overhead IPC & Lazy Preload (`v0.6.0`):** Zero-allocation unmatched IPC fast path (`0.74 ms / 10k`), O(1) indexed `compat-ipc` dispatch (`11.70 ms / 10k` across 50 plugins), lazy `y7nt://internal/settings-ui.js` (**12.5 KB** preload bundle vs 98.6 KB inline), buffered async boot logging, cached async plugin configs, and live per-plugin slow-call auto-throttling (`perf_hooks`). See [docs/security-and-performance.md](docs/security-and-performance.md).

- **Electron 40+ Native:** Built around `registerPreloadScript` / `getPreloadScripts` arbitration, merged pre-ready `registerSchemesAsPrivileged`, and sandbox-safe generated preloads with **zero synchronous XHR** and **zero `sendSync`**.
- **Direct NTQQ Kernel Access + Multicast Hub:** Pure-JS `process.dlopen` interception for `wrapper.node` with a ref-counted `NodeIKernel*Listener` multicast hub, zero-copy `Buffer` / `Uint8Array` passthrough, duplicate-init guards, and `AsyncLocalStorage` origin tagging to eliminate self-echo loops.
- **First-Class Bot SDK:** Reference **Milky v1.3.0** Bot plugin (`@y7nt/bot-milky`) mounted on a single Bearer-authenticated local HTTP/WS router (`/api/plugins/bot-milky/api/:action` and `/ws/plugins/bot-milky/event`) — zero port conflicts.
- **LiteLoaderQQNT v4 Compatibility:** Clean-room adapter (`@y7nt/compat-liteloader-v4`) for existing `manifest_version: 4` extensions and themes, including a clean-room `ipc_interceptor` service with per-window session state and automatic timeout cleanup.
- **Split-Process Daemon (`@y7nt/daemon`, E1):** Optional out-of-process Named-Pipe (Windows) / Unix Domain Socket (POSIX) daemon (`Y7NT_DAEMON=1` + `y7nt daemon start|status|stop`) hosting Layer 3 runtime & `@y7nt/bot-milky` outside `QQ.exe`, supporting multi-QQ routing, zero-Base64 `FRAME_BINARY`, `FRAME_FILE_REF`, and zero-QQ-restart HMR.
- **Zero External Runtime Dependencies:** Every `@y7nt/*` package depends exclusively on Node.js 22/24 stdlib and `@y7nt/*` workspace packages. Checked continuously by `npm run audit:compliance`.

---

## 5-Layer Architecture

| Layer | Package / Path | Responsibility |
| --- | --- | --- |
| **Layer 0 — Boot & Guard** | `@y7nt/core` (`boot/`) | Generic `BootstrapAdapter` interface, profile/path isolation, `QQEX.exe` process guard, updater watch. |
| **Layer 1 — Native Kernel Hook** | `@y7nt/core` (`native/`) | Pure-JS `process.dlopen` hook, HMR-safe `WeakMap` relay, ref-counted multicast listener hub, `AccountIsolateStore`, dual-layer origin bridge. |
| **Layer 2 — Electron 40 Arbiter** | `@y7nt/core` (`electron/`) | Unified preload registry, pre-ready scheme merging, non-stacking IPC observe/transform bus, window lifecycle tracking. |
| **Layer 3 — Plugin Runtime & SDK** | `@y7nt/sdk`, `@y7nt/core`, `@y7nt/cli` | Manifest vNext schema, `PluginContext`, `ctx.effect` LIFO teardown, watchdog/circuit-breaker, single local HTTP/WS router, CLI tools. |
| **Layer 4 — Extensions & Protocols** | `@y7nt/compat-liteloader-v4`, `@y7nt/bot-milky` | LiteLoaderQQNT manifest v4 compatibility adapter and Milky v1.3.0 Bot protocol plugin. |

See [docs/architecture.md](docs/architecture.md) for the full design overview.

---

## Workspace Packages

- [`@y7nt/sdk`](packages/sdk) — Shared TypeScript contracts, Manifest vNext JSON Schema, and zero-dependency test harness (`@y7nt/sdk/testing`).
- [`@y7nt/core`](packages/core) — Host runtime layers (Boot, Native Kernel Hook, Electron 40 Arbiter, Plugin Runtime).
- [`@y7nt/compat-liteloader-v4`](packages/compat-liteloader-v4) — Clean-room MIT adapter for LiteLoaderQQNT `manifest_version: 4` plugins.
- [`@y7nt/bot-milky`](packages/bot-milky) — Reference **Milky v1.3.0** Bot protocol plugin built on `@y7nt/sdk`.
- [`@y7nt/daemon`](packages/daemon) — Split-process Named-Pipe / UDS daemon hosting Layer 3 runtime, multi-QQ bridge registry, zero-Base64 binary framing, and zero-QQ-restart HMR.
- [`@y7nt/cli`](packages/cli) — Command-line tooling (`init`, `doctor`, `link`, `unlink`, `migrate`, `launch --zero-disk`, `daemon start|status|stop`).

---

## Quick Start

**Requirements:** Node.js `>= 22.0.0` (tested on Node 22 & 24).

```bash
git clone https://github.com/psenY7/Y7NT.git
cd Y7NT
npm install
npm run build
npm run typecheck
npm test
npm run audit:compliance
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

See [SECURITY.md](SECURITY.md) for reporting guidelines.

---

## Documentation

- [Security Profiles & Performance Architecture (v0.6.0)](docs/security-and-performance.md)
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

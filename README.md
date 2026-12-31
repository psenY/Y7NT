# Y7NT

**A modular, clean-room MIT Electron 40+ & NTQQ kernel-native plugin and Bot framework for QQNT.**

Y7NT replaces brittle monkey-patching and competing plugin loaders with a single, zero-runtime-dependency host architecture that runs **GUI desktop extensions**, **official Manifest vNext plugins**, **legacy LiteLoaderQQNT manifest v4 plugins**, and **protocol-native Bots (OneBot v11 via `y7nt-bot-onebot11` as primary recommendation, plus optional Milky v1.3.0 compat)** side by side without clobbering preloads, leaking IPC listeners, or racing native `wrapper.node` singletons.

> **Status:** `v0.10.0` (see [CHANGELOG.md](CHANGELOG.md)) — Default strict **`safe` security profile** with **3-tier Permission Manager** (`safe` / `elevated` / `kernel` + upgrade re-approval & selective kernel activation), **dual-track Manifest vNext + v4 loader**, **`replaces` conflict detection**, declarative `configSchema` UI, built-in **`@y7nt/plugin-market`** (dual registry, ETag cache, mirror proxy, daily silent updates, SHA-256 verification), **3-tab Settings UI** (`Y7NT 信息` / `插件管理` / `插件商店`, **`107,797 B` raw / `29,128 B` gz**), **7 workspace packages**, **`230` automated tests** (`220` workspace + `10` examples), companion **`psenY/Y7NT-Plugins`** (**6 official Manifest vNext plugins**, led by **`y7nt-bot-onebot11`**), full CLI (`init|doctor|status|config|logs|plugin|link|unlink|migrate|launch|daemon`), zero-wildcard O(1) IPC fast path (`1.17 ms / 10k` unmatched, `5.78 ms / 10k` 50-plugin/100-`cmdName`), slimmed lazy preload bundle, 3 runnable **`examples/`**, and **4-job Node 22+24 × Ubuntu+Windows CI**.

---

## Why Y7NT?

- **Safe-by-Default GUI Mode & 3-Tier Permission Manager:** GUI profiles default to `securityProfile: "safe"` — `process.dlopen`/`wrapper.node` is untouched, zero TCP ports open on `127.0.0.1`, and no permanent wildcard IPC observer is installed. Every plugin capability is classified into **Tier 0 `safe`**, **Tier 1 `elevated`**, or **Tier 2 `kernel`** (`configs/y7nt-permissions.json`). Elevated and kernel permissions require explicit user approval (and **re-approval on upgrade** if new permissions are added), while **selective kernel activation** keeps `safe` mode intact until a kernel plugin is explicitly authorized.
- **Built-In Plugin Market (`@y7nt/plugin-market`) & `psenY/Y7NT-Plugins`:** Browse and install from both the **official `psenY/Y7NT-Plugins` registry** (`registry.json`) and the **community LiteLoaderQQNT v4 registry** with ETag/TTL disk caching, optional HTTPS GitHub mirror proxy, daily silent official update checks, **SHA-256 checksum verification**, atomic staged ZIP installs, and **`replaces` conflict detection** with one-click disable.
- **Primary Bot Protocol — OneBot v11 (`y7nt-bot-onebot11`):** For QQ Bot integrations, Y7NT recommends the official **`y7nt-bot-onebot11`** plugin from [`psenY/Y7NT-Plugins`](https://github.com/psenY/Y7NT-Plugins) (`bot` / `kernel` tier, installed via `y7nt plugin install official/y7nt-bot-onebot11`). The in-tree **`@y7nt/bot-milky`** package (**Milky v1.3.0**: 42 actions, 12 events, SSE `/event`, hardened WS) remains maintained as an **optional legacy/compatibility protocol adapter**.
- **Zero-Wildcard O(1) IPC & Lazy Preload:** Targeted per-channel `compat-ipc` listeners and zero-allocation `IpcPacketPredicate` yield **`1.17 ms / 10k`** unmatched `wc.send` and **`5.78 ms / 10k`** across 50 plugins / 100 `cmdName` handlers (v0.10.0 measured). The 3-tab Settings UI is served lazily via `y7nt://internal/settings-ui.js` (**`107,797 B` raw / `29,128 B` gz** compacted with a zero-dependency ES2020 tokenizer). See [docs/security-and-performance.md](docs/security-and-performance.md).
- **Electron 40+ Native:** Built around `registerPreloadScript` / `getPreloadScripts` arbitration, merged pre-ready `registerSchemesAsPrivileged` (with `corsEnabled: true` on `local://` and `y7nt://`), and sandbox-safe generated preloads with **zero synchronous XHR** and **zero `sendSync`**.
- **Direct NTQQ Kernel Access + Multicast Hub:** Pure-JS `process.dlopen` interception for `wrapper.node` with a ref-counted `NodeIKernel*Listener` multicast hub, zero-copy `Buffer` / `Uint8Array` passthrough, duplicate-init guards, `onSessionOffline` cache teardown, and `AsyncLocalStorage` origin tagging to eliminate self-echo loops.
- **Dual-Track vNext + LiteLoaderQQNT v4 Compatibility:** Loads native Manifest vNext (`manifestVersion: 2`) plugins alongside legacy `manifest_version: 4` plugins (`@y7nt/compat-liteloader-v4`, validated against the **89-plugin official registry audit** and 15-plugin local audit harness with `0` `BLOCKED_BY_Y7NT_GAP`), with `local://` `Range` (`206`/`416`) / `HEAD` / extended media MIME support, hardened zip extraction, and clean-room `ipc_interceptor`.
- **Hardened Split-Process Daemon (`@y7nt/daemon`):** Optional out-of-process Named-Pipe (Windows) / POSIX UDS (`0o700`/`0o600`, live-probe stale check) daemon (`Y7NT_DAEMON=1` + `y7nt daemon start|status|stop`) with `timingSafeEqual` CSPRNG handshake, `FRAME_BINARY` zero-Base64 framing, multi-QQ routing, zero-QQ-restart HMR, and continuous exponential-backoff+jitter bridge reconnect.
- **Full CLI & 3-Tab Settings UI:** `y7nt init|doctor|status|config|logs|plugin|link|unlink|migrate|launch|daemon` includes `plugin permissions|grant|revoke` and `plugin install official/<id>` alongside real `configs/` & `logs/` profile resolution, redacted `logs` & router status, read-only `plugin audit`, and safe slug/Zip-Slip validation. The **3-tab Settings UI** (`Y7NT 信息` / `插件管理` / `插件商店`) adds permission approval/revoke modals, `replaces` conflict one-click disable, declarative `configSchema` forms, drag-and-drop `.zip`/`manifest.json` install, keyboard nav (`/` & `Esc`), accessible modals, richer plugin cards with slow-call warnings (`慢调用 N/5`), and one-click sanitized `复制诊断信息` export.
- **Zero External Runtime Dependencies:** Every `@y7nt/*` package depends exclusively on Node.js 22/24 stdlib and `@y7nt/*` workspace packages. Enforced automatically by `npm run audit:compliance`.

---

## Official Plugin Suite (`psenY/Y7NT-Plugins`)

Y7NT ships 6 clean-room MIT **Manifest vNext** plugins in the companion repository **[`psenY/Y7NT-Plugins`](https://github.com/psenY/Y7NT-Plugins)**, installable directly from the **`插件商店`** tab or via `y7nt plugin install official/<id>`:

| Plugin ID | Category | Permission Tier | Role |
| --- | --- | --- | --- |
| **`y7nt-bot-onebot11`** | `bot` | `kernel` (opt-in) | **Primary recommended Bot protocol (OneBot v11)** |
| `y7nt-essentials` | `essentials` | `elevated` | Core daily desktop enhancements |
| `y7nt-anti-recall` | `privacy` | `elevated` | Anti-recall message protection |
| `y7nt-style-studio` | `theme` | `safe` (Tier 0) | Theme and visual customization studio |
| `y7nt-devtools` | `devtools` | `safe` (Tier 0) | Safe developer inspection utilities |
| `y7nt-utilities` | `utility` | `elevated` | On-demand QR decode, opt-in translation & safe quick-save |

---

## 5-Layer Architecture

| Layer | Package / Path | Responsibility |
| --- | --- | --- |
| **Layer 0 — Boot & Guard** | `@y7nt/core` (`boot/`) | Generic `BootstrapAdapter` interface, profile/path isolation, `QQEX.exe` process guard, updater watch, `BootLogger` 2 MB rotation. |
| **Layer 1 — Native Kernel Hook** | `@y7nt/core` (`native/`) | Pure-JS `process.dlopen` hook, HMR-safe `WeakMap` relay, ref-counted multicast listener hub, `AccountIsolateStore`, dual-layer origin bridge, `onSessionOffline` teardown. |
| **Layer 2 — Electron 40 Arbiter** | `@y7nt/core` (`electron/`, `launcher/`) | Unified preload registry, pre-ready scheme merging, zero-wildcard `compat-ipc` with `IpcPacketPredicate`, window lifecycle tracker, `settings-ui-compact`, lazy 3-tab `y7nt://internal/settings-ui.js`. |
| **Layer 3 — Plugin Runtime, Market & SDK** | `@y7nt/sdk`, `@y7nt/core`, `@y7nt/plugin-market`, `@y7nt/daemon`, `@y7nt/cli` | Manifest vNext schema (`__proto__`/`constructor`/`prototype` guards), 3-tier `PermissionManager`, dual-track vNext+v4 loader, `PluginContext`, `ctx.effect` LIFO teardown, dual-registry market with SHA-256 verification, windowed `HDRHistogram` profiler, bounded watchdog, HTTP/SSE/WS router, split-process daemon, full CLI. |
| **Layer 4 — Extensions & Protocols** | `@y7nt/compat-liteloader-v4`, `@y7nt/bot-milky`, `psenY/Y7NT-Plugins` | LiteLoaderQQNT manifest v4 adapter (slug/zip/topology/Range hardened), **OneBot v11 (`y7nt-bot-onebot11`)** primary Bot plugin + 5 other official plugins, and optional Milky v1.3.0 compat adapter (`@y7nt/bot-milky`). |

See [docs/architecture.md](docs/architecture.md) for the full design overview.

---

## Workspace Packages (7)

- [`@y7nt/sdk`](packages/sdk) — Shared TypeScript contracts, Manifest vNext JSON Schema, 3-tier permission helpers, and zero-dependency test harness (`@y7nt/sdk/testing`).
- [`@y7nt/core`](packages/core) — Host runtime layers (Boot, Native Kernel Hook, Electron 40 Arbiter, 3-tier `PermissionManager`, dual-track loader, Plugin Runtime, 3-tab Settings UI, Thin Daemon Bridge).
- [`@y7nt/plugin-market`](packages/plugin-market) — Dual-source plugin market (official `psenY/Y7NT-Plugins` + community LLQQNT v4), ETag cache, mirror proxy, daily silent update checks, `replaces` conflict checks, and SHA-256-verified ZIP installer.
- [`@y7nt/compat-liteloader-v4`](packages/compat-liteloader-v4) — Clean-room MIT adapter for LiteLoaderQQNT `manifest_version: 4` plugins.
- [`@y7nt/bot-milky`](packages/bot-milky) — Optional legacy/compatibility **Milky v1.3.0** Bot protocol plugin (for new Bot integrations, prefer **`y7nt-bot-onebot11`** in `psenY/Y7NT-Plugins`).
- [`@y7nt/daemon`](packages/daemon) — Split-process Named-Pipe / UDS daemon hosting Layer 3 runtime, multi-QQ bridge registry, zero-Base64 binary framing, and zero-QQ-restart HMR.
- [`@y7nt/cli`](packages/cli) — Command-line tooling (`init`, `doctor`, `status`, `config`, `logs`, `plugin` incl. `permissions|grant|revoke|install official/<id>|audit`, `link`, `unlink`, `migrate`, `launch --zero-disk`, `daemon start|status|stop`).
- [`examples/`](examples/README.md) — 3 runnable zero-dependency starter projects (`hello-gui-plugin`, `echo-bot-milky`, `native-event-plugin`) verified by `npm run test:examples`.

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
npm run test:examples
npm run audit:compliance
```

(`230` automated tests in `v0.10.0`: `220` workspace + `10` examples.)

### CLI Commands

```bash
y7nt --version                                      # Print installed Y7NT version (0.10.0)
y7nt init [dir] [--bot | --ui]                      # Scaffold a plugin targeting >=0.10.0
y7nt doctor [--qq-dir <dir>] [--profile <dir>]      # Read-only diagnostics (configs/ & logs/ aware)
y7nt status [--qq-dir <dir>] [--profile <dir>]      # Unified host, profile, daemon, permissions, router & plugin status
y7nt config list|get|set|reset [--profile <dir>]    # Manage configs/y7nt-config.json (strict validation)
y7nt logs [--profile <dir>] [--lines N] [--level L] # Redacted tail of logs/y7nt-boot.log
y7nt plugin list|enable|disable|remove|audit        # Safe plugin lifecycle + read-only compat/perf audit
y7nt plugin permissions <id> [--profile <dir>]      # Inspect declared/granted/pending permissions
y7nt plugin grant <id> [--all | --perm <p>]         # Approve elevated/kernel permissions
y7nt plugin revoke <id> [--all | --perm <p>]        # Revoke granted permissions
y7nt plugin install <zip|manifest|dir|official/id>  # Install local or SHA-256-verified official plugin (--mirror/--registry)
y7nt link --app-dir <resources/app> --entry <js>    # Manage app_launcher/index.js with .bak-y7nt backup
y7nt unlink --app-dir <resources/app>               # Restore original app_launcher/index.js
y7nt migrate --from <dir> [--to <dir>] [--dry-run]  # Non-destructive profile migration
y7nt launch --zero-disk --qq <QQ.exe> [--dry-run]   # EXPERIMENTAL child-scoped NODE_OPTIONS launcher
y7nt daemon start|status|stop [--profile <dir>]     # Split-process daemon control (--standalone[=false])
```

To run the compatibility adapter, plugin market, and Milky compat contract tests directly:

```bash
node --test packages/compat-liteloader-v4/test/compat.test.mjs packages/plugin-market/test/market.test.mjs packages/bot-milky/test/milky.test.mjs
```

---

## Compliance & Scope Boundary

Y7NT is strictly **MIT-licensed, clean-room software**. The public repository:

- **Does NOT** include or redistribute Tencent QQNT binaries, `.dll` / `.exe` / `.node` artifacts, or proprietary assets.
- **Does NOT** ship binary patchers, DLL proxy hijackers, signature/integrity bypasses, or reverse-engineered protocol credentials.
- **Does NOT** copy or vendor copyleft code (`GPL`, `LGPL`, `AGPL`). All compatibility shims (including the `ipc_interceptor` service in `@y7nt/compat-liteloader-v4`), plugin market code (`@y7nt/plugin-market`), and protocol adapters (including `@y7nt/bot-milky` and `psenY/Y7NT-Plugins`) are clean-room MIT implementations.
- Exposes only a generic `BootstrapAdapter` interface and standard host contracts. Users are responsible for complying with applicable software terms and local laws.

See [SECURITY.md](SECURITY.md) for supported versions, security model, and vulnerability reporting.

---

## Documentation

- [Changelog](CHANGELOG.md)
- [Security & Compliance Policy](SECURITY.md)
- [Security Profiles & Performance Architecture (v0.10.0)](docs/security-and-performance.md)
- [Architecture Overview](docs/architecture.md)
- [Plugin Development Guide](docs/plugin-development.md)
- [Bot SDK Reference (OneBot v11 Primary & Milky v1.3.0 Compat)](docs/bot-sdk.md)
- [Migrating from LiteLoaderQQNT](docs/migration-from-llqqnt.md)
- [Compatibility Matrix](docs/compatibility-matrix.md)

---

## Credits & Acknowledgments

- **[LiteLoaderQQNT](https://github.com/LiteLoaderQQNT/LiteLoaderQQNT)** (MIT) — Pioneering QQNT plugin ecosystem and `manifest_version: 4` specification that inspired Y7NT's compatibility layer.
- **[Milky](https://github.com/SaltifyDev/milky)** (MIT) — Open, clean v1.3.0 Bot protocol specification implemented by `@y7nt/bot-milky`.

## License

[MIT](LICENSE) © Y7NT Contributors

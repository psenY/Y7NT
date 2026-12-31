# Changelog

All notable changes to Y7NT are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.10.0] - 2026-12-31

Milestones 1–3 release: **3-tier Permission Manager**, **dual-track Manifest vNext + LLQQNT v4 loader**, **built-in `@y7nt/plugin-market`**, **3-tab Settings UI**, CLI permission/store tooling, and companion official plugin repository **[`psenY/Y7NT-Plugins`](https://github.com/psenY/Y7NT-Plugins)** (**6 Manifest vNext plugins**, led by **`y7nt-bot-onebot11`**). Verified with **`230` automated tests** (`220` workspace + `10` examples, `0` failures).

### Added
- **3-Tier Permission Manager (`@y7nt/sdk`, `@y7nt/core`, `@y7nt/cli`):**
  - Classified permissions into **Tier 0 `safe`** (`fs:plugin-data`, `storage:global`, `window:observe`, `preload:register`, `scheme:register`, `ipc:observe`), **Tier 1 `elevated`** (`ipc:transform`, `window:control`, `network:external`, `router:http`, `router:ws`, `storage:account`), and **Tier 2 `kernel`** (`native:read`, `native:listener`, `native:service`).
  - Added `PermissionManager` (`packages/core/src/runtime/permission-manager.ts`) persisting atomic grants to `<profile>/configs/y7nt-permissions.json` (`schemaVersion: 1`) with safe plugin-ID validation, `pending-approval` gating, and automatic **`pending-reapproval`** when a plugin upgrade requests new elevated or kernel permissions.
  - Added `classifyManifestTier()`, `classifyPermissionTier()`, `getRequiredApprovalPermissions()`, and `getPermissionDescription()` helpers plus Milestone 1 Manifest vNext fields (`category`, `replaces`, `securityProfile`, `configSchema` enhancements) in `@y7nt/sdk`.
- **Dual-Track vNext + v4 Loader & Selective Kernel Activation (`@y7nt/core`):**
  - Launcher and `compat-loader.ts` discover both native Manifest vNext (`manifestVersion: 2`) and legacy LiteLoaderQQNT `manifest_version: 4` plugins side by side.
  - **Selective kernel activation:** Tier 2 `kernel` plugins keep default `securityProfile: "safe"` untouched until explicitly authorized, activating native kernel access only for approved plugins.
  - **`replaces` conflict detection:** Flags installed legacy/conflicting plugins replaced by a vNext plugin and supports one-click disablement from the Settings UI and safe opt-in replacement during market installation.
  - **Declarative `configSchema` UI:** Renders plugin settings forms dynamically in the Settings UI from Manifest vNext `configSchema` definitions (with `secret` masking and prototype-pollution guards).
- **Built-in Plugin Market (`@y7nt/plugin-market` — 7th workspace package):**
  - Dual-source registry client supporting the **official `psenY/Y7NT-Plugins` registry** (`registry.json`) and the **community LiteLoaderQQNT v4 registry**, with HTTPS enforcement (loopback allowed for tests), redirect caps (`5`), ETag/TTL disk caching (`y7nt-market-cache.json`, `6 h` default), and optional HTTPS GitHub **mirror prefix** rewriting.
  - **Daily silent official update checks** (`24 h` interval, unref'd single-shot scheduling) persisted in `y7nt-market.json`.
  - Safe ZIP installer with mandatory **SHA-256 verification** against official registry checksums, Zip-Slip / symlink rejection, atomic staged swap, and `replaces` conflict gating.
- **3-Tab Settings UI (`packages/core/src/electron/settings-ui.ts`, `settings-ui-styles.ts`):**
  - Expanded from 2 pages to **3 tabs**: **`Y7NT 信息`**, **`插件管理`**, and **`插件商店`**.
  - Added permission badges & approval/revoke modals (safe/elevated/kernel descriptions), `replaces` conflict warning + one-click disable, declarative `configSchema` rendering, store browsing/search/mirror/update checks, and one-click official install.
  - Measured size after ES2020 tokenizer compaction: **`107,797 B` raw / `29,128 B` gz** (`cold 32.85 ms`, `cached 0.0010 ms`).
- **CLI Permission & Official Store Commands (`@y7nt/cli`):**
  - Added `y7nt plugin permissions <id>`, `y7nt plugin grant <id> [--all | --perm <p>]`, and `y7nt plugin revoke <id> [--all | --perm <p>]`.
  - Extended `y7nt plugin install` to accept **`official/<id>`** with `--mirror <url>` and `--registry <url>` flags (plus SHA-256 verification and post-install permission approval reminders).
  - Updated `y7nt status` and `y7nt plugin list` to report active elevated/kernel permission grant counts and IDs.
- **Companion Official Plugin Repository — `psenY/Y7NT-Plugins` (6 Manifest vNext Plugins):**
  - **`y7nt-bot-onebot11`** (`bot` / `kernel`) — **Primary recommended Bot protocol plugin** implementing **OneBot v11** (replacing Milky as the default recommendation).
  - **`y7nt-essentials`** (`safe` / `elevated`) — Core daily desktop enhancements.
  - **`y7nt-anti-recall`** (`safe` / `elevated`) — Anti-recall protection.
  - **`y7nt-style-studio`** (`safe` / `safe` Tier 0) — Theme & visual customization studio.
  - **`y7nt-devtools`** (`safe` / `safe` Tier 0) — Safe developer inspection tools.
  - **`y7nt-utilities`** (`safe` / `elevated`) — On-demand QR decode, opt-in translation, and safe quick-save helpers.

### Changed
- Shifted primary Bot protocol recommendation in docs to **OneBot v11 (`y7nt-bot-onebot11`)**; `@y7nt/bot-milky` (**Milky v1.3.0**, 42 actions, 12 events) remains maintained as an optional legacy/compatibility protocol package.
- Updated `y7nt init` templates and runtime/UI version constants (`Y7NT_VERSION`, `Y7NT_UI_VERSION`), root and all **7 workspace packages** (plus internal `@y7nt/*` pins and `package-lock.json`) to **`0.10.0`**.
- Updated `audit:compliance`, `build.mjs`, and `typecheck.mjs` to cover all 7 workspace packages including `@y7nt/plugin-market`.

## [0.9.0] - 2026-12-31

Consolidates Waves 2–6 hardening, features, reliability polish, and CI integration (**210 tests total**: `200` workspace + `10` examples, `0` failures).

### Wave 6 — Reliability, POSIX/Syscall Polish & Deterministic Tests
- Eliminated `existsSync` TOCTOU races in `scheme-registry.ts`, `local-protocol.ts`, and `router.ts` (direct `statSync`/`realpathSync` with `ENOENT`/`ENOTDIR` handling and case-sensitive POSIX / case-insensitive `win32` containment checks).
- Validated and parsed `manifest.json` **before** deactivating the running plugin in `PluginManager.reload()` so malformed reloads never kill a live plugin.
- Guarded `window-tracker.ts` against attaching/removing listeners on already-destroyed `WebContents`.
- Made `hashProfileRoot()` / `resolveDaemonPipePath()` case-preserving on POSIX while keeping case-insensitive hashing on `win32` (`@y7nt/daemon`).
- Fixed case-insensitive `win32` zip destination containment in CLI `validateZipEntryName()`.
- Replaced fragile sleep-based assertions with deterministic `waitFor()` helpers across test suites (`200/200` workspace + `10/10` examples).

### Wave 5 — ES2020 Tokenizer Compactor, Live Slow-Call Wiring, Boot Polish & SDK SSE Contracts
- Upgraded `settings-ui-compact.ts` to a full zero-dependency ES2020 tokenizer compactor (regex/template/ASI-safe): Settings UI shrunk to **`82,306 B` raw / `22,181 B` gz** (~82 KB / ~22 KB).
- Wired live `slowCalls` tracking into plugin cards and polished boot helpers (`bootstrap-adapter.ts`, `process-guard.ts`, `profile.ts`, `updater-watch.ts`, `compat-loader.ts`, `electron-bridge.ts`).
- Exported `SseConnection`, `SseHandler`, `SseRouteOptions`, and optional `PluginRouter.sse?` in `@y7nt/sdk` matching `HostRouter`.
- Wired `npm run test:examples` into the **4-job CI matrix** (Node 22 + 24 × Ubuntu + Windows).

### Wave 4 — Milky v1.3.0 Completion, Router SSE/WS, CLI Power Tools & Examples
- **Milky v1.3.0 (`@y7nt/bot-milky`):**
  - Expanded from 32 → **42 actions** (+10: `get_user_profile`, `get_friend_requests`, `set_group_member_special_title`, `get_group_announcements`, `send_group_announcement`, `rename_group_file_folder`, `delete_group_file_folder`, `move_group_file`, `get_forwarded_messages`, `get_resource_temp_url`; `accept_friend_request` supports `is_filtered`; `get_login_info` `nickname` falls back to `""`).
  - Expanded from 7 → **12 event types** (+5: `bot_offline`, `group_admin_change`, `group_mute`, `group_whole_mute`, `group_name_change`) with dedup and safe field parsing.
  - Added **SSE `/event`** endpoint (`/api/plugins/bot-milky/event`) with keepalive `: ping` timer, disconnect/`ctx.effect` cleanup, and `writableLength`/`bufferedAmount` backpressure guard (1 MiB).
  - Hardened **WS transport** with feature-detected optional `ping()`/`onPong()` keepalive, `readyState` checks, and `bufferedAmount` backpressure guard (4 MiB, closes `1008`).
- **Router SSE/WS & Security Hardening (`@y7nt/core`, `@y7nt/sdk`):**
  - Implemented RFC 6455 `WsConnection` `bufferedAmount`, `readyState`, `ping()`, `pong()`, and `onPong()` (with 125 B control frame guard) plus `HostRouter.sse()` (`text/event-stream`, CRLF-safe `event`/`id`, multiline `data:`, auto-close on `close()`).
  - Replaced length-dependent Bearer check with fixed 32-byte **SHA-256 digest** `crypto.timingSafeEqual` in `timingSafeEqualToken()`.
  - Hardened `readRequestBody` with early `Content-Length` check and **streaming `413` body limit** (`Connection: close`), plus `headersTimeout`/`requestTimeout`/`keepAliveTimeout` options.
  - Added **prototype-pollution schema guards** (`__proto__`/`constructor`/`prototype` rejection) in `manifest-validator.ts` (depth cap `16`) and `settings-registry.ts`, plus `fiber-scope.ts` parent cleanup, `preload-registry.ts` empty-string partition fix, and `scheme-registry.ts` `maxEntries <= 0` guard.
- **Preload Bundle Slimming (`@y7nt/core/launcher`):**
  - Slimmed generated preload bundle with lossless runtime hydration (default omission, `_PP` omission, prefix codec for non-`__rendererEntries` fields, template compaction): empty lazy bundle `10,676 B` → **`9,870 B`** (**−7.6%**); live 7-plugin bundle **`32,390 B`**.
- **CLI Power Tools & Real-Profile Paths (`@y7nt/cli`):**
  - Fixed `doctor` and `status` to resolve real `<profile>/configs/` and `<profile>/logs/` directories first (with `data/` fallback) and redact nested `router.token`.
  - Added **`y7nt config <list|get|set|reset>`** (strict key allowlist, atomic writes, explicit warning when enabling `bot` profile).
  - Added **`y7nt logs [--lines N] [--level INFO|WARN|ERROR] [--json]`** (bounded 2 MiB tail reader, redacts `Bearer`, `"token":"..."`, `token=`, and `authorization:` before output).
  - Added **`y7nt plugin audit [--profile <dir>] [--json]`** (read-only compatibility and perf-risk scanner over `<profile>/plugins/`).
- **Developer Examples & CI (`examples/`, `.github/workflows/ci.yml`):**
  - Added 3 runnable zero-dependency MIT starter projects under `examples/` (`hello-gui-plugin`, `echo-bot-milky`, `native-event-plugin`) plus `examples/examples.test.mjs` (**10/10** passing).
  - Added `"test:examples": "node --test examples/examples.test.mjs"` to root `package.json` and wired it into `.github/workflows/ci.yml` after `npm test`.

### Wave 2 & Wave 3 — Zero-Wildcard IPC, Security Hardening, E2E Chaos Suite & Release Hygiene
- Eliminated the permanent wildcard `"*"` IPC observer in `compat-ipc`; added zero-allocation `IpcPacketPredicate` (`1.40 ms / 10k` unmatched Wave 2 baseline, `1.75 ms` measured in v0.9.0; `6.00 ms / 10k` 50-plugin/100-`cmdName` Wave 2 baseline, `7.14 ms` measured in v0.9.0).
- Evaluated `setBackgroundThrottling(role !== "main" && role !== "chat")` dynamically on `dom-ready`/`did-navigate`, switched `rendererCssBoost` to non-clipping `contain: style;`, expanded lightweight window guards, lazy-served `y7nt://internal/settings-ui.js`, and added byte-equals / SHA-256 skip-write checks.
- Added bounded `BootLogger` (2,000-line cap + 2 MB `.1` rotation), O(1) `LogStore` ring buffer, capped `PluginWatchdog` (`maxPlugins = 256`), rolling `windowMs` `HDRHistogram` preserving `bootMax`, and `randomUUID()` async atomic writes with `writeGeneration` guards.
- Enforced `isSafePluginSlug()`, sibling-dir staged atomic installs with rollback, `resolveRealPathWithAncestors()`, `safeOpenExternal()` allowlist, deterministic `compareSemver()` duplicate-slug resolution, topology warnings, hardened `.zip` extraction (`5,000` entries / `256 MB` caps, fail-closed `python3 zipfile` and 9-column `unzip -Z -l`), `local://` `Range` (`206`/`416`) / `HEAD` / extended media MIME + `corsEnabled: true`, and `ShadowRoot.host` traversal in `vue-hook.ts`.
- Hardened `@y7nt/daemon` (POSIX `0o700`/`0o600` UDS + live-probe stale check, `maxMetaBytes`/`maxFrameBytes`/pre-auth/`maxConnections` limits, `isValidFileRef()`, `writeFrameVectored()`, duplicate `instanceId` eviction fix, graceful shutdown timeout), `@y7nt/core/bridge` (continuous backoff+jitter reconnect, `connectingPromise`, heartbeat watchdog, coalesced frames, fail-soft encoding), and native kernel hook (`onSessionOffline` teardown, same-UIN re-login reset, non-caching failed `init()`, unsubscribe disposers, `dlopen-hook` isolation, `multicast-hub` cleanup).
- Added Wave 3 E2E hardening/chaos suite, per-package `LICENSE` files, clean tarballs (`npm run check:pack`), and 4-job Node 22+24 × Ubuntu+Windows CI matrix.
- Fixed `parseFlags()` with per-command boolean flags, added `--version`/`-v`, updated `y7nt init` templates to dynamic `>=${Y7NT_VERSION}` / `^${Y7NT_VERSION}` (`0.9.0`) and `typescript: "^7.1.2"`, and added `y7nt doctor --profile`, `y7nt status`, and `y7nt plugin list|enable|disable|install|remove`.
- Added Settings UI keyboard nav (`/` & `Esc`), ARIA modals, drag-and-drop install zone, richer plugin cards (`thumb`, `authors`, safe `repository`, `dependencies`, `慢调用 N/5`), sanitized `复制诊断信息` export, and signature-deduped rendering.
- Bumped root and all 6 workspace packages (plus internal `@y7nt/*` dependencies and runtime/UI version constants) to `0.9.0`.

## [0.8.0] - 2026-12-31

Commit `5ae0308`:
- Fixed Ubuntu CI compatibility issues.
- Applied fixes discovered from the official **89-plugin LiteLoaderQQNT registry audit** (84 exist, 82 v4, 0 `.node`, 2 `.wasm`, 8 `thumbnail` alias, 1 `euphony` duplicate slug resolved by semver).
- Redesigned the Y7NT Settings UI into a clean 2-page layout (`Y7NT 信息` / `插件管理`) with modular styles (`settings-ui-styles.ts`).
- Bumped all workspace packages to `0.8.0`.

## [0.7.0] - 2026-12-31

Commit `a2d7987`:
- Achieved LiteLoaderQQNT manifest v4 spec parity.
- Added standalone `vue-hook` registry support.
- Added `local://root` and `local://profile` protocol authority resolution.
- Introduced the 15-plugin local ecosystem audit harness (`scripts/compat-ecosystem-audit.mjs`).

## [0.6.1] - 2026-12-31

Commit `d92fd2f`:
- Restored lazy Settings UI and plugin injection on QQNT `#/blank` window pool.
- Added `bypassCSP` and CORS support for `y7nt://` scheme.

## [0.6.0] - 2026-12-31

Commit `8969862`:
- Introduced default strict **`safe` security profile** (zero `wrapper.node` hook, zero TCP port on GUI profiles) and persistent `y7nt-config.json`.
- Implemented O(1) indexed `compat-ipc` dispatch, lazy `y7nt://internal/settings-ui.js` preload bundle, and live Event-Loop / per-plugin profiler (`perf-profiler.ts`) with slow-call auto-throttling.

## [0.5.1] - 2026-12-31

Commit `68a2c8e`:
- Attached live `wrapper.node` engine/session via shadow-target proxies and dual `dlopen` export patching in `@y7nt/core` and `@y7nt/bot-milky`.

## [0.5.0] - 2026-12-31

Commit `235bc52`:
- Added **`@y7nt/daemon`** (E1 split-process Named-Pipe / UDS daemon) with binary framing (`FRAME_JSON`, `FRAME_BINARY`, `FRAME_FILE_REF`), CSPRNG handshake auth, multi-QQ routing, and zero-QQ-restart HMR.
- Added thin in-QQ daemon bridge (`@y7nt/core/bridge`) and `y7nt daemon start|status|stop` CLI commands.

## [0.2.0] - 2026-12-31

Commits `3a69bd0`, `e5879b7`, `940db5c`, `436bcdb`:
- Added live Electron 40 QQNT `launcher.cjs` with frozen/getter-only native object support and fixed CLI CJS entry.
- Added Y7NT Settings panel, 12 `setting-*` web components, and renderer hook registry.
- Added real N-API-safe `wrapper.node` interception, `raw-protocol` helpers, stealth/UI fixes, and CLI `migrate` / `launch --zero-disk` commands.

## [0.1.0] - 2026-12-31

Commit `b585786`:
- Initial clean-room MIT release of the 5-layer Y7NT monorepo (`@y7nt/sdk`, `@y7nt/core`, `@y7nt/compat-liteloader-v4`, `@y7nt/bot-milky`, `@y7nt/cli`) with zero external runtime dependencies and automated compliance auditing (`scripts/audit-compliance.mjs`).

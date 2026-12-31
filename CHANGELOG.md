# Changelog

All notable changes to Y7NT are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

Wave 2 hardening (`6198d62`), Wave 3 documentation sync, Wave 4 Milky/CLI/router/examples completion, and Wave 5 SDK SSE types & CI integration (`199+` tests: `189` workspace + `10` examples as of Wave 4).

### Wave 4 & Wave 5 — Milky v1.3.0 Completion, Router SSE/WS, CLI Power Tools, Examples & SDK Contracts
- **Milky v1.3.0 (`@y7nt/bot-milky`):**
  - Expanded from 32 → **42 actions** (+10: `get_user_profile`, `get_friend_requests`, `set_group_member_special_title`, `get_group_announcements`, `send_group_announcement`, `rename_group_file_folder`, `delete_group_file_folder`, `move_group_file`, `get_forwarded_messages`, `get_resource_temp_url`; `accept_friend_request` supports `is_filtered`; `get_login_info` `nickname` falls back to `""`).
  - Expanded from 7 → **12 event types** (+5: `bot_offline`, `group_admin_change`, `group_mute`, `group_whole_mute`, `group_name_change`) with dedup and safe field parsing.
  - Added **SSE `/event`** endpoint (`/api/plugins/bot-milky/event`) with keepalive `: ping` timer, disconnect/`ctx.effect` cleanup, and `writableLength`/`bufferedAmount` backpressure guard (1 MiB).
  - Hardened **WS transport** with feature-detected optional `ping()`/`onPong()` keepalive, `readyState` checks, and `bufferedAmount` backpressure guard (4 MiB, closes `1008`).
- **Router SSE/WS & Security Hardening (`@y7nt/core`, `@y7nt/sdk`):**
  - Exported `SseConnection`, `SseHandler`, `SseRouteOptions`, and optional `PluginRouter.sse?` in `@y7nt/sdk` matching `HostRouter` (`ExtendedPluginRouter`).
  - Implemented RFC 6455 `WsConnection` `bufferedAmount`, `readyState`, `ping()`, `pong()`, and `onPong()` (with 125 B control frame guard) plus `HostRouter.sse()` (`text/event-stream`, CRLF-safe `event`/`id`, multiline `data:`, auto-close on `close()`).
  - Replaced length-dependent Bearer check with fixed 32-byte **SHA-256 digest** `crypto.timingSafeEqual` in `timingSafeEqualToken()`.
  - Hardened `readRequestBody` with early `Content-Length` check and **streaming `413` body limit** (`Connection: close`), plus `headersTimeout`/`requestTimeout`/`keepAliveTimeout` options.
  - Added **prototype-pollution schema guards** (`__proto__`/`constructor`/`prototype` rejection) in `manifest-validator.ts` (depth cap `16`) and `settings-registry.ts`, plus `fiber-scope.ts` parent cleanup, `preload-registry.ts` empty-string partition fix, and `scheme-registry.ts` `maxEntries <= 0` guard.
- **Preload Bundle Slimming (`@y7nt/core/launcher`):**
  - Slimmed generated preload bundle with lossless runtime hydration (default omission, `_PP` omission, prefix codec for non-`__rendererEntries` fields, template compaction): empty lazy bundle `10,676 B` → **`9,870 B`** (**−7.6%**); 7-plugin synthetic bundle `23,607 B` → **`20,229 B`** (**−14.3%**).
- **CLI Power Tools & Real-Profile Paths (`@y7nt/cli`):**
  - Fixed `doctor` and `status` to resolve real `<profile>/configs/` and `<profile>/logs/` directories first (with `data/` fallback) and redact nested `router.token`.
  - Added **`y7nt config <list|get|set|reset>`** (strict key allowlist, atomic writes, explicit warning when enabling `bot` profile).
  - Added **`y7nt logs [--lines N] [--level INFO|WARN|ERROR] [--json]`** (bounded 2 MiB tail reader, redacts `Bearer`, `"token":"..."`, `token=`, and `authorization:` before output).
  - Added **`y7nt plugin audit [--profile <dir>] [--json]`** (read-only compatibility and perf-risk scanner over `<profile>/plugins/`).
- **Developer Examples & CI (`examples/`, `.github/workflows/ci.yml`):**
  - Added 3 runnable zero-dependency MIT starter projects under `examples/` (`hello-gui-plugin`, `echo-bot-milky`, `native-event-plugin`) plus `examples/examples.test.mjs` (**10/10** passing).
  - Added `"test:examples": "node --test examples/examples.test.mjs"` to root `package.json` and wired it into `.github/workflows/ci.yml` after `npm test`.

### Performance & IPC
- Eliminated the permanent wildcard `"*"` IPC observer in `compat-ipc`: targeted per-channel listeners auto-promote/downgrade as listeners change.
- Added zero-allocation `IpcPacketPredicate` in `ipc-bus.ts`, evaluated before `AsyncLocalStorage.run`, `Set`, `Date.now()`, `slice()`, and `Object.freeze()` across `wc.send`, `wc.emit`, and `session.emit`.
- Measured benchmarks (`packages/core/test/perf-benchmark.test.mjs`): unmatched fast path `1.40 ms / 10k` (`0.14 µs/packet`), 50-plugin / 100-`cmdName` stress `6.00 ms / 10k` (`0.60 µs/packet`), empty lazy preload bundle `10,384 B` (10.1 KB).
- Evaluated `setBackgroundThrottling(role !== "main" && role !== "chat")` dynamically on `dom-ready`/`did-navigate`, self-detaching navigation listeners once notified.
- Replaced blanket `.vue-component { contain: layout style; }` with non-clipping `contain: style;` for optional `rendererCssBoost`.
- Expanded lightweight window guards in `preload-bundle.ts` (`location.search`, `document.title`, `devtools://`, `image-viewer`, `media-viewer`), deferred initial batch while `document.visibilityState === "hidden"`, and cleared settled renderer promise chains.
- Lazy-served `y7nt://internal/settings-ui.js` via `lazyVirtualAssets` async `readFile` (dropping ~114 KB permanent heap pin) and added byte-equals / SHA-256 skip-write checks for preload bundles.
- Added bounded `BootLogger` (2,000-line buffer cap + 2 MB `.1` rotation), O(1) `LogStore` ring buffer, capped `PluginWatchdog` (`maxPlugins = 256`), and rolling `windowMs` (60 s default) `HDRHistogram` preserving `bootMax` + `resetWindow()`.
- Used `randomUUID()` temp nonces with async atomic writes in `plugin-manager.ts` and `isolate.ts`, plus `writeGeneration` guards against concurrent dirty-flag clobbering.

### Compatibility, Zip Security & `local://` Protocol
- Exported and enforced `isSafePluginSlug()` (`/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/`) across `manifest-v4.ts` and `compat-loader.ts`.
- Hardened `installPluginFromFile()` with full manifest v4 validation, sibling-dir staging (skipping symlinks), atomic swap with rollback, stale-file cleanup, and in-memory `liteLoaderGlobal.plugins` sync.
- Fixed `isPathWithinRoots()` with `resolveRealPathWithAncestors()` to block symlinked-parent escapes on non-existent targets.
- Restricted `safeOpenExternal()` to `http:`, `https:`, and `mailto:`.
- Added deterministic directory sorting, `compareSemver()` duplicate-slug resolution, and exposed `duplicates`, `cycles`, `missingDependencies`, and `disabledDependencies` topology warnings.
- Hardened `.zip` extraction (`5,000` entries / `256 MB` caps, symlink/NUL/traversal rejection, `__MACOSX` ignore, fail-closed `python3 zipfile` and 9-column `unzip -Z -l` POSIX fallbacks).
- Added `Range: bytes=...` (`206`/`416`, `Accept-Ranges: bytes`, `Content-Range`) and `HEAD` support, `fileStat.isFile()` (`403` dir / `404` non-file), extended MIME + passive-media allowlist (`.otf`, `.eot`, `.opus`, `.aac`, `.mkv`, `.mov`), and `corsEnabled: true` on `LOCAL_SCHEME_PRIVILEGES`.
- Traversed `ShadowRoot.host` (`nodeType === 11`) in `vue-hook.ts` and exposed `authors`, `repository`, `dependencies`, and `thumb` (`thumbnail` alias fallback) in `buildSettingsPluginList()`.

### Milky v1.3.0, Daemon, Bridge & Native Kernel Hook
- Added 6 Milky v1.3.0 actions: `delete_friend`, `set_group_whole_mute`, `set_group_member_admin`, `kick_group_member`, `get_history_messages`, and `mark_message_as_read` (32 total actions, returning `-501` when native method absent).
- Added UIN→NTQQ `uid` resolution + `at_nt_uid` mapping, `>2^53` `msgId` string precision, `-400` on unknown `message_scene`, `file://`/`base64://` (64 MiB cap, traversal/NUL rejection) in `upload_group_file`, and V1→V2 3-arg fallback in `get_friend_list`.
- Filtered `onRecvSysMsg`/`onGroupNotifiesUpdated`, added bounded TTL dedup for `message_recall`, `group_nudge`, and `friend_request`, and hardened webhooks (exponential backoff + jitter + `Retry-After` cap, `resp.body?.cancel()`, `AbortController` dispose abort, concurrency max 8 / queue 128).
- Hardened `@y7nt/daemon`: POSIX UDS `0o700` dir / `0o600` socket + live-probe stale check, `maxMetaBytes` (1 MiB) / `maxFrameBytes` (32 MiB) / pre-auth limit (64 KiB) / `maxConnections` (64), `isValidFileRef()` traversal/NUL guards, `writeFrameVectored()` (`cork`/`uncork`), duplicate `instanceId` eviction fix, and graceful shutdown timeout.
- Hardened `@y7nt/core/bridge`: continuous exponential-backoff + jitter reconnect, `connectingPromise` race guard, heartbeat watchdog timeout, coalesced frame handling, and fail-soft encoding for oversized/unserializable payloads.
- Hardened native kernel hook: `onSessionOffline` cache teardown, same-UIN re-login reset, non-caching of rejected/non-zero `init()`, unsubscribe disposers for `initObservers`/`offlineObservers`, per-listener `dlopen-hook` error isolation, and `multicast-hub` prototype-chain + throw cleanup.

### CLI & Settings UI
- Fixed `parseFlags()` with per-command boolean flags (`--standalone=false` / `--no-standalone`) and added `--version` / `-v`.
- Updated `y7nt init` templates to dynamic `>=${Y7NT_VERSION}` / `^${Y7NT_VERSION}` (`0.8.0`) and `typescript: "^7.1.2"`.
- Added `--profile <dir>` and live read-only checks (runtime snapshot freshness/stale PID, daemon probe, plugin health, loopback-only redacted router probe) to `y7nt doctor`.
- Added `y7nt status` unified command and `y7nt plugin list|enable|disable|install|remove` with strict slug, symlink-safe child containment, and hardened zip extraction (`python3 zipfile` + 9-column `unzip -Z -l` fail-closed fallback).
- Added zero-dependency ES2020 `compactSettingsUiSource()` and compacted Shadow DOM CSS (`101,844 B` raw / `25,694 B` gz vs `113,815 B` baseline, -10.5% raw), removing unused `Y7NT_PLUS_SVG`.
- Added keyboard nav (`/` focus search, `Esc` close modal / clear search), ARIA modal semantics (`role="dialog"`, `aria-modal="true"`, focus restoration), drag-and-drop `.zip`/`manifest.json` install zone, richer plugin cards (`thumb`, `authors`, safe `http(s):` `repository`, `dependencies`, `慢调用 N/5`), sanitized `复制诊断信息` export, and signature-deduped plugin list rendering.

### Documentation
- Synced `README.md`, `CHANGELOG.md`, `SECURITY.md`, and all 6 guides under `docs/` to `v0.8.0` / Wave 2–5 measured facts (`42` Milky actions, `12` events, SSE/WS, CLI `config`/`logs`/`plugin audit`, `examples/`, preload slimming, security hardening).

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

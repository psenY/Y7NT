# Compatibility Matrix

> Reflects Y7NT **`v0.9.0`**, live `wrapper.node` support, split-process daemon, official 89-plugin registry audit, 3 runnable `examples/`, **4-job Node 22+24 × Ubuntu+Windows CI**, and automated test coverage (**`210` tests**: `200` workspace + `10` examples).

## Runtime & Platform Support

| Component | Version / Target | Status |
| --- | --- | --- |
| **Node.js** | `>= 22.0.0` (Node 22 LTS & Node 24) | Supported |
| **Electron** | `40+` (`registerPreloadScript` / `getPreloadScripts`) | Target & mocked (`MockElectron40Session`) |
| **QQNT** | `9.9.33-51728` (baseline reference) | Target (version-resilient `dlopen` basename match) |
| **Windows (`win32`)** | Windows 10 / 11 (x64) | Supported (Named Pipe daemon, `local:///` encoding, `ZipFile` install) |
| **Linux (`linux`)** | x64 / arm64 | Supported (POSIX UDS `0o700`/`0o600`, `python3 zipfile` + 9-col `unzip -Z -l` fallback) |
| **macOS (`darwin`)** | x64 / arm64 | Design supported (POSIX UDS & `resolveRealPathWithAncestors`) |

## Packages & Feature Matrix

| Package | License | External Runtime Deps | Key Coverage |
| --- | --- | --- | --- |
| `@y7nt/sdk` | MIT | `0` | Manifest vNext schema, `SseConnection`/`SseRouteOptions`/optional `sse?`, daemon wire types, mock harness tests |
| `@y7nt/core` | MIT | `0` | Boot, `safe`/`bot` profiles, Native Kernel Hook (`onSessionOffline`, `raw-protocol`), zero-wildcard IPC + `IpcPacketPredicate`, HTTP/SSE/WS router (`timingSafeEqual` SHA-256, `413` streaming limit, WS ping/pong), prototype-pollution schema guards, slimmed preload (`9,870 B` empty / `32,390 B` live 7-plugin), compacted 2-page Settings UI (`82,306 B` raw / `22,181 B` gz), resilient thin daemon bridge |
| `@y7nt/compat-liteloader-v4` | MIT | `0` | Manifest v4, `isSafePluginSlug`, `compareSemver` dedup, topology warnings, `Range`/`HEAD`/extended MIME `local://`, `ipc_interceptor`, `ShadowRoot` `vue-hook` |
| `@y7nt/bot-milky` | MIT | `0` | **42 actions** across 5 categories, 10 segments, **12 deduplicated events**, **SSE `/event`**, WS ping/pong/backpressure, UIN→`uid` resolution, hardened Webhooks, unload ref-count |
| `@y7nt/daemon` | MIT | `0` | Named-Pipe/UDS (`0o700`/`0o600`), `timingSafeEqual` auth, `maxMetaBytes`/`maxConnections`, `FRAME_BINARY`/`FRAME_FILE_REF`, multi-QQ routing, HMR |
| `@y7nt/cli` | MIT | `0` | `init`, `doctor --profile`, `status`, `config`, `logs` (redacted), `plugin list\|enable\|disable\|install\|remove\|audit`, `link`/`unlink`, `migrate`, `launch --zero-disk`, `daemon start\|status\|stop` (real `configs/` & `logs/` paths) |
| `examples/` | MIT | `0` | 3 runnable starters (`hello-gui-plugin`, `echo-bot-milky`, `native-event-plugin`) + `npm run test:examples` (**10/10**) |

## Official 89-Plugin LiteLoaderQQNT Registry Audit

An audit of the official **89-plugin LiteLoaderQQNT registry** informed Y7NT `v0.8.0` and Wave 2 compatibility fixes:

| Finding | Count | Y7NT Handling |
| --- | ---: | --- |
| Total registry entries | **89** | Audited end-to-end |
| Repositories/entries existing | **84** | 5 entries removed/unavailable upstream |
| Valid `manifest_version: 4` | **82** | Parsed directly via `parseManifestV4` |
| Native `.node` addons | **0** | No native ABI mismatch blocker across audited registry |
| WebAssembly (`.wasm`) assets | **2** | Served cleanly via `local://` with MIME support & `corsEnabled: true` |
| Non-standard `thumbnail` alias | **8** | Supported alongside standard `thumb` in `manifest-v4.ts` & `compat-loader.ts` |
| Duplicate slug (`euphony`) | **1** | Deterministic `readdirSync` + `compareSemver()` selects higher semver and emits `duplicates` warning |

## Local 15-Plugin Ecosystem Audit Harness

Run the read-only local harness against any LiteLoaderQQNT plugins directory:

```bash
node scripts/compat-ecosystem-audit.mjs <pluginsDir>
```

Latest verified result (15 local plugins, `readOnly=true`, **`0` `BLOCKED_BY_Y7NT_GAP`**):

| Status | Count |
| --- | ---: |
| `FULL` | `2` |
| `FULL_WITH_PLUGIN_CAVEAT` | `10` |
| `PARTIAL_BY_ARCHITECTURE` | `1` |
| `SKIPPED_REPLACED` | `1` |
| `BLOCKED_BY_PLUGIN_DEP` | `1` |
| **`BLOCKED_BY_Y7NT_GAP`** | **`0`** |

## `local://` Protocol & Fixture Compatibility

| Capability / Pattern | Status | Notes |
| --- | --- | --- |
| `Range: bytes=...` (`206`, `416`, `Accept-Ranges`, `Content-Range`) | Supported | Both disk-backed and virtual assets |
| `HEAD` requests | Supported | Returns headers/length without streaming body |
| Non-file paths | Guarded | `403` for directories, `404` for other non-files |
| Extended MIME & passive-media allowlist | Supported | `.otf`, `.eot`, `.opus`, `.aac`, `.mkv`, `.mov` (plus `.wasm`, images, fonts, CSS/JS) |
| CORS & authorities | Supported | `corsEnabled: true` on `LOCAL_SCHEME_PRIVILEGES`; `local://root` & `local://profile` |
| `lite-tools` (`dependencies: ["ipc_interceptor"]`) | Ready | Uses clean-room MIT `ipc_interceptor` service; pass `timeoutMs` on one-shot listeners |
| `LiteLoaderQQNT-HK-Theme` (`type: "theme"`) | Ready | Renderer-only manifest v4; `local:///` handles spaces, `#`, `%`, Unicode |
| `LiteLoaderQQNT-Kill-Update` (`platform: ["win32"]`) | Ready | Marked `incompatible: true` on non-Windows hosts automatically |
| Legacy `sendSync` / sync XHR callers | Blocked | Preload exposes frozen async APIs only; migrate to `await LiteLoader.api.*` |
| Copyleft deps (`qwqnt-ipc-interceptor`) | Replaced | Host provides clean-room MIT `ipc_interceptor` service |

## Bot Protocol Compatibility

| Protocol | Version | Status | Notes |
| --- | --- | --- | --- |
| **Milky** | `v1.3.0` | Reference plugin (`@y7nt/bot-milky`) | **42 actions** across 5 categories; 10 segments; **12 deduplicated events**; **SSE `/event`** + hardened WS ping/pong/backpressure; Bearer auth; hardened Webhooks |
| **Custom Protocols** | Any | Supported via `@y7nt/sdk` | Build directly on `ctx.native.hub` + `ctx.router` |

## Known Limitations (`v0.9.0`)

- Native `wrapper.node` method signatures may vary across QQNT builds; `@y7nt/bot-milky` returns typed `MilkyError(-501, 501)` when an underlying service method is absent rather than crashing the host.
- `y7nt launch --zero-disk` is **experimental**: it sets child-scoped `NODE_OPTIONS` only and never modifies global environment variables or `app_launcher/index.js`.
- `scripts/compat-ecosystem-audit.mjs` requires an explicit `<pluginsDir>` argument.
- Real QQNT desktop integration requires a user-supplied `BootstrapAdapter` or `y7nt link`; the public repository intentionally omits binary patchers and DLL proxies.

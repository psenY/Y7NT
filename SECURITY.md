# Security & Compliance Policy

## Compliance Red Lines

Y7NT is a **clean, general-purpose, MIT-licensed** modular plugin and Bot host framework architecture targeting Electron 40+ and NTQQ-style hosts.

This repository strictly prohibits:

1. **Proprietary binaries**: Zero Tencent / QQNT binaries, `.asar` archives, `.dll`, `.exe`, `.node`, `.so`, or `.dylib` files.
2. **Binary patching & bypasses**: Zero `QQNT.dll` patchers, zero `WINMM.dll` / `VERSION.dll` / `dbghelp.dll` DLL proxy loaders, zero Authenticode/RSA signature bypasses, zero anti-cheat or anti-tamper circumvention tools.
3. **Protocol cracking / signing**: Zero bundled packet-signing servers, token harvesters, or proprietary crypto/signing circumvention implementations.
4. **Copyleft license contamination**: Zero GPL / LGPL / AGPL code or dependencies. Every `@y7nt/*` package carries **zero external runtime dependencies** (Node.js 22/24 standard library only), and development tooling is restricted to permissive licenses (MIT / Apache-2.0 / BSD / ISC).

`npm run audit:compliance` enforces these boundaries automatically in CI.

## Supported Versions

| Version | Supported |
| ------- | --------- |
| `0.9.x` (current line) | Yes |
| `< 0.9.0` | No — upgrade to `0.9.x` |

## Security Model: `safe` vs `bot` Profiles

Y7NT minimizes its attack and detection surface by defaulting desktop GUI profiles to **`securityProfile: "safe"`**:

- **`safe` (GUI default):** `process.dlopen` / `wrapper.node` is untouched, zero TCP ports are opened on `127.0.0.1`, `@y7nt/bot-milky` is not mounted, `@y7nt/daemon` bridge is skipped, and no permanent wildcard IPC observer is installed.
- **`bot` (explicit opt-in / headless):** Enabled only via `options.securityProfile: "bot"`, `Y7NT_SECURITY_PROFILE=bot`, explicit bot intent flags (`mode: "headless"`, `enableMilky: true`, `dlopenTarget`, `Y7NT_ENABLE_NATIVE=1`, `Y7NT_ENABLE_MILKY=1`, `Y7NT_DAEMON=1`), or saved `<profile>/configs/y7nt-config.json`.

See [docs/security-and-performance.md](docs/security-and-performance.md) for the full comparison matrix and risk statement.

## Runtime Security Defenses

- **Safe plugin slug validation:** `isSafePluginSlug()` enforces `/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/` and rejects `..`, `/`, `\`, `.`, and NUL bytes across manifest discovery, config persistence, plugin deletion, CLI `y7nt plugin`, and archive installs.
- **Root containment & symlink-escape protection:** `isPathWithinRoots()` and CLI `isStrictChildPath()` resolve non-existent targets via `resolveRealPathWithAncestors()` (walking up to the nearest existing ancestor + `realpathSync`) to block symlinked-parent traversal escapes.
- **Hardened archive (`.zip`) extraction:** Both `@y7nt/core` (`installPluginFromFile`) and `@y7nt/cli` (`y7nt plugin install`) enforce Zip-Slip rejection, symlink rejection (`0xA000` / `S_IFLNK` / `l`), NUL-byte rejection, entry/size caps (`5,000` entries / `256 MB`), `__MACOSX` filtering, and fail-closed `python3 zipfile` / 9-column `unzip -Z -l` fallbacks. Installs stage into a sibling directory and swap atomically with rollback on failure.
- **`openExternal` allowlist:** `safeOpenExternal()` permits only `http:`, `https:`, and `mailto:` URLs; plugin card `repository` links in the Settings UI permit only `http://` and `https://`.
- **Upload URI guards:** `@y7nt/bot-milky` `upload_group_file` rejects NUL bytes and `..` traversal in `file://` URIs and enforces a `64 MiB` cap on `base64://` payloads.
- **Local HTTP/SSE/WS router isolation:** Binds strictly to `127.0.0.1` with host-managed Bearer authentication verified via fixed 32-byte **SHA-256 digest** `crypto.timingSafeEqual` (eliminating length-mismatch timing leaks) for `/api/plugins/*` (including SSE `/event`) and `/ws/plugins/*`. Enforces early `Content-Length` and **streaming `413` body limits** (`Connection: close`), `headersTimeout` / `requestTimeout` / `keepAliveTimeout` options, and CRLF-safe SSE `event`/`id` formatting.
- **Prototype-pollution schema guards:** `manifest-validator.ts` rejects `__proto__`, `constructor`, and `prototype` keys in `configSchema` and nested `properties` (with nesting depth capped at `16`), and `settings-registry.ts` rejects those keys on `object` fields.
- **Daemon transport hardening (`@y7nt/daemon`):**
  - POSIX Unix Domain Socket directory created with `0o700` and socket file restricted to `0o600`, with PID liveness and live-connect stale probing before unlink to prevent socket hijacking.
  - Windows Named Pipe scoped by profile hash (`\\.\pipe\y7nt-daemon-<sha256-12>`).
  - Mandatory CSPRNG handshake token verified via `crypto.timingSafeEqual`, stored atomically at `<profile>/configs/y7nt-daemon.json` (`0o600` on POSIX).
  - Frame/DoS limits: `maxFrameBytes` (default `32 MiB`), `maxMetaBytes` (default `1 MiB`) enforced before `JSON.parse`, tight pre-auth decoder limit (`64 KiB`), `maxConnections` (default `64`), and `isValidFileRef()` NUL / `..` rejection.
- **Token & PII redaction:**
  - `y7nt doctor`, `y7nt status`, `y7nt logs`, and `DaemonStatus` never print raw router or daemon tokens (exposing only boolean `hasRouterToken`, credential/query-stripped loopback URLs, and redacted `Bearer`/`"token":"..."`/`token=`/`authorization:` log patterns before output).
  - Settings UI **`复制诊断信息`** recursively strips `token`, `secret`, `password`, `cookie`, `authorization`, `uin`, `uid`, `account`, `qqnum`, and `selfid` keys before copying JSON.
- **Fault isolation & account cleanup:** All plugin hooks, listeners, and middleware execute inside error/timeout boundaries (plus slow-call auto-throttling at 5 consecutive calls `> 25 ms`). Account-scoped storage is isolated per identity (`uin`/`uid`) and cleared on logout/unload.
- **Renderer hygiene:** Generated preloads and Settings UI contain zero `XMLHttpRequest`, zero `ipcRenderer.sendSync`, and zero `setInterval` polling loops.

## Reporting a Vulnerability

If you discover a security issue (for example: path traversal in plugin loading, Zip-Slip bypass, unsafe IPC privilege escalation, HTTP/WS router auth bypass, daemon socket hijacking, or secret leakage in logs):

- Please open a **private security advisory** on GitHub (`psenY/Y7NT` -> Security -> Advisories) rather than posting exploit details in a public issue.
- Include the affected package, minimal reproduction steps, and expected vs. actual behavior.
- We aim to acknowledge reports within 7 days.

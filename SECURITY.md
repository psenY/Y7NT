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
| 0.1.x   | Yes       |

## Reporting a Vulnerability

If you discover a security issue (for example: path traversal in plugin loading, unsafe IPC privilege escalation, HTTP/WS router auth bypass, or secret leakage in logs):

- Please open a **private security advisory** on GitHub (`psenY/Y7NT` -> Security -> Advisories) rather than posting exploit details in a public issue.
- Include the affected package, minimal reproduction steps, and expected vs. actual behavior.
- We aim to acknowledge reports within 7 days.

## Runtime Security Defaults

- Local HTTP/WS plugin routers must bind to `127.0.0.1` by default and require explicit Bearer authentication for privileged routes (`/api/plugins/*`).
- All plugin hooks, listeners, and middleware execute inside isolated error/timeout boundaries so a faulty plugin cannot destabilize the host process.
- Account-scoped storage is isolated per account identity (`uin`/`uid`) and must be cleaned up on logout/unload.

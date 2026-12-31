# Hello GUI Plugin

A minimal, safe-mode-ready Y7NT GUI plugin template with zero external dependencies.

## Files

| File | Purpose |
| --- | --- |
| [`manifest.json`](./manifest.json) | Manifest vNext (`manifestVersion: 2`, `engines.y7nt: ">=0.8.0"`) declaring `permissions`, `services`, and `configSchema` |
| [`main.mjs`](./main.mjs) | `activate(ctx)` lifecycle, LIFO `ctx.effect` teardown, safe-mode awareness, `ctx.logger.child`, declarative settings page, targeted `ctx.electron.ipc.observe` |
| [`preload.mjs`](./preload.mjs) | Async-only `contextBridge` IPC bridge (zero `XMLHttpRequest`, zero `ipcRenderer.sendSync`) |
| [`renderer.mjs`](./renderer.mjs) | Adaptive dark/light panel using QQNT CSS variables (`--brand_standard`, `--fill_light_primary`, `--border_secondary`, `--text_primary`, `--text_secondary`, `--bg_bottom_light`) |

> **Note on Manifest vNext Capabilities:** In Y7NT Manifest vNext (`MANIFEST_VNEXT_JSON_SCHEMA`, `additionalProperties: false`), host capabilities are declared in `permissions` (and peer dependencies in `services`) rather than a separate `capabilities` key.

## Safe Mode Behavior

This example is designed to run cleanly under the default `securityProfile: "safe"`:

- Never touches `ctx.native` (`wrapper.node`).
- Never mounts routes on `ctx.router`.
- Uses targeted IPC observation (`IPC_DOWN_2`) rather than wildcard `"*"` interception.
- Uses no polling `setInterval` timers.

## Testing

```bash
node --test examples/examples.test.mjs
```

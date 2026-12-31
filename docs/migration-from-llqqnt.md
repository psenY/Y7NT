# Migrating from LiteLoaderQQNT

Y7NT provides two paths for existing LiteLoaderQQNT plugins:

1. **Drop-in compatibility (quickest):** Run existing `manifest_version: 4` plugins through `@y7nt/compat-liteloader-v4`.
2. **Native migration (recommended for long-term plugins):** Port to Manifest vNext (`manifestVersion: 2`) and `@y7nt/sdk`.

## What Changes Under the Hood (and Why)

| Legacy LLQQNT Pattern | Problem on QQNT 9.9.33+ / Electron 40+ | Y7NT Solution |
| --- | --- | --- |
| `session.setPreloads()` monkey-patch | Electron 40 `setPreloads()` wipes `type: "frame"` preload scripts, causing re-registration storms across popups | `UnifiedPreloadRegistry` built on `registerPreloadScript` / `getPreloadScripts` |
| Synchronous `XMLHttpRequest` / `ipcRenderer.sendSync` in preload | Stalls main/renderer threads and fails inside sandboxed preloads | Deeply frozen `globalThis.LiteLoader` snapshot with purely async `ipcRenderer.invoke` |
| External `qwqnt-ipc-interceptor` plugin (copyleft `GPL-3.0` / `AGPL-3.0-only`) | Global `isProxySession` flag bleeds state across windows; dangling listeners leak memory | Clean-room MIT `ipc_interceptor` service wired to `IpcBus` with per-window state and optional `timeoutMs` TTL |
| Ad-hoc `local:///` URL decoding | Breaks on Windows spaces, `#`, `%`, Unicode; vulnerable to `..` traversal | `url.pathToFileURL` / `fileURLToPath` + strict root-containment guard |
| `dirent.path` in directory scans | Triggers Node 24 `DEP0178` deprecation warnings | Uses explicit directory path joins |
| Raw `fs.*Sync` / uncleaned window refs | Causes multi-second tray popup stalls over long uptime | Lifecycle-bound `ctx.effect` teardown & non-retaining window tracker |

## Running Existing `manifest_version: 4` Plugins

`@y7nt/compat-liteloader-v4` discovers plugins automatically, validates `manifest_version: 4`, sorts topological `dependencies`, and registers the virtual `ipc_interceptor` service on `ctx.services`:

```ts
import { createLiteLoaderCompatAdapter } from "@y7nt/compat-liteloader-v4";

const adapter = createLiteLoaderCompatAdapter({
  ctx,
  paths: {
    root: profileRoot,
    profile: profileRoot,
    data: path.join(profileRoot, "data"),
    plugins: path.join(profileRoot, "plugins"),
  },
  versions: {
    qqnt: "9.9.33-51728",
    electron: process.versions.electron,
  },
});
```

### Supported `manifest_version: 4` Fields

- `slug`, `name`, `version`, `type` (`extension` | `theme` | `framework`)
- `platform` (`win32` | `windows` | `linux` | `darwin` | `macos`)
- `dependencies` (automatically resolved; `ipc_interceptor` is provided virtually by the host)
- `injects.{main, preload, renderer}`
- `description`, `authors`, `repository`, `icon`, `thumb`

### Lifecycle Hook Mapping

| LLQQNT Hook | Y7NT Compat Hook |
| --- | --- |
| `onBrowserWindowCreated(win)` | `adapter.onBrowserWindowCreated(trackedWin)` |
| `onSettingWindowCreated(win)` | `adapter.onSettingWindowCreated(trackedWin)` |
| `onLogin(uid)` | `adapter.onLogin(identityOrUid)` |
| `LiteLoader.api.config.get/set` | Async `ipcRenderer.invoke("y7nt:ll:config:get/set", ...)` |
| `local:///` custom protocol | `adapter.handleLocalRequest(req)` / `adapter.resolveLocalUrl(url)` |

### Important Note for Plugin Authors Using `ipc_interceptor`

If your legacy plugin waits for a reply via `interceptIpcSend` or `interceptIpcReceive`, pass a `timeoutMs` option (or rely on the host's `defaultTimeoutMs`) so listeners automatically expire if the peer never responds. Always invoke the returned disposer function on teardown.

## Porting to Manifest vNext (`manifestVersion: 2`)

| LLQQNT v4 | Y7NT Manifest vNext |
| --- | --- |
| `manifest_version: 4` | `manifestVersion: 2` |
| `slug` | `id` (lowercase kebab-case / reverse-domain) |
| `injects` | `entry` |
| `platform` | `platforms` (`win32` \| `linux` \| `darwin`) |
| `dependencies` | `services.required` / `services.optional` |
| Manual settings HTML injection | `configSchema` + `ctx.electron.registerSettingsPage()` |
| Global `data/<slug>` | `ctx.paths.dataDir` or per-account `ctx.isolate(uin, uid)` |

Use `convertManifestV4ToVNext(manifest)` from `@y7nt/compat-liteloader-v4` to bootstrap your new `manifest.json`.

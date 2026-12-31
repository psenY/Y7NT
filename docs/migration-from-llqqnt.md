# Migrating from LiteLoaderQQNT

Y7NT provides two paths for existing LiteLoaderQQNT plugins:

1. **Drop-in compatibility (quickest):** Run existing `manifest_version: 4` plugins through `@y7nt/compat-liteloader-v4`.
2. **Native migration (recommended for long-term plugins):** Port to Manifest vNext (`manifestVersion: 2`) and `@y7nt/sdk`.

## What Changes Under the Hood (and Why)

| Legacy LLQQNT Pattern | Problem on QQNT 9.9.33+ / Electron 40+ | Y7NT Solution |
| --- | --- | --- |
| `session.setPreloads()` monkey-patch | Electron 40 `setPreloads()` wipes `type: "frame"` preload scripts, causing re-registration storms across popups | `UnifiedPreloadRegistry` built on `registerPreloadScript` / `getPreloadScripts` |
| Synchronous `XMLHttpRequest` / `ipcRenderer.sendSync` in preload | Stalls main/renderer threads and fails inside sandboxed preloads | Deeply frozen `globalThis.LiteLoader` snapshot with purely async `ipcRenderer.invoke` |
| External `qwqnt-ipc-interceptor` plugin (copyleft `GPL-3.0` / `AGPL-3.0-only`) | Global `isProxySession` flag bleeds state across windows; dangling listeners leak memory | Clean-room MIT `ipc_interceptor` service wired to zero-wildcard `compat-ipc` with per-window state and optional `timeoutMs` TTL |
| Ad-hoc `local:///` URL decoding | Breaks on Windows spaces, `#`, `%`, Unicode; vulnerable to `..` traversal or symlinked parents | `resolveRealPathWithAncestors()` containment + `Range` (`206`/`416`), `HEAD`, `.otf`/`.eot`/`.opus`/`.aac`/`.mkv`/`.mov`/`.wasm` MIME, `corsEnabled: true` |
| Duplicate plugin slugs / unsorted directory scans | Non-deterministic load order when two folders share a `slug` (e.g. `euphony`) | Sorted `readdirSync` + `compareSemver()` (prefers higher semver) + `duplicates` / `cycles` / `missingDependencies` / `disabledDependencies` warnings |
| Unvalidated plugin slugs / naive zip extraction | Path traversal (`..`, `/`, `\`), Zip-Slip, symlink escapes | `isSafePluginSlug()` + sibling-dir atomic staged install + `5,000` entries / `256 MB` caps + fail-closed `python3 zipfile` / 9-col `unzip -Z -l` fallbacks |
| `dirent.path` in directory scans | Triggers Node 24 `DEP0178` deprecation warnings | Explicit directory path joins |
| Raw `fs.*Sync` / uncleaned window refs | Causes multi-second tray popup stalls over long uptime | Lifecycle-bound `ctx.effect` teardown, async cached configs, & non-retaining window tracker |

## Managing Migrated Plugins via CLI

Y7NT ships built-in CLI commands for migrating, inspecting, and managing LiteLoaderQQNT profiles safely (all read-only commands redact tokens):

```bash
# 1. Non-destructive migration (never modifies or deletes --from)
y7nt migrate --from <old-llqqnt-dir> --to <y7nt-profile-dir> [--skip-redirect-pic] [--dry-run]

# 2. Live diagnostics against a specific profile (resolves configs/ & logs/, data/ fallback)
y7nt doctor --profile <y7nt-profile-dir> [--qq-dir <dir>] [--json]

# 3. Unified status snapshot (QQNT, launcher link, securityProfile, daemon/instances, router, plugin counts)
y7nt status [--qq-dir <dir>] [--profile <y7nt-profile-dir>] [--json]

# 4. Inspect or update configs/y7nt-config.json (strict validation, warns on enabling bot)
y7nt config list|get|set|reset [--profile <y7nt-profile-dir>] [--json]

# 5. Inspect redacted tail of logs/y7nt-boot.log (strips Bearer/token/authorization patterns)
y7nt logs [--profile <y7nt-profile-dir>] [--lines N] [--level INFO|WARN|ERROR] [--json]

# 6. Plugin lifecycle management, permissions, official store & read-only audit
y7nt plugin list [--profile <dir>] [--json]
y7nt plugin audit [--profile <dir>] [--json]
y7nt plugin permissions <id> [--profile <dir>] [--json]
y7nt plugin grant <id> [--all | --perm <p>] [--profile <dir>] [--json]
y7nt plugin revoke <id> [--all | --perm <p>] [--profile <dir>] [--json]
y7nt plugin enable <slug> [--profile <dir>] [--json]
y7nt plugin disable <slug> [--profile <dir>] [--json]
y7nt plugin install <path.zip|manifest.json|dir|official/<id>> [--mirror <url>] [--registry <url>] [--profile <dir>] [--json]
y7nt plugin remove <slug> [--profile <dir>] [--delete-data] [--immediate] [--json]
```

> `y7nt plugin remove` queues deletion in `data/LiteLoader/config.json` (`deleting_plugins`) by default; pass `--immediate` to remove right away and `--delete-data` to clear plugin data and cache.

## Managing Plugins in the 3-Tab Settings UI

Open **Y7NT → 插件管理** or **Y7NT → 插件商店** in QQNT Settings:

- **`插件商店` (official + community store):** Browse both the official `psenY/Y7NT-Plugins` catalog and the LiteLoaderQQNT v4 community list, configure an optional HTTPS mirror prefix, trigger update checks, and install official plugins with SHA-256 verification.
- **`replaces` conflict UX:** When a Manifest vNext plugin declares `replaces: ["legacy-slug"]` and that legacy plugin is installed, Y7NT flags the conflict and offers **one-click disablement** directly from the UI (or blocks market installation until confirmed).
- **3-tier permission approval:** Approve or revoke `elevated` / `kernel` permissions directly via modal dialogs (`pending-approval` / `pending-reapproval` badges appear whenever new sensitive permissions are requested).
- **Declarative `configSchema` forms:** vNext plugins declaring `configSchema` render native Settings controls automatically without custom HTML injection.
- **Drag-and-drop install:** Drop a `.zip` archive or `manifest.json` directly onto the plugin list dropzone (`.y7nt-dropzone`) to install via `installPluginFromFile()` with atomic staging and rollback.
- **Keyboard navigation:** Press `/` (outside text inputs) to focus plugin search; press `Esc` to close an open confirmation modal or clear the search box.
- **Accessible modals:** `SettingModal` sets `role="dialog"`, `aria-modal="true"`, closes on `Escape`, and restores previous focus.
- **Rich plugin cards:** Displays `thumb` (with `thumbnail` alias fallback), `authors`, allowlisted `http(s):` `repository` links, `dependencies` chips, permission tier badges, and pre-throttle slow-call warnings (`慢调用 N/5` before hitting the 5-call circuit breaker).
- **Sanitized diagnostics:** In **Y7NT 信息**, click **`复制诊断信息`** to copy a sanitized JSON snapshot (versions, `securityProfile`, bundle metrics, event-loop lag, plugin list — tokens and account IDs stripped).

## Running Existing `manifest_version: 4` Plugins Programmatically

`@y7nt/compat-liteloader-v4` discovers plugins automatically, validates `manifest_version: 4`, resolves duplicate slugs by semver, sorts topological `dependencies`, and registers the virtual `ipc_interceptor` service on `ctx.services`:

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

- `slug` (validated by `isSafePluginSlug`), `name`, `version`, `type` (`extension` | `theme` | `framework`)
- `platform` (`win32` | `windows` | `linux` | `darwin` | `macos`)
- `dependencies` (topologically sorted; `ipc_interceptor` is provided virtually by the host; emits warnings for `cycles`, `missingDependencies`, and `disabledDependencies`)
- `injects.{main, preload, renderer}`
- `description`, `authors`, `repository`, `icon`, `thumb` (and non-standard `thumbnail` alias)

### Lifecycle Hook Mapping

| LLQQNT Hook | Y7NT Compat Hook |
| --- | --- |
| `onBrowserWindowCreated(win)` | `adapter.onBrowserWindowCreated(trackedWin)` |
| `onSettingWindowCreated(win)` | `adapter.onSettingWindowCreated(trackedWin)` |
| `onLogin(uid)` | `adapter.onLogin(identityOrUid)` |
| `LiteLoader.api.config.get/set` | Async `ipcRenderer.invoke("y7nt:ll:config:get/set", ...)` |
| `LiteLoader.api.openExternal(url)` | `safeOpenExternal()` (`http:`, `https:`, `mailto:` allowlist) |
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

Use `convertManifestV4ToVNext(manifest)` from `@y7nt/compat-liteloader-v4` to bootstrap your new `manifest.json`, or scaffold a fresh plugin with `y7nt init`.

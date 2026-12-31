# Security Profiles & Performance Architecture (Y7NT v0.10.0)

Y7NT enforces a strict default **`safe` security profile** backed by a **3-tier Permission Manager** (`safe` / `elevated` / `kernel` + upgrade re-approval & selective kernel activation), SHA-256-verified official plugin market (`@y7nt/plugin-market`), a zero-wildcard O(1) IPC fast path with `IpcPacketPredicate`, lazy virtualized **3-tab Settings UI** loading (`settings-ui-compact.ts`), dynamic window throttling, bounded memory structures, and live per-plugin performance monitoring.

---

## 1. Honest Risk Statement (No Fake Guarantees)

No third-party loader, theme engine, or client modification can honestly promise **"100% zero ban risk"** on proprietary desktop software. Account enforcement policies are opaque and controlled solely by the vendor.

What Y7NT *can* guarantee is **minimizing its technical surface area** and being transparent about what is and is not touched in each mode.

### Read-Only Forensic Scan Summary (`QQNT 9.9.33-51728`)

A read-only static string scan of the local `QQNT 9.9.33-51728` installation showed:

| Pattern | Hits | Notes |
| --- | ---: | --- |
| `LiteLoader` | **0** | Not referenced in scanned binaries |
| `IpcInterceptor` | **0** | Not referenced in scanned binaries |
| `NapCat` | **0** | Not referenced in scanned binaries |
| `Chronocat` | **0** | Not referenced in scanned binaries |
| `QWQNT` | **0** | Not referenced in scanned binaries |
| `getPreloadScripts` | **0** | Not referenced in scanned binaries |
| `o3` (`major.node`) | **953** | Present in native security/telemetry module |
| `o3` (`QQNT.dll`) | **751** | Present in core native module |

> **Takeaway:** While no loader-name string blocklist was observed in that specific version's static scan, native telemetry modules (`o3`) remain active inside QQNT. Modifying `wrapper.node`, opening local control ports, or performing automated protocol actions always carries higher behavioral/heuristic risk than passive UI customization.

---

## 2. `safe` vs `bot` Security Profile Comparison

| Capability | `safe` (GUI Default) | `bot` (Explicit Opt-In / Headless) |
| --- | --- | --- |
| `process.dlopen` / `wrapper.node` hook | **Disabled (0 touch)** | Enabled (Shadow-Target Proxy) |
| Local HTTP/SSE/WS Bearer Router (`127.0.0.1`) | **Disabled (0 TCP ports)** | Enabled (random or configured port, SHA-256 `timingSafeEqual`, `413` streaming limit) |
| `@y7nt/bot-milky` protocol plugin | **Not mounted** | Mounted when `enableMilky !== false` |
| `@y7nt/daemon` split-process bridge | **Skipped** | Enabled when `Y7NT_DAEMON=1` |
| Permanent wildcard `"*"` `onSessionInitComplete` IPC observer | **Skipped** | Active (captures UID/UIN for Bot login; detached on first `emitLogin`) |
| Electron 40 preload & scheme arbitration | Active (`local://`, `y7nt://`, `corsEnabled: true`) | Active (`local://`, `y7nt://`, `corsEnabled: true`) |
| LLQQNT v4 UI/theme plugins & Settings panel | Active (lazy on demand) | Active (lazy on demand) |
| Zero-wildcard IPC fast path + `IpcPacketPredicate` | Active (`auditPassThrough: false`) | Active (`auditPassThrough: false`) |
| Event-loop & per-plugin perf profiler | Active (auto-throttle enabled) | Active (auto-throttle enabled) |

### Resolution Order for `securityProfile`

1. Explicit `options.securityProfile` (`"safe"` or `"bot"`)
2. Environment variable `Y7NT_SECURITY_PROFILE` (`"safe"` or `"bot"`)
3. Explicit bot intent flags (`mode === "headless"`, `enableMilky: true`, `dlopenTarget !== undefined`, `Y7NT_ENABLE_NATIVE=1`, `Y7NT_ENABLE_MILKY=1`, or `Y7NT_DAEMON=1`) → `"bot"`
4. Saved `<profile>/configs/y7nt-config.json` `securityProfile`
5. Default: **`"safe"`**

Persistent user configuration lives at `<profile>/configs/y7nt-config.json`:

```json
{
  "securityProfile": "safe",
  "perfBoost": true,
  "autoThrottleSlowPlugins": true,
  "rendererCssBoost": false
}
```

All four options can be toggled live from the **性能与安全策略** card in Y7NT Settings or via **`y7nt config list|get|set|reset --profile <dir>`** (which validates keys/types, writes atomically, and prints an explicit warning when enabling `securityProfile: "bot"`). Changes to `securityProfile` or `perfBoost` take effect after restarting QQ.

---

## 3. Performance Engineering & Measured Benchmarks

All benchmarks below were measured on the `v0.10.0` test suite (`packages/core/test/perf-benchmark.test.mjs`, `packages/core/test/settings-ui.test.mjs`, `packages/core/test/launcher.test.mjs`, `scripts/bundle-size-summary.mjs`):

### IPC Hot Path & Zero-Wildcard Predicate

| Benchmark | Measured Result | Budget / Notes |
| --- | ---: | --- |
| Unmatched fast path (`10,000` `wc.send`, `auditPassThrough: false`) | **`1.17 ms`** (`0.12 µs/packet`) | Budget `< 50 ms`, 0 audit allocations |
| 50-plugin / 100-`cmdName` stress (`10,000` mixed packets, 1,000 hits) | **`5.78 ms`** (`0.58 µs/packet`) | Budget `< 150 ms`, down from `11.70 ms` in v0.6.0, 0 dropped/corrupted |
| Empty preload template (`buildPreloadBundleCode({ entries: [] })`) | **`2,241 B` raw / `844 B` gz** | Baseline measured by `scripts/bundle-size-summary.mjs` |
| Compacted 3-tab Settings UI (`settings-ui-compact.ts`) | **`107,797 B` raw / `29,128 B` gz** | 3-tab (`Y7NT 信息` / `插件管理` / `插件商店` + permission modals + `configSchema` UI); `cold 32.85 ms`, `cached 0.0010 ms` |

Key IPC optimizations:
- **Zero-wildcard `compat-ipc`:** attaches targeted per-channel listeners when `anyList` and `cmdMap` are empty (zero `"*"` observer on `ipcBus`; auto-promotes/downgrades as listeners change).
- **Zero-allocation `IpcPacketPredicate`:** evaluated *before* `AsyncLocalStorage.run`, `new Set()`, `Date.now()`, `slice()`, and `Object.freeze()` across `wc.send`, `wc.emit`, and `session.emit`.
- **Single-listener fast path:** `session.emit` skips `getEmitterListeners()` array allocation for single-function listeners; `compat-ipc` drops `[...entries]` map clones in `cleanupWindow`/`dispose`; `extractCmdName()` starts fallback scan at `startIndex + 2`.
- **Circular audit ring buffer:** O(1) ring indexing; `ipc-bus.dispose()` releases `auditRing = []`.

### Preload Bundle, Lazy Settings UI & Window Throttling

- **Lazy `y7nt://internal/settings-ui.js`:** Served via `lazyVirtualAssets` async `readFile` only when a settings route opens, dropping the permanent ~114 KB `virtualAssets` heap pin.
- **Zero-dependency ES2020 tokenizer compaction (`settings-ui-compact.ts`):** Memoized O(n) tokenizer strips comments, blank lines, and redundant whitespace while preserving regex/template/ASI safety (**`107,797 B` raw / `29,128 B` gz** for the 3-tab UI with Store, permission modals, `replaces` conflict UX, and `configSchema` rendering; `cold 32.85 ms`, `cached 0.0010 ms`).
- **Skip-write & slimming optimizations:** Default/empty field omission (`_D.plugins`, `_PP`), tuple-derived `_RU`, prefix codec for non-`__rendererEntries` fields, template compaction, byte-equals skip-write for `y7nt-preload-bundle.js`, and SHA-256 skip-write (`skippedWrite`) in `preload-bundler.ts`.
- **Expanded lightweight window guards:** `location.search`, `document.title`, `devtools://`, `image-viewer`, and `media-viewer` skip heavy injection; initial batch is deferred while `document.visibilityState === "hidden"` (`visibilitychange` fallback + `pagehide` cleanup); settled renderer promise chains are cleared.
- **Real `setBackgroundThrottling` role evaluation:** Evaluates `setBackgroundThrottling(role !== "main" && role !== "chat")` dynamically on `dom-ready`/`did-navigate` (and on creation only when URL/title is non-empty), self-detaching navigation listeners once notified.
- **Non-clipping `rendererCssBoost`:** Optional minimal CSS boost uses non-clipping `contain: style;` (replacing earlier `contain: layout style;` that could clip popovers/dropdowns).

### Bounded Memory, Async I/O & Live Profiler

- **`BootLogger` rotation (`runtime-state.ts`):** Buffered async `fs.promises.appendFile` capped at **`2,000` lines** (`MAX_BOOT_LOG_BUFFER = 2000`) with **`2 MB` log rotation** (`.1`, `MAX_BOOT_LOG_BYTES = 2 * 1024 * 1024`) and sync flush on `beforeExit`/`exit`/`dispose()`.
- **Async atomic config & isolate persistence:** `plugin-manager.ts` and `isolate.ts` use `randomUUID()` temp nonces with async atomic writes; `isolate.ts` adds a `writeGeneration` guard so flushes never clobber concurrent dirty flags.
- **Windowed `HDRHistogram` (`perf-profiler.ts`):** Zero-dependency `perf_hooks.monitorEventLoopDelay({ resolution: 20 })` rotates histograms on a rolling `windowMs` (default `60,000 ms`) while preserving `bootMax` and exposing `resetWindow()`. Skips `now()` on unthrottled fast paths.
- **Auto-throttling circuit breaker:** When `autoThrottleSlowPlugins` is enabled, **5 consecutive slow calls (`> 25 ms`)** temporarily throttle the offending plugin with automatic recovery after **30 s**. Plugin cards surface pre-throttle warnings (`慢调用 N/5`).
- **Bounded `LogStore` & `PluginWatchdog`:** O(1) ring-buffered logs and latency samples; `PluginWatchdog` caps tracked `states` at `maxPlugins = 256`.
- **Protocol asset serving:** Bounded LRU realpath cache (`maxEntries = 512`, `ttlMs = 30_000 ms`), async `fs/promises` reads, `Range` (`206`/`416`) & `HEAD` support, and `Readable.toWeb` streaming for files `> 256 KB`.

---

## 4. Safe Local Speedup Tips for QQNT

These tips touch **zero QQ protocols** and keep risk minimal:

1. **Keep `securityProfile: "safe"` for desktop GUI use.** Run Bot workloads in a separate headless profile or explicit `bot` profile.
2. **Keep `perfBoost: true`.** Lightweight/hidden windows defer or skip heavy injection, renderer plugins load in micro-batches, and secondary windows enable Chromium `setBackgroundThrottling(true)`.
3. **Keep `autoThrottleSlowPlugins: true`.** Prevents misbehaving third-party UI plugins from stalling QQ's main thread.
4. **Optional `rendererCssBoost` (default `false`).** Applies non-clipping `contain: style;` on `main`/`chat` windows only. Disable immediately if any theme layout shifts.
5. **Run `y7nt doctor`, `y7nt status`, `y7nt logs`, and `y7nt plugin audit`:** Inspects real `<profile>/configs/` & `<profile>/logs/` paths (`data/` fallback), active `securityProfile`, runtime snapshot freshness/stale PID, daemon status, redacted boot logs, plugin compat/perf risks, and redacted router reachability.

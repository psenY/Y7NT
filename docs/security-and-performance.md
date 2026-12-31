# Security Profiles & Performance Architecture (Y7NT v0.6.0)

Y7NT v0.6.0 introduces a strict default **`safe` security profile**, a zero-allocation IPC fast path, lazy virtualized Settings UI loading, and live per-plugin performance monitoring.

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
| Local HTTP/WS Bearer Router (`127.0.0.1`) | **Disabled (0 TCP ports)** | Enabled (random or configured port) |
| `@y7nt/bot-milky` protocol plugin | **Not mounted** | Mounted when `enableMilky !== false` |
| `@y7nt/daemon` split-process bridge | **Skipped** | Enabled when `Y7NT_DAEMON=1` |
| Permanent wildcard `"*"` `onSessionInitComplete` IPC observer | **Skipped** | Active (captures UID/UIN for Bot login) |
| Electron 40 preload & scheme arbitration | Active (`local://`, `y7nt://`) | Active (`local://`, `y7nt://`) |
| LLQQNT v4 UI/theme plugins & Settings panel | Active (lazy on demand) | Active (lazy on demand) |
| Zero-allocation unmatched IPC fast path | Active (`auditPassThrough: false`) | Active (`auditPassThrough: false`) |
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

All four options can be toggled live from the **性能与安全策略** card in Y7NT Settings. Changes to `securityProfile` or `perfBoost` take effect after restarting QQ.

---

## 3. Performance Engineering & Measured Benchmarks

All benchmarks below were measured on the clean-room v0.6.0 test suite (`packages/core/test/perf-benchmark.test.mjs` and `packages/core/test/settings-ui.test.mjs`):

### IPC Hot Path & Ring Buffer

- **Unmatched fast path (`10,000` `wc.send`, `auditPassThrough: false`):** **`0.74 ms`** (**`0.07 µs/packet`**), 0 audit allocations (budget `< 50 ms`).
- **50-plugin / 100-`cmdName` stress (`10,000` mixed packets, 1,000 hits, 1 shared transform hook):** **`11.70 ms`** (**`1.17 µs/packet`**), 0 dropped/corrupted, 0 active hooks after unregister (budget `< 150 ms`).
- **Circular audit ring buffer:** replaced `Array.prototype.splice` with O(1) ring indexing.
- **Lazy shared IPC hooks:** `compat-ipc` attaches at most 1 shared transform + 1 shared shallow observe hook per direction (`down`/`up`), auto-detached when listener count hits 0.

### Preload Bundle & Lazy Settings UI

- **Lazy preload bundle (`settingsUiUrl: "y7nt://internal/settings-ui.js"`):** **`12,794 B` (~12.5 KB)** — **87.3% smaller** than the legacy inline bundle (**`101,007 B` / ~98.6 KB**).
- **On-demand virtual Settings UI (`y7nt://internal/settings-ui.js`):** **`84,239 B` (~82.3 KB)** served from memory (zero extra disk reads) only when a settings route (`#/setting` or `/setting/settings/*`) is opened.
- **Zero sync I/O on hot paths:**
  - `y7nt-boot.log` uses buffered async `fs.promises.appendFile` (~50 ms batched `.unref()` timer) with sync flush on `beforeExit`/`exit`/`dispose()`.
  - `LiteLoader.api.config.get/set` uses an in-memory cache with debounced async atomic writes + sync flush on exit/cleanup.
- **Protocol asset serving (`scheme-registry.ts` & `local-protocol.ts`):** bounded LRU realpath cache (`maxEntries = 512`, `ttlMs = 30_000 ms`), async `fs/promises` reads, and `Readable.toWeb` streaming for files `> 256 KB`.
- **Per-plugin profiler & circuit breaker (`perf-profiler.ts`):** zero-dependency `perf_hooks.monitorEventLoopDelay({ resolution: 20 })` tracks Event-Loop Lag (`p50`/`p95`/`max`) and per-plugin timing. When `autoThrottleSlowPlugins` is enabled, **5 consecutive slow calls (`> 25 ms`)** temporarily throttle that plugin with automatic recovery after **30 s**.

---

## 4. Safe Local Speedup Tips for QQNT

These tips touch **zero QQ protocols** and keep risk minimal:

1. **Keep `securityProfile: "safe"` for desktop GUI use.** Run Bot workloads in a separate headless profile or explicit `bot` profile.
2. **Keep `perfBoost: true`.** Transient windows (`tray`, `popup`, `tooltip`, `notification`, `splash`, `blank`) skip heavy script injection, renderer plugins load in micro-batches of 4 per idle slice, and secondary windows enable Chromium `setBackgroundThrottling(true)`.
3. **Keep `autoThrottleSlowPlugins: true`.** Prevents misbehaving third-party UI plugins from stalling QQ's main thread.
4. **Optional `rendererCssBoost` (default `false`).** When enabled, injects a minimal `contain: layout style` rule on `.vue-component` nodes in `main`/`chat` windows only. Disable immediately if any theme layout shifts.
5. **Run `y7nt doctor` regularly.** Verifies your active `securityProfile`, lazy preload bundle size, launcher backup state, and warns when `securityProfile: "bot"` is active on a GUI profile.

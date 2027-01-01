import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  AppLauncherBootstrapAdapter,
  compareVersionsConfig,
  parseVersionsConfig,
  readVersionsConfig,
  resolveProfile,
  shouldActivateHost,
  writeAppAsarShimAtomic,
} from "../dist/boot/index.mjs";

describe("boot/process-guard", () => {
  it("activates for primary QQ.exe browser process in gui mode", () => {
    const res = shouldActivateHost({
      execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
      argv: ["C:\\Program Files\\Tencent\\QQNT\\QQ.exe"],
      processType: "browser",
      env: {},
    });
    assert.equal(res.activate, true);
    assert.equal(res.mode, "gui");
    assert.equal(res.executableName, "qq.exe");
  });

  it("rejects QQEX.exe auxiliary executable", () => {
    const res = shouldActivateHost({
      execPath: "C:\\Program Files\\Tencent\\QQNT\\QQEX.exe",
      argv: ["C:\\Program Files\\Tencent\\QQNT\\QQEX.exe"],
      processType: "browser",
      env: {},
    });
    assert.equal(res.activate, false);
    assert.match(res.reason, /qqex\.exe/i);
  });

  it("rejects --loadapp=exAppDoc even when executable is QQ.exe", () => {
    const res = shouldActivateHost({
      execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
      argv: [
        "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
        "--loadapp=exAppDoc",
      ],
      processType: "browser",
      env: {},
    });
    assert.equal(res.activate, false);
    assert.match(res.reason, /exAppDoc/i);
  });

  it("rejects renderer process via processType or --type=renderer", () => {
    const byType = shouldActivateHost({
      execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
      argv: ["QQ.exe"],
      processType: "renderer",
      env: {},
    });
    assert.equal(byType.activate, false);

    const byArg = shouldActivateHost({
      execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
      argv: ["QQ.exe", "--type=renderer"],
      processType: "browser",
      env: {},
    });
    assert.equal(byArg.activate, false);
    assert.match(byArg.reason, /--type=renderer/);
  });

  it("resolves headless mode via Y7NT_MODE or --y7nt-headless", () => {
    const viaEnv = shouldActivateHost({
      execPath: "/opt/QQ/qq",
      argv: ["/opt/QQ/qq"],
      processType: "browser",
      env: { Y7NT_MODE: "headless" },
    });
    assert.equal(viaEnv.activate, true);
    assert.equal(viaEnv.mode, "headless");

    const viaFlag = shouldActivateHost({
      execPath: "/opt/QQ/qq",
      argv: ["/opt/QQ/qq", "--y7nt-headless"],
      processType: "browser",
      env: { Y7NT_MODE: "gui" },
    });
    assert.equal(viaFlag.activate, true);
    assert.equal(viaFlag.mode, "headless");

    const viaFlagTrue = shouldActivateHost({
      execPath: "/opt/QQ/qq",
      argv: ["/opt/QQ/qq", "--y7nt-headless=true"],
      processType: "browser",
      env: { Y7NT_MODE: "gui" },
    });
    assert.equal(viaFlagTrue.mode, "headless");

    const viaFlagFalse = shouldActivateHost({
      execPath: "/opt/QQ/qq",
      argv: ["/opt/QQ/qq", "--y7nt-headless=false"],
      processType: "browser",
      env: { Y7NT_MODE: "headless" },
    });
    assert.equal(viaFlagFalse.mode, "gui");
  });

  it("handles mixed-case qqex.exe, whitespace, POSIX qqex, and --loadapp edge args", () => {
    for (const execPath of [
      "C:\\Program Files\\Tencent\\QQNT\\QqEx.ExE",
      "C:\\Program Files\\Tencent\\QQNT\\QQEX.exe   ",
      "/opt/QQ/qqex",
    ]) {
      const res = shouldActivateHost({
        execPath,
        argv: [execPath],
        processType: "browser",
        env: {},
      });
      assert.equal(res.activate, false, `expected skip for ${execPath}`);
    }

    for (const argv of [
      ["QQ.exe", '--loadapp="exAppDoc"'],
      ["QQ.exe", "--loadapp='exAppMini'"],
      ["QQ.exe", "  --loadapp=EXAPPDEBUG"],
      ["QQ.exe", "--loadapp", "exAppDoc"],
      ["QQ.exe", "--TYPE=RENDERER"],
    ]) {
      const res = shouldActivateHost({
        execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
        argv,
        processType: "browser",
        env: {},
      });
      assert.equal(res.activate, false, `expected skip for ${JSON.stringify(argv)}`);
    }

    const nonExApp = shouldActivateHost({
      execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
      argv: ["QQ.exe", "--loadapp=main"],
      processType: "browser",
      env: {},
    });
    assert.equal(nonExApp.activate, true);
  });
});

describe("boot/profile", () => {
  it("prefers Y7NT_PROFILE over LITELOADERQQNT_PROFILE", () => {
    const y7ntDir = join(tmpdir(), "custom-y7nt-profile");
    const llDir = join(tmpdir(), "legacy-ll-profile");
    const profile = resolveProfile({
      env: {
        Y7NT_PROFILE: y7ntDir,
        LITELOADERQQNT_PROFILE: llDir,
      },
    });
    assert.equal(profile.source, "Y7NT_PROFILE");
    assert.equal(profile.root, resolve(y7ntDir));
    assert.equal(profile.plugins, join(resolve(y7ntDir), "plugins"));
    assert.equal(profile.data, join(resolve(y7ntDir), "data"));
    assert.equal(profile.configs, join(resolve(y7ntDir), "configs"));
    assert.equal(profile.cache, join(resolve(y7ntDir), "cache"));
    assert.equal(profile.logs, join(resolve(y7ntDir), "logs"));
    assert.equal(profile.accounts, join(resolve(y7ntDir), "accounts"));
  });

  it("falls back to LITELOADERQQNT_PROFILE when Y7NT_PROFILE is unset", () => {
    const llDir = join(tmpdir(), "legacy-ll-fallback");
    const profile = resolveProfile({
      env: { LITELOADERQQNT_PROFILE: llDir },
    });
    assert.equal(profile.source, "LITELOADERQQNT_PROFILE");
    assert.equal(profile.root, resolve(llDir));
  });

  it("uses default root when neither env var is set", () => {
    const fallback = join(tmpdir(), "default-y7nt-root");
    const profile = resolveProfile({ env: {}, defaultRoot: fallback });
    assert.equal(profile.source, "default");
    assert.equal(profile.root, resolve(fallback));
  });

  it("ignores empty or whitespace-only override, env vars, and defaultRoot", () => {
    const fallback = join(tmpdir(), "ws-fallback-root");
    const fromDefault = resolveProfile({
      overrideRoot: "   ",
      env: { Y7NT_PROFILE: "  ", LITELOADERQQNT_PROFILE: "" },
      defaultRoot: fallback,
    });
    assert.equal(fromDefault.source, "default");
    assert.equal(fromDefault.root, resolve(fallback));

    const fromEmptyDefault = resolveProfile({
      overrideRoot: "",
      env: { Y7NT_PROFILE: "", LITELOADERQQNT_PROFILE: "   " },
      defaultRoot: "   ",
    });
    assert.equal(fromEmptyDefault.source, "default");
    assert.notEqual(fromEmptyDefault.root, resolve(""));
  });

  it("derives subpaths cleanly for symlinked profile roots", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "y7nt-prof-sym-"));
    try {
      const target = join(tempDir, "real-profile");
      const link = join(tempDir, "linked-profile");
      mkdirSync(target, { recursive: true });
      let linked = false;
      try {
        symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
        linked = true;
      } catch {
        // OS may disallow symlinks/junctions
      }
      if (!linked) return;
      const profile = resolveProfile({ overrideRoot: link });
      assert.equal(profile.source, "override");
      assert.equal(profile.root, resolve(link));
      assert.equal(profile.plugins, join(resolve(link), "plugins"));
      assert.equal(profile.configs, join(resolve(link), "configs"));
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("boot/bootstrap-adapter", () => {
  it("inspects app_launcher/index.js strictly read-only", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "y7nt-boot-test-"));
    try {
      const adapter = new AppLauncherBootstrapAdapter();
      const desc = adapter.describe();
      assert.equal(desc.readOnly, true);
      assert.equal(desc.modifiesBinaries, false);

      // Missing
      const missing = adapter.inspect({ versionAppDir: tempDir });
      assert.equal(missing.state, "missing");

      // Present but unconfigured
      const launcherDir = join(tempDir, "app_launcher");
      mkdirSync(launcherDir, { recursive: true });
      writeFileSync(
        join(launcherDir, "index.js"),
        'require("./launcher.node");\n',
        "utf8",
      );
      const unconfigured = adapter.inspect({ versionAppDir: tempDir });
      assert.equal(unconfigured.state, "present-unconfigured");

      // Configured (references Y7NT)
      writeFileSync(
        join(launcherDir, "index.js"),
        'require("@y7nt/core");\n',
        "utf8",
      );
      const active = adapter.inspect({ versionAppDir: tempDir });
      assert.equal(active.state, "active");
      assert.equal(active.mode, "app-launcher");

      // Stock package.json pointing to application.asar masks app_launcher/index.js
      writeFileSync(
        join(tempDir, "package.json"),
        JSON.stringify({
          name: "qq",
          version: "9.9.39-56224",
          main: "./application.asar/app_launcher/index.js",
        }),
        "utf8",
      );
      const masked = adapter.inspect({ versionAppDir: tempDir });
      assert.equal(masked.state, "present-unconfigured");
      assert.equal(masked.mode, "none");
      assert.match(masked.summary, /application\.asar/);

      // Signature-safe resources/app.asar takes precedence and reports active app-asar mode
      const nestedResources = join(tempDir, "stock-ver", "resources");
      const nestedApp = join(nestedResources, "app");
      mkdirSync(nestedApp, { recursive: true });
      writeFileSync(
        join(nestedApp, "package.json"),
        JSON.stringify({
          name: "qq",
          version: "9.9.39-56224",
          main: "./application.asar/app_launcher/index.js",
        }),
        "utf8",
      );
      writeAppAsarShimAtomic(nestedResources, {
        versionAppDir: nestedApp,
        entryPath: "C:\\y7nt\\launcher.cjs",
        profilePath: "C:\\y7nt\\profile",
      });
      const asarActive = adapter.inspect({ versionAppDir: nestedApp });
      assert.equal(asarActive.state, "active");
      assert.equal(asarActive.mode, "app-asar");
      assert.equal(asarActive.entryPath, join(nestedResources, "app.asar"));

      // Empty/whitespace versionAppDir falls back to appResourcesDir
      rmSync(join(tempDir, "package.json"), { force: true });
      const fallback = adapter.inspect({ versionAppDir: "   ", appResourcesDir: tempDir });
      assert.equal(fallback.state, "active");
      assert.equal(fallback.mode, "app-launcher");

      const empty = adapter.inspect({ versionAppDir: "  ", appResourcesDir: "" });
      assert.equal(empty.state, "unknown");
      assert.equal(empty.mode, "none");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("boot/updater-watch", () => {
  it("parses versions/config.json and reports staged/changed notices", () => {
    const prev = parseVersionsConfig(
      JSON.stringify({
        baseVersion: "9.9.10-00001",
        curVersion: "9.9.33-51728",
        prevVersion: "9.9.32-50000",
        onErrorVersions: [],
      }),
    );
    const next = parseVersionsConfig(
      JSON.stringify({
        baseVersion: "9.9.10-00001",
        curVersion: "9.9.34-52000",
        prevVersion: "9.9.33-51728",
        readyVersion: "9.9.35-53000",
        onErrorVersions: ["9.9.33-51728"],
      }),
    );

    const report = compareVersionsConfig(prev, next, 12345);
    assert.equal(report.changed, true);
    assert.equal(report.updateStaged, true);
    assert.equal(report.currentVersion, "9.9.34-52000");
    assert.equal(report.previousVersion, "9.9.33-51728");
    assert.equal(report.readyVersion, "9.9.35-53000");
    assert.ok(report.notices.some((n) => n.kind === "cur-version-changed"));
    assert.ok(report.notices.some((n) => n.kind === "update-staged"));
    assert.ok(report.notices.some((n) => n.kind === "error-version-added"));
  });

  it("reads versions/config.json from disk and ignores missing file", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "y7nt-upd-test-"));
    try {
      assert.equal(readVersionsConfig(join(tempDir, "missing.json")), undefined);
      const cfgPath = join(tempDir, "config.json");
      writeFileSync(
        cfgPath,
        JSON.stringify({
          curVersion: "9.9.33-51728",
          prevVersion: "9.9.32-50000",
          readyVersion: "9.9.34-52000",
        }),
        "utf8",
      );
      const snap = readVersionsConfig(cfgPath);
      assert.ok(snap);
      assert.equal(snap.curVersion, "9.9.33-51728");
      const initial = compareVersionsConfig(undefined, snap);
      assert.equal(initial.updateStaged, true);
      assert.equal(initial.changed, false);
      assert.equal(readVersionsConfig("   "), undefined);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("handles UTF-8 BOM, trimmed error versions, rollback without prevVersion swap, and malformed JSON", () => {
    const bomParsed = parseVersionsConfig(
      "\uFEFF" +
        JSON.stringify({
          baseVersion: "   ",
          curVersion: "9.9.34-52000",
          prevVersion: "9.9.33-51728",
          onErrorVersions: [" 9.9.32-50000 ", "", "   "],
        }),
    );
    assert.equal(bomParsed.baseVersion, undefined);
    assert.deepEqual(bomParsed.onErrorVersions, ["9.9.32-50000"]);

    // Rollback where current.prevVersion is omitted
    const rolledBackOmitted = compareVersionsConfig(bomParsed, {
      curVersion: "9.9.33-51728",
    });
    assert.equal(rolledBackOmitted.changed, true);
    assert.ok(rolledBackOmitted.notices.some((n) => n.kind === "rollback-detected"));

    // Rollback where current.prevVersion equals previous.curVersion
    const rolledBackSwapped = compareVersionsConfig(bomParsed, {
      curVersion: "9.9.33-51728",
      prevVersion: "9.9.34-52000",
    });
    assert.equal(rolledBackSwapped.changed, true);
    assert.ok(rolledBackSwapped.notices.some((n) => n.kind === "rollback-detected"));

    // Domain error wrap for malformed JSON
    assert.throws(() => parseVersionsConfig("{not-json"), /Invalid versions\/config\.json:/);
  });
});

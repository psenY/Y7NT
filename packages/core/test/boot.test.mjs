import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  AppLauncherBootstrapAdapter,
  compareVersionsConfig,
  parseVersionsConfig,
  readVersionsConfig,
  resolveProfile,
  shouldActivateHost,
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
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

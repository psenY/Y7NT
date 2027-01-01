import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const cliBundlePath = process.env.Y7NT_CLI_BUNDLE
  ? pathToFileURL(process.env.Y7NT_CLI_BUNDLE).href
  : new URL("../dist/index.mjs", import.meta.url).href;

const coreBootPath = process.env.Y7NT_CORE_BOOT_BUNDLE
  ? pathToFileURL(process.env.Y7NT_CORE_BOOT_BUNDLE).href
  : new URL("../../core/dist/boot/index.mjs", import.meta.url).href;

const {
  PERSIST_SHORTCUT_MANIFEST_NAME,
  PERSIST_SH_LAUNCHER_NAME,
  PERSIST_STATE_NAME,
  PERSIST_SYNC_SCRIPT_NAME,
  PERSIST_VBS_LAUNCHER_NAME,
  WINDOWS_RUN_KEY,
  WINDOWS_RUN_VALUE_NAME,
  buildSmartLaunchPlan,
  disablePersist,
  enablePersist,
  generateShLauncherSource,
  generateSyncScriptSource,
  generateVbsLauncherSource,
  getConfigValue,
  getPersistStatus,
  linkLauncher,
  runCli,
  runDoctor,
  runSetup,
  setConfigValue,
  unlinkLauncher,
} = await import(cliBundlePath);

const { inspectMiniAsar, packMiniAsar } = await import(coreBootPath);

function createStockQqInstall(
  baseDir,
  version = "9.9.39-56224",
  extra = {},
) {
  const qqDir = join(baseDir, "QQNT");
  const verDir = join(qqDir, "versions");
  const createVersion = (ver, stockPkgObj = {
    name: "qq-chat",
    version: ver,
    main: "./application.asar/app_launcher/index.js",
  }) => {
    const resDir = join(verDir, ver, "resources");
    const appDir = join(resDir, "app");
    mkdirSync(appDir, { recursive: true });
    const pkgBytes = JSON.stringify(stockPkgObj, null, 2) + "\n";
    const asarBytes = Buffer.from(`STOCK-APPLICATION-ASAR-${ver}`);
    writeFileSync(join(appDir, "package.json"), pkgBytes, "utf8");
    writeFileSync(join(appDir, "application.asar"), asarBytes);
    return {
      resDir,
      appDir,
      pkgPath: join(appDir, "package.json"),
      pkgBytes,
      asarPath: join(appDir, "application.asar"),
      asarBytes,
      shimPath: join(resDir, "app.asar"),
    };
  };

  const cur = createVersion(version);
  const cfg = {
    curVersion: version,
    prevVersion: extra.prevVersion ?? "9.9.33-51728",
    ...(extra.readyVersion ? { readyVersion: extra.readyVersion } : {}),
    ...(extra.onErrorVersions ? { onErrorVersions: extra.onErrorVersions } : {}),
  };
  mkdirSync(verDir, { recursive: true });
  writeFileSync(join(verDir, "config.json"), JSON.stringify(cfg, null, 2), "utf8");

  return { qqDir, verDir, cur, createVersion };
}

function createFakeShortcutAdapter(initialEntries) {
  const store = new Map();
  for (const [p, meta] of Object.entries(initialEntries)) {
    store.set(p, { path: p, exists: true, ...meta });
  }
  const ops = [];
  return {
    store,
    ops,
    inspect(shortcutPath) {
      const entry = store.get(shortcutPath);
      if (!entry) {
        return {
          path: shortcutPath,
          exists: false,
          writable: false,
          targetPath: "",
          arguments: "",
          workingDirectory: "",
          iconLocation: "",
        };
      }
      return { ...entry };
    },
    write(shortcutPath, spec) {
      ops.push({ op: "write", path: shortcutPath, spec: { ...spec } });
      store.set(shortcutPath, {
        path: shortcutPath,
        exists: true,
        writable: true,
        ...spec,
      });
    },
    remove(shortcutPath) {
      ops.push({ op: "remove", path: shortcutPath });
      store.delete(shortcutPath);
    },
  };
}

describe("cli/stock-9.9.39 app-asar linking", () => {
  it("auto-selects app-asar on stock 9.9.39 layout, leaves package.json and application.asar untouched byte-for-byte, refuses host binaries, and unlinks cleanly", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "y7nt-stock-link-"));
    try {
      const qq = createStockQqInstall(tempDir, "9.9.39-56224");
      const profileDir = join(tempDir, "profile");
      const entryPath = join(tempDir, "launcher.cjs");
      writeFileSync(entryPath, "// y7nt launcher stub\n", "utf8");

      const linked = linkLauncher(qq.qqDir, entryPath, profileDir, { mode: "auto" });
      assert.equal(linked.mode, "app-asar");
      assert.equal(linked.action, "linked");
      assert.equal(linked.launcherPath, qq.cur.shimPath);
      assert.equal(linked.createdBackup, false);
      assert.ok(existsSync(qq.cur.shimPath));

      const inspected = inspectMiniAsar(qq.cur.shimPath);
      assert.equal(inspected.exists, true);
      assert.equal(inspected.valid, true);
      assert.equal(inspected.isY7ntManaged, true);
      assert.equal(inspected.entryPath, entryPath);
      assert.equal(inspected.profilePath, profileDir);
      assert.equal(inspected.qqVersion, "9.9.39-56224");

      // Re-link returns unchanged
      const relinked = linkLauncher(qq.qqDir, entryPath, profileDir, { mode: "auto" });
      assert.equal(relinked.mode, "app-asar");
      assert.equal(relinked.action, "unchanged");

      // Stock files untouched byte-for-byte
      assert.equal(readFileSync(qq.cur.pkgPath, "utf8"), qq.cur.pkgBytes);
      assert.deepEqual(readFileSync(qq.cur.asarPath), qq.cur.asarBytes);

      // Refuses forbidden host binaries & application.asar
      assert.throws(() => linkLauncher(qq.qqDir, join(tempDir, "QQNT.dll")), /Refusing to touch/);
      assert.throws(() => linkLauncher(qq.cur.asarPath, entryPath), /Refusing to touch/);
      assert.throws(() => linkLauncher(join(tempDir, "wrapper.node"), entryPath), /Refusing to touch/);
      assert.throws(() => linkLauncher(join(tempDir, "major.node"), entryPath), /Refusing to touch/);

      // Unlink removes shim cleanly
      const unlinked = unlinkLauncher(qq.qqDir);
      assert.equal(unlinked.mode, "app-asar");
      assert.equal(unlinked.action, "removed");
      assert.equal(existsSync(qq.cur.shimPath), false);
      assert.equal(readFileSync(qq.cur.pkgPath, "utf8"), qq.cur.pkgBytes);
      assert.deepEqual(readFileSync(qq.cur.asarPath), qq.cur.asarBytes);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("cli/persist sync script execution", () => {
  it("executes generated y7nt-sync.cjs --sync-only against simulated offline 9.9.33 -> 9.9.39 upgrade in <200ms and respects onErrorVersions/foreign app.asar/autoMigrateOnUpdate", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "y7nt-persist-sync-"));
    try {
      // Simulate 9.9.33-51728 deleted and 9.9.39-56224 unpacked + staged 9.9.40 + error 9.9.38 + foreign 9.9.37
      const qq = createStockQqInstall(tempDir, "9.9.39-56224", {
        prevVersion: "9.9.33-51728",
        readyVersion: "9.9.40-57000",
        onErrorVersions: ["9.9.38-bad"],
      });
      const staged = qq.createVersion("9.9.40-57000");
      const errVer = qq.createVersion("9.9.38-bad");
      const foreignVer = qq.createVersion("9.9.37-foreign");
      const foreignBuf = packMiniAsar({
        "package.json": JSON.stringify({ name: "other-mod", version: "1.0.0", main: "index.js" }),
        "index.js": "// foreign\n",
      });
      writeFileSync(foreignVer.shimPath, foreignBuf);

      const profileDir = join(tempDir, "profile");
      mkdirSync(join(profileDir, "configs"), { recursive: true });
      const entryPath = join(tempDir, "launcher.cjs");
      writeFileSync(entryPath, "// y7nt launcher stub\n", "utf8");

      const syncScriptPath = join(profileDir, "configs", PERSIST_SYNC_SCRIPT_NAME);
      const source = generateSyncScriptSource({
        qqInstallDir: qq.qqDir,
        entryPath,
        profilePath: profileDir,
      });
      writeFileSync(syncScriptPath, source, "utf8");

      // Run 1: offline sync creates app.asar for 9.9.39 & 9.9.40, skips error & foreign
      const t0 = performance.now();
      const run1 = spawnSync(process.execPath, [syncScriptPath, "--sync-only"], {
        encoding: "utf8",
      });
      const elapsedMs = performance.now() - t0;
      assert.equal(run1.status, 0, run1.stderr);
      assert.ok(elapsedMs < 200, `Expected y7nt-sync.cjs --sync-only <200ms, got ${elapsedMs.toFixed(1)}ms`);

      const state1 = JSON.parse(
        readFileSync(join(profileDir, "configs", PERSIST_STATE_NAME), "utf8"),
      );
      assert.equal(state1.curVersion, "9.9.39-56224");
      assert.equal(state1.readyVersion, "9.9.40-57000");
      assert.ok(state1.migrated.includes("9.9.39-56224"));
      assert.ok(state1.migrated.includes("9.9.40-57000"));
      assert.ok(state1.skipped.some((s) => s.version === "9.9.38-bad" && s.reason === "on-error-version"));
      assert.ok(state1.skipped.some((s) => s.version === "9.9.37-foreign" && s.reason === "existing-non-y7nt-app-asar"));
      assert.deepEqual(state1.errors, []);

      // Verify valid ASAR v1 recognized by @y7nt/core/boot inspectMiniAsar
      const curInfo = inspectMiniAsar(qq.cur.shimPath);
      assert.equal(curInfo.exists, true);
      assert.equal(curInfo.valid, true);
      assert.equal(curInfo.isY7ntManaged, true);
      assert.equal(curInfo.entryPath, entryPath);
      assert.equal(curInfo.profilePath, profileDir);
      assert.equal(curInfo.qqVersion, "9.9.39-56224");

      const stagedInfo = inspectMiniAsar(staged.shimPath);
      assert.equal(stagedInfo.isY7ntManaged, true);

      // Mutual idempotency: linkLauncher / core writeAppAsarShimAtomic must treat y7nt-sync.cjs output as "unchanged"
      const relinkAfterSync = linkLauncher(qq.qqDir, entryPath, profileDir, { mode: "auto" });
      assert.equal(relinkAfterSync.mode, "app-asar");
      assert.equal(relinkAfterSync.action, "unchanged");

      // Stock package.json and application.asar untouched byte-for-byte
      assert.equal(readFileSync(qq.cur.pkgPath, "utf8"), qq.cur.pkgBytes);
      assert.deepEqual(readFileSync(qq.cur.asarPath), qq.cur.asarBytes);
      assert.equal(existsSync(errVer.shimPath), false);
      assert.deepEqual(readFileSync(foreignVer.shimPath), foreignBuf);

      // Run 2: idempotent (unchanged)
      const run2 = spawnSync(process.execPath, [syncScriptPath, "--sync-only"], {
        encoding: "utf8",
      });
      assert.equal(run2.status, 0, run2.stderr);
      const state2 = JSON.parse(
        readFileSync(join(profileDir, "configs", PERSIST_STATE_NAME), "utf8"),
      );
      assert.deepEqual(state2.migrated, []);
      assert.ok(state2.unchanged.includes("9.9.39-56224"));
      assert.ok(state2.unchanged.includes("9.9.40-57000"));

      // Run 3: autoMigrateOnUpdate=false disables syncing
      setConfigValue("autoMigrateOnUpdate", false, { profile: profileDir });
      const future = qq.createVersion("9.9.41-58000");
      const run3 = spawnSync(process.execPath, [syncScriptPath, "--sync-only"], {
        encoding: "utf8",
      });
      assert.equal(run3.status, 0, run3.stderr);
      const state3 = JSON.parse(
        readFileSync(join(profileDir, "configs", PERSIST_STATE_NAME), "utf8"),
      );
      assert.equal(state3.disabled, true);
      assert.equal(existsSync(future.shimPath), false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("generates safe VBS (style 0) and POSIX SH wrappers and rejects control newlines", () => {
    const vbs = generateVbsLauncherSource(
      'C:\\Program Files\\nodejs\\node.exe',
      'C:\\Users\\Alice Doe\\profile\\configs\\y7nt-sync.cjs',
    );
    assert.ok(vbs.includes('CreateObject("WScript.Shell")'));
    assert.ok(vbs.includes("sh.Run cmd, 0, False"));
    assert.ok(vbs.includes('"""C:\\Program Files\\nodejs\\node.exe"""'));
    assert.ok(vbs.includes("WScript.Arguments"));
    assert.throws(() => generateVbsLauncherSource("node\r\nevil", "sync.cjs"), /control character/i);

    const sh = generateShLauncherSource("/usr/bin/node", "/tmp/it's/y7nt-sync.cjs");
    assert.ok(sh.startsWith("#!/bin/sh\n"));
    assert.ok(sh.includes("'/tmp/it'\\''s/y7nt-sync.cjs'"));
    assert.ok(sh.includes('"$@"'));
    assert.throws(() => generateShLauncherSource("/bin/node", "bad\npath"), /control character/i);
  });
});

describe("cli/persist enable, status, disable lifecycle", () => {
  it("manages HKCU Run autostart, user shortcuts, non-writable Public Desktop fallback, preserves original backups, and cleans up cleanly", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "y7nt-persist-life-"));
    try {
      const qq = createStockQqInstall(tempDir, "9.9.39-56224");
      const profileDir = join(tempDir, "profile");
      const entryPath = join(tempDir, "launcher.cjs");
      writeFileSync(entryPath, "// launcher\n", "utf8");

      const fakeEnv = {
        USERPROFILE: "C:\\Users\\Alice",
        APPDATA: "C:\\Users\\Alice\\AppData\\Roaming",
        PUBLIC: "C:\\Users\\Public",
      };
      const userDesktopLnk = join(fakeEnv.USERPROFILE, "Desktop", "QQ.lnk");
      const userStartLnk = join(fakeEnv.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs", "QQ.lnk");
      const publicDesktopLnk = join(fakeEnv.PUBLIC, "Desktop", "QQ.lnk");
      const fallbackLnk = join(fakeEnv.USERPROFILE, "Desktop", "QQ (Y7NT).lnk");

      const origDesktopSpec = {
        writable: true,
        targetPath: join(qq.qqDir, "QQ.exe"),
        arguments: "--orig-arg",
        workingDirectory: qq.qqDir,
        iconLocation: `${join(qq.qqDir, "QQ.exe")},0`,
      };
      const origStartSpec = {
        writable: true,
        targetPath: join(qq.qqDir, "QQ.exe"),
        arguments: "",
        workingDirectory: qq.qqDir,
        iconLocation: `${join(qq.qqDir, "QQ.exe")},0`,
      };
      const origPublicSpec = {
        writable: false,
        targetPath: join(qq.qqDir, "QQ.exe"),
        arguments: "",
        workingDirectory: qq.qqDir,
        iconLocation: `${join(qq.qqDir, "QQ.exe")},0`,
      };

      const shortcutAdapter = createFakeShortcutAdapter({
        [userDesktopLnk]: origDesktopSpec,
        [userStartLnk]: origStartSpec,
        [publicDesktopLnk]: origPublicSpec,
      });

      const regStore = new Map();
      const commands = [];
      const commandRunner = (cmd, args) => {
        commands.push({ cmd, args: [...args] });
        if (cmd === "reg" && args[0] === "add") {
          regStore.set(`${args[1]}\\${args[3]}`, args[7]);
          return { status: 0, stdout: "The operation completed successfully.", stderr: "" };
        }
        if (cmd === "reg" && args[0] === "query") {
          const val = regStore.get(`${args[1]}\\${args[3]}`);
          if (!val) return { status: 1, stdout: "", stderr: "ERROR: not found" };
          return { status: 0, stdout: `    ${args[3]}    REG_SZ    ${val}\r\n`, stderr: "" };
        }
        if (cmd === "reg" && args[0] === "delete") {
          regStore.delete(`${args[1]}\\${args[3]}`);
          return { status: 0, stdout: "The operation completed successfully.", stderr: "" };
        }
        if (cmd === process.execPath) {
          const res = spawnSync(cmd, [...args], { encoding: "utf8" });
          return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
        }
        return { status: 1, stdout: "", stderr: "unexpected command" };
      };

      // Enable persist
      const enabled = enablePersist({
        qqDir: qq.qqDir,
        profile: profileDir,
        entry: entryPath,
        env: fakeEnv,
        platform: "win32",
        commandRunner,
        shortcutAdapter,
      });
      assert.equal(enabled.ok, true);
      assert.equal(enabled.autostart.configured, true);
      assert.ok(existsSync(enabled.syncScriptPath));
      assert.ok(existsSync(enabled.launcherScriptPath));
      assert.equal(getConfigValue("autoMigrateOnUpdate", { profile: profileDir }).value, true);

      // Registry Run value set correctly
      const regVal = regStore.get(`${WINDOWS_RUN_KEY}\\${WINDOWS_RUN_VALUE_NAME}`);
      assert.equal(regVal, `wscript.exe //B "${enabled.launcherScriptPath}" --sync-only`);

      // User shortcuts retargeted, Public Desktop left untouched, fallback QQ (Y7NT).lnk created
      assert.ok(enabled.shortcuts.retargeted.includes(userDesktopLnk));
      assert.ok(enabled.shortcuts.retargeted.includes(userStartLnk));
      assert.ok(enabled.shortcuts.created.includes(fallbackLnk));
      assert.equal(shortcutAdapter.store.get(publicDesktopLnk).targetPath, origPublicSpec.targetPath);
      assert.equal(shortcutAdapter.store.get(userDesktopLnk).targetPath, "wscript.exe");
      assert.ok(shortcutAdapter.store.get(userDesktopLnk).arguments.includes("--launch"));
      assert.equal(shortcutAdapter.store.get(fallbackLnk).targetPath, "wscript.exe");

      // Re-running enablePersist MUST NOT overwrite original backup manifest
      enablePersist({
        qqDir: qq.qqDir,
        profile: profileDir,
        entry: entryPath,
        env: fakeEnv,
        platform: "win32",
        commandRunner,
        shortcutAdapter,
      });
      const manifest = JSON.parse(
        readFileSync(join(profileDir, "configs", PERSIST_SHORTCUT_MANIFEST_NAME), "utf8"),
      );
      assert.equal(manifest.entries[userDesktopLnk].targetPath, origDesktopSpec.targetPath);
      assert.equal(manifest.entries[userDesktopLnk].arguments, "--orig-arg");
      assert.equal(manifest.entries[fallbackLnk].createdByY7nt, true);

      // Status is read-only and accurate
      const status = getPersistStatus({
        profile: profileDir,
        env: fakeEnv,
        platform: "win32",
        commandRunner,
      });
      assert.equal(status.readOnly, true);
      assert.equal(status.enabled, true);
      assert.equal(status.autostart.registered, true);
      assert.equal(status.shortcuts.managedCount, 3);
      assert.equal(status.shortcuts.createdCount, 1);

      // Disable restores shortcuts, deletes created shortcut, removes registry & files
      const disabled = disablePersist({
        profile: profileDir,
        env: fakeEnv,
        platform: "win32",
        commandRunner,
        shortcutAdapter,
      });
      assert.equal(disabled.ok, true);
      assert.equal(disabled.autostartRemoved, true);
      assert.equal(regStore.has(`${WINDOWS_RUN_KEY}\\${WINDOWS_RUN_VALUE_NAME}`), false);
      assert.equal(shortcutAdapter.store.get(userDesktopLnk).targetPath, origDesktopSpec.targetPath);
      assert.equal(shortcutAdapter.store.get(userDesktopLnk).arguments, "--orig-arg");
      assert.equal(shortcutAdapter.store.has(fallbackLnk), false);
      assert.equal(existsSync(join(profileDir, "configs", PERSIST_SYNC_SCRIPT_NAME)), false);
      assert.equal(existsSync(join(profileDir, "configs", PERSIST_VBS_LAUNCHER_NAME)), false);
      assert.equal(existsSync(join(profileDir, "configs", PERSIST_SHORTCUT_MANIFEST_NAME)), false);
      assert.equal(existsSync(join(profileDir, "configs", PERSIST_STATE_NAME)), false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("cli/stock-9.9.39 setup, doctor, status, launch & persist CLI wiring", () => {
  it("runs setup --persist, doctor --fix --strict across stock 9.9.39 -> 9.9.40, status, smart launch, and persist CLI", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "y7nt-stock-cli-"));
    const out = [];
    const err = [];
    const io = { stdout: (l) => out.push(l), stderr: (l) => err.push(l) };
    try {
      const qq = createStockQqInstall(tempDir, "9.9.39-56224");
      const profileDir = join(tempDir, "profile");
      const entryPath = join(tempDir, "launcher.cjs");
      writeFileSync(entryPath, "// launcher\n", "utf8");

      // Setup dry-run reports app-asar mode
      const dry = runSetup({
        qqDir: qq.qqDir,
        profile: profileDir,
        entry: entryPath,
        dryRun: true,
      });
      assert.equal(dry.ok, true);
      assert.equal(dry.plannedMode, "app-asar");
      assert.equal(existsSync(qq.cur.shimPath), false);

      // Setup live with persist via CLI (--no-autostart --no-shortcuts to avoid touching host registry/desktop)
      out.length = 0;
      const setupCode = await runCli(
        [
          "setup",
          "--qq-dir",
          qq.qqDir,
          "--profile",
          profileDir,
          "--entry",
          entryPath,
          "--persist",
          "--no-autostart",
          "--no-shortcuts",
        ],
        io,
      );
      assert.equal(setupCode, 0, err.join("\n"));
      const setupText = out.join("\n");
      assert.ok(setupText.includes("resources/app.asar 签名安全模式"));
      assert.ok(inspectMiniAsar(qq.cur.shimPath).isY7ntManaged);

      // Doctor reports app-asar & autoMigrateOnUpdate
      const doc = runDoctor({ qqDir: qq.qqDir, profile: profileDir });
      assert.equal(doc.launcherMode, "app-asar");
      assert.equal(doc.autoMigrateOnUpdate, true);
      assert.equal(doc.launcherStatus.state, "active");

      // Status JSON exposes launcher.mode, autoMigrateOnUpdate, persist
      out.length = 0;
      assert.equal(
        await runCli(["status", "--qq-dir", qq.qqDir, "--profile", profileDir, "--json"], io),
        0,
      );
      const st = JSON.parse(out.join("\n"));
      assert.equal(st.launcher.mode, "app-asar");
      assert.equal(st.autoMigrateOnUpdate, true);
      assert.equal(typeof st.persist.enabled, "boolean");

      // Simulate stock update to 9.9.40-57000
      const nextVer = qq.createVersion("9.9.40-57000");
      writeFileSync(
        join(qq.verDir, "config.json"),
        JSON.stringify({ curVersion: "9.9.40-57000", prevVersion: "9.9.39-56224" }),
        "utf8",
      );
      assert.equal(
        await runCli(["doctor", "--qq-dir", qq.qqDir, "--profile", profileDir, "--strict"], io),
        1,
      );
      out.length = 0;
      assert.equal(
        await runCli(
          ["doctor", "--qq-dir", qq.qqDir, "--profile", profileDir, "--fix", "--strict", "--entry", entryPath],
          io,
        ),
        0,
      );
      assert.equal(inspectMiniAsar(nextVer.shimPath).isY7ntManaged, true);

      // Smart launch dry-run works without --zero-disk
      const smartPlan = buildSmartLaunchPlan({
        qqDir: qq.qqDir,
        profile: profileDir,
        entryPath,
        args: ["--foo"],
        dryRun: true,
      });
      assert.equal(smartPlan.zeroDisk, false);
      assert.deepEqual(smartPlan.args, ["--foo"]);

      out.length = 0;
      assert.equal(
        await runCli(["launch", "--qq-dir", qq.qqDir, "--profile", profileDir, "--entry", entryPath, "--dry-run"], io),
        0,
      );
      assert.ok(out.join("\n").includes("stock-safe resources/app.asar"));

      // persist status / disable CLI
      out.length = 0;
      assert.equal(await runCli(["persist", "status", "--profile", profileDir, "--json"], io), 0);
      const pStatus = JSON.parse(out.join("\n"));
      assert.equal(pStatus.syncScriptPresent, true);

      out.length = 0;
      assert.equal(await runCli(["persist", "disable", "--profile", profileDir, "--dry-run", "--json"], io), 0);
      const pDis = JSON.parse(out.join("\n"));
      assert.equal(pDis.dryRun, true);
      assert.equal(pDis.ok, true);

      // Help includes persist & smart launch
      out.length = 0;
      assert.equal(await runCli(["help"], io), 0);
      const help = out.join("\n");
      assert.ok(help.includes("y7nt persist enable|status|disable"));
      assert.ok(help.includes("--persist"));
      assert.ok(help.includes("NODE_OPTIONS"));
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

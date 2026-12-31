import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const cliBundlePath = process.env.Y7NT_CLI_BUNDLE
  ? pathToFileURL(process.env.Y7NT_CLI_BUNDLE).href
  : new URL("../dist/index.mjs", import.meta.url).href;

const {
  BACKUP_SUFFIX,
  LAUNCHER_MARKER,
  buildZeroDiskLaunchPlan,
  linkLauncher,
  migrateProfile,
  runCli,
  runDoctor,
  scaffoldPlugin,
  unlinkLauncher,
} = await import(cliBundlePath);

describe("cli/init", () => {
  it("scaffolds --bot and --ui plugin templates with valid manifest.json", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "y7nt-cli-init-"));
    try {
      const botDir = join(tempDir, "my-bot");
      const botRes = scaffoldPlugin({ dir: botDir, template: "bot" });
      assert.equal(botRes.id, "my-bot");
      assert.ok(existsSync(join(botDir, "manifest.json")));
      assert.ok(existsSync(join(botDir, "package.json")));
      assert.ok(existsSync(join(botDir, "src", "index.ts")));
      const botManifest = JSON.parse(readFileSync(join(botDir, "manifest.json"), "utf8"));
      assert.equal(botManifest.manifestVersion, 2);
      assert.deepEqual(botManifest.mode, ["headless", "gui"]);

      const uiDir = join(tempDir, "my-ui");
      const uiRes = scaffoldPlugin({ dir: uiDir, template: "ui" });
      assert.equal(uiRes.template, "ui");
      assert.ok(existsSync(join(uiDir, "src", "preload.ts")));
      assert.ok(existsSync(join(uiDir, "src", "renderer.ts")));
      const uiManifest = JSON.parse(readFileSync(join(uiDir, "manifest.json"), "utf8"));
      assert.deepEqual(uiManifest.mode, ["gui"]);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("cli/link & unlink", () => {
  it("creates atomic .bak-y7nt backup, updates app_launcher/index.js, and restores cleanly on unlink", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "y7nt-cli-link-"));
    try {
      const appDir = join(tempDir, "resources", "app");
      const launcherDir = join(appDir, "app_launcher");
      mkdirSync(launcherDir, { recursive: true });
      const launcherPath = join(launcherDir, "index.js");
      const originalContent = 'require("./launcher.node");\n';
      writeFileSync(launcherPath, originalContent, "utf8");

      const entryPath = join(tempDir, "y7nt-entry.js");
      const profilePath = join(tempDir, "profile");

      // Link
      const linked = linkLauncher(appDir, entryPath, profilePath);
      assert.equal(linked.action, "updated");
      assert.equal(linked.createdBackup, true);
      assert.ok(existsSync(`${launcherPath}${BACKUP_SUFFIX}`));
      assert.equal(readFileSync(`${launcherPath}${BACKUP_SUFFIX}`, "utf8"), originalContent);

      const newContent = readFileSync(launcherPath, "utf8");
      assert.ok(newContent.includes(LAUNCHER_MARKER));
      assert.ok(newContent.includes("Y7NT_PROFILE"));

      // Re-link preserves original backup
      linkLauncher(appDir, join(tempDir, "y7nt-entry-2.js"));
      assert.equal(readFileSync(`${launcherPath}${BACKUP_SUFFIX}`, "utf8"), originalContent);

      // Unlink restores original and removes backup
      const unlinked = unlinkLauncher(appDir);
      assert.equal(unlinked.action, "restored");
      assert.equal(readFileSync(launcherPath, "utf8"), originalContent);
      assert.equal(existsSync(`${launcherPath}${BACKUP_SUFFIX}`), false);

      // Second unlink is a clean noop
      const noop = unlinkLauncher(appDir);
      assert.equal(noop.action, "noop");

      // Refuses binary targets
      assert.throws(() => linkLauncher(appDir, join(tempDir, "QQNT.dll")), /Refusing to touch binary/);
      assert.throws(() => linkLauncher(join(tempDir, "WINMM.dll"), entryPath), /Refusing to touch binary/);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("cli/doctor", () => {
  it("runs read-only diagnostics inspecting Node, versions/config.json, launcher, profile, and QQEX note", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "y7nt-cli-doc-"));
    try {
      const qqDir = join(tempDir, "QQNT");
      const verDir = join(qqDir, "versions");
      const appDir = join(verDir, "9.9.33-51728", "resources", "app");
      mkdirSync(join(appDir, "app_launcher"), { recursive: true });
      writeFileSync(
        join(verDir, "config.json"),
        JSON.stringify({ curVersion: "9.9.33-51728", prevVersion: "9.9.32-50000" }),
        "utf8",
      );
      writeFileSync(
        join(appDir, "app_launcher", "index.js"),
        'require("./launcher.node");\n',
        "utf8",
      );

      const report = runDoctor({
        qqDir,
        env: { Y7NT_PROFILE: join(tempDir, "y7nt-profile") },
        nodeVersion: "22.16.0",
      });

      assert.equal(report.readOnly, true);
      assert.equal(report.nodeOk, true);
      assert.equal(report.profile.source, "Y7NT_PROFILE");
      assert.equal(report.versionsConfig.curVersion, "9.9.33-51728");
      assert.equal(report.launcherStatus.state, "present-unconfigured");
      assert.match(report.qqexIsolationNote, /QQEX\.exe/);

      // Ensure doctor made zero modifications
      assert.equal(
        readFileSync(join(appDir, "app_launcher", "index.js"), "utf8"),
        'require("./launcher.node");\n',
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("cli/dispatcher", () => {
  it("dispatches help, init, link, doctor, and unlink commands cleanly", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "y7nt-cli-run-"));
    const out = [];
    const err = [];
    const io = { stdout: (l) => out.push(l), stderr: (l) => err.push(l) };
    try {
      assert.equal(await runCli(["help"], io), 0);
      assert.ok(out.some((l) => l.includes("y7nt doctor")));

      const pluginDir = join(tempDir, "demo-bot");
      assert.equal(await runCli(["init", pluginDir, "--bot"], io), 0);
      assert.ok(existsSync(join(pluginDir, "manifest.json")));

      const appDir = join(tempDir, "app");
      mkdirSync(join(appDir, "app_launcher"), { recursive: true });
      writeFileSync(join(appDir, "app_launcher", "index.js"), "module.exports = {};\n", "utf8");

      assert.equal(
        await runCli(["link", "--app-dir", appDir, "--entry", join(tempDir, "entry.js")], io),
        0,
      );
      assert.equal(await runCli(["doctor", "--qq-dir", appDir], io), 0);
      assert.equal(await runCli(["unlink", "--app-dir", appDir], io), 0);
      assert.equal(err.length, 0);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("executes dist/index.cjs directly as a CLI binary", () => {
    const cjsPath = fileURLToPath(new URL("../dist/index.cjs", import.meta.url));
    const res = spawnSync(process.execPath, [cjsPath, "help"], {
      encoding: "utf8",
    });
    assert.equal(res.status, 0, res.stderr);
    assert.ok(res.stdout.includes("y7nt doctor"), `expected help output, got: ${JSON.stringify(res.stdout)}`);
  });
});

describe("cli/migrate", () => {
  it("supports --dry-run (zero writes) and real copy skipping .cache/, logs/, ll-perf-probe/perf.log*, disabled plugin data, and redirect-pic while leaving source untouched", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "y7nt-cli-migrate-"));
    try {
      const fromDir = join(tempDir, "ll-source");
      const toDir = join(tempDir, "y7nt-target");

      // Source structure
      mkdirSync(join(fromDir, "plugins", "enabled-mod"), { recursive: true });
      mkdirSync(join(fromDir, "plugins", "disabled-mod"), { recursive: true });
      mkdirSync(join(fromDir, "plugins", "ll-perf-probe"), { recursive: true });
      mkdirSync(join(fromDir, "data", "LiteLoader"), { recursive: true });
      mkdirSync(join(fromDir, "data", "enabled-mod", "redirect_pic"), { recursive: true });
      mkdirSync(join(fromDir, "data", "enabled-mod", "messageRecall", "u_test", "redirectPic"), { recursive: true });
      mkdirSync(join(fromDir, "data", "enabled-mod", ".cache"), { recursive: true });
      mkdirSync(join(fromDir, "data", "enabled-mod", "logs"), { recursive: true });
      mkdirSync(join(fromDir, "data", "disabled-mod"), { recursive: true });

      writeFileSync(
        join(fromDir, "plugins", "enabled-mod", "manifest.json"),
        JSON.stringify({ slug: "enabled-mod", name: "Enabled Mod" }),
        "utf8",
      );
      writeFileSync(
        join(fromDir, "plugins", "disabled-mod", "manifest.json"),
        JSON.stringify({ slug: "disabled-mod", name: "Disabled Mod" }),
        "utf8",
      );
      writeFileSync(join(fromDir, "plugins", "ll-perf-probe", "index.js"), "export {};\n", "utf8");
      writeFileSync(join(fromDir, "plugins", "ll-perf-probe", "perf.log"), "noisy\n", "utf8");
      writeFileSync(join(fromDir, "plugins", "ll-perf-probe", "perf.log.1"), "old\n", "utf8");
      writeFileSync(
        join(fromDir, "data", "LiteLoader", "config.json"),
        JSON.stringify({ enable_plugins: true, disabled_plugins: ["disabled-mod"] }),
        "utf8",
      );
      writeFileSync(join(fromDir, "data", "enabled-mod", "config.json"), '{"ok":true}\n', "utf8");
      writeFileSync(join(fromDir, "data", "enabled-mod", "redirect_pic", "big.png"), "pic", "utf8");
      writeFileSync(join(fromDir, "data", "enabled-mod", "messageRecall", "u_test", "redirectPic", "camel.jpg"), "pic2", "utf8");
      writeFileSync(join(fromDir, "data", "enabled-mod", ".cache", "tmp"), "cache", "utf8");
      writeFileSync(join(fromDir, "data", "enabled-mod", "logs", "a.log"), "log", "utf8");
      writeFileSync(join(fromDir, "data", "disabled-mod", "secret.json"), "skip", "utf8");

      // 1. Dry run must not create target directory
      const dry = migrateProfile({ from: fromDir, to: toDir, skipRedirectPic: true, dryRun: true });
      assert.equal(dry.dryRun, true);
      assert.equal(existsSync(toDir), false);
      assert.ok(dry.skipped.some((s) => s.reason.includes("perf-log")));
      assert.ok(dry.skipped.some((s) => s.reason.includes("redirect-pic")));
      assert.ok(dry.skipped.some((s) => s.reason.includes("disabled-plugin")));

      // 2. Real copy
      const real = migrateProfile({ from: fromDir, to: toDir, skipRedirectPic: true });
      assert.equal(real.dryRun, false);
      assert.equal(existsSync(join(toDir, "plugins", "enabled-mod", "manifest.json")), true);
      assert.equal(existsSync(join(toDir, "plugins", "ll-perf-probe", "index.js")), true);
      assert.equal(existsSync(join(toDir, "data", "LiteLoader", "config.json")), true);
      assert.equal(existsSync(join(toDir, "data", "enabled-mod", "config.json")), true);

      // Skipped artifacts must NOT be copied
      assert.equal(existsSync(join(toDir, "plugins", "ll-perf-probe", "perf.log")), false);
      assert.equal(existsSync(join(toDir, "plugins", "ll-perf-probe", "perf.log.1")), false);
      assert.equal(existsSync(join(toDir, "data", "enabled-mod", "redirect_pic")), false);
      assert.equal(existsSync(join(toDir, "data", "enabled-mod", "messageRecall", "u_test", "redirectPic")), false);
      assert.equal(existsSync(join(toDir, "data", "enabled-mod", ".cache")), false);
      assert.equal(existsSync(join(toDir, "data", "enabled-mod", "logs")), false);
      assert.equal(existsSync(join(toDir, "data", "disabled-mod")), false);

      // Source MUST remain completely untouched
      assert.equal(existsSync(join(fromDir, "plugins", "ll-perf-probe", "perf.log")), true);
      assert.equal(existsSync(join(fromDir, "data", "enabled-mod", "redirect_pic", "big.png")), true);
      assert.equal(existsSync(join(fromDir, "data", "enabled-mod", "messageRecall", "u_test", "redirectPic", "camel.jpg")), true);
      assert.equal(existsSync(join(fromDir, "data", "disabled-mod", "secret.json")), true);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("cli/launch", () => {
  it("builds child-scoped experimental --zero-disk --dry-run plan without mutating global env", async () => {
    const origNodeOpts = process.env.NODE_OPTIONS;
    const origProfile = process.env.Y7NT_PROFILE;
    const origMode = process.env.Y7NT_MODE;
    const out = [];
    const err = [];
    const io = { stdout: (l) => out.push(l), stderr: (l) => err.push(l) };

    const qqExe = join(tmpdir(), "QQ.exe");
    const profileDir = join(tmpdir(), "y7nt-zero-disk-profile");

    const plan = buildZeroDiskLaunchPlan({
      zeroDisk: true,
      qqPath: qqExe,
      profile: profileDir,
      mode: "headless",
      entryPath: "C:\\Y7NT\\launcher.cjs",
      dryRun: true,
      baseEnv: { EXISTING: "1" },
    });
    assert.equal(plan.experimental, true);
    assert.ok(plan.childEnv.NODE_OPTIONS.includes("--require"));
    assert.ok(plan.childEnv.NODE_OPTIONS.includes("launcher.cjs"));
    assert.equal(plan.childEnv.Y7NT_PROFILE, profileDir);
    assert.equal(plan.childEnv.Y7NT_MODE, "headless");
    assert.deepEqual(plan.args, ["--headless"]);

    const code = await runCli(
      ["launch", "--zero-disk", "--qq", qqExe, "--profile", profileDir, "--mode", "gui", "--dry-run"],
      io,
    );
    assert.equal(code, 0);
    const joined = out.join("\n");
    assert.ok(joined.includes("EXPERIMENTAL"));
    assert.ok(joined.includes("NODE_OPTIONS"));
    assert.ok(joined.includes(profileDir));

    // Must fail clearly without --zero-disk
    const errCode = await runCli(["launch", "--qq", qqExe, "--dry-run"], io);
    assert.equal(errCode, 1);

    // Global process.env MUST NOT have been mutated
    assert.equal(process.env.NODE_OPTIONS, origNodeOpts);
    assert.equal(process.env.Y7NT_PROFILE, origProfile);
    assert.equal(process.env.Y7NT_MODE, origMode);
  });
});

describe("cli/daemon", () => {
  it("lists daemon in help and reports stopped status/stop cleanly for an empty profile", async () => {
    const profileDir = mkdtempSync(join(tmpdir(), "y7nt-cli-daemon-"));
    try {
      const out = [];
      const err = [];
      const io = { stdout: (l) => out.push(l), stderr: (l) => err.push(l) };

      assert.equal(await runCli(["help"], io), 0);
      const helpText = out.join("\n");
      assert.ok(helpText.includes("y7nt migrate"));
      assert.ok(helpText.includes("y7nt launch"));
      assert.ok(helpText.includes("y7nt daemon"));

      out.length = 0;
      const statusCode = await runCli(["daemon", "status", "--profile", profileDir, "--json"], io);
      assert.equal(statusCode, 1);
      const parsed = JSON.parse(out.join("\n"));
      assert.equal(parsed.running, false);
      assert.equal(parsed.token, undefined);

      out.length = 0;
      const stopCode = await runCli(["daemon", "stop", "--profile", profileDir], io);
      assert.equal(stopCode, 0);
      assert.ok(out.join("\n").includes("not running"));
      assert.equal(err.length, 0);
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

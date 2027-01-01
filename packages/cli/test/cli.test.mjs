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
  MAX_LOG_LINES,
  applyMirrorPrefix,
  auditPlugins,
  buildZeroDiskLaunchPlan,
  getConfigValue,
  getPluginPermissions,
  grantPluginPermissions,
  isSafePluginSlug,
  isStrictChildPath,
  validateZipEntryName,
  inspectUnzipListOutput,
  linkLauncher,
  listConfig,
  listPlugins,
  installOfficialPlugin,
  installPlugin,
  readBootLogs,
  redactLogLine,
  removePlugin,
  resetConfig,
  revokePluginPermissions,
  setConfigValue,
  setPluginEnabled,
  collectStatus,
  migrateProfile,
  runCli,
  runDoctor,
  scaffoldPlugin,
  unlinkLauncher,
  compareSemver,
  updatePlugins,
  listMarketPlugins,
  parseMarketRegistryPayload,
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

      // Version templates must track current 1.2.0 / TypeScript ^7.1.2 (not stale 0.1.0 / ^5.7.0)
      assert.equal(botManifest.engines.y7nt, ">=1.2.0");
      assert.equal(uiManifest.engines.y7nt, ">=1.2.0");
      const botPkg = JSON.parse(readFileSync(join(botDir, "package.json"), "utf8"));
      assert.equal(botPkg.devDependencies["@y7nt/sdk"], "^1.2.0");
      assert.equal(botPkg.devDependencies.typescript, "^7.1.2");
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
      const entryPath2 = join(tempDir, "y7nt-entry-2.js");
      writeFileSync(entryPath, "// dummy entry\n", "utf8");
      writeFileSync(entryPath2, "// dummy entry 2\n", "utf8");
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
      linkLauncher(appDir, entryPath2);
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
      const entryFile = join(tempDir, "entry.js");
      writeFileSync(entryFile, "// dummy entry\n", "utf8");

      assert.equal(
        await runCli(["link", "--app-dir", appDir, "--entry", entryFile], io),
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

    // Smart launch dry-run works without --zero-disk
    out.length = 0;
    const smartCode = await runCli(["launch", "--qq", qqExe, "--profile", profileDir, "--dry-run"], io);
    assert.equal(smartCode, 0);
    assert.ok(out.join("\n").includes("smart self-healing"));
    assert.ok(joined.includes("QQNT.dll"));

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

describe("cli/version-and-flags", () => {
  it("supports --version / -v and parses boolean flags like --standalone=false properly", async () => {
    const out = [];
    const err = [];
    const io = { stdout: (l) => out.push(l), stderr: (l) => err.push(l) };

    assert.equal(await runCli(["--version"], io), 0);
    assert.equal(out[0], "1.2.0");
    out.length = 0;
    assert.equal(await runCli(["-v"], io), 0);
    assert.equal(out[0], "1.2.0");

    // Invalid boolean literal on a boolean flag returns exit 1 with clear error
    err.length = 0;
    assert.equal(await runCli(["daemon", "start", "--standalone=maybe"], io), 1);
    assert.ok(err.some((l) => l.includes("Invalid boolean value")));

    // String flag named "false" stays a string (not coerced globally)
    const tempDir = mkdtempSync(join(tmpdir(), "y7nt-cli-flags-"));
    try {
      const target = join(tempDir, "flag-bot");
      assert.equal(await runCli(["init", target, "--name=false", "--bot"], io), 0);
      const manifest = JSON.parse(readFileSync(join(target, "manifest.json"), "utf8"));
      assert.equal(manifest.name, "false");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("cli/doctor-live-and-status", () => {
  it("supports doctor --profile, detects stale runtime PID and invalid plugins, and redacts tokens in both doctor and status", async () => {
    const http = await import("node:http");
    const profileDir = mkdtempSync(join(tmpdir(), "y7nt-cli-status-"));
    const qqDir = join(profileDir, "fake-qq");
    mkdirSync(join(qqDir, "app_launcher"), { recursive: true });
    writeFileSync(join(qqDir, "app_launcher", "index.js"), "module.exports = {};\n", "utf8");
    mkdirSync(join(profileDir, "configs"), { recursive: true });
    mkdirSync(join(profileDir, "plugins", "good-plug"), { recursive: true });
    mkdirSync(join(profileDir, "plugins", "bad-plug"), { recursive: true });
    mkdirSync(join(profileDir, "data", "LiteLoader"), { recursive: true });

    writeFileSync(
      join(profileDir, "plugins", "good-plug", "manifest.json"),
      JSON.stringify({ slug: "good-plug", name: "Good Plugin", version: "1.2.3", type: "extension" }),
      "utf8",
    );
    writeFileSync(join(profileDir, "plugins", "bad-plug", "manifest.json"), "{ broken json", "utf8");
    writeFileSync(
      join(profileDir, "data", "LiteLoader", "config.json"),
      JSON.stringify({ enable_plugins: true, disabled_plugins: ["good-plug"] }),
      "utf8",
    );

    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const port = server.address().port;
    const secretToken = "SUPER_SECRET_BEARER_TOKEN_XYZ";

    try {
      writeFileSync(
        join(profileDir, "configs", "y7nt-runtime.json"),
        JSON.stringify({
          pid: 99999999,
          securityProfile: "bot",
          mode: "gui",
          routerUrl: `http://127.0.0.1:${port}`,
          routerToken: secretToken,
          hasRouterToken: true,
        }),
        "utf8",
      );

      const out = [];
      const err = [];
      const io = { stdout: (l) => out.push(l), stderr: (l) => err.push(l) };

      const docCode = await runCli(["doctor", "--qq-dir", qqDir, "--profile", profileDir, "--json"], io);
      assert.equal(docCode, 0);
      const docRaw = out.join("\n");
      assert.equal(docRaw.includes(secretToken), false, "doctor JSON must NEVER leak routerToken");
      const docJson = JSON.parse(docRaw);
      assert.equal(docJson.profile.root, profileDir);
      assert.equal(docJson.securityProfile, "bot");
      assert.equal(docJson.runtime.stale, true);
      assert.equal(docJson.plugins.total, 2);
      assert.equal(docJson.plugins.disabled, 1);
      assert.equal(docJson.plugins.invalid, 1);
      assert.equal(docJson.router.reachable, true);
      assert.equal(docJson.router.port, port);
      assert.equal(docJson.router.hasToken, true);

      out.length = 0;
      const statusCode = await runCli(["status", "--qq-dir", qqDir, "--profile", profileDir, "--json"], io);
      assert.equal(statusCode, 0);
      const statusRaw = out.join("\n");
      assert.equal(statusRaw.includes(secretToken), false, "status JSON must NEVER leak routerToken");
      const statusJson = JSON.parse(statusRaw);
      assert.equal(statusJson.y7ntVersion, "1.2.0");
      assert.equal(statusJson.securityProfile, "bot");
      assert.equal(statusJson.plugins.total, 2);
      assert.equal(statusJson.router.reachable, true);

      // Human-readable output also never leaks token
      out.length = 0;
      assert.equal(await runCli(["status", "--qq-dir", qqDir, "--profile", profileDir], io), 0);
      assert.equal(out.join("\n").includes(secretToken), false);
      assert.ok(out.join("\n").includes("redacted"));

      const directStatus = await collectStatus({ qqDir, profile: profileDir });
      assert.equal(directStatus.router.port, port);
      assert.equal(err.length, 0);
    } finally {
      server.close();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

describe("cli/plugin", () => {
  it("lists, disables, enables, installs atomically from dir/manifest, and safely removes/rejects traversal", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "y7nt-cli-plugin-"));
    const profileDir = join(tempDir, "profile");
    const srcDir = join(tempDir, "src-plugin");
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(
      join(srcDir, "manifest.json"),
      JSON.stringify({
        slug: "sample-ext",
        name: "Sample Ext",
        version: "1.0.0",
        type: "extension",
        description: "Demo",
        authors: [{ name: "Alice" }],
        repository: "owner/repo",
        dependencies: ["core-dep"],
      }),
      "utf8",
    );
    writeFileSync(join(srcDir, "index.js"), "export const ok = true;\n", "utf8");

    try {
      // Traversal slugs MUST be rejected everywhere
      assert.equal(isSafePluginSlug("../evil"), false);
      assert.equal(isSafePluginSlug("a/b"), false);
      assert.equal(isSafePluginSlug("a\\b"), false);
      assert.throws(() => setPluginEnabled("../evil", false, { profile: profileDir }), /Invalid or unsafe/);
      assert.throws(() => removePlugin("../evil", { profile: profileDir, immediate: true }), /Invalid or unsafe/);

      // Install from manifest.json
      const installed = installPlugin(join(srcDir, "manifest.json"), { profile: profileDir });
      assert.equal(installed.slug, "sample-ext");
      assert.equal(installed.replaced, false);
      assert.ok(existsSync(join(profileDir, "plugins", "sample-ext", "index.js")));

      // Re-install replaces atomically
      const reinstalled = installPlugin(srcDir, { profile: profileDir });
      assert.equal(reinstalled.replaced, true);

      // List
      const listed = listPlugins({ profile: profileDir });
      assert.equal(listed.plugins.length, 1);
      assert.equal(listed.plugins[0].slug, "sample-ext");
      assert.deepEqual(listed.plugins[0].authors, ["Alice"]);
      assert.equal(listed.plugins[0].repository, "https://github.com/owner/repo");
      assert.deepEqual(listed.plugins[0].dependencies, ["core-dep"]);
      assert.equal(listed.plugins[0].disabled, false);

      // Disable & enable via CLI dispatcher
      const out = [];
      const err = [];
      const io = { stdout: (l) => out.push(l), stderr: (l) => err.push(l) };
      assert.equal(await runCli(["plugin", "disable", "sample-ext", "--profile", profileDir, "--json"], io), 0);
      assert.equal(listPlugins({ profile: profileDir }).plugins[0].disabled, true);
      assert.equal(await runCli(["plugin", "enable", "sample-ext", "--profile", profileDir, "--json"], io), 0);
      assert.equal(listPlugins({ profile: profileDir }).plugins[0].disabled, false);

      // Queue remove (default) writes compat-loader-compatible deleting_plugins entry
      assert.equal(await runCli(["plugin", "remove", "sample-ext", "--profile", profileDir, "--delete-data"], io), 0);
      assert.equal(listPlugins({ profile: profileDir }).plugins[0].pendingDelete, true);
      const llCfg = JSON.parse(
        readFileSync(join(profileDir, "data", "LiteLoader", "config.json"), "utf8"),
      );
      assert.deepEqual(llCfg.deleting_plugins["sample-ext"], {
        delete_self: true,
        delete_data: true,
        remove_data: true,
      });

      // Immediate remove deletes plugin dir safely
      mkdirSync(join(profileDir, "data", "sample-ext"), { recursive: true });
      const removed = removePlugin("sample-ext", { profile: profileDir, deleteData: true, immediate: true });
      assert.equal(removed.action, "removed");
      assert.equal(existsSync(join(profileDir, "plugins", "sample-ext")), false);
      assert.equal(existsSync(join(profileDir, "data", "sample-ext")), false);
      assert.equal(err.length, 0);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("hardens zip validation (NUL, symlink, 9-col unzip -Z -l, fail-closed, size cap) and ancestor-canonicalized isStrictChildPath", async () => {
    const fs = await import("node:fs");
    const tempDir = mkdtempSync(join(tmpdir(), "y7nt-cli-zip-hard-"));
    try {
      const dest = join(tempDir, "extract");
      assert.throws(() => validateZipEntryName("foo\0bar.js", dest), /Unsafe zip entry/);
      assert.throws(() => validateZipEntryName("../escape.js", dest), /Unsafe zip entry/);
      assert.throws(() => validateZipEntryName("C:\\evil.js", dest), /Unsafe zip entry/);
      assert.throws(() => validateZipEntryName("/etc/passwd", dest), /Unsafe zip entry/);
      assert.doesNotThrow(() => validateZipEntryName("pkg/index.js", dest));

      // Valid 9-column unzip -Z -l output passes
      const validOut = [
        "Archive:  demo.zip",
        "Zip file size: 1234 bytes, number of entries: 2",
        "-rw-r--r--  3.0 unx      123 tx defN 26-Dec-31 17:00 demo/manifest.json",
        "-rw-r--r--  3.0 unx      456 tx defN 26-Dec-31 17:00 demo/index.js",
        "2 files, 579 bytes uncompressed, 300 bytes compressed:  48.2%",
      ].join("\n");
      assert.doesNotThrow(() => inspectUnzipListOutput(validOut, dest));

      // Symlink entry rejected
      const symlinkOut =
        "lrwxrwxrwx  3.0 unx       10 tx stor 26-Dec-31 17:00 demo/link -> /etc/passwd";
      assert.throws(() => inspectUnzipListOutput(symlinkOut, dest), /symlink/i);

      // Unparseable entry line fails closed
      assert.throws(
        () => inspectUnzipListOutput("weird garbage entry line", dest),
        /fail-closed/i,
      );

      // Oversized archive rejected
      const hugeOut =
        "-rw-r--r--  3.0 unx 300000000 bx defN 26-Dec-31 17:00 demo/huge.bin";
      assert.throws(() => inspectUnzipListOutput(hugeOut, dest), /maximum uncompressed size/i);

      // Symlinked/junctioned parent with non-existent child resolves via nearest existing ancestor
      const realPlugins = join(tempDir, "real-plugins");
      const linkPlugins = join(tempDir, "link-plugins");
      mkdirSync(realPlugins, { recursive: true });
      fs.symlinkSync(realPlugins, linkPlugins, process.platform === "win32" ? "junction" : "dir");
      assert.equal(isStrictChildPath(linkPlugins, join(linkPlugins, "future-plugin")), true);
      assert.equal(isStrictChildPath(linkPlugins, join(linkPlugins, "..", "outside")), false);
      assert.equal(isStrictChildPath(linkPlugins, join(linkPlugins, "bad\0name")), false);

      // Windows PowerShell zip extraction rejects Unix symlink entries (ExternalAttributes mode 0xA000)
      if (process.platform === "win32") {
        const symZip = join(tempDir, "sym.zip");
        const ps = [
          "Add-Type -AssemblyName System.IO.Compression.FileSystem",
          "$z = [System.IO.Compression.ZipFile]::Open($env:T_ZIP, 'Create')",
          "$e = $z.CreateEntry('evil-link')",
          "$e.ExternalAttributes = [int](0xA1FF -shl 16)",
          "$w = New-Object System.IO.StreamWriter($e.Open())",
          "$w.Write('/etc/passwd'); $w.Dispose(); $z.Dispose()",
        ].join("\n");
        const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", ps], {
          env: { ...process.env, T_ZIP: symZip },
          encoding: "utf8",
        });
        assert.equal(r.status, 0, r.stderr);
        const profile = join(tempDir, "profile");
        assert.throws(() => installPlugin(symZip, { profile }), /symlink/i);
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("cli/profile-paths", () => {
  it("prefers configs/ and logs/ over data/ fallback in doctor & status and redacts nested router.token", async () => {
    const profileDir = mkdtempSync(join(tmpdir(), "y7nt-cli-paths-"));
    try {
      mkdirSync(join(profileDir, "data"), { recursive: true });
      writeFileSync(
        join(profileDir, "data", "y7nt-runtime.json"),
        JSON.stringify({
          pid: 1111,
          securityProfile: "bot",
          router: { url: "http://127.0.0.1:19999", port: 19999, token: "LEGACY_SECRET_TOKEN" },
        }),
        "utf8",
      );
      writeFileSync(
        join(profileDir, "data", "y7nt-config.json"),
        JSON.stringify({ securityProfile: "bot", perfBoost: false }),
        "utf8",
      );
      writeFileSync(
        join(profileDir, "data", "y7nt-boot.log"),
        "2026-12-31T09:00:00.000Z [INFO] legacy log\n",
        "utf8",
      );

      // With only data/ present, doctor & status fall back to data/
      const docFallback = runDoctor({ profile: profileDir });
      assert.equal(docFallback.paths.configSource, "data");
      assert.equal(docFallback.paths.runtimeSource, "data");
      assert.equal(docFallback.paths.bootLogSource, "data");
      assert.equal(docFallback.paths.runtimePath, join(profileDir, "data", "y7nt-runtime.json"));

      const statusFallback = await collectStatus({ profile: profileDir });
      assert.equal(statusFallback.runtime.source, "data");
      assert.equal(statusFallback.securityProfile, "bot");
      assert.equal(statusFallback.router.hasToken, true);
      assert.equal(JSON.stringify(statusFallback).includes("LEGACY_SECRET_TOKEN"), false);

      // Now add configs/ and logs/: they MUST win over data/
      mkdirSync(join(profileDir, "configs"), { recursive: true });
      mkdirSync(join(profileDir, "logs"), { recursive: true });
      writeFileSync(
        join(profileDir, "configs", "y7nt-runtime.json"),
        JSON.stringify({
          pid: 2222,
          securityProfile: "safe",
          router: { url: "", port: 0, token: "NEW_SECRET_TOKEN" },
        }),
        "utf8",
      );
      writeFileSync(
        join(profileDir, "configs", "y7nt-config.json"),
        JSON.stringify({ securityProfile: "safe", perfBoost: true }),
        "utf8",
      );
      writeFileSync(
        join(profileDir, "logs", "y7nt-boot.log"),
        "2026-12-31T09:01:00.000Z [INFO] live log\n",
        "utf8",
      );

      const docLive = runDoctor({ profile: profileDir });
      assert.equal(docLive.paths.configSource, "configs");
      assert.equal(docLive.paths.runtimeSource, "configs");
      assert.equal(docLive.paths.bootLogSource, "logs");
      assert.equal(docLive.paths.runtimePath, join(profileDir, "configs", "y7nt-runtime.json"));
      assert.equal(docLive.paths.bootLogPath, join(profileDir, "logs", "y7nt-boot.log"));

      const statusLive = await collectStatus({ profile: profileDir });
      assert.equal(statusLive.runtime.source, "configs");
      assert.equal(statusLive.runtime.pid, 2222);
      assert.equal(statusLive.securityProfile, "safe");
      assert.equal(statusLive.router.configured, false);
      assert.equal(JSON.stringify(statusLive).includes("NEW_SECRET_TOKEN"), false);
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

describe("cli/config", () => {
  it("supports list/get/set/reset, validates keys & types, reads data/ fallback, writes atomically to configs/, and warns on bot profile", async () => {
    const profileDir = mkdtempSync(join(tmpdir(), "y7nt-cli-config-"));
    try {
      const out = [];
      const err = [];
      const io = { stdout: (l) => out.push(l), stderr: (l) => err.push(l) };

      // Empty profile is read-only and returns safe defaults
      const initial = listConfig({ profile: profileDir });
      assert.equal(initial.sourceLocation, "none");
      assert.deepEqual(initial.values, {
        securityProfile: "safe",
        perfBoost: true,
        autoThrottleSlowPlugins: true,
        rendererCssBoost: false,
        autoMigrateOnUpdate: true,
      });
      assert.equal(existsSync(join(profileDir, "configs")), false);

      // Legacy data/ fallback is read cleanly
      mkdirSync(join(profileDir, "data"), { recursive: true });
      writeFileSync(
        join(profileDir, "data", "y7nt-config.json"),
        JSON.stringify({ perfBoost: false, securityProfile: "safe" }),
        "utf8",
      );
      assert.equal(getConfigValue("perfBoost", { profile: profileDir }).value, false);
      assert.equal(getConfigValue("perfBoost", { profile: profileDir }).source, "file");
      assert.equal(listConfig({ profile: profileDir }).sourceLocation, "data");

      // Strict allowlist and type validation
      assert.throws(() => getConfigValue("unknownKey", { profile: profileDir }), /Unknown config key/);
      assert.throws(() => setConfigValue("unknownKey", true, { profile: profileDir }), /Unknown config key/);
      assert.throws(() => setConfigValue("securityProfile", "unsafe", { profile: profileDir }), /Invalid value/);
      assert.throws(() => setConfigValue("perfBoost", "maybe", { profile: profileDir }), /Invalid value/);

      // Setting securityProfile to "bot" writes to configs/ and emits explicit warning
      const setCode = await runCli(
        ["config", "set", "securityProfile", "bot", "--profile", profileDir, "--json"],
        io,
      );
      assert.equal(setCode, 0);
      assert.ok(err.some((l) => /WARNING.*bot/i.test(l)), "must warn on stderr when switching to bot");
      const setJson = JSON.parse(out.join("\n"));
      assert.equal(setJson.previousValue, "safe");
      assert.equal(setJson.value, "bot");
      assert.equal(setJson.warnings.length, 1);
      assert.equal(setJson.migratedFrom, join(profileDir, "data", "y7nt-config.json"));
      assert.equal(existsSync(join(profileDir, "configs", "y7nt-config.json")), true);

      // Preserved previous value from data/ fallback during write to configs/
      assert.equal(getConfigValue("perfBoost", { profile: profileDir }).value, false);

      // Set boolean via CLI
      out.length = 0;
      err.length = 0;
      assert.equal(await runCli(["config", "set", "rendererCssBoost", "true", "--profile", profileDir], io), 0);
      assert.equal(getConfigValue("rendererCssBoost", { profile: profileDir }).value, true);

      // Get via CLI
      out.length = 0;
      assert.equal(await runCli(["config", "get", "rendererCssBoost", "--profile", profileDir], io), 0);
      assert.equal(out[0], "true");

      // Invalid key via CLI returns exit 1
      assert.equal(await runCli(["config", "set", "evilKey", "1", "--profile", profileDir], io), 1);

      // Single-key reset
      const partialReset = resetConfig("rendererCssBoost", { profile: profileDir });
      assert.equal(partialReset.values.rendererCssBoost, false);
      assert.equal(partialReset.values.securityProfile, "bot");

      // Full reset
      out.length = 0;
      assert.equal(await runCli(["config", "reset", "--profile", profileDir, "--json"], io), 0);
      const resetJson = JSON.parse(out.join("\n"));
      assert.deepEqual(resetJson.values, {
        securityProfile: "safe",
        perfBoost: true,
        autoThrottleSlowPlugins: true,
        rendererCssBoost: false,
        autoMigrateOnUpdate: true,
      });
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

describe("cli/logs", () => {
  it("reads tail with --lines and --level filter, prefers logs/ over data/, parses both timestamp styles, and redacts secrets before output", async () => {
    const profileDir = mkdtempSync(join(tmpdir(), "y7nt-cli-logs-"));
    try {
      const s1 = "BEARER_SECRET_ALPHA_111";
      const s2 = "JSON_SECRET_BETA_222";
      const s3 = "QUERY_SECRET_GAMMA_333";
      const s4 = "AUTH_HEADER_DELTA_444";

      // Test redactLogLine directly
      assert.equal(redactLogLine(`Authorization: Bearer ${s1}`).includes(s1), false);
      assert.equal(redactLogLine(`{"token":"${s2}"}`).includes(s2), false);
      assert.equal(redactLogLine(`http://127.0.0.1:8080/ws?token=${s3}&ok=1`).includes(s3), false);
      assert.equal(redactLogLine(`authorization: Basic ${s4}`).includes(s4), false);

      // Missing log file
      const missing = readBootLogs({ profile: profileDir });
      assert.equal(missing.found, false);
      assert.equal(missing.entries.length, 0);

      // data/ fallback works
      mkdirSync(join(profileDir, "data"), { recursive: true });
      writeFileSync(
        join(profileDir, "data", "y7nt-boot.log"),
        "2026-12-31T08:00:00.000Z [INFO] from data fallback\n",
        "utf8",
      );
      const fallback = readBootLogs({ profile: profileDir });
      assert.equal(fallback.sourceLocation, "data");
      assert.equal(fallback.entries[0].message, "from data fallback");

      // logs/ wins over data/
      mkdirSync(join(profileDir, "logs"), { recursive: true });
      const logLines = [
        `[2026-12-31T09:00:01.000Z] [INFO] boot ok Bearer ${s1}`,
        `2026-12-31T09:00:02.000Z [WARN] payload {"token":"${s2}","ok":true}`,
        `2026-12-31T09:00:03.000Z [ERROR] connect failed url=http://127.0.0.1/api?token=${s3}&v=1`,
        `[2026-12-31T09:00:04.000Z] [ERROR] header authorization: ${s4}`,
        `2026-12-31T09:00:05.000Z [INFO] ready`,
        `2026-12-31T09:00:06.000Z [INFO] idle`,
      ];
      writeFileSync(join(profileDir, "logs", "y7nt-boot.log"), `${logLines.join("\n")}\n`, "utf8");

      const out = [];
      const err = [];
      const io = { stdout: (l) => out.push(l), stderr: (l) => err.push(l) };

      // Tail --lines 2
      assert.equal(await runCli(["logs", "--profile", profileDir, "--lines", "2", "--json"], io), 0);
      const tailJson = JSON.parse(out.join("\n"));
      assert.equal(tailJson.sourceLocation, "logs");
      assert.equal(tailJson.totalMatched, 6);
      assert.equal(tailJson.entries.length, 2);
      assert.equal(tailJson.entries[0].message, "ready");
      assert.equal(tailJson.entries[1].message, "idle");

      // Filter --level ERROR + tail --lines 10 returns both errors redacted
      out.length = 0;
      assert.equal(
        await runCli(["logs", "--profile", profileDir, "--level", "ERROR", "--lines", "10", "--json"], io),
        0,
      );
      const errJsonRaw = out.join("\n");
      assert.equal(errJsonRaw.includes(s3), false);
      assert.equal(errJsonRaw.includes(s4), false);
      const errJson = JSON.parse(errJsonRaw);
      assert.equal(errJson.entries.length, 2);
      assert.equal(errJson.entries[0].level, "ERROR");
      assert.ok(errJson.entries[0].message.includes("[REDACTED]"));

      // Human-readable output never leaks any secret
      out.length = 0;
      assert.equal(await runCli(["logs", "--profile", profileDir], io), 0);
      const textOut = out.join("\n");
      for (const secret of [s1, s2, s3, s4]) {
        assert.equal(textOut.includes(secret), false, `secret leaked in logs text output: ${secret}`);
      }

      // Lines cap works
      const capped = readBootLogs({ profile: profileDir, lines: 999999 });
      assert.equal(capped.limit, MAX_LOG_LINES);

      // Invalid flags return exit 1
      assert.equal(await runCli(["logs", "--profile", profileDir, "--level", "NOPE"], io), 1);
      assert.equal(await runCli(["logs", "--profile", profileDir, "--lines", "0"], io), 1);
      assert.equal(await runCli(["logs", "--profile", profileDir, "--lines"], io), 1);
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

describe("cli/plugin-audit", () => {
  it("performs strictly read-only compatibility & perf-risk scan across manifests, slugs, deps, cycles, duplicates, thumbnail alias, native/wasm, and JS risk patterns", async () => {
    const profileDir = mkdtempSync(join(tmpdir(), "y7nt-cli-audit-"));
    const pluginsDir = join(profileDir, "plugins");
    mkdirSync(join(profileDir, "data", "LiteLoader"), { recursive: true });
    writeFileSync(
      join(profileDir, "data", "LiteLoader", "config.json"),
      JSON.stringify({ enable_plugins: true, disabled_plugins: ["dep-off"] }),
      "utf8",
    );

    const mk = (dirName, manifest, files = {}) => {
      const dir = join(pluginsDir, dirName);
      mkdirSync(dir, { recursive: true });
      if (manifest !== null) {
        writeFileSync(
          join(dir, "manifest.json"),
          typeof manifest === "string" ? manifest : JSON.stringify(manifest),
          "utf8",
        );
      }
      for (const [rel, content] of Object.entries(files)) {
        const target = join(dir, rel);
        mkdirSync(join(target, ".."), { recursive: true });
        writeFileSync(target, content, "utf8");
      }
    };

    try {
      // 1. Clean valid v4 plugin
      mk("clean-v4", {
        manifest_version: 4,
        slug: "clean-v4",
        name: "Clean V4",
        version: "1.0.0",
        type: "extension",
      }, { "main.js": "export const ok = true;\n" });

      // 2. Risky plugin with thumbnail alias, native/wasm, and all JS risk patterns
      mk("risky-plugin", {
        manifest_version: 4,
        slug: "risky-plugin",
        name: "Risky Plugin",
        version: "2.1.0",
        type: "extension",
        thumbnail: "assets/thumb.png",
        dependencies: ["missing-dep", "dep-off"],
      }, {
        "assets/thumb.png": "png",
        "native/addon.node": "fake",
        "wasm/engine.wasm": "fake",
        "main.js": [
          'const e = require.cache["electron"];',
          "webContents._events.foo = [];",
          "function onLogin(uid) { return uid; }",
        ].join("\n"),
        "renderer.js": [
          "ipcRenderer.sendSync('sync-chan');",
          "setInterval(() => {}, 1000);",
          "const app = el.__vue_app__;",
        ].join("\n"),
      });

      // 3. Disabled dependency
      mk("dep-off", {
        manifest_version: 4,
        slug: "dep-off",
        name: "Disabled Dep",
        version: "0.1.0",
      });

      // 4. Cycle A <-> B
      mk("cycle-a", {
        manifest_version: 4,
        slug: "cycle-a",
        name: "Cycle A",
        version: "1.0.0",
        dependencies: ["cycle-b"],
      });
      mk("cycle-b", {
        manifest_version: 4,
        slug: "cycle-b",
        name: "Cycle B",
        version: "1.0.0",
        dependencies: ["cycle-a"],
      });

      // 5. Duplicate slug across two dirs + invalid v4 / unsafe slug
      mk("dup-dir-1", { manifest_version: 4, slug: "same-slug", name: "Dup 1", version: "1.0.0" });
      mk("dup-dir-2", { manifest_version: 4, slug: "same-slug", name: "Dup 2", version: "1.0.0" });
      mk("bad-slug-dir", { manifest_version: 3, slug: "../bad", name: "Bad", version: "0.0.1" });

      // 6. Native Y7NT Manifest vNext plugin (manifestVersion: 2)
      mk("native-vnext", {
        manifestVersion: 2,
        id: "native-vnext",
        name: "Native vNext",
        version: "0.1.0",
        category: "privacy",
      }, { "index.mjs": "export function activate() {}\n" });

      const out = [];
      const err = [];
      const io = { stdout: (l) => out.push(l), stderr: (l) => err.push(l) };

      const code = await runCli(["plugin", "audit", "--profile", profileDir, "--json"], io);
      assert.equal(code, 0);
      assert.equal(err.length, 0);
      const report = JSON.parse(out.join("\n"));
      assert.equal(report.readOnly, true);
      assert.equal(report.summary.totalPlugins, 9);
      assert.equal(report.summary.disabled, 1);
      assert.equal(report.summary.validManifestVNext, 1);
      assert.equal(report.summary.validManifestV4, 7);
      assert.equal(report.summary.nativeAddonPlugins, 1);
      assert.equal(report.summary.wasmPlugins, 1);
      assert.deepEqual(report.summary.duplicateSlugs, ["same-slug"]);
      assert.equal(report.summary.dependencyCycles.length, 1);

      const clean = report.plugins.find((p) => p.dirName === "clean-v4");
      assert.equal(clean.status, "ok");
      assert.equal(clean.pluginFormat, "v4");
      assert.equal(clean.manifestValid, true);

      const vnext = report.plugins.find((p) => p.dirName === "native-vnext");
      assert.equal(vnext.status, "ok");
      assert.equal(vnext.pluginFormat, "vnext");
      assert.equal(vnext.manifestValid, true);
      assert.equal(vnext.slug, "native-vnext");

      const risky = report.plugins.find((p) => p.dirName === "risky-plugin");
      assert.equal(risky.risks.sendSync, 1);
      assert.equal(risky.risks.setInterval, 1);
      assert.equal(risky.risks.requireCacheElectron, 1);
      assert.equal(risky.risks.webContentsEvents, 1);
      assert.equal(risky.risks.onLogin, 1);
      assert.equal(risky.risks.vueHooks, 1);
      assert.ok(risky.findings.some((f) => f.code === "thumbnail-alias"));
      assert.ok(risky.findings.some((f) => f.code === "dep-missing"));
      assert.ok(risky.findings.some((f) => f.code === "dep-disabled"));
      assert.ok(risky.findings.some((f) => f.code === "native-node-addon"));
      assert.ok(risky.findings.some((f) => f.code === "wasm-module"));

      const bad = report.plugins.find((p) => p.dirName === "bad-slug-dir");
      assert.equal(bad.manifestValid, false);
      assert.equal(bad.status, "error");
      assert.ok(bad.findings.some((f) => f.code === "unsafe-slug"));
      assert.ok(bad.findings.some((f) => f.code === "manifest-not-v4"));

      // Human-readable table output works cleanly
      out.length = 0;
      assert.equal(await runCli(["plugin", "audit", "--profile", profileDir], io), 0);
      const table = out.join("\n");
      assert.ok(table.includes("Y7NT Plugin Audit (read-only)"));
      assert.ok(table.includes("1 vNext, 7 valid v4"));
      assert.ok(table.includes("native-vnext"));
      assert.ok(table.includes("risky-plugin"));
      assert.ok(table.includes("same-slug"));
      assert.ok(table.includes("Cycles"));

      // Direct API matches
      const direct = auditPlugins({ profile: profileDir });
      assert.equal(direct.summary.totalPlugins, 9);
      assert.equal(direct.summary.validManifestVNext, 1);
      assert.equal(direct.summary.validManifestV4, 7);
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

describe("cli/m1-permissions-and-official-install", () => {
  function buildStoredZipBuffer(entries) {
    // Pure-Node minimal stored ZIP builder for offline SHA-256 registry tests
    const crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      crcTable[n] = c >>> 0;
    }
    const crc32 = (buf) => {
      let c = 0xffffffff;
      for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
      return (c ^ 0xffffffff) >>> 0;
    };
    const localParts = [];
    const centralParts = [];
    let offset = 0;
    for (const [name, content] of entries) {
      const nameBuf = Buffer.from(name, "utf8");
      const dataBuf = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
      const crc = crc32(dataBuf);
      const local = Buffer.alloc(30 + nameBuf.length);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(dataBuf.length, 18);
      local.writeUInt32LE(dataBuf.length, 22);
      local.writeUInt16LE(nameBuf.length, 26);
      nameBuf.copy(local, 30);
      localParts.push(local, dataBuf);

      const central = Buffer.alloc(46 + nameBuf.length);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(20, 4);
      central.writeUInt16LE(20, 6);
      central.writeUInt32LE(crc, 16);
      central.writeUInt32LE(dataBuf.length, 20);
      central.writeUInt32LE(dataBuf.length, 24);
      central.writeUInt16LE(nameBuf.length, 28);
      central.writeUInt32LE(offset, 42);
      nameBuf.copy(central, 46);
      centralParts.push(central);
      offset += local.length + dataBuf.length;
    }
    const cdBuf = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...localParts, cdBuf, eocd]);
  }

  it("evaluates, grants, re-approves, and revokes vNext permissions atomically and reports dual-track counts in list/status/doctor", async () => {
    const profileDir = mkdtempSync(join(tmpdir(), "y7nt-cli-perm-"));
    const out = [];
    const err = [];
    const io = { stdout: (l) => out.push(l), stderr: (l) => err.push(l) };
    try {
      // 1. Safe vNext plugin (Tier 0)
      mkdirSync(join(profileDir, "plugins", "safe-vnext"), { recursive: true });
      writeFileSync(
        join(profileDir, "plugins", "safe-vnext", "manifest.json"),
        JSON.stringify({
          manifestVersion: 2,
          id: "safe-vnext",
          name: "Safe vNext",
          version: "1.0.0",
          permissions: ["fs:plugin-data"],
        }),
        "utf8",
      );
      // 2. Kernel vNext plugin (Tier 2)
      mkdirSync(join(profileDir, "plugins", "bot-vnext"), { recursive: true });
      writeFileSync(
        join(profileDir, "plugins", "bot-vnext", "manifest.json"),
        JSON.stringify({
          manifestVersion: 2,
          id: "bot-vnext",
          name: "Bot vNext",
          version: "1.0.0",
          securityProfile: "bot",
          permissions: ["router:http"],
        }),
        "utf8",
      );
      // 3. Legacy v4 plugin
      mkdirSync(join(profileDir, "plugins", "legacy-v4"), { recursive: true });
      writeFileSync(
        join(profileDir, "plugins", "legacy-v4", "manifest.json"),
        JSON.stringify({
          manifest_version: 4,
          slug: "legacy-v4",
          name: "Legacy v4",
          version: "2.0.0",
          type: "extension",
        }),
        "utf8",
      );

      // Safe plugin is auto-approved
      const safeEval = getPluginPermissions("safe-vnext", { profile: profileDir });
      assert.equal(safeEval.tier, "safe");
      assert.equal(safeEval.status, "approved");

      // Bot plugin requires Tier 2 native:service + router:http
      assert.equal(await runCli(["plugin", "permissions", "bot-vnext", "--profile", profileDir, "--json"], io), 0);
      const botPending = JSON.parse(out.join("\n"));
      assert.equal(botPending.tier, "kernel");
      assert.equal(botPending.status, "pending-approval");
      assert.ok(botPending.missing.includes("native:service"));
      assert.ok(botPending.missing.includes("router:http"));

      // Grant emits explicit Tier 2 warning
      out.length = 0;
      err.length = 0;
      assert.equal(await runCli(["plugin", "grant", "bot-vnext", "--all", "--profile", profileDir, "--json"], io), 0);
      const grantRes = JSON.parse(out.join("\n"));
      assert.equal(grantRes.tier, "kernel");
      assert.ok(err.some((l) => l.includes("KERNEL")));
      assert.equal(getPluginPermissions("bot-vnext", { profile: profileDir }).status, "approved");

      // Upgrade manifest with a new permission -> pending-reapproval
      writeFileSync(
        join(profileDir, "plugins", "bot-vnext", "manifest.json"),
        JSON.stringify({
          manifestVersion: 2,
          id: "bot-vnext",
          name: "Bot vNext",
          version: "1.1.0",
          securityProfile: "bot",
          permissions: ["router:http", "network:external"],
        }),
        "utf8",
      );
      const reEval = getPluginPermissions("bot-vnext", { profile: profileDir });
      assert.equal(reEval.status, "pending-reapproval");
      assert.deepEqual(reEval.addedSinceGrant, ["network:external"]);

      // Dual-track list/status/doctor report both vNext and v4 + active kernel grant count
      const list = listPlugins({ profile: profileDir });
      assert.equal(list.plugins.filter((p) => p.pluginFormat === "vnext").length, 2);
      assert.equal(list.plugins.filter((p) => p.pluginFormat === "v4").length, 1);
      assert.equal(list.grants.kernelGrants, 1);
      assert.deepEqual(list.grants.kernelGrantIds, ["bot-vnext"]);

      const st = await collectStatus({ profile: profileDir });
      assert.equal(st.plugins.vnext, 2);
      assert.equal(st.plugins.v4, 1);
      assert.equal(st.plugins.kernelGrants, 1);

      out.length = 0;
      assert.equal(await runCli(["doctor", "--profile", profileDir, "--json"], io), 0);
      const doc = JSON.parse(out.join("\n"));
      assert.equal(doc.plugins.vnext, 2);
      assert.equal(doc.plugins.v4, 1);
      assert.equal(doc.plugins.kernelGrants, 1);

      // Revoke single perm keeps remaining grant -> pending-reapproval; then revoke all -> pending-approval
      const revOne = revokePluginPermissions("bot-vnext", { profile: profileDir, perm: "router:http" });
      assert.deepEqual(revOne.changedPermissions, ["router:http"]);
      assert.equal(getPluginPermissions("bot-vnext", { profile: profileDir }).status, "pending-reapproval");
      const revAll = revokePluginPermissions("bot-vnext", { profile: profileDir, all: true });
      assert.deepEqual(revAll.granted, []);
      assert.equal(getPluginPermissions("bot-vnext", { profile: profileDir }).status, "pending-approval");

      // Legacy v4 plugin returns neutral v4-legacy / not-applicable (never claims "safe"/"approved")
      out.length = 0;
      assert.equal(await runCli(["plugin", "permissions", "legacy-v4", "--profile", profileDir, "--json"], io), 0);
      const v4Perm = JSON.parse(out.join("\n"));
      assert.equal(v4Perm.tier, "v4-legacy");
      assert.equal(v4Perm.status, "not-applicable");
      out.length = 0;
      assert.equal(await runCli(["plugin", "permissions", "legacy-v4", "--profile", profileDir], io), 0);
      assert.ok(out.join("\n").includes("v4-legacy"));
      assert.equal(out.join("\n").includes("safe (Tier 0)"), false);

      // Safe vNext plugin text output uses 标准权限（无需额外授权）
      out.length = 0;
      assert.equal(await runCli(["plugin", "permissions", "safe-vnext", "--profile", profileDir], io), 0);
      assert.ok(out.join("\n").includes("标准权限（无需额外授权）"));

      // Granting Tier 0 plugin without --perm does not write empty grant or require restart
      const safeGrant = grantPluginPermissions("safe-vnext", { profile: profileDir, all: true });
      assert.deepEqual(safeGrant.changedPermissions, []);
      assert.equal(safeGrant.requiresRestart, false);

      // Nonexistent revoke --all and grant --perm fail cleanly with { ok: false, error } and exit 1
      out.length = 0;
      assert.equal(await runCli(["plugin", "revoke", "nonexistent", "--all", "--profile", profileDir, "--json"], io), 1);
      const revErr = JSON.parse(out.join("\n"));
      assert.equal(revErr.ok, false);
      assert.match(revErr.error, /not found/i);

      out.length = 0;
      assert.equal(await runCli(["plugin", "grant", "nonexistent", "--perm", "router:http", "--profile", profileDir, "--json"], io), 1);
      const grantErr = JSON.parse(out.join("\n"));
      assert.equal(grantErr.ok, false);
      assert.match(grantErr.error, /not found/i);

      // Traversal ID rejected
      assert.throws(() => grantPluginPermissions("../evil", { profile: profileDir, perm: "router:http" }));
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("installs official/<id> with strict SHA-256 verification and rewrites mirrors safely", async () => {
    const http = await import("node:http");
    const crypto = await import("node:crypto");
    const profileDir = mkdtempSync(join(tmpdir(), "y7nt-cli-official-"));

    const manifestJson = JSON.stringify({
      manifestVersion: 2,
      id: "demo-official",
      name: "Demo Official",
      version: "0.3.0",
      permissions: ["network:external"],
    });
    const zipBuf = buildStoredZipBuffer([
      ["demo-official-0.3.0/manifest.json", manifestJson],
      ["demo-official-0.3.0/index.mjs", "export function activate() {}\n"],
    ]);
    const validSha = crypto.createHash("sha256").update(zipBuf).digest("hex");

    let mode = "valid";
    const server = http.createServer((req, res) => {
      if (req.url === "/registry.json") {
        const addr = server.address();
        const sha = mode === "bad-sha" ? "0".repeat(64) : mode === "missing-sha" ? "" : validSha;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          schemaVersion: 1,
          plugins: [{
            id: "demo-official",
            version: "0.3.0",
            zipUrl: `http://127.0.0.1:${addr.port}/demo.zip`,
            sha256: sha,
          }],
        }));
        return;
      }
      if (req.url === "/demo.zip") {
        res.writeHead(200, { "content-type": "application/zip" });
        res.end(zipBuf);
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const regUrl = `http://127.0.0.1:${addr.port}/registry.json`;

    try {
      // Mirror preset keys and GitHub host rewriting without double-prefixing
      assert.equal(applyMirrorPrefix("https://github.com/psenY/Y7NT-Plugins/releases/download/v0.1.0/a.zip", "gh-proxy"), "https://gh-proxy.com/https://github.com/psenY/Y7NT-Plugins/releases/download/v0.1.0/a.zip");
      assert.equal(applyMirrorPrefix("https://gh-proxy.com/https://github.com/psenY/Y7NT-Plugins/releases/download/v0.1.0/a.zip", "gh-proxy"), "https://gh-proxy.com/https://github.com/psenY/Y7NT-Plugins/releases/download/v0.1.0/a.zip");
      assert.equal(applyMirrorPrefix("https://codeload.github.com/a/b/zip/main", "ghfast"), "https://ghfast.top/https://codeload.github.com/a/b/zip/main");
      assert.equal(applyMirrorPrefix("https://objects.githubusercontent.com/a/b.zip", "ghproxy-net"), "https://ghproxy.net/https://objects.githubusercontent.com/a/b.zip");
      assert.equal(
        applyMirrorPrefix("https://github.com/psenY/Y7NT-Plugins/releases/download/v0.1.0/a.zip", "https://ghproxy.example"),
        "https://ghproxy.example/https://github.com/psenY/Y7NT-Plugins/releases/download/v0.1.0/a.zip",
      );
      assert.equal(applyMirrorPrefix(regUrl, "https://ghproxy.example/"), regUrl);
      assert.throws(() => applyMirrorPrefix("file:///etc/passwd", "https://ghproxy.example/"));
      assert.throws(() => applyMirrorPrefix("https://github.com/a/b.zip", "http://public.example/"));

      // Missing SHA-256 fails closed
      mode = "missing-sha";
      await assert.rejects(
        () => installOfficialPlugin("official/demo-official", { profile: profileDir, registry: regUrl }),
        /missing a valid SHA-256/,
      );

      // Tampered SHA-256 fails closed
      mode = "bad-sha";
      await assert.rejects(
        () => installOfficialPlugin("official/demo-official", { profile: profileDir, registry: regUrl }),
        /SHA-256 verification failed/,
      );

      // Valid SHA-256 succeeds and emits Tier 1 permission reminder
      mode = "valid";
      const out = [];
      const err = [];
      const code = await runCli(
        ["plugin", "install", "official/demo-official", "--registry", regUrl, "--profile", profileDir, "--json"],
        { stdout: (l) => out.push(l), stderr: (l) => err.push(l) },
      );
      assert.equal(code, 0, err.join("\n"));
      const parsed = JSON.parse(out.join("\n"));
      assert.equal(parsed.source, "official");
      assert.equal(parsed.sha256, validSha);
      assert.equal(parsed.usedMirror, "direct");
      assert.equal(parsed.permissionTier, "elevated");
      assert.ok(parsed.permissionReminder.includes("network:external"));
      assert.ok(err.some((l) => l.includes("Permission approval required")));
      assert.ok(existsSync(join(profileDir, "plugins", "demo-official", "manifest.json")));

      // Verify autoFallbackMirror via fallbackMirrors against unreachable primary / 5xx proxy
      const origFetch = globalThis.fetch;
      const seenUrls = [];
      globalThis.fetch = async (url) => {
        const s = String(url);
        seenUrls.push(s);
        if (s.startsWith("https://raw.githubusercontent.com/")) {
          return new Response("down", { status: 503 });
        }
        if (s.startsWith("https://gh-proxy.com/https://raw.githubusercontent.com/")) {
          return new Response(
            JSON.stringify({
              schemaVersion: 1,
              plugins: [{
                id: "demo-official",
                version: "0.3.0",
                zipUrl: "https://github.com/psenY/Y7NT-Plugins/releases/download/v0.3.0/demo.zip",
                sha256: validSha,
              }],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (s.startsWith("https://github.com/")) {
          throw new TypeError("direct blocked");
        }
        if (s.startsWith("https://gh-proxy.com/https://github.com/")) {
          return new Response(zipBuf, { status: 200, headers: { "content-type": "application/zip" } });
        }
        return new Response("unexpected", { status: 500 });
      };
      try {
        const fbRes = await installOfficialPlugin("official/demo-official", {
          profile: profileDir,
          mirror: "direct",
          autoFallbackMirror: true,
        });
        assert.equal(fbRes.ok, true);
        assert.equal(fbRes.usedMirror, "gh-proxy");
        assert.equal(seenUrls.length, 4);

        // SHA-256 mismatch must NEVER fall back to another mirror
        const tamperSeen = [];
        globalThis.fetch = async (url) => {
          const s = String(url);
          tamperSeen.push(s);
          if (s.includes("registry.json")) {
            return new Response(
              JSON.stringify({
                schemaVersion: 1,
                plugins: [{
                  id: "demo-official",
                  version: "0.3.0",
                  zipUrl: "https://github.com/psenY/Y7NT-Plugins/releases/download/v0.3.0/demo.zip",
                  sha256: "a".repeat(64),
                }],
              }),
              { status: 200 },
            );
          }
          return new Response(zipBuf, { status: 200 });
        };
        await assert.rejects(
          () =>
            installOfficialPlugin("official/demo-official", {
              profile: profileDir,
              mirror: "direct",
              autoFallbackMirror: true,
            }),
          /SHA-256 verification failed/,
        );
        // Only 1 registry fetch + 1 zip fetch (NO fallback after bad SHA)
        assert.equal(tamperSeen.length, 2);
      } finally {
        globalThis.fetch = origFetch;
      }
    } finally {
      server.close();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("updates installed vNext plugins via mock HTTP with SHA-256 verification, permission escalation notice, up-to-date handling, and missing-ID exit 1", async () => {
    const http = await import("node:http");
    const crypto = await import("node:crypto");
    const profileDir = mkdtempSync(join(tmpdir(), "y7nt-cli-update-"));

    // Verify compareSemver helper
    assert.equal(compareSemver("0.1.0", "0.2.0"), -1);
    assert.equal(compareSemver("0.2.0", "0.2.0"), 0);
    assert.equal(compareSemver("0.3.0", "0.2.0"), 1);
    assert.equal(compareSemver("0.2.0-beta.1", "0.2.0"), -1);
    assert.equal(compareSemver("v1.0.0", "1.0.0"), 0);
    assert.equal(compareSemver("not-semver", "1.0.0"), null);

    // Install v0.1.0 of demo-up (Tier 0) and v0.2.0 of demo-current (already up to date)
    mkdirSync(join(profileDir, "plugins", "demo-up"), { recursive: true });
    writeFileSync(
      join(profileDir, "plugins", "demo-up", "manifest.json"),
      JSON.stringify({
        manifestVersion: 2,
        id: "demo-up",
        name: "Demo Up",
        version: "0.1.0",
        permissions: ["fs:plugin-data"],
      }),
      "utf8",
    );
    writeFileSync(join(profileDir, "plugins", "demo-up", "index.mjs"), "export const v = 1;\n", "utf8");

    mkdirSync(join(profileDir, "plugins", "demo-current"), { recursive: true });
    writeFileSync(
      join(profileDir, "plugins", "demo-current", "manifest.json"),
      JSON.stringify({
        manifestVersion: 2,
        id: "demo-current",
        name: "Demo Current",
        version: "0.2.0",
        permissions: ["ipc:observe"],
      }),
      "utf8",
    );

    // Build v0.2.0 zip that escalates to Tier 1 (network:external) + Tier 2 (native:listener)
    const v2Manifest = JSON.stringify({
      manifestVersion: 2,
      id: "demo-up",
      name: "Demo Up",
      version: "0.2.0",
      permissions: ["fs:plugin-data", "network:external", "native:listener"],
    });
    const v2Zip = buildStoredZipBuffer([
      ["demo-up-0.2.0/manifest.json", v2Manifest],
      ["demo-up-0.2.0/index.mjs", "export const v = 2;\n"],
    ]);
    const validSha = crypto.createHash("sha256").update(v2Zip).digest("hex");

    let mode = "valid";
    const server = http.createServer((req, res) => {
      const addr = server.address();
      if (req.url === "/registry.json") {
        const sha = mode === "bad-sha" ? "f".repeat(64) : validSha;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            schemaVersion: 1,
            plugins: [
              {
                id: "demo-up",
                name: "Demo Up",
                version: "0.2.0",
                zipUrl: `http://127.0.0.1:${addr.port}/demo-up-0.2.0.zip`,
                sha256: sha,
              },
              {
                id: "demo-current",
                name: "Demo Current",
                version: "0.2.0",
                zipUrl: `http://127.0.0.1:${addr.port}/unused.zip`,
                sha256: "0".repeat(64),
              },
            ],
          }),
        );
        return;
      }
      if (req.url === "/demo-up-0.2.0.zip") {
        res.writeHead(200, { "content-type": "application/zip" });
        res.end(v2Zip);
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const regUrl = `http://127.0.0.1:${addr.port}/registry.json`;
    const out = [];
    const err = [];
    const io = { stdout: (l) => out.push(l), stderr: (l) => err.push(l) };

    try {
      // Help lists plugin update & market list
      assert.equal(await runCli(["help"], io), 0);
      const helpText = out.join("\n");
      assert.ok(helpText.includes("y7nt plugin update"));
      assert.ok(helpText.includes("y7nt market list"));

      // Missing plugin ID exits 1
      out.length = 0;
      err.length = 0;
      const missingCode = await runCli(
        ["plugin", "update", "does-not-exist", "--registry", regUrl, "--profile", profileDir],
        io,
      );
      assert.equal(missingCode, 1);
      assert.ok(err.some((l) => l.includes("not installed")));

      // Tampered SHA-256 fails closed and leaves existing v0.1.0 untouched
      mode = "bad-sha";
      out.length = 0;
      err.length = 0;
      const badCode = await runCli(
        ["plugin", "update", "demo-up", "--registry", regUrl, "--profile", profileDir],
        io,
      );
      assert.equal(badCode, 1);
      assert.ok(err.some((l) => l.includes("SHA-256 verification failed")));
      const stillV1 = JSON.parse(readFileSync(join(profileDir, "plugins", "demo-up", "manifest.json"), "utf8"));
      assert.equal(stillV1.version, "0.1.0");

      // Valid update with --all updates demo-up, leaves demo-current up-to-date, and emits 需重新授权 warning
      mode = "valid";
      out.length = 0;
      err.length = 0;
      const okCode = await runCli(
        ["plugin", "update", "--all", "--registry", regUrl, "--profile", profileDir, "--json"],
        io,
      );
      assert.equal(okCode, 0, err.join("\n"));
      const parsed = JSON.parse(out.join("\n"));
      assert.equal(parsed.ok, true);
      assert.equal(parsed.checkedCount, 2);
      assert.equal(parsed.updatedCount, 1);
      assert.equal(parsed.upToDateCount, 1);
      assert.equal(parsed.usedMirror, "direct");

      const updatedItem = parsed.items.find((i) => i.id === "demo-up");
      assert.equal(updatedItem.status, "updated");
      assert.equal(updatedItem.previousVersion, "0.1.0");
      assert.equal(updatedItem.targetVersion, "0.2.0");
      assert.equal(updatedItem.sha256, validSha);
      assert.equal(updatedItem.requiresReapproval, true);
      assert.deepEqual(updatedItem.addedPermissions, ["network:external", "native:listener"]);
      assert.ok(updatedItem.escalationWarning.includes("需重新授权"));
      assert.ok(err.some((l) => l.includes("需重新授权")));

      const currentItem = parsed.items.find((i) => i.id === "demo-current");
      assert.equal(currentItem.status, "up-to-date");

      // On disk version is now 0.2.0
      const nowV2 = JSON.parse(readFileSync(join(profileDir, "plugins", "demo-up", "manifest.json"), "utf8"));
      assert.equal(nowV2.version, "0.2.0");
      assert.equal(readFileSync(join(profileDir, "plugins", "demo-up", "index.mjs"), "utf8"), "export const v = 2;\n");

      // Re-running update reports "already up to date" gracefully
      out.length = 0;
      err.length = 0;
      const upToDateCode = await runCli(
        ["plugin", "update", "--all", "--registry", regUrl, "--profile", profileDir],
        io,
      );
      assert.equal(upToDateCode, 0);
      assert.ok(out.join("\n").toLowerCase().includes("already up to date"));

      // Verify mirror fallback works for plugin update registry check
      const origFetch = globalThis.fetch;
      const seenUrls = [];
      globalThis.fetch = async (url) => {
        const s = String(url);
        seenUrls.push(s);
        if (s.startsWith("https://raw.githubusercontent.com/")) {
          return new Response("down", { status: 503 });
        }
        if (s.startsWith("https://ghfast.top/https://raw.githubusercontent.com/")) {
          return new Response(
            JSON.stringify({
              schemaVersion: 1,
              plugins: [{ id: "demo-up", version: "0.2.0", sha256: validSha, zipUrl: "https://github.com/psenY/Y7NT-Plugins/releases/download/v0.2.0/x.zip" }],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("unexpected", { status: 500 });
      };
      try {
        const fbRes = await updatePlugins({
          id: "demo-up",
          profile: profileDir,
          mirror: "direct",
          autoFallbackMirror: true,
        });
        assert.equal(fbRes.ok, true);
        assert.equal(fbRes.usedMirror, "ghfast");
        assert.equal(fbRes.upToDateCount, 1);
      } finally {
        globalThis.fetch = origFetch;
      }
    } finally {
      server.close();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

describe("cli/market-list", () => {
  it("lists official and community registries with mirror presets, category filter, and no fake safe badges", async () => {
    const officialPayload = {
      schemaVersion: 1,
      plugins: [
        {
          id: "y7nt-devtools",
          name: "开发者工具",
          version: "0.2.0",
          category: "dev",
          securityProfile: "safe",
          permissions: ["ipc:observe"],
          replaces: [],
        },
        {
          id: "y7nt-anti-recall",
          name: "防撤回",
          version: "0.2.0",
          category: "privacy",
          securityProfile: "safe",
          permissions: ["ipc:transform"],
          replaces: ["anti_recall"],
        },
        {
          id: "y7nt-bot-onebot11",
          name: "OneBot v11",
          version: "0.2.0",
          category: "bot",
          securityProfile: "bot",
          permissions: ["native:service", "router:http"],
          replaces: ["OneBotApi-JS"],
        },
      ],
    };

    const communityPayload = [
      {
        slug: "LLOneBot",
        name: "LLOneBot",
        version: "4.0.0",
        type: "extension",
        repo: "LLOneBot/LLOneBot",
        replaces: [],
      },
      {
        name: "Clean Theme",
        repo: "example/clean-theme",
        type: "theme",
        version: "1.2.3",
      },
    ];

    // Direct parser checks
    const parsedOfficial = parseMarketRegistryPayload(officialPayload, "official");
    assert.equal(parsedOfficial.find((p) => p.id === "y7nt-devtools").tier, undefined);
    assert.equal(parsedOfficial.find((p) => p.id === "y7nt-anti-recall").tier, "elevated");
    assert.equal(parsedOfficial.find((p) => p.id === "y7nt-bot-onebot11").tier, "kernel");

    const origFetch = globalThis.fetch;
    const seenUrls = [];
    globalThis.fetch = async (url) => {
      const s = String(url);
      seenUrls.push(s);
      if (s.includes("psenY/Y7NT-Plugins")) {
        return new Response(JSON.stringify(officialPayload), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (s.includes("LiteLoaderQQNT-Plugin-List")) {
        return new Response(JSON.stringify(communityPayload), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const out = [];
    const err = [];
    const io = { stdout: (l) => out.push(l), stderr: (l) => err.push(l) };

    try {
      // 1. Official registry via gh-proxy preset (text output)
      const offCode = await runCli(["market", "list", "--source", "official", "--mirror", "gh-proxy"], io);
      assert.equal(offCode, 0, err.join("\n"));
      const offText = out.join("\n");
      assert.ok(seenUrls.some((u) => u.startsWith("https://gh-proxy.com/https://raw.githubusercontent.com/psenY/Y7NT-Plugins/")));
      assert.ok(offText.includes("Mirror : gh-proxy"));
      assert.ok(offText.includes("y7nt-devtools v0.2.0"));
      assert.ok(offText.includes("y7nt-anti-recall v0.2.0"));
      assert.ok(offText.includes("[tier:elevated]"));
      assert.ok(offText.includes("replaces=[anti_recall]"));
      assert.ok(offText.includes("[tier:kernel]"));
      assert.equal(offText.includes("安全"), false, "must NOT display fake 安全 badge");
      assert.equal(offText.includes("tier:safe"), false, "must NOT display tier:safe badge");

      // 2. Official registry with --category filter + --json
      out.length = 0;
      const catCode = await runCli(
        ["market", "list", "--source", "official", "--mirror", "ghproxy-net", "--category", "privacy", "--json"],
        io,
      );
      assert.equal(catCode, 0);
      const catJson = JSON.parse(out.join("\n"));
      assert.equal(catJson.usedMirror, "ghproxy-net");
      assert.equal(catJson.totalCount, 1);
      assert.equal(catJson.entries[0].id, "y7nt-anti-recall");
      assert.equal(catJson.entries[0].tier, "elevated");
      assert.deepEqual(catJson.entries[0].replaces, ["anti_recall"]);

      // 3. Community registry via ghfast preset
      out.length = 0;
      const comRes = await listMarketPlugins({ source: "community", mirror: "ghfast" });
      assert.equal(comRes.source, "community");
      assert.equal(comRes.usedMirror, "ghfast");
      assert.equal(comRes.totalCount, 2);
      assert.equal(comRes.entries[0].tier, undefined);
      assert.ok(seenUrls.some((u) => u.startsWith("https://ghfast.top/https://raw.githubusercontent.com/LiteLoaderQQNT/")));

      const comCode = await runCli(["market", "list", "--source", "community", "--mirror", "direct", "--json"], io);
      assert.equal(comCode, 0);
      const comJson = JSON.parse(out.join("\n"));
      assert.equal(comJson.usedMirror, "direct");
      assert.equal(comJson.entries.length, 2);

      // 4. Invalid --source exits 1
      err.length = 0;
      assert.equal(await runCli(["market", "list", "--source", "unknown"], io), 1);
      assert.ok(err.some((l) => l.includes("Invalid --source")));
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

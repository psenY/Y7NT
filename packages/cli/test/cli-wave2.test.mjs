import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const cliBundlePath = process.env.Y7NT_CLI_BUNDLE
  ? pathToFileURL(process.env.Y7NT_CLI_BUNDLE).href
  : new URL("../dist/index.mjs", import.meta.url).href;

const {
  BACKUP_SUFFIX,
  LAUNCHER_MARKER,
  collectStatus,
  formatStatusReport,
  getDefaultQqCandidates,
  installOfficialPlugin,
  linkLauncher,
  runCli,
  runSetup,
  unlinkLauncher,
} = await import(cliBundlePath);

function createFakeQqInstall(baseDir, version = "9.9.33-51728", originalLauncher = 'require("./launcher.node");\n') {
  const qqDir = join(baseDir, "QQNT");
  const verDir = join(qqDir, "versions");
  const appDir = join(verDir, version, "resources", "app");
  mkdirSync(join(appDir, "app_launcher"), { recursive: true });
  writeFileSync(
    join(verDir, "config.json"),
    JSON.stringify({ curVersion: version, prevVersion: "9.9.32-50000" }),
    "utf8",
  );
  writeFileSync(join(appDir, "app_launcher", "index.js"), originalLauncher, "utf8");
  return { qqDir, verDir, appDir, launcherPath: join(appDir, "app_launcher", "index.js") };
}

function createZipBufferWithManifest(manifestObj) {
  const tempDir = mkdtempSync(join(tmpdir(), "y7nt-wave2-zip-"));
  try {
    const srcDir = join(tempDir, "pkg");
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(join(srcDir, "manifest.json"), JSON.stringify(manifestObj, null, 2), "utf8");
    const zipPath = join(tempDir, "plugin.zip");
    if (process.platform === "win32") {
      const ps = [
        "$ErrorActionPreference = 'Stop'",
        "Add-Type -AssemblyName System.IO.Compression.FileSystem",
        "[System.IO.Compression.ZipFile]::CreateFromDirectory($env:Z_SRC, $env:Z_OUT)",
      ].join("\n");
      const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", ps], {
        env: { ...process.env, Z_SRC: srcDir, Z_OUT: zipPath },
        encoding: "utf8",
      });
      assert.equal(r.status, 0, r.stderr || r.stdout);
    } else {
      const py = [
        "import os, sys, zipfile",
        "src, out = sys.argv[1], sys.argv[2]",
        "with zipfile.ZipFile(out, 'w') as zf:",
        "    for f in os.listdir(src):",
        "        zf.write(os.path.join(src, f), f)",
      ].join("\n");
      const r = spawnSync("python3", ["-c", py, srcDir, zipPath], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr || r.stdout);
    }
    return readFileSync(zipPath);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe("wave2/link & unlink safety guards", () => {
  it("resolves QQNT root with versions/config.json, rejects missing entry, and guards unlink without --force", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "y7nt-wave2-link-"));
    try {
      const qq = createFakeQqInstall(tempDir);
      const entryPath = join(tempDir, "launcher.cjs");

      // Rejects missing entryPath
      assert.throws(
        () => linkLauncher(qq.qqDir, entryPath),
        /入口文件不存在/,
      );

      // Works directly with QQNT root once entry exists
      writeFileSync(entryPath, "// y7nt launcher\n", "utf8");
      const linked = linkLauncher(qq.qqDir, entryPath, join(tempDir, "profile"));
      assert.equal(linked.launcherPath, qq.launcherPath);
      assert.equal(linked.createdBackup, true);
      assert.equal(
        readFileSync(`${qq.launcherPath}${BACKUP_SUFFIX}`, "utf8"),
        'require("./launcher.node");\n',
      );
      assert.ok(readFileSync(qq.launcherPath, "utf8").includes(LAUNCHER_MARKER));

      // Simulate QQNT auto-update overwriting app_launcher/index.js without LAUNCHER_MARKER
      const updatedQqContent = 'require("./launcher-v2.node");\n';
      writeFileSync(qq.launcherPath, updatedQqContent, "utf8");

      // Refuses to clobber newer QQNT launcher without --force
      assert.throws(
        () => unlinkLauncher(qq.qqDir),
        /--force/,
      );
      assert.equal(readFileSync(qq.launcherPath, "utf8"), updatedQqContent);
      assert.ok(existsSync(`${qq.launcherPath}${BACKUP_SUFFIX}`));

      // Allows restore with { force: true }
      const forced = unlinkLauncher(qq.qqDir, { force: true });
      assert.equal(forced.action, "restored");
      assert.equal(readFileSync(qq.launcherPath, "utf8"), 'require("./launcher.node");\n');
      assert.equal(existsSync(`${qq.launcherPath}${BACKUP_SUFFIX}`), false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("wave2/doctor QQNT auto-detection", () => {
  it("discovers QQNT paths via Windows registry mock + LOCALAPPDATA, Linux Flatpak/usr, and macOS ~/Applications", () => {
    const winCandidates = getDefaultQqCandidates(
      "win32",
      {
        LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local",
        ProgramFiles: "C:\\Program Files",
        "ProgramFiles(x86)": "C:\\Program Files (x86)",
      },
      (key) => {
        if (key.includes("Tencent\\QQNT")) {
          return ["D:\\CustomApps\\QQNT"];
        }
        return [];
      },
    );
    assert.ok(winCandidates.includes("D:\\CustomApps\\QQNT"));
    assert.ok(winCandidates.some((p) => p.includes("AppData\\Local") && p.endsWith("QQNT")));
    assert.ok(winCandidates.includes("C:\\Program Files\\Tencent\\QQNT"));

    const linuxCandidates = getDefaultQqCandidates("linux", { HOME: "/home/alice" });
    assert.ok(linuxCandidates.includes("/opt/QQ"));
    assert.ok(linuxCandidates.includes("/usr/share/qq"));
    assert.ok(linuxCandidates.some((p) => p.includes("flatpak") && p.includes("com.qq.QQ")));

    const darwinCandidates = getDefaultQqCandidates("darwin", { HOME: "/Users/alice" });
    assert.ok(darwinCandidates.includes("/Applications/QQ.app/Contents/Resources/app"));
    assert.ok(darwinCandidates.includes("/Users/alice/Applications/QQ.app/Contents/Resources/app"));
  });
});

describe("wave2/setup & doctor --fix --strict", () => {
  it("runs setup in dry-run and live mode, then doctor --fix after QQNT updates versions/config.json", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "y7nt-wave2-setup-"));
    const out = [];
    const err = [];
    const io = { stdout: (l) => out.push(l), stderr: (l) => err.push(l) };
    try {
      const qq = createFakeQqInstall(tempDir, "9.9.33-51728");
      const profileDir = join(tempDir, "profile");
      const entryPath = join(tempDir, "launcher.cjs");
      writeFileSync(entryPath, "// launcher stub\n", "utf8");

      // Dry-run does not create dirs or touch app_launcher/index.js
      const dry = runSetup({ qqDir: qq.qqDir, profile: profileDir, entry: entryPath, dryRun: true });
      assert.equal(dry.ok, true);
      assert.equal(dry.dryRun, true);
      assert.equal(existsSync(profileDir), false);
      assert.equal(readFileSync(qq.launcherPath, "utf8"), 'require("./launcher.node");\n');

      // Live setup via CLI
      out.length = 0;
      const setupCode = await runCli(
        ["setup", "--qq-dir", qq.qqDir, "--profile", profileDir, "--entry", entryPath, "--json"],
        io,
      );
      assert.equal(setupCode, 0);
      const setupJson = JSON.parse(out.join("\n"));
      assert.equal(setupJson.ok, true);
      assert.ok(existsSync(join(profileDir, "plugins")));
      assert.ok(existsSync(join(profileDir, "data")));
      assert.ok(existsSync(join(profileDir, "configs")));
      assert.ok(existsSync(join(profileDir, "logs")));
      assert.ok(readFileSync(qq.launcherPath, "utf8").includes(LAUNCHER_MARKER));

      // Strict doctor passes when active
      out.length = 0;
      assert.equal(
        await runCli(["doctor", "--qq-dir", qq.qqDir, "--profile", profileDir, "--strict"], io),
        0,
      );

      // Simulate QQNT updating to a new version (unlinked app_launcher/index.js)
      const nextAppDir = join(qq.verDir, "9.9.34-52000", "resources", "app");
      mkdirSync(join(nextAppDir, "app_launcher"), { recursive: true });
      writeFileSync(join(nextAppDir, "app_launcher", "index.js"), 'require("./launcher.node");\n', "utf8");
      writeFileSync(
        join(qq.verDir, "config.json"),
        JSON.stringify({ curVersion: "9.9.34-52000", prevVersion: "9.9.33-51728" }),
        "utf8",
      );

      // Strict doctor fails before --fix
      assert.equal(
        await runCli(["doctor", "--qq-dir", qq.qqDir, "--profile", profileDir, "--strict"], io),
        1,
      );

      // doctor --fix relinks automatically and passes --strict
      out.length = 0;
      const fixCode = await runCli(
        ["doctor", "--qq-dir", qq.qqDir, "--profile", profileDir, "--fix", "--strict", "--entry", entryPath, "--json"],
        io,
      );
      assert.equal(fixCode, 0);
      const fixJson = JSON.parse(out.join("\n"));
      assert.equal(fixJson.readOnly, false);
      assert.ok(fixJson.fixedActions.length > 0);
      assert.ok(readFileSync(join(nextAppDir, "app_launcher", "index.js"), "utf8").includes(LAUNCHER_MARKER));

      // Verify help text is Chinese-first and never uses forbidden phrasing
      out.length = 0;
      assert.equal(await runCli(["--help"], io), 0);
      const helpText = out.join("\n");
      assert.ok(helpText.includes("y7nt setup"));
      assert.ok(helpText.includes("y7nt doctor"));
      assert.ok(helpText.includes("官方插件仓库"));
      assert.equal(helpText.includes("Y7NT 官方"), false);
      assert.equal(helpText.includes("Y7NT官方"), false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("wave2/status vNext visibility", () => {
  it("reads and formats loadedVNextPlugins and kernelGrantsActive from y7nt-runtime.json", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "y7nt-wave2-status-"));
    try {
      const profileDir = join(tempDir, "profile");
      mkdirSync(join(profileDir, "configs"), { recursive: true });
      writeFileSync(
        join(profileDir, "configs", "y7nt-runtime.json"),
        JSON.stringify({
          pid: process.pid,
          mode: "gui",
          securityProfile: "bot",
          loadedVNextPlugins: ["y7nt-essentials", "y7nt-anti-recall"],
          kernelGrantsActive: true,
        }),
        "utf8",
      );

      const status = await collectStatus({ profile: profileDir });
      assert.deepEqual(status.runtime.loadedVNextPlugins, [
        "y7nt-essentials",
        "y7nt-anti-recall",
      ]);
      assert.equal(status.runtime.kernelGrantsActive, true);

      const formatted = formatStatusReport(status);
      assert.ok(formatted.includes("vNext Loaded"));
      assert.ok(formatted.includes("y7nt-essentials, y7nt-anti-recall"));
      assert.ok(formatted.includes("Kernel Active  : yes"));
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("wave2/installOfficialPlugin replaces hint", () => {
  it("emits replacesConflicts and replacesHint when an installed plugin matches entry.replaces", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "y7nt-wave2-replaces-"));
    const zipBuf = createZipBufferWithManifest({
      manifestVersion: 2,
      id: "y7nt-anti-recall",
      name: "Y7NT Anti Recall",
      version: "0.2.0",
      permissions: [],
    });
    const sha256 = createHash("sha256").update(zipBuf).digest("hex");

    const server = createServer((req, res) => {
      if (req.url === "/registry.json") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            schemaVersion: 1,
            plugins: [
              {
                id: "y7nt-anti-recall",
                name: "Y7NT Anti Recall",
                version: "0.2.0",
                sha256,
                replaces: ["legacy-anti-recall"],
                zipUrl: `http://127.0.0.1:${server.address().port}/plugin.zip`,
              },
            ],
          }),
        );
        return;
      }
      if (req.url === "/plugin.zip") {
        res.writeHead(200, { "content-type": "application/zip" });
        res.end(zipBuf);
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });

    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    try {
      const port = server.address().port;
      const profileDir = join(tempDir, "profile");
      const oldDir = join(profileDir, "plugins", "legacy-anti-recall");
      mkdirSync(oldDir, { recursive: true });
      writeFileSync(
        join(oldDir, "manifest.json"),
        JSON.stringify({
          manifest_version: 4,
          slug: "legacy-anti-recall",
          name: "Legacy Anti Recall",
          version: "1.0.0",
        }),
        "utf8",
      );

      const res = await installOfficialPlugin("official/y7nt-anti-recall", {
        profile: profileDir,
        registry: `http://127.0.0.1:${port}/registry.json`,
        allowInsecureHttp: true,
        autoFallbackMirror: false,
      });

      assert.equal(res.slug, "y7nt-anti-recall");
      assert.deepEqual(res.replacesConflicts, ["legacy-anti-recall"]);
      assert.ok(res.replacesHint?.includes("legacy-anti-recall"));
      assert.ok(res.replacesHint?.includes("官方插件仓库"));
      assert.equal(res.replacesHint?.includes("Y7NT 官方"), false);
    } finally {
      server.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("wave2/build-portable smoke test", () => {
  it("builds zero-binary zip/tar.gz/checksums.txt and runs CLI outside the monorepo", () => {
    const outDir = mkdtempSync(join(tmpdir(), "y7nt-wave2-portable-"));
    try {
      const scriptPath = join(REPO_ROOT, "scripts", "build-portable.mjs");
      const res = spawnSync(process.execPath, [scriptPath, "--out-dir", outDir], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        timeout: 60_000,
      });
      assert.equal(res.status, 0, res.stderr || res.stdout);
      assert.ok(res.stdout.includes("smoke test PASSED"));

      const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
      const zipName = `y7nt-v${pkg.version}-portable.zip`;
      const tarName = `y7nt-v${pkg.version}-portable.tar.gz`;
      const checksumsPath = join(outDir, "checksums.txt");

      assert.ok(existsSync(join(outDir, zipName)));
      assert.ok(existsSync(join(outDir, tarName)));
      assert.ok(existsSync(checksumsPath));

      const checksums = readFileSync(checksumsPath, "utf8").trim().split(/\r?\n/);
      const zipSha = createHash("sha256").update(readFileSync(join(outDir, zipName))).digest("hex");
      const tarSha = createHash("sha256").update(readFileSync(join(outDir, tarName))).digest("hex");
      assert.ok(checksums.includes(`${zipSha}  ${zipName}`));
      assert.ok(checksums.includes(`${tarSha}  ${tarName}`));
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});

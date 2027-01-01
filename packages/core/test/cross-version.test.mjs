import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createCrossVersionMigrator,
  inspectMiniAsar,
  packMiniAsar,
} from "../dist/boot/index.mjs";

function makeTempDir(prefix = "y7nt-cross-ver-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

function createStockVersion(versionsDir, version, opts = {}) {
  const resourcesDir = join(versionsDir, version, "resources");
  const appDir = join(resourcesDir, "app");
  mkdirSync(appDir, { recursive: true });
  if (opts.includePackageJson !== false) {
    writeFileSync(
      join(appDir, "package.json"),
      opts.rawPackageJson ??
        JSON.stringify({
          name: "qq-shell",
          version,
          main: "./application.asar/app_launcher/index.js",
        }),
      "utf8",
    );
  }
  if (opts.includeApplicationAsar !== false) {
    writeFileSync(
      join(appDir, "application.asar"),
      packMiniAsar({ "app_launcher/index.js": "module.exports = {};\n" }),
    );
  }
  return { resourcesDir, appDir, asarPath: join(resourcesDir, "app.asar") };
}

describe("boot/cross-version", () => {
  it("migrates staged readyVersion (9.9.33-51728 -> 9.9.39-56224) and stays idempotent", () => {
    const tempDir = makeTempDir();
    try {
      const versionsDir = join(tempDir, "versions");
      const entryPath = join(tempDir, "launcher.cjs");
      const profilePath = join(tempDir, "profile");
      mkdirSync(versionsDir, { recursive: true });
      writeFileSync(entryPath, "// launcher\n", "utf8");

      const oldVer = createStockVersion(versionsDir, "9.9.33-51728");
      const newVer = createStockVersion(versionsDir, "9.9.39-56224");
      writeFileSync(
        join(versionsDir, "config.json"),
        JSON.stringify({
          curVersion: "9.9.33-51728",
          readyVersion: "9.9.39-56224",
          onErrorVersions: [],
        }),
        "utf8",
      );

      const logs = [];
      const migrator = createCrossVersionMigrator({
        qqVersionsDir: versionsDir,
        entryPath,
        profilePath,
        log: (level, msg) => logs.push({ level, msg }),
      });

      const first = migrator.syncAllVersions();
      assert.equal(first.curVersion, "9.9.33-51728");
      assert.equal(first.readyVersion, "9.9.39-56224");
      assert.equal(first.permissionDenied, false);
      assert.deepEqual(first.errors, []);
      assert.deepEqual(first.migrated, ["9.9.39-56224", "9.9.33-51728"]);
      assert.equal(inspectMiniAsar(oldVer.asarPath).isY7ntManaged, true);
      assert.equal(inspectMiniAsar(newVer.asarPath).isY7ntManaged, true);
      assert.equal(inspectMiniAsar(newVer.asarPath).qqVersion, "9.9.39-56224");
      assert.equal(logs.some((l) => l.level === "WARN"), false);

      // Idempotent second sweep
      const second = migrator.syncAllVersions();
      assert.deepEqual(second.migrated, []);
      assert.deepEqual(second.unchanged, ["9.9.39-56224", "9.9.33-51728"]);
      assert.equal(migrator.getLastResult()?.lastSyncAt, second.lastSyncAt);

      // Simulate old version deleted during upgrade
      rmSync(join(versionsDir, "9.9.33-51728"), { recursive: true, force: true });
      writeFileSync(
        join(versionsDir, "config.json"),
        JSON.stringify({
          curVersion: "9.9.39-56224",
          prevVersion: "9.9.33-51728",
        }),
        "utf8",
      );
      const third = migrator.syncAllVersions();
      assert.deepEqual(third.migrated, []);
      assert.deepEqual(third.unchanged, ["9.9.39-56224"]);
      assert.deepEqual(third.errors, []);
      migrator.dispose();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("skips half-unpacked versions, onErrorVersions, unsafe traversal names, and non-Y7NT app.asar", () => {
    const tempDir = makeTempDir();
    try {
      const versionsDir = join(tempDir, "versions");
      mkdirSync(versionsDir, { recursive: true });
      const entryPath = join(tempDir, "launcher.cjs");
      writeFileSync(entryPath, "// launcher\n", "utf8");

      const halfNoAsar = createStockVersion(versionsDir, "9.9.40-10001", {
        includeApplicationAsar: false,
      });
      const halfBadPkg = createStockVersion(versionsDir, "9.9.40-10002", {
        rawPackageJson: "{corrupt",
      });
      const errVer = createStockVersion(versionsDir, "9.9.38-55000");
      const foreignVer = createStockVersion(versionsDir, "9.9.37-54000");
      writeFileSync(
        foreignVer.asarPath,
        packMiniAsar({ "package.json": JSON.stringify({ name: "other" }) }),
      );
      const goodVer = createStockVersion(versionsDir, "9.9.39-56224");

      writeFileSync(
        join(versionsDir, "config.json"),
        JSON.stringify({
          curVersion: "9.9.39-56224",
          readyVersion: "../evil-escape",
          onErrorVersions: ["9.9.38-55000"],
        }),
        "utf8",
      );

      const migrator = createCrossVersionMigrator({
        qqVersionsDir: versionsDir,
        entryPath,
      });
      const res = migrator.syncAllVersions();

      assert.deepEqual(res.migrated, ["9.9.39-56224"]);
      assert.deepEqual(res.errors, []);
      assert.equal(existsSync(halfNoAsar.asarPath), false);
      assert.equal(existsSync(halfBadPkg.asarPath), false);
      assert.equal(existsSync(errVer.asarPath), false);
      assert.equal(inspectMiniAsar(foreignVer.asarPath).isY7ntManaged, false);
      assert.equal(inspectMiniAsar(goodVer.asarPath).isY7ntManaged, true);

      const skipMap = new Map(res.skipped.map((s) => [s.version, s.reason]));
      assert.equal(skipMap.get("../evil-escape"), "unsafe-version-name");
      assert.equal(skipMap.get("9.9.38-55000"), "on-error-version");
      assert.equal(skipMap.get("9.9.40-10001"), "incomplete-version");
      assert.equal(skipMap.get("9.9.40-10002"), "incomplete-version");
      assert.equal(skipMap.get("9.9.37-54000"), "existing-non-y7nt-app-asar");
      migrator.dispose();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("supports startWatching(), debounced fs.watch sync, flushSync(), and dispose()", async () => {
    const tempDir = makeTempDir();
    try {
      const versionsDir = join(tempDir, "versions");
      mkdirSync(versionsDir, { recursive: true });
      const entryPath = join(tempDir, "launcher.cjs");
      writeFileSync(entryPath, "// launcher\n", "utf8");

      createStockVersion(versionsDir, "9.9.33-51728");
      writeFileSync(
        join(versionsDir, "config.json"),
        JSON.stringify({ curVersion: "9.9.33-51728" }),
        "utf8",
      );

      const logs = [];
      const migrator = createCrossVersionMigrator({
        qqVersionsDir: versionsDir,
        entryPath,
        debounceMs: 80,
        log: (level, msg) => logs.push({ level, msg }),
      });
      migrator.startWatching();
      assert.deepEqual(migrator.getLastResult()?.migrated, ["9.9.33-51728"]);
      assert.ok(
        logs.some(
          (l) =>
            l.level === "INFO" &&
            l.msg.includes(`Watching ${versionsDir}`) &&
            l.msg.includes("cur=9.9.33-51728"),
        ),
        "expected startWatching() to emit clean INFO log line",
      );

      // Unpack a new version while watching
      const staged = createStockVersion(versionsDir, "9.9.41-60000");
      writeFileSync(
        join(versionsDir, "config.json"),
        JSON.stringify({ curVersion: "9.9.33-51728", readyVersion: "9.9.41-60000" }),
        "utf8",
      );

      // Wait for debounced fs.watch callback (up to 1.5s)
      const deadline = Date.now() + 1500;
      while (!existsSync(staged.asarPath) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 40));
      }
      assert.equal(inspectMiniAsar(staged.asarPath).isY7ntManaged, true);

      // Test flushSync() for immediate synchronous migration
      const flushedVer = createStockVersion(versionsDir, "9.9.42-61000");
      const flushRes = migrator.flushSync();
      assert.ok(flushRes);
      assert.ok(flushRes.migrated.includes("9.9.42-61000"));
      assert.equal(inspectMiniAsar(flushedVer.asarPath).isY7ntManaged, true);

      migrator.dispose();
      assert.equal(migrator.flushSync(), undefined);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("is a no-op when enabled is false", () => {
    const tempDir = makeTempDir();
    try {
      const versionsDir = join(tempDir, "versions");
      const ver = createStockVersion(versionsDir, "9.9.39-56224");
      const migrator = createCrossVersionMigrator({
        qqVersionsDir: versionsDir,
        entryPath: join(tempDir, "launcher.cjs"),
        enabled: false,
      });
      migrator.startWatching();
      const res = migrator.syncAllVersions();
      assert.deepEqual(res.migrated, []);
      assert.equal(existsSync(ver.asarPath), false);
      assert.equal(migrator.flushSync(), undefined);
      migrator.dispose();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

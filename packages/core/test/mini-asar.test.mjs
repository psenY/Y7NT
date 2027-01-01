import { describe, it } from "node:test";
import assert from "node:assert/strict";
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

import {
  ASAR_SHIM_MARKER,
  ASAR_SHIM_SCHEMA_VERSION,
  buildAppAsarShimFiles,
  inspectMiniAsar,
  packMiniAsar,
  removeAppAsarShim,
  writeAppAsarShimAtomic,
} from "../dist/boot/index.mjs";

function makeTempDir(prefix = "y7nt-mini-asar-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe("boot/mini-asar", () => {
  it("packs valid Chromium Pickle ASAR v1 framing with 4-byte alignment", () => {
    const files = {
      "package.json": JSON.stringify({ name: "demo", main: "index.js" }),
      "index.js": "console.log('hi');\n",
      "sub/data.bin": Buffer.from([1, 2, 3, 4, 5]),
    };
    const buf = packMiniAsar(files);

    const sizePicklePayload = buf.readUInt32LE(0);
    const headerPickleSize = buf.readUInt32LE(4);
    const headerPicklePayload = buf.readUInt32LE(8);
    const jsonLen = buf.readUInt32LE(12);
    const alignedLen = (jsonLen + 3) & ~3;

    assert.equal(sizePicklePayload, 4);
    assert.equal(headerPickleSize, 8 + alignedLen);
    assert.equal(headerPicklePayload, 4 + alignedLen);
    assert.equal(alignedLen % 4, 0);

    // Padding bytes after JSON must be NUL (\0)
    for (let i = jsonLen; i < alignedLen; i++) {
      assert.equal(buf[16 + i], 0);
    }

    const headerJson = buf.subarray(16, 16 + jsonLen).toString("utf8");
    const header = JSON.parse(headerJson);
    assert.ok(header.files["package.json"]);
    assert.ok(header.files["index.js"]);
    assert.ok(header.files.sub.files["data.bin"]);

    const dataStart = 16 + alignedLen;
    for (const [entryName, meta] of [
      ["index.js", header.files["index.js"]],
      ["package.json", header.files["package.json"]],
      ["sub/data.bin", header.files.sub.files["data.bin"]],
    ]) {
      assert.equal(typeof meta.offset, "string");
      assert.equal(typeof meta.size, "number");
      const off = Number(meta.offset);
      const expected = Buffer.isBuffer(files[entryName])
        ? files[entryName]
        : Buffer.from(files[entryName], "utf8");
      assert.deepEqual(buf.subarray(dataStart + off, dataStart + off + meta.size), expected);
    }

    // Offset starts at "0" and stays contiguous
    assert.equal(header.files["index.js"].offset, "0");
    assert.equal(buf.length, dataStart + 19 + header.files["package.json"].size + 5);
  });

  it("rejects unsafe paths in packMiniAsar", () => {
    assert.throws(() => packMiniAsar({ "../evil.js": "x" }));
    assert.throws(() => packMiniAsar({ "/abs.js": "x" }));
    assert.throws(() => packMiniAsar({ "C:/win.js": "x" }));
    assert.throws(() => packMiniAsar({ "__proto__/pollute.js": "x" }));
    assert.throws(() => packMiniAsar({ "a": "file", "a/b": "nested" }));
  });

  it("builds shim files copying only safe metadata and calling setAppPath synchronously", () => {
    const tempDir = makeTempDir();
    try {
      const appDir = join(tempDir, "resources", "app");
      mkdirSync(appDir, { recursive: true });
      writeFileSync(
        join(appDir, "package.json"),
        JSON.stringify({
          name: "qq-shell",
          version: "9.9.39-56224",
          productName: "QQ",
          description: "QQNT",
          private: true,
          buildVersion: "56224",
          isPureShell: true,
          isByteCodeShell: true,
          platform: "win32",
          eleArch: "x64",
          author: "Tencent",
          homepage: "https://im.qq.com",
          sideEffects: false,
          main: "./application.asar/app_launcher/index.js",
          scripts: { evil: "should-not-copy" },
          dependencies: { foo: "1.0.0" },
        }),
        "utf8",
      );

      const { files, qqVersion } = buildAppAsarShimFiles({
        versionAppDir: appDir,
        entryPath: "C:\\y7nt\\launcher.cjs",
        profilePath: "C:\\y7nt\\profile",
      });
      assert.equal(qqVersion, "9.9.39-56224");

      const pkg = JSON.parse(files["package.json"]);
      assert.equal(pkg.main, "index.js");
      assert.equal(pkg.y7ntManaged, true);
      assert.deepEqual(pkg.y7ntShim, {
        schemaVersion: ASAR_SHIM_SCHEMA_VERSION,
        entryPath: "C:\\y7nt\\launcher.cjs",
        profilePath: "C:\\y7nt\\profile",
      });
      assert.equal(pkg.version, "9.9.39-56224");
      assert.equal(pkg.buildVersion, "56224");
      assert.equal(pkg.isPureShell, true);
      assert.equal(pkg.isByteCodeShell, true);
      assert.equal(pkg.scripts, undefined);
      assert.equal(pkg.dependencies, undefined);

      const idx = files["index.js"];
      assert.equal(idx.startsWith(ASAR_SHIM_MARKER), true);
      assert.ok(idx.includes('electron.app.setAppPath(require("node:path").join(process.resourcesPath, "app"))'));
      assert.ok(idx.includes("if (!process.env.Y7NT_PROFILE) process.env.Y7NT_PROFILE ="));
      assert.ok(idx.includes('process.env.Y7NT_BOOTSTRAP_MODE = "app-asar";'));
      assert.ok(idx.includes("process.env.Y7NT_ENTRY_PATH ="));
      assert.ok(idx.includes('require("C:\\\\y7nt\\\\launcher.cjs")'));
      assert.ok(idx.indexOf("setAppPath") < idx.indexOf('require("C:\\\\y7nt\\\\launcher.cjs")'));

      // Without profilePath: omit Y7NT_PROFILE setter and y7ntShim.profilePath
      const noProfile = buildAppAsarShimFiles({
        versionAppDir: appDir,
        entryPath: "C:\\y7nt\\launcher.cjs",
      });
      const noProfilePkg = JSON.parse(noProfile.files["package.json"]);
      assert.equal(Object.hasOwn(noProfilePkg.y7ntShim, "profilePath"), false);
      assert.equal(noProfile.files["index.js"].includes("Y7NT_PROFILE"), false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("round-trips atomic write, unchanged idempotency, update, and safe remove", () => {
    const tempDir = makeTempDir();
    try {
      const resourcesDir = join(tempDir, "resources");
      const appDir = join(resourcesDir, "app");
      mkdirSync(appDir, { recursive: true });
      writeFileSync(
        join(appDir, "package.json"),
        JSON.stringify({ name: "qq", version: "9.9.39-56224", main: "./application.asar/app_launcher/index.js" }),
        "utf8",
      );

      // Missing initially
      const missingInfo = inspectMiniAsar(join(resourcesDir, "app.asar"));
      assert.deepEqual(missingInfo, { exists: false, valid: false, isY7ntManaged: false });

      // Remove noop
      const noopRm = removeAppAsarShim(resourcesDir);
      assert.equal(noopRm.action, "noop");

      // Create
      const created = writeAppAsarShimAtomic(resourcesDir, {
        versionAppDir: appDir,
        entryPath: "C:\\y7nt\\launcher.cjs",
        profilePath: "C:\\y7nt\\profile",
      });
      assert.equal(created.action, "created");
      assert.equal(created.qqVersion, "9.9.39-56224");
      assert.ok(created.bytes > 0);
      assert.equal(existsSync(created.asarPath), true);

      // Inspect
      const info = inspectMiniAsar(created.asarPath);
      assert.deepEqual(info, {
        exists: true,
        valid: true,
        isY7ntManaged: true,
        schemaVersion: ASAR_SHIM_SCHEMA_VERSION,
        entryPath: "C:\\y7nt\\launcher.cjs",
        profilePath: "C:\\y7nt\\profile",
        qqVersion: "9.9.39-56224",
      });

      // Unchanged when identical
      const unchanged = writeAppAsarShimAtomic(resourcesDir, {
        versionAppDir: appDir,
        entryPath: "C:\\y7nt\\launcher.cjs",
        profilePath: "C:\\y7nt\\profile",
      });
      assert.equal(unchanged.action, "unchanged");
      assert.equal(unchanged.bytes, created.bytes);

      // Updated when entryPath changes
      const updated = writeAppAsarShimAtomic(resourcesDir, {
        versionAppDir: appDir,
        entryPath: "C:\\y7nt-v2\\launcher.cjs",
        profilePath: "C:\\y7nt\\profile",
      });
      assert.equal(updated.action, "updated");
      assert.equal(inspectMiniAsar(updated.asarPath).entryPath, "C:\\y7nt-v2\\launcher.cjs");

      // Safe remove
      const removed = removeAppAsarShim(resourcesDir);
      assert.equal(removed.action, "removed");
      assert.equal(existsSync(created.asarPath), false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("refuses to overwrite or remove non-Y7NT app.asar unless force: true", () => {
    const tempDir = makeTempDir();
    try {
      const resourcesDir = join(tempDir, "resources");
      const appDir = join(resourcesDir, "app");
      mkdirSync(appDir, { recursive: true });
      const foreignBuf = packMiniAsar({
        "package.json": JSON.stringify({ name: "third-party", version: "1.0.0" }),
        "index.js": "module.exports = 1;\n",
      });
      const asarPath = join(resourcesDir, "app.asar");
      writeFileSync(asarPath, foreignBuf);

      const inspected = inspectMiniAsar(asarPath);
      assert.equal(inspected.exists, true);
      assert.equal(inspected.valid, true);
      assert.equal(inspected.isY7ntManaged, false);
      assert.equal(inspected.qqVersion, "1.0.0");

      assert.throws(
        () =>
          writeAppAsarShimAtomic(resourcesDir, {
            versionAppDir: appDir,
            entryPath: "C:\\y7nt\\launcher.cjs",
          }),
        /non-Y7NT/i,
      );
      assert.throws(() => removeAppAsarShim(resourcesDir), /non-Y7NT/i);
      assert.deepEqual(readFileSync(asarPath), foreignBuf);

      // Force overwrite succeeds
      const forced = writeAppAsarShimAtomic(resourcesDir, {
        versionAppDir: appDir,
        entryPath: "C:\\y7nt\\launcher.cjs",
        force: true,
      });
      assert.equal(forced.action, "updated");
      assert.equal(inspectMiniAsar(asarPath).isY7ntManaged, true);

      // Force remove on foreign file succeeds
      writeFileSync(asarPath, foreignBuf);
      const forcedRm = removeAppAsarShim(resourcesDir, { force: true });
      assert.equal(forcedRm.action, "removed");
      assert.equal(existsSync(asarPath), false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("never throws on corrupt, truncated, oversized-header, or directory paths", () => {
    const tempDir = makeTempDir();
    try {
      const tiny = join(tempDir, "tiny.asar");
      writeFileSync(tiny, Buffer.from([1, 2, 3]));
      const tinyRes = inspectMiniAsar(tiny);
      assert.equal(tinyRes.exists, true);
      assert.equal(tinyRes.valid, false);
      assert.equal(tinyRes.isY7ntManaged, false);

      // Oversized header > 1 MiB
      const hugeHdr = join(tempDir, "huge.asar");
      const prefix = Buffer.alloc(16);
      const aligned = 2 * 1024 * 1024;
      prefix.writeUInt32LE(4, 0);
      prefix.writeUInt32LE(8 + aligned, 4);
      prefix.writeUInt32LE(4 + aligned, 8);
      prefix.writeUInt32LE(aligned - 1, 12);
      writeFileSync(hugeHdr, prefix);
      const hugeRes = inspectMiniAsar(hugeHdr);
      assert.equal(hugeRes.valid, false);
      assert.equal(hugeRes.isY7ntManaged, false);

      // Truncated data body
      const trunc = join(tempDir, "trunc.asar");
      const good = packMiniAsar({
        "package.json": JSON.stringify({ name: "x", y7ntManaged: true }),
      });
      writeFileSync(trunc, good.subarray(0, good.length - 4));
      const truncRes = inspectMiniAsar(trunc);
      assert.equal(truncRes.valid, false);
      assert.equal(truncRes.isY7ntManaged, false);

      // Directory path
      const dirRes = inspectMiniAsar(tempDir);
      assert.equal(dirRes.exists, true);
      assert.equal(dirRes.valid, false);
      assert.equal(dirRes.isY7ntManaged, false);

      // Empty path
      const emptyRes = inspectMiniAsar("   ");
      assert.equal(emptyRes.exists, false);
      assert.equal(emptyRes.valid, false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("uses Electron original-fs via getBuiltinModule and adds Chinese lock hint on EPERM/EBUSY rename", async () => {
    const tempDir = makeTempDir();
    const realFs = await import("node:fs");
    const origElectronDesc = Object.getOwnPropertyDescriptor(process.versions, "electron");
    const origGetBuiltin = process.getBuiltinModule;
    try {
      const resourcesDir = join(tempDir, "resources");
      const appDir = join(resourcesDir, "app");
      mkdirSync(appDir, { recursive: true });
      writeFileSync(
        join(appDir, "package.json"),
        JSON.stringify({ name: "qq", version: "9.9.39-56224" }),
        "utf8",
      );
      const created = writeAppAsarShimAtomic(resourcesDir, {
        versionAppDir: appDir,
        entryPath: "C:\\y7nt\\launcher.cjs",
      });

      let origFsOpenCalls = 0;
      const fakeOriginalFs = {
        ...realFs,
        openSync: (...args) => {
          origFsOpenCalls += 1;
          return realFs.openSync(...args);
        },
        renameSync: () => {
          const err = new Error("EPERM: operation not permitted");
          err.code = "EPERM";
          throw err;
        },
      };

      Object.defineProperty(process.versions, "electron", {
        value: "40.2.0",
        configurable: true,
      });
      process.getBuiltinModule = (id) => {
        if (id === "original-fs") return fakeOriginalFs;
        return typeof origGetBuiltin === "function" ? origGetBuiltin.call(process, id) : undefined;
      };

      const info = inspectMiniAsar(created.asarPath);
      assert.equal(info.isY7ntManaged, true);
      assert.ok(origFsOpenCalls > 0, "expected inspectMiniAsar to use original-fs inside Electron");

      assert.throws(
        () =>
          writeAppAsarShimAtomic(resourcesDir, {
            versionAppDir: appDir,
            entryPath: "C:\\y7nt-v2\\launcher.cjs",
          }),
        (err) =>
          err.code === "EPERM" &&
          /目标 app\.asar 正被占用/.test(err.message) &&
          /完全退出 QQ/.test(err.message),
      );

      // Temp file cleaned up after failed rename
      const leftover = realFs
        .readdirSync(resourcesDir)
        .filter((f) => f.startsWith(".app.asar.y7nt-tmp-"));
      assert.deepEqual(leftover, []);
    } finally {
      if (origElectronDesc) {
        Object.defineProperty(process.versions, "electron", origElectronDesc);
      } else {
        delete process.versions.electron;
      }
      process.getBuiltinModule = origGetBuiltin;
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

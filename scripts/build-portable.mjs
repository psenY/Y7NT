/**
 * Builds a zero-binary portable release bundle for Y7NT:
 *   - y7nt-v<version>-portable.zip
 *   - y7nt-v<version>-portable.tar.gz
 *   - checksums.txt (SHA-256)
 *
 * Stages all 7 workspace packages under `node_modules/@y7nt/<name>/{package.json,dist,LICENSE}`
 * plus cross-platform launcher scripts in `bin/y7nt.{cmd,ps1}` and `bin/y7nt`.
 *
 * Compliance checks:
 *   - Fails if any forbidden binary artifact (.exe/.dll/.node/.so/.dylib/.sys/.asar) exists.
 *   - Smoke-tests `node <staged>/node_modules/@y7nt/cli/dist/index.mjs --version` outside the monorepo.
 *   - Zero external npm dependencies (Node.js 22+ stdlib only).
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const WORKSPACE_PACKAGES = [
  "sdk",
  "core",
  "compat-liteloader-v4",
  "bot-milky",
  "plugin-market",
  "daemon",
  "cli",
];

const FORBIDDEN_BINARY_EXTS = new Set([
  ".exe",
  ".dll",
  ".node",
  ".so",
  ".dylib",
  ".sys",
  ".asar",
]);

function parseArgs(argv) {
  let outDir = "dist-release";
  let skipSmoke = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out-dir" && argv[i + 1]) {
      outDir = argv[++i];
    } else if (arg.startsWith("--out-dir=")) {
      outDir = arg.slice("--out-dir=".length);
    } else if (arg === "--skip-smoke") {
      skipSmoke = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "用法: node scripts/build-portable.mjs [--out-dir <dir>] [--skip-smoke]",
      );
      process.exit(0);
    }
  }
  return { outDir: resolve(outDir), skipSmoke };
}

function scanForBinaries(dir, baseDir, violations) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      scanForBinaries(full, baseDir, violations);
    } else if (entry.isFile()) {
      const ext = extname(entry.name).toLowerCase();
      if (FORBIDDEN_BINARY_EXTS.has(ext)) {
        violations.push(relative(baseDir, full));
      }
    }
  }
}

function sha256File(filePath) {
  const buf = readFileSync(filePath);
  return createHash("sha256").update(buf).digest("hex");
}

function createZipArchive(sourceDir, outZipPath) {
  if (existsSync(outZipPath)) {
    rmSync(outZipPath, { force: true });
  }
  const pyScript = [
    "import os, sys, zipfile",
    "src, out_zip = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])",
    "parent_name = os.path.basename(src)",
    "with zipfile.ZipFile(out_zip, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:",
    "    for root, dirs, files in os.walk(src):",
    "        dirs.sort()",
    "        files.sort()",
    "        for f in files:",
    "            full = os.path.join(root, f)",
    "            rel = os.path.relpath(full, src).replace('\\\\', '/')",
    "            arcname = f'{parent_name}/{rel}'",
    "            info = zipfile.ZipInfo.from_file(full, arcname)",
    "            if arcname.endswith('/bin/y7nt'):",
    "                info.external_attr = (0o100755 << 16)",
    "            with open(full, 'rb') as fh:",
    "                zf.writestr(info, fh.read(), compress_type=zipfile.ZIP_DEFLATED)",
  ].join("\n");

  const pyRes = spawnSync("python3", ["-c", pyScript, sourceDir, outZipPath], {
    encoding: "utf8",
  });
  if (!pyRes.error && pyRes.status === 0) {
    return;
  }

  if (process.platform === "win32") {
    const psScript = [
      "$ErrorActionPreference = 'Stop'",
      "Add-Type -AssemblyName System.IO.Compression",
      "Add-Type -AssemblyName System.IO.Compression.FileSystem",
      "$src = [System.IO.Path]::GetFullPath($env:Y7NT_PORTABLE_SRC)",
      "$out = [System.IO.Path]::GetFullPath($env:Y7NT_PORTABLE_ZIP)",
      "$rootName = [System.IO.Path]::GetFileName($src)",
      "$zip = [System.IO.Compression.ZipFile]::Open($out, [System.IO.Compression.ZipArchiveMode]::Create)",
      "try {",
      "  $files = Get-ChildItem -Path $src -Recurse -File | Sort-Object FullName",
      "  foreach ($f in $files) {",
      "    $rel = $f.FullName.Substring($src.Length).TrimStart('\\', '/').Replace('\\', '/')",
      "    $entryName = \"$rootName/$rel\"",
      "    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $f.FullName, $entryName, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null",
      "  }",
      "} finally {",
      "  $zip.Dispose()",
      "}",
    ].join("\n");
    const psRes = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-Command", psScript],
      {
        env: {
          ...process.env,
          Y7NT_PORTABLE_SRC: sourceDir,
          Y7NT_PORTABLE_ZIP: outZipPath,
        },
        encoding: "utf8",
      },
    );
    if (psRes.status !== 0) {
      throw new Error(
        `Failed to create zip archive: ${(psRes.stderr || psRes.stdout || "").trim()}`,
      );
    }
    return;
  }

  const parentDir = dirname(sourceDir);
  const folderName = sourceDir.split(/[\\/]/).pop();
  const zipRes = spawnSync("zip", ["-r", "-q", outZipPath, folderName], {
    cwd: parentDir,
    encoding: "utf8",
  });
  if (zipRes.status !== 0) {
    throw new Error(
      `Failed to create zip archive (neither python3 nor zip succeeded): ${(zipRes.stderr || zipRes.stdout || "").trim()}`,
    );
  }
}

function createTarGzArchive(sourceDir, outTarPath) {
  if (existsSync(outTarPath)) {
    rmSync(outTarPath, { force: true });
  }
  const parentDir = dirname(sourceDir);
  const folderName = sourceDir.split(/[\\/]/).pop();
  const res = spawnSync("tar", ["-czf", outTarPath, "-C", parentDir, folderName], {
    encoding: "utf8",
  });
  if (res.status !== 0) {
    throw new Error(
      `Failed to create tar.gz archive: ${(res.stderr || res.stdout || "").trim()}`,
    );
  }
}

function main() {
  const { outDir, skipSmoke } = parseArgs(process.argv.slice(2));
  const rootPkgPath = join(ROOT, "package.json");
  const rootPkg = JSON.parse(readFileSync(rootPkgPath, "utf8"));
  const version = String(rootPkg.version || "").trim();
  if (!version) {
    throw new Error("Missing version in root package.json");
  }

  const bundleName = `y7nt-v${version}-portable`;
  const tempParent = mkdtempSync(join(tmpdir(), "y7nt-portable-build-"));
  const stageDir = join(tempParent, bundleName);

  try {
    mkdirSync(stageDir, { recursive: true });
    mkdirSync(join(stageDir, "bin"), { recursive: true });
    mkdirSync(join(stageDir, "node_modules", "@y7nt"), { recursive: true });

    // Minimal portable package manifest
    writeFileSync(
      join(stageDir, "package.json"),
      `${JSON.stringify(
        {
          name: "y7nt-portable",
          version,
          private: true,
          license: "MIT",
          type: "module",
          engines: { node: ">=22.0.0" },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    // Copy README.md and LICENSE from repo root
    for (const docName of ["README.md", "LICENSE"]) {
      const src = join(ROOT, docName);
      if (existsSync(src)) {
        cpSync(src, join(stageDir, docName));
      }
    }

    // Stage all 7 workspace packages under node_modules/@y7nt/<name>/{package.json,dist,LICENSE}
    for (const pkgName of WORKSPACE_PACKAGES) {
      const srcPkgDir = join(ROOT, "packages", pkgName);
      const srcPkgJson = join(srcPkgDir, "package.json");
      const srcDist = join(srcPkgDir, "dist");
      const srcLicense = join(srcPkgDir, "LICENSE");

      if (!existsSync(srcPkgJson)) {
        throw new Error(`Missing workspace package.json: ${srcPkgJson}`);
      }
      if (!existsSync(srcDist)) {
        throw new Error(
          `Missing build output ${srcDist}. Please run "npm run build" first.`,
        );
      }

      const destPkgDir = join(stageDir, "node_modules", "@y7nt", pkgName);
      mkdirSync(destPkgDir, { recursive: true });
      cpSync(srcPkgJson, join(destPkgDir, "package.json"));
      cpSync(srcDist, join(destPkgDir, "dist"), { recursive: true });
      if (existsSync(srcLicense)) {
        cpSync(srcLicense, join(destPkgDir, "LICENSE"));
      }
    }

    // Write cross-platform CLI launchers in bin/
    const cmdLauncher = [
      "@echo off",
      "setlocal",
      'set "SCRIPT_DIR=%~dp0"',
      'node "%SCRIPT_DIR%..\\node_modules\\@y7nt\\cli\\dist\\index.cjs" %*',
      "exit /b %ERRORLEVEL%",
      "",
    ].join("\r\n");
    writeFileSync(join(stageDir, "bin", "y7nt.cmd"), cmdLauncher, "utf8");

    const psLauncher = [
      "$ErrorActionPreference = 'Stop'",
      "$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path",
      "$entry = Join-Path $scriptDir '..\\node_modules\\@y7nt\\cli\\dist\\index.cjs'",
      "& node $entry @args",
      "exit $LASTEXITCODE",
      "",
    ].join("\n");
    writeFileSync(join(stageDir, "bin", "y7nt.ps1"), psLauncher, "utf8");

    const shLauncher = [
      "#!/bin/sh",
      "set -eu",
      'SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"',
      'exec node "${SCRIPT_DIR}/../node_modules/@y7nt/cli/dist/index.cjs" "$@"',
      "",
    ].join("\n");
    const shLauncherPath = join(stageDir, "bin", "y7nt");
    writeFileSync(shLauncherPath, shLauncher, "utf8");
    try {
      chmodSync(shLauncherPath, 0o755);
    } catch {
      // Ignore chmod limitation on Windows
    }

    // Compliance check: verify zero forbidden binary artifacts
    const violations = [];
    scanForBinaries(stageDir, stageDir, violations);
    if (violations.length > 0) {
      throw new Error(
        `Portable bundle contains forbidden binary files:\n  - ${violations.join("\n  - ")}`,
      );
    }

    // Smoke test running CLI ESM entry outside the monorepo
    if (!skipSmoke) {
      const cliMjs = join(
        stageDir,
        "node_modules",
        "@y7nt",
        "cli",
        "dist",
        "index.mjs",
      );
      const smokeRes = spawnSync(process.execPath, [cliMjs, "--version"], {
        cwd: tmpdir(),
        encoding: "utf8",
        timeout: 15_000,
      });
      if (smokeRes.status !== 0) {
        throw new Error(
          `Portable smoke test failed (exit ${smokeRes.status}): ${(smokeRes.stderr || smokeRes.stdout || "").trim()}`,
        );
      }
      const reportedVersion = (smokeRes.stdout || "").trim();
      if (reportedVersion !== version) {
        throw new Error(
          `Portable smoke test version mismatch: expected "${version}", got "${reportedVersion}"`,
        );
      }
      console.log(`[build-portable] smoke test PASSED (node index.mjs --version -> ${reportedVersion})`);
    }

    // Build release archives + checksums.txt
    mkdirSync(outDir, { recursive: true });
    const zipName = `${bundleName}.zip`;
    const tarName = `${bundleName}.tar.gz`;
    const zipPath = join(outDir, zipName);
    const tarPath = join(outDir, tarName);
    const checksumsPath = join(outDir, "checksums.txt");

    createZipArchive(stageDir, zipPath);
    createTarGzArchive(stageDir, tarPath);

    const zipSha = sha256File(zipPath);
    const tarSha = sha256File(tarPath);
    const checksumsContent = `${zipSha}  ${zipName}\n${tarSha}  ${tarName}\n`;
    writeFileSync(checksumsPath, checksumsContent, "utf8");

    console.log(`[build-portable] DONE -> ${outDir}`);
    console.log(`  - ${zipName} (sha256: ${zipSha})`);
    console.log(`  - ${tarName} (sha256: ${tarSha})`);
    console.log(`  - checksums.txt`);
  } finally {
    rmSync(tempParent, { recursive: true, force: true });
  }
}

main();

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import esbuild from "esbuild";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES_ORDER = [
  "sdk",
  "core",
  "compat-liteloader-v4",
  "bot-milky",
  "daemon",
  "cli",
];

function getEntries(pkgJson, pkgDir) {
  const configured = pkgJson.y7ntBuild?.entries;
  if (Array.isArray(configured) && configured.length > 0) {
    return configured;
  }
  const exportsField = pkgJson.exports;
  if (exportsField && typeof exportsField === "object") {
    const names = new Set();
    for (const [subpath, target] of Object.entries(exportsField)) {
      if (subpath === "./package.json") continue;
      if (target && typeof target === "object") {
        const ref = target.import ?? target.require ?? target.default;
        if (typeof ref === "string" && ref.startsWith("./dist/")) {
          const base = ref
            .slice("./dist/".length)
            .replace(/\.(mjs|cjs|js)$/, "");
          names.add(base);
        }
      }
    }
    if (names.size > 0) {
      return [...names];
    }
  }
  if (existsSync(join(pkgDir, "src", "index.ts"))) {
    return ["index"];
  }
  return [];
}

function getBuildOptions(pkgJson, entryName) {
  const perEntry = pkgJson.y7ntBuild?.entryFormats?.[entryName];
  if (Array.isArray(perEntry)) return perEntry;
  const pkgFormats = pkgJson.y7ntBuild?.formats;
  if (Array.isArray(pkgFormats)) return pkgFormats;
  return ["esm", "cjs"];
}

function resolveTscBin() {
  const binDir = join(ROOT, "node_modules", ".bin");
  const candidate = process.platform === "win32" ? "tsc.cmd" : "tsc";
  const full = join(binDir, candidate);
  if (existsSync(full)) return full;
  return join(ROOT, "node_modules", "typescript", "bin", "tsc");
}

function runTscDeclarations(pkgDir, pkgName) {
  const tsconfigPath = join(pkgDir, "tsconfig.build.json");
  const fallback = join(pkgDir, "tsconfig.json");
  const configToUse = existsSync(tsconfigPath) ? tsconfigPath : fallback;
  if (!existsSync(configToUse)) return;

  const tscJs = join(ROOT, "node_modules", "typescript", "bin", "tsc");
  const res = spawnSync(
    process.execPath,
    [tscJs, "-p", configToUse, "--emitDeclarationOnly"],
    {
      cwd: pkgDir,
      stdio: "inherit",
    },
  );
  if (res.status !== 0) {
    throw new Error(`Declaration emit failed for ${pkgName} (exit ${res.status})`);
  }
}

async function buildPackage(pkgDirName) {
  const pkgDir = join(ROOT, "packages", pkgDirName);
  const pkgJsonPath = join(pkgDir, "package.json");
  if (!existsSync(pkgJsonPath)) return;

  const pkgJson = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
  const entries = getEntries(pkgJson, pkgDir);
  const existingEntries = entries.filter((name) =>
    existsSync(join(pkgDir, "src", `${name}.ts`)),
  );

  const distDir = join(pkgDir, "dist");
  rmSync(distDir, { recursive: true, force: true });
  mkdirSync(distDir, { recursive: true });

  if (existingEntries.length === 0) {
    console.log(`[build] ${pkgJson.name}: no source entrypoints yet, skipped.`);
    return;
  }

  const external = [
    "electron",
    "node:*",
    "@y7nt/*",
    ...Object.keys(pkgJson.dependencies ?? {}),
    ...Object.keys(pkgJson.peerDependencies ?? {}),
    ...Object.keys(pkgJson.optionalDependencies ?? {}),
  ];

  const isBrowserEntry = (name) =>
    name === "renderer" || pkgJson.y7ntBuild?.browserEntries?.includes(name);

  for (const entryName of existingEntries) {
    const entryPoint = join(pkgDir, "src", `${entryName}.ts`);
    const formats = getBuildOptions(pkgJson, entryName);
    const platform = isBrowserEntry(entryName) ? "browser" : "node";
    const target = platform === "browser" ? "es2023" : "node22";
    const isBin = Boolean(pkgJson.y7ntBuild?.binEntries?.includes(entryName));

    for (const fmt of formats) {
      const ext = fmt === "esm" ? ".mjs" : ".cjs";
      const outfile = join(distDir, `${entryName}${ext}`);
      mkdirSync(dirname(outfile), { recursive: true });

      const buildConfig = {
        entryPoints: [entryPoint],
        outfile,
        bundle: true,
        format: fmt,
        platform,
        target,
        sourcemap: false,
        external: platform === "browser" ? ["@y7nt/*"] : external,
        logLevel: "warning",
      };

      if (isBin) {
        buildConfig.banner = { js: "#!/usr/bin/env node" };
      }

      // Avoid double shebang if source already starts with one
      if (isBin) {
        const srcText = readFileSync(entryPoint, "utf8");
        if (srcText.startsWith("#!")) {
          delete buildConfig.banner;
        }
      }

      await esbuild.build(buildConfig);
    }
  }

  // Emit .d.ts files via TypeScript compiler
  runTscDeclarations(pkgDir, pkgJson.name);

  // Write package.json marker inside dist? No; root exports map handles .mjs/.cjs/.d.ts explicitly.
  const builtList = existingEntries.join(", ");
  console.log(`[build] ${pkgJson.name}: built [${builtList}]`);

  // Verify expected declaration file exists for index if present
  if (existingEntries.includes("index") && !existsSync(join(distDir, "index.d.ts"))) {
    // Allow build to succeed if user excluded index.d.ts explicitly, otherwise warn
    console.warn(`[build] warning: ${pkgJson.name} missing dist/index.d.ts`);
  }
}

async function main() {
  for (const name of PACKAGES_ORDER) {
    await buildPackage(name);
  }
  console.log("[build] all packages finished.");
}

main().catch((err) => {
  console.error("[build] failed:", err);
  process.exit(1);
});

// Keep helper referenced only if needed by future extensions
void resolveTscBin;
void writeFileSync;

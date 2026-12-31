import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES_ORDER = [
  "sdk",
  "core",
  "compat-liteloader-v4",
  "bot-milky",
  "plugin-market",
  "daemon",
  "cli",
];

function hasTypeScriptSources(dir) {
  if (!existsSync(dir)) return false;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (hasTypeScriptSources(join(dir, entry.name))) return true;
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".mts") || entry.name.endsWith(".cts")) {
      return true;
    }
  }
  return false;
}

const tscJs = join(ROOT, "node_modules", "typescript", "bin", "tsc");
let checked = 0;

for (const name of PACKAGES_ORDER) {
  const pkgDir = join(ROOT, "packages", name);
  const tsconfig = join(pkgDir, "tsconfig.json");
  const pkgJsonPath = join(pkgDir, "package.json");
  if (!existsSync(tsconfig) || !existsSync(pkgJsonPath)) continue;

  const pkgJson = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
  if (!hasTypeScriptSources(join(pkgDir, "src"))) {
    console.log(`[typecheck] ${pkgJson.name}: no .ts sources yet, skipped.`);
    continue;
  }

  const res = spawnSync(process.execPath, [tscJs, "-p", tsconfig, "--noEmit"], {
    cwd: pkgDir,
    stdio: "inherit",
  });
  if (res.status !== 0) {
    console.error(`[typecheck] FAILED for ${pkgJson.name}`);
    process.exit(res.status ?? 1);
  }
  checked++;
  console.log(`[typecheck] ${pkgJson.name}: OK`);
}

console.log(`[typecheck] all ${checked} active package(s) passed.`);

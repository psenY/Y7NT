import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES_DIR = join(ROOT, "packages");

function collectTests(dir, out) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTests(full, out);
    } else if (/\.test\.(mjs|cjs|js)$/.test(entry.name)) {
      out.push(full);
    }
  }
}

const files = [];
if (existsSync(PACKAGES_DIR)) {
  for (const pkg of readdirSync(PACKAGES_DIR, { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue;
    collectTests(join(PACKAGES_DIR, pkg.name, "test"), files);
  }
}

files.sort();

if (files.length === 0) {
  console.log("[test] no test files found.");
  process.exit(0);
}

console.log(`[test] running ${files.length} test file(s)...`);
const res = spawnSync(process.execPath, ["--experimental-vm-modules", "--test", ...files], {
  cwd: ROOT,
  stdio: "inherit",
});
process.exit(res.status ?? 1);

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const FORBIDDEN_BINARY_EXTENSIONS = new Set([
  ".dll",
  ".exe",
  ".node",
  ".so",
  ".dylib",
]);

const SKIP_DIRS = new Set(["node_modules", ".git", "dist"]);

const COPYLEFT_RE = /\b(A?GPL|LGPL)(?:-[0-9.]+(?:-(?:only|or-later))?)?\b/i;

const errors = [];

function scanFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      scanFiles(full);
    } else if (entry.isFile()) {
      const ext = extname(entry.name).toLowerCase();
      if (FORBIDDEN_BINARY_EXTENSIONS.has(ext)) {
        errors.push(`Forbidden binary artifact found: ${relative(ROOT, full)}`);
      }
      // Also guard against binary patcher filenames sneaking in as scripts
      if (/^(winmm|qqnt|version|dbghelp)\.(dll|def)$/i.test(entry.name)) {
        errors.push(`Forbidden proxy/target filename found: ${relative(ROOT, full)}`);
      }
    }
  }
}

function checkLicenseString(value, label) {
  if (!value) return;
  if (typeof value === "string") {
    if (COPYLEFT_RE.test(value)) {
      errors.push(`Forbidden copyleft license "${value}" at ${label}`);
    }
  } else if (typeof value === "object") {
    if (typeof value.type === "string" && COPYLEFT_RE.test(value.type)) {
      errors.push(`Forbidden copyleft license "${value.type}" at ${label}`);
    }
  }
}

function checkPackageManifests() {
  const rootPkgPath = join(ROOT, "package.json");
  if (existsSync(rootPkgPath)) {
    const rootPkg = JSON.parse(readFileSync(rootPkgPath, "utf8"));
    checkLicenseString(rootPkg.license, "package.json#license");
  }

  const packagesDir = join(ROOT, "packages");
  if (existsSync(packagesDir)) {
    for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgPath = join(packagesDir, entry.name, "package.json");
      if (!existsSync(pkgPath)) continue;
      const rel = relative(ROOT, pkgPath);
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      checkLicenseString(pkg.license, `${rel}#license`);

      // Enforce zero external runtime dependencies in all @y7nt/* packages
      const deps = pkg.dependencies ?? {};
      for (const depName of Object.keys(deps)) {
        if (!depName.startsWith("@y7nt/")) {
          errors.push(
            `External runtime dependency "${depName}" forbidden in ${rel} (use Node stdlib or @y7nt/* only)`,
          );
        }
      }
    }
  }
}

function checkPackageLock() {
  const lockPath = join(ROOT, "package-lock.json");
  if (!existsSync(lockPath)) {
    console.log("[audit:compliance] package-lock.json not found yet, skipping lockfile license scan.");
    return;
  }
  const lock = JSON.parse(readFileSync(lockPath, "utf8"));
  const packages = lock.packages ?? {};
  for (const [pkgKey, meta] of Object.entries(packages)) {
    if (!meta || typeof meta !== "object") continue;
    checkLicenseString(meta.license, `package-lock.json#${pkgKey || "<root>"}`);
    if (Array.isArray(meta.licenses)) {
      for (const lic of meta.licenses) {
        checkLicenseString(lic, `package-lock.json#${pkgKey || "<root>"}`);
      }
    }
  }
}

scanFiles(ROOT);
checkPackageManifests();
checkPackageLock();

if (errors.length > 0) {
  console.error("[audit:compliance] FAILED:");
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log("[audit:compliance] PASSED: no forbidden binaries, no copyleft licenses, zero external runtime dependencies in @y7nt/* packages.");

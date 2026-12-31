import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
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

function normalizeText(text) {
  return text.replace(/\r\n/g, "\n").trim();
}

function scanDistArtifacts(distDir, relBase) {
  for (const entry of readdirSync(distDir, { withFileTypes: true })) {
    const full = join(distDir, entry.name);
    if (entry.isDirectory()) {
      scanDistArtifacts(full, relBase);
    } else if (entry.isFile()) {
      const rel = relative(ROOT, full);
      if (entry.name.endsWith(".d.ts.map")) {
        errors.push(`Forbidden declaration map in dist (${relBase}): ${rel}`);
      }
      if (/\.(mjs|cjs|js)$/i.test(entry.name) && statSync(full).size === 0) {
        errors.push(`Empty 0-byte JS artifact in dist (${relBase}): ${rel}`);
      }
    }
  }
}

function checkPackageManifests() {
  const rootPkgPath = join(ROOT, "package.json");
  let rootVersion = undefined;
  if (existsSync(rootPkgPath)) {
    const rootPkg = JSON.parse(readFileSync(rootPkgPath, "utf8"));
    rootVersion = rootPkg.version;
    checkLicenseString(rootPkg.license, "package.json#license");
  }

  const rootLicensePath = join(ROOT, "LICENSE");
  let normalizedRootLicense = undefined;
  if (!existsSync(rootLicensePath)) {
    errors.push("Missing root LICENSE file");
  } else {
    normalizedRootLicense = normalizeText(readFileSync(rootLicensePath, "utf8"));
    if (!/\bMIT License\b/i.test(normalizedRootLicense)) {
      errors.push("Root LICENSE does not appear to be MIT License");
    }
  }

  const packagesDir = join(ROOT, "packages");
  if (existsSync(packagesDir)) {
    for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgDir = join(packagesDir, entry.name);
      const pkgPath = join(pkgDir, "package.json");
      if (!existsSync(pkgPath)) continue;
      const rel = relative(ROOT, pkgPath);
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      checkLicenseString(pkg.license, `${rel}#license`);

      // Enforce monorepo version sync across root and all workspace packages
      if (typeof rootVersion === "string" && pkg.version !== rootVersion) {
        errors.push(
          `Version mismatch in ${rel}: "${pkg.version}" !== root "${rootVersion}"`,
        );
      }

      // Enforce LICENSE file presence and content match with root MIT LICENSE
      const pkgLicensePath = join(pkgDir, "LICENSE");
      const relLicense = relative(ROOT, pkgLicensePath);
      if (!existsSync(pkgLicensePath)) {
        errors.push(`Missing LICENSE file in package: ${relLicense}`);
      } else if (normalizedRootLicense !== undefined) {
        const normalizedPkgLicense = normalizeText(readFileSync(pkgLicensePath, "utf8"));
        if (normalizedPkgLicense !== normalizedRootLicense) {
          errors.push(`Package LICENSE does not match root MIT LICENSE: ${relLicense}`);
        }
      }

      // Enforce clean dist artifacts (no .d.ts.map, no 0-byte JS bundles)
      const distDir = join(pkgDir, "dist");
      if (existsSync(distDir)) {
        scanDistArtifacts(distDir, `packages/${entry.name}/dist`);
      }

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

console.log("[audit:compliance] PASSED: no forbidden binaries, no copyleft licenses, versions synced, package LICENSE files present, clean dist artifacts, zero external runtime dependencies in @y7nt/* packages.");

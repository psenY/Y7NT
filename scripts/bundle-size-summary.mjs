import { appendFileSync, existsSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function fmtBytes(bytes) {
  return `${bytes.toLocaleString("en-US")} B (${(bytes / 1024).toFixed(1)} kB)`;
}

function measureFile(relPath) {
  const full = join(ROOT, relPath);
  if (!existsSync(full)) return null;
  return statSync(full).size;
}

const rows = [];

// Measure Settings UI source & gzip size from built @y7nt/core/electron
const coreElectronPath = join(ROOT, "packages", "core", "dist", "electron", "index.mjs");
if (existsSync(coreElectronPath)) {
  const electronMod = await import(pathToFileURL(coreElectronPath).href);
  if (typeof electronMod.serializeSettingsUiSource === "function") {
    const uiSrc = electronMod.serializeSettingsUiSource();
    const uiBuf = Buffer.from(uiSrc, "utf8");
    const uiGz = gzipSync(uiBuf);
    rows.push(["`settings-ui` (serialized)", fmtBytes(uiBuf.length), fmtBytes(uiGz.length)]);
  }
  if (typeof electronMod.buildPreloadBundleCode === "function") {
    const preloadRes = electronMod.buildPreloadBundleCode({ entries: [] });
    const code = typeof preloadRes === "string" ? preloadRes : preloadRes?.code;
    if (typeof code === "string") {
      const pBuf = Buffer.from(code, "utf8");
      const pGz = gzipSync(pBuf);
      rows.push(["`preload` bundle (empty baseline)", fmtBytes(pBuf.length), fmtBytes(pGz.length)]);
    }
  }
}

const distTargets = [
  "packages/core/dist/launcher.cjs",
  "packages/core/dist/electron/index.mjs",
  "packages/core/dist/index.mjs",
  "packages/sdk/dist/index.mjs",
  "packages/cli/dist/index.cjs",
  "packages/daemon/dist/index.mjs",
  "packages/bot-milky/dist/index.mjs",
  "packages/plugin-market/dist/index.mjs",
  "packages/compat-liteloader-v4/dist/index.mjs",
];

for (const rel of distTargets) {
  const size = measureFile(rel);
  if (size !== null) {
    rows.push([`\`${rel}\``, fmtBytes(size), "-"]);
  }
}

const lines = [
  "### Y7NT Bundle Size Summary",
  "",
  "| Artifact | Raw Size | Gzip Size |",
  "| :--- | ---: | ---: |",
  ...rows.map(([label, raw, gz]) => `| ${label} | ${raw} | ${gz} |`),
  "",
];

const report = lines.join("\n");
console.log(report);

if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`, "utf8");
}

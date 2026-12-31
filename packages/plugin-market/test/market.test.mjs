import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { deflateRawSync } from "node:zlib";

import {
  DAILY_CHECK_INTERVAL_MS,
  DEFAULT_CACHE_TTL_MS,
  MAX_REDIRECTS,
  MIRROR_PRESETS,
  MarketError,
  activate,
  applyMirrorPrefix,
  checkReplacesConflicts,
  compareSemver,
  createMarketService,
  downloadZipBuffer,
  extractZipSafely,
  fetchDualRegistry,
  fetchRegistrySource,
  installPluginPackage,
  isValidPluginId,
  manifest,
  normalizeRegistryEntry,
  parseRegistryPayload,
  resolveMirrorPrefix,
  validateHttpUrl,
  validateStagedManifest,
} from "../dist/index.mjs";

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Minimal pure-Node ZIP builder supporting stored (0), deflate (8),
 * custom Unix file modes (e.g. symlink 0o120777), and arbitrary entry names.
 */
function buildZip(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const rawData = Buffer.isBuffer(entry.data)
      ? entry.data
      : Buffer.from(entry.data ?? "", "utf8");
    const method = entry.method ?? 0;
    const compressed = method === 8 ? deflateRawSync(rawData) : rawData;
    const crc = crc32(rawData);
    const flags = 0x0800; // UTF-8
    const unixMode = entry.unixMode ?? (entry.name.endsWith("/") ? 0o040755 : 0o100644);
    const externalAttrs = ((unixMode & 0xffff) << 16) >>> 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(rawData.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    localParts.push(local, nameBuf, compressed);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(0x031e, 4); // Unix creator
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(rawData.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(externalAttrs, 38);
    cd.writeUInt32LE(offset, 42);

    cdParts.push(cd, nameBuf);
    offset += local.length + nameBuf.length + compressed.length;
  }

  const cdBuffer = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuffer, eocd]);
}

function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function makeTempProfile() {
  return mkdtempSync(join(tmpdir(), "y7nt-market-test-"));
}

describe("@y7nt/plugin-market", () => {
  let server;
  let baseUrl;
  let officialEtag = '"official-v1"';
  let officialStatusOverride = null;
  let officialHits = 0;
  let lastIfNoneMatch = null;
  let officialPayload;
  let communityPayload;
  let goodZip;
  let goodZipSha;
  let upgradedZip;
  let upgradedZipSha;

  before(async () => {
    goodZip = buildZip([
      {
        name: "pkg-v1/plugin/manifest.json",
        data: JSON.stringify({ manifestVersion: 2, id: "sample.alpha", version: "1.0.0" }),
        method: 8,
      },
      {
        name: "pkg-v1/plugin/index.js",
        data: "export const version = '1.0.0';\n",
        method: 0,
      },
      {
        name: "__MACOSX/._manifest.json",
        data: "junk",
        method: 0,
      },
    ]);
    goodZipSha = sha256Hex(goodZip);

    upgradedZip = buildZip([
      {
        name: "sample.alpha/manifest.json",
        data: JSON.stringify({ manifestVersion: 2, id: "sample.alpha", version: "1.1.0" }),
        method: 8,
      },
      {
        name: "sample.alpha/index.js",
        data: "export const version = '1.1.0';\n",
        method: 8,
      },
    ]);
    upgradedZipSha = sha256Hex(upgradedZip);

    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (url.pathname === "/official.json") {
        officialHits += 1;
        lastIfNoneMatch = req.headers["if-none-match"] ?? null;
        if (officialStatusOverride !== null) {
          res.writeHead(officialStatusOverride, { "Content-Type": "text/plain" });
          res.end("simulated failure");
          return;
        }
        if (req.headers["if-none-match"] === officialEtag) {
          res.writeHead(304, { ETag: officialEtag });
          res.end();
          return;
        }
        res.writeHead(200, {
          "Content-Type": "application/json",
          ETag: officialEtag,
        });
        res.end(JSON.stringify(officialPayload));
        return;
      }

      if (url.pathname === "/community.json") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          ETag: '"community-v1"',
        });
        res.end(JSON.stringify(communityPayload));
        return;
      }

      if (url.pathname === "/zips/sample-alpha-1.0.0.zip") {
        res.writeHead(200, {
          "Content-Type": "application/zip",
          "Content-Length": String(goodZip.length),
        });
        res.end(goodZip);
        return;
      }

      if (url.pathname === "/zips/sample-alpha-1.1.0.zip") {
        res.writeHead(200, {
          "Content-Type": "application/zip",
          "Content-Length": String(upgradedZip.length),
        });
        res.end(upgradedZip);
        return;
      }

      if (url.pathname.startsWith("/redirect/")) {
        const count = Number(url.pathname.slice("/redirect/".length));
        if (count > 0) {
          res.writeHead(302, { Location: `/redirect/${count - 1}` });
          res.end();
        } else {
          res.writeHead(200, { "Content-Type": "application/zip" });
          res.end(goodZip);
        }
        return;
      }

      if (url.pathname === "/redirect-bad-scheme") {
        res.writeHead(302, { Location: "file:///etc/passwd" });
        res.end();
        return;
      }

      if (url.pathname === "/zips/huge.zip") {
        res.writeHead(200, {
          "Content-Type": "application/zip",
          "Content-Length": String(65 * 1024 * 1024),
        });
        res.end(Buffer.alloc(16));
        return;
      }

      if (url.pathname === "/zips/stream-too-big.zip") {
        res.writeHead(200, { "Content-Type": "application/zip" });
        res.write(Buffer.alloc(4096));
        res.write(Buffer.alloc(4096));
        res.end();
        return;
      }

      res.writeHead(404);
      res.end("not found");
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;

    officialPayload = {
      plugins: [
        {
          id: "sample.alpha",
          name: "Sample Alpha",
          version: "1.1.0",
          description: "Official test plugin",
          category: "utility",
          securityProfile: "safe",
          permissions: ["fs:plugin-data", "network:external"],
          replaces: ["legacy-alpha"],
          zipUrl: `${baseUrl}/zips/sample-alpha-1.1.0.zip`,
          sha256: upgradedZipSha,
        },
        {
          id: "sample.kernel",
          name: "Sample Kernel",
          version: "2.0.0",
          securityProfile: "kernel",
          risks: ["sendSync", "setInterval"],
          zipUrl: `${baseUrl}/zips/sample-alpha-1.0.0.zip`,
          sha256: goodZipSha,
        },
      ],
    };

    communityPayload = [
      {
        repo: "SomeOrg/Cool-Plugin",
        branch: "main",
        name: "Cool Plugin",
        version: "0.5.0",
        description: "Legacy v4 plugin",
        archived: true,
        securityProfile: "elevated",
        risks: [".wasm", "sendSync"],
      },
      {
        id: "sample.alpha",
        name: "Duplicate Community Alpha",
        version: "9.9.9",
        repo: "Other/Alpha",
      },
    ];
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("rewrites GitHub URLs with mirror prefix while keeping localhost untouched and rejecting bad schemes", () => {
    assert.equal(
      applyMirrorPrefix(
        "https://raw.githubusercontent.com/psenY/Y7NT-Plugins/main/registry.json",
        "https://ghproxy.example.com/",
      ),
      "https://ghproxy.example.com/https://raw.githubusercontent.com/psenY/Y7NT-Plugins/main/registry.json",
    );
    assert.equal(
      applyMirrorPrefix(
        "https://github.com/foo/bar/archive/main.zip",
        "https://mirror.test",
      ),
      "https://mirror.test/https://github.com/foo/bar/archive/main.zip",
    );
    assert.equal(
      applyMirrorPrefix(
        `${baseUrl}/official.json`,
        "https://mirror.test",
      ),
      `${baseUrl}/official.json`,
    );
    assert.equal(
      applyMirrorPrefix(
        "https://example.com/custom.json",
        "https://mirror.test",
      ),
      "https://example.com/custom.json",
    );
    assert.throws(() => applyMirrorPrefix("file:///tmp/x.json", "https://mirror.test"));
    assert.throws(() =>
      applyMirrorPrefix("https://github.com/a/b.zip", "javascript:alert(1)"),
    );
    assert.throws(() => validateHttpUrl("http://example.com/registry.json"));
    assert.doesNotThrow(() => validateHttpUrl("http://127.0.0.1:8080/test.zip"));
  });

  it("merges official and community-v4 registries with badges and official precedence", async () => {
    const profileDir = makeTempProfile();
    try {
      const market = createMarketService({ profileDir });
      market.setSettings({
        officialRegistryUrl: `${baseUrl}/official.json`,
        communityRegistryUrl: `${baseUrl}/community.json`,
      });

      const result = await market.list();
      assert.equal(result.warnings.length, 0);
      assert.equal(result.entries.length, 3);

      const alpha = result.entries.find((e) => e.id === "sample.alpha");
      assert.ok(alpha);
      assert.equal(alpha.source, "official");
      assert.equal(alpha.version, "1.1.0");
      assert.equal(alpha.tier, "elevated");
      assert.ok(alpha.badges.includes("official"));
      assert.ok(alpha.badges.includes("elevated"));
      assert.equal(alpha.badges.includes("safe"), false);

      const kernel = result.entries.find((e) => e.id === "sample.kernel");
      assert.ok(kernel);
      assert.equal(kernel.tier, "kernel");
      assert.ok(kernel.badges.includes("kernel"));
      assert.ok(kernel.badges.includes("sendSync"));
      assert.ok(kernel.badges.includes("setInterval"));
      assert.equal(kernel.badges.includes("safe"), false);

      const community = result.entries.find((e) => e.id === "someorg-cool-plugin");
      assert.ok(community);
      assert.equal(community.source, "community-v4");
      assert.equal(community.tier, undefined);
      assert.equal(community.archived, true);
      assert.equal(
        community.zipUrl,
        "https://github.com/SomeOrg/Cool-Plugin/archive/refs/heads/main.zip",
      );
      assert.ok(community.badges.includes("community-v4"));
      assert.ok(community.badges.includes("archived"));
      assert.ok(community.badges.includes("elevated"));
      assert.ok(community.badges.includes(".wasm"));
      assert.ok(community.badges.includes("sendSync"));
      assert.equal(community.badges.includes("safe"), false);

      const activeOnly = await market.list({ includeArchived: false });
      assert.equal(activeOnly.entries.length, 2);
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("supports ETag 304 reuse, TTL cache hit, and graceful offline fallback", async () => {
    const profileDir = makeTempProfile();
    officialHits = 0;
    lastIfNoneMatch = null;
    officialStatusOverride = null;

    try {
      let fakeNow = 1_700_000_000_000;
      const market = createMarketService({
        profileDir,
        now: () => fakeNow,
      });
      market.setSettings({
        officialRegistryUrl: `${baseUrl}/official.json`,
        communityRegistryUrl: `${baseUrl}/community.json`,
        cacheTtlMs: 1000,
      });

      const first = await market.list();
      assert.equal(first.official.fromCache, false);
      assert.equal(officialHits, 1);
      assert.ok(existsSync(join(profileDir, "cache", "y7nt-market-cache.json")));

      // Within TTL: no HTTP request
      fakeNow += 500;
      const cached = await market.list();
      assert.equal(cached.official.fromCache, true);
      assert.equal(cached.official.notModified, false);
      assert.equal(officialHits, 1);

      // Past TTL: sends If-None-Match and receives 304
      fakeNow += 2000;
      const revalidated = await market.list();
      assert.equal(officialHits, 2);
      assert.equal(lastIfNoneMatch, '"official-v1"');
      assert.equal(revalidated.official.notModified, true);
      assert.equal(revalidated.official.fromCache, true);
      assert.equal(revalidated.official.entries.length, 2);

      // Simulate server failure past TTL -> graceful offline fallback
      officialStatusOverride = 503;
      fakeNow += 2000;
      const offline = await market.list();
      assert.equal(offline.official.offlineFallback, true);
      assert.equal(offline.official.entries.length, 2);
      assert.ok(offline.warnings.some((w) => w.includes("offline fallback")));
    } finally {
      officialStatusOverride = null;
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("enforces 24h daily update throttle, semver compare, and permission escalation flag", async () => {
    assert.equal(compareSemver("1.0.0", "1.0.1"), -1);
    assert.equal(compareSemver("1.1.0", "1.0.9"), 1);
    assert.equal(compareSemver("1.0.0-alpha.1", "1.0.0"), -1);
    assert.equal(compareSemver("v1.2.3", "1.2.3+build.9"), 0);
    assert.equal(compareSemver("not-a-semver", "1.0.0"), null);

    const profileDir = makeTempProfile();
    try {
      let fakeNow = 1_800_000_000_000;
      const installed = [
        {
          id: "sample.alpha",
          version: "1.0.0",
          source: "official",
          permissions: ["fs:plugin-data"],
        },
        {
          id: "sample.kernel",
          version: "2.0.0",
          source: "official",
          permissions: [],
        },
        {
          id: "sample.alpha",
          version: "0.1.0",
          source: "community-v4",
          permissions: [],
        },
      ];

      const market = createMarketService({
        profileDir,
        now: () => fakeNow,
        getInstalledPlugins: () => installed,
      });
      market.setSettings({
        officialRegistryUrl: `${baseUrl}/official.json`,
        communityRegistryUrl: `${baseUrl}/community.json`,
      });

      const first = await market.checkUpdates();
      assert.equal(first.checked, true);
      assert.equal(first.updates.length, 1);
      assert.equal(first.updates[0].id, "sample.alpha");
      assert.equal(first.updates[0].installedVersion, "1.0.0");
      assert.equal(first.updates[0].latestVersion, "1.1.0");
      assert.equal(first.updates[0].requiresReapproval, true);
      assert.deepEqual(first.updates[0].addedPermissions, ["network:external"]);

      assert.equal(market.getCachedUpdates().length, 1);
      assert.ok(existsSync(join(profileDir, "configs", "y7nt-market.json")));

      // Within 24h: throttled
      fakeNow += DAILY_CHECK_INTERVAL_MS - 1000;
      const throttled = await market.checkUpdates();
      assert.equal(throttled.checked, false);
      assert.equal(throttled.reason, "throttled");
      assert.equal(throttled.updates.length, 1);

      // Force bypasses throttle
      const forced = await market.checkUpdates({ force: true });
      assert.equal(forced.checked, true);

      // Past 24h: runs again
      fakeNow += DAILY_CHECK_INTERVAL_MS + 1;
      const nextDay = await market.checkUpdates();
      assert.equal(nextDay.checked, true);

      // Disabled autoCheckUpdates skips non-forced check
      market.setSettings({ autoCheckUpdates: false });
      fakeNow += DAILY_CHECK_INTERVAL_MS + 1;
      const disabled = await market.checkUpdates();
      assert.equal(disabled.checked, false);
      assert.equal(disabled.reason, "disabled");

      // Schedule daily check returns clean disposer
      const stopDisabled = market.scheduleDailyCheck();
      stopDisabled();
      market.setSettings({ autoCheckUpdates: true });
      const stopActive = market.scheduleDailyCheck({ initialDelayMs: 60_000 });
      stopActive();
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("enforces redirect cap, scheme downgrade block, and download size cap", async () => {
    const okBuf = await downloadZipBuffer(`${baseUrl}/redirect/${MAX_REDIRECTS}`);
    assert.equal(sha256Hex(okBuf), goodZipSha);

    await assert.rejects(
      () => downloadZipBuffer(`${baseUrl}/redirect/${MAX_REDIRECTS + 1}`),
      /Too many redirects/,
    );
    await assert.rejects(
      () => downloadZipBuffer(`${baseUrl}/redirect-bad-scheme`),
      /Unsupported URL scheme/,
    );
    await assert.rejects(
      () => downloadZipBuffer(`${baseUrl}/zips/huge.zip`),
      /exceeds maximum allowed size/,
    );
    await assert.rejects(
      () => downloadZipBuffer(`${baseUrl}/zips/stream-too-big.zip`, { maxBytes: 2048 }),
      /exceeds maximum allowed size/,
    );
  });

  it("verifies SHA-256 strictly (fails closed on missing or tampered official hash)", async () => {
    const profileDir = makeTempProfile();
    try {
      // Missing SHA-256 for official entry fails closed
      await assert.rejects(
        () =>
          installPluginPackage({
            profileDir,
            entry: {
              source: "official",
              id: "sample.alpha",
              name: "Sample Alpha",
              version: "1.0.0",
              zipUrl: `${baseUrl}/zips/sample-alpha-1.0.0.zip`,
            },
          }),
        /SHA-256/,
      );

      // Tampered SHA-256 fails closed
      await assert.rejects(
        () =>
          installPluginPackage({
            profileDir,
            entry: {
              source: "official",
              id: "sample.alpha",
              name: "Sample Alpha",
              version: "1.0.0",
              zipUrl: `${baseUrl}/zips/sample-alpha-1.0.0.zip`,
              sha256: "0".repeat(64),
            },
          }),
        /SHA-256 mismatch/,
      );

      // Invalid plugin ID rejected
      await assert.rejects(
        () =>
          installPluginPackage({
            profileDir,
            entry: {
              source: "official",
              id: "../escape",
              name: "Escape",
              version: "1.0.0",
              zipUrl: `${baseUrl}/zips/sample-alpha-1.0.0.zip`,
              sha256: goodZipSha,
            },
          }),
        /Invalid plugin id/,
      );
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("rejects Zip-Slip, symlinks, entry overflow, uncompressed bombs, and unwraps up to 2 nested levels", () => {
    const profileDir = makeTempProfile();
    try {
      const zipSlipPosix = buildZip([{ name: "../evil.txt", data: "pwn" }]);
      assert.throws(() => extractZipSafely(zipSlipPosix, join(profileDir, "a")), /Zip-Slip/);

      const zipSlipWin = buildZip([{ name: "a\\..\\..\\evil.txt", data: "pwn" }]);
      assert.throws(() => extractZipSafely(zipSlipWin, join(profileDir, "b")), /Zip-Slip/);

      const zipAbs = buildZip([{ name: "/etc/passwd", data: "pwn" }]);
      assert.throws(() => extractZipSafely(zipAbs, join(profileDir, "c")), /absolute/);

      const zipNul = buildZip([{ name: "bad\0name.txt", data: "pwn" }]);
      assert.throws(() => extractZipSafely(zipNul, join(profileDir, "d")), /NUL/);

      const zipSymlink = buildZip([
        { name: "link", data: "/etc/passwd", unixMode: 0o120777 },
      ]);
      assert.throws(() => extractZipSafely(zipSymlink, join(profileDir, "e")), /symlink/);

      const manyZip = buildZip([
        { name: "1.txt", data: "1" },
        { name: "2.txt", data: "2" },
        { name: "3.txt", data: "3" },
      ]);
      assert.throws(
        () => extractZipSafely(manyZip, join(profileDir, "f"), { maxEntries: 2 }),
        /maximum entry count/,
      );

      const bombZip = buildZip([
        { name: "big.txt", data: Buffer.alloc(10_000, 65), method: 8 },
      ]);
      assert.throws(
        () => extractZipSafely(bombZip, join(profileDir, "g"), { maxUncompressedBytes: 4096 }),
        /maximum uncompressed size/,
      );

      // 2-level unwrap
      const out2 = join(profileDir, "unwrap2");
      const res2 = extractZipSafely(goodZip, out2);
      assert.equal(res2.unwrappedLevels, 2);
      assert.equal(res2.extractedFiles, 2);
      assert.ok(existsSync(join(out2, "manifest.json")));
      assert.ok(existsSync(join(out2, "index.js")));
      assert.equal(existsSync(join(out2, "__MACOSX")), false);

      // 3-level archive stops unwrapping at 2 levels
      const deepZip = buildZip([
        { name: "a/b/c/manifest.json", data: "{}", method: 0 },
      ]);
      const out3 = join(profileDir, "unwrap3");
      const res3 = extractZipSafely(deepZip, out3);
      assert.equal(res3.unwrappedLevels, 2);
      assert.ok(existsSync(join(out3, "c", "manifest.json")));
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("performs atomic staged swap and rolls back cleanly on failure", async () => {
    const profileDir = makeTempProfile();
    try {
      // Install v1.0.0
      const r1 = await installPluginPackage({
        profileDir,
        entry: {
          source: "official",
          id: "sample.alpha",
          name: "Sample Alpha",
          version: "1.0.0",
          zipUrl: `${baseUrl}/zips/sample-alpha-1.0.0.zip`,
          sha256: goodZipSha,
        },
      });
      assert.equal(r1.ok, true);
      assert.equal(r1.verified, true);
      assert.equal(r1.unwrappedLevels, 2);
      assert.ok(readFileSync(join(r1.installDir, "index.js"), "utf8").includes("1.0.0"));

      // Upgrade v1.1.0 fails in onAfterSwap -> rolls back to v1.0.0!
      await assert.rejects(
        () =>
          installPluginPackage({
            profileDir,
            entry: {
              source: "official",
              id: "sample.alpha",
              name: "Sample Alpha",
              version: "1.1.0",
              zipUrl: `${baseUrl}/zips/sample-alpha-1.1.0.zip`,
              sha256: upgradedZipSha,
            },
            onAfterSwap: () => {
              throw new Error("boom post-swap verification failed");
            },
          }),
        /boom post-swap/,
      );

      assert.ok(readFileSync(join(r1.installDir, "index.js"), "utf8").includes("1.0.0"));
      const leftover = readdirSync(join(profileDir, "plugins"));
      assert.deepEqual(leftover, ["sample.alpha"]);

      // Successful upgrade replaces cleanly with no temp dirs left behind
      const r2 = await installPluginPackage({
        profileDir,
        entry: {
          source: "official",
          id: "sample.alpha",
          name: "Sample Alpha",
          version: "1.1.0",
          zipUrl: `${baseUrl}/zips/sample-alpha-1.1.0.zip`,
          sha256: upgradedZipSha,
        },
        previousVersion: "1.0.0",
      });
      assert.equal(r2.ok, true);
      assert.equal(r2.previousVersion, "1.0.0");
      assert.ok(readFileSync(join(r2.installDir, "index.js"), "utf8").includes("1.1.0"));
      assert.deepEqual(readdirSync(join(profileDir, "plugins")), ["sample.alpha"]);
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("detects replaces conflicts and blocks install unless explicitly allowed", async () => {
    const profileDir = makeTempProfile();
    try {
      const entry = {
        source: "official",
        id: "sample.alpha",
        name: "Sample Alpha",
        version: "1.1.0",
        replaces: ["legacy-alpha"],
        zipUrl: `${baseUrl}/zips/sample-alpha-1.1.0.zip`,
        sha256: upgradedZipSha,
      };
      const installed = [{ id: "legacy-alpha", version: "0.9.0" }];

      const conflicts = checkReplacesConflicts(entry, installed);
      assert.deepEqual(conflicts, [
        {
          targetId: "legacy-alpha",
          installedVersion: "0.9.0",
          replacedBy: "sample.alpha",
          replacedByName: "Sample Alpha",
        },
      ]);

      // Already-disabled plugins must be ignored by checkReplacesConflicts
      assert.deepEqual(
        checkReplacesConflicts(entry, [{ id: "legacy-alpha", version: "0.9.0", disabled: true }]),
        [],
      );

      const market = createMarketService({
        profileDir,
        getInstalledPlugins: () => installed,
      });
      market.setSettings({
        officialRegistryUrl: `${baseUrl}/official.json`,
        communityRegistryUrl: `${baseUrl}/community.json`,
      });

      await assert.rejects(
        () => market.install(entry),
        (err) => {
          assert.equal(err.code, "ERR_REPLACES_CONFLICT");
          assert.deepEqual(err.conflicts, conflicts);
          assert.match(err.message, /检测到与已启用的同功能旧插件冲突：legacy-alpha@0\.9\.0/);
          return true;
        },
      );

      // Installing when conflicting plugin is disabled succeeds without allowReplaceConflicts
      const okDisabled = await market.install(entry, {
        installedPlugins: [{ id: "legacy-alpha", version: "0.9.0", disabled: true }],
      });
      assert.equal(okDisabled.ok, true);

      const ok = await market.install(entry, { allowReplaceConflicts: true });
      assert.equal(ok.ok, true);
      assert.deepEqual(ok.replacedPlugins, ["legacy-alpha"]);
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("supports mirror presets, GitHub host rewriting without double-prefixing, and autoFallbackMirror (never on SHA-256 mismatch)", async () => {
    assert.deepEqual(MIRROR_PRESETS, {
      direct: "",
      "gh-proxy": "https://gh-proxy.com/",
      ghfast: "https://ghfast.top/",
      "ghproxy-net": "https://ghproxy.net/",
    });
    assert.equal(resolveMirrorPrefix("direct"), "");
    assert.equal(resolveMirrorPrefix("gh-proxy"), "https://gh-proxy.com/");
    assert.equal(resolveMirrorPrefix("ghfast"), "https://ghfast.top/");
    assert.equal(resolveMirrorPrefix("ghproxy-net"), "https://ghproxy.net/");
    assert.equal(resolveMirrorPrefix("https://custom.mirror.example"), "https://custom.mirror.example/");
    assert.equal(resolveMirrorPrefix("http://127.0.0.1:9000"), "http://127.0.0.1:9000/");
    assert.throws(() => resolveMirrorPrefix("javascript:alert(1)"));
    assert.throws(() => resolveMirrorPrefix("file:///etc/passwd"));
    assert.throws(() => resolveMirrorPrefix("http://public-mirror.example/"));

    // All 4 GitHub hosts rewrite cleanly and do NOT double-prefix
    for (const hostUrl of [
      "https://github.com/a/b/archive/main.zip",
      "https://raw.githubusercontent.com/a/b/main/registry.json",
      "https://codeload.github.com/a/b/zip/refs/heads/main",
      "https://objects.githubusercontent.com/release/asset.zip",
    ]) {
      const once = applyMirrorPrefix(hostUrl, "gh-proxy");
      assert.equal(once, `https://gh-proxy.com/${hostUrl}`);
      assert.equal(applyMirrorPrefix(once, "gh-proxy"), once);
    }
    assert.equal(
      applyMirrorPrefix("https://evil-github.com/a.zip", "gh-proxy"),
      "https://evil-github.com/a.zip",
    );

    // Fallback on network error / 5xx / 429 / 408
    const profileDir = makeTempProfile();
    try {
      const seenUrls = [];
      const mockFetch = async (url) => {
        seenUrls.push(String(url));
        if (String(url).startsWith("https://raw.githubusercontent.com/")) {
          throw new TypeError("fetch failed");
        }
        if (String(url).startsWith("https://gh-proxy.com/")) {
          return new Response("bad gateway", { status: 502 });
        }
        if (String(url).startsWith("https://ghfast.top/")) {
          return new Response(JSON.stringify({ plugins: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json", ETag: '"fast-1"' },
          });
        }
        return new Response("unexpected", { status: 500 });
      };

      const res = await fetchRegistrySource({
        profileDir,
        source: "official",
        url: "https://raw.githubusercontent.com/psenY/Y7NT-Plugins/main/registry.json",
        mirrorPrefix: "direct",
        autoFallbackMirror: true,
        fetchImpl: mockFetch,
      });
      assert.equal(res.error, undefined);
      assert.equal(res.usedMirror, "ghfast");
      assert.equal(seenUrls.length, 3);
      assert.ok(seenUrls[0].startsWith("https://raw.githubusercontent.com/"));
      assert.ok(seenUrls[1].startsWith("https://gh-proxy.com/"));
      assert.ok(seenUrls[2].startsWith("https://ghfast.top/"));

      // 404 must NOT trigger fallback
      const seen404 = [];
      const res404 = await fetchRegistrySource({
        profileDir,
        source: "official",
        url: "https://raw.githubusercontent.com/psenY/Y7NT-Plugins/main/missing.json",
        mirrorPrefix: "direct",
        autoFallbackMirror: true,
        force: true,
        fetchImpl: async (url) => {
          seen404.push(String(url));
          return new Response("not found", { status: 404 });
        },
      });
      assert.equal(seen404.length, 1);
      assert.match(res404.error, /HTTP 404/);

      // SHA-256 mismatch during install must NEVER fall back to another mirror
      const shaAttempts = [];
      await assert.rejects(
        () =>
          installPluginPackage({
            profileDir,
            entry: {
              source: "official",
              id: "sample.tamper",
              name: "Tamper",
              version: "1.0.0",
              zipUrl: "https://github.com/psenY/Y7NT-Plugins/releases/download/v1/tamper.zip",
              sha256: "f".repeat(64),
            },
            mirrorPrefix: "direct",
            autoFallbackMirror: true,
            fetchImpl: async (url) => {
              shaAttempts.push(String(url));
              return new Response(goodZip, { status: 200 });
            },
          }),
        /SHA-256 mismatch/,
      );
      assert.equal(shaAttempts.length, 1);
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("handles securityProfile 'bot', strict tier separation, metadata preservation, offline cache across mirrors, and non-advancing lastCheckedAt", async () => {
    const parsedOfficial = parseRegistryPayload(
      {
        plugins: [
          {
            id: "y7nt-bot-onebot11",
            name: "OneBot 11",
            version: "0.1.0",
            tier: "kernel",
            securityProfile: "bot",
            author: "psenY",
            license: "MIT",
            homepage: "https://github.com/psenY/Y7NT-Plugins",
          },
          {
            id: "y7nt-anti-recall",
            name: "Anti-Recall",
            version: "0.1.0",
            tier: "elevated",
            securityProfile: "safe",
          },
          {
            id: "y7nt-devtools",
            name: "DevTools",
            version: "0.1.0",
            tier: "safe",
            securityProfile: "safe",
          },
        ],
      },
      "official",
    );
    const bot = parsedOfficial.find((e) => e.id === "y7nt-bot-onebot11");
    assert.equal(bot.securityProfile, "bot");
    assert.equal(bot.tier, "kernel");
    assert.deepEqual(bot.badges, ["official", "kernel"]);
    assert.equal(bot.author, "psenY");
    assert.equal(bot.license, "MIT");
    assert.equal(bot.homepage, "https://github.com/psenY/Y7NT-Plugins");

    const antiRecall = parsedOfficial.find((e) => e.id === "y7nt-anti-recall");
    assert.equal(antiRecall.tier, "elevated");
    assert.deepEqual(antiRecall.badges, ["official", "elevated"]);

    const devtools = parsedOfficial.find((e) => e.id === "y7nt-devtools");
    assert.equal(devtools.tier, "safe");
    assert.deepEqual(devtools.badges, ["official"]);

    const parsedCommunity = parseRegistryPayload(
      [{ repo: "Org/SomeV4", name: "Some V4", securityProfile: "safe" }],
      "community-v4",
    );
    assert.equal(parsedCommunity[0].tier, undefined);
    assert.equal(parsedCommunity[0].badges.includes("safe"), false);

    // Offline fallback across mirror switches + non-advancing lastCheckedAt + invalid payload not cached
    const profileDir = makeTempProfile();
    try {
      const seenIfNoneMatch = [];
      let mode = "ok";
      let fakeNow = 1_900_000_000_000;
      const mockFetch = async (url, init) => {
        const hdrs = init?.headers ?? {};
        seenIfNoneMatch.push({ url: String(url), inm: hdrs["If-None-Match"] ?? null });
        if (mode === "ok") {
          return new Response(
            JSON.stringify({ plugins: [{ id: "ok.one", version: "1.0.0", tier: "safe" }] }),
            { status: 200, headers: { "Content-Type": "application/json", ETag: '"direct-etag"' } },
          );
        }
        if (mode === "redirect") {
          if (String(url).includes("registry.json")) {
            return new Response(null, {
              status: 302,
              headers: { Location: "https://objects.githubusercontent.com/redirected.json" },
            });
          }
          return new Response(
            JSON.stringify({ plugins: [{ id: "ok.one", version: "1.1.0", tier: "safe" }] }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (mode === "bad-payload") {
          return new Response(JSON.stringify({ error: "rate limited" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        throw new TypeError("offline");
      };

      const market = createMarketService({
        profileDir,
        now: () => fakeNow,
        fetchImpl: mockFetch,
        getInstalledPlugins: () => [{ id: "ok.one", version: "0.9.0", source: "official" }],
      });
      const firstCheck = await market.checkUpdates({ force: true });
      assert.equal(firstCheck.checked, true);
      const savedLastCheckedAt = firstCheck.lastCheckedAt;
      assert.equal(savedLastCheckedAt, fakeNow);

      // Invalid HTTP 200 payload rejected and cache preserved
      mode = "bad-payload";
      fakeNow += 5000;
      const badRes = await fetchRegistrySource({
        profileDir,
        source: "official",
        url: "https://raw.githubusercontent.com/psenY/Y7NT-Plugins/main/registry.json",
        mirrorPrefix: "direct",
        autoFallbackMirror: false,
        force: true,
        now: () => fakeNow,
        fetchImpl: mockFetch,
      });
      assert.equal(badRes.offlineFallback, true);
      assert.match(badRes.error, /Invalid registry payload/);
      assert.equal(badRes.entries[0].id, "ok.one");

      // Switch mirror while offline -> STILL finds canonical cache fallback & does NOT advance lastCheckedAt!
      mode = "offline";
      market.setSettings({ mirrorPreset: "gh-proxy", autoFallbackMirror: false });
      assert.equal(market.getSettings().mirrorPrefix, "https://gh-proxy.com/");
      fakeNow += DAILY_CHECK_INTERVAL_MS + 10_000;
      const offlineCheck = await market.checkUpdates();
      assert.equal(offlineCheck.checked, false);
      assert.equal(offlineCheck.offlineFallback, true);
      assert.equal(offlineCheck.lastCheckedAt, savedLastCheckedAt);

      // Redirect hop strips If-None-Match (expired TTL, non-forced revalidation)
      mode = "redirect";
      seenIfNoneMatch.length = 0;
      const redirRes = await fetchRegistrySource({
        profileDir,
        source: "official",
        url: "https://raw.githubusercontent.com/psenY/Y7NT-Plugins/main/registry.json",
        mirrorPrefix: "direct",
        autoFallbackMirror: false,
        ttlMs: 0,
        force: false,
        now: () => fakeNow,
        fetchImpl: mockFetch,
      });
      assert.equal(redirRes.entries[0].version, "1.1.0");
      assert.equal(seenIfNoneMatch[0].inm, '"direct-etag"');
      assert.equal(seenIfNoneMatch[1].inm, null);
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("uses 15-min default cache TTL and refresh()/force:true completely bypasses cache with no-cache/no-store and no If-None-Match", async () => {
    assert.equal(DEFAULT_CACHE_TTL_MS, 15 * 60 * 1000);
    const profileDir = makeTempProfile();
    try {
      let fakeNow = 2_000_000_000_000;
      const recordedCalls = [];
      let serverVersion = "0.1.0";
      let serverDesc = "English v0.1.0";
      let serverEtag = '"etag-010"';

      const mockFetch = async (url, init) => {
        const hdrs = init?.headers ?? {};
        recordedCalls.push({
          url: String(url),
          ifNoneMatch: hdrs["If-None-Match"] ?? hdrs["if-none-match"] ?? null,
          cacheControl: hdrs["Cache-Control"] ?? hdrs["cache-control"] ?? null,
          cacheMode: init?.cache ?? null,
        });
        if (String(url).includes("community")) {
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { "Content-Type": "application/json", ETag: '"comm-1"' },
          });
        }
        return new Response(
          JSON.stringify({
            plugins: [
              {
                id: "y7nt-anti-recall",
                name: "防撤回",
                version: serverVersion,
                description: serverDesc,
                tier: "elevated",
              },
            ],
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json", ETag: serverEtag },
          },
        );
      };

      const market = createMarketService({
        profileDir,
        now: () => fakeNow,
        fetchImpl: mockFetch,
      });

      // Seed v0.1.0 cache
      const initial = await market.list();
      assert.equal(initial.entries[0].version, "0.1.0");
      assert.equal(initial.usedMirror, "direct");
      assert.equal(initial.fallbackUsed, false);
      assert.equal(initial.checkedAt, fakeNow);
      assert.equal(initial.offlineFallback, false);

      // Still cached within 15 min TTL
      fakeNow += 14 * 60 * 1000;
      const withinTtl = await market.list();
      assert.equal(withinTtl.official.fromCache, true);
      assert.equal(withinTtl.entries[0].version, "0.1.0");

      // Server updates to v0.2.0 Chinese release; refresh() MUST bypass disk cache even within TTL
      serverVersion = "0.2.0";
      serverDesc = "中文 v0.2.0";
      serverEtag = '"etag-020"';
      recordedCalls.length = 0;

      // Also corrupt disk cache to prove force:true does NOT read it before fetching!
      writeFileSync(join(profileDir, "cache", "y7nt-market-cache.json"), "{corrupt-json", "utf8");

      const refreshed = await market.refresh();
      assert.equal(refreshed.official.fromCache, false);
      assert.equal(refreshed.entries[0].version, "0.2.0");
      assert.equal(refreshed.entries[0].description, "中文 v0.2.0");
      assert.equal(refreshed.usedMirror, "direct");
      assert.equal(refreshed.fallbackUsed, false);
      assert.equal(refreshed.checkedAt, fakeNow);
      assert.equal(refreshed.offlineFallback, false);

      const officialCall = recordedCalls.find((c) => c.url.includes("Y7NT-Plugins"));
      assert.ok(officialCall, "expected official registry fetch call");
      assert.equal(officialCall.ifNoneMatch, null, "force/refresh MUST omit If-None-Match");
      assert.equal(officialCall.cacheControl, "no-cache", "force/refresh MUST send Cache-Control: no-cache");
      assert.equal(officialCall.cacheMode, "no-store", "force/refresh MUST pass cache: 'no-store'");

      // Past 15 min TTL triggers automatic revalidation on normal list()
      fakeNow += 16 * 60 * 1000;
      recordedCalls.length = 0;
      await market.list();
      const ttlCall = recordedCalls.find((c) => c.url.includes("Y7NT-Plugins"));
      assert.ok(ttlCall, "expected revalidation after 15-min TTL");
      assert.equal(ttlCall.ifNoneMatch, '"etag-020"');
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("blocks spoofed install entries and enforces official registry verification in install/installById", async () => {
    const profileDir = makeTempProfile();
    try {
      const market = createMarketService({ profileDir });
      market.setSettings({
        officialRegistryUrl: `${baseUrl}/official.json`,
        communityRegistryUrl: `${baseUrl}/community.json`,
      });

      // Spoofed zipUrl on official entry rejected
      await assert.rejects(
        () =>
          market.install({
            source: "official",
            id: "sample.alpha",
            name: "Spoofed Alpha",
            version: "1.1.0",
            zipUrl: `${baseUrl}/zips/sample-alpha-1.0.0.zip`,
            sha256: goodZipSha,
          }),
        /zipUrl does not match official registry/,
      );

      // Spoofed sha256 on official entry rejected
      await assert.rejects(
        () =>
          market.install({
            source: "official",
            id: "sample.alpha",
            name: "Spoofed Alpha",
            version: "1.1.0",
            zipUrl: `${baseUrl}/zips/sample-alpha-1.1.0.zip`,
            sha256: "0".repeat(64),
          }),
        /sha256 does not match official registry/,
      );

      // Spoofed source: "community-v4" for an official plugin ID rejected
      await assert.rejects(
        () =>
          market.install({
            source: "community-v4",
            id: "sample.alpha",
            name: "Downgraded Alpha",
            version: "1.1.0",
            zipUrl: `${baseUrl}/zips/sample-alpha-1.0.0.zip`,
          }),
        /belongs to the official registry/,
      );

      // installById with official/<id> verifies and installs cleanly
      const installed = await market.installById("official/sample.alpha");
      assert.equal(installed.ok, true);
      assert.equal(installed.source, "official");
      assert.equal(installed.verified, true);
      assert.equal(installed.sha256, upgradedZipSha);
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("exports valid Manifest vNext and activates cleanly using profile root without forbidden APIs", () => {
    assert.equal(manifest.manifestVersion, 2);
    assert.equal(manifest.id, "y7nt.plugin-market");
    assert.equal(manifest.version, "1.1.4");
    assert.ok(manifest.services?.provides?.includes("y7nt.market"));

    const profileDir = makeTempProfile();
    const pluginDir = join(profileDir, "plugins", manifest.id);
    const dataDir = join(profileDir, "data", manifest.id);
    mkdirSync(pluginDir, { recursive: true });
    mkdirSync(dataDir, { recursive: true });
    const services = new Map();
    const effects = [];

    try {
      activate({
        manifest,
        mode: "headless",
        paths: {
          pluginDir,
          dataDir,
          configDir: join(profileDir, "configs", manifest.id),
          cacheDir: join(profileDir, "cache"),
          logsDir: join(profileDir, "logs"),
          accountsDir: join(profileDir, "accounts"),
        },
        logger: {
          debug() {},
          info() {},
          warn() {},
          error() {},
          child() {
            return this;
          },
          recent() {
            return [];
          },
        },
        config: {
          get: () => ({ autoCheckUpdates: false }),
          async set() {},
          async patch(p) {
            return p;
          },
          onChange: () => () => {},
        },
        services: {
          register(id, impl) {
            services.set(id, impl);
            return () => services.delete(id);
          },
          get: (id) => services.get(id),
          has: (id) => services.has(id),
          list: () => [...services.keys()],
        },
        electron: {},
        native: {},
        router: {},
        isolate() {
          throw new Error("unused");
        },
        effect(fn) {
          effects.push(fn);
          return fn;
        },
        getMetrics() {
          throw new Error("unused");
        },
      });

      assert.equal(services.has("y7nt.market"), true);
      const marketSvc = services.get("y7nt.market");
      assert.equal(typeof marketSvc.dispose, "function");

      // Settings must land at <profile>/configs/y7nt-market.json, NOT <profile>/data/y7nt.plugin-market/configs/
      marketSvc.setSettings({ mirrorPreset: "ghfast" });
      assert.equal(existsSync(join(profileDir, "configs", "y7nt-market.json")), true);
      assert.equal(existsSync(join(dataDir, "configs", "y7nt-market.json")), false);

      // dispose() is idempotent and cancels active daily check timers
      marketSvc.setSettings({ autoCheckUpdates: true });
      const stopExtra = marketSvc.scheduleDailyCheck({ initialDelayMs: 60_000 });
      marketSvc.dispose();
      marketSvc.dispose();
      stopExtra();
      // Subsequent schedules after dispose are no-ops
      const stopAfterDispose = marketSvc.scheduleDailyCheck({ initialDelayMs: 0 });
      stopAfterDispose();

      for (const fn of effects.reverse()) fn();
      assert.equal(services.has("y7nt.market"), false);

      // Guardrail scan on source files
      const srcDir = new URL("../src/", import.meta.url);
      for (const file of readdirSync(srcDir)) {
        if (!file.endsWith(".ts")) continue;
        const text = readFileSync(new URL(file, srcDir), "utf8");
        assert.equal(/\bsendSync\b/.test(text), false, `${file} must not use sendSync`);
        assert.equal(/\bsetInterval\b/.test(text), false, `${file} must not use setInterval`);
        assert.equal(
          /\bXMLHttpRequest\b/.test(text),
          false,
          `${file} must not use XMLHttpRequest`,
        );
        assert.equal(/@ts-ignore/.test(text), false, `${file} must not use @ts-ignore`);
        assert.equal(/(?::\s*any\b|\bas\s+any\b|<any>)/.test(text), false, `${file} must not use any`);
      }
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("validates staged manifest.json before atomic swap and leaves existing plugin intact on ERR_INVALID_MANIFEST", async () => {
    const profileDir = makeTempProfile();
    try {
      // Seed valid v1.0.0 plugin
      const r1 = await installPluginPackage({
        profileDir,
        entry: {
          source: "official",
          id: "sample.alpha",
          name: "Sample Alpha",
          version: "1.0.0",
          zipUrl: `${baseUrl}/zips/sample-alpha-1.0.0.zip`,
          sha256: goodZipSha,
        },
      });
      assert.equal(r1.ok, true);
      assert.equal(r1.rolledBack, false);

      const badCases = [
        {
          label: "missing manifest.json",
          zip: buildZip([{ name: "index.js", data: "export default {};" }]),
        },
        {
          label: "invalid JSON",
          zip: buildZip([{ name: "manifest.json", data: "{not-json" }]),
        },
        {
          label: "array JSON",
          zip: buildZip([{ name: "manifest.json", data: "[]" }]),
        },
        {
          label: "wrong manifestVersion",
          zip: buildZip([{ name: "manifest.json", data: JSON.stringify({ manifestVersion: 1, id: "sample.alpha" }) }]),
        },
        {
          label: "mismatched vNext id",
          zip: buildZip([{ name: "manifest.json", data: JSON.stringify({ manifestVersion: 2, id: "other.plugin" }) }]),
        },
        {
          label: "mismatched v4 slug",
          zip: buildZip([{ name: "manifest.json", data: JSON.stringify({ manifest_version: 4, slug: "other-slug" }) }]),
        },
      ];

      for (const bad of badCases) {
        const sha = sha256Hex(bad.zip);
        let caught;
        try {
          await installPluginPackage({
            profileDir,
            entry: {
              source: "official",
              id: "sample.alpha",
              name: "Sample Alpha",
              version: "2.0.0",
              zipUrl: "https://github.com/psenY/Y7NT-Plugins/releases/download/v2/bad.zip",
              sha256: sha,
            },
            fetchImpl: async () => new Response(bad.zip, { status: 200 }),
          });
        } catch (err) {
          caught = err;
        }
        assert.ok(caught, `expected failure for ${bad.label}`);
        assert.equal(caught.code, "ERR_INVALID_MANIFEST", `expected ERR_INVALID_MANIFEST for ${bad.label}`);
        assert.ok(
          readFileSync(join(r1.installDir, "index.js"), "utf8").includes("1.0.0"),
          `existing plugin must stay untouched for ${bad.label}`,
        );
        assert.deepEqual(readdirSync(join(profileDir, "plugins")), ["sample.alpha"]);
      }

      // Case-insensitive vNext id match succeeds
      const mixedCaseZip = buildZip([
        {
          name: "manifest.json",
          data: JSON.stringify({ manifestVersion: 2, id: "Sample.Alpha", version: "1.2.0" }),
        },
        { name: "index.js", data: "export const v = '1.2.0';\n" },
      ]);
      const r2 = await installPluginPackage({
        profileDir,
        entry: {
          source: "official",
          id: "sample.alpha",
          name: "Sample Alpha",
          version: "1.2.0",
          zipUrl: "https://github.com/psenY/Y7NT-Plugins/releases/download/v1.2/ok.zip",
          sha256: sha256Hex(mixedCaseZip),
        },
        fetchImpl: async () => new Response(mixedCaseZip, { status: 200 }),
      });
      assert.equal(r2.ok, true);
      assert.ok(readFileSync(join(r2.installDir, "index.js"), "utf8").includes("1.2.0"));

      // onAfterSwap failure sets rolledBack: true and restores previous version
      let swapErr;
      try {
        await installPluginPackage({
          profileDir,
          entry: {
            source: "official",
            id: "sample.alpha",
            name: "Sample Alpha",
            version: "1.1.0",
            zipUrl: `${baseUrl}/zips/sample-alpha-1.1.0.zip`,
            sha256: upgradedZipSha,
          },
          onAfterSwap: () => {
            throw new Error("post-swap check failed");
          },
        });
      } catch (err) {
        swapErr = err;
      }
      assert.ok(swapErr);
      assert.equal(swapErr.rolledBack, true);
      assert.ok(readFileSync(join(r2.installDir, "index.js"), "utf8").includes("1.2.0"));

      // Valid LLQQNT v4 manifest matching repo slug when source === "community-v4"
      const v4Dir = join(profileDir, "v4-stage");
      mkdirSync(v4Dir, { recursive: true });
      writeFileSync(
        join(v4Dir, "manifest.json"),
        JSON.stringify({ manifest_version: 4, slug: "Cool-Plugin", name: "Cool" }),
        "utf8",
      );
      assert.doesNotThrow(() =>
        validateStagedManifest(v4Dir, {
          source: "community-v4",
          id: "someorg-cool-plugin",
          name: "Cool Plugin",
          version: "1.0.0",
          repo: "SomeOrg/Cool-Plugin",
        }),
      );
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("supports community-v4 main -> master 404 fallback without weakening SHA-256 fail-closed", async () => {
    // No branch/zipUrl -> attaches master fallbackZipUrls
    const implicitBranch = normalizeRegistryEntry(
      { repo: "SomeOrg/LegacyRepo", name: "Legacy" },
      "community-v4",
    );
    assert.ok(implicitBranch);
    assert.equal(
      implicitBranch.zipUrl,
      "https://github.com/SomeOrg/LegacyRepo/archive/refs/heads/main.zip",
    );
    assert.deepEqual(implicitBranch.fallbackZipUrls, [
      "https://github.com/SomeOrg/LegacyRepo/archive/refs/heads/master.zip",
    ]);

    // Explicit branch -> NO fallbackZipUrls
    const explicitBranch = normalizeRegistryEntry(
      { repo: "SomeOrg/CustomBranch", branch: "dev", name: "Custom" },
      "community-v4",
    );
    assert.ok(explicitBranch);
    assert.equal(explicitBranch.fallbackZipUrls, undefined);

    // Explicit zipUrl -> NO fallbackZipUrls
    const explicitZip = normalizeRegistryEntry(
      {
        repo: "SomeOrg/CustomZip",
        zipUrl: "https://github.com/SomeOrg/CustomZip/releases/download/v1/pkg.zip",
      },
      "community-v4",
    );
    assert.ok(explicitZip);
    assert.equal(explicitZip.fallbackZipUrls, undefined);

    const profileDir = makeTempProfile();
    try {
      const masterZip = buildZip([
        {
          name: "LegacyRepo-master/manifest.json",
          data: JSON.stringify({ manifest_version: 4, slug: "LegacyRepo", name: "Legacy" }),
        },
        { name: "LegacyRepo-master/main.js", data: "console.log('ok');\n" },
      ]);

      const requestedUrls = [];
      const installed = await installPluginPackage({
        profileDir,
        entry: implicitBranch,
        autoFallbackMirror: false,
        fetchImpl: async (url) => {
          requestedUrls.push(String(url));
          if (String(url).endsWith("/main.zip")) {
            return new Response("not found", { status: 404 });
          }
          if (String(url).endsWith("/master.zip")) {
            return new Response(masterZip, { status: 200 });
          }
          return new Response("unexpected", { status: 500 });
        },
      });
      assert.equal(installed.ok, true);
      assert.deepEqual(requestedUrls, [
        "https://github.com/SomeOrg/LegacyRepo/archive/refs/heads/main.zip",
        "https://github.com/SomeOrg/LegacyRepo/archive/refs/heads/master.zip",
      ]);
      assert.ok(installed.attempts?.some((a) => a.status === 404 && a.errorCode === "ERR_HTTP_404"));

      // SHA-256 mismatch on primary URL must NEVER fall back to master.zip
      const shaUrls = [];
      let shaErr;
      try {
        await installPluginPackage({
          profileDir,
          entry: {
            ...implicitBranch,
            id: "sha-fail-v4",
            sha256: "a".repeat(64),
          },
          autoFallbackMirror: false,
          fetchImpl: async (url) => {
            shaUrls.push(String(url));
            return new Response(masterZip, { status: 200 });
          },
        });
      } catch (err) {
        shaErr = err;
      }
      assert.ok(shaErr instanceof MarketError);
      assert.equal(shaErr.code, "ERR_SHA256_MISMATCH");
      assert.equal(shaUrls.length, 1);
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("retries next mirror when proxy returns HTTP 200 HTML instead of ZIP magic bytes", async () => {
    const profileDir = makeTempProfile();
    try {
      const seen = [];
      const res = await installPluginPackage({
        profileDir,
        entry: {
          source: "official",
          id: "sample.alpha",
          name: "Sample Alpha",
          version: "1.0.0",
          zipUrl: "https://github.com/psenY/Y7NT-Plugins/releases/download/v1/alpha.zip",
          sha256: goodZipSha,
        },
        mirrorPrefix: "direct",
        autoFallbackMirror: true,
        fetchImpl: async (url) => {
          seen.push(String(url));
          if (String(url).startsWith("https://github.com/")) {
            return new Response("<html><body>502 Proxy Error</body></html>", {
              status: 200,
              headers: { "Content-Type": "text/html" },
            });
          }
          if (String(url).startsWith("https://gh-proxy.com/")) {
            return new Response(goodZip, {
              status: 200,
              headers: { "Content-Type": "application/zip" },
            });
          }
          return new Response("unexpected", { status: 500 });
        },
      });
      assert.equal(res.ok, true);
      assert.equal(res.usedMirror, "gh-proxy");
      assert.equal(seen.length, 2);
      assert.ok(res.attempts?.length >= 1);
      assert.equal(res.attempts[0].status, 200);
      assert.equal(res.attempts[0].errorCode, "ERR_NOT_ZIP");
      assert.equal(typeof res.attempts[0].durationMs, "number");

      // All mirrors returning HTML fails with ERR_NOT_ZIP
      let allHtmlErr;
      try {
        await downloadZipBuffer("https://github.com/psenY/Y7NT-Plugins/releases/download/v1/alpha.zip", {
          mirrorPrefix: "direct",
          autoFallbackMirror: true,
          fetchImpl: async () => new Response("<html>captive portal</html>", { status: 200 }),
        });
      } catch (err) {
        allHtmlErr = err;
      }
      assert.ok(allHtmlErr instanceof MarketError);
      assert.equal(allHtmlErr.code, "ERR_NOT_ZIP");
      assert.equal(allHtmlErr.attempts?.length, 4);
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("allows safe mixed-case plugin IDs while rejecting traversal and reserved names", () => {
    assert.equal(isValidPluginId("My-V4-Plugin.1"), true);
    assert.equal(isValidPluginId("sample.alpha"), true);
    assert.equal(isValidPluginId("../escape"), false);
    assert.equal(isValidPluginId("a/b"), false);
    assert.equal(isValidPluginId("a\\b"), false);
    assert.equal(isValidPluginId("bad\0id"), false);
    assert.equal(isValidPluginId("__proto__"), false);
    assert.equal(isValidPluginId("constructor"), false);
    assert.equal(isValidPluginId("Constructor"), false);
    assert.equal(isValidPluginId("prototype"), false);
  });

  it("populates structured errorCode/attempts and fixes fetchDualRegistry usedMirror when official fails", async () => {
    const profileDir = makeTempProfile();
    try {
      const dual = await fetchDualRegistry({
        profileDir,
        settings: {
          autoCheckUpdates: true,
          mirrorPrefix: "direct",
          autoFallbackMirror: true,
          officialRegistryUrl: "https://raw.githubusercontent.com/psenY/Y7NT-Plugins/main/missing.json",
          communityRegistryUrl: "https://raw.githubusercontent.com/LiteLoaderQQNT/LiteLoaderQQNT-Plugin-List/v4/plugins.json",
        },
        fetchImpl: async (url) => {
          const s = String(url);
          if (s.includes("Y7NT-Plugins")) {
            return new Response("not found", { status: 404 });
          }
          if (s.startsWith("https://raw.githubusercontent.com/")) {
            throw new TypeError("network reset");
          }
          if (s.startsWith("https://gh-proxy.com/")) {
            return new Response("bad gateway", { status: 502 });
          }
          if (s.startsWith("https://ghfast.top/")) {
            return new Response(
              JSON.stringify([{ repo: "Org/Demo", name: "Demo" }]),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          }
          return new Response("unexpected", { status: 500 });
        },
      });

      assert.equal(dual.official.errorCode, "ERR_HTTP_404");
      assert.equal(dual.official.attempts?.length, 1);
      assert.equal(dual.official.attempts[0].status, 404);
      assert.equal(dual.official.attempts[0].mirror, "direct");
      assert.equal(typeof dual.official.attempts[0].durationMs, "number");

      assert.equal(dual.community.errorCode, undefined);
      assert.equal(dual.community.usedMirror, "ghfast");
      assert.equal(dual.community.attempts?.length, 2);
      assert.equal(dual.community.attempts[0].errorCode, "ERR_NETWORK");
      assert.equal(dual.community.attempts[1].status, 502);

      // Top-level usedMirror reflects the actual successful mirror (community's "ghfast"), NOT failed official's "direct"
      assert.equal(dual.usedMirror, "ghfast");
      assert.equal(dual.fallbackUsed, true);
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("invokes onRollback right after backup restore, never masks errors, and skips when swap never happened", async () => {
    const profileDir = makeTempProfile();
    try {
      const targetEntryV1 = {
        source: "official",
        id: "sample.alpha",
        name: "Sample Alpha",
        version: "1.0.0",
        zipUrl: `${baseUrl}/zips/sample-alpha-1.0.0.zip`,
        sha256: goodZipSha,
      };
      const targetEntryV2 = {
        source: "official",
        id: "sample.alpha",
        name: "Sample Alpha",
        version: "1.1.0",
        zipUrl: `${baseUrl}/zips/sample-alpha-1.1.0.zip`,
        sha256: upgradedZipSha,
      };

      // 1) Fresh install failure after swap has no backupDir -> onRollback must NOT run.
      let freshRollbackCalls = 0;
      await assert.rejects(
        () =>
          installPluginPackage({
            profileDir,
            entry: targetEntryV1,
            onAfterSwap: () => {
              throw new Error("fresh post-swap failure");
            },
            onRollback: () => {
              freshRollbackCalls += 1;
            },
          }),
        /fresh post-swap failure/,
      );
      assert.equal(freshRollbackCalls, 0);

      // Install v1.0.0 cleanly.
      const installed = await installPluginPackage({
        profileDir,
        entry: targetEntryV1,
      });
      assert.equal(installed.ok, true);
      assert.ok(readFileSync(join(installed.installDir, "index.js"), "utf8").includes("1.0.0"));

      // 2) Failure in onBeforeSwap (swap never occurred) -> onRollback must NOT run.
      let preSwapRollbackCalls = 0;
      await assert.rejects(
        () =>
          installPluginPackage({
            profileDir,
            entry: targetEntryV2,
            onBeforeSwap: () => {
              throw new Error("pre-swap validation aborted");
            },
            onRollback: () => {
              preSwapRollbackCalls += 1;
            },
          }),
        /pre-swap validation aborted/,
      );
      assert.equal(preSwapRollbackCalls, 0);
      assert.ok(readFileSync(join(installed.installDir, "index.js"), "utf8").includes("1.0.0"));

      // 3) Upgrade failure in onAfterSwap -> onRollback runs AFTER targetDir is restored from backupDir.
      const originalErr = new Error("post-swap healthcheck failed");
      let rollbackObserved = null;
      let caughtErr;
      try {
        await installPluginPackage({
          profileDir,
          entry: targetEntryV2,
          onAfterSwap: () => {
            throw originalErr;
          },
          onRollback: async (targetDir, entry, err) => {
            const indexContent = readFileSync(join(targetDir, "index.js"), "utf8");
            const pluginsEntries = readdirSync(join(profileDir, "plugins"));
            rollbackObserved = {
              targetDir,
              entryId: entry.id,
              entryVersion: entry.version,
              sameErr: err === originalErr,
              hasOldFiles: indexContent.includes("1.0.0"),
              hasBackupLeftover: pluginsEntries.some((name) => name.startsWith(".backup-")),
            };
          },
        });
      } catch (err) {
        caughtErr = err;
      }
      assert.equal(caughtErr, originalErr);
      assert.equal(caughtErr.rolledBack, true);
      assert.deepEqual(rollbackObserved, {
        targetDir: installed.installDir,
        entryId: "sample.alpha",
        entryVersion: "1.1.0",
        sameErr: true,
        hasOldFiles: true,
        hasBackupLeftover: false,
      });

      // 4) Throwing inside onRollback must NOT mask the original install error.
      let maskedTestErr;
      let throwingRollbackCalled = false;
      try {
        await installPluginPackage({
          profileDir,
          entry: targetEntryV2,
          onAfterSwap: () => {
            throw new Error("primary post-swap failure");
          },
          onRollback: async () => {
            throwingRollbackCalled = true;
            throw new Error("secondary rollback hook error");
          },
        });
      } catch (err) {
        maskedTestErr = err;
      }
      assert.equal(throwingRollbackCalled, true);
      assert.equal(maskedTestErr.message, "primary post-swap failure");
      assert.equal(maskedTestErr.rolledBack, true);
      assert.ok(readFileSync(join(installed.installDir, "index.js"), "utf8").includes("1.0.0"));

      // 5) MarketService.install passes onBeforeSwap, onAfterSwap, and onRollback through.
      const market = createMarketService({ profileDir });
      market.setSettings({
        officialRegistryUrl: `${baseUrl}/official.json`,
        communityRegistryUrl: `${baseUrl}/community.json`,
      });
      const hookOrder = [];
      await assert.rejects(
        () =>
          market.install("official/sample.alpha", {
            onBeforeSwap: () => {
              hookOrder.push("before");
            },
            onAfterSwap: () => {
              hookOrder.push("after");
              throw new Error("market post-swap failure");
            },
            onRollback: (targetDir) => {
              assert.ok(readFileSync(join(targetDir, "index.js"), "utf8").includes("1.0.0"));
              hookOrder.push("rollback");
            },
          }),
        /market post-swap failure/,
      );
      assert.deepEqual(hookOrder, ["before", "after", "rollback"]);
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

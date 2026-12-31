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
  MAX_REDIRECTS,
  activate,
  applyMirrorPrefix,
  checkReplacesConflicts,
  compareSemver,
  createMarketService,
  downloadZipBuffer,
  extractZipSafely,
  installPluginPackage,
  manifest,
  validateHttpUrl,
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
        data: JSON.stringify({ id: "sample.alpha", version: "1.0.0" }),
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
        data: JSON.stringify({ id: "sample.alpha", version: "1.1.0" }),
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
      assert.ok(alpha.badges.includes("official"));
      assert.ok(alpha.badges.includes("safe"));

      const kernel = result.entries.find((e) => e.id === "sample.kernel");
      assert.ok(kernel);
      assert.ok(kernel.badges.includes("kernel"));
      assert.ok(kernel.badges.includes("sendSync"));
      assert.ok(kernel.badges.includes("setInterval"));

      const community = result.entries.find((e) => e.id === "someorg-cool-plugin");
      assert.ok(community);
      assert.equal(community.source, "community-v4");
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

      const market = createMarketService({
        profileDir,
        getInstalledPlugins: () => installed,
      });

      await assert.rejects(() => market.install(entry), /replaces currently installed plugin/);

      const ok = await market.install(entry, { allowReplaceConflicts: true });
      assert.equal(ok.ok, true);
      assert.deepEqual(ok.replacedPlugins, ["legacy-alpha"]);
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  });

  it("exports valid Manifest vNext and activates cleanly without forbidden APIs", () => {
    assert.equal(manifest.manifestVersion, 2);
    assert.equal(manifest.id, "y7nt.plugin-market");
    assert.equal(manifest.version, "0.10.0");
    assert.ok(manifest.services?.provides?.includes("y7nt.market"));

    const profileDir = makeTempProfile();
    mkdirSync(profileDir, { recursive: true });
    const services = new Map();
    const effects = [];

    try {
      activate({
        manifest,
        mode: "headless",
        paths: {
          pluginDir: profileDir,
          dataDir: profileDir,
          configDir: profileDir,
          cacheDir: profileDir,
          logsDir: profileDir,
          accountsDir: profileDir,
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
});

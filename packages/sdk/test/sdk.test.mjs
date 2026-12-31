import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ELEVATED_PERMISSIONS,
  KERNEL_PERMISSIONS,
  MANIFEST_VNEXT_JSON_SCHEMA,
  PERMISSION_TIER_LABELS,
  SAFE_PERMISSIONS,
  classifyManifestTier,
  classifyPermissionTier,
  getPermissionDescription,
  getRequiredApprovalPermissions,
} from "../dist/schema.mjs";
import * as mainEntry from "../dist/main.mjs";
import * as indexEntry from "../dist/index.mjs";
import * as nativeEntry from "../dist/native.mjs";
import * as preloadEntry from "../dist/preload.mjs";
import * as rendererEntry from "../dist/renderer.mjs";
import {
  MockBrowserWindow,
  MockElectron40Session,
  MockWrapperNode,
  createMockPluginContext,
} from "../dist/testing.mjs";

const SDK_DIST = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");

async function waitFor(fn, timeoutMs = 2000, intervalMs = 10) {
  const deadline = Date.now() + timeoutMs;
  while (!fn() && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return Boolean(fn());
}

describe("@y7nt/sdk schema and testing mocks", () => {
  it("exports MANIFEST_VNEXT_JSON_SCHEMA with required fields", () => {
    assert.equal(MANIFEST_VNEXT_JSON_SCHEMA.type, "object");
    assert.deepEqual(MANIFEST_VNEXT_JSON_SCHEMA.required, [
      "id",
      "name",
      "version",
      "engines",
      "mode",
      "platforms",
      "entry",
    ]);
    assert.equal(
      MANIFEST_VNEXT_JSON_SCHEMA.properties.configSchema.additionalProperties.additionalProperties,
      false,
    );
    assert.equal(
      typeof MANIFEST_VNEXT_JSON_SCHEMA.properties.configSchema.additionalProperties.properties.type.description,
      "string",
    );
  });

  it("re-exports daemon contracts from ./main and emits non-empty valid ESM bundles", () => {
    assert.equal(mainEntry.DAEMON_PROTOCOL_VERSION, 1);
    assert.equal(mainEntry.FRAME_JSON, 0x01);
    assert.equal(mainEntry.FRAME_BINARY, 0x02);
    assert.equal(mainEntry.FRAME_FILE_REF, 0x03);
    assert.equal(typeof nativeEntry, "object");
    assert.equal(typeof preloadEntry, "object");
    assert.equal(typeof rendererEntry, "object");
    for (const file of ["native.mjs", "preload.mjs", "renderer.mjs"]) {
      assert.ok(statSync(join(SDK_DIST, file)).size > 0, `${file} must be non-empty`);
    }
  });

  it("models Electron 40 setPreloads wiping type:frame while preserving service-worker", () => {
    const session = new MockElectron40Session();
    const frameId = session.registerPreloadScript({
      type: "frame",
      id: "y7nt-frame",
      filePath: "/plugins/a/preload.js",
    });
    const swId = session.registerPreloadScript({
      type: "service-worker",
      id: "y7nt-sw",
      filePath: "/plugins/a/sw.js",
    });

    assert.equal(session.getPreloadScripts().length, 2);
    session.setPreloads(["/qq/legacy-preload.js"]);

    assert.deepEqual(session.unregisteredIds, [frameId]);
    const remaining = session.getPreloadScripts();
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].id, swId);
    assert.deepEqual(session.getPreloads(), ["/qq/legacy-preload.js"]);
  });

  it("supports MockBrowserWindow, MockWrapperNode Buffer passthrough, and createMockPluginContext", async () => {
    const win = new MockBrowserWindow({ url: "https://example.local", show: true });
    assert.equal(win.isVisible(), true);
    win.webContents.send("test-channel", 42);
    assert.equal(win.webContents.sentMessages.length, 1);
    win.close();
    assert.equal(win.isDestroyed(), true);

    const wrapperNode = new MockWrapperNode();
    assert.equal(wrapperNode.getNTWrapperSession(), wrapperNode.session);
    assert.equal(
      wrapperNode.exports.NodeIQQNTWrapperSession.getNTWrapperSession,
      undefined,
    );
    const wrapperWithStatic = new MockWrapperNode({ exposeGetNTWrapperSession: true });
    assert.equal(
      wrapperWithStatic.exports.NodeIQQNTWrapperSession.getNTWrapperSession(),
      wrapperWithStatic.session,
    );
    const msgSvc = wrapperNode.getService("Msg");
    const raw = Buffer.from([1, 2, 3, 4]);
    assert.equal(msgSvc.echoBuffer(raw), raw);

    const bundle = createMockPluginContext({
      manifest: { id: "sample-bot" },
      wrapperNode,
      account: { uin: "123456" },
    });
    let received = false;
    const dispose = bundle.ctx.native.hub.subscribe("Msg", "onRecvMsg", () => {
      received = true;
    });
    bundle.ctx.native.hub.dispatch("Msg", "onRecvMsg", [{ text: "hi" }]);
    assert.equal(received, true);
    dispose();
    assert.equal(bundle.ctx.native.hub.getSubscriberCount("Msg"), 0);
    await bundle.disposeAll();
  });

  it("passes meta, supports prototype methods, and isolates errors in mock subscribeService", async () => {
    const bundle = createMockPluginContext({
      manifest: { id: "meta-test" },
      account: { uin: "999" },
    });
    const seen = [];

    class ThrowingListener {
      onRecvMsg() {
        throw new Error("boom sync");
      }
    }
    class AsyncThrowingListener {
      async onRecvMsg() {
        throw new Error("boom async");
      }
    }
    class GoodListener {
      onRecvMsg(payload, meta) {
        seen.push({ payload, meta });
      }
    }

    const off1 = bundle.ctx.native.hub.subscribeService("Msg", new ThrowingListener());
    const off2 = bundle.ctx.native.hub.subscribeService("Msg", new AsyncThrowingListener());
    const off3 = bundle.ctx.native.hub.subscribeService("Msg", new GoodListener());

    bundle.ctx.native.hub.dispatch("Msg", "onRecvMsg", [{ id: 1 }], "bot");
    await waitFor(() => seen.length === 1);

    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0].payload, { id: 1 });
    assert.equal(seen[0].meta.service, "MsgService");
    assert.equal(seen[0].meta.event, "onRecvMsg");
    assert.equal(seen[0].meta.origin, "bot");
    assert.equal(seen[0].meta.uin, "999");

    off1();
    off2();
    off3();
    assert.equal(bundle.ctx.native.hub.getSubscriberCount("Msg"), 0);
    await bundle.disposeAll();
  });

  it("exports SseConnection, SseRouteOptions, and optional PluginRouter.sse? contract", async () => {
    const dts = readFileSync(join(SDK_DIST, "index.d.ts"), "utf8");
    const routerDts = dts.includes("interface SseConnection")
      ? dts
      : readFileSync(join(SDK_DIST, "router.d.ts"), "utf8");
    assert.match(routerDts, /export interface SseConnection\b/);
    assert.match(routerDts, /export interface SseRouteOptions extends RouteOptions\b/);
    for (const member of [
      "readonly id: string;",
      "readonly path: string;",
      "readonly query: Record<string, string | string[]>;",
      "readonly headers: Record<string, string | string[] | undefined>;",
      "readonly authenticated: boolean;",
      "readonly closed: boolean;",
      "readonly bufferedAmount: number;",
      "send(event: string, data: unknown, id?: string): boolean;",
      "comment(text?: string): boolean;",
      "close(): void;",
      "onClose(handler: () => void): EffectDisposer;",
    ]) {
      assert.ok(routerDts.includes(member), `Missing SseConnection member: ${member}`);
    }
    assert.match(
      routerDts,
      /sse\?\(path: string, handler: SseHandler, options\?: SseRouteOptions\): EffectDisposer;/,
    );

    // Mock router remains valid without implementing optional sse()
    const bundle = createMockPluginContext({ manifest: { id: "sse-contract-test" } });
    assert.equal(typeof bundle.ctx.router.get, "function");
    assert.equal(bundle.ctx.router.sse, undefined);
    await bundle.disposeAll();
  });

  it("exposes Milestone 1 manifest fields and 3-tier permission helpers across entrypoints", () => {
    const props = MANIFEST_VNEXT_JSON_SCHEMA.properties;
    assert.equal(MANIFEST_VNEXT_JSON_SCHEMA.additionalProperties, false);
    assert.deepEqual(props.securityProfile.enum, ["safe", "bot"]);
    assert.equal(props.replaces.type, "array");
    assert.equal(props.replaces.uniqueItems, true);
    assert.deepEqual(props.category.enum, [
      "store",
      "essentials",
      "privacy",
      "theme",
      "devtools",
      "utility",
      "bot",
    ]);
    assert.equal(props.icon.type, "string");

    // Re-exported from index & main
    assert.equal(typeof indexEntry.classifyPermissionTier, "function");
    assert.equal(typeof indexEntry.getPermissionDescription, "function");
    assert.equal(typeof indexEntry.getRequiredApprovalPermissions, "function");
    assert.equal(typeof indexEntry.classifyManifestTier, "function");
    assert.equal(typeof mainEntry.classifyPermissionTier, "function");
    assert.deepEqual(SAFE_PERMISSIONS, [
      "fs:plugin-data",
      "storage:global",
      "window:observe",
      "preload:register",
      "scheme:register",
      "ipc:observe",
    ]);
    assert.deepEqual(ELEVATED_PERMISSIONS, [
      "ipc:transform",
      "window:control",
      "network:external",
      "router:http",
      "router:ws",
      "storage:account",
    ]);
    assert.deepEqual(KERNEL_PERMISSIONS, [
      "native:read",
      "native:listener",
      "native:service",
    ]);

    for (const p of SAFE_PERMISSIONS) assert.equal(classifyPermissionTier(p), "safe");
    for (const p of ELEVATED_PERMISSIONS) assert.equal(classifyPermissionTier(p), "elevated");
    for (const p of KERNEL_PERMISSIONS) assert.equal(classifyPermissionTier(p), "kernel");

    // Unknown custom permissions & prototype keys fail-safe to elevated
    assert.equal(classifyPermissionTier("custom:unknown"), "elevated");
    assert.equal(classifyPermissionTier("__proto__"), "elevated");
    assert.equal(classifyPermissionTier("constructor"), "elevated");

    // Localized Chinese tier labels (Tier 0 avoids vague "安全" wording)
    assert.equal(PERMISSION_TIER_LABELS.safe, "标准权限（无需额外授权）");
    assert.equal(indexEntry.PERMISSION_TIER_LABELS.safe, "标准权限（无需额外授权）");

    // Localized Chinese descriptions
    const safeDesc = getPermissionDescription("ipc:observe");
    assert.equal(safeDesc.tier, "safe");
    assert.match(safeDesc.label, /[\u4e00-\u9fff]/);
    assert.match(safeDesc.description, /[\u4e00-\u9fff]/);

    const kernelDesc = getPermissionDescription("native:service");
    assert.equal(kernelDesc.tier, "kernel");
    assert.match(kernelDesc.description, /[\u4e00-\u9fff]/);

    const customDesc = getPermissionDescription("vendor:foo");
    assert.equal(customDesc.tier, "elevated");
    assert.match(customDesc.label, /vendor:foo/);

    const protoDesc = getPermissionDescription("constructor");
    assert.equal(protoDesc.tier, "elevated");
    assert.match(protoDesc.label, /constructor/);

    // Manifest tier & required approval permissions
    const safeManifest = {
      id: "safe-ui",
      name: "Safe UI",
      version: "1.0.0",
      engines: { y7nt: ">=0.10.0" },
      mode: ["gui"],
      platforms: ["win32"],
      entry: { renderer: "./r.js" },
      permissions: ["fs:plugin-data", "ipc:observe"],
    };
    assert.equal(classifyManifestTier(safeManifest), "safe");
    assert.deepEqual(getRequiredApprovalPermissions(safeManifest), []);

    const elevatedManifest = {
      ...safeManifest,
      permissions: ["fs:plugin-data", "network:external", "custom:cap"],
    };
    assert.equal(classifyManifestTier(elevatedManifest), "elevated");
    assert.deepEqual(getRequiredApprovalPermissions(elevatedManifest), [
      "network:external",
      "custom:cap",
    ]);

    const botNoPermManifest = {
      ...safeManifest,
      securityProfile: "bot",
      permissions: ["ipc:observe"],
    };
    assert.equal(classifyManifestTier(botNoPermManifest), "kernel");
    assert.deepEqual(getRequiredApprovalPermissions(botNoPermManifest), ["native:service"]);

    const botWithKernelPerm = {
      ...safeManifest,
      securityProfile: "bot",
      permissions: ["native:read", "router:http"],
    };
    assert.equal(classifyManifestTier(botWithKernelPerm), "kernel");
    assert.deepEqual(getRequiredApprovalPermissions(botWithKernelPerm), [
      "native:read",
      "router:http",
    ]);
  });
});

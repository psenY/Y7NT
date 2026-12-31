import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { MANIFEST_VNEXT_JSON_SCHEMA } from "../dist/schema.mjs";
import * as mainEntry from "../dist/main.mjs";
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
    await new Promise((r) => setTimeout(r, 10));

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
});

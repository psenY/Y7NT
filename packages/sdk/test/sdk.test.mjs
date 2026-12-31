import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { MANIFEST_VNEXT_JSON_SCHEMA } from "../dist/schema.mjs";
import {
  MockBrowserWindow,
  MockElectron40Session,
  MockWrapperNode,
  createMockPluginContext,
} from "../dist/testing.mjs";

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
});

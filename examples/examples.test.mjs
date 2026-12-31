import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { validateManifest } from "@y7nt/core";
import { MANIFEST_VNEXT_JSON_SCHEMA } from "@y7nt/sdk/schema";
import { createMockPluginContext } from "@y7nt/sdk/testing";

import {
  activate as activateHelloGui,
  deactivate as deactivateHelloGui,
} from "./hello-gui-plugin/main.mjs";
import {
  ALLOWED_INVOKE_CHANNELS,
  createAsyncBridge,
  installPreloadBridge,
} from "./hello-gui-plugin/preload.mjs";
import { mountHelloGuiPanel, PANEL_CSS } from "./hello-gui-plugin/renderer.mjs";
import {
  buildActionUrl,
  buildAuthHeaders,
  buildEchoRequest,
  buildEventStreamUrl,
  buildMilkyConfig,
  callMilkyAction,
  computeBackoffMs,
  createEchoBot,
  parseSseChunk,
} from "./echo-bot-milky/bot.mjs";
import {
  activate as activateNativeEvent,
  deactivate as deactivateNativeEvent,
} from "./native-event-plugin/main.mjs";

const EXAMPLES_DIR = dirname(fileURLToPath(import.meta.url));
const ALLOWED_MANIFEST_KEYS = new Set(Object.keys(MANIFEST_VNEXT_JSON_SCHEMA.properties));

function listFilesRecursive(dir, predicate, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      listFilesRecursive(full, predicate, out);
    } else if (entry.isFile() && predicate(entry.name, full)) {
      out.push(full);
    }
  }
  return out;
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function createMockResponse() {
  const state = { statusCode: 200, headers: {}, body: undefined, sent: false };
  const res = {
    status(code) {
      state.statusCode = code;
      return res;
    },
    header(name, value) {
      state.headers[name.toLowerCase()] = value;
      return res;
    },
    json(data) {
      state.body = data;
      state.sent = true;
    },
    text(content) {
      state.body = content;
      state.sent = true;
    },
    send(body) {
      state.body = body;
      state.sent = true;
    },
    empty(code = 204) {
      state.statusCode = code;
      state.sent = true;
    },
    get sent() {
      return state.sent;
    },
  };
  return { res, state };
}

function createMinimalDocument() {
  const byId = new Map();
  const makeElement = (tagName) => {
    const el = {
      tagName: tagName.toUpperCase(),
      id: "",
      className: "",
      textContent: "",
      value: "",
      type: "",
      placeholder: "",
      hidden: false,
      disabled: false,
      attrs: new Map(),
      children: [],
      parentNode: null,
      listeners: new Map(),
      setAttribute(name, val) {
        this.attrs.set(name, String(val));
      },
      appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        if (child.id) byId.set(child.id, child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) {
          this.children.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      addEventListener(event, fn) {
        if (!this.listeners.has(event)) this.listeners.set(event, new Set());
        this.listeners.get(event).add(fn);
      },
      removeEventListener(event, fn) {
        this.listeners.get(event)?.delete(fn);
      },
    };
    return el;
  };
  const head = makeElement("head");
  const root = makeElement("div");
  const doc = {
    head,
    createElement: makeElement,
    getElementById: (id) => byId.get(id) ?? null,
  };
  root.ownerDocument = doc;
  return { doc, head, root };
}

test("all example manifest.json files pass validateManifest and Manifest vNext schema keys", () => {
  const manifests = listFilesRecursive(EXAMPLES_DIR, (name) => name === "manifest.json");
  assert.equal(manifests.length, 2, "expected hello-gui-plugin and native-event-plugin manifests");

  for (const manifestPath of manifests) {
    const raw = JSON.parse(readFileSync(manifestPath, "utf8"));
    const result = validateManifest(raw, { hostVersion: "0.8.0", nodeVersion: "22.16.0" });
    assert.equal(
      result.valid,
      true,
      `manifest ${manifestPath} failed validation: ${JSON.stringify(result.errors)}`,
    );
    assert.equal(raw.manifestVersion, 2);
    assert.equal(raw.engines.y7nt, ">=0.8.0");
    assert.ok(Array.isArray(raw.permissions) && raw.permissions.length > 0);
    for (const key of Object.keys(raw)) {
      assert.equal(
        ALLOWED_MANIFEST_KEYS.has(key),
        true,
        `unexpected top-level key "${key}" in ${manifestPath}`,
      );
    }
  }
});

test("all example .mjs files pass node --check syntax check", () => {
  const files = listFilesRecursive(EXAMPLES_DIR, (name) => name.endsWith(".mjs"));
  assert.ok(files.length >= 6, `expected at least 6 .mjs files, found ${files.length}`);

  for (const file of files) {
    execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });
  }
});

test("example source files contain zero forbidden sync/polling/secret patterns", () => {
  const files = listFilesRecursive(
    EXAMPLES_DIR,
    (name) => name.endsWith(".mjs") && name !== "examples.test.mjs",
  );
  for (const file of files) {
    const code = stripComments(readFileSync(file, "utf8"));
    assert.doesNotMatch(code, /\bXMLHttpRequest\b/, `forbidden XMLHttpRequest in ${file}`);
    assert.doesNotMatch(code, /\bsendSync\b/, `forbidden sendSync in ${file}`);
    assert.doesNotMatch(code, /\bsetInterval\b/, `forbidden setInterval in ${file}`);
    assert.doesNotMatch(code, /Bearer\s+[A-Za-z0-9._-]{16,}/, `hardcoded Bearer token in ${file}`);
  }
});

test("echo-bot-milky package.json is MIT with zero external runtime deps", () => {
  const pkgPath = resolve(EXAMPLES_DIR, "echo-bot-milky", "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  assert.equal(pkg.type, "module");
  assert.equal(pkg.license, "MIT");
  assert.equal(Object.keys(pkg.dependencies ?? {}).length, 0);
  assert.equal(Object.keys(pkg.devDependencies ?? {}).length, 0);
});

test("hello-gui-plugin activates, observes IPC, registers settings page, and tears down LIFO", async () => {
  const manifest = JSON.parse(
    readFileSync(resolve(EXAMPLES_DIR, "hello-gui-plugin", "manifest.json"), "utf8"),
  );
  const bundle = createMockPluginContext({
    manifest,
    mode: "gui",
    initialConfig: { greeting: "Hi Y7NT", showBadge: true },
  });

  const effectOrder = [];
  let nextEffectIdx = 0;
  const origEffect = bundle.ctx.effect.bind(bundle.ctx);
  bundle.ctx.effect = (dispose) => {
    const idx = nextEffectIdx++;
    return origEffect(() => {
      effectOrder.push(idx);
      return dispose();
    });
  };

  activateHelloGui(bundle.ctx);

  assert.equal(bundle.preloads.length, 1);
  assert.equal(bundle.settingsPages.length, 1);
  assert.equal(bundle.ctx.services.has("hello-gui.status"), true);

  await bundle.ctx.electron.ipc.emit({
    channel: "IPC_DOWN_2",
    direction: "down",
    args: [{ ok: true }],
    timestamp: Date.now(),
  });
  const statusSvc = bundle.ctx.services.get("hello-gui.status");
  const status = statusSvc.getStatus();
  assert.equal(status.greeting, "Hi Y7NT");
  assert.equal(status.observedPackets, 1);

  await bundle.disposeAll();
  deactivateHelloGui();

  assert.equal(bundle.preloads.length, 0);
  assert.equal(bundle.settingsPages.length, 0);
  assert.equal(bundle.ctx.services.has("hello-gui.status"), false);
  // Confirm LIFO order: strictly descending registration indices.
  for (let i = 1; i < effectOrder.length; i++) {
    assert.ok(effectOrder[i] < effectOrder[i - 1], `expected LIFO teardown, got ${effectOrder}`);
  }
});

test("hello-gui-plugin preload bridge is async-only and allowlisted", async () => {
  const calls = [];
  const listeners = new Map();
  const mockIpc = {
    async invoke(channel, ...args) {
      calls.push({ channel, args });
      return { ok: true, channel };
    },
    on(channel, fn) {
      listeners.set(channel, fn);
    },
    removeListener(channel, fn) {
      if (listeners.get(channel) === fn) listeners.delete(channel);
    },
  };

  const bridge = createAsyncBridge(mockIpc);
  assert.equal(Object.isFrozen(bridge), true);
  assert.equal(ALLOWED_INVOKE_CHANNELS.length, 3);

  const res = await bridge.getStatus();
  assert.deepEqual(res, { ok: true, channel: "y7nt:hello-gui:get-status" });

  let received;
  const off = bridge.onStatusUpdated((val) => {
    received = val;
  });
  listeners.get("y7nt:hello-gui:status-updated")({}, { greeting: "Updated" });
  assert.deepEqual(received, { greeting: "Updated" });
  off();
  assert.equal(listeners.size, 0);

  let exposed;
  installPreloadBridge({
    contextBridge: {
      exposeInMainWorld(key, api) {
        exposed = { key, api };
      },
    },
    ipcRenderer: mockIpc,
  });
  assert.equal(exposed.key, "helloGuiBridge");
});

test("hello-gui-plugin renderer mounts with QQNT CSS vars and cleans up cleanly", async () => {
  assert.match(PANEL_CSS, /--brand_standard/);
  assert.match(PANEL_CSS, /--fill_light_primary/);
  assert.match(PANEL_CSS, /--border_secondary/);
  assert.match(PANEL_CSS, /--text_primary/);

  const { doc, head, root } = createMinimalDocument();
  const unmount = mountHelloGuiPanel(root, {
    document: doc,
    bridge: {
      async getStatus() {
        return { greeting: "Welcome!", mode: "gui", showBadge: true, observedPackets: 3 };
      },
      async patchConfig() {
        return { ok: true };
      },
    },
  });

  assert.equal(head.children.length, 1);
  assert.equal(root.children.length, 1);
  await Promise.resolve();
  unmount();
  assert.equal(root.children.length, 0);
});

test("native-event-plugin tracks events in AccountIsolateStore and serves HTTP routes", async () => {
  const manifest = JSON.parse(
    readFileSync(resolve(EXAMPLES_DIR, "native-event-plugin", "manifest.json"), "utf8"),
  );
  const bundle = createMockPluginContext({
    manifest,
    mode: "headless",
    account: { uin: "100001", uid: "u_mock_1" },
    initialConfig: { maxRecentEvents: 2 },
  });

  activateNativeEvent(bundle.ctx);
  assert.equal(bundle.ctx.native.hub.getSubscriberCount("Msg"), 1);
  assert.equal(bundle.registeredRoutes.length, 2);

  // Kernel event increments count; bot-origin event is ignored to prevent loops.
  bundle.ctx.native.hub.dispatch("Msg", "onRecvMsg", [[{ id: "m1" }, { id: "m2" }]], "kernel");
  bundle.ctx.native.hub.dispatch("Msg", "onRecvMsg", [[{ id: "m3" }]], "bot");
  bundle.ctx.native.hub.dispatch("Msg", "onRecvMsg", [[{ id: "m4" }]], "kernel");
  bundle.ctx.native.hub.dispatch("Msg", "onRecvMsg", [[{ id: "m5" }]], "kernel");

  const statsRoute = bundle.registeredRoutes.find((r) => r.method === "GET" && r.path === "/stats");
  const resetRoute = bundle.registeredRoutes.find((r) => r.method === "POST" && r.path === "/reset");
  assert.ok(statsRoute && resetRoute);
  assert.equal(statsRoute.options?.auth, true);
  assert.equal(resetRoute.options?.auth, true);

  const statsRes = createMockResponse();
  await statsRoute.handler({}, statsRes.res);
  assert.equal(statsRes.state.statusCode, 200);
  assert.equal(statsRes.state.body.messageCount, 4);
  assert.equal(statsRes.state.body.recentEvents.length, 2);

  const resetRes = createMockResponse();
  await resetRoute.handler({}, resetRes.res);
  assert.equal(resetRes.state.body.reset, true);

  const afterReset = createMockResponse();
  await statsRoute.handler({}, afterReset.res);
  assert.equal(afterReset.state.body.messageCount, 0);

  await bundle.disposeAll();
  deactivateNativeEvent();
  assert.equal(bundle.ctx.native.hub.getSubscriberCount("Msg"), 0);
  assert.equal(bundle.registeredRoutes.length, 0);
});

test("native-event-plugin degrades cleanly in safe mode when native/router are unattached", async () => {
  const manifest = JSON.parse(
    readFileSync(resolve(EXAMPLES_DIR, "native-event-plugin", "manifest.json"), "utf8"),
  );
  const bundle = createMockPluginContext({ manifest, mode: "gui" });
  const safeCtx = {
    ...bundle.ctx,
    native: undefined,
    router: undefined,
  };

  assert.doesNotThrow(() => activateNativeEvent(safeCtx));
  const warnLogs = bundle.logs.filter((entry) => entry.level === "warn");
  assert.equal(warnLogs.length, 2);
  await bundle.disposeAll();
});

test("echo-bot-milky builds valid URLs/headers, parses SSE, echoes messages, and stops cleanly", async () => {
  const cfg = buildMilkyConfig({
    Y7NT_URL: "http://127.0.0.1:5199/",
    Y7NT_TOKEN: "test-env-token",
    Y7NT_TRANSPORT: "sse",
    Y7NT_PREFIX: "echo: ",
  });
  assert.equal(cfg.baseUrl, "http://127.0.0.1:5199");
  assert.equal(
    buildActionUrl(cfg.baseUrl, "send_private_message"),
    "http://127.0.0.1:5199/api/plugins/bot-milky/api/send_private_message",
  );
  assert.equal(
    buildEventStreamUrl(cfg.baseUrl, "ws"),
    "ws://127.0.0.1:5199/ws/plugins/bot-milky/event",
  );
  assert.equal(
    buildEventStreamUrl(cfg.baseUrl, "sse"),
    "http://127.0.0.1:5199/api/plugins/bot-milky/event",
  );
  assert.throws(() => buildActionUrl(cfg.baseUrl, "../bad"));

  assert.deepEqual(buildAuthHeaders(""), {});
  assert.deepEqual(buildAuthHeaders("test-env-token", { "content-type": "application/json" }), {
    "content-type": "application/json",
    authorization: "Bearer test-env-token",
  });

  assert.equal(computeBackoffMs(0, { baseMs: 500, maxMs: 5000, jitterRatio: 0 }), 500);
  assert.equal(computeBackoffMs(2, { baseMs: 500, maxMs: 5000, jitterRatio: 0 }), 2000);
  assert.equal(computeBackoffMs(10, { baseMs: 500, maxMs: 5000, jitterRatio: 0 }), 5000);

  const sseParsed = parseSseChunk(
    ": ping\n\nevent: message_receive\ndata: {\"ok\":true}\n\nevent: part",
  );
  assert.deepEqual(sseParsed.events, [{ event: "message_receive", data: '{"ok":true}' }]);
  assert.equal(sseParsed.rest, "event: part");

  // Private & group echo payloads; self-messages & empty text ignored.
  assert.deepEqual(
    buildEchoRequest(
      {
        event_type: "message_receive",
        self_id: 90001,
        data: {
          message_scene: "friend",
          peer_id: 90002,
          sender_id: 90002,
          segments: [{ type: "text", data: { text: "hello" } }],
        },
      },
      { prefix: "echo: " },
    ),
    {
      action: "send_private_message",
      params: {
        user_id: 90002,
        message: [{ type: "text", data: { text: "echo: hello" } }],
      },
    },
  );
  assert.deepEqual(
    buildEchoRequest(
      {
        event_type: "message_receive",
        self_id: 90001,
        data: {
          message_scene: "group",
          peer_id: 80001,
          sender_id: 90002,
          segments: [{ type: "text", data: { text: "hi group" } }],
        },
      },
      { prefix: "echo: " },
    ),
    {
      action: "send_group_message",
      params: {
        group_id: 80001,
        message: [{ type: "text", data: { text: "echo: hi group" } }],
      },
    },
  );
  assert.equal(
    buildEchoRequest({
      event_type: "message_receive",
      self_id: 90001,
      data: {
        message_scene: "friend",
        peer_id: 90002,
        sender_id: 90001,
        segments: [{ type: "text", data: { text: "self" } }],
      },
    }),
    null,
  );

  // Verify callMilkyAction + createEchoBot SSE loop with mock fetch.
  const fetchCalls = [];
  const sampleEvent = JSON.stringify({
    event_type: "message_receive",
    self_id: 90001,
    data: {
      message_scene: "friend",
      peer_id: 90002,
      sender_id: 90002,
      segments: [{ type: "text", data: { text: "ping" } }],
    },
  });

  const directResult = await callMilkyAction(
    cfg,
    "get_login_info",
    {},
    {
      fetchImpl: async (url, init) => {
        fetchCalls.push({ url, init });
        return {
          ok: true,
          json: async () => ({ status: "ok", retcode: 0, data: { uin: 90001, nickname: "Bot" } }),
        };
      },
    },
  );
  assert.deepEqual(directResult, { uin: 90001, nickname: "Bot" });
  assert.equal(fetchCalls[0].init.headers.authorization, "Bearer test-env-token");

  const botCalls = [];
  let bot;
  bot = createEchoBot(cfg, {
    logger: { info() {}, warn() {}, error() {} },
    fetchImpl: async (url, init) => {
      botCalls.push({ url, init });
      if (init.method === "GET") {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(`event: message_receive\ndata: ${sampleEvent}\n\n`));
            controller.close();
          },
        });
        return { ok: true, status: 200, body: stream };
      }
      bot.stop();
      return {
        ok: true,
        status: 200,
        json: async () => ({ status: "ok", retcode: 0, data: { message_seq: 1, time: 1 } }),
      };
    },
  });
  await bot.start();

  assert.equal(botCalls.length, 2);
  assert.equal(botCalls[0].url, "http://127.0.0.1:5199/api/plugins/bot-milky/event");
  assert.equal(botCalls[1].url, "http://127.0.0.1:5199/api/plugins/bot-milky/api/send_private_message");
  assert.equal(botCalls[1].init.headers.authorization, "Bearer test-env-token");
});

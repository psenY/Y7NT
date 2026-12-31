/**
 * Cross-repo Wave 3 end-to-end integration test:
 * Loads ALL 6 real built plugins from sibling `psenY/Y7NT-Plugins` into
 * `psenY/Y7NT`'s real `createY7NTHost` / `PluginManager` / `PermissionManager`
 * / `SettingsRegistry` / `y7nt:perf` host service / `HostRouter` / Layer 1 proxy.
 *
 * Skips cleanly if `../../../../Y7NT-Plugins/plugins` is absent (e.g. standalone CI).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import http from "node:http";
import Module, { createRequire } from "node:module";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

import {
  WS_OPCODE,
  WsFrameDecoder,
  computeWebSocketAccept,
  createPerfProfiler,
  createPermissionManager,
  createY7NTHost,
  resolveProfile,
  validateManifest,
} from "../dist/index.mjs";

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const { buildLivePreloadBundleCode, createHotReloadCoordinator } = require(
  resolve(__dirname, "../dist/launcher.cjs"),
);
const compat = await import(
  pathToFileURL(resolve(__dirname, "../../compat-liteloader-v4/dist/index.mjs")).href
);
const { clearLocalProtocolCache } = compat;

const SIBLING_PLUGINS_ROOT = resolve(__dirname, "../../../../Y7NT-Plugins/plugins");

const PLUGIN_DIRS = [
  "essentials",
  "style-studio",
  "utilities",
  "anti-recall",
  "devtools",
  "bot-onebot11",
];

const PLUGIN_IDS = {
  essentials: "y7nt-essentials",
  styleStudio: "y7nt-style-studio",
  utilities: "y7nt-utilities",
  antiRecall: "y7nt-anti-recall",
  devtools: "y7nt-devtools",
  onebot: "y7nt-bot-onebot11",
};

function hasAllBuiltPlugins() {
  if (!existsSync(SIBLING_PLUGINS_ROOT)) return false;
  return PLUGIN_DIRS.every((dirName) => {
    const pluginDir = join(SIBLING_PLUGINS_ROOT, dirName);
    return (
      existsSync(join(pluginDir, "manifest.json")) &&
      existsSync(join(pluginDir, "dist", "main.cjs"))
    );
  });
}

async function waitFor(predicate, { timeoutMs = 5000, intervalMs = 20, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms`);
}

function createMockTrackedBrowserWindow(id = 1, webContentsId = 101) {
  const sent = [];
  const winEmitter = new EventEmitter();
  const wcEmitter = new EventEmitter();
  let destroyed = false;

  const webContents = Object.assign(wcEmitter, {
    id: webContentsId,
    getURL: () => "app://./renderer/index.html#/main",
    getTitle: () => "QQ",
    isDestroyed: () => destroyed,
    send: (channel, ...args) => {
      sent.push({ channel, args });
    },
  });

  const win = Object.assign(winEmitter, {
    id,
    webContents,
    isDestroyed: () => destroyed,
    isVisible: () => !destroyed,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      wcEmitter.emit("destroyed");
      winEmitter.emit("closed");
    },
  });

  return { win, sent };
}

function createPerfHostService(profiler, watchdog) {
  const buildEventLoopPayload = () => {
    const snap = profiler.getSnapshot();
    const lag = snap.eventLoopLag;
    return {
      p50Ms: lag.p50,
      p95Ms: lag.p95,
      maxMs: lag.max,
      sampleCount: lag.samples,
      sampledAt: Date.now(),
      p50: lag.p50,
      p95: lag.p95,
      max: lag.max,
      count: lag.samples,
    };
  };

  const buildMergedPluginMetrics = () => {
    const perfRows = profiler.getSnapshot().plugins;
    const perfById = new Map(perfRows.map((p) => [p.pluginId, p]));
    const wdMap = watchdog.getAllStats();
    const allIds = new Set([...perfById.keys(), ...Object.keys(wdMap)]);
    const rows = [];
    for (const pluginId of allIds) {
      const perf = perfById.get(pluginId);
      const wd = wdMap[pluginId];
      const invocations = wd?.invocations ?? perf?.calls ?? 0;
      const avgMs = perf?.avgMs ?? wd?.avgDurationMs ?? 0;
      const maxMs = Math.max(perf?.maxMs ?? 0, wd?.maxDurationMs ?? 0);
      rows.push({
        pluginId,
        invocations,
        errors: wd?.errors ?? 0,
        timeouts: wd?.timeouts ?? 0,
        avgDurationMs: wd?.avgDurationMs ?? avgMs,
        maxDurationMs: wd?.maxDurationMs ?? maxMs,
        lastDurationMs: wd?.lastDurationMs ?? 0,
        consecutiveErrors: wd?.consecutiveErrors ?? 0,
        circuitOpen: wd?.circuitOpen ?? false,
        calls: perf?.calls ?? invocations,
        maxMs,
        avgMs,
        slowCalls: perf?.slowCalls ?? 0,
        throttled: perf?.throttled ?? false,
      });
    }
    return rows;
  };

  return {
    getSnapshot: () => profiler.getSnapshot(),
    getEventLoopSnapshot: buildEventLoopPayload,
    getEventLoopStats: buildEventLoopPayload,
    listPluginMetrics: buildMergedPluginMetrics,
    getAllPluginMetrics: buildMergedPluginMetrics,
    getWatchdogMetrics: buildMergedPluginMetrics,
  };
}

function createMockKernelSession({ friendList, selfUin, selfUid, selfNick }) {
  const calls = {
    getUid: [],
    getUin: [],
    getBuddyList: [],
    getBuddyListV2: [],
    sendMsg: [],
  };
  let nextSendError = null;
  let nextMsgSeq = 7400001;
  let listenerSeq = 1;

  const uinToUid = new Map([[String(selfUin), selfUid]]);
  const uidToUin = new Map([[selfUid, String(selfUin)]]);
  for (const friend of friendList) {
    uinToUid.set(String(friend.uin), friend.uid);
    uidToUin.set(friend.uid, String(friend.uin));
  }

  const uixConvertService = {
    getUid(uins) {
      calls.getUid.push(uins);
      const map = new Map();
      for (const uin of uins) {
        const hit = uinToUid.get(String(uin));
        if (hit) map.set(String(uin), hit);
      }
      return { uidInfo: map };
    },
    getUin(uids) {
      calls.getUin.push(uids);
      const map = new Map();
      for (const uid of uids) {
        const hit = uidToUin.get(String(uid));
        if (hit) map.set(String(uid), hit);
      }
      return { uinInfo: map };
    },
  };

  const buddyService = {
    getBuddyList(...args) {
      calls.getBuddyList.push(args);
      // Simulate live QQNT 9.9.x: 1-arg getBuddyList returns empty envelope without list key
      return Promise.resolve({ result: 0, errMsg: "" });
    },
    getBuddyListV2(...args) {
      calls.getBuddyListV2.push(args);
      if (args.length !== 3) {
        return Promise.reject(new Error(`assertion (argc == 3) failed, got ${args.length}`));
      }
      return Promise.resolve({
        result: 0,
        errMsg: "",
        buddyList: friendList.map((f) => ({
          uid: f.uid,
          uin: String(f.uin),
          nick: f.nick,
          remark: f.remark,
        })),
      });
    },
  };

  const msgService = {
    addKernelMsgListener() {
      return String(listenerSeq++);
    },
    removeKernelMsgListener() {},
    sendMsg(...args) {
      calls.sendMsg.push(args);
      if (nextSendError) {
        const err = nextSendError;
        nextSendError = null;
        return Promise.resolve(err);
      }
      const msgId = String(nextMsgSeq++);
      return Promise.resolve({ result: 0, errMsg: "", msgId });
    },
  };

  const session = {
    getUixConvertService: () => uixConvertService,
    getBuddyService: () => buddyService,
    getMsgService: () => msgService,
  };

  return {
    session,
    calls,
    setNextSendError(result, errMsg) {
      nextSendError = { result, errMsg };
    },
    identity: {
      uin: String(selfUin),
      uid: selfUid,
      nick: selfNick,
    },
  };
}

function copyBuiltPluginsToProfile(profilePluginsDir) {
  mkdirSync(profilePluginsDir, { recursive: true });
  for (const dirName of PLUGIN_DIRS) {
    const src = join(SIBLING_PLUGINS_ROOT, dirName);
    const dst = join(profilePluginsDir, dirName);
    mkdirSync(dst, { recursive: true });
    cpSync(join(src, "manifest.json"), join(dst, "manifest.json"));
    cpSync(join(src, "dist"), join(dst, "dist"), { recursive: true });
  }
}

function writePluginConfig(profile, pluginId, configObj) {
  const dir = join(profile.configs, pluginId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "config.json"), JSON.stringify(configObj, null, 2), "utf8");
}

function getLoadedCjsModule(pluginDir) {
  const entryPath = join(pluginDir, "dist", "main.cjs");
  const resolved = require.resolve(entryPath);
  const cached = require.cache[resolved];
  return cached ? cached.exports : undefined;
}

describe("cross-repo/vnext-all-6-plugins-e2e", () => {
  it("loads all 6 real built Y7NT-Plugins into Y7NT host with tier gating, perf, anti-recall, and OneBot v11 HTTP API", async (t) => {
    if (!hasAllBuiltPlugins()) {
      t.skip("sibling Y7NT-Plugins repo not present");
      return;
    }

    const unhandledRejections = [];
    const onUnhandledRejection = (reason) => {
      unhandledRejections.push(reason);
    };
    process.on("unhandledRejection", onUnhandledRejection);

    const profileDir = mkdtempSync(join(tmpdir(), "y7nt-xrepo-e2e-"));
    const onebotToken = `e2e-onebot-secret-${randomBytes(12).toString("hex")}`;
    const perfProfiler = createPerfProfiler({
      enableEventLoopMonitor: true,
      resolutionMs: 10,
      slowThresholdMs: 20,
    });

    t.after(() => {
      process.off("unhandledRejection", onUnhandledRejection);
      perfProfiler.dispose();
      rmSync(profileDir, { recursive: true, force: true });
    });

    const profile = resolveProfile({ overrideRoot: profileDir });
    copyBuiltPluginsToProfile(profile.plugins);

    // Pre-seed bot-onebot11 config with ephemeral loopback HTTP only & CSPRNG bearer token.
    writePluginConfig(profile, PLUGIN_IDS.onebot, {
      enableHttp: true,
      enableWs: false,
      reverseWsUrls: [],
      accessToken: onebotToken,
      heartbeatIntervalMs: 0,
      messageFormat: "array",
      webhookUrls: [],
      webhookSecret: "",
    });

    const permissionManager = createPermissionManager(profile);
    const host = createY7NTHost({
      mode: "gui",
      profileOverride: profileDir,
      hostVersion: "1.0.0",
      electronVersion: "40.0.0",
      installDlopenHook: false,
      autoLoadPlugins: false,
      process: {
        execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
        argv: ["QQ.exe"],
        processType: "browser",
      },
      runtime: {
        permissionManager,
        startRouter: true,
        router: {
          host: "127.0.0.1",
          port: 0,
        },
      },
    });

    // Ensure tracked window exists before activating GUI plugins.
    const { win: mainWin, sent: mainWinSent } = createMockTrackedBrowserWindow(1, 101);
    host.electron.windows.trackWindow(mainWin);

    // Register real y7nt:perf host service matching launcher.ts shape.
    const disposePerfService = host.runtime.plugins.registerHostService(
      "y7nt:perf",
      createPerfHostService(perfProfiler, host.runtime.watchdog),
    );

    try {
      const startInfo = await host.start();
      assert.equal(startInfo.activated, true);
      assert.ok(startInfo.router && startInfo.router.port > 0, "loopback router must bind an ephemeral port");

      const { discovered, errors } = host.runtime.plugins.discover();
      assert.equal(errors.length, 0, `unexpected manifest discovery errors: ${JSON.stringify(errors)}`);
      assert.equal(discovered.length, 6, `expected 6 discovered plugins, got ${discovered.join(", ")}`);
      for (const id of Object.values(PLUGIN_IDS)) {
        assert.ok(discovered.includes(id), `missing discovered plugin: ${id}`);
      }

      // First load attempt with default safe profile (zero prior grants).
      const initialLoad = await host.runtime.plugins.loadAll();
      assert.equal(
        initialLoad.failed.length,
        0,
        `expected 0 load failures on initial loadAll, got: ${initialLoad.failed.join(", ")}`,
      );

      // Inspect real permission evaluations for all 6 manifests.
      const statusesAfterBoot = new Map(
        host.runtime.plugins.list().map((s) => [s.id, s]),
      );

      const autoApprovedIds = [];
      const pendingTier1Ids = [];
      const pendingTier2Ids = [];

      for (const [id, snap] of statusesAfterBoot) {
        const tier = snap.permissionEvaluation?.tier;
        if (tier === "safe") {
          assert.equal(
            snap.state,
            "active",
            `Tier 0 (safe) plugin ${id} must activate immediately without prompts`,
          );
          autoApprovedIds.push(id);
        } else if (tier === "elevated") {
          assert.equal(
            snap.state,
            "pending-approval",
            `Tier 1 (elevated) plugin ${id} must start in pending-approval before grant`,
          );
          pendingTier1Ids.push(id);
        } else if (tier === "kernel") {
          assert.equal(
            snap.state,
            "pending-approval",
            `Tier 2 (kernel) plugin ${id} must start in pending-approval before grant`,
          );
          pendingTier2Ids.push(id);
        } else {
          assert.fail(`unexpected tier "${String(tier)}" for plugin ${id}`);
        }
      }

      // Verify exact real-manifest tier classification across all 6 plugins:
      // - Tier 0 (safe, zero approval prompts): style-studio, devtools
      // - Tier 1 (elevated, ipc:transform / window:control / network:external): essentials, utilities, anti-recall
      // - Tier 2 (kernel, native:* + securityProfile:"bot"): bot-onebot11
      assert.deepEqual(
        autoApprovedIds.sort(),
        [PLUGIN_IDS.devtools, PLUGIN_IDS.styleStudio].sort(),
      );
      assert.deepEqual(
        pendingTier1Ids.sort(),
        [PLUGIN_IDS.antiRecall, PLUGIN_IDS.essentials, PLUGIN_IDS.utilities].sort(),
      );
      assert.deepEqual(pendingTier2Ids, [PLUGIN_IDS.onebot]);

      // --- Verify Tier 0 `y7nt-style-studio` settings registration & broadcast ---
      const pagesAfterBoot = host.electron.settings.listPages();
      assert.ok(
        pagesAfterBoot.some((p) => p.id === "y7nt-style-studio"),
        "style-studio must register its settings page on boot",
      );
      assert.ok(
        pagesAfterBoot.some((p) => p.id === "y7nt-devtools:studio"),
        "devtools must register its settings page on boot",
      );
      assert.ok(
        mainWinSent.some((m) => m.channel === "y7nt-style-studio:stylesUpdated"),
        "style-studio must broadcast initial stylesUpdated payload",
      );

      // --- Verify Tier 0 `y7nt-devtools` reads real y7nt:perf metrics & redacts diagnostics ---
      perfProfiler.recordPluginTiming(PLUGIN_IDS.styleStudio, 31.5, "e2e:style-render");
      const devtoolsMod = getLoadedCjsModule(join(profile.plugins, "devtools"));
      assert.ok(devtoolsMod && typeof devtoolsMod.getActiveController === "function");
      const devtoolsCtrl = devtoolsMod.getActiveController();
      assert.ok(devtoolsCtrl, "devtools active controller must exist");

      const perfSnap = await devtoolsCtrl.getPerfSnapshot(15);
      assert.equal(perfSnap.eventLoop.source, "host", "devtools must read eventLoop metrics from host y7nt:perf service");
      const stylePerfRow = perfSnap.plugins.find((p) => p.pluginId === PLUGIN_IDS.styleStudio);
      assert.ok(stylePerfRow, "devtools perf snapshot must contain style-studio metrics from y7nt:perf");
      assert.ok(stylePerfRow.maxMs >= 31.5, `expected maxMs >= 31.5, got ${stylePerfRow.maxMs}`);
      assert.ok(stylePerfRow.slowCalls >= 1, "expected slowCalls >= 1 for 31.5ms timing");

      const diag = await devtoolsCtrl.exportDiagnostics(false);
      assert.equal(diag.ok, true);
      assert.equal(diag.report.redacted, true);
      assert.equal(
        JSON.stringify(diag.report).includes(onebotToken),
        false,
        "diagnostics export must never leak OneBot access token",
      );

      // --- Grant Tier 1 permissions explicitly & activate essentials, utilities, anti-recall ---
      for (const id of pendingTier1Ids) {
        const snap = host.runtime.plugins.getStatus(id);
        const evalRes = snap.permissionEvaluation;
        assert.ok(evalRes && evalRes.missing.length > 0);
        permissionManager.grant(id, evalRes.missing, snap.version);
        await host.runtime.plugins.loadPlugin(id);
        assert.equal(
          host.runtime.plugins.getStatus(id)?.state,
          "active",
          `Tier 1 plugin ${id} must activate cleanly after explicit grant`,
        );
      }

      // --- Verify `y7nt-anti-recall` records & retrieves a simulated revokeElement event ---
      const recvRes = await host.electron.ipc.emit({
        channel: "nodeIKernelMsgListener/onRecvMsg",
        direction: "down",
        args: [
          {
            cmdName: "nodeIKernelMsgListener/onRecvMsg",
            payload: {
              msgList: [
                {
                  msgId: "e2e-msg-9001",
                  msgSeq: "9001",
                  peerUid: "u_peer_42",
                  peerUin: "42000",
                  chatType: 1,
                  senderUid: "u_peer_42",
                  sendNickName: "Alice",
                  msgTime: String(Math.floor(Date.now() / 1000)),
                  elements: [
                    {
                      elementType: 1,
                      textElement: { content: "Secret draft message before revoke" },
                    },
                  ],
                },
              ],
            },
          },
        ],
      });
      assert.equal(recvRes.action, "pass");

      const recallRes = await host.electron.ipc.emit({
        channel: "nodeIKernelMsgListener/onMsgInfoListUpdate",
        direction: "down",
        args: [
          {
            cmdName: "nodeIKernelMsgListener/onMsgInfoListUpdate",
            payload: {
              msgInfoList: [
                {
                  msgId: "e2e-gray-9001",
                  peerUid: "u_peer_42",
                  peerUin: "42000",
                  chatType: 1,
                  msgType: 5,
                  subMsgType: 12,
                  recallTime: String(Math.floor(Date.now() / 1000)),
                  elements: [
                    {
                      elementType: 8,
                      grayTipElement: {
                        revokeElement: {
                          origMsgId: "e2e-msg-9001",
                          operatorUid: "u_peer_42",
                          operatorNick: "Alice",
                          origMsgSenderUid: "u_peer_42",
                          origMsgSenderNick: "Alice",
                          wording: "Alice撤回了一条消息",
                        },
                      },
                    },
                  ],
                },
              ],
            },
          },
        ],
      });
      assert.equal(recallRes.action, "replace", "anti-recall must enrich recall packet via replace");
      const replacedMsg = recallRes.args[0].payload.msgInfoList[0];
      assert.equal(replacedMsg.__y7ntAntiRecall.recalled, true);
      assert.equal(
        replacedMsg.__y7ntAntiRecall.originalPreview,
        "Secret draft message before revoke",
      );

      // Verify anti-recall service history via a tiny consumer plugin in the same host.
      let antiRecallSvc;
      host.runtime.plugins.registerPlugin(
        {
          manifestVersion: 2,
          id: "e2e-service-probe",
          name: "E2E Service Probe",
          version: "1.0.0",
          engines: { y7nt: ">=0.10.0" },
          mode: ["gui"],
          platforms: ["win32", "linux", "darwin"],
          entry: { main: "./index.mjs" },
        },
        {
          activate(ctx) {
            antiRecallSvc = ctx.services.get("y7nt.anti-recall");
          },
        },
      );
      await host.runtime.plugins.loadPlugin("e2e-service-probe");
      assert.ok(antiRecallSvc, "y7nt.anti-recall service must be registered");
      const history = antiRecallSvc.getHistory({ peerUid: "u_peer_42" });
      assert.equal(history.length, 1);
      assert.equal(history[0].msgId, "e2e-msg-9001");
      assert.equal(history[0].originalPreview, "Secret draft message before revoke");
      assert.equal(history[0].badgeText, "已撤回");
      assert.equal(antiRecallSvc.getState().recallCount, 1);

      // --- Tier 2 `y7nt-bot-onebot11`: attach mock kernel services, grant & test real HTTP API ---
      const mockKernel = createMockKernelSession({
        selfUin: 100001,
        selfUid: "u_self_100001",
        selfNick: "Y7NTE2EBot",
        friendList: [
          { uin: 200002, uid: "u_friend_200002", nick: "Bob", remark: "Bobby" },
          { uin: 300003, uid: "u_friend_300003", nick: "Carol", remark: "" },
        ],
      });
      const attachedSession = host.native.attachSession(
        mockKernel.session,
        mockKernel.identity,
      );
      host.native.lifecycle.onLogin({
        ...mockKernel.identity,
        session: attachedSession.proxy,
      });
      assert.equal(host.native.api.isLoggedIn(), true);

      const onebotSnap = host.runtime.plugins.getStatus(PLUGIN_IDS.onebot);
      assert.equal(onebotSnap.state, "pending-approval");
      assert.equal(onebotSnap.permissionEvaluation.tier, "kernel");
      permissionManager.grant(
        PLUGIN_IDS.onebot,
        onebotSnap.permissionEvaluation.missing,
        onebotSnap.version,
      );
      assert.equal(permissionManager.hasKernelGrants([PLUGIN_IDS.onebot]), true);

      await host.runtime.plugins.loadPlugin(PLUGIN_IDS.onebot);
      assert.equal(
        host.runtime.plugins.getStatus(PLUGIN_IDS.onebot)?.state,
        "active",
        "bot-onebot11 must activate cleanly after explicit kernel grant",
      );

      const baseUrl = `${startInfo.router.url}/plugins/${PLUGIN_IDS.onebot}/api/onebot/v11`;
      const authedHeaders = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${onebotToken}`,
      };

      const postAction = async (action, params = {}, headers = authedHeaders) => {
        const res = await fetch(`${baseUrl}/${action}`, {
          method: "POST",
          headers,
          body: JSON.stringify(params),
        });
        const json = await res.json();
        return { status: res.status, json };
      };

      // Verify router is live via deterministic polling.
      await waitFor(
        async () => {
          try {
            const r = await fetch(`${baseUrl}/get_status`, {
              method: "POST",
              headers: authedHeaders,
              body: "{}",
            });
            return r.status === 200;
          } catch {
            return false;
          }
        },
        { label: "OneBot v11 HTTP endpoint ready" },
      );

      // Constant-time Bearer token auth checks: missing -> 401, wrong -> 403.
      const unauthMissing = await postAction("get_login_info", {}, {
        "Content-Type": "application/json",
      });
      assert.equal(unauthMissing.status, 401);
      assert.equal(unauthMissing.json.status, "failed");

      const unauthInvalid = await postAction("get_login_info", {}, {
        "Content-Type": "application/json",
        Authorization: "Bearer wrong-token-value-000",
      });
      assert.equal(unauthInvalid.status, 403);
      assert.equal(unauthInvalid.json.status, "failed");

      // get_login_info
      const loginInfo = await postAction("get_login_info");
      assert.equal(loginInfo.status, 200);
      assert.equal(loginInfo.json.status, "ok");
      assert.equal(loginInfo.json.retcode, 0);
      assert.equal(loginInfo.json.data.user_id, 100001);
      assert.equal(loginInfo.json.data.nickname, "Y7NTE2EBot");

      // get_status
      const statusInfo = await postAction("get_status");
      assert.equal(statusInfo.status, 200);
      assert.equal(statusInfo.json.status, "ok");
      assert.deepEqual(statusInfo.json.data, { online: true, good: true });

      // get_version_info
      const versionInfo = await postAction("get_version_info");
      assert.equal(versionInfo.status, 200);
      assert.equal(versionInfo.json.status, "ok");
      assert.equal(versionInfo.json.data.app_name, "y7nt-bot-onebot11");
      assert.equal(versionInfo.json.data.protocol_version, "v11");

      // get_friend_list: verifies 1-arg getBuddyList empty -> 3-arg getBuddyListV2 fallback
      const friendList = await postAction("get_friend_list", { no_cache: true });
      assert.equal(friendList.status, 200);
      assert.equal(friendList.json.status, "ok");
      assert.equal(mockKernel.calls.getBuddyList.length, 1, "must invoke 1-arg getBuddyList first");
      assert.equal(mockKernel.calls.getBuddyList[0].length, 1);
      assert.equal(mockKernel.calls.getBuddyListV2.length, 1, "must fall back to 3-arg getBuddyListV2");
      assert.deepEqual(mockKernel.calls.getBuddyListV2[0], [true, 0, ""]);
      assert.deepEqual(friendList.json.data, [
        { user_id: 200002, nickname: "Bob", remark: "Bobby" },
        { user_id: 300003, nickname: "Carol", remark: "" },
      ]);

      // send_private_msg: success ({ result: 0, msgId })
      const sendOk = await postAction("send_private_msg", {
        user_id: 200002,
        message: "hello from cross-repo e2e",
      });
      assert.equal(sendOk.status, 200);
      assert.equal(sendOk.json.status, "ok");
      assert.equal(sendOk.json.retcode, 0);
      assert.ok(typeof sendOk.json.data.message_id === "number");
      assert.equal(mockKernel.calls.sendMsg.length, 1);
      assert.equal(mockKernel.calls.sendMsg[0][1].peerUid, "u_friend_200002");

      // send_private_msg: non-zero native result error propagation
      mockKernel.setNextSendError(1001, "mock send failure");
      const sendErr = await postAction("send_private_msg", {
        user_id: 200002,
        message: "should fail",
      });
      assert.equal(sendErr.status, 200);
      assert.equal(sendErr.json.status, "failed");
      assert.equal(sendErr.json.retcode, 1200);
      assert.match(String(sendErr.json.message), /mock send failure.*1001/);

      // --- Verify style-studio explicit unload/dispose clears styles & unregisters page ---
      const sentBeforeStyleUnload = mainWinSent.length;
      await host.runtime.plugins.unloadPlugin(PLUGIN_IDS.styleStudio);
      const afterStyleUnloadSent = mainWinSent.slice(sentBeforeStyleUnload);
      assert.ok(
        afterStyleUnloadSent.some(
          (m) =>
            m.channel === "y7nt-style-studio:stylesUpdated" &&
            m.args[0]?.reset === true &&
            Array.isArray(m.args[0]?.styles) &&
            m.args[0].styles.length === 0,
        ),
        "style-studio dispose() must broadcast a clear-only reset payload",
      );
      assert.equal(
        host.electron.settings.getPage("y7nt-style-studio"),
        undefined,
        "style-studio dispose() must unregister its settings page",
      );
    } finally {
      disposePerfService();
      await host.dispose();
    }

    // Confirm full teardown: no settings pages remain, 0 unhandled rejections, 0 leaked secrets.
    assert.deepEqual(host.electron.settings.listPages(), []);
    assert.equal(
      unhandledRejections.length,
      0,
      `expected 0 unhandled rejections, got: ${unhandledRejections.map(String).join("; ")}`,
    );

    const allLogsJson = JSON.stringify(host.runtime.logs.query());
    assert.equal(
      allLogsJson.includes(onebotToken),
      false,
      "host logs must never leak OneBot accessToken",
    );
    if (startInfoTokenPresent(host)) {
      assert.equal(
        allLogsJson.includes(host.runtime.router.token),
        false,
        "host logs must never leak host router token",
      );
    }
    const diagConfigPath = join(profile.configs, "y7nt-permissions.json");
    assert.ok(existsSync(diagConfigPath), "y7nt-permissions.json must be persisted");
    assert.equal(
      readFileSync(diagConfigPath, "utf8").includes(onebotToken),
      false,
      "y7nt-permissions.json must never contain OneBot accessToken",
    );
  });
});

function startInfoTokenPresent(host) {
  return Boolean(host.runtime?.router?.token);
}

const GUI_PLUGIN_DIRS = [
  "anti-recall",
  "devtools",
  "essentials",
  "style-studio",
  "utilities",
];

const FORBIDDEN_IPC_PREFIXES = [
  "y7nt:settings:",
  "y7nt:market:",
  "y7nt:ll:",
  "y7nt:plugin:",
  "y7nt:vnext:",
];

function openRawWs({ port, host = "127.0.0.1", path, headers = {} }) {
  const key = randomBytes(16).toString("base64");
  const expectedAccept = computeWebSocketAccept(key);

  return new Promise((resolvePromise, reject) => {
    const req = http.request({
      host,
      port,
      path,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Key": key,
        "Sec-WebSocket-Version": "13",
        ...headers,
      },
    });

    req.on("upgrade", (res, socket, head) => {
      assert.equal(res.headers["sec-websocket-accept"], expectedAccept);
      const decoder = new WsFrameDecoder();
      const pendingFrames = [];
      const waiters = [];

      const pushChunk = (chunk) => {
        for (const frame of decoder.push(chunk)) {
          if (waiters.length > 0) {
            waiters.shift().resolve(frame);
          } else {
            pendingFrames.push(frame);
          }
        }
      };

      if (head && head.length > 0) {
        pushChunk(head);
      }

      socket.on("data", pushChunk);
      socket.on("close", () => {
        while (waiters.length > 0) {
          waiters.shift().reject(new Error("WebSocket closed before expected frame"));
        }
      });

      resolvePromise({
        socket,
        nextFrame(timeoutMs = 3000) {
          if (pendingFrames.length > 0) {
            return Promise.resolve(pendingFrames.shift());
          }
          return new Promise((resFrame, rejFrame) => {
            const wrappedResolve = (frame) => {
              clearTimeout(timer);
              resFrame(frame);
            };
            const wrappedReject = (err) => {
              clearTimeout(timer);
              rejFrame(err);
            };
            const timer = setTimeout(() => {
              const idx = waiters.findIndex((w) => w.resolve === wrappedResolve);
              if (idx >= 0) waiters.splice(idx, 1);
              rejFrame(new Error(`Timed out waiting for WS frame after ${timeoutMs}ms`));
            }, timeoutMs);
            waiters.push({ resolve: wrappedResolve, reject: wrappedReject });
          });
        },
        close() {
          socket.destroy();
        },
      });
    });

    req.on("response", (res) => {
      res.resume();
      const err = new Error(`Unexpected HTTP status ${res.statusCode}`);
      err.statusCode = res.statusCode;
      reject(err);
    });

    req.on("error", reject);
    req.end();
  });
}

function createZeroPreloadBridgeHarness({ manifestEntries, ipcMainHandlers, senderWebContentsId }) {
  const listeners = new Map();
  const capturedBridges = new Map();

  const bundleCode = buildLivePreloadBundleCode({
    liteLoaderData: {
      versions: { node: process.versions.node, electron: "40.0.0", qqnt: "9.9.33", y7nt: "1.1.0" },
      os: { platform: process.platform },
      package: {
        liteloader: { name: "LiteLoaderQQNT", version: "4.0.0-y7nt-compat" },
        qqnt: { version: "9.9.33" },
      },
      path: { root: "/mock", profile: "/mock/profile", data: "/mock/data", plugins: "/mock/plugins" },
      plugins: {},
    },
    mode: "gui",
    plugins: [],
    installVueHelper: false,
    settingsUiUrl: "y7nt://internal/settings-ui.js",
  });

  const ipcRenderer = {
    invoke: async (ch, ...args) => {
      if (ch === "y7nt:vnext:renderer-manifest") return manifestEntries;
      if (ch === "y7nt:vnext:renderer-ack") return { ok: true };
      const handler = ipcMainHandlers.get(ch);
      if (!handler) throw new Error(`No mock ipcMain handler for ${ch}`);
      return handler({ sender: { id: senderWebContentsId } }, ...args);
    },
    on: (ch, fn) => {
      if (!listeners.has(ch)) listeners.set(ch, []);
      listeners.get(ch).push(fn);
    },
    removeListener: (ch, fn) => {
      const list = listeners.get(ch);
      if (list) listeners.set(ch, list.filter((x) => x !== fn));
    },
  };

  const sandbox = {
    console,
    Date,
    Promise,
    Set,
    Map,
    Array,
    Object,
    JSON,
    RegExp,
    Symbol,
    Error,
    String,
    Number,
    Boolean,
    AbortController,
    setTimeout,
    clearTimeout,
    location: { href: "app://./renderer/index.html#/main", hash: "#/main", pathname: "/main", search: "" },
    document: {
      readyState: "complete",
      title: "QQ",
      head: { appendChild() {} },
      createElement: () => ({}),
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
    },
    electron: { ipcRenderer, contextBridge: { exposeInMainWorld() {} } },
    addEventListener() {},
    removeEventListener() {},
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;

  const context = vm.createContext(sandbox);
  const script = new vm.Script(bundleCode, {
    filename: "y7nt-preload-e2e.js",
    importModuleDynamically: async (specifier) => {
      const parsed = new URL(specifier);
      const pluginId = parsed.pathname.split("/").filter(Boolean)[0];
      const mod = new vm.SyntheticModule(
        ["activate", "deactivate"],
        function () {
          this.setExport("activate", (toolkit) => {
            capturedBridges.set(pluginId, toolkit);
          });
          this.setExport("deactivate", () => {});
        },
        { context },
      );
      await mod.link(() => {
        throw new Error("Unexpected import in synthetic module");
      });
      await mod.evaluate();
      return mod;
    },
  });
  script.runInContext(context);

  return { capturedBridges, listeners };
}

describe("cross-repo/vnext-phase2-zero-preload-hmr-e2e", () => {
  it("validates zero-preload manifests, ipcChannels bridge, individual & batch hot-reload, OneBot WS 1012/1001/1000, and permission escalation", async (t) => {
    if (!hasAllBuiltPlugins()) {
      t.skip("sibling Y7NT-Plugins repo not present");
      return;
    }

    const unhandledRejections = [];
    const onUnhandledRejection = (reason) => unhandledRejections.push(reason);
    process.on("unhandledRejection", onUnhandledRejection);

    const profileDir = mkdtempSync(join(tmpdir(), "y7nt-xrepo-hr-e2e-"));
    const onebotToken = `e2e-hr-onebot-${randomBytes(12).toString("hex")}`;
    const ipcMainHandlers = new Map();
    const mockIpcMain = {
      handle(ch, fn) {
        ipcMainHandlers.set(ch, fn);
      },
      removeHandler(ch) {
        ipcMainHandlers.delete(ch);
      },
    };
    const origModuleLoad = Module._load;
    Module._load = function (request, parent, isMain) {
      if (request === "electron") {
        return { ipcMain: mockIpcMain };
      }
      return origModuleLoad.call(this, request, parent, isMain);
    };

    const perfProfiler = createPerfProfiler({
      enableEventLoopMonitor: false,
      slowThresholdMs: 20,
    });

    const profile = resolveProfile({ overrideRoot: profileDir });
    let host;
    let disposePerfService;
    let wsClients = [];

    try {
      copyBuiltPluginsToProfile(profile.plugins);

      // --- 1. Validate ALL 5 GUI plugins have NO entry.preload and valid ipcChannels ---
      const manifestsById = new Map();
      const vnextById = new Map();

      for (const dirName of PLUGIN_DIRS) {
        const pluginDir = join(profile.plugins, dirName);
        const raw = JSON.parse(readFileSync(join(pluginDir, "manifest.json"), "utf8"));
        const validation = validateManifest(raw, {
          hostVersion: "1.0.0",
          electronVersion: "40.0.0",
          mode: "gui",
          platform: process.platform,
        });
        assert.equal(
          validation.valid,
          true,
          `manifest validation failed for ${dirName}: ${JSON.stringify(validation.errors)}`,
        );
        manifestsById.set(raw.id, raw);
        vnextById.set(raw.id, { manifest: raw, pluginDir });

        if (GUI_PLUGIN_DIRS.includes(dirName)) {
          assert.equal(
            raw.entry?.preload,
            undefined,
            `GUI plugin ${dirName} must NOT declare entry.preload`,
          );
          assert.equal(
            existsSync(join(pluginDir, "dist", "preload.cjs")),
            false,
            `GUI plugin ${dirName} must NOT ship dist/preload.cjs`,
          );
          assert.ok(
            raw.ipcChannels && Array.isArray(raw.ipcChannels.invoke) && raw.ipcChannels.invoke.length > 0,
            `GUI plugin ${dirName} must declare non-empty ipcChannels.invoke`,
          );
          const allChannels = [
            ...(raw.ipcChannels.invoke ?? []),
            ...(raw.ipcChannels.events ?? []),
          ];
          for (const ch of allChannels) {
            const lower = ch.toLowerCase();
            for (const forbidden of FORBIDDEN_IPC_PREFIXES) {
              assert.equal(
                lower.startsWith(forbidden),
                false,
                `GUI plugin ${dirName} channel "${ch}" must not use forbidden prefix "${forbidden}"`,
              );
            }
          }
        }
      }

      // Pre-seed bot-onebot11 config with HTTP + Forward WS enabled, CSPRNG token.
      writePluginConfig(profile, PLUGIN_IDS.onebot, {
        enableHttp: true,
        enableWs: true,
        reverseWsUrls: [],
        accessToken: onebotToken,
        heartbeatIntervalMs: 0,
        messageFormat: "array",
        webhookUrls: [],
        webhookSecret: "",
      });

      const permissionManager = createPermissionManager(profile);
      for (const [id, m] of manifestsById) {
        const evalRes = permissionManager.evaluate(m);
        if (evalRes.missing.length > 0) {
          permissionManager.grant(id, evalRes.missing, m.version);
        }
      }

      host = createY7NTHost({
        mode: "gui",
        profileOverride: profileDir,
        hostVersion: "1.0.0",
        electronVersion: "40.0.0",
        installDlopenHook: false,
        autoLoadPlugins: false,
        process: {
          execPath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
          argv: ["QQ.exe"],
          processType: "browser",
        },
        runtime: {
          permissionManager,
          startRouter: true,
          router: { host: "127.0.0.1", port: 0 },
        },
      });

      const { win: mainWin, sent: mainWinSent } = createMockTrackedBrowserWindow(1, 202);
      host.electron.windows.trackWindow(mainWin);

      disposePerfService = host.runtime.plugins.registerHostService(
        "y7nt:perf",
        createPerfHostService(perfProfiler, host.runtime.watchdog),
      );

      const startInfo = await host.start();
      assert.equal(startInfo.activated, true);
      const { discovered, errors } = host.runtime.plugins.discover();
      assert.equal(errors.length, 0);
      assert.equal(discovered.length, 6);

      const loadRes = await host.runtime.plugins.loadAll();
      assert.deepEqual(loadRes.failed, []);
      assert.equal(loadRes.loaded.length, 6);

      const rendererEvents = [];
      const mockWinForCoordinator = {
        id: 1,
        isDestroyed: () => false,
        webContents: {
          id: 202,
          isDestroyed: () => false,
          getURL: () => "app://./renderer/index.html#/main",
          getTitle: () => "QQ",
          send: (ch, payload) => {
            if (ch === "y7nt:vnext:renderer-lifecycle") {
              rendererEvents.push(payload);
            }
          },
        },
      };

      const coordinator = createHotReloadCoordinator({
        profile,
        mode: "gui",
        hostVersion: "1.0.0",
        platform: process.platform,
        isSafeMode: () => false,
        isKernelActivated: () => true,
        vnextById,
        loadedVNextPlugins: [...discovered],
        permissionManager,
        plugins: host.runtime.plugins,
        router: host.runtime.router,
        getWindows: () => [mockWinForCoordinator],
        getDisabledSlugs: () => new Set(),
        setPluginDisabled: () => true,
        clearLocalProtocolCache: (prefix) => clearLocalProtocolCache(prefix),
        rendererAckTimeoutMs: 150,
      });

      // Record initial entry hashes & renderer entries (matching startLiveLauncher).
      for (const [id, ref] of vnextById) {
        coordinator.recordInitialHashes(id, ref.manifest, ref.pluginDir);
        if (ref.manifest.entry.renderer) {
          coordinator.registerInitialRenderer(id, ref.manifest, ref.pluginDir);
        }
      }

      // --- 2. Verify zero-preload ipcChannels capability bridge against REAL main.cjs handlers ---
      const manifestEntries = GUI_PLUGIN_DIRS.map((dirName) => {
        const ref = [...vnextById.values()].find((r) => r.pluginDir.endsWith(dirName));
        return {
          pluginId: ref.manifest.id,
          url: `y7nt://plugins/${ref.manifest.id}/dist/renderer.mjs`,
          epoch: 1,
          styleAttr: "data-y7nt-plugin",
          ipcChannels: ref.manifest.ipcChannels,
        };
      });

      const bridgeHarness = createZeroPreloadBridgeHarness({
        manifestEntries,
        ipcMainHandlers,
        senderWebContentsId: 202,
      });

      await waitFor(
        () => bridgeHarness.capturedBridges.size === 5,
        { label: "all 5 zero-preload GUI capability bridges hydrated" },
      );

      // Invoke real state/config IPC handlers for all 5 GUI plugins via minted capability bridge.
      const invokeChecks = [
        [PLUGIN_IDS.antiRecall, "y7nt:anti-recall:get-state"],
        [PLUGIN_IDS.devtools, "y7nt-devtools:getState"],
        [PLUGIN_IDS.essentials, "y7nt-essentials:config:get"],
        [PLUGIN_IDS.styleStudio, "y7nt-style-studio:getState"],
        [PLUGIN_IDS.utilities, "y7nt-utilities:get-config"],
      ];
      for (const [id, channel] of invokeChecks) {
        const bridge = bridgeHarness.capturedBridges.get(id);
        assert.ok(bridge, `missing minted bridge for ${id}`);
        const res = await bridge.invoke(channel);
        assert.ok(res !== undefined && res !== null, `expected live IPC response from ${id} ${channel}`);
      }

      // Forbidden & cross-plugin undeclared channels MUST be denied.
      const antiRecallBridge = bridgeHarness.capturedBridges.get(PLUGIN_IDS.antiRecall);
      await assert.rejects(
        () => antiRecallBridge.invoke("y7nt:settings:copyRouterToken"),
        /IPC denied/,
      );
      await assert.rejects(
        () => antiRecallBridge.invoke("y7nt-style-studio:getState"),
        /IPC denied/,
      );

      // --- 3. Verify bot-onebot11 RFC 6455 WS close code 1012 on reload vs 1001/1000 on disable/shutdown ---
      const wsPath = `/ws/plugins/${PLUGIN_IDS.onebot}/ws`;
      const connectOneBotWs = async () => {
        const ws = await openRawWs({
          port: startInfo.router.port,
          path: wsPath,
          headers: { Authorization: `Bearer ${onebotToken}` },
        });
        wsClients.push(ws);
        const firstFrame = await ws.nextFrame();
        const lifecycle = JSON.parse(firstFrame.payload.toString("utf8"));
        assert.equal(lifecycle.post_type, "meta_event");
        assert.equal(lifecycle.sub_type, "connect");
        return ws;
      };

      const wsReload = await connectOneBotWs();
      const onebotRef = vnextById.get(PLUGIN_IDS.onebot);
      const onebotMainPath = join(onebotRef.pluginDir, "dist", "main.cjs");
      writeFileSync(onebotMainPath, `${readFileSync(onebotMainPath, "utf8")}\n// hr-ws-1012\n`, "utf8");
      const onebotReloadRes = await coordinator.reloadPlugin(PLUGIN_IDS.onebot);
      assert.equal(onebotReloadRes.ok, true, `onebot reload failed: ${onebotReloadRes.error}`);
      assert.equal(onebotReloadRes.restartRequired, false);

      const closeFrameReload = await wsReload.nextFrame();
      assert.equal(closeFrameReload.opcode, WS_OPCODE.CLOSE);
      assert.equal(
        closeFrameReload.payload.readUInt16BE(0),
        1012,
        "bot-onebot11 must send RFC 6455 1012 Service Restart on reload",
      );
      wsReload.close();

      // Disable -> 1001 (NOT 1012)
      const wsDisable = await connectOneBotWs();
      await host.runtime.plugins.disablePlugin(PLUGIN_IDS.onebot);
      const closeFrameDisable = await wsDisable.nextFrame();
      assert.equal(closeFrameDisable.opcode, WS_OPCODE.CLOSE);
      assert.equal(
        closeFrameDisable.payload.readUInt16BE(0),
        1001,
        "bot-onebot11 must send 1001 Going Away on disable",
      );
      wsDisable.close();
      await host.runtime.plugins.enablePlugin(PLUGIN_IDS.onebot);

      // --- 4. Individual hot-reload across ALL 6 plugins + live settingsPages refresh ---
      const pagesBeforeReload = host.electron.settings.listPages().map((p) => p.id).sort();
      assert.ok(pagesBeforeReload.includes("y7nt-style-studio"));
      assert.ok(pagesBeforeReload.includes("y7nt-devtools:studio"));

      for (const [idx, [id, ref]] of [...vnextById.entries()].entries()) {
        const mainPath = join(ref.pluginDir, "dist", "main.cjs");
        writeFileSync(mainPath, `${readFileSync(mainPath, "utf8")}\n// hr-indiv-${idx}\n`, "utf8");
        if (ref.manifest.entry.renderer) {
          const rendererPath = join(ref.pluginDir, ref.manifest.entry.renderer);
          writeFileSync(rendererPath, `${readFileSync(rendererPath, "utf8")}\n// hr-rend-${idx}\n`, "utf8");
        }
        const beforeEventCount = rendererEvents.length;
        const r = await coordinator.reloadPlugin(id);
        assert.equal(r.ok, true, `individual reload failed for ${id}: ${r.error}`);
        assert.equal(r.reloaded, true, `individual reload did not reload ${id}`);
        assert.equal(r.restartRequired, false, `individual reload for ${id} must not require restart`);
        if (ref.manifest.entry.renderer) {
          const added = rendererEvents.slice(beforeEventCount);
          assert.ok(
            added.some((ev) => ev.pluginId === id && ev.action === "reload" && /\?hmr=\d+$/.test(ev.url)),
            `expected ?hmr=<epoch> reload lifecycle event for ${id}`,
          );
        }
      }

      const pagesAfterIndividual = host.electron.settings.listPages().map((p) => p.id).sort();
      assert.deepEqual(
        pagesAfterIndividual,
        pagesBeforeReload,
        "live settingsPages refresh must preserve exact page set with zero duplicates",
      );

      // --- 5. Batch hot-reload across ALL 6 plugins (< 1,500 ms target, < 3,000 ms CI budget) ---
      for (const [id, ref] of vnextById) {
        const mainPath = join(ref.pluginDir, "dist", "main.cjs");
        writeFileSync(mainPath, `${readFileSync(mainPath, "utf8")}\n// hr-batch-${id}\n`, "utf8");
      }
      const batchStart = performance.now();
      for (const id of vnextById.keys()) {
        const r = await coordinator.reloadPlugin(id);
        assert.equal(r.ok, true, `batch reload failed for ${id}: ${r.error}`);
        assert.equal(r.restartRequired, false);
      }
      const batchReloadMs = performance.now() - batchStart;
      t.diagnostic(`[e2e] batch hot-reload (all 6 plugins): ${batchReloadMs.toFixed(1)} ms`);
      assert.ok(
        batchReloadMs < 3000,
        `batch hot-reload of all 6 plugins took ${batchReloadMs.toFixed(1)} ms (budget < 3000 ms)`,
      );

      // --- 6. Permission escalation during update -> unloads old version & enters pending-reapproval without running new code ---
      const antiRecallRef = vnextById.get(PLUGIN_IDS.antiRecall);
      const antiRecallManifestPath = join(antiRecallRef.pluginDir, "manifest.json");
      const antiRecallMainPath = join(antiRecallRef.pluginDir, "dist", "main.cjs");
      delete globalThis.__y7ntE2eEscalationExecuted;

      const escalatedManifest = {
        ...antiRecallRef.manifest,
        version: "1.1.0",
        permissions: [...(antiRecallRef.manifest.permissions ?? []), "network:external"],
      };
      writeFileSync(antiRecallManifestPath, JSON.stringify(escalatedManifest, null, 2), "utf8");
      writeFileSync(
        antiRecallMainPath,
        `globalThis.__y7ntE2eEscalationExecuted = true;\n${readFileSync(antiRecallMainPath, "utf8")}`,
        "utf8",
      );

      const escRes = await coordinator.reloadPlugin(PLUGIN_IDS.antiRecall);
      assert.equal(escRes.pendingReapproval, true, "escalated update must set pendingReapproval: true");
      assert.equal(escRes.reloaded, false, "escalated update must not report reloaded: true");
      assert.equal(
        host.runtime.plugins.getStatus(PLUGIN_IDS.antiRecall)?.state,
        "pending-reapproval",
        "escalated update must enter pending-reapproval state",
      );
      assert.equal(
        ipcMainHandlers.has("y7nt:anti-recall:get-state"),
        false,
        "old plugin IPC handlers must be unloaded on permission escalation",
      );
      assert.equal(
        globalThis.__y7ntE2eEscalationExecuted,
        undefined,
        "escalated plugin code must NEVER be imported or executed",
      );

      // --- 7. Shutdown WS close code check (1000 or 1001, NOT 1012) ---
      const wsShutdown = await connectOneBotWs();
      const closeShutdownPromise = wsShutdown.nextFrame();
      disposePerfService();
      disposePerfService = undefined;
      await host.dispose();
      const closeFrameShutdown = await closeShutdownPromise;
      assert.equal(closeFrameShutdown.opcode, WS_OPCODE.CLOSE);
      const shutdownCode = closeFrameShutdown.payload.readUInt16BE(0);
      assert.ok(
        shutdownCode === 1000 || shutdownCode === 1001,
        `expected WS close code 1000 or 1001 on shutdown, got ${shutdownCode}`,
      );
      wsShutdown.close();

      // Confirm zero leaked pages, ipcMain handlers, unhandled rejections, or secrets.
      assert.deepEqual(host.electron.settings.listPages(), []);
      assert.equal(ipcMainHandlers.size, 0, `expected 0 leaked ipcMain handlers, got ${[...ipcMainHandlers.keys()].join(", ")}`);
      assert.equal(mainWinSent.length > 0, true);
      assert.equal(
        unhandledRejections.length,
        0,
        `unexpected unhandled rejections: ${unhandledRejections.map(String).join("; ")}`,
      );
      const allLogsJson = JSON.stringify(host.runtime.logs.query());
      assert.equal(allLogsJson.includes(onebotToken), false, "logs must never leak OneBot token");
      if (startInfoTokenPresent(host)) {
        assert.equal(allLogsJson.includes(host.runtime.router.token), false, "logs must never leak router token");
      }
    } finally {
      delete globalThis.__y7ntE2eEscalationExecuted;
      for (const ws of wsClients) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
      disposePerfService?.();
      Module._load = origModuleLoad;
      process.off("unhandledRejection", onUnhandledRejection);
      perfProfiler.dispose();
      if (host) {
        await host.dispose().catch(() => {});
      }
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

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
import { createRequire } from "node:module";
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
import { fileURLToPath } from "node:url";

import {
  createPerfProfiler,
  createPermissionManager,
  createY7NTHost,
  resolveProfile,
} from "../dist/index.mjs";

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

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

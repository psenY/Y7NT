import test from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

const bundlePath =
  process.env.Y7NT_MILKY_BUNDLE ??
  new URL("../dist/index.mjs", import.meta.url).href;
const sdkTestingPath =
  process.env.Y7NT_SDK_TESTING_BUNDLE ??
  new URL("../../sdk/dist/testing.mjs", import.meta.url).href;

const milky = await import(
  bundlePath.startsWith("file:") ? bundlePath : pathToFileURL(bundlePath).href
);
const { createMockPluginContext, MockWrapperNode } = await import(
  sdkTestingPath.startsWith("file:")
    ? sdkTestingPath
    : pathToFileURL(sdkTestingPath).href
);

async function waitFor(fn, timeoutMs = 2000, intervalMs = 10) {
  const deadline = Date.now() + timeoutMs;
  while (!fn() && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return Boolean(fn());
}

function createMockResponse() {
  const res = {
    statusCode: 200,
    headers: {},
    body: undefined,
    sent: false,
    status(code) {
      this.statusCode = code;
      return this;
    },
    header(name, value) {
      this.headers[name.toLowerCase()] = value;
      return this;
    },
    json(data) {
      this.body = data;
      this.sent = true;
    },
    text(content) {
      this.body = content;
      this.sent = true;
    },
    send(body) {
      this.body = body;
      this.sent = true;
    },
    empty(code = 204) {
      this.statusCode = code;
      this.sent = true;
    },
  };
  return res;
}

function createMockWsConnection(id = "ws-1") {
  const sent = [];
  const closeHandlers = new Set();
  const errHandlers = new Set();
  const msgHandlers = new Set();
  let closed = false;
  return {
    id,
    path: "/event",
    query: {},
    headers: {},
    authenticated: true,
    sent,
    isClosed: () => closed,
    send(data) {
      sent.push(typeof data === "string" ? JSON.parse(data) : data);
    },
    close() {
      if (closed) return;
      closed = true;
      for (const h of closeHandlers) h(1000, "closed");
    },
    onMessage(h) {
      msgHandlers.add(h);
      return () => msgHandlers.delete(h);
    },
    onClose(h) {
      closeHandlers.add(h);
      return () => closeHandlers.delete(h);
    },
    onError(h) {
      errHandlers.add(h);
      return () => errHandlers.delete(h);
    },
  };
}

function setupMockServices(wrapperNode) {
  const msgSvc = wrapperNode.getService("Msg");
  const buddySvc = wrapperNode.getService("Buddy");
  const groupSvc = wrapperNode.getService("Group");
  const richMedia = wrapperNode.getService("RichMedia");

  const captured = {
    sentMsgs: [],
    recalled: [],
    uploadedBuffer: undefined,
  };

  msgSvc.sendMsg = (_msgId, peer, elements) => {
    captured.sentMsgs.push({ peer, elements });
    return { msgSeq: 9001, msgTime: 1735600000 };
  };
  msgSvc.recallMsg = (peer, ids) => {
    captured.recalled.push({ peer, ids });
    return { ok: true };
  };
  msgSvc.getMsgsBySeq = (peer, seqs) => ({
    chatType: peer.chatType,
    peerUin: peer.peerUid,
    msgSeq: Number(seqs[0]),
    senderUin: 12345,
    msgTime: 1735600001,
    elements: [{ textElement: { content: "hello back", atType: 0 } }],
  });

  buddySvc.getBuddyList = () => [
    { uin: 20001, nick: "Alice", remark: "A", sex: 2, qid: "alice_q" },
  ];
  buddySvc.getBuddyInfo = (uid) =>
    uid === 20001
      ? { uin: 20001, nick: "Alice", remark: "A", sex: 2 }
      : undefined;

  groupSvc.getGroupList = () => [
    { groupCode: 30001, groupName: "Y7NT Dev", memberCount: 42, maxMember: 500 },
  ];
  groupSvc.getGroupInfo = (gid) =>
    gid === "30001"
      ? { groupCode: 30001, groupName: "Y7NT Dev", memberCount: 42, maxMember: 500 }
      : undefined;
  groupSvc.getMemberList = () => [
    {
      uin: 10001,
      nick: "Owner",
      cardName: "Lead",
      sex: 1,
      role: 4,
      joinTime: 1700000000,
      lastSpeakTime: 1735600000,
    },
  ];
  groupSvc.sendGroupNudge = () => ({ ok: true });

  richMedia.uploadGroupFile = (_gid, info) => {
    captured.uploadedBuffer = info.buffer;
    return { fileId: "grp-file-1" };
  };
  richMedia.getGroupFileList = () => ({
    files: [
      {
        group_id: 30001,
        file_id: "grp-file-1",
        file_name: "spec.bin",
        parent_folder_id: "/",
        file_size: 4,
        uploaded_time: 1735600000,
        uploader_id: 10001,
        downloaded_times: 0,
      },
    ],
    folders: [],
  });

  return captured;
}

test("bidirectional NTQQ <-> Milky v1.3.0 segment mapping covers all 10 segment types and zero-copy Buffers", () => {
  const imgBuf = Buffer.from([1, 2, 3, 4]);
  const recBuf = Buffer.from([5, 6, 7]);
  const vidBuf = Buffer.from([8, 9]);
  const fileBuf = Buffer.from([10, 11, 12]);

  const segments = [
    { type: "text", data: { text: "hi" } },
    { type: "mention", data: { user_id: 20001, name: "Alice" } },
    { type: "mention_all", data: {} },
    { type: "face", data: { face_id: "14", is_large: true } },
    { type: "reply", data: { message_seq: 42 } },
    { type: "image", data: { resource_id: "img1", width: 100, height: 80, buffer: imgBuf } },
    { type: "record", data: { resource_id: "rec1", duration: 5, buffer: recBuf } },
    { type: "video", data: { resource_id: "vid1", width: 1920, height: 1080, duration: 12, buffer: vidBuf } },
    { type: "file", data: { file_id: "f1", file_name: "a.bin", file_size: 3, buffer: fileBuf } },
    { type: "forward", data: { forward_id: "fwd-99" } },
  ];

  const ntqqEls = milky.milkySegmentsToNtqqElements(segments);
  assert.equal(ntqqEls.length, 10);

  // Zero-copy Buffer identity preserved going Milky -> NTQQ
  assert.equal(ntqqEls[5].picElement.buffer, imgBuf);
  assert.equal(ntqqEls[6].pttElement.buffer, recBuf);
  assert.equal(ntqqEls[7].videoElement.buffer, vidBuf);
  assert.equal(ntqqEls[8].fileElement.buffer, fileBuf);

  const roundTrip = milky.ntqqElementsToMilkySegments(ntqqEls);
  assert.equal(roundTrip.length, 10);
  assert.deepEqual(roundTrip[0], { type: "text", data: { text: "hi" } });
  assert.deepEqual(roundTrip[1], { type: "mention", data: { user_id: 20001, name: "Alice" } });
  assert.deepEqual(roundTrip[2], { type: "mention_all", data: {} });
  assert.deepEqual(roundTrip[3], { type: "face", data: { face_id: "14", is_large: true } });
  assert.deepEqual(roundTrip[4], { type: "reply", data: { message_seq: 42 } });
  assert.equal(roundTrip[5].data.buffer, imgBuf);
  assert.equal(roundTrip[6].data.buffer, recBuf);
  assert.equal(roundTrip[7].data.buffer, vidBuf);
  assert.equal(roundTrip[8].data.buffer, fileBuf);
  assert.deepEqual(roundTrip[9], { type: "forward", data: { forward_id: "fwd-99" } });
});

test("Milky v1.3.0 plugin executes all 5 action categories via Bearer-auth PluginRouter and returns typed errors", async () => {
  const wrapperNode = new MockWrapperNode();
  const captured = setupMockServices(wrapperNode);
  const bundle = createMockPluginContext({
    manifest: { id: "bot-milky", version: "0.1.0", engines: { y7nt: ">=0.1.0", qqnt: "9.9.33" } },
    wrapperNode,
    account: { uin: "10001", uid: "u_10001", nick: "Y7Bot" },
  });

  milky.attachMilkyPlugin(bundle.ctx);

  // Routes must require host Bearer auth
  const postActionRoute = bundle.registeredRoutes.find(
    (r) => r.method === "POST" && r.path === "/api/:action",
  );
  assert.ok(postActionRoute);
  assert.equal(postActionRoute.options?.auth, true);
  assert.equal(bundle.ctx.router.authBasePath, "/api/plugins/bot-milky");

  const wsRoute = bundle.registeredWsRoutes.find((r) => r.path === "/event");
  assert.ok(wsRoute);
  assert.equal(wsRoute.options?.auth, true);

  const invoke = async (action, body = {}) => {
    const res = createMockResponse();
    await postActionRoute.handler(
      {
        method: "POST",
        path: `/api/${action}`,
        rawUrl: `/api/plugins/bot-milky/api/${action}`,
        params: { action },
        query: {},
        headers: {},
        body,
        authenticated: true,
      },
      res,
    );
    return res;
  };

  // 1. system
  const loginRes = await invoke("get_login_info");
  assert.equal(loginRes.statusCode, 200);
  assert.deepEqual(loginRes.body, {
    status: "ok",
    retcode: 0,
    data: { uin: 10001, nickname: "Y7Bot" },
  });

  const implRes = await invoke("get_impl_info");
  assert.equal(implRes.body.data.milky_version, "1.3.0");
  assert.equal(implRes.body.data.impl_name, "@y7nt/bot-milky");

  // 2. friend
  const friendsRes = await invoke("get_friend_list");
  assert.equal(friendsRes.body.data.friends[0].user_id, 20001);
  const friendInfoRes = await invoke("get_friend_info", { user_id: 20001 });
  assert.equal(friendInfoRes.body.data.friend.nickname, "Alice");

  // 3. group
  const groupsRes = await invoke("get_group_list");
  assert.equal(groupsRes.body.data.groups[0].group_id, 30001);
  const groupInfoRes = await invoke("get_group_info", { group_id: 30001 });
  assert.equal(groupInfoRes.body.data.group.group_name, "Y7NT Dev");
  const membersRes = await invoke("get_group_member_list", { group_id: 30001 });
  assert.equal(membersRes.body.data.members[0].role, "owner");

  // 4. message
  const sendPriv = await invoke("send_private_message", {
    user_id: 20001,
    message: [{ type: "text", data: { text: "hello" } }],
  });
  assert.equal(sendPriv.body.data.message_seq, 9001);
  const sendGrp = await invoke("send_group_message", {
    group_id: 30001,
    message: [{ type: "mention_all", data: {} }],
  });
  assert.equal(sendGrp.body.data.message_seq, 9001);
  assert.equal(captured.sentMsgs.length, 2);

  const gotMsg = await invoke("get_message", {
    message_scene: "group",
    peer_id: 30001,
    message_seq: 9001,
  });
  assert.equal(gotMsg.body.data.message.segments[0].data.text, "hello back");

  const recallPriv = await invoke("recall_private_message", {
    user_id: 20001,
    message_seq: 9001,
  });
  const recallGrp = await invoke("recall_group_message", {
    group_id: 30001,
    message_seq: 9001,
  });
  assert.equal(recallPriv.statusCode, 200);
  assert.equal(recallGrp.statusCode, 200);
  assert.equal(captured.recalled.length, 2);

  // 5. file (zero-copy Buffer check)
  const fileBuf = Buffer.from([0xde, 0xad, 0xbe, 0xef]);
  const uploadRes = await invoke("upload_group_file", {
    group_id: 30001,
    file_name: "spec.bin",
    file_buffer: fileBuf,
  });
  assert.equal(uploadRes.body.data.file_id, "grp-file-1");
  assert.equal(captured.uploadedBuffer, fileBuf, "upload_group_file must preserve Buffer reference zero-copy");

  const filesRes = await invoke("get_group_files", { group_id: 30001 });
  assert.equal(filesRes.body.data.files.length, 1);

  // Typed errors
  const unknownRes = await invoke("does_not_exist");
  assert.equal(unknownRes.statusCode, 404);
  assert.equal(unknownRes.body.status, "failed");

  const badParamRes = await invoke("send_private_message", { user_id: 20001 });
  assert.equal(badParamRes.statusCode, 400);

  const missingMethodRes = await invoke("create_group_file_folder", {
    group_id: 30001,
    folder_name: "docs",
  });
  assert.equal(missingMethodRes.statusCode, 501);
  assert.equal(missingMethodRes.body.retcode, -501);

  bundle.setAccount(undefined);
  const loggedOutRes = await invoke("get_login_info");
  assert.equal(loggedOutRes.statusCode, 503);

  await bundle.disposeAll();
});

test("Milky event hub fans out recall/nudge/message events to WS + Webhook with bounded retry, and unsubscribes cleanly on unload", async () => {
  const webhookCalls = [];
  let attempts = 0;
  const fakeFetch = async (url, init) => {
    attempts++;
    webhookCalls.push({
      url,
      body: JSON.parse(init.body),
      hasSignal: init.signal instanceof AbortSignal,
    });
    // Fail first attempt with 500, succeed on retry
    if (attempts === 1) {
      return new Response("temporary error", { status: 500 });
    }
    return new Response("ok", { status: 200 });
  };

  const bundle = createMockPluginContext({
    manifest: { id: "bot-milky" },
    account: { uin: "10001", nick: "Y7Bot" },
    initialConfig: {
      webhookUrls: ["http://127.0.0.1:9999/milky-hook"],
      webhookTimeoutMs: 500,
      webhookMaxRetries: 2,
      webhookRetryDelayMs: 5,
    },
  });

  const instance = milky.attachMilkyPlugin(bundle.ctx, { fetchImpl: fakeFetch });
  const ws = createMockWsConnection("ws-test");
  instance.events.addWsClient(ws);

  assert.ok(bundle.ctx.native.hub.getSubscriberCount() > 0);

  // Dispatch message_receive
  bundle.ctx.native.hub.dispatch("Msg", "onRecvMsg", [
    [
      {
        chatType: 2,
        peerUin: 30001,
        msgSeq: 77,
        senderUin: 20001,
        msgTime: 1735600010,
        elements: [{ textElement: { content: "ping", atType: 0 } }],
      },
    ],
  ]);

  // Dispatch message_recall
  bundle.ctx.native.hub.dispatch("Msg", "onMsgInfoListUpdate", [
    [
      {
        chatType: 2,
        peerUin: 30001,
        msgSeq: 77,
        senderUin: 20001,
        elements: [
          {
            grayTipElement: {
              revokeElement: {
                operatorUin: 10001,
                origMsgSenderUin: 20001,
                wording: "撤回了一条消息",
              },
            },
          },
        ],
      },
    ],
  ]);

  // Dispatch group_nudge
  bundle.ctx.native.hub.dispatch("Group", "onGroupNudge", [
    {
      groupCode: 30001,
      senderUin: 20001,
      receiverUin: 10001,
      action: "戳了戳",
      suffix: "的脑袋",
    },
  ]);

  // Wait for async webhook retries to settle
  await waitFor(() => ws.sent.length >= 3 && webhookCalls.length >= 4);

  const eventTypes = ws.sent.map((e) => e.event_type);
  assert.deepEqual(eventTypes, [
    "message_receive",
    "message_recall",
    "group_nudge",
  ]);
  assert.equal(ws.sent[0].self_id, 10001);
  assert.equal(ws.sent[0].data.segments[0].data.text, "ping");
  assert.equal(ws.sent[1].data.operator_id, 10001);
  assert.equal(ws.sent[2].data.display_suffix, "的脑袋");

  // Webhook retried the first 500 error and passed AbortSignal on every call
  assert.ok(webhookCalls.length >= 4);
  assert.ok(webhookCalls.every((c) => c.hasSignal));

  // Unload guarantees multicast ref-count drops to 0 and WS closes
  await bundle.disposeAll();
  assert.equal(bundle.ctx.native.hub.getSubscriberCount(), 0);
  assert.equal(ws.isClosed(), true);
});

test("Milky get_login_info avoids NaN->null on u_... uids, and friend/group lists handle real QQNT wrapper shapes", async () => {
  const wrapperNode = new MockWrapperNode();
  const buddySvc = wrapperNode.getService("Buddy");
  const groupSvc = wrapperNode.getService("Group");

  // Real QQNT v2 buddy list shape: Promise<{ data: [{ categoryId, buddyList: [...] }] }>
  buddySvc.getBuddyListV2 = async () => ({
    errCode: 0,
    errMsg: "",
    data: [
      {
        categoryId: 1,
        categoryName: "Friends",
        buddyList: [
          { uin: 20002, nick: "Bob", remark: "B", sex: 1 },
          { uin: 20003, nick: "Carol", remark: "C", sex: 2 },
        ],
      },
    ],
  });

  // Real QQNT group list shape: Promise<{ groupList: [...] }>
  groupSvc.getGroupList = async () => ({
    groupList: [
      { groupCode: 30002, groupName: "Real Group", memberCount: 10, maxMember: 200 },
    ],
  });

  const bundle = createMockPluginContext({
    manifest: { id: "bot-milky", version: "0.2.0", engines: { y7nt: ">=0.2.0", qqnt: "9.9.33" } },
    wrapperNode,
    account: { uin: "u_non_numeric_uid", uid: "u_non_numeric_uid", nick: "UidOnly" },
  });

  milky.attachMilkyPlugin(bundle.ctx);

  const postActionRoute = bundle.registeredRoutes.find(
    (r) => r.method === "POST" && r.path === "/api/:action",
  );
  const invoke = async (action, body = {}) => {
    const res = createMockResponse();
    await postActionRoute.handler(
      {
        method: "POST",
        path: `/api/${action}`,
        rawUrl: `/api/plugins/bot-milky/api/${action}`,
        params: { action },
        query: {},
        headers: {},
        body,
        authenticated: true,
      },
      res,
    );
    return res;
  };

  // u_... uid must fall back to numeric 0 (never NaN -> null in JSON).
  const loginUidOnly = await invoke("get_login_info");
  assert.equal(loginUidOnly.statusCode, 200);
  assert.strictEqual(loginUidOnly.body.data.uin, 0);
  assert.equal(JSON.parse(JSON.stringify(loginUidOnly.body)).data.uin, 0);
  assert.equal(loginUidOnly.body.data.nickname, "UidOnly");

  // Numeric uin string parses cleanly to number.
  bundle.setAccount({ uin: "123456789", uid: "u_abc", nick: "RealBot" });
  const loginNumeric = await invoke("get_login_info");
  assert.equal(loginNumeric.statusCode, 200);
  assert.strictEqual(loginNumeric.body.data.uin, 123456789);
  assert.equal(loginNumeric.body.data.nickname, "RealBot");

  // get_friend_list handles getBuddyListV2 Promise<{ data: [{ buddyList }] }>
  const friendsRes = await invoke("get_friend_list");
  assert.equal(friendsRes.statusCode, 200);
  assert.equal(friendsRes.body.data.friends.length, 2);
  assert.equal(friendsRes.body.data.friends[0].user_id, 20002);
  assert.equal(friendsRes.body.data.friends[1].nickname, "Carol");

  // get_group_list handles Promise<{ groupList }>
  const groupsRes = await invoke("get_group_list");
  assert.equal(groupsRes.statusCode, 200);
  assert.equal(groupsRes.body.data.groups.length, 1);
  assert.equal(groupsRes.body.data.groups[0].group_id, 30002);
  assert.equal(groupsRes.body.data.groups[0].group_name, "Real Group");

  // Also test flat { data: [...] } group list wrapper and flat { buddyList: [...] } buddy list wrapper.
  groupSvc.getGroupList = async () => ({
    data: [{ groupCode: 30003, groupName: "Data Wrapped", memberCount: 5, maxMember: 50 }],
  });
  buddySvc.getBuddyListV2 = undefined;
  buddySvc.getBuddyList = () => ({
    buddyList: [{ uin: 20004, nick: "Dave", remark: "", sex: 0 }],
  });

  const groupsDataRes = await invoke("get_group_list");
  assert.equal(groupsDataRes.body.data.groups[0].group_id, 30003);
  const friendsFlatRes = await invoke("get_friend_list");
  assert.equal(friendsFlatRes.body.data.friends[0].user_id, 20004);

  await bundle.disposeAll();
});

test("Milky handles live wrapper.node 9.9.33-51728 buddy/group contracts (1-arg getBuddyList, 3-arg getBuddyListV2 fallback/retry, { result: 0 })", async () => {
  const wrapperNode = new MockWrapperNode();
  const buddySvc = wrapperNode.getService("Buddy");
  const groupSvc = wrapperNode.getService("Group");

  const calls = [];
  buddySvc.getBuddyList = function (noCache) {
    calls.push({ fn: "getBuddyList", argc: arguments.length, noCache });
    return {
      result: 0,
      errMsg: "",
      buddyList: [{ uin: 50001, nick: "LiveV1", remark: "R", sex: 1 }],
    };
  };
  buddySvc.getBuddyListV2 = function (noCache, a1, a2) {
    calls.push({ fn: "getBuddyListV2", argc: arguments.length, noCache, a1, a2 });
    if (arguments.length !== 3) {
      throw new Error("NodeIKernelBuddyService::getBuddyListV2 needs 3 arguments");
    }
    return {
      result: 0,
      errMsg: "",
      data: [
        {
          categoryId: 0,
          buddyList: [{ uin: 50002, nick: "LiveV2", remark: "", sex: 2 }],
        },
      ],
    };
  };
  groupSvc.getGroupList = function (noCache) {
    calls.push({ fn: "getGroupList", argc: arguments.length, noCache });
    return { result: 0, errMsg: "" };
  };

  const bundle = createMockPluginContext({
    manifest: { id: "bot-milky", version: "0.5.1", engines: { y7nt: ">=0.1.0", qqnt: "9.9.33" } },
    wrapperNode,
    account: { uin: "10001", uid: "u_10001", nick: "LiveBot" },
  });

  milky.attachMilkyPlugin(bundle.ctx);

  const postActionRoute = bundle.registeredRoutes.find(
    (r) => r.method === "POST" && r.path === "/api/:action",
  );
  const invoke = async (action, body = {}) => {
    const res = createMockResponse();
    await postActionRoute.handler(
      {
        method: "POST",
        path: `/api/${action}`,
        rawUrl: `/api/plugins/bot-milky/api/${action}`,
        params: { action },
        query: {},
        headers: {},
        body,
        authenticated: true,
      },
      res,
    );
    return res;
  };

  // 1. Both exist: prefers 1-arg getBuddyList([noCache]) and avoids getBuddyListV2 argc error.
  const res1 = await invoke("get_friend_list", { no_cache: true });
  assert.equal(res1.statusCode, 200);
  assert.equal(res1.body.data.friends[0].user_id, 50001);
  assert.deepEqual(calls[0], { fn: "getBuddyList", argc: 1, noCache: true });

  // 2. getBuddyList returns { result: 0, errMsg: "" } (no list key): falls back to 3-arg getBuddyListV2.
  calls.length = 0;
  buddySvc.getBuddyList = function (noCache) {
    calls.push({ fn: "getBuddyList", argc: arguments.length, noCache });
    return { result: 0, errMsg: "" };
  };
  const res2 = await invoke("get_friend_list", { no_cache: false });
  assert.equal(res2.statusCode, 200);
  assert.equal(res2.body.data.friends[0].user_id, 50002);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], { fn: "getBuddyList", argc: 1, noCache: false });
  assert.deepEqual(calls[1], { fn: "getBuddyListV2", argc: 3, noCache: false, a1: 0, a2: "" });

  // 3. Only getBuddyListV2 exists and throws argc-mismatch (needs 3 arguments): retries with 3 args.
  calls.length = 0;
  buddySvc.getBuddyList = undefined;
  const res3 = await invoke("get_friend_list", { no_cache: true });
  assert.equal(res3.statusCode, 200);
  assert.equal(res3.body.data.friends[0].user_id, 50002);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].argc, 1);
  assert.equal(calls[1].argc, 3);
  assert.deepEqual([calls[1].noCache, calls[1].a1, calls[1].a2], [true, 0, ""]);

  // 4. get_group_list returns empty { result: 0, errMsg: "" } without throwing 500.
  const grpRes = await invoke("get_group_list", { no_cache: false });
  assert.equal(grpRes.statusCode, 200);
  assert.deepEqual(grpRes.body.data.groups, []);

  await bundle.disposeAll();
});

test("Milky v1.3.0 wave-2 hardening: event filtering/dedup, at_nt_uid, >2^53 msgId precision, -400 scene check, Map member list, file normalization, new actions", async () => {
  // 1. Event filtering & msgId precision
  const bigId = "9007199254740993123";
  const mappedMsg = milky.ntqqMessageToMilkyMessage({
    chatType: 2,
    peerUin: 30001,
    msgId: bigId,
    senderUin: 20001,
    msgTime: 1735600100,
    elements: [{ textElement: { content: "@Bob", atType: 2, atNtUid: "u_bob" } }],
  });
  assert.equal(mappedMsg.message_id, bigId);
  assert.deepEqual(mappedMsg.segments[0], {
    type: "mention",
    data: { user_id: 0, name: "Bob", at_nt_uid: "u_bob" },
  });

  // onRecvSysMsg ignores non-friend system messages
  assert.equal(
    milky.ntqqEventToMilkyEvents("Msg", "onRecvSysMsg", [[{ msgType: "group_notice", text: "hi" }]], 10001).length,
    0,
  );
  // onGroupNotifiesUpdated ignores non-join / already-approved notifications
  assert.equal(
    milky.ntqqEventToMilkyEvents("Group", "onGroupNotifiesUpdated", [[{ type: 10, status: 2, groupCode: 1 }]], 10001).length,
    0,
  );

  // 2. Actions: unknown scene -> -400, Map member list, normalized group files, base64:// upload, new actions
  const wrapperNode = new MockWrapperNode();
  const msgSvc = wrapperNode.getService("Msg");
  const buddySvc = wrapperNode.getService("Buddy");
  const groupSvc = wrapperNode.getService("Group");
  const richMedia = wrapperNode.getService("RichMedia");

  buddySvc.getUidByUin = (uin) => (uin === "20001" ? "u_20001" : undefined);
  buddySvc.delBuddy = () => ({ ok: true });
  msgSvc.sendMsg = (_id, peer, els) => ({ msgSeq: 123, msgTime: 1735600200, peer, els });
  msgSvc.setMsgRead = () => ({ ok: true });
  msgSvc.getMsgsIncludeSelf = () => ({ msgList: [{ chatType: 1, peerUin: 20001, msgSeq: 5, senderUin: 20001, msgTime: 1, elements: [] }] });
  groupSvc.getMemberList = () => ({
    result: {
      infos: new Map([
        ["u_1", { uin: 10001, nick: "Owner", role: 4 }],
      ]),
    },
  });
  groupSvc.kickMember = () => ({ ok: true });
  groupSvc.modifyMemberRole = () => ({ ok: true });
  groupSvc.setGroupShutUp = () => ({ ok: true });
  let uploadedBuf;
  richMedia.uploadGroupFile = (_gid, info) => {
    uploadedBuf = info.buffer;
    return { fileId: "b64-file" };
  };
  richMedia.getGroupFileList = () => ({
    files: [{ fileId: "f-raw", fileName: "raw.txt", fileSize: 42, uploadTime: 100, uploaderUin: 10001, downloadTimes: 3 }],
    folders: [{ folderId: "d-raw", folderName: "docs", createTime: 90, modifyTime: 95, creatorUin: 10001, totalFileCount: 1 }],
  });

  const bundle = createMockPluginContext({
    manifest: { id: "bot-milky" },
    wrapperNode,
    account: { uin: "10001", nick: "Y7Bot" },
  });
  const inst = milky.attachMilkyPlugin(bundle.ctx);
  const ws = createMockWsConnection("ws-dedup");
  inst.events.addWsClient(ws);

  // Unknown message_scene must fail with -400
  await assert.rejects(
    () => inst.actions.execute("get_message", { message_scene: "bogus", peer_id: 1, message_seq: 1 }),
    (err) => err.retcode === -400,
  );

  // Map-wrapped member list
  const members = await inst.actions.execute("get_group_member_list", { group_id: 30001 });
  assert.equal(members.members.length, 1);
  assert.equal(members.members[0].user_id, 10001);

  // Normalized raw group files & folders
  const gf = await inst.actions.execute("get_group_files", { group_id: 30001 });
  assert.equal(gf.files[0].file_id, "f-raw");
  assert.equal(gf.files[0].file_name, "raw.txt");
  assert.equal(gf.folders[0].folder_id, "d-raw");

  // base64:// upload succeeds and rejects traversal
  const b64Upload = await inst.actions.execute("upload_group_file", {
    group_id: 30001,
    file_name: "hello.txt",
    file_uri: "base64://aGVsbG8=",
  });
  assert.equal(b64Upload.file_id, "b64-file");
  assert.equal(uploadedBuf.toString("utf8"), "hello");
  await assert.rejects(
    () => inst.actions.execute("upload_group_file", { group_id: 30001, file_name: "bad", file_uri: "../escape" }),
    (err) => err.retcode === -400,
  );

  // Newly added Milky v1.3.0 actions
  await inst.actions.execute("kick_group_member", { group_id: 30001, user_id: 20001 });
  await inst.actions.execute("set_group_member_admin", { group_id: 30001, user_id: 20001, is_set: true });
  await inst.actions.execute("set_group_whole_mute", { group_id: 30001, is_mute: true });
  await inst.actions.execute("delete_friend", { user_id: 20001 });
  await inst.actions.execute("mark_message_as_read", { message_scene: "friend", peer_id: 20001 });
  const hist = await inst.actions.execute("get_history_messages", { message_scene: "friend", peer_id: 20001, limit: 10 });
  assert.equal(hist.messages.length, 1);

  // Deduplication: firing the same nudge from both Msg and Group emits ONCE
  bundle.ctx.native.hub.dispatch("Msg", "onGroupNudge", [{ groupCode: 30001, senderUin: 20001, receiverUin: 10001 }]);
  bundle.ctx.native.hub.dispatch("Group", "onGroupNudge", [{ groupCode: 30001, senderUin: 20001, receiverUin: 10001 }]);
  await waitFor(() => ws.sent.some((e) => e.event_type === "group_nudge"));
  assert.equal(ws.sent.filter((e) => e.event_type === "group_nudge").length, 1);

  await bundle.disposeAll();
});

test("Milky SSE /event fallback stream enforces auth, headers, formatting, keepalive ping, backpressure, and cleanup", async () => {
  const createStreamingResponse = () => {
    const listeners = new Map();
    const res = {
      statusCode: 200,
      headers: {},
      chunks: [],
      headersFlushed: false,
      writableLength: 0,
      destroyed: false,
      writableEnded: false,
      sent: false,
      status(code) {
        this.statusCode = code;
        return this;
      },
      header(name, value) {
        this.headers[name.toLowerCase()] = value;
        return this;
      },
      json(data) {
        this.body = data;
        this.sent = true;
      },
      text(content) {
        this.body = content;
        this.sent = true;
      },
      send(body) {
        this.body = body;
        this.sent = true;
      },
      empty(code = 204) {
        this.statusCode = code;
        this.sent = true;
      },
      flushHeaders() {
        this.headersFlushed = true;
      },
      write(chunk) {
        if (this.writableEnded || this.destroyed) return false;
        this.chunks.push(chunk);
        return true;
      },
      end() {
        if (this.writableEnded) return;
        this.writableEnded = true;
        this.emit("close");
      },
      on(event, fn) {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event).add(fn);
      },
      off(event, fn) {
        listeners.get(event)?.delete(fn);
      },
      emit(event, ...args) {
        for (const fn of [...(listeners.get(event) ?? [])]) fn(...args);
      },
    };
    return res;
  };

  const bundle = createMockPluginContext({
    manifest: { id: "bot-milky" },
    account: { uin: "10001", nick: "SseBot" },
  });
  const inst = milky.attachMilkyPlugin(bundle.ctx, {
    ssePingIntervalMs: 25,
    sseMaxBufferedBytes: 1024,
  });

  const sseRoute = bundle.registeredRoutes.find(
    (r) => r.method === "GET" && r.path === "/event",
  );
  assert.ok(sseRoute, "GET /event fallback route must be registered");
  assert.equal(sseRoute.options?.auth, true);

  // Unauthenticated request -> 401
  const unauthRes = createMockResponse();
  await sseRoute.handler(
    { method: "GET", path: "/event", rawUrl: "/api/plugins/bot-milky/event", params: {}, query: {}, headers: {}, authenticated: false },
    unauthRes,
  );
  assert.equal(unauthRes.statusCode, 401);
  assert.equal(unauthRes.body.retcode, -401);

  // Non-streaming RouterResponse -> 501
  const plainRes = createMockResponse();
  await sseRoute.handler(
    { method: "GET", path: "/event", rawUrl: "/api/plugins/bot-milky/event", params: {}, query: {}, headers: {}, authenticated: true },
    plainRes,
  );
  assert.equal(plainRes.statusCode, 501);
  assert.equal(plainRes.body.retcode, -501);

  // Streaming client 1 (healthy) & client 2 (slow backpressure)
  const healthyRes = createStreamingResponse();
  const slowRes = createStreamingResponse();
  await sseRoute.handler(
    { method: "GET", path: "/event", rawUrl: "/api/plugins/bot-milky/event", params: {}, query: {}, headers: {}, authenticated: true },
    healthyRes,
  );
  await sseRoute.handler(
    { method: "GET", path: "/event", rawUrl: "/api/plugins/bot-milky/event", params: {}, query: {}, headers: {}, authenticated: true },
    slowRes,
  );

  assert.equal(healthyRes.statusCode, 200);
  assert.equal(healthyRes.headers["content-type"], "text/event-stream; charset=utf-8");
  assert.equal(healthyRes.headers["cache-control"], "no-cache");
  assert.equal(healthyRes.headers["connection"], "keep-alive");
  assert.equal(healthyRes.headers["x-accel-buffering"], "no");
  assert.equal(healthyRes.headersFlushed, true);
  assert.equal(inst.events.getSseClientCount(), 2);

  // Slow client exceeds maxBufferedBytes -> dropped before write
  slowRes.writableLength = 2048;
  await inst.events.emit({
    time: 1735601000,
    self_id: 10001,
    event_type: "bot_offline",
    data: { reason: "test-sse" },
  });

  assert.equal(slowRes.writableEnded, true);
  assert.equal(slowRes.chunks.length, 0);
  assert.equal(inst.events.getSseClientCount(), 1);
  assert.equal(healthyRes.chunks.length, 1);
  assert.match(healthyRes.chunks[0], /^event: bot_offline\ndata: \{.*"reason":"test-sse".*\}\n\n$/);

  // Wait for keepalive ping comment
  await waitFor(() => healthyRes.chunks.some((c) => c === ": ping\n\n"));
  assert.ok(healthyRes.chunks.some((c) => c === ": ping\n\n"));

  // Disconnect stops further pings and drops client count to 0
  healthyRes.end();
  assert.equal(inst.events.getSseClientCount(), 0);
  const countAfterClose = healthyRes.chunks.length;
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(healthyRes.chunks.length, countAfterClose);

  // Dispose cleans up any remaining SSE clients
  const res3 = createStreamingResponse();
  await sseRoute.handler(
    { method: "GET", path: "/event", rawUrl: "/api/plugins/bot-milky/event", params: {}, query: {}, headers: {}, authenticated: true },
    res3,
  );
  assert.equal(inst.events.getSseClientCount(), 1);
  await bundle.disposeAll();
  assert.equal(inst.events.getSseClientCount(), 0);
  assert.equal(res3.writableEnded, true);
});

test("Milky SSE wires into HostRouter ctx.router.sse() when available", async () => {
  const bundle = createMockPluginContext({
    manifest: { id: "bot-milky" },
    account: { uin: "10001", nick: "SseHostBot" },
  });
  let sseRouteEntry;
  bundle.ctx.router.sse = (path, handler, options) => {
    sseRouteEntry = { path, handler, options };
    return () => {
      sseRouteEntry = undefined;
    };
  };

  const inst = milky.attachMilkyPlugin(bundle.ctx, {
    ssePingIntervalMs: 25,
    sseMaxBufferedBytes: 512,
  });

  assert.ok(sseRouteEntry, "ctx.router.sse('/event') should be used when present");
  assert.equal(sseRouteEntry.path, "/event");
  assert.equal(sseRouteEntry.options?.auth, true);
  assert.equal(
    bundle.registeredRoutes.find((r) => r.method === "GET" && r.path === "/event"),
    undefined,
    "Should not register duplicate GET /event when ctx.router.sse is available",
  );

  const createHostSseConn = (id, authenticated = true) => {
    const closeHandlers = new Set();
    return {
      id,
      path: "/api/plugins/bot-milky/event",
      authenticated,
      closed: false,
      bufferedAmount: 0,
      events: [],
      comments: [],
      send(event, data) {
        this.events.push({ event, data });
        return true;
      },
      comment(text = "ping") {
        this.comments.push(text);
        return true;
      },
      close() {
        if (this.closed) return;
        this.closed = true;
        for (const h of closeHandlers) h();
      },
      onClose(h) {
        closeHandlers.add(h);
        return () => closeHandlers.delete(h);
      },
    };
  };

  const unauthConn = createHostSseConn("sse-u", false);
  await sseRouteEntry.handler(unauthConn);
  assert.equal(unauthConn.closed, true);
  assert.equal(inst.events.getSseClientCount(), 0);

  const okConn = createHostSseConn("sse-ok", true);
  await sseRouteEntry.handler(okConn);
  assert.equal(inst.events.getSseClientCount(), 1);

  await inst.events.emit({
    time: 1735602000,
    self_id: 10001,
    event_type: "group_name_change",
    data: { group_id: 30001, new_group_name: "Renamed", operator_id: 10002 },
  });
  assert.equal(okConn.events.length, 1);
  assert.equal(okConn.events[0].event, "group_name_change");
  assert.equal(okConn.events[0].data.data.new_group_name, "Renamed");

  await waitFor(() => okConn.comments.includes("ping"));
  assert.ok(okConn.comments.includes("ping"));

  okConn.bufferedAmount = 9999;
  await waitFor(() => okConn.closed && inst.events.getSseClientCount() === 0);
  assert.equal(okConn.closed, true);
  assert.equal(inst.events.getSseClientCount(), 0);

  await bundle.disposeAll();
  assert.equal(sseRouteEntry, undefined);
});

test("Milky WS transport hardening: optional ping/pong keepalive, pong timeout, readyState & bufferedAmount guard", async () => {
  const bundle = createMockPluginContext({
    manifest: { id: "bot-milky" },
    account: { uin: "10001", nick: "WsHardBot" },
  });
  const inst = milky.attachMilkyPlugin(bundle.ctx, {
    wsPingIntervalMs: 25,
    wsMaxBufferedBytes: 1024,
  });

  // 1. Minimal client without ping()/onPong() works safely
  const legacyWs = createMockWsConnection("ws-legacy");
  inst.events.addWsClient(legacyWs);

  // 2. Client with ping()/onPong() receives ping and stays alive when pong replies
  const makeHeartbeatWs = (id, autoPong) => {
    const base = createMockWsConnection(id);
    const pongHandlers = new Set();
    const closes = [];
    let pings = 0;
    return {
      ...base,
      readyState: 1,
      bufferedAmount: 0,
      closes,
      getPings: () => pings,
      ping() {
        pings += 1;
        if (autoPong) {
          for (const h of pongHandlers) h(new Uint8Array());
        }
      },
      onPong(h) {
        pongHandlers.add(h);
        return () => pongHandlers.delete(h);
      },
      close(code, reason) {
        closes.push({ code, reason });
        base.close(code, reason);
      },
    };
  };

  const aliveWs = makeHeartbeatWs("ws-alive", true);
  const deadWs = makeHeartbeatWs("ws-dead", false);
  const slowWs = makeHeartbeatWs("ws-slow", true);
  slowWs.bufferedAmount = 2048;
  const connectingWs = makeHeartbeatWs("ws-connecting", true);
  connectingWs.readyState = 0;
  const closedWs = makeHeartbeatWs("ws-closed", true);
  closedWs.readyState = 3;

  inst.events.addWsClient(aliveWs);
  inst.events.addWsClient(deadWs);
  inst.events.addWsClient(slowWs);
  inst.events.addWsClient(connectingWs);
  inst.events.addWsClient(closedWs);

  await inst.events.emit({
    time: 1735603000,
    self_id: 10001,
    event_type: "bot_offline",
    data: { reason: "ws-bp" },
  });

  assert.equal(legacyWs.sent.length, 1);
  assert.equal(aliveWs.sent.length, 1);
  assert.equal(slowWs.sent.length, 0);
  assert.equal(slowWs.closes[0]?.code, 1008);
  assert.equal(connectingWs.sent.length, 0);
  assert.equal(connectingWs.isClosed(), false);
  assert.equal(closedWs.sent.length, 0);

  // Wait for 2 ping cycles so deadWs times out on missing pong while aliveWs stays open
  await waitFor(() => aliveWs.getPings() >= 1 && deadWs.isClosed());
  assert.ok(aliveWs.getPings() >= 1);
  assert.equal(aliveWs.isClosed(), false);
  assert.equal(deadWs.isClosed(), true);
  assert.equal(deadWs.closes[0]?.code, 1001);
  assert.equal(deadWs.closes[0]?.reason, "Pong timeout");

  await bundle.disposeAll();
  const pingsAtDispose = aliveWs.getPings();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(aliveWs.getPings(), pingsAtDispose);
});

test("Milky v1.3.0 wave-4 actions: all 42 actions, -501/-400/-503 guards, happy paths, and nickname fallback", async () => {
  const wrapperNode = new MockWrapperNode();
  const bundle = createMockPluginContext({
    manifest: { id: "bot-milky", version: "0.10.1", engines: { y7nt: ">=0.10.0", qqnt: "9.9.33" } },
    wrapperNode,
    account: { uin: "10001", uid: "u_10001" }, // nick intentionally omitted
  });
  const inst = milky.attachMilkyPlugin(bundle.ctx);
  assert.equal(inst.actions.list().length, 42);

  // get_login_info nickname fallback ""
  const loginFallback = await inst.actions.execute("get_login_info");
  assert.deepEqual(loginFallback, { uin: 10001, nickname: "" });

  const newActionCases = [
    ["get_user_profile", { user_id: 20001 }],
    ["get_friend_requests", { limit: 10 }],
    ["set_group_member_special_title", { group_id: 30001, user_id: 20001, special_title: "MVP" }],
    ["get_group_announcements", { group_id: 30001 }],
    ["send_group_announcement", { group_id: 30001, content: "Notice!" }],
    ["rename_group_file_folder", { group_id: 30001, folder_id: "d1", new_folder_name: "Docs" }],
    ["delete_group_file_folder", { group_id: 30001, folder_id: "d1" }],
    ["move_group_file", { group_id: 30001, file_id: "f1", target_folder_id: "d2" }],
    ["get_forwarded_messages", { forward_id: "fwd-1" }],
    ["get_resource_temp_url", { resource_id: "res-1" }],
  ];

  // -501 when native methods are absent
  for (const [action, params] of newActionCases) {
    await assert.rejects(
      () => inst.actions.execute(action, params),
      (err) => err.retcode === -501 && err.statusCode === 501,
      `Expected -501 for missing native method on ${action}`,
    );
  }

  // -400 validation
  const invalidCases = [
    ["get_user_profile", {}],
    ["get_friend_requests", { limit: "bad" }],
    ["set_group_member_special_title", { group_id: 30001, user_id: 20001, special_title: 123 }],
    ["get_group_announcements", {}],
    ["send_group_announcement", { group_id: 30001, content: "" }],
    ["rename_group_file_folder", { group_id: 30001, folder_id: "d1" }],
    ["delete_group_file_folder", { group_id: 30001 }],
    ["move_group_file", { group_id: 30001, file_id: "f1" }],
    ["get_forwarded_messages", {}],
    ["get_resource_temp_url", {}],
  ];
  for (const [action, params] of invalidCases) {
    await assert.rejects(
      () => inst.actions.execute(action, params),
      (err) => err.retcode === -400 && err.statusCode === 400,
      `Expected -400 for invalid params on ${action}`,
    );
  }

  // -503 when logged out
  bundle.setAccount(undefined);
  for (const [action, params] of newActionCases) {
    await assert.rejects(
      () => inst.actions.execute(action, params),
      (err) => err.retcode === -503 && err.statusCode === 503,
      `Expected -503 when logged out on ${action}`,
    );
  }
  bundle.setAccount({ uin: "10001", uid: "u_10001", nick: "Wave4Bot" });

  // Wire mock native methods and verify happy paths
  const buddySvc = wrapperNode.getService("Buddy");
  const groupSvc = wrapperNode.getService("Group");
  const msgSvc = wrapperNode.getService("Msg");
  const richMedia = wrapperNode.getService("RichMedia");

  buddySvc.getUidByUin = (uin) => (uin === "20001" ? "u_20001" : undefined);
  buddySvc.getBuddyInfo = () => ({
    nick: "Alice",
    qid: "alice_id",
    age: 22,
    sex: 2,
    remark: "Bestie",
    longNick: "hello world",
    qqLevel: 48,
    country: "CN",
    city: "Shanghai",
    school: "SJTU",
  });
  buddySvc.getBuddyReqList = () => ({
    buddyReqs: [
      {
        reqTime: 1735600000,
        friendUin: 20009,
        friendUid: "u_20009",
        targetUin: 10001,
        state: "pending",
        extWords: "hi!",
        reqSubType: "group",
        doubt: false,
      },
    ],
  });
  const approvals = [];
  buddySvc.approvalFriendRequest = (req) => {
    approvals.push(req);
    return { ok: true };
  };

  let specialTitleCall;
  groupSvc.modifyMemberSpecialTitle = (gid, uid, title) => {
    specialTitleCall = { gid, uid, title };
  };
  groupSvc.getGroupBulletinList = () => ({
    feeds: [
      { feedsId: "ann-1", senderUin: 10001, publishTime: 1735600010, text: "Welcome", picUrl: "https://example.com/a.png" },
    ],
  });
  groupSvc.publishGroupBulletin = (_gid, info) => ({ feedsId: `ann-${info.content.length}` });

  const fileOps = [];
  richMedia.renameGroupFileFolder = (gid, fid, name) => fileOps.push(["rename", gid, fid, name]);
  richMedia.deleteGroupFileFolder = (gid, fid) => fileOps.push(["delete", gid, fid]);
  richMedia.moveGroupFile = (gid, fileId, src, dst) => fileOps.push(["move", gid, fileId, src, dst]);
  richMedia.getResourceTempUrl = (rid) => ({ url: `https://cdn.example.com/${rid}` });

  msgSvc.getMultiMsg = (fwdId) => ({
    msgList: [
      { chatType: 2, peerUin: 30001, msgSeq: 101, senderUin: 20001, msgTime: 1735600050, elements: [{ textElement: { content: `fwd:${fwdId}`, atType: 0 } }] },
    ],
  });

  const profile = await inst.actions.execute("get_user_profile", { user_id: 20001 });
  assert.equal(profile.nickname, "Alice");
  assert.equal(profile.qid, "alice_id");
  assert.equal(profile.bio, "hello world");
  assert.equal(profile.level, 48);

  const reqs = await inst.actions.execute("get_friend_requests", { limit: 10 });
  assert.equal(reqs.requests.length, 1);
  assert.equal(reqs.requests[0].initiator_uid, "u_20009");
  assert.equal(reqs.requests[0].state, "pending");

  await inst.actions.execute("accept_friend_request", { initiator_uid: "u_20009", is_filtered: true });
  await inst.actions.execute("reject_friend_request", { initiator_uid: "u_20009", reason: "nope" });
  assert.deepEqual(approvals, [
    { friendUid: "u_20009", accept: true, isFiltered: true },
    { friendUid: "u_20009", accept: false, reason: "nope" },
  ]);

  await inst.actions.execute("set_group_member_special_title", { group_id: 30001, user_id: 20001, special_title: "MVP" });
  assert.deepEqual(specialTitleCall, { gid: "30001", uid: "u_20001", title: "MVP" });

  const anns = await inst.actions.execute("get_group_announcements", { group_id: 30001 });
  assert.equal(anns.announcements[0].announcement_id, "ann-1");
  assert.equal(anns.announcements[0].image_url, "https://example.com/a.png");

  const sentAnn = await inst.actions.execute("send_group_announcement", { group_id: 30001, content: "Hello" });
  assert.equal(sentAnn.announcement_id, "ann-5");

  await inst.actions.execute("rename_group_file_folder", { group_id: 30001, folder_id: "d1", new_folder_name: "Docs" });
  await inst.actions.execute("delete_group_file_folder", { group_id: 30001, folder_id: "d1" });
  await inst.actions.execute("move_group_file", { group_id: 30001, file_id: "f1", target_folder_id: "d2" });
  assert.deepEqual(fileOps, [
    ["rename", "30001", "d1", "Docs"],
    ["delete", "30001", "d1"],
    ["move", "30001", "f1", "/", "d2"],
  ]);

  const fwd = await inst.actions.execute("get_forwarded_messages", { forward_id: "fwd-42" });
  assert.equal(fwd.messages.length, 1);
  assert.equal(fwd.messages[0].segments[0].data.text, "fwd:fwd-42");

  const tempUrl = await inst.actions.execute("get_resource_temp_url", { resource_id: "res-9" });
  assert.equal(tempUrl.url, "https://cdn.example.com/res-9");

  await bundle.disposeAll();
});

test("Milky v1.3.0 wave-4 event mappers: bot_offline, group_admin_change, group_mute, group_whole_mute, group_name_change + dedup", async () => {
  // Pure mapper checks
  const offStr = milky.ntqqEventToMilkyEvents("Session", "onKickedOffLine", ["logged in elsewhere"], 10001);
  assert.equal(offStr[0].event_type, "bot_offline");
  assert.equal(offStr[0].data.reason, "logged in elsewhere");

  const offObj = milky.ntqqEventToMilkyEvents("Msg", "onBotOffline", [{ tipsDesc: "kicked" }], 10001);
  assert.equal(offObj[0].event_type, "bot_offline");
  assert.equal(offObj[0].data.reason, "kicked");

  const adminUp = milky.ntqqEventToMilkyEvents(
    "Group",
    "onGroupAdminChange",
    [{ groupCode: 30001, memberUin: 20001, isSet: true, operatorUin: 10001 }],
    10001,
  );
  assert.deepEqual(adminUp[0].data, { group_id: 30001, user_id: 20001, is_set: true, operator_id: 10001 });

  const adminInvalid = milky.ntqqEventToMilkyEvents("Group", "onGroupAdminChange", [{ groupCode: 0, memberUin: 20001 }], 10001);
  assert.equal(adminInvalid.length, 0);

  const memberMute = milky.ntqqEventToMilkyEvents(
    "Group",
    "onMemberShutUp",
    [{ groupCode: 30001, memberUin: 20001, operatorUin: 10001, timeStamp: 600 }],
    10001,
  );
  assert.equal(memberMute[0].event_type, "group_mute");
  assert.deepEqual(memberMute[0].data, { group_id: 30001, user_id: 20001, operator_id: 10001, duration: 600 });

  const wholeMuteViaAll = milky.ntqqEventToMilkyEvents(
    "Group",
    "onGroupWholeMute",
    [{ groupCode: 30001, operatorUin: 10001, is_mute: true }],
    10001,
  );
  assert.equal(wholeMuteViaAll[0].event_type, "group_whole_mute");
  assert.deepEqual(wholeMuteViaAll[0].data, { group_id: 30001, operator_id: 10001, is_mute: true });

  const wholeMuteViaZeroUser = milky.ntqqEventToMilkyEvents(
    "Group",
    "onShutUp",
    [{ groupCode: 30001, user_id: 0, operatorUin: 10001, allShutUp: false }],
    10001,
  );
  assert.equal(wholeMuteViaZeroUser[0].event_type, "group_whole_mute");
  assert.equal(wholeMuteViaZeroUser[0].data.is_mute, false);

  const nameChange = milky.ntqqEventToMilkyEvents(
    "Group",
    "onGroupNameChange",
    [{ groupCode: 30001, groupName: "New Name", operatorUin: 10001 }],
    10001,
  );
  assert.equal(nameChange[0].event_type, "group_name_change");
  assert.deepEqual(nameChange[0].data, { group_id: 30001, new_group_name: "New Name", operator_id: 10001 });

  // Unrelated onGroupDetailInfoChange without explicit newGroupName must NOT emit group_name_change
  const unrelatedDetail = milky.ntqqEventToMilkyEvents(
    "Group",
    "onGroupDetailInfoChange",
    [{ groupCode: 30001, groupName: "Old Name", memberCount: 55 }],
    10001,
  );
  assert.equal(unrelatedDetail.length, 0);

  // Dispatcher integration + dedup across services
  const bundle = createMockPluginContext({
    manifest: { id: "bot-milky" },
    account: { uin: "10001", nick: "EvBot" },
  });
  const inst = milky.attachMilkyPlugin(bundle.ctx);
  const ws = createMockWsConnection("ws-new-events");
  inst.events.addWsClient(ws);

  bundle.ctx.native.hub.dispatch("Session", "onKickedOffLine", [{ reason: "dup-kick" }]);
  bundle.ctx.native.hub.dispatch("Msg", "onKickedOffLine", [{ reason: "dup-kick" }]);
  bundle.ctx.native.hub.dispatch("Group", "onGroupAdminChange", [{ groupCode: 30001, memberUin: 20001, isSet: false, operatorUin: 10001 }]);
  bundle.ctx.native.hub.dispatch("Group", "onMemberShutUp", [{ groupCode: 30001, memberUin: 20002, operatorUin: 10001, timeStamp: 120 }]);
  bundle.ctx.native.hub.dispatch("Group", "onGroupWholeMute", [{ groupCode: 30001, operatorUin: 10001, is_mute: true }]);
  bundle.ctx.native.hub.dispatch("Group", "onGroupNameChange", [{ groupCode: 30001, newGroupName: "Updated", operatorUin: 10001 }]);

  await waitFor(() => ws.sent.length >= 5);
  assert.deepEqual(
    ws.sent.map((e) => e.event_type),
    ["bot_offline", "group_admin_change", "group_mute", "group_whole_mute", "group_name_change"],
  );

  await bundle.disposeAll();
});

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
  await new Promise((r) => setTimeout(r, 80));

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
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ws.sent.filter((e) => e.event_type === "group_nudge").length, 1);

  await bundle.disposeAll();
});

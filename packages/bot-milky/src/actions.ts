/**
 * Milky v1.3.0 action registry covering all 5 protocol categories:
 * `system`, `message`, `friend`, `group`, `file`.
 *
 * Wired cleanly against `PluginContext.native` (`NativeKernelApi`) with typed
 * `MilkyError` responses for unavailable native services or invalid parameters.
 *
 * Clean-room MIT implementation.
 */

import type { KernelServiceProxy, PluginContext } from "@y7nt/sdk";
import {
  messageSceneToChatType,
  milkySegmentsToNtqqElements,
  ntqqFriendToMilky,
  ntqqGroupMemberToMilky,
  ntqqGroupToMilky,
  ntqqMessageToMilkyMessage,
  type NtqqRawMessage,
} from "./mapper";
import {
  MILKY_PROTOCOL_VERSION,
  MilkyError,
  type MilkyApiCategory,
  type MilkyGroupFileEntity,
  type MilkyGroupFolderEntity,
  type MilkyImplInfo,
  type MilkyMessageScene,
  type MilkyMessageSegment,
  type MilkyPluginConfig,
} from "./types";

export type MilkyActionHandler = (
  params: Record<string, unknown>,
  ctx: PluginContext<MilkyPluginConfig>,
) => Promise<unknown> | unknown;

export interface MilkyActionDefinition {
  name: string;
  category: MilkyApiCategory;
  description: string;
  handler: MilkyActionHandler;
}

export interface MilkyActionRegistry {
  execute(action: string, params?: Record<string, unknown>): Promise<unknown>;
  has(action: string): boolean;
  list(): Array<{ name: string; category: MilkyApiCategory; description: string }>;
}

function requireLoggedIn(ctx: PluginContext<MilkyPluginConfig>) {
  const account = ctx.native.currentAccount;
  if (!account || !ctx.native.isLoggedIn()) {
    throw new MilkyError("Account is not logged in", -503, 503);
  }
  return account;
}

function requireService(
  ctx: PluginContext<MilkyPluginConfig>,
  serviceName: string,
): KernelServiceProxy {
  const svc = ctx.native.getService(serviceName);
  if (!svc) {
    throw new MilkyError(
      `Native kernel service "${serviceName}" is unavailable`,
      -501,
      501,
    );
  }
  return svc;
}

async function callNativeMethod<T = unknown>(
  svc: KernelServiceProxy,
  method: string,
  args: readonly unknown[] = [],
): Promise<T> {
  const fn = svc.raw[method];
  if (typeof fn !== "function") {
    throw new MilkyError(
      `Native method "${svc.name}.${method}" is unavailable`,
      -501,
      501,
    );
  }
  return (await svc.call<T | Promise<T>>(method, args, { origin: "bot" })) as T;
}

function requireNumber(params: Record<string, unknown>, key: string): number {
  const val = params[key];
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim() !== "") {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  throw new MilkyError(`Missing or invalid numeric parameter "${key}"`, -400, 400);
}

function requireString(params: Record<string, unknown>, key: string): string {
  const val = params[key];
  if (typeof val === "string" && val.length > 0) return val;
  throw new MilkyError(`Missing or invalid string parameter "${key}"`, -400, 400);
}

function requireSegments(params: Record<string, unknown>): MilkyMessageSegment[] {
  const segs = params.message;
  if (!Array.isArray(segs) || segs.length === 0) {
    throw new MilkyError(
      'Parameter "message" must be a non-empty array of Milky segments',
      -400,
      400,
    );
  }
  return segs as MilkyMessageSegment[];
}

function parseSafeUin(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function hasWrappedListKey(
  raw: unknown,
  candidateKeys: readonly string[],
): boolean {
  if (Array.isArray(raw)) {
    return true;
  }
  if (!raw || typeof raw !== "object") {
    return false;
  }
  const rec = raw as Record<string, unknown>;
  return candidateKeys.some((key) => Array.isArray(rec[key]));
}

function isArgc3MismatchError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return false;
  }
  const rec = err as {
    kind?: unknown;
    expectedArgc?: unknown;
    rawMessage?: unknown;
    message?: unknown;
  };
  if (rec.kind === "argc-mismatch" && rec.expectedArgc === 3) {
    return true;
  }
  if (rec.expectedArgc === 3) {
    return true;
  }
  const text =
    typeof rec.rawMessage === "string"
      ? rec.rawMessage
      : typeof rec.message === "string"
        ? rec.message
        : "";
  return /3\s+arguments?|argc\s*==\s*3/i.test(text);
}

function extractWrappedList(
  raw: unknown,
  candidateKeys: readonly string[],
  nestedArrayKey?: string,
): unknown[] {
  const flattenIfNested = (items: unknown[]): unknown[] => {
    if (!nestedArrayKey) {
      return items;
    }
    const out: unknown[] = [];
    for (const item of items) {
      if (
        item &&
        typeof item === "object" &&
        Array.isArray((item as Record<string, unknown>)[nestedArrayKey]) &&
        !("uin" in item) &&
        !("user_id" in item)
      ) {
        out.push(...((item as Record<string, unknown>)[nestedArrayKey] as unknown[]));
      } else {
        out.push(item);
      }
    }
    return out;
  };

  if (Array.isArray(raw)) {
    return flattenIfNested(raw);
  }
  if (!raw || typeof raw !== "object") {
    return [];
  }
  const rec = raw as Record<string, unknown>;
  for (const key of candidateKeys) {
    const val = rec[key];
    if (Array.isArray(val)) {
      return flattenIfNested(val);
    }
  }
  return [];
}

function getProtocolPlatform(): MilkyImplInfo["qq_protocol_type"] {
  switch (process.platform) {
    case "win32":
      return "windows";
    case "darwin":
      return "macos";
    default:
      return "linux";
  }
}

function buildActionDefinitions(): MilkyActionDefinition[] {
  const sendMessage = async (
    scene: MilkyMessageScene,
    peerId: number,
    segments: MilkyMessageSegment[],
    ctx: PluginContext<MilkyPluginConfig>,
  ) => {
    requireLoggedIn(ctx);
    const msgSvc = requireService(ctx, "Msg");
    const peer = {
      chatType: messageSceneToChatType(scene),
      peerUid: String(peerId),
      guildId: "",
    };
    const elements = milkySegmentsToNtqqElements(segments);
    const res = await callNativeMethod<Record<string, unknown>>(
      msgSvc,
      "sendMsg",
      ["0", peer, elements, new Map()],
    );
    return {
      message_seq: Number(res?.msgSeq ?? res?.message_seq ?? 0),
      time: Number(res?.msgTime ?? res?.time ?? Math.floor(Date.now() / 1000)),
    };
  };

  const recallMessage = async (
    scene: MilkyMessageScene,
    peerId: number,
    messageSeq: number,
    ctx: PluginContext<MilkyPluginConfig>,
  ) => {
    requireLoggedIn(ctx);
    const msgSvc = requireService(ctx, "Msg");
    const peer = {
      chatType: messageSceneToChatType(scene),
      peerUid: String(peerId),
      guildId: "",
    };
    await callNativeMethod(msgSvc, "recallMsg", [peer, [String(messageSeq)]]);
    return {};
  };

  return [
    // -----------------------------------------------------------------------
    // Category: system
    // -----------------------------------------------------------------------
    {
      name: "get_login_info",
      category: "system",
      description: "Returns the currently logged-in QQ account UIN and nickname.",
      handler: (_params, ctx) => {
        const account = requireLoggedIn(ctx);
        const uin = parseSafeUin(account.uin);
        return {
          uin,
          nickname: account.nick ?? "",
        };
      },
    },
    {
      name: "get_impl_info",
      category: "system",
      description: "Returns Milky v1.3.0 implementation metadata.",
      handler: (_params, ctx): MilkyImplInfo => {
        const cfg = ctx.config.get();
        return {
          impl_name: cfg.implName ?? "@y7nt/bot-milky",
          impl_version: cfg.implVersion ?? ctx.manifest.version,
          qq_protocol_version: ctx.manifest.engines.qqnt ?? "9.9.x",
          qq_protocol_type: getProtocolPlatform(),
          milky_version: MILKY_PROTOCOL_VERSION,
        };
      },
    },

    // -----------------------------------------------------------------------
    // Category: friend
    // -----------------------------------------------------------------------
    {
      name: "get_friend_list",
      category: "friend",
      description: "Lists friends from BuddyService.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const buddySvc = requireService(ctx, "Buddy");
        const noCache = Boolean(params.no_cache);
        const buddyListKeys = [
          "buddyList",
          "buddyV2List",
          "friends",
          "data",
          "list",
        ] as const;
        const hasV1 = typeof buddySvc.raw.getBuddyList === "function";
        const hasV2 = typeof buddySvc.raw.getBuddyListV2 === "function";

        let raw: unknown;
        if (hasV1) {
          raw = await callNativeMethod<unknown>(buddySvc, "getBuddyList", [
            noCache,
          ]);
          if (!hasWrappedListKey(raw, buddyListKeys) && hasV2) {
            raw = await callNativeMethod<unknown>(buddySvc, "getBuddyListV2", [
              noCache,
              0,
              "",
            ]);
          }
        } else if (hasV2) {
          try {
            raw = await callNativeMethod<unknown>(buddySvc, "getBuddyListV2", [
              noCache,
            ]);
          } catch (err) {
            if (isArgc3MismatchError(err)) {
              raw = await callNativeMethod<unknown>(
                buddySvc,
                "getBuddyListV2",
                [noCache, 0, ""],
              );
            } else {
              throw err;
            }
          }
        } else {
          raw = await callNativeMethod<unknown>(buddySvc, "getBuddyList", [
            noCache,
          ]);
        }

        const list = extractWrappedList(raw, buddyListKeys, "buddyList");
        return {
          friends: list.map((item) =>
            ntqqFriendToMilky((item ?? {}) as Record<string, unknown>),
          ),
        };
      },
    },
    {
      name: "get_friend_info",
      category: "friend",
      description: "Gets profile information for a single friend.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const userId = requireNumber(params, "user_id");
        const buddySvc = requireService(ctx, "Buddy");
        const raw = await callNativeMethod<Record<string, unknown> | undefined>(
          buddySvc,
          "getBuddyInfo",
          [userId, Boolean(params.no_cache)],
        );
        if (!raw) {
          throw new MilkyError(`Friend ${userId} not found`, -404, 404);
        }
        return { friend: ntqqFriendToMilky(raw) };
      },
    },
    {
      name: "send_friend_nudge",
      category: "friend",
      description: "Sends a nudge (poke) to a friend.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const userId = requireNumber(params, "user_id");
        const msgSvc = requireService(ctx, "Msg");
        await callNativeMethod(msgSvc, "sendFriendNudge", [userId, Boolean(params.is_self)]);
        return {};
      },
    },
    {
      name: "accept_friend_request",
      category: "friend",
      description: "Accepts an incoming friend request.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const initiatorUid = requireString(params, "initiator_uid");
        const buddySvc = requireService(ctx, "Buddy");
        await callNativeMethod(buddySvc, "approvalFriendRequest", [
          { friendUid: initiatorUid, accept: true },
        ]);
        return {};
      },
    },
    {
      name: "reject_friend_request",
      category: "friend",
      description: "Rejects an incoming friend request.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const initiatorUid = requireString(params, "initiator_uid");
        const buddySvc = requireService(ctx, "Buddy");
        await callNativeMethod(buddySvc, "approvalFriendRequest", [
          {
            friendUid: initiatorUid,
            accept: false,
            reason: typeof params.reason === "string" ? params.reason : "",
          },
        ]);
        return {};
      },
    },

    // -----------------------------------------------------------------------
    // Category: group
    // -----------------------------------------------------------------------
    {
      name: "get_group_list",
      category: "group",
      description: "Lists joined groups from GroupService.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupSvc = requireService(ctx, "Group");
        const raw = await callNativeMethod<unknown>(groupSvc, "getGroupList", [
          Boolean(params.no_cache),
        ]);
        const list = extractWrappedList(raw, [
          "groupList",
          "groups",
          "data",
          "list",
        ]);
        return {
          groups: list.map((item) =>
            ntqqGroupToMilky((item ?? {}) as Record<string, unknown>),
          ),
        };
      },
    },
    {
      name: "get_group_info",
      category: "group",
      description: "Gets metadata for a single group.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupId = requireNumber(params, "group_id");
        const groupSvc = requireService(ctx, "Group");
        const raw = await callNativeMethod<Record<string, unknown> | undefined>(
          groupSvc,
          "getGroupInfo",
          [String(groupId), Boolean(params.no_cache)],
        );
        if (!raw) {
          throw new MilkyError(`Group ${groupId} not found`, -404, 404);
        }
        return { group: ntqqGroupToMilky(raw) };
      },
    },
    {
      name: "get_group_member_list",
      category: "group",
      description: "Lists members in a group.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupId = requireNumber(params, "group_id");
        const groupSvc = requireService(ctx, "Group");
        const raw = await callNativeMethod<unknown>(
          groupSvc,
          "getMemberList",
          [String(groupId), Boolean(params.no_cache)],
        );
        const list = Array.isArray(raw) ? raw : [];
        return {
          members: list.map((item) =>
            ntqqGroupMemberToMilky((item ?? {}) as Record<string, unknown>),
          ),
        };
      },
    },
    {
      name: "get_group_member_info",
      category: "group",
      description: "Gets metadata for a single group member.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupId = requireNumber(params, "group_id");
        const userId = requireNumber(params, "user_id");
        const groupSvc = requireService(ctx, "Group");
        const raw = await callNativeMethod<Record<string, unknown> | undefined>(
          groupSvc,
          "getMemberInfo",
          [String(groupId), String(userId)],
        );
        if (!raw) {
          throw new MilkyError(
            `Member ${userId} not found in group ${groupId}`,
            -404,
            404,
          );
        }
        return { member: ntqqGroupMemberToMilky(raw) };
      },
    },
    {
      name: "set_group_name",
      category: "group",
      description: "Updates a group's display name.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupId = requireNumber(params, "group_id");
        const newGroupName = requireString(params, "new_group_name");
        const groupSvc = requireService(ctx, "Group");
        await callNativeMethod(groupSvc, "modifyGroupName", [
          String(groupId),
          newGroupName,
        ]);
        return {};
      },
    },
    {
      name: "set_group_member_card",
      category: "group",
      description: "Updates a group member's nickname card.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupId = requireNumber(params, "group_id");
        const userId = requireNumber(params, "user_id");
        const card = typeof params.card === "string" ? params.card : "";
        const groupSvc = requireService(ctx, "Group");
        await callNativeMethod(groupSvc, "modifyMemberCardName", [
          String(groupId),
          String(userId),
          card,
        ]);
        return {};
      },
    },
    {
      name: "set_group_member_mute",
      category: "group",
      description: "Mutes or unmutes a group member for `duration` seconds.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupId = requireNumber(params, "group_id");
        const userId = requireNumber(params, "user_id");
        const duration = requireNumber(params, "duration");
        const groupSvc = requireService(ctx, "Group");
        await callNativeMethod(groupSvc, "setMemberShutUp", [
          String(groupId),
          [{ uid: String(userId), timeStamp: duration }],
        ]);
        return {};
      },
    },
    {
      name: "quit_group",
      category: "group",
      description: "Leaves the specified group.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupId = requireNumber(params, "group_id");
        const groupSvc = requireService(ctx, "Group");
        await callNativeMethod(groupSvc, "quitGroup", [String(groupId)]);
        return {};
      },
    },
    {
      name: "send_group_nudge",
      category: "group",
      description: "Sends a nudge (poke) inside a group.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupId = requireNumber(params, "group_id");
        const userId = requireNumber(params, "user_id");
        const groupSvc = requireService(ctx, "Group");
        await callNativeMethod(groupSvc, "sendGroupNudge", [
          String(groupId),
          userId,
        ]);
        return {};
      },
    },

    // -----------------------------------------------------------------------
    // Category: message
    // -----------------------------------------------------------------------
    {
      name: "send_private_message",
      category: "message",
      description: "Sends a private message composed of Milky v1.3.0 segments.",
      handler: async (params, ctx) => {
        const userId = requireNumber(params, "user_id");
        const segments = requireSegments(params);
        return sendMessage("friend", userId, segments, ctx);
      },
    },
    {
      name: "send_group_message",
      category: "message",
      description: "Sends a group message composed of Milky v1.3.0 segments.",
      handler: async (params, ctx) => {
        const groupId = requireNumber(params, "group_id");
        const segments = requireSegments(params);
        return sendMessage("group", groupId, segments, ctx);
      },
    },
    {
      name: "get_message",
      category: "message",
      description: "Fetches a message by scene, peer ID, and sequence number.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const scene = requireString(params, "message_scene") as MilkyMessageScene;
        const peerId = requireNumber(params, "peer_id");
        const messageSeq = requireNumber(params, "message_seq");
        const msgSvc = requireService(ctx, "Msg");
        const peer = {
          chatType: messageSceneToChatType(scene),
          peerUid: String(peerId),
          guildId: "",
        };
        const raw = await callNativeMethod<NtqqRawMessage | undefined>(
          msgSvc,
          "getMsgsBySeq",
          [peer, [String(messageSeq)]],
        );
        if (!raw) {
          throw new MilkyError(`Message ${messageSeq} not found`, -404, 404);
        }
        return { message: ntqqMessageToMilkyMessage(raw) };
      },
    },
    {
      name: "recall_private_message",
      category: "message",
      description: "Recalls a sent private message.",
      handler: async (params, ctx) => {
        const userId = requireNumber(params, "user_id");
        const messageSeq = requireNumber(params, "message_seq");
        return recallMessage("friend", userId, messageSeq, ctx);
      },
    },
    {
      name: "recall_group_message",
      category: "message",
      description: "Recalls a group message.",
      handler: async (params, ctx) => {
        const groupId = requireNumber(params, "group_id");
        const messageSeq = requireNumber(params, "message_seq");
        return recallMessage("group", groupId, messageSeq, ctx);
      },
    },

    // -----------------------------------------------------------------------
    // Category: file
    // -----------------------------------------------------------------------
    {
      name: "upload_group_file",
      category: "file",
      description: "Uploads a file to a group folder (zero-copy Buffer supported).",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupId = requireNumber(params, "group_id");
        const fileName = requireString(params, "file_name");
        const parentFolderId =
          typeof params.parent_folder_id === "string"
            ? params.parent_folder_id
            : "/";
        const fileUri = typeof params.file_uri === "string" ? params.file_uri : undefined;
        const fileBuffer =
          params.file_buffer instanceof Uint8Array ? params.file_buffer : undefined;
        if (!fileUri && !fileBuffer) {
          throw new MilkyError(
            'Either "file_uri" or "file_buffer" must be provided',
            -400,
            400,
          );
        }
        const richMedia = requireService(ctx, "RichMedia");
        const res = await callNativeMethod<Record<string, unknown>>(
          richMedia,
          "uploadGroupFile",
          [
            String(groupId),
            {
              fileName,
              parentFolderId,
              ...(fileUri ? { filePath: fileUri } : {}),
              ...(fileBuffer ? { buffer: fileBuffer } : {}), // zero-copy ref
            },
          ],
        );
        return { file_id: String(res?.fileId ?? res?.file_id ?? "") };
      },
    },
    {
      name: "get_group_files",
      category: "file",
      description: "Lists files and folders inside a group file directory.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupId = requireNumber(params, "group_id");
        const parentFolderId =
          typeof params.parent_folder_id === "string"
            ? params.parent_folder_id
            : "/";
        const richMedia = requireService(ctx, "RichMedia");
        const raw = await callNativeMethod<Record<string, unknown> | undefined>(
          richMedia,
          "getGroupFileList",
          [String(groupId), parentFolderId],
        );
        const files = Array.isArray(raw?.files)
          ? (raw.files as MilkyGroupFileEntity[])
          : [];
        const folders = Array.isArray(raw?.folders)
          ? (raw.folders as MilkyGroupFolderEntity[])
          : [];
        return { files, folders };
      },
    },
    {
      name: "get_group_file_download_url",
      category: "file",
      description: "Returns a temporary download URL for a group file.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupId = requireNumber(params, "group_id");
        const fileId = requireString(params, "file_id");
        const richMedia = requireService(ctx, "RichMedia");
        const res = await callNativeMethod<Record<string, unknown>>(
          richMedia,
          "getGroupFileDownloadUrl",
          [String(groupId), fileId],
        );
        return { download_url: String(res?.url ?? res?.download_url ?? "") };
      },
    },
    {
      name: "delete_group_file",
      category: "file",
      description: "Deletes a file from a group.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupId = requireNumber(params, "group_id");
        const fileId = requireString(params, "file_id");
        const richMedia = requireService(ctx, "RichMedia");
        await callNativeMethod(richMedia, "deleteGroupFile", [
          String(groupId),
          fileId,
        ]);
        return {};
      },
    },
    {
      name: "create_group_file_folder",
      category: "file",
      description: "Creates a new folder in group files.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupId = requireNumber(params, "group_id");
        const folderName = requireString(params, "folder_name");
        const richMedia = requireService(ctx, "RichMedia");
        const res = await callNativeMethod<Record<string, unknown>>(
          richMedia,
          "createGroupFileFolder",
          [String(groupId), folderName],
        );
        return { folder_id: String(res?.folderId ?? res?.folder_id ?? "") };
      },
    },
  ];
}

/**
 * Builds the Milky v1.3.0 action registry bound to a Y7NT `PluginContext`.
 */
export function createMilkyActionRegistry(
  ctx: PluginContext<MilkyPluginConfig>,
): MilkyActionRegistry {
  const actions = new Map<string, MilkyActionDefinition>();
  for (const def of buildActionDefinitions()) {
    actions.set(def.name, def);
  }

  return {
    async execute(action, params = {}) {
      const def = actions.get(action);
      if (!def) {
        throw new MilkyError(`Unknown Milky action "${action}"`, -404, 404);
      }
      return def.handler(params, ctx);
    },
    has(action) {
      return actions.has(action);
    },
    list() {
      return [...actions.values()].map(({ name, category, description }) => ({
        name,
        category,
        description,
      }));
    },
  };
}

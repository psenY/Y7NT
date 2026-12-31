/**
 * Milky v1.3.0 action registry covering all 5 protocol categories:
 * `system`, `message`, `friend`, `group`, `file`.
 *
 * Wired cleanly against `PluginContext.native` (`NativeKernelApi`) with typed
 * `MilkyError` responses for unavailable native services or invalid parameters.
 *
 * Clean-room MIT implementation.
 */

import { fileURLToPath } from "node:url";
import type { KernelServiceProxy, PluginContext } from "@y7nt/sdk";
import {
  messageSceneToChatType,
  milkySegmentsToNtqqElements,
  ntqqFriendToMilky,
  ntqqFriendRequestToMilky,
  ntqqGroupAnnouncementToMilky,
  ntqqGroupFileToMilky,
  ntqqGroupFolderToMilky,
  ntqqGroupMemberToMilky,
  ntqqGroupToMilky,
  ntqqMessageToMilkyMessage,
  ntqqUserProfileToMilky,
  parseMessageScene,
  type NtqqRawMessage,
} from "./mapper";
import {
  MILKY_PROTOCOL_VERSION,
  MilkyError,
  type MilkyApiCategory,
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

const MAX_BASE64_UPLOAD_BYTES = 64 * 1024 * 1024; // 64 MiB

function resolveSafeUploadSource(
  fileUri: string | undefined,
  fileBuffer: Uint8Array | undefined,
): { filePath?: string; buffer?: Uint8Array } {
  if (fileBuffer) {
    return { buffer: fileBuffer };
  }
  if (!fileUri) {
    throw new MilkyError(
      'Either "file_uri" or "file_buffer" must be provided',
      -400,
      400,
    );
  }
  if (fileUri.includes("\0")) {
    throw new MilkyError('Invalid "file_uri": contains NUL byte', -400, 400);
  }
  if (fileUri.startsWith("base64://")) {
    const b64 = fileUri.slice("base64://".length);
    const estBytes = Math.floor((b64.length * 3) / 4);
    if (estBytes > MAX_BASE64_UPLOAD_BYTES) {
      throw new MilkyError("Base64 upload exceeds 64 MiB limit", -400, 400);
    }
    return { buffer: Buffer.from(b64, "base64") };
  }
  if (fileUri.startsWith("file://")) {
    let localPath: string;
    try {
      localPath = fileURLToPath(fileUri);
    } catch {
      throw new MilkyError(`Invalid file:// URI "${fileUri}"`, -400, 400);
    }
    if (localPath.includes("\0") || localPath.split(/[\\/]+/).some((s) => s === "..")) {
      throw new MilkyError("Invalid file:// URI path traversal rejected", -400, 400);
    }
    return { filePath: localPath };
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(fileUri)) {
    throw new MilkyError(
      `Unsupported upload URI scheme in "${fileUri}"; use file://, base64://, or file_buffer`,
      -400,
      400,
    );
  }
  if (fileUri.split(/[\\/]+/).some((s) => s === "..")) {
    throw new MilkyError('Invalid "file_uri": path traversal rejected', -400, 400);
  }
  return { filePath: fileUri };
}

function requireMessageScene(params: Record<string, unknown>, key = "message_scene"): MilkyMessageScene {
  const raw = requireString(params, key);
  const scene = parseMessageScene(raw);
  if (!scene) {
    throw new MilkyError(
      `Invalid "${key}" value "${raw}"; expected "friend", "group", or "temp"`,
      -400,
      400,
    );
  }
  return scene;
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
  if (raw instanceof Map) {
    return flattenIfNested([...raw.values()]);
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
    if (val instanceof Map) {
      return flattenIfNested([...val.values()]);
    }
    if (val && typeof val === "object" && key === "result") {
      const inner = (val as Record<string, unknown>).infos;
      if (inner instanceof Map) return flattenIfNested([...inner.values()]);
      if (Array.isArray(inner)) return flattenIfNested(inner);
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
  const uidCache = new Map<string, string>();

  const resolvePeerUid = async (
    scene: MilkyMessageScene,
    peerId: number,
    ctx: PluginContext<MilkyPluginConfig>,
  ): Promise<string> => {
    const fallback = String(peerId);
    if (scene === "group") return fallback;
    const cached = uidCache.get(fallback);
    if (cached) return cached;

    try {
      const buddySvc = ctx.native.getService("Buddy");
      if (buddySvc) {
        if (typeof buddySvc.raw.getUidByUin === "function") {
          const res = await buddySvc.call<unknown>("getUidByUin", [fallback], { origin: "bot" });
          if (typeof res === "string" && res.length > 0) {
            uidCache.set(fallback, res);
            return res;
          }
          if (res && typeof res === "object") {
            const mapped = (res as Record<string, unknown>)[fallback] ?? (res as Record<string, unknown>).uid;
            if (typeof mapped === "string" && mapped.length > 0) {
              uidCache.set(fallback, mapped);
              return mapped;
            }
          }
        }
        const getter = typeof buddySvc.raw.getBuddyInfo === "function" ? "getBuddyInfo" : undefined;
        if (getter) {
          const info = await buddySvc.call<Record<string, unknown> | undefined>(getter, [peerId, false], {
            origin: "bot",
          });
          if (info && typeof info.uid === "string" && info.uid.length > 0) {
            uidCache.set(fallback, info.uid);
            return info.uid;
          }
        }
      }
    } catch {
      // Fail soft to numeric string when service doesn't support uid resolution.
    }
    return fallback;
  };

  const enrichMentionUids = async (
    segments: MilkyMessageSegment[],
    ctx: PluginContext<MilkyPluginConfig>,
  ): Promise<MilkyMessageSegment[]> => {
    const out: MilkyMessageSegment[] = [];
    for (const seg of segments) {
      if (seg.type === "mention" && !seg.data.at_nt_uid && seg.data.user_id > 0) {
        const resolved = await resolvePeerUid("friend", seg.data.user_id, ctx);
        if (resolved && resolved !== String(seg.data.user_id)) {
          out.push({
            type: "mention",
            data: { ...seg.data, at_nt_uid: resolved },
          });
          continue;
        }
      }
      out.push(seg);
    }
    return out;
  };

  const sendMessage = async (
    scene: MilkyMessageScene,
    peerId: number,
    segments: MilkyMessageSegment[],
    ctx: PluginContext<MilkyPluginConfig>,
  ) => {
    requireLoggedIn(ctx);
    const msgSvc = requireService(ctx, "Msg");
    const peerUid = await resolvePeerUid(scene, peerId, ctx);
    const peer = {
      chatType: messageSceneToChatType(scene),
      peerUid,
      guildId: "",
    };
    const enrichedSegments = await enrichMentionUids(segments, ctx);
    const elements = milkySegmentsToNtqqElements(enrichedSegments);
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
    const peerUid = await resolvePeerUid(scene, peerId, ctx);
    const peer = {
      chatType: messageSceneToChatType(scene),
      peerUid,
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
          nickname: typeof account.nick === "string" ? account.nick : "",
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
        const callBuddyV2 = async (prefer3Args = false): Promise<unknown> => {
          if (prefer3Args) {
            try {
              return await callNativeMethod<unknown>(buddySvc, "getBuddyListV2", [
                noCache,
                0,
                "",
              ]);
            } catch (err) {
              const text = err instanceof Error ? err.message : String(err);
              if (/1\s+argument|argc\s*==\s*1/i.test(text)) {
                return callNativeMethod<unknown>(buddySvc, "getBuddyListV2", [
                  noCache,
                ]);
              }
              throw err;
            }
          }
          try {
            return await callNativeMethod<unknown>(buddySvc, "getBuddyListV2", [
              noCache,
            ]);
          } catch (err) {
            if (isArgc3MismatchError(err)) {
              return callNativeMethod<unknown>(buddySvc, "getBuddyListV2", [
                noCache,
                0,
                "",
              ]);
            }
            throw err;
          }
        };
        if (hasV1) {
          raw = await callNativeMethod<unknown>(buddySvc, "getBuddyList", [
            noCache,
          ]);
          if (!hasWrappedListKey(raw, buddyListKeys) && hasV2) {
            raw = await callBuddyV2(true);
          }
        } else if (hasV2) {
          raw = await callBuddyV2(false);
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
      name: "get_user_profile",
      category: "friend",
      description: "Gets extended user profile details.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const userId = requireNumber(params, "user_id");
        const uid = await resolvePeerUid("friend", userId, ctx);
        const profileSvc = ctx.native.getService("Profile");
        let raw: Record<string, unknown> | undefined;
        let called = false;
        if (profileSvc && typeof profileSvc.raw.getUserDetailInfo === "function") {
          called = true;
          raw = await callNativeMethod<Record<string, unknown> | undefined>(
            profileSvc,
            "getUserDetailInfo",
            [uid],
          );
        } else if (profileSvc && typeof profileSvc.raw.getProfileSimpleInfo === "function") {
          called = true;
          raw = await callNativeMethod<Record<string, unknown> | undefined>(
            profileSvc,
            "getProfileSimpleInfo",
            [uid],
          );
        } else {
          const buddySvc = ctx.native.getService("Buddy");
          if (buddySvc && typeof buddySvc.raw.getBuddyInfo === "function") {
            called = true;
            raw = await callNativeMethod<Record<string, unknown> | undefined>(
              buddySvc,
              "getBuddyInfo",
              [userId, false],
            );
          }
        }
        if (!called) {
          throw new MilkyError(
            'Native method "Profile.getUserDetailInfo" is unavailable',
            -501,
            501,
          );
        }
        if (!raw) {
          throw new MilkyError(`User ${userId} profile not found`, -404, 404);
        }
        return ntqqUserProfileToMilky(raw);
      },
    },
    {
      name: "get_friend_requests",
      category: "friend",
      description: "Lists incoming friend requests.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const limit =
          params.limit !== undefined
            ? Math.max(1, Math.min(100, requireNumber(params, "limit")))
            : 20;
        const isFiltered = Boolean(params.is_filtered);
        const buddySvc = requireService(ctx, "Buddy");
        const method =
          typeof buddySvc.raw.getBuddyReqList === "function"
            ? "getBuddyReqList"
            : typeof buddySvc.raw.getBuddyRequests === "function"
              ? "getBuddyRequests"
              : "getBuddyReqList";
        const raw = await callNativeMethod<unknown>(buddySvc, method, [
          limit,
          isFiltered,
        ]);
        const list = extractWrappedList(raw, [
          "buddyReqs",
          "requests",
          "list",
          "data",
        ]);
        return {
          requests: list.map((item) =>
            ntqqFriendRequestToMilky((item ?? {}) as Record<string, unknown>),
          ),
        };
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
          {
            friendUid: initiatorUid,
            accept: true,
            ...(params.is_filtered !== undefined
              ? { isFiltered: Boolean(params.is_filtered) }
              : {}),
          },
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

    {
      name: "delete_friend",
      category: "friend",
      description: "Deletes a friend by user_id.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const userId = requireNumber(params, "user_id");
        const uid = await resolvePeerUid("friend", userId, ctx);
        const buddySvc = requireService(ctx, "Buddy");
        await callNativeMethod(buddySvc, "delBuddy", [
          {
            friendUid: uid,
            tempBlock: Boolean(params.temp_block),
            tempBothDel: Boolean(params.temp_both_del),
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
        const list = extractWrappedList(raw, [
          "infos",
          "members",
          "memberList",
          "list",
          "result",
          "data",
        ]);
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
        const uid = await resolvePeerUid("friend", userId, ctx);
        const groupSvc = requireService(ctx, "Group");
        await callNativeMethod(groupSvc, "setMemberShutUp", [
          String(groupId),
          [{ uid, timeStamp: duration }],
        ]);
        return {};
      },
    },
    {
      name: "set_group_whole_mute",
      category: "group",
      description: "Enables or disables whole-group mute.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupId = requireNumber(params, "group_id");
        const isMute = params.is_mute === undefined ? true : Boolean(params.is_mute);
        const groupSvc = requireService(ctx, "Group");
        await callNativeMethod(groupSvc, "setGroupShutUp", [
          String(groupId),
          isMute,
        ]);
        return {};
      },
    },
    {
      name: "set_group_member_admin",
      category: "group",
      description: "Promotes or demotes a group member's admin role.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupId = requireNumber(params, "group_id");
        const userId = requireNumber(params, "user_id");
        const isSet = params.is_set === undefined ? true : Boolean(params.is_set);
        const uid = await resolvePeerUid("friend", userId, ctx);
        const groupSvc = requireService(ctx, "Group");
        // NTQQ roles: 3 = admin, 2 = member
        await callNativeMethod(groupSvc, "modifyMemberRole", [
          String(groupId),
          uid,
          isSet ? 3 : 2,
        ]);
        return {};
      },
    },
    {
      name: "kick_group_member",
      category: "group",
      description: "Removes a member from a group.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupId = requireNumber(params, "group_id");
        const userId = requireNumber(params, "user_id");
        const rejectAddRequest = Boolean(params.reject_add_request);
        const uid = await resolvePeerUid("friend", userId, ctx);
        const groupSvc = requireService(ctx, "Group");
        await callNativeMethod(groupSvc, "kickMember", [
          String(groupId),
          [uid],
          rejectAddRequest,
          "",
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
      name: "set_group_member_special_title",
      category: "group",
      description: "Sets a group member's special title.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupId = requireNumber(params, "group_id");
        const userId = requireNumber(params, "user_id");
        if (params.special_title !== undefined && typeof params.special_title !== "string") {
          throw new MilkyError('Parameter "special_title" must be a string', -400, 400);
        }
        const specialTitle = params.special_title ?? "";
        const uid = await resolvePeerUid("friend", userId, ctx);
        const groupSvc = requireService(ctx, "Group");
        const method =
          typeof groupSvc.raw.modifyMemberSpecialTitle === "function"
            ? "modifyMemberSpecialTitle"
            : typeof groupSvc.raw.setMemberSpecialTitle === "function"
              ? "setMemberSpecialTitle"
              : "modifyMemberSpecialTitle";
        await callNativeMethod(groupSvc, method, [
          String(groupId),
          uid,
          specialTitle,
        ]);
        return {};
      },
    },
    {
      name: "get_group_announcements",
      category: "group",
      description: "Lists announcements (bulletins) in a group.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupId = requireNumber(params, "group_id");
        const groupSvc = requireService(ctx, "Group");
        const method =
          typeof groupSvc.raw.getGroupBulletinList === "function"
            ? "getGroupBulletinList"
            : typeof groupSvc.raw.getGroupAnnouncements === "function"
              ? "getGroupAnnouncements"
              : "getGroupBulletinList";
        const raw = await callNativeMethod<unknown>(groupSvc, method, [
          String(groupId),
        ]);
        const list = extractWrappedList(raw, [
          "feeds",
          "announcements",
          "list",
          "data",
        ]);
        return {
          announcements: list.map((item) =>
            ntqqGroupAnnouncementToMilky(
              (item ?? {}) as Record<string, unknown>,
              groupId,
            ),
          ),
        };
      },
    },
    {
      name: "send_group_announcement",
      category: "group",
      description: "Publishes a new announcement (bulletin) in a group.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupId = requireNumber(params, "group_id");
        const content = requireString(params, "content");
        const imageUri =
          typeof params.image_uri === "string" ? params.image_uri : undefined;
        const groupSvc = requireService(ctx, "Group");
        const method =
          typeof groupSvc.raw.publishGroupBulletin === "function"
            ? "publishGroupBulletin"
            : typeof groupSvc.raw.sendGroupAnnouncement === "function"
              ? "sendGroupAnnouncement"
              : "publishGroupBulletin";
        const res = await callNativeMethod<Record<string, unknown>>(
          groupSvc,
          method,
          [
            String(groupId),
            {
              content,
              ...(imageUri ? { imageUri } : {}),
            },
          ],
        );
        return {
          announcement_id: String(
            res?.feedsId ?? res?.announcement_id ?? res?.id ?? "",
          ),
        };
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
        const scene = requireMessageScene(params, "message_scene");
        const peerId = requireNumber(params, "peer_id");
        const messageSeq = requireNumber(params, "message_seq");
        const msgSvc = requireService(ctx, "Msg");
        const peerUid = await resolvePeerUid(scene, peerId, ctx);
        const peer = {
          chatType: messageSceneToChatType(scene),
          peerUid,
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
      name: "get_history_messages",
      category: "message",
      description: "Fetches history messages for a conversation.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const scene = requireMessageScene(params, "message_scene");
        const peerId = requireNumber(params, "peer_id");
        const limit =
          params.limit !== undefined ? Math.max(1, Math.min(100, requireNumber(params, "limit"))) : 20;
        const startSeq =
          params.start_message_seq !== undefined ? String(requireNumber(params, "start_message_seq")) : "0";
        const msgSvc = requireService(ctx, "Msg");
        const peerUid = await resolvePeerUid(scene, peerId, ctx);
        const peer = {
          chatType: messageSceneToChatType(scene),
          peerUid,
          guildId: "",
        };
        const method =
          typeof msgSvc.raw.getMsgsIncludeSelf === "function"
            ? "getMsgsIncludeSelf"
            : "getAioFirstViewLatestMsgs";
        const raw = await callNativeMethod<unknown>(msgSvc, method, [
          peer,
          startSeq,
          limit,
          true,
        ]);
        const list = extractWrappedList(raw, ["msgList", "messages", "list", "data"]);
        const messages = list.map((item) =>
          ntqqMessageToMilkyMessage((item ?? {}) as NtqqRawMessage),
        );
        return {
          messages,
          ...(messages.length > 0
            ? { next_message_seq: messages[messages.length - 1]!.message_seq }
            : {}),
        };
      },
    },
    {
      name: "mark_message_as_read",
      category: "message",
      description: "Marks a conversation's messages as read.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const scene = requireMessageScene(params, "message_scene");
        const peerId = requireNumber(params, "peer_id");
        const msgSvc = requireService(ctx, "Msg");
        const peerUid = await resolvePeerUid(scene, peerId, ctx);
        const peer = {
          chatType: messageSceneToChatType(scene),
          peerUid,
          guildId: "",
        };
        await callNativeMethod(msgSvc, "setMsgRead", [peer]);
        return {};
      },
    },
    {
      name: "get_forwarded_messages",
      category: "message",
      description: "Fetches expanded messages inside a merged forward.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const forwardId = requireString(params, "forward_id");
        const msgSvc = requireService(ctx, "Msg");
        const method =
          typeof msgSvc.raw.getMultiMsg === "function"
            ? "getMultiMsg"
            : typeof msgSvc.raw.getForwardedMessages === "function"
              ? "getForwardedMessages"
              : "getMultiMsg";
        const raw = await callNativeMethod<unknown>(msgSvc, method, [forwardId]);
        const list = extractWrappedList(raw, [
          "msgList",
          "messages",
          "list",
          "data",
        ]);
        const messages = list.map((item) =>
          ntqqMessageToMilkyMessage((item ?? {}) as NtqqRawMessage),
        );
        return { messages };
      },
    },
    {
      name: "get_resource_temp_url",
      category: "message",
      description: "Resolves a temporary download URL for a media resource ID.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const resourceId = requireString(params, "resource_id");
        const richMedia = requireService(ctx, "RichMedia");
        const method =
          typeof richMedia.raw.getResourceTempUrl === "function"
            ? "getResourceTempUrl"
            : typeof richMedia.raw.getMediaTempUrl === "function"
              ? "getMediaTempUrl"
              : "getResourceTempUrl";
        const res = await callNativeMethod<unknown>(richMedia, method, [
          resourceId,
        ]);
        const url =
          typeof res === "string"
            ? res
            : String(
                (res as Record<string, unknown> | undefined)?.url ??
                  (res as Record<string, unknown> | undefined)?.temp_url ??
                  "",
              );
        return { url };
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
        const source = resolveSafeUploadSource(fileUri, fileBuffer);
        const richMedia = requireService(ctx, "RichMedia");
        const res = await callNativeMethod<Record<string, unknown>>(
          richMedia,
          "uploadGroupFile",
          [
            String(groupId),
            {
              fileName,
              parentFolderId,
              ...(source.filePath ? { filePath: source.filePath } : {}),
              ...(source.buffer ? { buffer: source.buffer } : {}), // zero-copy ref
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
          ? raw.files.map((item) =>
              ntqqGroupFileToMilky((item ?? {}) as Record<string, unknown>, groupId),
            )
          : [];
        const folders = Array.isArray(raw?.folders)
          ? raw.folders.map((item) =>
              ntqqGroupFolderToMilky((item ?? {}) as Record<string, unknown>, groupId),
            )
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
    {
      name: "rename_group_file_folder",
      category: "file",
      description: "Renames a folder in group files.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupId = requireNumber(params, "group_id");
        const folderId = requireString(params, "folder_id");
        const newFolderName = requireString(params, "new_folder_name");
        const richMedia = requireService(ctx, "RichMedia");
        await callNativeMethod(richMedia, "renameGroupFileFolder", [
          String(groupId),
          folderId,
          newFolderName,
        ]);
        return {};
      },
    },
    {
      name: "delete_group_file_folder",
      category: "file",
      description: "Deletes a folder from group files.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupId = requireNumber(params, "group_id");
        const folderId = requireString(params, "folder_id");
        const richMedia = requireService(ctx, "RichMedia");
        await callNativeMethod(richMedia, "deleteGroupFileFolder", [
          String(groupId),
          folderId,
        ]);
        return {};
      },
    },
    {
      name: "move_group_file",
      category: "file",
      description: "Moves a group file to another folder.",
      handler: async (params, ctx) => {
        requireLoggedIn(ctx);
        const groupId = requireNumber(params, "group_id");
        const fileId = requireString(params, "file_id");
        const parentFolderId =
          typeof params.parent_folder_id === "string"
            ? params.parent_folder_id
            : "/";
        const targetFolderId = requireString(params, "target_folder_id");
        const richMedia = requireService(ctx, "RichMedia");
        await callNativeMethod(richMedia, "moveGroupFile", [
          String(groupId),
          fileId,
          parentFolderId,
          targetFolderId,
        ]);
        return {};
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

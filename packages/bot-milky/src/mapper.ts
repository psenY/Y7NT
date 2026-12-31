/**
 * Pure bidirectional NTQQ kernel <-> Milky v1.3.0 segment & event mappers.
 *
 * Preserves `Buffer` / `Uint8Array` references zero-copy for binary media.
 * Clean-room MIT implementation.
 */

import type {
  MilkyEventEnvelope,
  MilkyEventType,
  MilkyFriendEntity,
  MilkyFriendRequestEntity,
  MilkyGroupAnnouncementEntity,
  MilkyGroupEntity,
  MilkyGroupFileEntity,
  MilkyGroupFolderEntity,
  MilkyGroupMemberEntity,
  MilkyIncomingMessage,
  MilkyMessageScene,
  MilkyMessageSegment,
  MilkyUserProfileEntity,
} from "./types";

/** Loose structural view of an NTQQ MsgElement. */
export interface NtqqMsgElement {
  elementType?: number;
  elementId?: string;
  textElement?: {
    content?: string;
    atType?: number;
    atNtUid?: string;
    atUid?: string | number;
    atTinyId?: string | number;
  };
  faceElement?: {
    faceIndex?: number;
    faceText?: string;
    faceType?: number;
  };
  replyElement?: {
    replayMsgSeq?: string | number;
    replyMsgSeq?: string | number;
    sourceMsgIdInRecords?: string;
  };
  picElement?: {
    picSubType?: number;
    fileName?: string;
    filePath?: string;
    fileUuid?: string;
    md5HexStr?: string;
    picWidth?: number;
    picHeight?: number;
    summary?: string;
    originImageUrl?: string;
    buffer?: Uint8Array;
  };
  pttElement?: {
    fileName?: string;
    filePath?: string;
    fileUuid?: string;
    duration?: number;
    buffer?: Uint8Array;
  };
  videoElement?: {
    fileName?: string;
    filePath?: string;
    fileUuid?: string;
    thumbWidth?: number;
    thumbHeight?: number;
    fileTime?: number;
    buffer?: Uint8Array;
  };
  fileElement?: {
    fileName?: string;
    filePath?: string;
    fileUuid?: string;
    fileSize?: string | number;
    fileMd5?: string;
    buffer?: Uint8Array;
  };
  multiForwardMsgElement?: {
    resId?: string;
    xmlContent?: string;
  };
  grayTipElement?: {
    subElementType?: number;
    revokeElement?: {
      operatorUid?: string;
      operatorUin?: string | number;
      origMsgSenderUid?: string;
      origMsgSenderUin?: string | number;
      wording?: string;
    };
    jsonGrayTipElement?: {
      jsonStr?: string;
    };
  };
  [key: string]: unknown;
}

/** Loose structural view of an NTQQ RawMessage. */
export interface NtqqRawMessage {
  msgId?: string;
  msgSeq?: string | number;
  msgTime?: string | number;
  chatType?: number;
  peerUid?: string;
  peerUin?: string | number;
  senderUid?: string;
  senderUin?: string | number;
  sendMemberName?: string;
  sendNickName?: string;
  elements?: NtqqMsgElement[];
  recallTime?: string | number;
  [key: string]: unknown;
}

// NTQQ elementType numeric tags (standard desktop schema constants)
export const NTQQ_ELEMENT_TYPE = {
  TEXT: 1,
  PIC: 2,
  FILE: 3,
  PTT: 4,
  VIDEO: 5,
  FACE: 6,
  REPLY: 7,
  GRAY_TIP: 8,
  MULTI_FORWARD: 16,
} as const;

// NTQQ chatType numeric tags
export const NTQQ_CHAT_TYPE = {
  FRIEND: 1,
  GROUP: 2,
  TEMP: 100,
} as const;

function toNumber(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function toSafePositiveNumber(value: unknown, fallback = 0): number {
  const n = toNumber(value, fallback);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function resolveMessageSeqAndId(raw: { msgSeq?: unknown; msgId?: unknown }): {
  message_seq: number;
  message_id?: string;
} {
  if (raw.msgSeq !== undefined && raw.msgSeq !== null && String(raw.msgSeq).trim() !== "") {
    const seqNum = toNumber(raw.msgSeq, 0);
    const seqStr = String(raw.msgSeq).trim();
    if (typeof raw.msgId === "string" && raw.msgId.length > 0 && raw.msgId !== seqStr) {
      return { message_seq: seqNum, message_id: raw.msgId };
    }
    return { message_seq: seqNum };
  }
  if (raw.msgId !== undefined && raw.msgId !== null && String(raw.msgId).trim() !== "") {
    const idStr = String(raw.msgId).trim();
    const num = Number(idStr);
    // Preserve full string precision when msgId exceeds Number.MAX_SAFE_INTEGER.
    if (!Number.isSafeInteger(num)) {
      return { message_seq: 0, message_id: idStr };
    }
    return { message_seq: num, message_id: idStr };
  }
  return { message_seq: 0 };
}

export function parseMessageScene(scene: unknown): MilkyMessageScene | undefined {
  if (scene === "friend" || scene === "group" || scene === "temp") {
    return scene;
  }
  return undefined;
}

export function chatTypeToMessageScene(chatType: unknown): MilkyMessageScene {
  switch (toNumber(chatType, NTQQ_CHAT_TYPE.FRIEND)) {
    case NTQQ_CHAT_TYPE.GROUP:
      return "group";
    case NTQQ_CHAT_TYPE.TEMP:
      return "temp";
    default:
      return "friend";
  }
}

export function messageSceneToChatType(scene: MilkyMessageScene): number {
  switch (scene) {
    case "group":
      return NTQQ_CHAT_TYPE.GROUP;
    case "temp":
      return NTQQ_CHAT_TYPE.TEMP;
    case "friend":
      return NTQQ_CHAT_TYPE.FRIEND;
  }
}

/**
 * Maps a single NTQQ message element to a Milky v1.3.0 message segment.
 * Returns `undefined` for non-content elements (e.g. gray tips).
 */
export function ntqqElementToMilkySegment(
  el: NtqqMsgElement,
): MilkyMessageSegment | undefined {
  if (el.textElement) {
    const { atType, atUid, atTinyId, content } = el.textElement;
    if (atType === 1) {
      return { type: "mention_all", data: {} };
    }
    if (atType === 2) {
      const { atNtUid } = el.textElement;
      const numericId = toSafePositiveNumber(atUid ?? atTinyId, 0);
      return {
        type: "mention",
        data: {
          user_id: numericId,
          ...(content ? { name: content.replace(/^@/, "") } : {}),
          ...(atNtUid ? { at_nt_uid: atNtUid } : {}),
        },
      };
    }
    return {
      type: "text",
      data: { text: content ?? "" },
    };
  }

  if (el.faceElement) {
    return {
      type: "face",
      data: {
        face_id: String(el.faceElement.faceIndex ?? 0),
        ...(el.faceElement.faceType === 3 ? { is_large: true } : {}),
      },
    };
  }

  if (el.replyElement) {
    return {
      type: "reply",
      data: {
        message_seq: toNumber(
          el.replyElement.replayMsgSeq ?? el.replyElement.replyMsgSeq,
          0,
        ),
      },
    };
  }

  if (el.picElement) {
    const pic = el.picElement;
    return {
      type: "image",
      data: {
        ...(pic.fileUuid ? { resource_id: pic.fileUuid } : {}),
        ...(pic.originImageUrl ? { temp_url: pic.originImageUrl } : {}),
        ...(pic.filePath ? { uri: pic.filePath } : {}),
        ...(pic.summary ? { summary: pic.summary } : {}),
        sub_type: pic.picSubType === 1 ? "sticker" : "normal",
        ...(pic.picWidth !== undefined ? { width: pic.picWidth } : {}),
        ...(pic.picHeight !== undefined ? { height: pic.picHeight } : {}),
        ...(pic.buffer ? { buffer: pic.buffer } : {}), // zero-copy ref
      },
    };
  }

  if (el.pttElement) {
    const ptt = el.pttElement;
    return {
      type: "record",
      data: {
        ...(ptt.fileUuid ? { resource_id: ptt.fileUuid } : {}),
        ...(ptt.filePath ? { uri: ptt.filePath } : {}),
        ...(ptt.duration !== undefined ? { duration: ptt.duration } : {}),
        ...(ptt.buffer ? { buffer: ptt.buffer } : {}), // zero-copy ref
      },
    };
  }

  if (el.videoElement) {
    const vid = el.videoElement;
    return {
      type: "video",
      data: {
        ...(vid.fileUuid ? { resource_id: vid.fileUuid } : {}),
        ...(vid.filePath ? { uri: vid.filePath } : {}),
        ...(vid.thumbWidth !== undefined ? { width: vid.thumbWidth } : {}),
        ...(vid.thumbHeight !== undefined ? { height: vid.thumbHeight } : {}),
        ...(vid.fileTime !== undefined ? { duration: vid.fileTime } : {}),
        ...(vid.buffer ? { buffer: vid.buffer } : {}), // zero-copy ref
      },
    };
  }

  if (el.fileElement) {
    const file = el.fileElement;
    return {
      type: "file",
      data: {
        ...(file.fileUuid ? { file_id: file.fileUuid } : {}),
        file_name: file.fileName ?? "file",
        ...(file.fileSize !== undefined ? { file_size: toNumber(file.fileSize) } : {}),
        ...(file.fileMd5 ? { file_hash: file.fileMd5 } : {}),
        ...(file.filePath ? { uri: file.filePath } : {}),
        ...(file.buffer ? { buffer: file.buffer } : {}), // zero-copy ref
      },
    };
  }

  if (el.multiForwardMsgElement) {
    return {
      type: "forward",
      data: {
        ...(el.multiForwardMsgElement.resId
          ? { forward_id: el.multiForwardMsgElement.resId }
          : {}),
      },
    };
  }

  return undefined;
}

/**
 * Maps a single Milky v1.3.0 segment back into an NTQQ MsgElement structure.
 * Preserves `buffer` (`Uint8Array` / `Buffer`) by reference (zero-copy).
 */
export function milkySegmentToNtqqElement(
  seg: MilkyMessageSegment,
): NtqqMsgElement {
  switch (seg.type) {
    case "text":
      return {
        elementType: NTQQ_ELEMENT_TYPE.TEXT,
        textElement: {
          content: seg.data.text,
          atType: 0,
        },
      };

    case "mention":
      return {
        elementType: NTQQ_ELEMENT_TYPE.TEXT,
        textElement: {
          content: seg.data.name ? `@${seg.data.name}` : `@${seg.data.user_id}`,
          atType: 2,
          atUid: String(seg.data.user_id),
          ...(seg.data.at_nt_uid ? { atNtUid: seg.data.at_nt_uid } : {}),
        },
      };

    case "mention_all":
      return {
        elementType: NTQQ_ELEMENT_TYPE.TEXT,
        textElement: {
          content: "@全体成员",
          atType: 1,
        },
      };

    case "face":
      return {
        elementType: NTQQ_ELEMENT_TYPE.FACE,
        faceElement: {
          faceIndex: toNumber(seg.data.face_id, 0),
          ...(seg.data.is_large ? { faceType: 3 } : { faceType: 1 }),
        },
      };

    case "reply":
      return {
        elementType: NTQQ_ELEMENT_TYPE.REPLY,
        replyElement: {
          replayMsgSeq: String(seg.data.message_seq),
        },
      };

    case "image":
      return {
        elementType: NTQQ_ELEMENT_TYPE.PIC,
        picElement: {
          picSubType: seg.data.sub_type === "sticker" ? 1 : 0,
          ...(seg.data.resource_id ? { fileUuid: seg.data.resource_id } : {}),
          ...(seg.data.temp_url ? { originImageUrl: seg.data.temp_url } : {}),
          ...(seg.data.uri ? { filePath: seg.data.uri } : {}),
          ...(seg.data.summary ? { summary: seg.data.summary } : {}),
          ...(seg.data.width !== undefined ? { picWidth: seg.data.width } : {}),
          ...(seg.data.height !== undefined ? { picHeight: seg.data.height } : {}),
          ...(seg.data.buffer ? { buffer: seg.data.buffer } : {}), // zero-copy ref
        },
      };

    case "record":
      return {
        elementType: NTQQ_ELEMENT_TYPE.PTT,
        pttElement: {
          ...(seg.data.resource_id ? { fileUuid: seg.data.resource_id } : {}),
          ...(seg.data.uri ? { filePath: seg.data.uri } : {}),
          ...(seg.data.duration !== undefined ? { duration: seg.data.duration } : {}),
          ...(seg.data.buffer ? { buffer: seg.data.buffer } : {}), // zero-copy ref
        },
      };

    case "video":
      return {
        elementType: NTQQ_ELEMENT_TYPE.VIDEO,
        videoElement: {
          ...(seg.data.resource_id ? { fileUuid: seg.data.resource_id } : {}),
          ...(seg.data.uri ? { filePath: seg.data.uri } : {}),
          ...(seg.data.width !== undefined ? { thumbWidth: seg.data.width } : {}),
          ...(seg.data.height !== undefined ? { thumbHeight: seg.data.height } : {}),
          ...(seg.data.duration !== undefined ? { fileTime: seg.data.duration } : {}),
          ...(seg.data.buffer ? { buffer: seg.data.buffer } : {}), // zero-copy ref
        },
      };

    case "file":
      return {
        elementType: NTQQ_ELEMENT_TYPE.FILE,
        fileElement: {
          fileName: seg.data.file_name,
          ...(seg.data.file_id ? { fileUuid: seg.data.file_id } : {}),
          ...(seg.data.file_size !== undefined ? { fileSize: String(seg.data.file_size) } : {}),
          ...(seg.data.file_hash ? { fileMd5: seg.data.file_hash } : {}),
          ...(seg.data.uri ? { filePath: seg.data.uri } : {}),
          ...(seg.data.buffer ? { buffer: seg.data.buffer } : {}), // zero-copy ref
        },
      };

    case "forward":
      return {
        elementType: NTQQ_ELEMENT_TYPE.MULTI_FORWARD,
        multiForwardMsgElement: {
          ...(seg.data.forward_id ? { resId: seg.data.forward_id } : {}),
          ...(seg.data.title ? { xmlContent: seg.data.title } : {}),
        },
      };
  }
}

export function ntqqElementsToMilkySegments(
  elements: readonly NtqqMsgElement[],
): MilkyMessageSegment[] {
  const out: MilkyMessageSegment[] = [];
  for (const el of elements) {
    const seg = ntqqElementToMilkySegment(el);
    if (seg) out.push(seg);
  }
  return out;
}

export function milkySegmentsToNtqqElements(
  segments: readonly MilkyMessageSegment[],
): NtqqMsgElement[] {
  return segments.map(milkySegmentToNtqqElement);
}

export function ntqqMessageToMilkyMessage(
  raw: NtqqRawMessage,
): MilkyIncomingMessage {
  const { message_seq, message_id } = resolveMessageSeqAndId(raw);
  return {
    message_scene: chatTypeToMessageScene(raw.chatType),
    peer_id: toSafePositiveNumber(raw.peerUin ?? raw.peerUid, 0),
    message_seq,
    ...(message_id ? { message_id } : {}),
    sender_id: toSafePositiveNumber(raw.senderUin ?? raw.senderUid, 0),
    time: toNumber(raw.msgTime, Math.floor(Date.now() / 1000)),
    segments: ntqqElementsToMilkySegments(raw.elements ?? []),
  };
}

export function ntqqGroupFileToMilky(
  raw: Record<string, unknown>,
  fallbackGroupId = 0,
): MilkyGroupFileEntity {
  return {
    group_id: toSafePositiveNumber(raw.group_id ?? raw.groupCode, fallbackGroupId),
    file_id: String(raw.file_id ?? raw.fileId ?? ""),
    file_name: String(raw.file_name ?? raw.fileName ?? ""),
    parent_folder_id: String(raw.parent_folder_id ?? raw.parentFolderId ?? "/"),
    file_size: toSafePositiveNumber(raw.file_size ?? raw.fileSize, 0),
    uploaded_time: toSafePositiveNumber(raw.uploaded_time ?? raw.uploadTime ?? raw.uploadedTime, 0),
    expire_time:
      raw.expire_time !== undefined
        ? (raw.expire_time === null ? null : toSafePositiveNumber(raw.expire_time, 0))
        : raw.deadTime !== undefined
          ? toSafePositiveNumber(raw.deadTime, 0)
          : null,
    uploader_id: toSafePositiveNumber(raw.uploader_id ?? raw.uploaderUin ?? raw.uploader, 0),
    downloaded_times: toSafePositiveNumber(raw.downloaded_times ?? raw.downloadTimes, 0),
  };
}

export function ntqqGroupFolderToMilky(
  raw: Record<string, unknown>,
  fallbackGroupId = 0,
): MilkyGroupFolderEntity {
  return {
    group_id: toSafePositiveNumber(raw.group_id ?? raw.groupCode, fallbackGroupId),
    folder_id: String(raw.folder_id ?? raw.folderId ?? ""),
    parent_folder_id: String(raw.parent_folder_id ?? raw.parentFolderId ?? "/"),
    folder_name: String(raw.folder_name ?? raw.folderName ?? ""),
    created_time: toSafePositiveNumber(raw.created_time ?? raw.createTime ?? raw.createdTime, 0),
    last_modified_time: toSafePositiveNumber(raw.last_modified_time ?? raw.modifyTime ?? raw.lastModifiedTime, 0),
    creator_id: toSafePositiveNumber(raw.creator_id ?? raw.creatorUin ?? raw.creator, 0),
    file_count: toSafePositiveNumber(raw.file_count ?? raw.totalFileCount ?? raw.fileCount, 0),
  };
}

export function ntqqFriendToMilky(raw: Record<string, unknown>): MilkyFriendEntity {
  const sexRaw = raw.sex;
  const sex: MilkyFriendEntity["sex"] =
    sexRaw === 1 || sexRaw === "male"
      ? "male"
      : sexRaw === 2 || sexRaw === "female"
        ? "female"
        : "unknown";
  return {
    user_id: toNumber(raw.uin ?? raw.user_id, 0),
    nickname: String(raw.nick ?? raw.nickname ?? ""),
    remark: String(raw.remark ?? ""),
    sex,
    ...(raw.qid ? { qid: String(raw.qid) } : {}),
  };
}

export function ntqqGroupToMilky(raw: Record<string, unknown>): MilkyGroupEntity {
  return {
    group_id: toNumber(raw.groupCode ?? raw.group_id, 0),
    group_name: String(raw.groupName ?? raw.group_name ?? ""),
    member_count: toNumber(raw.memberCount ?? raw.member_count, 0),
    max_member_count: toNumber(raw.maxMember ?? raw.max_member_count, 0),
  };
}

export function ntqqGroupMemberToMilky(
  raw: Record<string, unknown>,
): MilkyGroupMemberEntity {
  const roleRaw = raw.role;
  const role: MilkyGroupMemberEntity["role"] =
    roleRaw === 4 || roleRaw === "owner"
      ? "owner"
      : roleRaw === 3 || roleRaw === "admin"
        ? "admin"
        : "member";
  const sexRaw = raw.sex;
  const sex: MilkyGroupMemberEntity["sex"] =
    sexRaw === 1 || sexRaw === "male"
      ? "male"
      : sexRaw === 2 || sexRaw === "female"
        ? "female"
        : "unknown";
  return {
    user_id: toNumber(raw.uin ?? raw.user_id, 0),
    nickname: String(raw.nick ?? raw.nickname ?? ""),
    card: String(raw.cardName ?? raw.card ?? ""),
    sex,
    role,
    join_time: toNumber(raw.joinTime ?? raw.join_time, 0),
    last_sent_time: toNumber(raw.lastSpeakTime ?? raw.last_sent_time, 0),
    shut_up_end_time:
      raw.shutUpTime !== undefined ? toNumber(raw.shutUpTime) : null,
    ...(raw.memberSpecialTitle ? { title: String(raw.memberSpecialTitle) } : {}),
  };
}

export function ntqqUserProfileToMilky(
  raw: Record<string, unknown>,
): MilkyUserProfileEntity {
  const sexRaw = raw.sex;
  const sex: MilkyUserProfileEntity["sex"] =
    sexRaw === 1 || sexRaw === "male"
      ? "male"
      : sexRaw === 2 || sexRaw === "female"
        ? "female"
        : "unknown";
  return {
    nickname: String(raw.nick ?? raw.nickname ?? ""),
    qid: String(raw.qid ?? ""),
    age: toSafePositiveNumber(raw.age, 0),
    sex,
    remark: String(raw.remark ?? ""),
    bio: String(raw.bio ?? raw.longNick ?? raw.signature ?? ""),
    level: toSafePositiveNumber(raw.level ?? raw.qqLevel, 0),
    country: String(raw.country ?? ""),
    city: String(raw.city ?? ""),
    school: String(raw.school ?? ""),
  };
}

export function ntqqFriendRequestToMilky(
  raw: Record<string, unknown>,
): MilkyFriendRequestEntity {
  const stateRaw = raw.state ?? raw.reqType ?? raw.status;
  let state: MilkyFriendRequestEntity["state"] = "pending";
  if (stateRaw === "accepted" || stateRaw === 1 || stateRaw === 2) {
    state = "accepted";
  } else if (stateRaw === "rejected" || stateRaw === 3) {
    state = "rejected";
  }
  return {
    time: toSafePositiveNumber(raw.time ?? raw.reqTime, 0),
    initiator_id: toSafePositiveNumber(raw.initiator_id ?? raw.friendUin ?? raw.uin, 0),
    initiator_uid: String(raw.initiator_uid ?? raw.friendUid ?? raw.uid ?? ""),
    target_user_id: toSafePositiveNumber(raw.target_user_id ?? raw.targetUin, 0),
    state,
    comment: String(raw.comment ?? raw.extWords ?? ""),
    via: String(raw.via ?? raw.reqSubType ?? ""),
    is_filtered: Boolean(raw.is_filtered ?? raw.isDoubt ?? raw.doubt),
  };
}

export function ntqqGroupAnnouncementToMilky(
  raw: Record<string, unknown>,
  fallbackGroupId = 0,
): MilkyGroupAnnouncementEntity {
  const imageUrl =
    typeof raw.image_url === "string"
      ? raw.image_url
      : typeof raw.picUrl === "string"
        ? raw.picUrl
        : undefined;
  return {
    group_id: toSafePositiveNumber(raw.group_id ?? raw.groupCode, fallbackGroupId),
    announcement_id: String(raw.announcement_id ?? raw.feedsId ?? raw.id ?? ""),
    user_id: toSafePositiveNumber(raw.user_id ?? raw.senderUin ?? raw.uin, 0),
    time: toSafePositiveNumber(raw.time ?? raw.publishTime, 0),
    content: String(raw.content ?? raw.text ?? ""),
    ...(imageUrl ? { image_url: imageUrl } : {}),
  };
}

function wrapEvent<TType extends MilkyEventType>(
  eventType: TType,
  selfId: number,
  data: MilkyEventEnvelope<TType>["data"],
  time?: number,
): MilkyEventEnvelope<TType> {
  return {
    time: time ?? Math.floor(Date.now() / 1000),
    self_id: selfId,
    event_type: eventType,
    data,
  };
}

/**
 * Pure mapper converting a raw NTQQ kernel multicast event into zero or more
 * Milky v1.3.0 event envelopes.
 */
export function ntqqEventToMilkyEvents(
  serviceName: string,
  eventName: string,
  args: readonly unknown[],
  selfId: number,
): MilkyEventEnvelope[] {
  const fullService = serviceName.endsWith("Service")
    ? serviceName
    : `${serviceName}Service`;
  const key = `${fullService}:${eventName}`;
  const events: MilkyEventEnvelope[] = [];

  if (key === "MsgService:onRecvMsg") {
    const list = Array.isArray(args[0]) ? args[0] : [];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const msg = ntqqMessageToMilkyMessage(item as NtqqRawMessage);
      events.push(wrapEvent("message_receive", selfId, msg, msg.time));
    }
    return events;
  }

  if (key === "MsgService:onMsgInfoListUpdate") {
    const list = Array.isArray(args[0]) ? args[0] : [];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const raw = item as NtqqRawMessage;
      const revokeEl = raw.elements?.find(
        (e) => e.grayTipElement?.revokeElement,
      )?.grayTipElement?.revokeElement;
      if (revokeEl || (raw.recallTime && toNumber(raw.recallTime) > 0)) {
        const senderId = toSafePositiveNumber(
          revokeEl?.origMsgSenderUin ?? raw.senderUin ?? raw.senderUid,
          0,
        );
        const operatorId = toSafePositiveNumber(
          revokeEl?.operatorUin ?? raw.senderUin ?? raw.senderUid,
          senderId,
        );
        const { message_seq, message_id } = resolveMessageSeqAndId(raw);
        events.push(
          wrapEvent("message_recall", selfId, {
            message_scene: chatTypeToMessageScene(raw.chatType),
            peer_id: toSafePositiveNumber(raw.peerUin ?? raw.peerUid, 0),
            message_seq,
            ...(message_id ? { message_id } : {}),
            sender_id: senderId,
            operator_id: operatorId,
            ...(revokeEl?.wording ? { display_suffix: revokeEl.wording } : {}),
          }),
        );
      }
    }
    return events;
  }

  if (key === "BuddyService:onBuddyReqChange" || key === "MsgService:onRecvSysMsg") {
    const list = Array.isArray(args[0]) ? args[0] : [args[0]];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const raw = item as Record<string, unknown>;
      // Filter MsgService:onRecvSysMsg so unrelated system messages aren't mapped to friend_request.
      if (key === "MsgService:onRecvSysMsg") {
        const msgType = String(raw.msgType ?? raw.type ?? "").toLowerCase();
        const isExplicitNonFriend =
          msgType !== "" &&
          msgType !== "friend_request" &&
          msgType !== "buddy_req" &&
          msgType !== "1" &&
          !msgType.includes("friend") &&
          !msgType.includes("buddy");
        const hasFriendFields =
          raw.friendUin !== undefined ||
          raw.friendUid !== undefined ||
          raw.initiator_id !== undefined ||
          raw.initiator_uid !== undefined;
        if (isExplicitNonFriend || !hasFriendFields) {
          continue;
        }
      }
      events.push(
        wrapEvent("friend_request", selfId, {
          initiator_id: toSafePositiveNumber(raw.initiator_id ?? raw.friendUin ?? raw.uin, 0),
          initiator_uid: String(raw.initiator_uid ?? raw.friendUid ?? raw.uid ?? ""),
          comment: String(raw.comment ?? raw.extWords ?? ""),
          ...(raw.via ? { via: String(raw.via) } : {}),
        }),
      );
    }
    return events;
  }

  if (key === "GroupService:onGroupNotifiesUpdated") {
    const list = Array.isArray(args[0]) ? args[0] : [args[0]];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const raw = item as Record<string, unknown>;
      // Filter out non-join notifications and already-processed notices when type/status are present.
      if (raw.type !== undefined) {
        const notifyType = raw.type;
        const typeStr = String(notifyType).toLowerCase();
        const isJoinLike =
          notifyType === 1 ||
          notifyType === 2 ||
          notifyType === 7 ||
          typeStr.includes("join") ||
          typeStr.includes("apply");
        if (!isJoinLike) {
          continue;
        }
      }
      if (raw.status !== undefined) {
        const st = Number(raw.status);
        // 0 = pending / uninit, 1 = waiting approval in some schemas; skip approved/rejected (>1).
        if (Number.isFinite(st) && st > 1) {
          continue;
        }
      }
      events.push(
        wrapEvent("group_join_request", selfId, {
          group_id: toSafePositiveNumber(raw.group_id ?? raw.groupCode, 0),
          notification_seq: toSafePositiveNumber(raw.notification_seq ?? raw.seq, 0),
          is_filtered: Boolean(raw.is_filtered ?? raw.doubt),
          initiator_id: toSafePositiveNumber(raw.initiator_id ?? raw.user1Uin ?? raw.uin, 0),
          comment: String(raw.comment ?? raw.postscript ?? ""),
        }),
      );
    }
    return events;
  }

  if (key === "GroupService:onGroupMemberIncrease") {
    const raw = (args[0] ?? {}) as Record<string, unknown>;
    events.push(
      wrapEvent("group_member_increase", selfId, {
        group_id: toNumber(raw.group_id ?? raw.groupCode, 0),
        user_id: toNumber(raw.user_id ?? raw.memberUin ?? raw.uin, 0),
        ...(raw.operator_id !== undefined || raw.operatorUin !== undefined
          ? { operator_id: toNumber(raw.operator_id ?? raw.operatorUin) }
          : {}),
        ...(raw.invitor_id !== undefined || raw.invitorUin !== undefined
          ? { invitor_id: toNumber(raw.invitor_id ?? raw.invitorUin) }
          : {}),
      }),
    );
    return events;
  }

  if (key === "GroupService:onGroupMemberDecrease") {
    const raw = (args[0] ?? {}) as Record<string, unknown>;
    events.push(
      wrapEvent("group_member_decrease", selfId, {
        group_id: toNumber(raw.group_id ?? raw.groupCode, 0),
        user_id: toNumber(raw.user_id ?? raw.memberUin ?? raw.uin, 0),
        ...(raw.operator_id !== undefined || raw.operatorUin !== undefined
          ? { operator_id: toNumber(raw.operator_id ?? raw.operatorUin) }
          : {}),
      }),
    );
    return events;
  }

  if (key === "MsgService:onGroupNudge" || key === "GroupService:onGroupNudge") {
    const raw = (args[0] ?? {}) as Record<string, unknown>;
    events.push(
      wrapEvent("group_nudge", selfId, {
        group_id: toNumber(raw.group_id ?? raw.groupCode, 0),
        sender_id: toNumber(raw.sender_id ?? raw.senderUin, 0),
        receiver_id: toNumber(raw.receiver_id ?? raw.receiverUin, 0),
        display_action: String(raw.display_action ?? raw.action ?? "戳了戳"),
        display_suffix: String(raw.display_suffix ?? raw.suffix ?? ""),
        ...(raw.display_action_img_url
          ? { display_action_img_url: String(raw.display_action_img_url) }
          : {}),
      }),
    );
    return events;
  }

  if (
    key === "SessionService:onKickedOffLine" ||
    key === "KernelSession:onKickedOffLine" ||
    key === "LoginService:onKickedOffLine" ||
    key === "MsgService:onKickedOffLine" ||
    key === "SessionService:onBotOffline" ||
    key === "MsgService:onBotOffline"
  ) {
    const rawArg = args[0];
    let reason = "offline";
    if (typeof rawArg === "string" && rawArg.trim().length > 0) {
      reason = rawArg.trim();
    } else if (rawArg && typeof rawArg === "object") {
      const rec = rawArg as Record<string, unknown>;
      const candidate = rec.reason ?? rec.tipsDesc ?? rec.desc ?? rec.tipsTitle ?? rec.message;
      if (typeof candidate === "string" && candidate.trim().length > 0) {
        reason = candidate.trim();
      }
    }
    events.push(wrapEvent("bot_offline", selfId, { reason }));
    return events;
  }

  if (key === "GroupService:onGroupAdminChange") {
    const list = Array.isArray(args[0]) ? args[0] : [args[0]];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const raw = item as Record<string, unknown>;
      const groupId = toSafePositiveNumber(raw.group_id ?? raw.groupCode, 0);
      const userId = toSafePositiveNumber(raw.user_id ?? raw.memberUin ?? raw.uin, 0);
      if (groupId <= 0 || userId <= 0) continue;
      const isSet =
        raw.is_set !== undefined
          ? Boolean(raw.is_set)
          : raw.isSet !== undefined
            ? Boolean(raw.isSet)
            : raw.role === 3 || raw.role === "admin";
      events.push(
        wrapEvent("group_admin_change", selfId, {
          group_id: groupId,
          user_id: userId,
          is_set: isSet,
          ...(raw.operator_id !== undefined || raw.operatorUin !== undefined
            ? { operator_id: toSafePositiveNumber(raw.operator_id ?? raw.operatorUin, 0) }
            : {}),
        }),
      );
    }
    return events;
  }

  if (
    key === "GroupService:onGroupMute" ||
    key === "GroupService:onMemberShutUp" ||
    key === "GroupService:onShutUp"
  ) {
    const list = Array.isArray(args[0]) ? args[0] : [args[0]];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const raw = item as Record<string, unknown>;
      const groupId = toSafePositiveNumber(raw.group_id ?? raw.groupCode, 0);
      if (groupId <= 0) continue;
      const operatorId = toSafePositiveNumber(raw.operator_id ?? raw.operatorUin, 0);
      const userId = toSafePositiveNumber(raw.user_id ?? raw.memberUin ?? raw.uin, 0);
      const duration = toSafePositiveNumber(raw.duration ?? raw.timeStamp ?? raw.shutUpTime, 0);
      const hasWholeFlag = raw.is_mute !== undefined || raw.allShutUp !== undefined;
      if (userId <= 0 && hasWholeFlag) {
        events.push(
          wrapEvent("group_whole_mute", selfId, {
            group_id: groupId,
            operator_id: operatorId,
            is_mute: Boolean(raw.is_mute ?? raw.allShutUp),
          }),
        );
      } else if (userId > 0) {
        events.push(
          wrapEvent("group_mute", selfId, {
            group_id: groupId,
            user_id: userId,
            operator_id: operatorId,
            duration,
          }),
        );
      }
    }
    return events;
  }

  if (
    key === "GroupService:onGroupWholeMute" ||
    key === "GroupService:onGroupAllShutUp" ||
    key === "GroupService:onGroupShutUp"
  ) {
    const raw = (args[0] ?? {}) as Record<string, unknown>;
    const groupId = toSafePositiveNumber(raw.group_id ?? raw.groupCode, 0);
    if (groupId > 0) {
      const isMute =
        raw.is_mute !== undefined
          ? Boolean(raw.is_mute)
          : raw.allShutUp !== undefined
            ? Boolean(raw.allShutUp)
            : raw.isShutUp !== undefined
              ? Boolean(raw.isShutUp)
              : Boolean(raw.duration && toNumber(raw.duration) > 0);
      events.push(
        wrapEvent("group_whole_mute", selfId, {
          group_id: groupId,
          operator_id: toSafePositiveNumber(raw.operator_id ?? raw.operatorUin, 0),
          is_mute: isMute,
        }),
      );
    }
    return events;
  }

  if (
    key === "GroupService:onGroupNameChange" ||
    key === "GroupService:onGroupDetailInfoChange"
  ) {
    const raw = (args[0] ?? {}) as Record<string, unknown>;
    const groupId = toSafePositiveNumber(raw.group_id ?? raw.groupCode, 0);
    const hasExplicitNewName =
      typeof raw.new_group_name === "string" || typeof raw.newGroupName === "string";
    if (
      groupId > 0 &&
      (key === "GroupService:onGroupNameChange" || hasExplicitNewName)
    ) {
      const newName = raw.new_group_name ?? raw.newGroupName ?? raw.groupName;
      if (typeof newName === "string") {
        events.push(
          wrapEvent("group_name_change", selfId, {
            group_id: groupId,
            new_group_name: newName,
            operator_id: toSafePositiveNumber(raw.operator_id ?? raw.operatorUin, 0),
          }),
        );
      }
    }
    return events;
  }

  return events;
}

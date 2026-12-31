/**
 * Clean-room MIT TypeScript contracts for the Milky v1.3.0 Bot protocol.
 *
 * Covers:
 * - All 5 API categories: `system`, `message`, `friend`, `group`, `file`
 * - All 10 message segment types: `text`, `mention`, `mention_all`, `face`,
 *   `reply`, `image`, `record`, `video`, `file`, `forward`
 * - All 12 core event types: `message_receive`, `message_recall`,
 *   `friend_request`, `group_join_request`, `group_member_increase`,
 *   `group_member_decrease`, `group_nudge`, `bot_offline`,
 *   `group_admin_change`, `group_mute`, `group_whole_mute`,
 *   `group_name_change`
 */

export const MILKY_PROTOCOL_VERSION = "1.3.0" as const;

export type MilkyApiCategory =
  | "system"
  | "message"
  | "friend"
  | "group"
  | "file";

export type MilkyMessageScene = "friend" | "group" | "temp";

// ---------------------------------------------------------------------------
// Message segments (bidirectional)
// ---------------------------------------------------------------------------

export interface MilkyTextSegment {
  type: "text";
  data: {
    text: string;
  };
}

export interface MilkyMentionSegment {
  type: "mention";
  data: {
    user_id: number;
    name?: string;
    at_nt_uid?: string;
  };
}

export interface MilkyMentionAllSegment {
  type: "mention_all";
  data: Record<string, never>;
}

export interface MilkyFaceSegment {
  type: "face";
  data: {
    face_id: string;
    is_large?: boolean;
  };
}

export interface MilkyReplySegment {
  type: "reply";
  data: {
    message_seq: number;
  };
}

export interface MilkyImageSegment {
  type: "image";
  data: {
    resource_id?: string;
    temp_url?: string;
    uri?: string;
    summary?: string;
    sub_type?: "normal" | "sticker";
    width?: number;
    height?: number;
    /** Zero-copy binary media reference when passed in-process via Y7NT. */
    buffer?: Uint8Array;
  };
}

export interface MilkyRecordSegment {
  type: "record";
  data: {
    resource_id?: string;
    temp_url?: string;
    uri?: string;
    duration?: number;
    /** Zero-copy binary audio reference when passed in-process via Y7NT. */
    buffer?: Uint8Array;
  };
}

export interface MilkyVideoSegment {
  type: "video";
  data: {
    resource_id?: string;
    temp_url?: string;
    uri?: string;
    width?: number;
    height?: number;
    duration?: number;
    /** Zero-copy binary video reference when passed in-process via Y7NT. */
    buffer?: Uint8Array;
  };
}

export interface MilkyFileSegment {
  type: "file";
  data: {
    file_id?: string;
    file_name: string;
    file_size?: number;
    file_hash?: string;
    uri?: string;
    /** Zero-copy binary file buffer when passed in-process via Y7NT. */
    buffer?: Uint8Array;
  };
}

export interface MilkyForwardNode {
  user_id: number;
  sender_name: string;
  segments: MilkyMessageSegment[];
}

export interface MilkyForwardSegment {
  type: "forward";
  data: {
    forward_id?: string;
    messages?: MilkyForwardNode[];
    title?: string;
    preview?: string[];
    summary?: string;
    prompt?: string;
  };
}

export type MilkyMessageSegment =
  | MilkyTextSegment
  | MilkyMentionSegment
  | MilkyMentionAllSegment
  | MilkyFaceSegment
  | MilkyReplySegment
  | MilkyImageSegment
  | MilkyRecordSegment
  | MilkyVideoSegment
  | MilkyFileSegment
  | MilkyForwardSegment;

// ---------------------------------------------------------------------------
// Core entities
// ---------------------------------------------------------------------------

export interface MilkyImplInfo {
  impl_name: string;
  impl_version: string;
  qq_protocol_version: string;
  qq_protocol_type: "windows" | "linux" | "macos" | "android_phone" | "android_pad" | "watch";
  milky_version: typeof MILKY_PROTOCOL_VERSION;
}

export interface MilkyLoginInfo {
  uin: number;
  nickname: string;
}

export interface MilkyFriendEntity {
  user_id: number;
  nickname: string;
  remark: string;
  sex: "male" | "female" | "unknown";
  qid?: string;
  category?: {
    category_id: number;
    category_name: string;
  };
}

export interface MilkyGroupEntity {
  group_id: number;
  group_name: string;
  member_count: number;
  max_member_count: number;
}

export interface MilkyGroupMemberEntity {
  user_id: number;
  nickname: string;
  card: string;
  sex: "male" | "female" | "unknown";
  role: "owner" | "admin" | "member";
  join_time: number;
  last_sent_time: number;
  shut_up_end_time?: number | null;
  title?: string;
}

export interface MilkyIncomingMessage {
  message_scene: MilkyMessageScene;
  peer_id: number;
  message_seq: number;
  message_id?: string;
  sender_id: number;
  time: number;
  segments: MilkyMessageSegment[];
  friend?: MilkyFriendEntity;
  group?: MilkyGroupEntity;
  group_member?: MilkyGroupMemberEntity;
}

export interface MilkyGroupFileEntity {
  group_id: number;
  file_id: string;
  file_name: string;
  parent_folder_id: string;
  file_size: number;
  uploaded_time: number;
  expire_time?: number | null;
  uploader_id: number;
  downloaded_times: number;
}

export interface MilkyGroupFolderEntity {
  group_id: number;
  folder_id: string;
  parent_folder_id: string;
  folder_name: string;
  created_time: number;
  last_modified_time: number;
  creator_id: number;
  file_count: number;
}

export interface MilkyUserProfileEntity {
  nickname: string;
  qid: string;
  age: number;
  sex: "male" | "female" | "unknown";
  remark: string;
  bio: string;
  level: number;
  country: string;
  city: string;
  school: string;
}

export interface MilkyFriendRequestEntity {
  time: number;
  initiator_id: number;
  initiator_uid: string;
  target_user_id: number;
  state: "pending" | "accepted" | "rejected";
  comment: string;
  via: string;
  is_filtered: boolean;
}

export interface MilkyGroupAnnouncementEntity {
  group_id: number;
  announcement_id: string;
  user_id: number;
  time: number;
  content: string;
  image_url?: string;
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

export interface MilkyMessageRecallData {
  message_scene: MilkyMessageScene;
  peer_id: number;
  message_seq: number;
  message_id?: string;
  sender_id: number;
  operator_id: number;
  display_suffix?: string;
}

export interface MilkyFriendRequestData {
  initiator_id: number;
  initiator_uid: string;
  comment: string;
  via?: string;
}

export interface MilkyGroupJoinRequestData {
  group_id: number;
  notification_seq: number;
  is_filtered: boolean;
  initiator_id: number;
  comment: string;
}

export interface MilkyGroupMemberIncreaseData {
  group_id: number;
  user_id: number;
  operator_id?: number;
  invitor_id?: number;
}

export interface MilkyGroupMemberDecreaseData {
  group_id: number;
  user_id: number;
  operator_id?: number;
}

export interface MilkyGroupNudgeData {
  group_id: number;
  sender_id: number;
  receiver_id: number;
  display_action: string;
  display_suffix: string;
  display_action_img_url?: string;
}

export interface MilkyBotOfflineData {
  reason: string;
}

export interface MilkyGroupAdminChangeData {
  group_id: number;
  user_id: number;
  is_set: boolean;
  operator_id?: number;
}

export interface MilkyGroupMuteData {
  group_id: number;
  user_id: number;
  operator_id: number;
  duration: number;
}

export interface MilkyGroupWholeMuteData {
  group_id: number;
  operator_id: number;
  is_mute: boolean;
}

export interface MilkyGroupNameChangeData {
  group_id: number;
  new_group_name: string;
  operator_id: number;
}

export interface MilkyEventMap {
  message_receive: MilkyIncomingMessage;
  message_recall: MilkyMessageRecallData;
  friend_request: MilkyFriendRequestData;
  group_join_request: MilkyGroupJoinRequestData;
  group_member_increase: MilkyGroupMemberIncreaseData;
  group_member_decrease: MilkyGroupMemberDecreaseData;
  group_nudge: MilkyGroupNudgeData;
  bot_offline: MilkyBotOfflineData;
  group_admin_change: MilkyGroupAdminChangeData;
  group_mute: MilkyGroupMuteData;
  group_whole_mute: MilkyGroupWholeMuteData;
  group_name_change: MilkyGroupNameChangeData;
}

export type MilkyEventType = keyof MilkyEventMap;

export interface MilkyEventEnvelope<TType extends MilkyEventType = MilkyEventType> {
  time: number;
  self_id: number;
  event_type: TType;
  data: MilkyEventMap[TType];
}

// ---------------------------------------------------------------------------
// API envelope & errors
// ---------------------------------------------------------------------------

export type MilkyApiResponse<T = unknown> =
  | {
      status: "ok";
      retcode: 0;
      data: T;
    }
  | {
      status: "failed";
      retcode: number;
      message: string;
    };

export class MilkyError extends Error {
  public readonly retcode: number;
  public readonly statusCode: number;

  constructor(message: string, retcode = -500, statusCode = 500) {
    super(message);
    this.name = "MilkyError";
    this.retcode = retcode;
    this.statusCode = statusCode;
  }
}

export interface MilkyPluginConfig extends Record<string, unknown> {
  /** Optional list of HTTP webhook endpoints receiving Milky v1.3.0 event JSON. */
  webhookUrls?: string[];
  /** Timeout per webhook HTTP request in milliseconds (default: 5000). */
  webhookTimeoutMs?: number;
  /** Maximum retry attempts after a failed webhook POST (default: 2). */
  webhookMaxRetries?: number;
  /** Base retry backoff in milliseconds (default: 100). */
  webhookRetryDelayMs?: number;
  /** Implementation display name reported by `get_impl_info`. */
  implName?: string;
  /** Implementation version reported by `get_impl_info`. */
  implVersion?: string;
  /** SSE keepalive comment interval in milliseconds (default: 15000). */
  ssePingIntervalMs?: number;
  /** Max buffered bytes allowed for an SSE client before dropping (default: 1 MiB). */
  sseMaxBufferedBytes?: number;
  /** Optional WS ping interval in milliseconds when host transport supports ping() (default: 30000). */
  wsPingIntervalMs?: number;
  /** Max buffered bytes allowed for a WS client before dropping (default: 4 MiB). */
  wsMaxBufferedBytes?: number;
}

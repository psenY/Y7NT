/**
 * Out-of-process Named-Pipe / Unix Domain Socket daemon contracts for Y7NT (E1).
 *
 * Pure zero-dependency contracts (zero Node imports) so both host, daemon,
 * bridge, CLI, and test suites share a single wire specification.
 */

import type { RuntimeMode } from "./context";

/** Binary framing magic byte for UTF-8 JSON control/RPC/event messages. */
export const FRAME_JSON = 0x01 as const;
/** Binary framing magic byte for raw zero-Base64 binary payloads (`Buffer` / `Uint8Array`). */
export const FRAME_BINARY = 0x02 as const;
/** Binary framing magic byte for large-file reference descriptors (`DaemonFileRef`). */
export const FRAME_FILE_REF = 0x03 as const;

export type DaemonFrameType =
  | typeof FRAME_JSON
  | typeof FRAME_BINARY
  | typeof FRAME_FILE_REF;

/** Fixed wire header size in bytes: `[1B type][4B uint32BE metaLen][4B uint32BE bodyLen]`. */
export const DAEMON_FRAME_HEADER_SIZE = 9;

/** Default maximum single-frame payload limit (32 MiB) for DoS protection. */
export const DAEMON_DEFAULT_MAX_FRAME_BYTES = 32 * 1024 * 1024;

/** State file written atomically under `<profile>/configs/y7nt-daemon.json`. */
export const DAEMON_STATE_FILENAME = "y7nt-daemon.json";

/** Protocol version spoken between thin in-QQ bridges, CLI, and the Y7NT daemon. */
export const DAEMON_PROTOCOL_VERSION = 1;

/** Reference descriptor for huge media files transferred without copying bytes through pipes. */
export interface DaemonFileRef {
  /** Absolute filesystem path to the media file. */
  path: string;
  /** File size in bytes. */
  size: number;
  /** Optional MIME content type (e.g. "image/png", "video/mp4"). */
  mime?: string;
  /** Optional lowercase hex SHA-256 digest for integrity verification. */
  sha256?: string;
}

/** Resolved local IPC transport endpoint for the daemon. */
export interface DaemonEndpoint {
  /** OS transport type: Windows Named Pipe or POSIX Unix Domain Socket. */
  transport: "pipe" | "unix";
  /** Full pipe path (e.g. `\\.\pipe\y7nt-daemon-<hash>`) or UDS socket path. */
  path: string;
  /** Normalized absolute profile root owning this daemon instance. */
  profileRoot: string;
  /** Absolute path to the daemon state JSON file. */
  statePath: string;
}

/** Descriptor for a single connected QQNT thin bridge instance. */
export interface BridgeInstanceInfo {
  /** Unique bridge connection identifier assigned by the bridge or daemon. */
  instanceId: string;
  /** OS process ID of the connected QQNT process. */
  pid: number;
  /** Logged-in QQ UIN, if known. */
  uin?: string;
  /** Logged-in NTQQ UID, if known. */
  uid?: string;
  /** Logged-in account display nickname, if known. */
  nick?: string;
  /** Bridge runtime mode ("gui" or "headless"). */
  mode: RuntimeMode;
  /** ISO-8601 timestamp when the bridge completed handshake. */
  connectedAt: string;
  /** Epoch milliseconds when the last heartbeat/message was received. */
  lastHeartbeat: number;
  /** Declared capabilities (e.g. `["native", "ipc", "binary", "file-ref"]`). */
  capabilities: string[];
  /** Optional list of currently available kernel service names reported by the bridge. */
  services?: string[];
}

/** Structured error returned inside a `DaemonRpcResponse`. */
export interface DaemonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

/** RPC request envelope exchanged over `FRAME_JSON`, `FRAME_BINARY`, or `FRAME_FILE_REF`. */
export interface DaemonRpcRequest {
  /** Correlation identifier unique per sender connection. */
  id: string;
  /** RPC method name (e.g. `native.invoke`, `native.getLoginInfo`, `ipc.emit`, `bridge.ping`). */
  method: string;
  /** Optional structured parameters. */
  params?: Record<string, unknown>;
  /** Optional explicit target QQ bridge instance ID. */
  targetInstanceId?: string;
  /** Optional target QQ UIN used for routing when multiple QQ instances are connected. */
  targetUin?: string;
  /** Optional caller timeout hint in milliseconds. */
  timeoutMs?: number;
}

/** RPC response envelope matched to a request by `id`. */
export interface DaemonRpcResponse {
  /** Correlation identifier matching the originating request. */
  id: string;
  /** True on success, false when `error` is populated. */
  ok: boolean;
  /** Result payload on success. */
  result?: unknown;
  /** Structured error payload on failure. */
  error?: DaemonRpcError;
}

/** Push event envelope broadcast between bridge and daemon (one-way, no response). */
export interface DaemonEvent {
  /** Event name (e.g. `native.event`, `native.login`, `native.logout`, `ipc.event`, `daemon.pluginReloaded`). */
  event: string;
  /** Originating QQ bridge instance ID, if emitted by a bridge. */
  instanceId?: string;
  /** Originating QQ UIN, if known. */
  uin?: string;
  /** Epoch milliseconds timestamp. */
  timestamp: number;
  /** Optional event payload. */
  payload?: unknown;
  /** Optional raw zero-Base64 binary body carried alongside `FRAME_BINARY`. */
  body?: Uint8Array;
  /** Optional large-file reference carried alongside `FRAME_FILE_REF`. */
  fileRef?: DaemonFileRef;
  /** Optional correlation identifier for tracing across bridge/daemon boundaries. */
  correlationId?: string;
}

/** Public daemon status payload (strictly omits handshake/Bearer tokens). */
export interface DaemonStatus {
  running: boolean;
  version: string;
  pid: number;
  startedAt: string;
  uptimeMs: number;
  endpoint: string;
  standalone: boolean;
  router?: {
    host: string;
    port: number;
    url: string;
  };
  hmr?: {
    host: string;
    port: number;
    url: string;
  };
  instances: BridgeInstanceInfo[];
  loadedPlugins: string[];
  milkyLoaded: boolean;
}

/** Configuration options for `createY7NTDaemon`. */
export interface DaemonConfig {
  /** Profile root directory (defaults to resolved Y7NT profile). */
  profileRoot?: string;
  /** Explicit Named Pipe / UDS path override (useful for isolated tests). */
  pipePath?: string;
  /** Explicit state JSON file path override (defaults to `<profile>/configs/y7nt-daemon.json`). */
  statePath?: string;
  /** When true, daemon stays alive with zero connected bridges (default: false). */
  standalone?: boolean;
  /** Automatically exit when the last bridge disconnects and `!standalone`. */
  idleExit?: boolean;
  /** Grace period (ms) before idle exit fires (default: 5000). */
  idleExitMs?: number;
  /** Loopback host for the hosted Layer 3 HTTP/WS router (default: "127.0.0.1"). */
  routerHost?: string;
  /** Port for the hosted Layer 3 HTTP/WS router (default: 0 ephemeral). */
  routerPort?: number;
  /** Enable authenticated HMR WebSocket bridge inside the daemon (default: false). */
  enableHmr?: boolean;
  /** Port for the HMR bridge (default: 0 ephemeral). */
  hmrPort?: number;
  /** Auto-mount `@y7nt/bot-milky` inside the daemon (default: true). */
  enableMilky?: boolean;
  /** Auto-discover and load plugins from profile directory (default: false). */
  autoLoadPlugins?: boolean;
  /** Maximum frame size in bytes (default: 32 MiB). */
  maxFrameBytes?: number;
  /** Maximum JSON metadata header size in bytes per frame. */
  maxMetaBytes?: number;
  /** Maximum concurrent socket connections accepted by the daemon. */
  maxConnections?: number;
  /** Grace period (ms) before forceful daemon shutdown teardown. */
  shutdownTimeoutMs?: number;
  /** Optional allowlist of root directories permitted for `FRAME_FILE_REF` forwarding. */
  allowedFileRefRoots?: string[];
  /** Periodic heartbeat ping interval in milliseconds (default: 10000). */
  heartbeatIntervalMs?: number;
  /** Evict peer if silent longer than this duration in milliseconds (default: 30000). */
  heartbeatTimeoutMs?: number;
  /** Optional explicit CSPRNG handshake token override (otherwise generated automatically). */
  authToken?: string;
  /** Optional callback triggered when the daemon requests process exit (idle/shutdown). */
  onShutdownRequested?: (reason: "rpc" | "idle") => void;
  /** Optional log sink (never receives tokens). */
  onLog?: (level: "INFO" | "WARN" | "ERROR", message: string) => void;
}

/** On-disk state persisted atomically at `<profile>/configs/y7nt-daemon.json`. */
export interface DaemonStateFile {
  version: string;
  protocolVersion: number;
  pid: number;
  startedAt: string;
  pipePath: string;
  transport: "pipe" | "unix";
  token: string;
  standalone: boolean;
  router?: {
    host: string;
    port: number;
    url: string;
  };
  hmr?: {
    host: string;
    port: number;
    url: string;
  };
}

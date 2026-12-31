/**
 * Manifest vNext types and JSON Schema for Y7NT plugins.
 * Designed for Electron 40+ multi-mode (GUI + headless) hosts with
 * declarative service dependencies, privileged scheme merging, and
 * schema-driven settings UI.
 */

export type PluginMode = "gui" | "headless";

export type PluginPlatform = "win32" | "linux" | "darwin";

export type PluginSecurityProfile = "safe" | "bot";

export type PluginCategory =
  | "store"
  | "essentials"
  | "privacy"
  | "theme"
  | "devtools"
  | "utility"
  | "bot";

export const FORBIDDEN_PLUGIN_IPC_PREFIXES = [
  "y7nt:settings:",
  "y7nt:market:",
  "y7nt:ll:",
  "y7nt:plugin:",
  "y7nt:vnext:",
] as const;

export interface PluginIpcChannels {
  /** IPC invoke channels this plugin is allowed to call from its renderer context. */
  invoke?: string[];
  /** Main-to-renderer IPC event channels this plugin is allowed to subscribe to. */
  events?: string[];
}

/**
 * Returns true if `channel` is a valid plugin-scoped IPC channel name
 * (non-empty, <= 128 chars, no whitespace/control chars, and does not start
 * with any forbidden host prefix).
 */
export function isAllowedPluginIpcChannel(channel: string): boolean {
  if (typeof channel !== "string") return false;
  if (channel.length === 0 || channel.length > 128) return false;
  for (let i = 0; i < channel.length; i++) {
    const code = channel.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return false;
  }
  if (/\s/.test(channel)) return false;
  const lower = channel.toLowerCase();
  for (const prefix of FORBIDDEN_PLUGIN_IPC_PREFIXES) {
    if (lower.startsWith(prefix)) return false;
  }
  return true;
}

export type PermissionTier = "safe" | "elevated" | "kernel";

export const SAFE_PERMISSIONS = [
  "fs:plugin-data",
  "storage:global",
  "window:observe",
  "preload:register",
  "scheme:register",
  "ipc:observe",
] as const;

export const ELEVATED_PERMISSIONS = [
  "ipc:transform",
  "window:control",
  "network:external",
  "router:http",
  "router:ws",
  "storage:account",
] as const;

export const KERNEL_PERMISSIONS = [
  "native:read",
  "native:listener",
  "native:service",
] as const;

export interface PermissionDescription {
  tier: PermissionTier;
  label: string;
  description: string;
}

const SAFE_PERMISSION_SET: ReadonlySet<string> = new Set<string>(SAFE_PERMISSIONS);
const ELEVATED_PERMISSION_SET: ReadonlySet<string> = new Set<string>(ELEVATED_PERMISSIONS);
const KERNEL_PERMISSION_SET: ReadonlySet<string> = new Set<string>(KERNEL_PERMISSIONS);

const PERMISSION_DESCRIPTIONS: Readonly<Record<string, PermissionDescription>> = {
  // Tier 0: safe
  "fs:plugin-data": {
    tier: "safe",
    label: "插件私有数据",
    description: "读写该插件独立目录中的配置与数据文件。",
  },
  "storage:global": {
    tier: "safe",
    label: "全局存储",
    description: "在插件全局存储空间中保存非账号敏感设置。",
  },
  "window:observe": {
    tier: "safe",
    label: "观察窗口状态",
    description: "只读监听 QQ 窗口创建、销毁及基础属性变化。",
  },
  "preload:register": {
    tier: "safe",
    label: "注册预加载脚本",
    description: "向窗口上下文注册插件预加载脚本以扩展界面。",
  },
  "scheme:register": {
    tier: "safe",
    label: "注册自定义协议",
    description: "注册插件专属的 Electron 协议用于加载静态资源。",
  },
  "ipc:observe": {
    tier: "safe",
    label: "监听 IPC 事件",
    description: "只读观察渲染进程与主进程之间的 IPC 消息，不修改内容。",
  },
  // Tier 1: elevated
  "ipc:transform": {
    tier: "elevated",
    label: "修改 IPC 消息",
    description: "拦截并修改或阻断渲染进程与主进程之间的 IPC 消息。",
  },
  "window:control": {
    tier: "elevated",
    label: "控制窗口行为",
    description: "控制窗口置顶、显示、隐藏、尺寸与导航等行为。",
  },
  "network:external": {
    tier: "elevated",
    label: "外部网络访问",
    description: "向外部服务器发起 HTTP/HTTPS 或 WebSocket 网络请求。",
  },
  "router:http": {
    tier: "elevated",
    label: "本地 HTTP 路由",
    description: "在本地受保护的 Y7NT 路由服务上挂载 HTTP 接口。",
  },
  "router:ws": {
    tier: "elevated",
    label: "本地 WebSocket 路由",
    description: "在本地受保护的 Y7NT 路由服务上挂载 WebSocket 接口。",
  },
  "storage:account": {
    tier: "elevated",
    label: "账号隔离存储",
    description: "访问并持久化当前登录账号专属的隔离数据。",
  },
  // Tier 2: kernel
  "native:read": {
    tier: "kernel",
    label: "内核只读访问",
    description: "读取 QQNT 原生内核对象与会话信息，需要重启后生效。",
  },
  "native:listener": {
    tier: "kernel",
    label: "内核事件监听",
    description: "挂载原生内核事件监听器以接收底层消息与状态回调，需要重启后生效。",
  },
  "native:service": {
    tier: "kernel",
    label: "内核服务调用",
    description: "调用 QQNT 原生内核服务接口（如消息收发等高权限操作），需要重启后生效。",
  },
};

export const PERMISSION_TIER_LABELS: Readonly<Record<PermissionTier, string>> = {
  safe: "标准权限（无需额外授权）",
  elevated: "扩展权限（需确认）",
  kernel: "内核权限（高风险，需重启）",
};

/**
 * Classifies a permission string into its 3-tier security level.
 * Unknown custom permissions fail-safe to `"elevated"` so they require explicit approval.
 */
export function classifyPermissionTier(perm: string): PermissionTier {
  if (KERNEL_PERMISSION_SET.has(perm)) return "kernel";
  if (SAFE_PERMISSION_SET.has(perm)) return "safe";
  if (ELEVATED_PERMISSION_SET.has(perm)) return "elevated";
  return "elevated";
}

/**
 * Returns the tier and localized Chinese label/description for a permission.
 */
export function getPermissionDescription(perm: string): PermissionDescription {
  const known = Object.prototype.hasOwnProperty.call(PERMISSION_DESCRIPTIONS, perm)
    ? PERMISSION_DESCRIPTIONS[perm]
    : undefined;
  if (known) {
    return { ...known };
  }
  const tier = classifyPermissionTier(perm);
  return {
    tier,
    label: `自定义权限 (${perm})`,
    description: `插件声明的自定义权限 "${perm}"，按受限权限处理，需要用户授权后才能启用。`,
  };
}

/**
 * Returns all non-safe (Tier 1 elevated / Tier 2 kernel) permissions required by a manifest.
 * If `manifest.securityProfile === "bot"` and no kernel permission is explicitly declared,
 * `"native:service"` is appended so bot-profile plugins always require kernel approval.
 */
export function getRequiredApprovalPermissions(manifest: ManifestVNext): string[] {
  const required = new Set<string>();
  let hasKernel = false;
  for (const perm of manifest.permissions ?? []) {
    const tier = classifyPermissionTier(perm);
    if (tier === "kernel") {
      hasKernel = true;
      required.add(perm);
    } else if (tier === "elevated") {
      required.add(perm);
    }
  }
  if (manifest.securityProfile === "bot" && !hasKernel) {
    required.add("native:service");
  }
  return [...required];
}

/**
 * Returns the highest security tier required by a manifest.
 */
export function classifyManifestTier(manifest: ManifestVNext): PermissionTier {
  if (manifest.securityProfile === "bot") {
    return "kernel";
  }
  let highest: PermissionTier = "safe";
  for (const perm of manifest.permissions ?? []) {
    const tier = classifyPermissionTier(perm);
    if (tier === "kernel") return "kernel";
    if (tier === "elevated") highest = "elevated";
  }
  return highest;
}

export type PluginPermission =
  | "ipc:observe"
  | "ipc:transform"
  | "native:read"
  | "native:listener"
  | "native:service"
  | "preload:register"
  | "scheme:register"
  | "window:observe"
  | "window:control"
  | "router:http"
  | "router:ws"
  | "storage:global"
  | "storage:account"
  | "fs:plugin-data"
  | "network:external"
  | (string & {});

export interface PluginEnginesSpec {
  /** Semver range for Y7NT host runtime (e.g. ">=0.1.0"). */
  y7nt: string;
  /** Optional Node.js semver range (e.g. ">=22.0.0"). */
  node?: string;
  /** Optional Electron semver range (e.g. ">=40.0.0"). */
  electron?: string;
  /** Optional QQNT version range or list. */
  qqnt?: string;
}

export interface PluginEntryPoints {
  /** Main-process entrypoint (relative to plugin root). */
  main?: string;
  /** Preload script entrypoint (relative to plugin root). */
  preload?: string;
  /** Renderer entrypoint (relative to plugin root). */
  renderer?: string;
}

export interface ManifestSchemePrivileges {
  standard?: boolean;
  secure?: boolean;
  bypassCSP?: boolean;
  allowServiceWorkers?: boolean;
  supportFetchAPI?: boolean;
  corsEnabled?: boolean;
  stream?: boolean;
  codeCache?: boolean;
}

export interface ManifestSchemeSpec {
  scheme: string;
  privileges: ManifestSchemePrivileges;
}

export interface PluginServicesSpec {
  /** Service identifiers exported by this plugin. */
  provides?: string[];
  /** Hard service dependencies; plugin will not activate until satisfied. */
  required?: string[];
  /** Optional service dependencies; passed if available at activation. */
  optional?: string[];
}

export interface PluginConfigFieldSchema {
  type: "boolean" | "string" | "number" | "integer" | "enum" | "array" | "object";
  title?: string;
  description?: string;
  default?: unknown;
  secret?: boolean;
  enum?: Array<string | number | boolean>;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  items?: PluginConfigFieldSchema;
  properties?: Record<string, PluginConfigFieldSchema>;
}

export interface ManifestVNext {
  /** Schema identifier; 2+ denotes Manifest vNext. */
  manifestVersion?: 2;
  /** Unique reverse-domain or kebab-case plugin identifier. */
  id: string;
  /** Human-readable display name. */
  name: string;
  /** Semantic version string. */
  version: string;
  /** Optional short description. */
  description?: string;
  /** Optional author metadata. */
  author?: string | { name: string; url?: string; email?: string };
  /** Optional SPDX license identifier. */
  license?: string;
  /** Optional homepage / repository URL. */
  homepage?: string;
  /** Runtime compatibility constraints. */
  engines: PluginEnginesSpec;
  /** Supported host runtime modes. */
  mode: PluginMode[];
  /** Supported operating systems. */
  platforms: PluginPlatform[];
  /** Process entrypoints relative to the plugin directory. */
  entry: PluginEntryPoints;
  /** Custom Electron protocol schemes merged pre-ready by the host. */
  schemes?: ManifestSchemeSpec[];
  /** Requested host capabilities / permissions. */
  permissions?: PluginPermission[];
  /** Declarative IPC channel allowlist for the host-managed scoped renderer bridge. */
  ipcChannels?: PluginIpcChannels;
  /** Service dependency graph declarations. */
  services?: PluginServicesSpec;
  /** Declarative configuration schema rendered by the host settings UI. */
  configSchema?: Record<string, PluginConfigFieldSchema>;
  /** Optional security profile required by this plugin ("safe" | "bot"). */
  securityProfile?: PluginSecurityProfile;
  /** Optional list of legacy or competing plugin IDs/slugs replaced by this plugin. */
  replaces?: string[];
  /** Optional catalog category for settings and marketplace grouping. */
  category?: PluginCategory;
  /** Optional safe relative path to a plugin icon inside the plugin directory. */
  icon?: string;
}

/**
 * Standard JSON Schema (Draft 2020-12) describing Manifest vNext.
 * Zero external runtime validator dependencies required.
 */
export const MANIFEST_VNEXT_JSON_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://y7nt.dev/schemas/manifest-vnext.schema.json",
  title: "Y7NT Plugin Manifest vNext",
  type: "object",
  additionalProperties: false,
  required: ["id", "name", "version", "engines", "mode", "platforms", "entry"],
  properties: {
    manifestVersion: { type: "integer", const: 2 },
    id: {
      type: "string",
      pattern: "^[a-z0-9][a-z0-9._-]{0,127}$",
      description: "Unique kebab-case or reverse-domain plugin identifier.",
    },
    name: { type: "string", minLength: 1, maxLength: 128 },
    version: {
      type: "string",
      pattern:
        "^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-((?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\\.(?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\\+([0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*))?$",
    },
    description: { type: "string", maxLength: 512 },
    author: {
      oneOf: [
        { type: "string", minLength: 1 },
        {
          type: "object",
          additionalProperties: false,
          required: ["name"],
          properties: {
            name: { type: "string", minLength: 1 },
            url: { type: "string" },
            email: { type: "string" },
          },
        },
      ],
    },
    license: { type: "string" },
    homepage: { type: "string" },
    engines: {
      type: "object",
      additionalProperties: false,
      required: ["y7nt"],
      properties: {
        y7nt: { type: "string", minLength: 1 },
        node: { type: "string", minLength: 1 },
        electron: { type: "string", minLength: 1 },
        qqnt: { type: "string", minLength: 1 },
      },
    },
    mode: {
      type: "array",
      minItems: 1,
      uniqueItems: true,
      items: { type: "string", enum: ["gui", "headless"] },
    },
    platforms: {
      type: "array",
      minItems: 1,
      uniqueItems: true,
      items: { type: "string", enum: ["win32", "linux", "darwin"] },
    },
    entry: {
      type: "object",
      additionalProperties: false,
      minProperties: 1,
      properties: {
        main: { type: "string", minLength: 1 },
        preload: { type: "string", minLength: 1 },
        renderer: { type: "string", minLength: 1 },
      },
    },
    schemes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["scheme", "privileges"],
        properties: {
          scheme: {
            type: "string",
            pattern: "^[a-z][a-z0-9+.-]*$",
          },
          privileges: {
            type: "object",
            additionalProperties: false,
            properties: {
              standard: { type: "boolean" },
              secure: { type: "boolean" },
              bypassCSP: { type: "boolean" },
              allowServiceWorkers: { type: "boolean" },
              supportFetchAPI: { type: "boolean" },
              corsEnabled: { type: "boolean" },
              stream: { type: "boolean" },
              codeCache: { type: "boolean" },
            },
          },
        },
      },
    },
    permissions: {
      type: "array",
      uniqueItems: true,
      items: { type: "string", minLength: 1 },
    },
    ipcChannels: {
      type: "object",
      additionalProperties: false,
      description: "Declarative IPC channel allowlist for preload-free vNext renderer plugins.",
      properties: {
        invoke: {
          type: "array",
          uniqueItems: true,
          items: { type: "string", minLength: 1, maxLength: 128 },
        },
        events: {
          type: "array",
          uniqueItems: true,
          items: { type: "string", minLength: 1, maxLength: 128 },
        },
      },
    },
    services: {
      type: "object",
      additionalProperties: false,
      properties: {
        provides: {
          type: "array",
          uniqueItems: true,
          items: { type: "string", minLength: 1 },
        },
        required: {
          type: "array",
          uniqueItems: true,
          items: { type: "string", minLength: 1 },
        },
        optional: {
          type: "array",
          uniqueItems: true,
          items: { type: "string", minLength: 1 },
        },
      },
    },
    configSchema: {
      type: "object",
      description: "Declarative per-field configuration schema rendered by the host settings UI.",
      additionalProperties: {
        type: "object",
        additionalProperties: false,
        required: ["type"],
        properties: {
          type: {
            type: "string",
            enum: ["boolean", "string", "number", "integer", "enum", "array", "object"],
            description: "Field value type ('enum' denotes a discrete choice field in Y7NT settings UI).",
          },
          title: { type: "string", description: "Human-readable field label." },
          description: { type: "string", description: "Optional helper text shown below the control." },
          default: { description: "Default value used when no user override is stored." },
          secret: { type: "boolean", description: "Mask value in UI and redact from diagnostic exports." },
          enum: { type: "array", description: "Allowed discrete values for enum fields." },
          minimum: { type: "number", description: "Inclusive lower bound for numeric values." },
          maximum: { type: "number", description: "Inclusive upper bound for numeric values." },
          minLength: { type: "integer", minimum: 0, description: "Minimum length for string values." },
          maxLength: { type: "integer", minimum: 0, description: "Maximum length for string values." },
          pattern: { type: "string", description: "Regular expression pattern for string values." },
          items: { type: "object", description: "Nested schema for array elements." },
          properties: { type: "object", description: "Nested schemas for object properties." },
        },
      },
    },
    securityProfile: {
      type: "string",
      enum: ["safe", "bot"],
      description: 'Required security profile ("safe" or "bot").',
    },
    replaces: {
      type: "array",
      uniqueItems: true,
      items: {
        type: "string",
        pattern: "^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$",
      },
      description: "Optional list of legacy or competing plugin IDs/slugs replaced by this plugin.",
    },
    category: {
      type: "string",
      enum: ["store", "essentials", "privacy", "theme", "devtools", "utility", "bot"],
      description: "Optional plugin category for settings and marketplace grouping.",
    },
    icon: {
      type: "string",
      minLength: 1,
      maxLength: 256,
      description: "Optional safe relative path to a plugin icon inside the plugin directory.",
    },
  },
} as const;

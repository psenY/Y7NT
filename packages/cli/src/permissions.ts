/**
 * 3-tier permission model & atomic grant store helpers for `@y7nt/cli`.
 *
 * Matches `@y7nt/sdk` & `PermissionManager` schema (`<profile>/configs/y7nt-permissions.json`)
 * with zero external runtime dependencies.
 */

import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { resolveProfile } from "@y7nt/core/boot";

export const Y7NT_PERMISSIONS_FILENAME = "y7nt-permissions.json";

export type PermissionTier = "safe" | "elevated" | "kernel" | "v4-legacy";
export type PermissionApprovalStatus =
  | "approved"
  | "pending-approval"
  | "pending-reapproval"
  | "not-applicable";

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

const SAFE_SET = new Set<string>(SAFE_PERMISSIONS);
const ELEVATED_SET = new Set<string>(ELEVATED_PERMISSIONS);
const KERNEL_SET = new Set<string>(KERNEL_PERMISSIONS);
const FORBIDDEN_IDS = new Set(["__proto__", "constructor", "prototype", ".", ".."]);
const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

const PERMISSION_META: Readonly<
  Record<string, { tier: PermissionTier; label: string; description: string }>
> = {
  "fs:plugin-data": {
    tier: "safe",
    label: "插件数据目录",
    description: "读写该插件自身的数据目录",
  },
  "storage:global": {
    tier: "safe",
    label: "全局配置存储",
    description: "读写插件非账号隔离的全局配置",
  },
  "window:observe": {
    tier: "safe",
    label: "窗口观察",
    description: "监听 QQ 窗口创建与生命周期事件（只读）",
  },
  "preload:register": {
    tier: "safe",
    label: "Preload 注册",
    description: "向渲染进程注入受限 preload 脚本",
  },
  "scheme:register": {
    tier: "safe",
    label: "自定义协议",
    description: "注册隔离的自定义资源协议",
  },
  "ipc:observe": {
    tier: "safe",
    label: "IPC 观察",
    description: "只读观察 IPC 消息事件",
  },
  "ipc:transform": {
    tier: "elevated",
    label: "IPC 修改/拦截",
    description: "拦截并修改 QQ 渲染进程与主进程之间的 IPC 消息",
  },
  "window:control": {
    tier: "elevated",
    label: "窗口控制",
    description: "调整 QQ 窗口属性（置顶、尺寸、样式等）",
  },
  "network:external": {
    tier: "elevated",
    label: "外部网络访问",
    description: "向第三方外部地址发起 HTTP/WS 请求",
  },
  "router:http": {
    tier: "elevated",
    label: "本地 HTTP 路由",
    description: "在本地 Router 暴露受 Bearer Token 保护的 HTTP API",
  },
  "router:ws": {
    tier: "elevated",
    label: "本地 WebSocket 路由",
    description: "在本地 Router 暴露 WebSocket 事件推送或交互通道",
  },
  "storage:account": {
    tier: "elevated",
    label: "账号隔离存储",
    description: "按当前登录账号（UIN/UID 哈希）隔离读写数据",
  },
  "native:read": {
    tier: "kernel",
    label: "内核只读访问",
    description: "读取底层 wrapper.node 内核信息与状态（需显式内核授权）",
  },
  "native:listener": {
    tier: "kernel",
    label: "内核事件监听",
    description: "挂载底层内核事件监听器以接收消息与通知（高风险）",
  },
  "native:service": {
    tier: "kernel",
    label: "内核服务调用",
    description: "调用底层内核服务接口（如发送消息、Bot 协议动作，最高风险）",
  },
};

export interface PermissionGrantRecord {
  granted: string[];
  grantedVersion: string;
  grantedAt: string;
  updatedAt: string;
  revokedAt?: string;
}

export interface PermissionsStoreFile {
  schemaVersion: 1;
  grants: Record<string, PermissionGrantRecord>;
}

export interface PermissionEvaluation {
  tier: PermissionTier;
  status: PermissionApprovalStatus;
  required: string[];
  granted: string[];
  missing: string[];
  addedSinceGrant: string[];
}

export interface PluginPermissionsReport extends PermissionEvaluation {
  id: string;
  name: string;
  version: string;
  pluginFormat: "vnext" | "v4" | "unknown";
  securityProfile: "safe" | "bot";
  storePath: string;
  grantedVersion?: string;
  updatedAt?: string;
  revokedAt?: string;
  descriptions: Array<{
    permission: string;
    tier: PermissionTier;
    label: string;
    description: string;
    granted: boolean;
  }>;
}

export interface PermissionMutationResult {
  ok: true;
  action: "granted" | "revoked";
  id: string;
  tier: PermissionTier;
  changedPermissions: string[];
  granted: string[];
  storePath: string;
  requiresRestart: boolean;
  warning?: string;
}

export interface PermissionGrantSummary {
  totalGrantedPlugins: number;
  elevatedGrants: number;
  kernelGrants: number;
  kernelGrantIds: string[];
}

export function isSafePermissionPluginId(id: string): boolean {
  if (!id || typeof id !== "string") return false;
  const trimmed = id.trim();
  if (!trimmed || FORBIDDEN_IDS.has(trimmed)) return false;
  if (trimmed.includes("..") || trimmed.includes("/") || trimmed.includes("\\") || trimmed.includes("\0")) {
    return false;
  }
  return SAFE_ID_RE.test(trimmed);
}

function assertSafeId(id: string): string {
  const trimmed = String(id ?? "").trim();
  if (!isSafePermissionPluginId(trimmed)) {
    throw new Error(`Invalid or unsafe plugin id "${id}".`);
  }
  return trimmed;
}

export function classifyPermissionTier(perm: string): PermissionTier {
  if (KERNEL_SET.has(perm)) return "kernel";
  if (SAFE_SET.has(perm)) return "safe";
  if (ELEVATED_SET.has(perm)) return "elevated";
  // Unknown custom permissions fail safe to elevated (Tier 1)
  return "elevated";
}

export function getPermissionDescription(perm: string): {
  tier: PermissionTier;
  label: string;
  description: string;
} {
  const meta = PERMISSION_META[perm];
  if (meta) return meta;
  return {
    tier: classifyPermissionTier(perm),
    label: perm,
    description: "插件声明的自定义扩展权限，需确认后启用",
  };
}

export function getRequiredApprovalPermissions(
  manifest: Readonly<Record<string, unknown>>,
): string[] {
  const rawPerms = Array.isArray(manifest.permissions)
    ? manifest.permissions.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
    : [];
  const required = new Set<string>();
  for (const p of rawPerms) {
    const perm = p.trim();
    if (classifyPermissionTier(perm) !== "safe") {
      required.add(perm);
    }
  }
  if (manifest.securityProfile === "bot") {
    let hasKernel = false;
    for (const p of required) {
      if (classifyPermissionTier(p) === "kernel") {
        hasKernel = true;
        break;
      }
    }
    if (!hasKernel) {
      required.add("native:service");
    }
  }
  return [...required];
}

export function classifyManifestTier(
  manifest: Readonly<Record<string, unknown>>,
): PermissionTier {
  if (manifest.securityProfile === "bot") return "kernel";
  const perms = getRequiredApprovalPermissions(manifest);
  let tier: PermissionTier = "safe";
  for (const p of perms) {
    const pt = classifyPermissionTier(p);
    if (pt === "kernel") return "kernel";
    if (pt === "elevated") tier = "elevated";
  }
  return tier;
}

export function getPermissionsFilePath(profileRoot: string): string {
  return join(profileRoot, "configs", Y7NT_PERMISSIONS_FILENAME);
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(
    dir,
    `.${basename(filePath)}.y7nt-tmp-${process.pid}-${randomBytes(4).toString("hex")}`,
  );
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  try {
    renameSync(tmpPath, filePath);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

export function readPermissionsStore(profileRoot: string): PermissionsStoreFile {
  const filePath = getPermissionsFilePath(profileRoot);
  if (!existsSync(filePath)) {
    return { schemaVersion: 1, grants: {} };
  }
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { schemaVersion: 1, grants: {} };
    }
    const obj = raw as { grants?: unknown };
    const grants: Record<string, PermissionGrantRecord> = {};
    if (obj.grants && typeof obj.grants === "object" && !Array.isArray(obj.grants)) {
      for (const [k, v] of Object.entries(obj.grants as Record<string, unknown>)) {
        if (!isSafePermissionPluginId(k)) continue;
        if (!v || typeof v !== "object" || Array.isArray(v)) continue;
        const rec = v as Partial<PermissionGrantRecord>;
        grants[k] = {
          granted: Array.isArray(rec.granted)
            ? [...new Set(rec.granted.filter((p): p is string => typeof p === "string" && p.trim().length > 0))]
            : [],
          grantedVersion: typeof rec.grantedVersion === "string" ? rec.grantedVersion : "0.0.0",
          grantedAt: typeof rec.grantedAt === "string" ? rec.grantedAt : "",
          updatedAt: typeof rec.updatedAt === "string" ? rec.updatedAt : "",
          ...(typeof rec.revokedAt === "string" ? { revokedAt: rec.revokedAt } : {}),
        };
      }
    }
    return { schemaVersion: 1, grants };
  } catch {
    return { schemaVersion: 1, grants: {} };
  }
}

export function evaluateManifestPermissions(
  pluginId: string,
  manifest: Readonly<Record<string, unknown>>,
  store: PermissionsStoreFile,
): PermissionEvaluation {
  const tier = classifyManifestTier(manifest);
  const required = getRequiredApprovalPermissions(manifest);
  const rec = Object.prototype.hasOwnProperty.call(store.grants, pluginId)
    ? store.grants[pluginId]
    : undefined;
  const granted = rec ? [...rec.granted] : [];
  if (tier === "safe" || required.length === 0) {
    return {
      tier: "safe",
      status: "approved",
      required: [],
      granted,
      missing: [],
      addedSinceGrant: [],
    };
  }
  const grantedSet = new Set(granted);
  const missing = required.filter((p) => !grantedSet.has(p));
  if (missing.length === 0) {
    return {
      tier,
      status: "approved",
      required,
      granted,
      missing: [],
      addedSinceGrant: [],
    };
  }
  const hasRemainingGrant = Boolean(rec && rec.granted.length > 0);
  if (hasRemainingGrant) {
    return {
      tier,
      status: "pending-reapproval",
      required,
      granted,
      missing,
      addedSinceGrant: missing,
    };
  }
  return {
    tier,
    status: "pending-approval",
    required,
    granted,
    missing,
    addedSinceGrant: [],
  };
}

function findInstalledManifest(
  pluginsDir: string,
  pluginId: string,
): { manifest: Record<string, unknown>; dir: string } | undefined {
  const directPath = join(pluginsDir, pluginId, "manifest.json");
  if (existsSync(directPath)) {
    try {
      const parsed = JSON.parse(readFileSync(directPath, "utf8")) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return { manifest: parsed as Record<string, unknown>, dir: join(pluginsDir, pluginId) };
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function getPluginPermissions(
  id: string,
  options: {
    profile?: string;
    env?: Readonly<Record<string, string | undefined>>;
  } = {},
): PluginPermissionsReport {
  const safeId = assertSafeId(id);
  const profile = resolveProfile({
    env: options.env ?? process.env,
    overrideRoot: options.profile,
  });
  const storePath = getPermissionsFilePath(profile.root);
  const store = readPermissionsStore(profile.root);
  const found = findInstalledManifest(profile.plugins, safeId);
  if (!found) {
    throw new Error(`Plugin "${safeId}" not found in ${profile.plugins}`);
  }
  const m = found.manifest;
  const pluginFormat: "vnext" | "v4" | "unknown" =
    m.manifestVersion === 2 ? "vnext" : m.manifest_version === 4 ? "v4" : "unknown";
  const evalRes =
    pluginFormat === "vnext"
      ? evaluateManifestPermissions(safeId, m, store)
      : {
          tier: "v4-legacy" as PermissionTier,
          status: "not-applicable" as PermissionApprovalStatus,
          required: [],
          granted: store.grants[safeId]?.granted ?? [],
          missing: [],
          addedSinceGrant: [],
        };
  const rec = store.grants[safeId];
  const grantedSet = new Set(evalRes.granted);
  const allPerms = [...new Set([...evalRes.required, ...evalRes.granted])];
  return {
    id: safeId,
    name: typeof m.name === "string" && m.name.trim() ? m.name.trim() : safeId,
    version: typeof m.version === "string" && m.version.trim() ? m.version.trim() : "0.0.0",
    pluginFormat,
    securityProfile: m.securityProfile === "bot" ? "bot" : "safe",
    storePath,
    ...(rec?.grantedVersion ? { grantedVersion: rec.grantedVersion } : {}),
    ...(rec?.updatedAt ? { updatedAt: rec.updatedAt } : {}),
    ...(rec?.revokedAt ? { revokedAt: rec.revokedAt } : {}),
    ...evalRes,
    descriptions: allPerms.map((permission) => {
      const meta = getPermissionDescription(permission);
      return {
        permission,
        tier: meta.tier,
        label: meta.label,
        description: meta.description,
        granted: grantedSet.has(permission),
      };
    }),
  };
}

export function grantPluginPermissions(
  id: string,
  options: {
    profile?: string;
    env?: Readonly<Record<string, string | undefined>>;
    all?: boolean;
    perm?: string;
  } = {},
): PermissionMutationResult {
  const safeId = assertSafeId(id);
  const profile = resolveProfile({
    env: options.env ?? process.env,
    overrideRoot: options.profile,
  });
  const storePath = getPermissionsFilePath(profile.root);
  const store = readPermissionsStore(profile.root);
  const found = findInstalledManifest(profile.plugins, safeId);
  if (!found) {
    throw new Error(`Plugin "${safeId}" not found in ${profile.plugins}`);
  }
  const m = found.manifest;
  const required = getRequiredApprovalPermissions(m);
  const version =
    typeof m.version === "string" && m.version.trim() ? m.version.trim() : "0.0.0";

  let toGrant: string[];
  if (options.perm && options.perm.trim()) {
    toGrant = [options.perm.trim()];
  } else {
    toGrant = required;
  }

  const prev = store.grants[safeId];
  if (toGrant.length === 0) {
    const existing = prev?.granted ?? [];
    let currentTier: PermissionTier = "safe";
    for (const p of existing) {
      const pt = classifyPermissionTier(p);
      if (pt === "kernel") {
        currentTier = "kernel";
        break;
      }
      if (pt === "elevated") currentTier = "elevated";
    }
    return {
      ok: true,
      action: "granted",
      id: safeId,
      tier: currentTier,
      changedPermissions: [],
      granted: existing,
      storePath,
      requiresRestart: false,
    };
  }

  const merged = [...new Set([...(prev?.granted ?? []), ...toGrant])];
  const now = new Date().toISOString();
  store.grants[safeId] = {
    granted: merged,
    grantedVersion: version,
    grantedAt: prev?.grantedAt || now,
    updatedAt: now,
  };
  atomicWriteJson(storePath, store);

  let tier: PermissionTier = "safe";
  for (const p of merged) {
    const pt = classifyPermissionTier(p);
    if (pt === "kernel") {
      tier = "kernel";
      break;
    }
    if (pt === "elevated") tier = "elevated";
  }

  const hasKernel = toGrant.some((p) => classifyPermissionTier(p) === "kernel");
  const warning = hasKernel
    ? "WARNING: Tier 2 KERNEL permission granted (allows wrapper.node / Bot kernel access). Restart QQ for selective kernel activation to take effect."
    : undefined;

  return {
    ok: true,
    action: "granted",
    id: safeId,
    tier,
    changedPermissions: toGrant,
    granted: merged,
    storePath,
    requiresRestart: true,
    ...(warning ? { warning } : {}),
  };
}

export function revokePluginPermissions(
  id: string,
  options: {
    profile?: string;
    env?: Readonly<Record<string, string | undefined>>;
    all?: boolean;
    perm?: string;
  } = {},
): PermissionMutationResult {
  const safeId = assertSafeId(id);
  const profile = resolveProfile({
    env: options.env ?? process.env,
    overrideRoot: options.profile,
  });
  const storePath = getPermissionsFilePath(profile.root);
  const store = readPermissionsStore(profile.root);
  const prev = store.grants[safeId];
  const found = findInstalledManifest(profile.plugins, safeId);
  const now = new Date().toISOString();

  if (!prev) {
    if (!found) {
      throw new Error(
        `Plugin "${safeId}" not found in ${profile.plugins} and has no stored permission grants.`,
      );
    }
    return {
      ok: true,
      action: "revoked",
      id: safeId,
      tier:
        found.manifest.manifestVersion === 2
          ? classifyManifestTier(found.manifest)
          : "v4-legacy",
      changedPermissions: [],
      granted: [],
      storePath,
      requiresRestart: false,
    };
  }

  let removed: string[];
  let remaining: string[];
  if (options.perm && options.perm.trim() && !options.all) {
    const target = options.perm.trim();
    removed = prev.granted.filter((p) => p === target);
    remaining = prev.granted.filter((p) => p !== target);
  } else {
    removed = [...prev.granted];
    remaining = [];
  }

  store.grants[safeId] = {
    granted: remaining,
    grantedVersion: prev.grantedVersion,
    grantedAt: prev.grantedAt,
    updatedAt: now,
    revokedAt: now,
  };
  atomicWriteJson(storePath, store);

  let tier: PermissionTier = "safe";
  for (const p of remaining) {
    const pt = classifyPermissionTier(p);
    if (pt === "kernel") {
      tier = "kernel";
      break;
    }
    if (pt === "elevated") tier = "elevated";
  }

  return {
    ok: true,
    action: "revoked",
    id: safeId,
    tier,
    changedPermissions: removed,
    granted: remaining,
    storePath,
    requiresRestart: removed.length > 0,
  };
}

export function countActivePermissionGrants(
  profileRoot: string,
  enabledIds?: ReadonlySet<string>,
): PermissionGrantSummary {
  const store = readPermissionsStore(profileRoot);
  let totalGrantedPlugins = 0;
  let elevatedGrants = 0;
  let kernelGrants = 0;
  const kernelGrantIds: string[] = [];
  for (const [id, rec] of Object.entries(store.grants)) {
    if (!rec.granted.length) continue;
    if (enabledIds && !enabledIds.has(id)) continue;
    totalGrantedPlugins += 1;
    let hasKernel = false;
    let hasElevated = false;
    for (const p of rec.granted) {
      const t = classifyPermissionTier(p);
      if (t === "kernel") hasKernel = true;
      else if (t === "elevated") hasElevated = true;
    }
    if (hasKernel) {
      kernelGrants += 1;
      kernelGrantIds.push(id);
    } else if (hasElevated) {
      elevatedGrants += 1;
    }
  }
  return {
    totalGrantedPlugins,
    elevatedGrants,
    kernelGrants,
    kernelGrantIds: kernelGrantIds.sort(),
  };
}

export function formatPluginPermissionsReport(report: PluginPermissionsReport): string {
  const tierLabel =
    report.tier === "kernel"
      ? "kernel (Tier 2)"
      : report.tier === "elevated"
        ? "elevated (Tier 1)"
        : report.tier === "v4-legacy"
          ? "v4-legacy（不使用 Y7NT Manifest vNext 权限门控，不代表安全审计结论）"
          : "标准权限（无需额外授权）";
  const statusLabel =
    report.status === "not-applicable"
      ? "not-applicable（v4 插件不使用 Manifest vNext 权限审批门控）"
      : report.status;
  const lines = [
    `Permissions: ${report.id} (${report.name} v${report.version})`,
    `Format     : ${report.pluginFormat === "vnext" ? "vNext (manifestVersion: 2)" : report.pluginFormat === "v4" ? "LLQQNT v4" : "unknown"}`,
    `Tier       : ${tierLabel}`,
    `Status     : ${statusLabel}`,
    `Store      : ${report.storePath}`,
  ];
  if (report.granted.length > 0) {
    lines.push(`Granted    : ${report.granted.join(", ")}`);
  } else {
    lines.push("Granted    : (none)");
  }
  if (report.missing.length > 0) {
    lines.push(`Missing    : ${report.missing.join(", ")}`);
  }
  if (report.addedSinceGrant.length > 0) {
    lines.push(`Added      : ${report.addedSinceGrant.join(", ")} (re-approval required)`);
  }
  if (report.descriptions.length > 0) {
    lines.push("");
    lines.push("Details:");
    for (const d of report.descriptions) {
      lines.push(
        `  - [${d.granted ? "granted" : "pending"}] [${d.tier}] ${d.permission} — ${d.label}: ${d.description}`,
      );
    }
  }
  return lines.join("\n");
}

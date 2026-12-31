/**
 * PermissionManager: persists and evaluates 3-tier Y7NT plugin permissions.
 *
 * File: `<profile>/configs/y7nt-permissions.json` (schemaVersion: 1)
 * Zero external runtime dependencies; atomic temp+rename persistence.
 */

import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  classifyManifestTier,
  classifyPermissionTier,
  getRequiredApprovalPermissions,
  type ManifestVNext,
  type PermissionTier,
} from "@y7nt/sdk";
import type { ResolvedProfile } from "../boot/profile";

export type PermissionApprovalStatus =
  | "approved"
  | "pending-approval"
  | "pending-reapproval";

export interface PermissionGrantRecord {
  granted: string[];
  grantedVersion: string;
  grantedAt: string;
  updatedAt: string;
  revokedAt?: string;
}

export interface PermissionsFileSchema {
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

export interface PermissionManagerOptions {
  profile: ResolvedProfile;
  /** Optional custom path override (defaults to `<profile>/configs/y7nt-permissions.json`). */
  filePath?: string;
  /** Optional clock override for deterministic tests. */
  now?: () => Date;
}

const SAFE_PLUGIN_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const UNSAFE_KEYS = new Set<string>(["__proto__", "constructor", "prototype"]);

function isSafePluginId(pluginId: string): boolean {
  if (typeof pluginId !== "string" || pluginId.length === 0) return false;
  if (UNSAFE_KEYS.has(pluginId)) return false;
  if (pluginId.includes("\0") || pluginId.includes("/") || pluginId.includes("\\")) return false;
  if (pluginId.includes("..")) return false;
  return SAFE_PLUGIN_ID_RE.test(pluginId);
}

/**
 * Validates that a plugin identifier is safe for storage keys and filesystem paths.
 */
export function assertSafePluginId(pluginId: string): string {
  if (!isSafePluginId(pluginId)) {
    throw new Error(`Invalid or unsafe plugin ID "${String(pluginId)}"`);
  }
  return pluginId;
}

function cloneGrantRecord(record: PermissionGrantRecord): PermissionGrantRecord {
  const copy: PermissionGrantRecord = {
    granted: [...record.granted],
    grantedVersion: record.grantedVersion,
    grantedAt: record.grantedAt,
    updatedAt: record.updatedAt,
  };
  if (record.revokedAt !== undefined) {
    copy.revokedAt = record.revokedAt;
  }
  return copy;
}

function atomicWriteJsonSync(filePath: string, payload: PermissionsFileSchema): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${randomUUID()}`;
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  try {
    writeFileSync(tmpPath, serialized, "utf8");
    try {
      renameSync(tmpPath, filePath);
    } catch {
      try {
        unlinkSync(filePath);
      } catch {
        // Ignore missing target on fallback rename
      }
      renameSync(tmpPath, filePath);
    }
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }
}

function parseGrantRecord(raw: unknown): PermissionGrantRecord | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.granted)) return undefined;
  const grantedSet = new Set<string>();
  for (const item of obj.granted) {
    if (typeof item === "string" && item.trim().length > 0) {
      grantedSet.add(item);
    }
  }
  if (typeof obj.grantedVersion !== "string") return undefined;
  if (typeof obj.grantedAt !== "string") return undefined;
  if (typeof obj.updatedAt !== "string") return undefined;
  const record: PermissionGrantRecord = {
    granted: [...grantedSet],
    grantedVersion: obj.grantedVersion,
    grantedAt: obj.grantedAt,
    updatedAt: obj.updatedAt,
  };
  if (typeof obj.revokedAt === "string") {
    record.revokedAt = obj.revokedAt;
  }
  return record;
}

export class PermissionManager {
  private readonly filePath: string;
  private readonly now: () => Date;
  private readonly grants = new Map<string, PermissionGrantRecord>();

  constructor(options: PermissionManagerOptions) {
    this.filePath = options.filePath ?? join(options.profile.configs, "y7nt-permissions.json");
    this.now = options.now ?? (() => new Date());
    this.reload();
  }

  getFilePath(): string {
    return this.filePath;
  }

  /**
   * Reloads persisted grants from disk. Fails closed (clears grants) if the file is corrupted.
   */
  reload(): void {
    this.grants.clear();
    if (!existsSync(this.filePath)) {
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.filePath, "utf8"));
    } catch {
      return;
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return;
    }
    const doc = parsed as Record<string, unknown>;
    if (doc.schemaVersion !== 1) {
      return;
    }
    if (!doc.grants || typeof doc.grants !== "object" || Array.isArray(doc.grants)) {
      return;
    }

    for (const [pluginId, rawRecord] of Object.entries(doc.grants as Record<string, unknown>)) {
      if (!isSafePluginId(pluginId)) continue;
      const record = parseGrantRecord(rawRecord);
      if (record) {
        this.grants.set(pluginId, record);
      }
    }
  }

  private persist(): void {
    const grantsObj: Record<string, PermissionGrantRecord> = {};
    const sortedIds = [...this.grants.keys()].sort();
    for (const id of sortedIds) {
      const record = this.grants.get(id);
      if (record) {
        grantsObj[id] = cloneGrantRecord(record);
      }
    }
    const payload: PermissionsFileSchema = {
      schemaVersion: 1,
      grants: grantsObj,
    };
    atomicWriteJsonSync(this.filePath, payload);
  }

  /**
   * Evaluates whether a manifest's requested permissions are approved.
   * - Tier 0 (`safe`) always returns `"approved"`.
   * - Tier 1/2 with no active prior grant returns `"pending-approval"`.
   * - Tier 1/2 with a prior grant missing newly required permission(s) returns `"pending-reapproval"`
   *   with `addedSinceGrant` populated.
   */
  evaluate(manifest: ManifestVNext): PermissionEvaluation {
    assertSafePluginId(manifest.id);
    const tier = classifyManifestTier(manifest);
    const required = getRequiredApprovalPermissions(manifest);
    const existing = this.grants.get(manifest.id);
    const granted = existing ? [...existing.granted] : [];

    if (required.length === 0) {
      return {
        tier,
        status: "approved",
        required: [],
        granted,
        missing: [],
        addedSinceGrant: [],
      };
    }

    const grantedSet = new Set(granted);
    const missing = required.filter((perm) => !grantedSet.has(perm));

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

    if (existing && existing.granted.length > 0) {
      return {
        tier,
        status: "pending-reapproval",
        required,
        granted,
        missing,
        addedSinceGrant: [...missing],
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

  /**
   * Grants (merges) permissions for a plugin and atomically persists the store.
   */
  grant(
    pluginId: string,
    permissions: readonly string[],
    version: string,
  ): PermissionGrantRecord {
    assertSafePluginId(pluginId);
    const nowIso = this.now().toISOString();
    const existing = this.grants.get(pluginId);
    const merged = new Set<string>(existing?.granted ?? []);

    for (const perm of permissions) {
      if (typeof perm !== "string" || perm.trim().length === 0) {
        throw new Error(`Invalid permission "${String(perm)}" for plugin "${pluginId}"`);
      }
      merged.add(perm);
    }

    const record: PermissionGrantRecord = {
      granted: [...merged],
      grantedVersion: version,
      grantedAt: existing?.grantedAt ?? nowIso,
      updatedAt: nowIso,
    };
    this.grants.set(pluginId, record);
    this.persist();
    return cloneGrantRecord(record);
  }

  /**
   * Revokes specified permissions (or all permissions when omitted) and persists atomically.
   */
  revoke(
    pluginId: string,
    permissions?: readonly string[],
  ): PermissionGrantRecord | undefined {
    assertSafePluginId(pluginId);
    const existing = this.grants.get(pluginId);
    if (!existing) return undefined;

    const nowIso = this.now().toISOString();
    let nextGranted: string[];
    if (permissions === undefined) {
      nextGranted = [];
    } else {
      const toRemove = new Set(permissions);
      nextGranted = existing.granted.filter((perm) => !toRemove.has(perm));
    }

    const record: PermissionGrantRecord = {
      granted: nextGranted,
      grantedVersion: existing.grantedVersion,
      grantedAt: existing.grantedAt,
      updatedAt: nowIso,
      revokedAt: nowIso,
    };
    this.grants.set(pluginId, record);
    this.persist();
    return cloneGrantRecord(record);
  }

  /**
   * Completely removes a plugin's stored permission grant record and persists atomically.
   * Returns true if a grant entry existed and was removed.
   */
  deleteGrant(pluginId: string): boolean {
    assertSafePluginId(pluginId);
    if (!this.grants.has(pluginId)) return false;
    this.grants.delete(pluginId);
    this.persist();
    return true;
  }

  getGrant(pluginId: string): PermissionGrantRecord | undefined {
    assertSafePluginId(pluginId);
    const record = this.grants.get(pluginId);
    return record ? cloneGrantRecord(record) : undefined;
  }

  listGrants(): Record<string, PermissionGrantRecord> {
    const out: Record<string, PermissionGrantRecord> = {};
    for (const [id, record] of this.grants) {
      out[id] = cloneGrantRecord(record);
    }
    return out;
  }

  /**
   * Returns true if any enabled plugin (or any plugin when `enabledIds` is omitted)
   * holds at least one Tier 2 kernel permission grant.
   */
  hasKernelGrants(enabledIds?: Iterable<string>): boolean {
    if (enabledIds !== undefined) {
      for (const id of enabledIds) {
        if (!isSafePluginId(id)) continue;
        const record = this.grants.get(id);
        if (!record) continue;
        if (record.granted.some((perm) => classifyPermissionTier(perm) === "kernel")) {
          return true;
        }
      }
      return false;
    }

    for (const record of this.grants.values()) {
      if (record.granted.some((perm) => classifyPermissionTier(perm) === "kernel")) {
        return true;
      }
    }
    return false;
  }
}

export function createPermissionManager(
  options: PermissionManagerOptions | ResolvedProfile,
): PermissionManager {
  if ("profile" in options) {
    return new PermissionManager(options);
  }
  return new PermissionManager({ profile: options });
}

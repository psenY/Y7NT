/**
 * Per-account isolated storage under `<profile>/accounts/<sanitized-uin>/`.
 *
 * Enforces strict path-traversal rejection on account IDs and namespace names,
 * writes atomically via `tmp` + `rename`, supports typed
 * `get`/`set`/`delete`/`has`/`keys`/`clear`/`flush`/`namespace`/`effect`, and
 * guarantees zero cross-contamination between concurrent or switched accounts.
 */

import fs from "node:fs";
import path from "node:path";
import type { AccountIsolateStore, EffectDisposer } from "@y7nt/sdk";

const STORE_FILENAME = "store.json";
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

let atomicTmpCounter = 0;

/**
 * Validates and normalizes an account ID or namespace segment, rejecting any
 * path-traversal, separator, null-byte, drive-letter, or reserved dot segments.
 */
export function sanitizePathSegment(
  raw: string,
  label = "accountId",
): string {
  if (typeof raw !== "string") {
    throw new Error(`Invalid ${label}: expected string`);
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error(`Invalid ${label}: must not be empty`);
  }
  if (
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("..") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0") ||
    trimmed.includes(":")
  ) {
    throw new Error(`Invalid ${label} "${raw}": path traversal rejected`);
  }
  if (!SAFE_SEGMENT_RE.test(trimmed)) {
    throw new Error(
      `Invalid ${label} "${raw}": contains disallowed characters`,
    );
  }
  return trimmed;
}

export function sanitizeAccountId(accountId: string): string {
  return sanitizePathSegment(accountId, "accountId");
}

function assertContainedPath(baseDir: string, candidatePath: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const rel = path.relative(resolvedBase, resolvedCandidate);
  if (
    rel.startsWith("..") ||
    path.isAbsolute(rel) ||
    rel.length === 0
  ) {
    throw new Error(
      `Path traversal rejected: "${candidatePath}" escapes "${baseDir}"`,
    );
  }
  return resolvedCandidate;
}

function ensureDirSync(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function atomicWriteSync(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  ensureDirSync(dir);
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp.${process.pid}.${++atomicTmpCounter}`,
  );
  try {
    fs.writeFileSync(tmpPath, content, "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

async function atomicWriteAsync(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.promises.mkdir(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp.${process.pid}.${++atomicTmpCounter}`,
  );
  try {
    await fs.promises.writeFile(tmpPath, content, "utf8");
    await fs.promises.rename(tmpPath, filePath);
  } catch (err) {
    try {
      await fs.promises.unlink(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

function loadStoreFileSync(filePath: string): Map<string, unknown> {
  const map = new Map<string, unknown>();
  if (!fs.existsSync(filePath)) {
    return map;
  }
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        map.set(key, value);
      }
    }
  } catch {
    // Corrupted JSON starts fresh rather than crashing account boot.
  }
  return map;
}

export interface NamespacedAccountIsolateStore extends AccountIsolateStore {
  /** Creates (or returns) a strictly contained child namespace store. */
  namespace(name: string): NamespacedAccountIsolateStore;
  /** Runs all registered effect disposers (LIFO) for this account and its namespaces. */
  dispose(): void;
}

export interface AccountIsolateStoreOptions {
  /** When true (default), `set`/`delete` persist atomically immediately. */
  autoPersist?: boolean;
}

/**
 * Concrete file-backed `AccountIsolateStore` with atomic writes and strict
 * directory containment.
 */
export class FileAccountIsolateStore implements NamespacedAccountIsolateStore {
  public readonly accountId: string;
  public readonly uid?: string;
  public readonly dataDir: string;

  private readonly storePath: string;
  private readonly entries: Map<string, unknown>;
  private readonly disposers: EffectDisposer[] = [];
  private readonly namespaces = new Map<string, FileAccountIsolateStore>();
  private readonly autoPersist: boolean;
  private dirty = false;
  private writeGeneration = 0;

  constructor(
    accountId: string,
    dataDir: string,
    uid?: string,
    options: AccountIsolateStoreOptions = {},
  ) {
    this.accountId = accountId;
    this.uid = uid;
    this.dataDir = path.resolve(dataDir);
    this.storePath = path.join(this.dataDir, STORE_FILENAME);
    this.autoPersist = options.autoPersist ?? true;
    this.entries = loadStoreFileSync(this.storePath);
  }

  public get<T = unknown>(key: string): T | undefined {
    return this.entries.get(key) as T | undefined;
  }

  public set<T = unknown>(key: string, value: T): void {
    this.entries.set(key, value);
    this.writeGeneration += 1;
    this.dirty = true;
    if (this.autoPersist) {
      this.persistSync();
    }
  }

  public delete(key: string): boolean {
    const existed = this.entries.delete(key);
    if (existed) {
      this.writeGeneration += 1;
      this.dirty = true;
      if (this.autoPersist) {
        this.persistSync();
      }
    }
    return existed;
  }

  public has(key: string): boolean {
    return this.entries.has(key);
  }

  public keys(): string[] {
    return [...this.entries.keys()];
  }

  public clear(options?: { removeFiles?: boolean }): void {
    this.entries.clear();
    this.writeGeneration += 1;
    if (options?.removeFiles) {
      this.dirty = false;
      try {
        fs.unlinkSync(this.storePath);
      } catch {
        // file may not exist yet
      }
      for (const ns of this.namespaces.values()) {
        ns.clear({ removeFiles: true });
      }
    } else {
      this.dirty = true;
      if (this.autoPersist && fs.existsSync(this.storePath)) {
        this.persistSync();
      }
      for (const ns of this.namespaces.values()) {
        ns.clear();
      }
    }
  }

  public async flush(): Promise<void> {
    if (this.dirty || !fs.existsSync(this.storePath)) {
      const gen = this.writeGeneration;
      const payload = this.serialize();
      await atomicWriteAsync(this.storePath, payload);
      // Do not clobber dirty flag if a concurrent set()/delete()/clear() happened during write.
      if (this.writeGeneration === gen) {
        this.dirty = false;
      }
    }
    for (const ns of this.namespaces.values()) {
      await ns.flush();
    }
  }

  public namespace(name: string): NamespacedAccountIsolateStore {
    const sanitized = sanitizePathSegment(name, "namespace");
    const existing = this.namespaces.get(sanitized);
    if (existing) {
      return existing;
    }

    const nsBase = path.join(this.dataDir, "ns");
    const nsDir = assertContainedPath(nsBase, path.join(nsBase, sanitized));
    const child = new FileAccountIsolateStore(
      this.accountId,
      nsDir,
      this.uid,
      { autoPersist: this.autoPersist },
    );
    this.namespaces.set(sanitized, child);
    return child;
  }

  public effect(dispose: EffectDisposer): EffectDisposer {
    this.disposers.push(dispose);
    return () => {
      const idx = this.disposers.indexOf(dispose);
      if (idx >= 0) {
        this.disposers.splice(idx, 1);
      }
    };
  }

  public dispose(): void {
    if (this.dirty) {
      try {
        this.persistSync();
      } catch {
        // Do not block cleanup on final flush failure.
      }
    }
    for (const ns of this.namespaces.values()) {
      ns.dispose();
    }
    this.namespaces.clear();

    const list = this.disposers.splice(0).reverse();
    for (const dispose of list) {
      try {
        void dispose();
      } catch {
        // isolate disposer errors do not block remaining cleanup
      }
    }
  }

  private serialize(): string {
    const obj: Record<string, unknown> = Object.create(null) as Record<
      string,
      unknown
    >;
    for (const [k, v] of this.entries) {
      obj[k] = v;
    }
    return `${JSON.stringify(obj, null, 2)}\n`;
  }

  private persistSync(): void {
    atomicWriteSync(this.storePath, this.serialize());
    this.dirty = false;
  }
}

export interface AccountIsolateManagerOptions extends AccountIsolateStoreOptions {
  /** Base `<profile>/accounts` directory. */
  accountsDir: string;
}

/**
 * Manages per-account isolated stores under `<profile>/accounts/<sanitized-uin>/`.
 */
export class AccountIsolateManager {
  public readonly accountsDir: string;
  private readonly stores = new Map<string, FileAccountIsolateStore>();
  private readonly options: AccountIsolateStoreOptions;

  constructor(options: AccountIsolateManagerOptions) {
    this.accountsDir = path.resolve(options.accountsDir);
    this.options = { autoPersist: options.autoPersist };
  }

  public getIsolate(
    accountId: string,
    uid?: string,
  ): NamespacedAccountIsolateStore {
    const sanitized = sanitizeAccountId(accountId);
    const existing = this.stores.get(sanitized);
    if (existing) {
      return existing;
    }

    const accountDir = assertContainedPath(
      this.accountsDir,
      path.join(this.accountsDir, sanitized),
    );
    const store = new FileAccountIsolateStore(
      sanitized,
      accountDir,
      uid,
      this.options,
    );
    this.stores.set(sanitized, store);
    return store;
  }

  public hasIsolate(accountId: string): boolean {
    const sanitized = sanitizeAccountId(accountId);
    return this.stores.has(sanitized);
  }

  public disposeAccount(accountId: string): boolean {
    const sanitized = sanitizeAccountId(accountId);
    const store = this.stores.get(sanitized);
    if (!store) {
      return false;
    }
    this.stores.delete(sanitized);
    store.dispose();
    return true;
  }

  public disposeAll(): void {
    for (const store of this.stores.values()) {
      store.dispose();
    }
    this.stores.clear();
  }
}

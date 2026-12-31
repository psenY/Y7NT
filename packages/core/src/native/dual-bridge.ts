/**
 * Dual-layer Native <-> IPC bridge with `AsyncLocalStorage` origin propagation
 * and strict echo-loop prevention.
 *
 * `wrapper.node` typically echoes direct Bot/host calls back through
 * `major.node` -> `IPC_DOWN_` / `RM_IPC`. This bridge therefore performs NO
 * blind double-emitting: synthetic IPC emission happens ONLY for events
 * explicitly listed in the `synthesizeAllowlist`, tagged with
 * `source: "native-direct"` and a `correlationId` tracked in a bounded TTL
 * ring to prevent echo loops.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { KernelOrigin } from "@y7nt/sdk";
import { normalizeServiceName } from "./multicast-hub";

export interface OriginContext {
  readonly origin: KernelOrigin;
  readonly correlationId: string;
  readonly pluginId?: string;
  readonly source?: string;
}

export interface RunOriginInput {
  origin: KernelOrigin;
  correlationId?: string;
  pluginId?: string;
  source?: string;
}

export interface SynthesizedIpcEvent {
  readonly source: "native-direct";
  readonly origin: KernelOrigin;
  readonly correlationId: string;
  readonly service: string;
  readonly event: string;
  /** Zero-copy argument array (Buffers/Uint8Arrays passed by reference). */
  readonly args: readonly unknown[];
  readonly timestamp: number;
  readonly pluginId?: string;
}

export interface ForwardEventResult {
  readonly emitted: boolean;
  readonly reason?: "not-allowlisted" | "echo-suppressed" | "no-sink";
  readonly correlationId: string;
  readonly event?: SynthesizedIpcEvent;
}

export interface DualBridgeOptions {
  /**
   * Explicit allowlist of non-echoed native events permitted to synthesize
   * toward the IPC bus. Entries match `"ServiceName:eventName"` (or short
   * `"Msg:onFoo"`, normalized to `"MsgService:onFoo"`) or bare `"eventName"`.
   *
   * EMPTY by default so nothing echoed by `major.node` is double-emitted.
   */
  synthesizeAllowlist?: readonly string[];
  /** Callback delivering synthesized IPC events to the host IPC bus. */
  ipcSink?: (event: SynthesizedIpcEvent) => void;
  /** TTL (ms) for echo deduplication entries. Defaults to 15_000 ms. */
  echoTtlMs?: number;
  /** Maximum retained correlation IDs in the dedup ring. Defaults to 1024. */
  maxEchoEntries?: number;
  /** Optional clock override for deterministic testing. */
  now?: () => number;
}

function normalizeRule(rule: string): string {
  const trimmed = rule.trim();
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx === -1) {
    return trimmed;
  }
  const service = trimmed.slice(0, colonIdx);
  const event = trimmed.slice(colonIdx + 1);
  return `${normalizeServiceName(service)}:${event}`;
}

/**
 * Coordinates origin propagation across async boundaries and guards against
 * duplicate Native -> IPC echo loops.
 */
export class DualBridge {
  private readonly als = new AsyncLocalStorage<OriginContext>();
  private readonly allowlist = new Set<string>();
  private readonly seenEchoes = new Map<string, number>();
  private readonly echoTtlMs: number;
  private readonly maxEchoEntries: number;
  private readonly now: () => number;
  private ipcSink?: (event: SynthesizedIpcEvent) => void;

  constructor(options: DualBridgeOptions = {}) {
    this.ipcSink = options.ipcSink;
    this.echoTtlMs = options.echoTtlMs ?? 15_000;
    this.maxEchoEntries = options.maxEchoEntries ?? 1024;
    this.now = options.now ?? (() => Date.now());
    for (const rule of options.synthesizeAllowlist ?? []) {
      this.addSynthesizeRule(rule);
    }
  }

  public setIpcSink(sink: ((event: SynthesizedIpcEvent) => void) | undefined): void {
    this.ipcSink = sink;
  }

  /**
   * Runs `fn` inside an `AsyncLocalStorage` scope tagged with `origin` and
   * `correlationId` (generated automatically if omitted).
   */
  public runWithOrigin<T>(input: RunOriginInput, fn: () => T): T {
    const parent = this.als.getStore();
    const ctx: OriginContext = Object.freeze({
      origin: input.origin,
      correlationId: input.correlationId ?? parent?.correlationId ?? randomUUID(),
      pluginId: input.pluginId ?? parent?.pluginId,
      source: input.source ?? parent?.source,
    });
    return this.als.run(ctx, fn);
  }

  /** Returns the active `OriginContext` from `AsyncLocalStorage`, if any. */
  public getCurrentOrigin(): OriginContext | undefined {
    return this.als.getStore();
  }

  public addSynthesizeRule(rule: string): void {
    const normalized = normalizeRule(rule);
    if (normalized.length > 0) {
      this.allowlist.add(normalized);
    }
  }

  public removeSynthesizeRule(rule: string): boolean {
    return this.allowlist.delete(normalizeRule(rule));
  }

  public listSynthesizeRules(): string[] {
    return [...this.allowlist];
  }

  public shouldSynthesizeToIpc(serviceName: string, eventName: string): boolean {
    const fullService = normalizeServiceName(serviceName);
    return (
      this.allowlist.has(`${fullService}:${eventName}`) ||
      this.allowlist.has(eventName)
    );
  }

  /**
   * Marks a correlation ID as already observed on the IPC or native-direct
   * path so subsequent echoes are suppressed.
   */
  public markSeen(correlationId: string): void {
    const ts = this.now();
    this.pruneExpired(ts);
    if (this.seenEchoes.has(correlationId)) {
      this.seenEchoes.delete(correlationId);
    }
    this.seenEchoes.set(correlationId, ts + this.echoTtlMs);
    while (this.seenEchoes.size > this.maxEchoEntries) {
      const oldest = this.seenEchoes.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.seenEchoes.delete(oldest);
    }
  }

  public hasSeen(correlationId: string): boolean {
    const expiresAt = this.seenEchoes.get(correlationId);
    if (expiresAt === undefined) {
      return false;
    }
    if (this.now() >= expiresAt) {
      this.seenEchoes.delete(correlationId);
      return false;
    }
    return true;
  }

  /**
   * Conditionally synthesizes a native kernel event toward the IPC bus.
   *
   * Refuses to emit unless the event is explicitly allowlisted AND has not
   * already been observed (preventing both blind double-emit and echo loops).
   */
  public forwardNativeEvent(
    serviceName: string,
    eventName: string,
    args: readonly unknown[],
    meta?: {
      origin?: KernelOrigin;
      correlationId?: string;
      pluginId?: string;
      source?: string;
    },
  ): ForwardEventResult {
    const fullService = normalizeServiceName(serviceName);
    const active = this.als.getStore();
    const correlationId =
      meta?.correlationId ?? active?.correlationId ?? randomUUID();
    const source = meta?.source ?? active?.source;

    if (source === "native-direct" || this.hasSeen(correlationId)) {
      return {
        emitted: false,
        reason: "echo-suppressed",
        correlationId,
      };
    }

    if (!this.shouldSynthesizeToIpc(fullService, eventName)) {
      return {
        emitted: false,
        reason: "not-allowlisted",
        correlationId,
      };
    }

    if (!this.ipcSink) {
      return {
        emitted: false,
        reason: "no-sink",
        correlationId,
      };
    }

    const packet: SynthesizedIpcEvent = Object.freeze({
      source: "native-direct",
      origin: meta?.origin ?? active?.origin ?? "kernel",
      correlationId,
      service: fullService,
      event: eventName,
      args,
      timestamp: this.now(),
      pluginId: meta?.pluginId ?? active?.pluginId,
    });

    this.markSeen(correlationId);
    this.ipcSink(packet);
    return {
      emitted: true,
      correlationId,
      event: packet,
    };
  }

  public clear(): void {
    this.seenEchoes.clear();
  }

  private pruneExpired(nowTs: number): void {
    for (const [id, expiresAt] of this.seenEchoes) {
      if (nowTs >= expiresAt) {
        this.seenEchoes.delete(id);
      } else {
        // Insertion order is monotonic when TTL is constant.
        break;
      }
    }
  }
}

/**
 * Electron 40+ host arbitration contracts: unified preload registry,
 * merged pre-ready protocol schemes, non-stacking IPC observe/transform bus,
 * window lifecycle tracking, and declarative settings UI.
 */

import type { EffectDisposer } from "./context";
import type { ManifestSchemePrivileges, PluginConfigFieldSchema } from "./manifest";

export type PreloadScriptType = "frame" | "service-worker";

export interface PreloadEntry {
  /** Unique stable ID used with Electron 40 `registerPreloadScript`. */
  id: string;
  /** Preload execution target type. */
  type: PreloadScriptType;
  /** Absolute path to the preload script file. */
  filePath: string;
  /** Plugin ID owning this preload, or "host" / "qq". */
  ownerId?: string;
  /** Higher priority runs earlier when ordering matters. */
  priority?: number;
}

export interface UnifiedPreloadRegistry {
  /** Registers a preload entry for a session partition (default: all tracked sessions). */
  register(entry: PreloadEntry, sessionPartition?: string): EffectDisposer;
  /** Lists all registered entries currently managed by the unified registry. */
  list(sessionPartition?: string): PreloadEntry[];
  /** Unregisters a preload entry by ID. */
  unregister(id: string, sessionPartition?: string): boolean;
  /** Re-applies all managed entries safely onto the target Electron session. */
  sync(sessionPartition?: string): void;
}

export interface SchemeDefinition {
  scheme: string;
  privileges: ManifestSchemePrivileges;
  ownerId?: string;
}

export type IpcDirection = "up" | "down";

export interface IpcPacket<TPayload = unknown> {
  /** IPC channel name (e.g. `IPC_UP_2`, `IPC_DOWN_2`, custom channel). */
  channel: string;
  /** Traffic direction ("up": renderer -> main, "down": main -> renderer). */
  direction: IpcDirection;
  /** Raw or cloned payload arguments. */
  args: TPayload[];
  /** Source/target webContents ID if known. */
  webContentsId?: number;
  /** Originating actor tag for loop prevention. */
  origin?: string;
  /** Timestamp (ms) when intercepted. */
  timestamp: number;
}

/**
 * Read-only tap handler. Receives a cloned snapshot (or frozen view) so
 * observers can never accidentally mutate downstream plugin/UI payloads.
 */
export type IpcObserveHandler<TPayload = unknown> = (
  packet: Readonly<IpcPacket<TPayload>>,
) => void | Promise<void>;

export type IpcTransformResult<TPayload = unknown> =
  | { action: "pass" }
  | { action: "replace"; args: TPayload[] }
  | { action: "drop"; reason?: string };

/**
 * Ordered middleware handler permitted to transform or explicitly drop packets.
 */
export type IpcTransformHandler<TPayload = unknown> = (
  packet: IpcPacket<TPayload>,
) => IpcTransformResult<TPayload> | Promise<IpcTransformResult<TPayload>>;

export interface IpcBus {
  /** Registers a read-only observer tap on a channel or "*" wildcard. */
  observe<TPayload = unknown>(
    channel: string,
    handler: IpcObserveHandler<TPayload>,
    options?: { direction?: IpcDirection; pluginId?: string },
  ): EffectDisposer;

  /** Registers an ordered transform middleware on a channel or "*" wildcard. */
  transform<TPayload = unknown>(
    channel: string,
    handler: IpcTransformHandler<TPayload>,
    options?: { direction?: IpcDirection; priority?: number; pluginId?: string },
  ): EffectDisposer;

  /** Emits a synthetic packet through the observe/transform pipeline. */
  emit<TPayload = unknown>(packet: IpcPacket<TPayload>): Promise<IpcTransformResult<TPayload>>;
}

export type WindowRole =
  | "main"
  | "login"
  | "settings"
  | "tray-popup"
  | "chat"
  | "media"
  | "devtools"
  | "unknown";

export interface TrackedWindow {
  readonly id: number;
  readonly webContentsId: number;
  readonly role: WindowRole;
  readonly url: string;
  readonly title: string;
  readonly createdAt: number;
  isDestroyed(): boolean;
  isVisible(): boolean;
  send(channel: string, ...args: unknown[]): void;
}

export interface SettingsSchemaField extends PluginConfigFieldSchema {
  key: string;
}

export interface SettingsPageRegistration {
  /** Unique page identifier (typically plugin ID). */
  id: string;
  /** Navigation label displayed in the host settings UI. */
  title: string;
  /** Optional icon identifier or inline SVG reference. */
  icon?: string;
  /** Optional sort order (lower appears first). */
  order?: number;
  /** Declarative fields rendered by the host settings shell. */
  fields?: SettingsSchemaField[];
  /** Optional renderer HTML/component URL served via host scheme or router. */
  pageUrl?: string;
}

export interface RendererToolkitApi {
  readonly pluginId: string;
  /** Invokes a host or plugin IPC handler safely via contextBridge. */
  invoke<TResult = unknown>(channel: string, ...args: unknown[]): Promise<TResult>;
  /** Subscribes to a main-to-renderer event and returns a disposer. */
  on(channel: string, listener: (...args: unknown[]) => void): EffectDisposer;
  /** Registers a settings page in the host UI. */
  registerSettingsPage(page: SettingsPageRegistration): EffectDisposer;
  /** Reads the plugin's current public configuration snapshot. */
  getConfig<T = Record<string, unknown>>(): Promise<T>;
  /** Patches the plugin's configuration snapshot. */
  patchConfig<T = Record<string, unknown>>(partial: Partial<T>): Promise<T>;
}

export interface RendererActivateOptions {
  /** AbortSignal aborted before deactivate() runs on hot-reload or unload. */
  signal?: AbortSignal;
}

export type RendererActivateHook = (
  toolkit?: RendererToolkitApi,
  options?: RendererActivateOptions,
) => void | EffectDisposer | Promise<void | EffectDisposer>;

export interface RendererLifecycleHooks {
  activate?: RendererActivateHook;
  deactivate?: () => void | Promise<void>;
}

export interface ElectronHostApi {
  /** Unified Electron 40 preload registry (prevents `setPreloads` clobbering). */
  readonly preloads: UnifiedPreloadRegistry;
  /** Non-stacking IPC observe/transform bus. */
  readonly ipc: IpcBus;
  /** Registers a privileged custom scheme (must be invoked before app ready). */
  registerScheme(definition: SchemeDefinition): EffectDisposer;
  /** Lists all merged scheme definitions. */
  listSchemes(): SchemeDefinition[];
  /** Lists currently live tracked BrowserWindows (never retains destroyed handles). */
  listWindows(): TrackedWindow[];
  /** Finds live windows matching a logical role. */
  getWindowsByRole(role: WindowRole): TrackedWindow[];
  /** Observes window creation. */
  onWindowCreated(handler: (win: TrackedWindow) => void): EffectDisposer;
  /** Observes window destruction. */
  onWindowDestroyed(handler: (windowId: number) => void): EffectDisposer;
  /** Registers a declarative settings page for GUI mode. */
  registerSettingsPage(page: SettingsPageRegistration): EffectDisposer;
}

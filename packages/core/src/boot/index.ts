export {
  shouldActivateHost,
  resolveRuntimeMode,
  type ProcessGuardInput,
  type ProcessGuardResult,
} from "./process-guard";

export {
  resolveProfile,
  type ProfileSource,
  type ResolvedProfile,
  type ResolveProfileOptions,
} from "./profile";

export {
  AppLauncherBootstrapAdapter,
  type BootstrapAdapter,
  type BootstrapInspectInput,
  type BootstrapState,
  type BootstrapStatus,
} from "./bootstrap-adapter";

export {
  parseVersionsConfig,
  readVersionsConfig,
  compareVersionsConfig,
  type VersionChangeKind,
  type VersionChangeNotice,
  type VersionsConfigSnapshot,
  type VersionWatchReport,
} from "./updater-watch";

export {
  ASAR_SHIM_MARKER,
  ASAR_SHIM_SCHEMA_VERSION,
  packMiniAsar,
  inspectMiniAsar,
  buildAppAsarShimFiles,
  writeAppAsarShimAtomic,
  removeAppAsarShim,
  type MiniAsarInspectResult,
  type AppAsarShimOptions,
  type WriteAppAsarShimResult,
  type RemoveAppAsarShimResult,
} from "./mini-asar";

export {
  createCrossVersionMigrator,
  type CrossVersionSyncResult,
  type CrossVersionMigratorOptions,
  type CrossVersionMigrator,
} from "./cross-version";

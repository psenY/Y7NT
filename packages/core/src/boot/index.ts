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

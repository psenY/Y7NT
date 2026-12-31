/**
 * Layer 0 pluggable bootstrap adapter descriptors.
 *
 * COMPLIANCE NOTE:
 * Adapters in Y7NT are read-only descriptors and health inspectors only.
 * Y7NT core contains ZERO binary patchers, ZERO DLL proxies, and ZERO
 * signature/anti-cheat bypasses.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

export type BootstrapState =
  | "active"
  | "present-unconfigured"
  | "missing"
  | "unknown";

export interface BootstrapInspectInput {
  /** Root directory of the QQNT installation or extracted app resources. */
  appResourcesDir?: string;
  /** Optional version directory (e.g. `versions/<ver>/resources/app`). */
  versionAppDir?: string;
}

export interface BootstrapStatus {
  adapterId: string;
  state: BootstrapState;
  readOnly: true;
  entryPath?: string;
  summary: string;
  notes: string[];
}

export interface BootstrapAdapter {
  readonly id: string;
  readonly name: string;
  readonly readOnly: true;
  describe(): {
    id: string;
    name: string;
    readOnly: true;
    description: string;
    modifiesBinaries: false;
  };
  inspect(input?: BootstrapInspectInput): BootstrapStatus;
}

/**
 * Read-only descriptor/inspector for standard Electron `app_launcher/index.js`
 * host loading. Never writes, patches, or modifies any file on disk.
 */
export class AppLauncherBootstrapAdapter implements BootstrapAdapter {
  public readonly id = "app-launcher";
  public readonly name = "App Launcher JS Entry Adapter";
  public readonly readOnly = true as const;

  describe() {
    return {
      id: this.id,
      name: this.name,
      readOnly: true as const,
      description:
        "Inspects an Electron resources/app/app_launcher/index.js entrypoint without modifying host binaries or signed manifests.",
      modifiesBinaries: false as const,
    };
  }

  inspect(input: BootstrapInspectInput = {}): BootstrapStatus {
    const versionAppDir = input.versionAppDir?.trim();
    const appResourcesDir = input.appResourcesDir?.trim();
    const baseDir = versionAppDir || appResourcesDir;
    if (!baseDir) {
      return {
        adapterId: this.id,
        state: "unknown",
        readOnly: true,
        summary: "No app resources directory provided for inspection.",
        notes: ["Pass versionAppDir or appResourcesDir to inspect launcher state."],
      };
    }

    const entryPath = join(baseDir, "app_launcher", "index.js");
    let content = "";
    try {
      content = readFileSync(entryPath, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
        return {
          adapterId: this.id,
          state: "missing",
          readOnly: true,
          entryPath,
          summary: "app_launcher/index.js was not found.",
          notes: [
            "Verify the provided path points to QQNT resources/app.",
            "Y7NT does not patch binaries or auto-modify signed host files.",
          ],
        };
      }
      return {
        adapterId: this.id,
        state: "unknown",
        readOnly: true,
        entryPath,
        summary: `Failed to read app_launcher/index.js: ${err instanceof Error ? err.message : String(err)}`,
        notes: ["Ensure read permissions on the target directory."],
      };
    }

    const referencesY7nt = /@y7nt\/core|y7nt/i.test(content);
    if (referencesY7nt) {
      return {
        adapterId: this.id,
        state: "active",
        readOnly: true,
        entryPath,
        summary: "app_launcher/index.js references Y7NT.",
        notes: ["Read-only inspection passed; no files were modified."],
      };
    }

    return {
      adapterId: this.id,
      state: "present-unconfigured",
      readOnly: true,
      entryPath,
      summary: "app_launcher/index.js exists but does not reference Y7NT.",
      notes: [
        "No automatic modification performed (read-only adapter).",
        "User-managed bootstrap configuration is required if attaching to a host app.",
      ],
    };
  }
}

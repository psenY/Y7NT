/**
 * Layer 0 profile path resolver.
 *
 * Precedence:
 * 1. Explicit `overrideRoot` argument
 * 2. `Y7NT_PROFILE` environment variable
 * 3. `LITELOADERQQNT_PROFILE` environment variable (migration fallback)
 * 4. Default user profile directory (`<homedir>/.y7nt`)
 */

import { homedir } from "node:os";
import { join, resolve } from "node:path";

export type ProfileSource =
  | "override"
  | "Y7NT_PROFILE"
  | "LITELOADERQQNT_PROFILE"
  | "default";

export interface ResolvedProfile {
  root: string;
  plugins: string;
  data: string;
  configs: string;
  cache: string;
  logs: string;
  accounts: string;
  source: ProfileSource;
}

export interface ResolveProfileOptions {
  env?: Readonly<Record<string, string | undefined>>;
  overrideRoot?: string;
  defaultRoot?: string;
}

export function resolveProfile(options: ResolveProfileOptions = {}): ResolvedProfile {
  const env = options.env ?? process.env;
  let rawRoot: string;
  let source: ProfileSource;

  const override = options.overrideRoot?.trim();
  const y7ntEnv = env.Y7NT_PROFILE?.trim();
  const llEnv = env.LITELOADERQQNT_PROFILE?.trim();
  const defaultRoot = options.defaultRoot?.trim();

  if (override) {
    rawRoot = override;
    source = "override";
  } else if (y7ntEnv) {
    rawRoot = y7ntEnv;
    source = "Y7NT_PROFILE";
  } else if (llEnv) {
    rawRoot = llEnv;
    source = "LITELOADERQQNT_PROFILE";
  } else {
    rawRoot = defaultRoot || join(homedir(), ".y7nt");
    source = "default";
  }

  const root = resolve(rawRoot);
  return {
    root,
    plugins: join(root, "plugins"),
    data: join(root, "data"),
    configs: join(root, "configs"),
    cache: join(root, "cache"),
    logs: join(root, "logs"),
    accounts: join(root, "accounts"),
    source,
  };
}

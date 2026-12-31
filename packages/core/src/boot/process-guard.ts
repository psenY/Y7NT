/**
 * Layer 0 process guard.
 *
 * Ensures Y7NT only activates inside the primary browser process of QQNT
 * (`QQ.exe` / main executable) and skips Electron helper subprocesses as well
 * as QQEX auxiliary app launches (`QQEX.exe`, `--loadapp=exApp*`).
 *
 * Note: intentionally does NOT depend on `app.getName()` or `userData` because
 * QQNT calls `app.setName("QQEX")` inside `major.node` *after* `app_launcher`.
 */

import type { RuntimeMode } from "@y7nt/sdk";

export interface ProcessGuardInput {
  execPath: string;
  argv: readonly string[];
  processType?: string;
  env?: Readonly<Record<string, string | undefined>>;
}

export interface ProcessGuardResult {
  activate: boolean;
  mode: RuntimeMode;
  reason: string;
  executableName: string;
}

function getCrossPlatformBasename(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return (parts[parts.length - 1] ?? "").toLowerCase();
}

export function resolveRuntimeMode(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
): RuntimeMode {
  if (argv.some((arg) => arg === "--y7nt-headless" || arg.startsWith("--y7nt-headless="))) {
    return "headless";
  }
  const envMode = env.Y7NT_MODE?.trim().toLowerCase();
  if (envMode === "headless") {
    return "headless";
  }
  if (envMode === "gui") {
    return "gui";
  }
  return "gui";
}

export function shouldActivateHost(input: ProcessGuardInput): ProcessGuardResult {
  const executableName = getCrossPlatformBasename(input.execPath);
  const mode = resolveRuntimeMode(input.argv, input.env);

  // 1. Must be main browser process (never renderer, gpu, utility, crashpad).
  if (input.processType !== "browser") {
    return {
      activate: false,
      mode,
      executableName,
      reason: `Skipped non-browser processType: ${String(input.processType)}`,
    };
  }

  const typeArg = input.argv.find((arg) => arg.startsWith("--type="));
  if (typeArg) {
    return {
      activate: false,
      mode,
      executableName,
      reason: `Skipped subprocess with ${typeArg}`,
    };
  }

  // 2. Skip QQEX auxiliary executable (QQEX.exe).
  if (executableName === "qqex.exe" || executableName === "qqex") {
    return {
      activate: false,
      mode,
      executableName,
      reason: `Skipped auxiliary executable: ${executableName}`,
    };
  }

  // 3. Skip exApp launches (--loadapp=exApp*, e.g. --loadapp=exAppDoc).
  const exAppArg = input.argv.find((arg) => /^--loadapp=exapp/i.test(arg));
  if (exAppArg) {
    return {
      activate: false,
      mode,
      executableName,
      reason: `Skipped QQEX auxiliary app launch: ${exAppArg}`,
    };
  }

  return {
    activate: true,
    mode,
    executableName,
    reason: `Activated Y7NT host in ${mode} mode`,
  };
}

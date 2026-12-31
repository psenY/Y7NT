/**
 * `@y7nt/daemon` barrel export & standalone CLI daemon entrypoint.
 *
 * Direct execution:
 *   node packages/daemon/dist/index.cjs --profile <dir> [--standalone] [--port <port>]
 */

import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { createY7NTDaemon } from "./daemon";

export {
  createY7NTDaemon,
  type Y7NTDaemon,
  type Y7NTDaemonStartResult,
} from "./daemon";

export {
  DAEMON_DEFAULT_MAX_FRAME_BYTES,
  DAEMON_DEFAULT_MAX_META_BYTES,
  DAEMON_FRAME_HEADER_SIZE,
  DAEMON_STATE_FILENAME,
  FRAME_BINARY,
  FRAME_FILE_REF,
  FRAME_JSON,
  DaemonPipeClient,
  FrameDecodeError,
  FrameDecoder,
  encodeBinaryFrame,
  encodeFileRefFrame,
  encodeFrame,
  encodeJsonFrame,
  generateHandshakeToken,
  hashProfileRoot,
  isPidAlive,
  isValidFileRef,
  readDaemonState,
  removeDaemonState,
  resolveDaemonEndpoint,
  resolveDaemonPipePath,
  verifyHandshakeToken,
  writeDaemonStateAtomic,
  writeFrame,
  writeFrameVectored,
  type DaemonClientFrameEvent,
  type DaemonClientOptions,
  type DecodedFrame,
} from "./transport";

function parseDaemonArgs(argv: readonly string[]): {
  profileRoot?: string;
  standalone: boolean;
  routerPort: number;
  enableHmr: boolean;
  enableMilky: boolean;
  idleExit: boolean;
} {
  let profileRoot: string | undefined;
  let standalone = false;
  let routerPort = 0;
  let enableHmr = false;
  let enableMilky = true;
  let idleExit = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--standalone") {
      standalone = true;
    } else if (arg === "--hmr") {
      enableHmr = true;
    } else if (arg === "--no-milky") {
      enableMilky = false;
    } else if (arg === "--idle-exit") {
      idleExit = true;
    } else if (arg === "--profile" && argv[i + 1]) {
      profileRoot = argv[++i];
    } else if (arg.startsWith("--profile=")) {
      profileRoot = arg.slice("--profile=".length);
    } else if (arg === "--port" && argv[i + 1]) {
      const p = Number(argv[++i]);
      if (Number.isFinite(p) && p >= 0) routerPort = Math.trunc(p);
    } else if (arg.startsWith("--port=")) {
      const p = Number(arg.slice("--port=".length));
      if (Number.isFinite(p) && p >= 0) routerPort = Math.trunc(p);
    }
  }

  return { profileRoot, standalone, routerPort, enableHmr, enableMilky, idleExit };
}

function isMainEntry(): boolean {
  const invoked = process.argv[1];
  if (!invoked) return false;
  if (typeof require === "function" && typeof module !== "undefined") {
    return require.main === module;
  }
  try {
    const resolved = realpathSync(resolve(invoked)).toLowerCase();
    return (
      resolved.endsWith("/daemon/dist/index.mjs") ||
      resolved.endsWith("\\daemon\\dist\\index.mjs") ||
      resolved.endsWith("/daemon/dist/index.cjs") ||
      resolved.endsWith("\\daemon\\dist\\index.cjs")
    );
  } catch {
    return false;
  }
}

if (isMainEntry()) {
  const opts = parseDaemonArgs(process.argv.slice(2));
  const daemon = createY7NTDaemon({
    profileRoot: opts.profileRoot,
    standalone: opts.standalone,
    routerPort: opts.routerPort,
    enableHmr: opts.enableHmr,
    enableMilky: opts.enableMilky,
    idleExit: opts.idleExit && !opts.standalone,
    onLog: (level, message) => {
      console.error(`${new Date().toISOString()} [${level}] ${message}`);
    },
    onShutdownRequested: () => {
      process.exitCode = 0;
      const forceExit = setTimeout(() => process.exit(0), 2_000);
      forceExit.unref?.();
    },
  });

  const handleSignal = () => {
    void daemon.stop().finally(() => {
      process.exit(0);
    });
  };
  process.once("SIGINT", handleSignal);
  process.once("SIGTERM", handleSignal);

  daemon.start().catch((err) => {
    console.error(
      `[y7nt-daemon] fatal startup error: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  });
}

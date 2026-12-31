/**
 * Authenticated WebSocket JSON-RPC 2.0 HMR bridge server.
 *
 * Security invariants:
 * - Always bound to `127.0.0.1` loopback.
 * - Mandatory Bearer token verified with `crypto.timingSafeEqual`.
 * - Rejects unauthenticated upgrades with HTTP 401 before switching protocols.
 *
 * Supported RPC methods:
 * - `plugin.list`
 * - `plugin.status` (`{ id?: string }`)
 * - `plugin.reload` (`{ id: string }`)
 */

import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";
import type { WsConnection } from "@y7nt/sdk";
import {
  attachWsConnection,
  computeWebSocketAccept,
  extractBearerToken,
  generateBearerToken,
  timingSafeEqualToken,
} from "./router";

export interface HmrPluginController {
  list(): unknown[];
  getStatus(id: string): unknown;
  reloadPlugin(id: string, opts?: { autoReload?: boolean }): Promise<unknown>;
}

export interface HmrBridgeOptions {
  /** Must be loopback (`127.0.0.1` default). */
  host?: string;
  /** Listen port (0 for ephemeral). */
  port?: number;
  /** Mandatory Bearer token; auto-generated CSPRNG token if omitted. */
  token?: string;
  /** WebSocket path (default: "/hmr"). */
  path?: string;
  /**
   * Allow `?token=` query parameter authentication as a legacy fallback.
   * Defaults to `false` to prefer `Authorization: Bearer <token>` headers.
   */
  allowQueryToken?: boolean;
  /** Controller handling plugin list/status/reload calls. */
  controller: HmrPluginController;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export class HmrBridge {
  public readonly host: string;
  public readonly path: string;
  public readonly token: string;
  private readonly requestedPort: number;
  private readonly allowQueryToken: boolean;
  private readonly controller: HmrPluginController;
  private readonly clients = new Set<WsConnection>();
  private readonly sockets = new Set<Duplex>();
  private server?: Server;
  private boundPort = 0;
  private nextClientId = 1;

  constructor(options: HmrBridgeOptions) {
    this.host = options.host ?? "127.0.0.1";
    if (this.host !== "127.0.0.1" && this.host !== "localhost" && this.host !== "::1") {
      throw new Error(
        `HmrBridge must bind to a loopback address (got "${this.host}")`,
      );
    }
    this.requestedPort = options.port ?? 0;
    this.path = options.path ?? "/hmr";
    this.allowQueryToken = options.allowQueryToken === true;
    this.token = options.token ?? generateBearerToken();
    if (!this.token) {
      throw new Error("HmrBridge requires a non-empty Bearer token");
    }
    this.controller = options.controller;
  }

  get port(): number {
    return this.boundPort || this.requestedPort;
  }

  get url(): string {
    const h = this.host.includes(":") ? `[${this.host}]` : this.host;
    return `ws://${h}:${this.port}${this.path}`;
  }

  private verifyUpgradeAuth(req: IncomingMessage, parsedUrl: URL): boolean {
    const headerToken = extractBearerToken(req.headers.authorization);
    if (headerToken && timingSafeEqualToken(this.token, headerToken)) return true;
    if (this.allowQueryToken) {
      const queryToken = parsedUrl.searchParams.get("token") ?? undefined;
      if (queryToken && timingSafeEqualToken(this.token, queryToken)) return true;
    }
    return false;
  }

  private async handleRpc(conn: WsConnection, rawText: string): Promise<void> {
    let req: JsonRpcRequest;
    try {
      req = JSON.parse(rawText) as JsonRpcRequest;
    } catch {
      conn.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        }),
      );
      return;
    }

    const id = req.id ?? null;
    if (!req || typeof req.method !== "string") {
      conn.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          error: { code: -32600, message: "Invalid Request" },
        }),
      );
      return;
    }

    const params = req.params ?? {};
    try {
      let result: unknown;
      switch (req.method) {
        case "plugin.list": {
          result = this.controller.list();
          break;
        }
        case "plugin.status": {
          const pluginId = typeof params.id === "string" ? params.id : undefined;
          if (pluginId) {
            const status = this.controller.getStatus(pluginId);
            if (status === undefined) {
              conn.send(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id,
                  error: { code: -32004, message: `Plugin "${pluginId}" not found` },
                }),
              );
              return;
            }
            result = status;
          } else {
            result = this.controller.list();
          }
          break;
        }
        case "plugin.reload": {
          const pluginId = typeof params.id === "string" ? params.id : "";
          if (!pluginId) {
            conn.send(
              JSON.stringify({
                jsonrpc: "2.0",
                id,
                error: { code: -32602, message: 'Missing required string param "id"' },
              }),
            );
            return;
          }
          const autoReload = typeof params.autoReload === "boolean" ? params.autoReload : undefined;
          result = autoReload !== undefined
            ? await this.controller.reloadPlugin(pluginId, { autoReload })
            : await this.controller.reloadPlugin(pluginId);
          this.broadcast("plugin.reloaded", { id: pluginId, result });
          break;
        }
        default: {
          conn.send(
            JSON.stringify({
              jsonrpc: "2.0",
              id,
              error: { code: -32601, message: `Method not found: ${req.method}` },
            }),
          );
          return;
        }
      }

      conn.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          result,
        }),
      );
    } catch (err) {
      conn.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32000,
            message: err instanceof Error ? err.message : String(err),
          },
        }),
      );
    }
  }

  broadcast(method: string, params: unknown): void {
    const payload = JSON.stringify({ jsonrpc: "2.0", method, params });
    for (const client of [...this.clients]) {
      client.send(payload);
    }
  }

  start(): Promise<{ host: string; port: number; url: string; token: string }> {
    if (this.server?.listening) {
      return Promise.resolve({
        host: this.host,
        port: this.port,
        url: this.url,
        token: this.token,
      });
    }

    return new Promise((resolveStart, rejectStart) => {
      const server = createServer((_req, res) => {
        res.statusCode = 426;
        res.setHeader("Content-Type", "text/plain");
        res.end("Upgrade Required");
      });

      server.on("upgrade", (req, socket) => {
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(req.url ?? "/", `http://${this.host}:${this.port || 80}`);
        } catch {
          socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
          socket.destroy();
          return;
        }

        if (parsedUrl.pathname !== this.path) {
          socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
          socket.destroy();
          return;
        }

        const upgrade = String(req.headers.upgrade ?? "").toLowerCase();
        const key = req.headers["sec-websocket-key"];
        if (upgrade !== "websocket" || typeof key !== "string" || !key.trim()) {
          socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
          socket.destroy();
          return;
        }

        if (!this.verifyUpgradeAuth(req, parsedUrl)) {
          socket.write(
            "HTTP/1.1 401 Unauthorized\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nUnauthorized",
          );
          socket.destroy();
          return;
        }

        const accept = computeWebSocketAccept(key);
        socket.write(
          [
            "HTTP/1.1 101 Switching Protocols",
            "Upgrade: websocket",
            "Connection: Upgrade",
            `Sec-WebSocket-Accept: ${accept}`,
            "",
            "",
          ].join("\r\n"),
        );

        this.sockets.add(socket);
        const conn = attachWsConnection(socket, {
          id: `hmr-${this.nextClientId++}`,
          path: parsedUrl.pathname,
          query: {},
          headers: req.headers,
          authenticated: true,
        });
        this.clients.add(conn);

        conn.onMessage((data, isBinary) => {
          if (isBinary) return;
          void this.handleRpc(conn, data as string);
        });
        conn.onClose(() => {
          this.clients.delete(conn);
          this.sockets.delete(socket);
        });
      });

      server.once("error", rejectStart);
      server.listen(this.requestedPort, this.host, () => {
        server.removeListener("error", rejectStart);
        const addr = server.address();
        this.server = server;
        if (addr && typeof addr === "object") {
          this.boundPort = addr.port;
        }
        resolveStart({
          host: this.host,
          port: this.port,
          url: this.url,
          token: this.token,
        });
      });
    });
  }

  stop(): Promise<void> {
    for (const client of [...this.clients]) {
      client.close(1001, "Server shutting down");
    }
    this.clients.clear();
    for (const sock of this.sockets) {
      try {
        sock.destroy();
      } catch {
        // Ignore
      }
    }
    this.sockets.clear();

    const server = this.server;
    this.server = undefined;
    if (!server) return Promise.resolve();
    return new Promise((resolveStop) => {
      server.close(() => resolveStop());
    });
  }
}

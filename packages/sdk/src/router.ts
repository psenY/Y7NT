/**
 * Namespaced HTTP, SSE, and WebSocket plugin router contracts.
 * Hosted on a single local server (default 127.0.0.1 + Bearer auth for
 * privileged routes) so plugins never fight over ports or expose LAN sockets.
 */

import type { EffectDisposer } from "./context";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";

export interface RouterRequest {
  readonly method: HttpMethod;
  /** Route path relative to the plugin namespace mount point. */
  readonly path: string;
  /** Full raw request URL path including mount prefix and query string. */
  readonly rawUrl: string;
  /** Path parameters extracted from `:param` segments. */
  readonly params: Record<string, string>;
  /** Parsed query string parameters. */
  readonly query: Record<string, string | string[]>;
  /** Lower-cased HTTP headers. */
  readonly headers: Record<string, string | string[] | undefined>;
  /** Raw request body bytes when present. */
  readonly rawBody?: Uint8Array;
  /** Parsed JSON/text body when content-type is JSON/text. */
  readonly body?: unknown;
  /** Whether the request passed host Bearer token authentication. */
  readonly authenticated: boolean;
}

export interface RouterResponse {
  status(code: number): RouterResponse;
  header(name: string, value: string): RouterResponse;
  json(data: unknown): void;
  text(content: string, contentType?: string): void;
  send(body: Uint8Array | string, contentType?: string): void;
  empty(code?: number): void;
  readonly sent: boolean;
}

export type RouteHandler = (
  req: RouterRequest,
  res: RouterResponse,
) => void | Promise<void>;

export interface WsConnection {
  readonly id: string;
  readonly path: string;
  readonly query: Record<string, string | string[]>;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly authenticated: boolean;
  /** Bytes queued for transmission on the underlying socket, when available. */
  readonly bufferedAmount?: number;
  /** WebSocket readyState constant (0=CONNECTING, 1=OPEN, 2=CLOSING, 3=CLOSED), when available. */
  readonly readyState?: number;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  /** Sends a WebSocket ping control frame when supported by the host transport. */
  ping?(data?: Uint8Array | string): void;
  /** Sends a WebSocket pong control frame when supported by the host transport. */
  pong?(data?: Uint8Array | string): void;
  onMessage(handler: (data: string | Uint8Array, isBinary: boolean) => void): EffectDisposer;
  onClose(handler: (code: number, reason: string) => void): EffectDisposer;
  onError(handler: (err: Error) => void): EffectDisposer;
  /** Registers a handler for incoming pong control frames when supported. */
  onPong?(handler: (data: Uint8Array) => void): EffectDisposer;
}

export type WsHandler = (conn: WsConnection) => void | Promise<void>;

export interface SseConnection {
  readonly id: string;
  readonly path: string;
  readonly query: Record<string, string | string[]>;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly authenticated: boolean;
  readonly closed: boolean;
  readonly bufferedAmount: number;
  send(event: string, data: unknown, id?: string): boolean;
  comment(text?: string): boolean;
  close(): void;
  onClose(handler: () => void): EffectDisposer;
}

export type SseHandler = (conn: SseConnection) => void | Promise<void>;

export interface RouteOptions {
  /** Whether host Bearer authentication is required (default: true). */
  auth?: boolean;
}

export interface SseRouteOptions extends RouteOptions {}

export interface PluginRouter {
  /** Base URL path mounted for authenticated plugin APIs (`/api/plugins/<id>`). */
  readonly authBasePath: string;
  /** Base URL path mounted for public plugin APIs (`/plugins/<id>/api`). */
  readonly publicBasePath: string;
  /** Base URL path mounted for plugin static/page assets (`/plugins/<id>/page`). */
  readonly pageBasePath: string;

  get(path: string, handler: RouteHandler, options?: RouteOptions): EffectDisposer;
  post(path: string, handler: RouteHandler, options?: RouteOptions): EffectDisposer;
  put(path: string, handler: RouteHandler, options?: RouteOptions): EffectDisposer;
  patch(path: string, handler: RouteHandler, options?: RouteOptions): EffectDisposer;
  delete(path: string, handler: RouteHandler, options?: RouteOptions): EffectDisposer;
  route(
    method: HttpMethod,
    path: string,
    handler: RouteHandler,
    options?: RouteOptions,
  ): EffectDisposer;

  /** Registers an SSE (`text/event-stream`) GET route under this plugin's namespace when supported. */
  sse?(path: string, handler: SseHandler, options?: SseRouteOptions): EffectDisposer;

  /** Registers a WebSocket handler under this plugin's namespace. */
  ws(path: string, handler: WsHandler, options?: RouteOptions): EffectDisposer;

  /** Registers a static directory mounted under `/plugins/<id>/page/<prefix>`. */
  static(prefix: string, directory: string, options?: RouteOptions): EffectDisposer;
}

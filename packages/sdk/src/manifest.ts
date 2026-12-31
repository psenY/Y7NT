/**
 * Manifest vNext types and JSON Schema for Y7NT plugins.
 * Designed for Electron 40+ multi-mode (GUI + headless) hosts with
 * declarative service dependencies, privileged scheme merging, and
 * schema-driven settings UI.
 */

export type PluginMode = "gui" | "headless";

export type PluginPlatform = "win32" | "linux" | "darwin";

export type PluginPermission =
  | "ipc:observe"
  | "ipc:transform"
  | "native:read"
  | "native:listener"
  | "native:service"
  | "preload:register"
  | "scheme:register"
  | "window:observe"
  | "window:control"
  | "router:http"
  | "router:ws"
  | "storage:global"
  | "storage:account"
  | "fs:plugin-data"
  | "network:external"
  | (string & {});

export interface PluginEnginesSpec {
  /** Semver range for Y7NT host runtime (e.g. ">=0.1.0"). */
  y7nt: string;
  /** Optional Node.js semver range (e.g. ">=22.0.0"). */
  node?: string;
  /** Optional Electron semver range (e.g. ">=40.0.0"). */
  electron?: string;
  /** Optional QQNT version range or list. */
  qqnt?: string;
}

export interface PluginEntryPoints {
  /** Main-process entrypoint (relative to plugin root). */
  main?: string;
  /** Preload script entrypoint (relative to plugin root). */
  preload?: string;
  /** Renderer entrypoint (relative to plugin root). */
  renderer?: string;
}

export interface ManifestSchemePrivileges {
  standard?: boolean;
  secure?: boolean;
  bypassCSP?: boolean;
  allowServiceWorkers?: boolean;
  supportFetchAPI?: boolean;
  corsEnabled?: boolean;
  stream?: boolean;
  codeCache?: boolean;
}

export interface ManifestSchemeSpec {
  scheme: string;
  privileges: ManifestSchemePrivileges;
}

export interface PluginServicesSpec {
  /** Service identifiers exported by this plugin. */
  provides?: string[];
  /** Hard service dependencies; plugin will not activate until satisfied. */
  required?: string[];
  /** Optional service dependencies; passed if available at activation. */
  optional?: string[];
}

export interface PluginConfigFieldSchema {
  type: "boolean" | "string" | "number" | "integer" | "enum" | "array" | "object";
  title?: string;
  description?: string;
  default?: unknown;
  secret?: boolean;
  enum?: Array<string | number | boolean>;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  items?: PluginConfigFieldSchema;
  properties?: Record<string, PluginConfigFieldSchema>;
}

export interface ManifestVNext {
  /** Schema identifier; 2+ denotes Manifest vNext. */
  manifestVersion?: 2;
  /** Unique reverse-domain or kebab-case plugin identifier. */
  id: string;
  /** Human-readable display name. */
  name: string;
  /** Semantic version string. */
  version: string;
  /** Optional short description. */
  description?: string;
  /** Optional author metadata. */
  author?: string | { name: string; url?: string; email?: string };
  /** Optional SPDX license identifier. */
  license?: string;
  /** Optional homepage / repository URL. */
  homepage?: string;
  /** Runtime compatibility constraints. */
  engines: PluginEnginesSpec;
  /** Supported host runtime modes. */
  mode: PluginMode[];
  /** Supported operating systems. */
  platforms: PluginPlatform[];
  /** Process entrypoints relative to the plugin directory. */
  entry: PluginEntryPoints;
  /** Custom Electron protocol schemes merged pre-ready by the host. */
  schemes?: ManifestSchemeSpec[];
  /** Requested host capabilities / permissions. */
  permissions?: PluginPermission[];
  /** Service dependency graph declarations. */
  services?: PluginServicesSpec;
  /** Declarative configuration schema rendered by the host settings UI. */
  configSchema?: Record<string, PluginConfigFieldSchema>;
}

/**
 * Standard JSON Schema (Draft 2020-12) describing Manifest vNext.
 * Zero external runtime validator dependencies required.
 */
export const MANIFEST_VNEXT_JSON_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://y7nt.dev/schemas/manifest-vnext.schema.json",
  title: "Y7NT Plugin Manifest vNext",
  type: "object",
  additionalProperties: false,
  required: ["id", "name", "version", "engines", "mode", "platforms", "entry"],
  properties: {
    manifestVersion: { type: "integer", const: 2 },
    id: {
      type: "string",
      pattern: "^[a-z0-9][a-z0-9._-]{0,127}$",
      description: "Unique kebab-case or reverse-domain plugin identifier.",
    },
    name: { type: "string", minLength: 1, maxLength: 128 },
    version: {
      type: "string",
      pattern:
        "^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-((?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\\.(?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\\+([0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*))?$",
    },
    description: { type: "string", maxLength: 512 },
    author: {
      oneOf: [
        { type: "string", minLength: 1 },
        {
          type: "object",
          additionalProperties: false,
          required: ["name"],
          properties: {
            name: { type: "string", minLength: 1 },
            url: { type: "string" },
            email: { type: "string" },
          },
        },
      ],
    },
    license: { type: "string" },
    homepage: { type: "string" },
    engines: {
      type: "object",
      additionalProperties: false,
      required: ["y7nt"],
      properties: {
        y7nt: { type: "string", minLength: 1 },
        node: { type: "string", minLength: 1 },
        electron: { type: "string", minLength: 1 },
        qqnt: { type: "string", minLength: 1 },
      },
    },
    mode: {
      type: "array",
      minItems: 1,
      uniqueItems: true,
      items: { type: "string", enum: ["gui", "headless"] },
    },
    platforms: {
      type: "array",
      minItems: 1,
      uniqueItems: true,
      items: { type: "string", enum: ["win32", "linux", "darwin"] },
    },
    entry: {
      type: "object",
      additionalProperties: false,
      minProperties: 1,
      properties: {
        main: { type: "string", minLength: 1 },
        preload: { type: "string", minLength: 1 },
        renderer: { type: "string", minLength: 1 },
      },
    },
    schemes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["scheme", "privileges"],
        properties: {
          scheme: {
            type: "string",
            pattern: "^[a-z][a-z0-9+.-]*$",
          },
          privileges: {
            type: "object",
            additionalProperties: false,
            properties: {
              standard: { type: "boolean" },
              secure: { type: "boolean" },
              bypassCSP: { type: "boolean" },
              allowServiceWorkers: { type: "boolean" },
              supportFetchAPI: { type: "boolean" },
              corsEnabled: { type: "boolean" },
              stream: { type: "boolean" },
              codeCache: { type: "boolean" },
            },
          },
        },
      },
    },
    permissions: {
      type: "array",
      uniqueItems: true,
      items: { type: "string", minLength: 1 },
    },
    services: {
      type: "object",
      additionalProperties: false,
      properties: {
        provides: {
          type: "array",
          uniqueItems: true,
          items: { type: "string", minLength: 1 },
        },
        required: {
          type: "array",
          uniqueItems: true,
          items: { type: "string", minLength: 1 },
        },
        optional: {
          type: "array",
          uniqueItems: true,
          items: { type: "string", minLength: 1 },
        },
      },
    },
    configSchema: {
      type: "object",
      description: "Declarative per-field configuration schema rendered by the host settings UI.",
      additionalProperties: {
        type: "object",
        additionalProperties: false,
        required: ["type"],
        properties: {
          type: {
            type: "string",
            enum: ["boolean", "string", "number", "integer", "enum", "array", "object"],
            description: "Field value type ('enum' denotes a discrete choice field in Y7NT settings UI).",
          },
          title: { type: "string", description: "Human-readable field label." },
          description: { type: "string", description: "Optional helper text shown below the control." },
          default: { description: "Default value used when no user override is stored." },
          secret: { type: "boolean", description: "Mask value in UI and redact from diagnostic exports." },
          enum: { type: "array", description: "Allowed discrete values for enum fields." },
          minimum: { type: "number", description: "Inclusive lower bound for numeric values." },
          maximum: { type: "number", description: "Inclusive upper bound for numeric values." },
          minLength: { type: "integer", minimum: 0, description: "Minimum length for string values." },
          maxLength: { type: "integer", minimum: 0, description: "Maximum length for string values." },
          pattern: { type: "string", description: "Regular expression pattern for string values." },
          items: { type: "object", description: "Nested schema for array elements." },
          properties: { type: "object", description: "Nested schemas for object properties." },
        },
      },
    },
  },
} as const;

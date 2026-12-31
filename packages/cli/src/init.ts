/**
 * `y7nt init`: scaffolds a new Y7NT plugin with a valid Manifest vNext,
 * TypeScript entrypoints, and package.json (zero external runtime deps).
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { Y7NT_VERSION } from "@y7nt/core";
import type { ManifestVNext } from "@y7nt/sdk";

export type PluginTemplate = "bot" | "ui";

export interface InitOptions {
  /** Target directory where plugin files will be written. */
  dir: string;
  /** Template kind: "bot" (headless/native) or "ui" (gui/settings). */
  template: PluginTemplate;
  /** Optional plugin id (defaults to sanitized directory name). */
  id?: string;
  /** Optional display name. */
  name?: string;
  /** Optional description. */
  description?: string;
  /** Optional author string. */
  author?: string;
  /** Allow overwriting files in an existing directory. */
  force?: boolean;
}

export interface InitResult {
  pluginDir: string;
  id: string;
  template: PluginTemplate;
  filesCreated: string[];
  manifest: ManifestVNext;
}

export function sanitizePluginId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+/g, "-")
    .slice(0, 128);
  return cleaned || "y7nt-plugin";
}

function toDisplayName(id: string): string {
  return id
    .split(/[-_.]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function buildManifest(options: {
  id: string;
  name: string;
  description: string;
  author?: string;
  template: PluginTemplate;
}): ManifestVNext {
  const isUi = options.template === "ui";
  return {
    manifestVersion: 2,
    id: options.id,
    name: options.name,
    version: "0.1.0",
    description: options.description,
    ...(options.author ? { author: options.author } : {}),
    license: "MIT",
    engines: {
      y7nt: `>=${Y7NT_VERSION}`,
      node: ">=22.0.0",
    },
    mode: isUi ? ["gui"] : ["headless", "gui"],
    platforms: ["win32", "linux", "darwin"],
    entry: isUi
      ? {
          main: "./dist/index.js",
          preload: "./dist/preload.js",
          renderer: "./dist/renderer.js",
        }
      : {
          main: "./dist/index.js",
        },
    permissions: isUi
      ? ["ipc:observe", "preload:register", "window:observe", "router:http"]
      : ["native:read", "native:listener", "router:http", "router:ws"],
    configSchema: {
      enabled: {
        type: "boolean",
        title: "Enabled",
        description: "Toggle plugin functionality.",
        default: true,
      },
    },
  };
}

function buildPackageJson(manifest: ManifestVNext): string {
  return `${JSON.stringify(
    {
      name: manifest.id,
      version: manifest.version,
      description: manifest.description ?? "",
      license: "MIT",
      type: "module",
      main: "./dist/index.js",
      scripts: {
        build: "tsc",
        typecheck: "tsc --noEmit",
      },
      devDependencies: {
        "@y7nt/sdk": `^${Y7NT_VERSION}`,
        typescript: "^7.1.2",
      },
      engines: {
        node: ">=22.0.0",
      },
    },
    null,
    2,
  )}\n`;
}

function buildTsConfig(): string {
  return `${JSON.stringify(
    {
      compilerOptions: {
        target: "ES2023",
        module: "ESNext",
        moduleResolution: "Bundler",
        outDir: "./dist",
        rootDir: "./src",
        strict: true,
        skipLibCheck: true,
        declaration: true,
      },
      include: ["src/**/*.ts"],
    },
    null,
    2,
  )}\n`;
}

function buildBotEntry(id: string): string {
  return `import type { PluginContext, PluginLifecycleHooks } from "@y7nt/sdk";

const plugin: PluginLifecycleHooks = {
  async activate(ctx: PluginContext) {
    ctx.logger.info("Bot plugin activated", { id: "${id}", mode: ctx.mode });

    // Authenticated status route: GET /api/plugins/${id}/status
    ctx.effect(
      ctx.router.get("/status", (_req, res) => {
        res.json({
          id: ctx.manifest.id,
          version: ctx.manifest.version,
          loggedIn: ctx.native.isLoggedIn(),
          metrics: ctx.getMetrics(),
        });
      }),
    );

    // Subscribe to incoming NTQQ kernel messages via ref-counted multicast hub
    ctx.effect(
      ctx.native.hub.subscribe("Msg", "onRecvMsg", (args, meta) => {
        ctx.logger.debug("Observed kernel message event", {
          service: meta.service,
          origin: meta.origin,
          count: args.length,
        });
      }),
    );
  },

  async deactivate(ctx: PluginContext) {
    ctx.logger.info("Bot plugin deactivated");
  },
};

export default plugin;
`;
}

function buildUiMainEntry(id: string): string {
  return `import type { PluginContext, PluginLifecycleHooks } from "@y7nt/sdk";

const plugin: PluginLifecycleHooks = {
  async activate(ctx: PluginContext) {
    ctx.logger.info("UI plugin activated", { id: "${id}", mode: ctx.mode });

    // Register declarative settings page in the host GUI
    ctx.effect(
      ctx.electron.registerSettingsPage({
        id: ctx.manifest.id,
        title: ctx.manifest.name,
        fields: [
          {
            key: "enabled",
            type: "boolean",
            title: "Enabled",
            default: true,
          },
        ],
      }),
    );

    // Authenticated API endpoint: GET /api/plugins/${id}/state
    ctx.effect(
      ctx.router.get("/state", (_req, res) => {
        res.json({
          id: ctx.manifest.id,
          config: ctx.config.get(),
        });
      }),
    );
  },

  async deactivate(ctx: PluginContext) {
    ctx.logger.info("UI plugin deactivated");
  },
};

export default plugin;
`;
}

function buildUiPreloadEntry(id: string): string {
  return `import type { RendererToolkitApi } from "@y7nt/sdk/preload";

export function setupPreload(api: RendererToolkitApi): void {
  // Runs once per frame inside the host unified preload registry.
  void api.getConfig().then((cfg) => {
    console.debug("[${id}] preload ready", cfg);
  });
}
`;
}

function buildUiRendererEntry(id: string): string {
  return `import type { RendererToolkitApi } from "@y7nt/sdk/renderer";

export function onRendererReady(api: RendererToolkitApi): void {
  api.registerSettingsPage({
    id: "${id}",
    title: "${toDisplayName(id)}",
    fields: [
      {
        key: "enabled",
        type: "boolean",
        title: "Enabled",
        default: true,
      },
    ],
  });
}
`;
}

export function scaffoldPlugin(options: InitOptions): InitResult {
  const pluginDir = resolve(options.dir);
  const id = sanitizePluginId(options.id ?? basename(pluginDir));
  const name = options.name?.trim() || toDisplayName(id);
  const description =
    options.description?.trim() ||
    (options.template === "ui"
      ? `Y7NT UI plugin: ${name}`
      : `Y7NT headless bot plugin: ${name}`);

  const manifestPath = join(pluginDir, "manifest.json");
  if (existsSync(manifestPath) && !options.force) {
    throw new Error(
      `Directory "${pluginDir}" already contains manifest.json (pass --force to overwrite)`,
    );
  }

  const manifest = buildManifest({
    id,
    name,
    description,
    author: options.author,
    template: options.template,
  });

  const srcDir = join(pluginDir, "src");
  mkdirSync(srcDir, { recursive: true });

  const filesCreated: string[] = [];
  const write = (relPath: string, content: string): void => {
    const abs = join(pluginDir, relPath);
    writeFileSync(abs, content, "utf8");
    filesCreated.push(abs);
  };

  write("manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
  write("package.json", buildPackageJson(manifest));
  write("tsconfig.json", buildTsConfig());

  if (options.template === "ui") {
    write("src/index.ts", buildUiMainEntry(id));
    write("src/preload.ts", buildUiPreloadEntry(id));
    write("src/renderer.ts", buildUiRendererEntry(id));
  } else {
    write("src/index.ts", buildBotEntry(id));
  }

  return { pluginDir, id, template: options.template, filesCreated, manifest };
}

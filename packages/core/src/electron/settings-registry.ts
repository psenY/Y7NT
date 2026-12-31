/**
 * Declarative settings schema registry, custom view mount slots, and Electron 40
 * `webUtils.getPathForFile(file)` wrapper replacing removed `File.prototype.path`.
 */

import type {
  EffectDisposer,
  SettingsPageRegistration,
  SettingsSchemaField,
} from "@y7nt/sdk";

export interface SettingsViewSlot {
  /** Unique slot identifier. */
  id: string;
  /** Optional parent settings page ID. */
  pageId?: string;
  /** Optional sort order (lower renders first). */
  order?: number;
  /** Mounts custom UI into a container and optionally returns a cleanup disposer. */
  mount(container: unknown): void | EffectDisposer;
}

export interface WebUtilsLike {
  getPathForFile(file: unknown): string;
}

export interface FieldValidationResult {
  valid: boolean;
  error?: string;
}

export interface SettingsRegistry {
  /** Registers a declarative settings page and returns an `EffectDisposer`. */
  registerPage(page: SettingsPageRegistration): EffectDisposer;
  /** Lists all registered settings pages sorted by `order` asc, then `id` asc. */
  listPages(): SettingsPageRegistration[];
  /** Gets a single registered settings page by ID. */
  getPage(id: string): SettingsPageRegistration | undefined;
  /** Registers a custom settings view mount slot and returns an `EffectDisposer`. */
  registerSlot(slot: SettingsViewSlot): EffectDisposer;
  /** Lists registered view slots (optionally filtered by `pageId`). */
  listSlots(pageId?: string): SettingsViewSlot[];
  /** Mounts all matching slots into a container and returns a combined disposer. */
  mountSlots(pageId: string, container: unknown): EffectDisposer;
  /** Observes registry mutations (page/slot registration or disposal). */
  onChange(listener: () => void): EffectDisposer;
  /** Clears all pages, slots, and listeners. */
  dispose(): void;
}

/**
 * Electron 40 removed `File.prototype.path`. Always resolve dropped/selected
 * file paths through `webUtils.getPathForFile(file)`.
 */
export function resolvePathForFile(
  webUtils: WebUtilsLike | undefined | null,
  file: unknown,
): string | undefined {
  if (!file) {
    return undefined;
  }
  if (!webUtils || typeof webUtils.getPathForFile !== "function") {
    throw new TypeError(
      "Electron 40 webUtils.getPathForFile is required (File.prototype.path was removed)",
    );
  }
  const resolved = webUtils.getPathForFile(file);
  return typeof resolved === "string" && resolved.length > 0
    ? resolved
    : undefined;
}

const UNSAFE_OBJECT_KEYS = new Set<string>(["__proto__", "constructor", "prototype"]);

/**
 * Lightweight runtime validator for declarative `SettingsSchemaField` entries.
 */
export function validateSettingsFieldValue(
  field: SettingsSchemaField,
  value: unknown,
): FieldValidationResult {
  switch (field.type) {
    case "boolean":
      return typeof value === "boolean"
        ? { valid: true }
        : { valid: false, error: `Field "${field.key}" must be a boolean` };
    case "string": {
      if (typeof value !== "string") {
        return { valid: false, error: `Field "${field.key}" must be a string` };
      }
      if (field.minLength !== undefined && value.length < field.minLength) {
        return {
          valid: false,
          error: `Field "${field.key}" length must be >= ${field.minLength}`,
        };
      }
      if (field.maxLength !== undefined && value.length > field.maxLength) {
        return {
          valid: false,
          error: `Field "${field.key}" length must be <= ${field.maxLength}`,
        };
      }
      if (field.pattern !== undefined) {
        let re: RegExp;
        try {
          re = new RegExp(field.pattern);
        } catch {
          return {
            valid: false,
            error: `Field "${field.key}" has invalid pattern ${field.pattern}`,
          };
        }
        if (!re.test(value)) {
          return {
            valid: false,
            error: `Field "${field.key}" does not match pattern ${field.pattern}`,
          };
        }
      }
      return { valid: true };
    }
    case "number":
    case "integer": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return { valid: false, error: `Field "${field.key}" must be a number` };
      }
      if (field.type === "integer" && !Number.isInteger(value)) {
        return { valid: false, error: `Field "${field.key}" must be an integer` };
      }
      if (field.minimum !== undefined && value < field.minimum) {
        return {
          valid: false,
          error: `Field "${field.key}" must be >= ${field.minimum}`,
        };
      }
      if (field.maximum !== undefined && value > field.maximum) {
        return {
          valid: false,
          error: `Field "${field.key}" must be <= ${field.maximum}`,
        };
      }
      return { valid: true };
    }
    case "enum": {
      if (!Array.isArray(field.enum)) {
        return { valid: true };
      }
      return field.enum.includes(value as string | number | boolean)
        ? { valid: true }
        : {
            valid: false,
            error: `Field "${field.key}" must be one of: ${field.enum.join(", ")}`,
          };
    }
    case "array":
      return Array.isArray(value)
        ? { valid: true }
        : { valid: false, error: `Field "${field.key}" must be an array` };
    case "object": {
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        return { valid: false, error: `Field "${field.key}" must be an object` };
      }
      for (const k of Object.keys(value)) {
        if (UNSAFE_OBJECT_KEYS.has(k)) {
          return {
            valid: false,
            error: `Field "${field.key}" contains forbidden key "${k}"`,
          };
        }
      }
      return { valid: true };
    }
  }
}

export function createSettingsRegistry(): SettingsRegistry {
  const pages = new Map<string, SettingsPageRegistration>();
  const slots = new Map<string, SettingsViewSlot>();
  const listeners = new Set<() => void>();

  const notify = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // Isolate subscriber errors.
      }
    }
  };

  const registerPage = (page: SettingsPageRegistration): EffectDisposer => {
    if (!page.id || typeof page.id !== "string") {
      throw new TypeError("Settings page must define a non-empty string id");
    }
    if (!page.title || typeof page.title !== "string") {
      throw new TypeError(`Settings page "${page.id}" must define a non-empty title`);
    }
    const stored: SettingsPageRegistration = {
      ...page,
      fields: page.fields ? page.fields.map((f) => ({ ...f })) : undefined,
    };
    pages.set(page.id, stored);
    notify();

    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      if (pages.get(page.id) === stored) {
        pages.delete(page.id);
        notify();
      }
    };
  };

  const listPages = (): SettingsPageRegistration[] => {
    return [...pages.values()]
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id))
      .map((p) => ({
        ...p,
        fields: p.fields ? p.fields.map((f) => ({ ...f })) : undefined,
      }));
  };

  const registerSlot = (slot: SettingsViewSlot): EffectDisposer => {
    if (!slot.id || typeof slot.id !== "string") {
      throw new TypeError("Settings slot must define a non-empty string id");
    }
    if (typeof slot.mount !== "function") {
      throw new TypeError(`Settings slot "${slot.id}" must define a mount function`);
    }
    slots.set(slot.id, slot);
    notify();

    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      if (slots.get(slot.id) === slot) {
        slots.delete(slot.id);
        notify();
      }
    };
  };

  const listSlots = (pageId?: string): SettingsViewSlot[] => {
    return [...slots.values()]
      .filter((s) => pageId === undefined || s.pageId === pageId)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
  };

  const mountSlots = (pageId: string, container: unknown): EffectDisposer => {
    const disposers: EffectDisposer[] = [];
    for (const slot of listSlots(pageId)) {
      const maybeDispose = slot.mount(container);
      if (typeof maybeDispose === "function") {
        disposers.push(maybeDispose);
      }
    }
    let disposed = false;
    return async () => {
      if (disposed) return;
      disposed = true;
      for (let i = disposers.length - 1; i >= 0; i--) {
        try {
          await disposers[i]!();
        } catch {
          // Ensure remaining slot disposers still run.
        }
      }
      disposers.length = 0;
    };
  };

  return {
    registerPage,
    listPages,
    getPage: (id) => {
      const p = pages.get(id);
      if (!p) return undefined;
      return {
        ...p,
        fields: p.fields ? p.fields.map((f) => ({ ...f })) : undefined,
      };
    },
    registerSlot,
    listSlots,
    mountSlots,
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      pages.clear();
      slots.clear();
      listeners.clear();
    },
  };
}

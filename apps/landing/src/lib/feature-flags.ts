function parseBooleanFlag(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "on") {
    return true;
  }
  if (normalized === "false" || normalized === "0" || normalized === "no" || normalized === "off") {
    return false;
  }
  return null;
}

/**
 * Landing-page feature flags resolved at build time.
 * Defaults to `false`. Set `PUBLIC_ENABLE_TEAM=true` to re-enable Team sections.
 */
export const FEATURE_FLAGS = {
  team: parseBooleanFlag(import.meta.env.PUBLIC_ENABLE_TEAM) ?? false,
} as const;

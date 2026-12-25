const TEAM_FLAG_STORAGE_KEY = "trackerdo-flag-team";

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
 * Resolves whether Team Hub & workspace team UI surfaces are enabled.
 * Defaults to `false`. Set `VITE_ENABLE_TEAM=true` at build time to enable.
 * In local dev (`import.meta.env.DEV`), `localStorage["trackerdo-flag-team"]`
 * can override the build-time value for testing.
 */
export function isTeamFeatureEnabled(): boolean {
  if (import.meta.env.DEV && typeof window !== "undefined") {
    try {
      const override = parseBooleanFlag(window.localStorage.getItem(TEAM_FLAG_STORAGE_KEY));
      if (override !== null) return override;
    } catch {
      // Ignore storage access restrictions
    }
  }
  return parseBooleanFlag(import.meta.env.VITE_ENABLE_TEAM) ?? false;
}

export const FEATURE_FLAGS = {
  team: isTeamFeatureEnabled(),
} as const;

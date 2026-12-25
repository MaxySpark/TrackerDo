import { TrackerDoApi } from "@trackerdo/api-contract";
import {
  clampWorkdayRolloverHour,
  isValidTimeZone,
  normalizeTimeZone,
  todayWorkdayIso,
} from "@trackerdo/domain";
import { Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { API_BASE_URL } from "./auth-client.js";

export const TIME_PREFS_STORAGE_KEY = "trackerdo-time-prefs";

export interface ActiveTimePrefsSnapshot {
  timezone: string;
  timezoneAutoDetect: boolean;
  workdayRolloverHour: number;
}

export function getBrowserTimeZone(): string {
  try {
    if (typeof Intl !== "undefined") {
      const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (isValidTimeZone(resolved)) return resolved;
    }
  } catch {
    // Fallback below
  }
  return "UTC";
}

function readStoredTimePrefs(): ActiveTimePrefsSnapshot {
  const browserTz = getBrowserTimeZone();
  if (typeof window === "undefined") {
    return { timezone: browserTz, timezoneAutoDetect: true, workdayRolloverHour: 0 };
  }
  try {
    const raw = window.localStorage.getItem(TIME_PREFS_STORAGE_KEY);
    if (!raw) {
      return { timezone: browserTz, timezoneAutoDetect: true, workdayRolloverHour: 0 };
    }
    const parsed = JSON.parse(raw) as Partial<ActiveTimePrefsSnapshot>;
    const autoDetect = parsed.timezoneAutoDetect !== false;
    const savedTz = isValidTimeZone(parsed.timezone) ? parsed.timezone : browserTz;
    return {
      timezone: autoDetect ? browserTz : savedTz,
      timezoneAutoDetect: autoDetect,
      workdayRolloverHour: clampWorkdayRolloverHour(parsed.workdayRolloverHour ?? 0),
    };
  } catch {
    return { timezone: browserTz, timezoneAutoDetect: true, workdayRolloverHour: 0 };
  }
}

let activeTimePrefs: ActiveTimePrefsSnapshot = readStoredTimePrefs();

export function getActiveTimePreferences(): ActiveTimePrefsSnapshot {
  return activeTimePrefs;
}

export function setActiveTimePreferences(next: Partial<ActiveTimePrefsSnapshot>): void {
  const merged: ActiveTimePrefsSnapshot = {
    timezone: normalizeTimeZone(next.timezone ?? activeTimePrefs.timezone, getBrowserTimeZone()),
    timezoneAutoDetect:
      next.timezoneAutoDetect !== undefined
        ? Boolean(next.timezoneAutoDetect)
        : activeTimePrefs.timezoneAutoDetect,
    workdayRolloverHour: clampWorkdayRolloverHour(
      next.workdayRolloverHour ?? activeTimePrefs.workdayRolloverHour,
    ),
  };
  activeTimePrefs = merged;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(TIME_PREFS_STORAGE_KEY, JSON.stringify(merged));
    } catch {
      // Ignore storage errors
    }
  }
}

const CredentialedFetchLayer = Layer.succeed(FetchHttpClient.Fetch, (input, init) => {
  const headers = new Headers(init?.headers);
  if (!headers.has("X-Timezone")) {
    headers.set("X-Timezone", activeTimePrefs.timezone || getBrowserTimeZone());
  }
  return globalThis.fetch(input, { ...init, headers, credentials: "include" });
});

const ApiHttpClientLayer = FetchHttpClient.layer.pipe(Layer.provide(CredentialedFetchLayer));

const clientEffect = HttpApiClient.make(TrackerDoApi, {
  transformClient: (client) =>
    client.pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl(API_BASE_URL))),
});

export function runApi<A, E>(
  fn: (client: HttpApiClient.ForApi<typeof TrackerDoApi>) => Effect.Effect<A, E>,
): Promise<A> {
  return Effect.runPromise(
    Effect.gen(function* () {
      const client = yield* clientEffect;
      return yield* fn(client);
    }).pipe(Effect.provide(ApiHttpClientLayer)),
  );
}

export function extractApiErrorMessage(err: unknown, fallback: string): string {
  if (!err) return fallback;
  if (typeof err === "string" && err.trim()) return err.trim();
  if (typeof err === "object") {
    const rec = err as Record<string, unknown>;
    if (typeof rec.message === "string" && rec.message.trim()) {
      const msg = rec.message.trim();
      // Unwrap JSON error payloads if wrapped by HttpClient / FiberFailure
      if (msg.startsWith("{")) {
        try {
          const parsed = JSON.parse(msg) as { message?: string; error?: string };
          if (parsed.message?.trim()) return parsed.message.trim();
          if (parsed.error?.trim()) return parsed.error.trim();
        } catch {
          // Fall through to raw message
        }
      }
      return msg;
    }
    if (rec.cause && typeof rec.cause === "object") {
      const nested = extractApiErrorMessage(rec.cause, "");
      if (nested) return nested;
    }
  }
  return fallback;
}

export function todayIso(): string {
  return todayWorkdayIso(activeTimePrefs.timezone, activeTimePrefs.workdayRolloverHour);
}

export function currentMonthIso(): string {
  return todayIso().slice(0, 7);
}

export async function uploadTaskImage(file: File): Promise<string> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(`${API_BASE_URL}/api/v1/uploads/image`, {
    method: "POST",
    credentials: "include",
    body: form,
  });
  const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
  if (!res.ok || !data.url) {
    throw new Error(data.error ?? `Image upload failed (${res.status})`);
  }
  return data.url;
}

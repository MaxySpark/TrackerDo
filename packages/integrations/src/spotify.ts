import type { StoredOAuthCredentials } from "./mcp-oauth.js";

export type SpotifyEntityType = "track" | "album" | "playlist" | "episode" | "show";

export interface ParsedSpotifyLink {
  type: SpotifyEntityType;
  id: string;
  uri: string;
  openUrl: string;
  embedUrl: string;
}

export interface SpotifyOEmbedInfo {
  title: string;
  thumbnailUrl: string | null;
  providerName: string;
}

export interface SpotifyTrackSnapshot {
  isPlaying: boolean;
  itemType: "track" | "episode";
  id: string;
  name: string;
  artists: string;
  albumName: string;
  albumImageUrl: string | null;
  durationMs: number;
  progressMs: number;
  uri: string;
  externalUrl: string;
  deviceId: string | null;
  deviceName: string | null;
  volumePercent: number | null;
  contextUri: string | null;
  recentlyPlayed: boolean;
}

export interface SpotifyPlaylistSummary {
  id: string;
  name: string;
  uri: string;
  externalUrl: string;
  embedUrl: string;
  imageUrl: string | null;
  trackCount: number;
  ownerName: string | null;
}

export interface SpotifyDeviceSummary {
  id: string;
  name: string;
  type: string;
  isActive: boolean;
  volumePercent: number | null;
}

export interface SpotifyProfileSummary {
  id: string;
  displayName: string;
  email: string | null;
  product: "premium" | "free" | "open" | "unknown";
  imageUrl: string | null;
}

export interface SpotifyControlAction {
  action: "play" | "pause" | "next" | "previous" | "seek" | "volume" | "transfer" | "play_uri";
  positionMs?: number;
  volumePercent?: number;
  deviceId?: string;
  uri?: string;
}

export const SPOTIFY_OAUTH_SCOPES = [
  "user-read-playback-state",
  "user-modify-playback-state",
  "user-read-currently-playing",
  "user-read-recently-played",
  "playlist-read-private",
  "playlist-read-collaborative",
  "user-read-private",
].join(" ");

export const DEFAULT_SPOTIFY_FOCUS_PRESETS: ReadonlyArray<{
  id: string;
  label: string;
  url: string;
  embedUrl: string;
  uri: string;
}> = [
  {
    id: "deep-focus",
    label: "Deep Focus",
    url: "https://open.spotify.com/playlist/37i9dQZF1DWZeKCadgRdKQ",
    embedUrl:
      "https://open.spotify.com/embed/playlist/37i9dQZF1DWZeKCadgRdKQ?utm_source=generator&theme=0",
    uri: "spotify:playlist:37i9dQZF1DWZeKCadgRdKQ",
  },
  {
    id: "lofi-beats",
    label: "Lo-Fi Code",
    url: "https://open.spotify.com/playlist/37i9dQZF1DWWQRwui0ExPn",
    embedUrl:
      "https://open.spotify.com/embed/playlist/37i9dQZF1DWWQRwui0ExPn?utm_source=generator&theme=0",
    uri: "spotify:playlist:37i9dQZF1DWWQRwui0ExPn",
  },
  {
    id: "coding-mode",
    label: "Coding Mode",
    url: "https://open.spotify.com/playlist/37i9dQZF1DX5trt9iWoHgX",
    embedUrl:
      "https://open.spotify.com/embed/playlist/37i9dQZF1DX5trt9iWoHgX?utm_source=generator&theme=0",
    uri: "spotify:playlist:37i9dQZF1DX5trt9iWoHgX",
  },
];

const SPOTIFY_ENTITY_TYPES = new Set<SpotifyEntityType>([
  "track",
  "album",
  "playlist",
  "episode",
  "show",
]);

export function parseSpotifyLink(raw: string | null | undefined): ParsedSpotifyLink | null {
  const value = raw?.trim();
  if (!value) return null;

  const uriMatch = /^spotify:(track|album|playlist|episode|show):([A-Za-z0-9]+)$/i.exec(value);
  if (uriMatch) {
    const type = uriMatch[1]?.toLowerCase() as SpotifyEntityType;
    const id = uriMatch[2] ?? "";
    if (!id || !SPOTIFY_ENTITY_TYPES.has(type)) return null;
    return {
      type,
      id,
      uri: `spotify:${type}:${id}`,
      openUrl: `https://open.spotify.com/${type}/${id}`,
      embedUrl: `https://open.spotify.com/embed/${type}/${id}?utm_source=generator&theme=0`,
    };
  }

  try {
    const u = new URL(value);
    const host = u.hostname.toLowerCase();
    if (host !== "open.spotify.com" && host !== "play.spotify.com") {
      return null;
    }
    const parts = u.pathname
      .split("/")
      .filter(Boolean)
      .filter((seg) => !/^intl-[a-z-]+$/i.test(seg) && seg !== "embed");
    const rawType = parts[0]?.toLowerCase() as SpotifyEntityType | undefined;
    const id = parts[1] ?? "";
    if (!rawType || !SPOTIFY_ENTITY_TYPES.has(rawType) || !/^[A-Za-z0-9]+$/.test(id)) {
      return null;
    }
    return {
      type: rawType,
      id,
      uri: `spotify:${rawType}:${id}`,
      openUrl: `https://open.spotify.com/${rawType}/${id}`,
      embedUrl: `https://open.spotify.com/embed/${rawType}/${id}?utm_source=generator&theme=0`,
    };
  } catch {
    return null;
  }
}

export async function fetchSpotifyOEmbed(openUrl: string): Promise<SpotifyOEmbedInfo | null> {
  try {
    const res = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(openUrl)}`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      title?: string;
      thumbnail_url?: string;
      provider_name?: string;
    };
    if (!json.title) return null;
    return {
      title: json.title,
      thumbnailUrl: json.thumbnail_url ?? null,
      providerName: json.provider_name ?? "Spotify",
    };
  } catch {
    return null;
  }
}

export async function refreshSpotifyOAuthCredentials(
  creds: StoredOAuthCredentials,
  fallbackClientId?: string,
  fallbackClientSecret?: string,
): Promise<{ credentials: StoredOAuthCredentials; refreshed: boolean }> {
  const nowSec = Math.floor(Date.now() / 1000);
  if (!creds.expiresAt || creds.expiresAt - nowSec > 90) {
    return { credentials: creds, refreshed: false };
  }
  const clientId = creds.clientId || fallbackClientId;
  const clientSecret = creds.clientSecret || fallbackClientSecret;
  if (!creds.refreshToken || !clientId || !clientSecret) {
    return { credentials: creds, refreshed: false };
  }

  const basicAuth = btoa(`${clientId}:${clientSecret}`);
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${basicAuth}`,
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: creds.refreshToken,
    }).toString(),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Spotify token refresh failed (${res.status}): ${errText.slice(0, 160)}`);
  }

  const tokenJson = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
  };
  if (!tokenJson.access_token) {
    throw new Error("Spotify refresh response did not include access_token");
  }

  return {
    refreshed: true,
    credentials: {
      ...creds,
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token ?? creds.refreshToken,
      expiresAt: tokenJson.expires_in ? nowSec + tokenJson.expires_in : creds.expiresAt,
      scope: tokenJson.scope ?? creds.scope ?? null,
    },
  };
}

export async function fetchSpotifyProfile(accessToken: string): Promise<SpotifyProfileSummary> {
  const res = await fetch("https://api.spotify.com/v1/me", {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Spotify profile lookup failed (${res.status})`);
  }
  const data = (await res.json()) as {
    id?: string;
    display_name?: string;
    email?: string;
    product?: string;
    images?: Array<{ url?: string }>;
  };
  const prod = data.product?.toLowerCase();
  const product: SpotifyProfileSummary["product"] =
    prod === "premium" || prod === "free" || prod === "open" ? prod : "unknown";
  return {
    id: data.id ?? "spotify-user",
    displayName: data.display_name?.trim() || "Spotify",
    email: data.email ?? null,
    product,
    imageUrl: data.images?.[0]?.url ?? null,
  };
}

interface RawSpotifyItem {
  id?: string;
  name?: string;
  uri?: string;
  type?: string;
  duration_ms?: number;
  external_urls?: { spotify?: string };
  artists?: Array<{ name?: string }>;
  album?: { name?: string; images?: Array<{ url?: string }> };
  show?: { name?: string; publisher?: string; images?: Array<{ url?: string }> };
  images?: Array<{ url?: string }>;
}

function mapRawItem(
  item: RawSpotifyItem,
  opts: {
    isPlaying: boolean;
    progressMs: number;
    deviceId: string | null;
    deviceName: string | null;
    volumePercent: number | null;
    contextUri: string | null;
    recentlyPlayed: boolean;
  },
): SpotifyTrackSnapshot | null {
  if (!item.id || !item.name) return null;
  const itemType = item.type === "episode" ? "episode" : "track";
  const artists =
    itemType === "episode"
      ? item.show?.publisher || item.show?.name || "Podcast"
      : (item.artists ?? [])
          .map((a) => a.name)
          .filter(Boolean)
          .join(", ") || "Unknown artist";
  const albumName =
    itemType === "episode" ? item.show?.name || "Spotify Podcast" : item.album?.name || "";
  const albumImageUrl =
    itemType === "episode"
      ? (item.images?.[0]?.url ?? item.show?.images?.[0]?.url ?? null)
      : (item.album?.images?.[1]?.url ?? item.album?.images?.[0]?.url ?? null);
  const uri = item.uri || `spotify:${itemType}:${item.id}`;
  const externalUrl =
    item.external_urls?.spotify || `https://open.spotify.com/${itemType}/${item.id}`;

  return {
    isPlaying: opts.isPlaying,
    itemType,
    id: item.id,
    name: item.name,
    artists,
    albumName,
    albumImageUrl,
    durationMs: item.duration_ms ?? 0,
    progressMs: opts.progressMs,
    uri,
    externalUrl,
    deviceId: opts.deviceId,
    deviceName: opts.deviceName,
    volumePercent: opts.volumePercent,
    contextUri: opts.contextUri,
    recentlyPlayed: opts.recentlyPlayed,
  };
}

export async function fetchSpotifyPlaybackState(
  accessToken: string,
): Promise<SpotifyTrackSnapshot | null> {
  const res = await fetch("https://api.spotify.com/v1/me/player?additional_types=track,episode", {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
  });

  if (res.status === 401) {
    throw new Error("Spotify session expired — reconnect Spotify in Integrations.");
  }

  if (res.ok && res.status !== 204) {
    const data = (await res.json()) as {
      is_playing?: boolean;
      progress_ms?: number;
      item?: RawSpotifyItem | null;
      context?: { uri?: string | null } | null;
      device?: { id?: string | null; name?: string | null; volume_percent?: number | null } | null;
    };
    if (data.item) {
      return mapRawItem(data.item, {
        isPlaying: Boolean(data.is_playing),
        progressMs: data.progress_ms ?? 0,
        deviceId: data.device?.id ?? null,
        deviceName: data.device?.name ?? null,
        volumePercent:
          typeof data.device?.volume_percent === "number" ? data.device.volume_percent : null,
        contextUri: data.context?.uri ?? null,
        recentlyPlayed: false,
      });
    }
  }

  // Fallback to most recently played track when no active player is open
  const recentRes = await fetch("https://api.spotify.com/v1/me/player/recently-played?limit=1", {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
  });
  if (!recentRes.ok) return null;
  const recentJson = (await recentRes.json()) as {
    items?: Array<{ track?: RawSpotifyItem }>;
  };
  const firstTrack = recentJson.items?.[0]?.track;
  if (!firstTrack) return null;
  return mapRawItem(firstTrack, {
    isPlaying: false,
    progressMs: 0,
    deviceId: null,
    deviceName: null,
    volumePercent: null,
    contextUri: null,
    recentlyPlayed: true,
  });
}

export async function fetchSpotifyPlaylists(
  accessToken: string,
): Promise<SpotifyPlaylistSummary[]> {
  const res = await fetch("https://api.spotify.com/v1/me/playlists?limit=15", {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
  });
  if (!res.ok) return [];
  const data = (await res.json()) as {
    items?: Array<{
      id?: string;
      name?: string;
      uri?: string;
      external_urls?: { spotify?: string };
      images?: Array<{ url?: string }>;
      tracks?: { total?: number };
      owner?: { display_name?: string };
    } | null>;
  };
  const out: SpotifyPlaylistSummary[] = [];
  for (const item of data.items ?? []) {
    if (!item?.id || !item.name) continue;
    out.push({
      id: item.id,
      name: item.name,
      uri: item.uri || `spotify:playlist:${item.id}`,
      externalUrl: item.external_urls?.spotify || `https://open.spotify.com/playlist/${item.id}`,
      embedUrl: `https://open.spotify.com/embed/playlist/${item.id}?utm_source=generator&theme=0`,
      imageUrl: item.images?.[0]?.url ?? null,
      trackCount: item.tracks?.total ?? 0,
      ownerName: item.owner?.display_name ?? null,
    });
  }
  return out;
}

export async function fetchSpotifyDevices(accessToken: string): Promise<SpotifyDeviceSummary[]> {
  const res = await fetch("https://api.spotify.com/v1/me/player/devices", {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
  });
  if (!res.ok) return [];
  const data = (await res.json()) as {
    devices?: Array<{
      id?: string | null;
      name?: string;
      type?: string;
      is_active?: boolean;
      volume_percent?: number | null;
    }>;
  };
  return (data.devices ?? [])
    .filter((d): d is typeof d & { id: string; name: string } => Boolean(d.id && d.name))
    .map((d) => ({
      id: d.id,
      name: d.name,
      type: d.type ?? "Computer",
      isActive: Boolean(d.is_active),
      volumePercent: typeof d.volume_percent === "number" ? d.volume_percent : null,
    }));
}

export async function executeSpotifyControl(
  accessToken: string,
  cmd: SpotifyControlAction,
): Promise<void> {
  const deviceQuery = cmd.deviceId ? `?device_id=${encodeURIComponent(cmd.deviceId)}` : "";
  let url = "";
  let method: "PUT" | "POST" = "PUT";
  let body: string | undefined;

  switch (cmd.action) {
    case "play":
      url = `https://api.spotify.com/v1/me/player/play${deviceQuery}`;
      method = "PUT";
      break;
    case "pause":
      url = `https://api.spotify.com/v1/me/player/pause${deviceQuery}`;
      method = "PUT";
      break;
    case "next":
      url = `https://api.spotify.com/v1/me/player/next${deviceQuery}`;
      method = "POST";
      break;
    case "previous":
      url = `https://api.spotify.com/v1/me/player/previous${deviceQuery}`;
      method = "POST";
      break;
    case "seek": {
      const pos = Math.max(0, Math.round(cmd.positionMs ?? 0));
      const sep = deviceQuery ? "&" : "?";
      url = `https://api.spotify.com/v1/me/player/seek${deviceQuery}${sep}position_ms=${pos}`;
      method = "PUT";
      break;
    }
    case "volume": {
      const vol = Math.max(0, Math.min(100, Math.round(cmd.volumePercent ?? 70)));
      const sep = deviceQuery ? "&" : "?";
      url = `https://api.spotify.com/v1/me/player/volume${deviceQuery}${sep}volume_percent=${vol}`;
      method = "PUT";
      break;
    }
    case "transfer":
      if (!cmd.deviceId) throw new Error("deviceId is required to transfer playback.");
      url = "https://api.spotify.com/v1/me/player";
      method = "PUT";
      body = JSON.stringify({ device_ids: [cmd.deviceId], play: true });
      break;
    case "play_uri": {
      const parsed = parseSpotifyLink(cmd.uri);
      if (!parsed)
        throw new Error("Provide a valid Spotify track, album, playlist, or episode URL/URI.");
      url = `https://api.spotify.com/v1/me/player/play${deviceQuery}`;
      method = "PUT";
      body =
        parsed.type === "track" || parsed.type === "episode"
          ? JSON.stringify({ uris: [parsed.uri] })
          : JSON.stringify({ context_uri: parsed.uri });
      break;
    }
  }

  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body } : {}),
  });

  if (res.ok || res.status === 204) return;

  const text = await res.text().catch(() => "");
  let reason = "";
  let message = "";
  try {
    const parsed = JSON.parse(text) as { error?: { reason?: string; message?: string } };
    reason = parsed.error?.reason ?? "";
    message = parsed.error?.message ?? "";
  } catch {
    message = text.slice(0, 160);
  }

  if (reason === "PREMIUM_REQUIRED" || res.status === 403) {
    throw new Error(
      "Spotify Premium is required for remote playback control. Use the built-in Embed Focus Player instead.",
    );
  }
  if (reason === "NO_ACTIVE_DEVICE" || res.status === 404) {
    throw new Error(
      "No active Spotify device found — open Spotify on your phone or desktop, or switch to the Embed Player.",
    );
  }
  throw new Error(message || `Spotify playback command failed (${res.status}).`);
}

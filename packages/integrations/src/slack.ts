export type SlackBlock = Record<string, unknown>;

export interface SlackViewPayload {
  type: "modal" | "home";
  callback_id?: string;
  private_metadata?: string;
  title?: { type: "plain_text"; text: string; emoji?: boolean };
  submit?: { type: "plain_text"; text: string; emoji?: boolean };
  close?: { type: "plain_text"; text: string; emoji?: boolean };
  blocks: SlackBlock[];
}

export interface SlackUserInfo {
  id: string;
  name: string | null;
  realName: string | null;
  displayName: string | null;
  email: string | null;
  tz: string | null;
  isBot: boolean;
}

export interface SlackClientConfig {
  token?: string | null;
  webhookUrl?: string | null;
  apiBaseUrl?: string | null;
  defaultTarget?: string | null;
}

export interface SlackTargetOption {
  id: string;
  label: string;
  kind: "channel" | "user";
  handle: string | null;
  email: string | null;
}

export interface SlackSendResult {
  ok: true;
  channel: string;
  ts: string | null;
  resolvedTarget: string;
  deliveryMode: "bot_api" | "webhook";
  formattedText?: string;
}

export interface TaskSlackPrItem {
  externalId: string;
  title: string;
  url: string;
  state: string;
  additions?: number;
  deletions?: number;
  ciState?: string;
}

export interface TaskSlackDevinItem {
  devinSessionId: string;
  title: string;
  status: string;
  url?: string | null;
}

export interface TaskSlackFormatInput {
  customMessage?: string | null;
  task?: {
    provider: string;
    externalId: string;
    title: string;
    status?: string | null;
    url?: string | null;
  } | null;
  linkedPrs?: readonly TaskSlackPrItem[];
  devinSessions?: readonly TaskSlackDevinItem[];
}

export interface StandupSlackLinkItem {
  provider: string;
  label: string;
  url: string;
  kind?: string;
  status?: string | null;
}

function escapeSlackMrkdwnLabel(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\|/g, "&#124;")
    .replace(/\s+/g, " ")
    .trim();
}

export function formatSlackLink(url: string, label: string): string {
  const cleanUrl = url.trim();
  const safeLabel = escapeSlackMrkdwnLabel(label || cleanUrl);
  if (!cleanUrl) return safeLabel;
  return `<${cleanUrl}|${safeLabel}>`;
}

export function markdownToSlackMrkdwn(input: string): string {
  return input
    .replace(/\r\n/g, "\n")
    .replace(/^#{1,6}\s+(.+)$/gm, (_m, heading: string) => `*${heading.trim()}*`)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label: string, url: string) =>
      formatSlackLink(url, label),
    )
    .replace(
      /^(\s*[-•*]\s+)(\[[^\]]+\]\s+)?([^<\n]+?)\s+[—–-]\s+(https?:\/\/[^\s<>]+)\s*$/gm,
      (_m, bullet: string, tag: string | undefined, label: string, url: string) =>
        `${bullet}${tag ?? ""}${formatSlackLink(url, label.trim())}`,
    )
    .replace(/^Work Links:\s*$/gm, "*Work Links:*")
    .replace(/\*\*([^*\n]+)\*\*/g, "*$1*")
    .replace(/^\s*-\s+/gm, "• ")
    .trim();
}

function formatProviderTaskHeading(provider: string, isPr = false): string {
  switch (provider.toLowerCase()) {
    case "jira":
      return "Jira Issue";
    case "github":
      return isPr ? "GitHub PR" : "GitHub Issue";
    case "gtasks":
      return "Google Task";
    case "mcp":
      return "Meeting Task";
    default:
      return "Task";
  }
}

function formatFriendlyDevinStatus(status: string): string {
  const s = status.trim().toLowerCase();
  if (s === "blocked") return "Waiting for you";
  if (s === "finished" || s === "completed") return "Done";
  if (s === "working" || s === "running") return "Working";
  if (s === "stopped") return "Stopped";
  if (s === "new") return "Starting";
  return status.trim() || "Active";
}

function formatHumanStatus(status: string | null | undefined): string {
  if (!status?.trim()) return "";
  return status
    .trim()
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function formatTaskSlackMessage(input: TaskSlackFormatInput): string {
  const blocks: string[] = [];
  const custom = input.customMessage?.trim();
  if (custom) {
    blocks.push(markdownToSlackMrkdwn(custom));
  }

  const detailLines: string[] = [];

  if (input.task) {
    const isPr =
      input.task.provider === "github" &&
      Boolean(input.task.url && /\/pull\/\d+/i.test(input.task.url));
    const heading = formatProviderTaskHeading(input.task.provider, isPr);
    const displayTitle = input.task.externalId
      ? `${input.task.externalId} — ${input.task.title}`
      : input.task.title;
    const taskRef = input.task.url
      ? formatSlackLink(input.task.url, displayTitle)
      : escapeSlackMrkdwnLabel(displayTitle);
    const statusText = formatHumanStatus(input.task.status);
    detailLines.push(`*${heading}:* ${taskRef}${statusText ? ` _(${statusText})_` : ""}`);
  }

  const prs = input.linkedPrs ?? [];
  if (prs.length === 1 && prs[0]) {
    const pr = prs[0];
    const metaParts = [pr.state];
    if ((pr.additions ?? 0) > 0 || (pr.deletions ?? 0) > 0) {
      metaParts.push(`+${pr.additions ?? 0}/-${pr.deletions ?? 0}`);
    }
    if (pr.ciState && pr.ciState !== "unknown") {
      metaParts.push(`CI ${pr.ciState}`);
    }
    const label = pr.title ? `${pr.externalId} — ${pr.title}` : pr.externalId;
    detailLines.push(`*Linked PR:* ${formatSlackLink(pr.url, label)} _(${metaParts.join(" · ")})_`);
  } else if (prs.length > 1) {
    detailLines.push("*Linked PRs:*");
    for (const pr of prs) {
      const metaParts = [pr.state];
      if ((pr.additions ?? 0) > 0 || (pr.deletions ?? 0) > 0) {
        metaParts.push(`+${pr.additions ?? 0}/-${pr.deletions ?? 0}`);
      }
      if (pr.ciState && pr.ciState !== "unknown") {
        metaParts.push(`CI ${pr.ciState}`);
      }
      const label = pr.title ? `${pr.externalId} — ${pr.title}` : pr.externalId;
      detailLines.push(`• ${formatSlackLink(pr.url, label)} _(${metaParts.join(" · ")})_`);
    }
  }

  const sessions = input.devinSessions ?? [];
  if (sessions.length === 1 && sessions[0]) {
    const s = sessions[0];
    const sessionUrl =
      s.url?.trim() || `https://app.devin.ai/sessions/${encodeURIComponent(s.devinSessionId)}`;
    const sessionLabel = s.title.trim() || s.devinSessionId;
    detailLines.push(
      `*Devin Conversation:* ${formatSlackLink(sessionUrl, sessionLabel)} _(${formatFriendlyDevinStatus(s.status)})_`,
    );
  } else if (sessions.length > 1) {
    detailLines.push("*Devin Conversations:*");
    for (const s of sessions) {
      const sessionUrl =
        s.url?.trim() || `https://app.devin.ai/sessions/${encodeURIComponent(s.devinSessionId)}`;
      const sessionLabel = s.title.trim() || s.devinSessionId;
      detailLines.push(
        `• ${formatSlackLink(sessionUrl, sessionLabel)} _(${formatFriendlyDevinStatus(s.status)})_`,
      );
    }
  }

  if (detailLines.length > 0) {
    blocks.push(detailLines.join("\n"));
  }

  return blocks.join("\n\n").trim();
}

function formatLinkProviderTag(provider: string, kind?: string): string {
  const p = provider.toLowerCase();
  if (p === "jira") return "Jira";
  if (p === "github") return kind === "pr" ? "GitHub PR" : "GitHub";
  if (p === "devin") return "Devin";
  if (p === "gtasks") return "Google Tasks";
  if (p === "mcp") return "Meeting";
  return "Link";
}

export function formatStandupSlackMessage(input: {
  standup: string;
  links?: readonly StandupSlackLinkItem[];
}): string {
  // Normalize leading markdown bullets "- " to crisp Slack "• " bullets
  const bulletNormalized = input.standup.replace(/^(?:\s*)-\s+/gm, "• ");
  let text = markdownToSlackMrkdwn(bulletNormalized);
  const links = (input.links ?? []).slice(0, 18);
  const missingLinks = links.filter(
    (link) => link.url && !text.includes(`<${link.url}|`) && !text.includes(`<${link.url}>`),
  );

  if (missingLinks.length > 0) {
    const hasLinksHeader = /(?:^|\n)\*Work Links:?\*/i.test(text);
    const linkLines = hasLinksHeader ? [] : ["*Work Links*"];
    for (const link of missingLinks) {
      const tag = formatLinkProviderTag(link.provider, link.kind);
      const cleanLabel = link.label
        .replace(/[[\]]/g, "")
        .replace(/\*\*/g, "")
        .replace(/\s+/g, " ")
        .trim();
      const statusText = link.status ? ` _(${formatHumanStatus(link.status)})_` : "";
      linkLines.push(`• ${formatSlackLink(link.url, `${tag}: ${cleanLabel}`)}${statusText}`);
    }
    text = hasLinksHeader
      ? `${text}\n${linkLines.join("\n")}`
      : `${text}\n\n${linkLines.join("\n")}`;
  }

  return text.trim();
}

function cleanSlackToken(raw: string): string {
  return raw.trim().replace(/^Bearer\s+/i, "");
}

function getSlackApiBase(cfg: SlackClientConfig): string {
  return (cfg.apiBaseUrl?.trim() || "https://slack.com/api").replace(/\/$/, "");
}

async function slackApiCall<T extends { ok?: boolean; error?: string }>(
  cfg: SlackClientConfig,
  method: string,
  payload?: Record<string, unknown>,
  httpMethod: "POST" | "GET" = "POST",
): Promise<T> {
  if (!cfg.token?.trim()) {
    throw new Error("Slack Bot Token is required for this operation.");
  }
  const token = cleanSlackToken(cfg.token);
  const base = getSlackApiBase(cfg);
  let url = `${base}/${method}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
  };

  let init: RequestInit;
  if (httpMethod === "GET") {
    if (payload) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(payload)) {
        if (v !== undefined && v !== null) qs.set(k, String(v));
      }
      const queryStr = qs.toString();
      if (queryStr) url += `?${queryStr}`;
    }
    init = { method: "GET", headers };
  } else {
    headers["Content-Type"] = "application/json; charset=utf-8";
    init = {
      method: "POST",
      headers,
      body: JSON.stringify(payload ?? {}),
    };
  }

  const res = await fetch(url, init);
  if (!res.ok) {
    throw new Error(`Slack API ${method} failed with HTTP ${res.status}`);
  }
  const data = (await res.json()) as T;
  if (!data.ok) {
    throw new Error(`Slack API ${method} error: ${data.error ?? "unknown_error"}`);
  }
  return data;
}

export async function verifySlackCredentials(cfg: SlackClientConfig): Promise<{
  ok: true;
  mode: "bot_api" | "webhook";
  teamId: string | null;
  team: string | null;
  user: string | null;
  userId: string | null;
  botId: string | null;
}> {
  if (cfg.token?.trim()) {
    const auth = await slackApiCall<{
      ok?: boolean;
      error?: string;
      team_id?: string;
      team?: string;
      user?: string;
      user_id?: string;
      bot_id?: string;
    }>(cfg, "auth.test", {}, "POST");
    return {
      ok: true,
      mode: "bot_api",
      teamId: auth.team_id ?? null,
      team: auth.team ?? null,
      user: auth.user ?? null,
      userId: auth.user_id ?? null,
      botId: auth.bot_id ?? null,
    };
  }

  if (cfg.webhookUrl?.trim() && /^https?:\/\//i.test(cfg.webhookUrl.trim())) {
    return {
      ok: true,
      mode: "webhook",
      teamId: null,
      team: null,
      user: null,
      userId: null,
      botId: null,
    };
  }

  throw new Error("Provide a Slack Bot Token (xoxb-...) or Incoming Webhook URL.");
}

async function resolveSlackChannelId(
  cfg: SlackClientConfig,
  rawTarget: string,
): Promise<{ channelId: string; resolvedLabel: string }> {
  const target = rawTarget.trim();

  // Direct Slack channel / group / DM ID
  if (/^[CGD][A-Z0-9]{6,}$/i.test(target)) {
    return { channelId: target, resolvedLabel: target };
  }

  // Direct Slack user ID -> open DM channel
  if (/^[UW][A-Z0-9]{6,}$/i.test(target)) {
    const dm = await slackApiCall<{ ok?: boolean; error?: string; channel?: { id?: string } }>(
      cfg,
      "conversations.open",
      { users: target },
      "POST",
    );
    const channelId = dm.channel?.id;
    if (!channelId) throw new Error(`Could not open DM channel for Slack user ${target}`);
    return { channelId, resolvedLabel: target };
  }

  // Email address -> users.lookupByEmail -> conversations.open
  if (target.includes("@") && !target.startsWith("@")) {
    const lookup = await slackApiCall<{
      ok?: boolean;
      error?: string;
      user?: { id?: string; real_name?: string; name?: string };
    }>(cfg, "users.lookupByEmail", { email: target }, "GET");
    const uid = lookup.user?.id;
    if (!uid) throw new Error(`No Slack user found for email ${target}`);
    const dm = await slackApiCall<{ ok?: boolean; error?: string; channel?: { id?: string } }>(
      cfg,
      "conversations.open",
      { users: uid },
      "POST",
    );
    const channelId = dm.channel?.id;
    if (!channelId) throw new Error(`Could not open DM with ${target}`);
    return {
      channelId,
      resolvedLabel: lookup.user?.real_name || `@${lookup.user?.name ?? target}`,
    };
  }

  // @username or display name -> match in users.list -> open DM
  if (target.startsWith("@")) {
    const needle = target.slice(1).toLowerCase();
    const list = await slackApiCall<{
      ok?: boolean;
      error?: string;
      members?: Array<{
        id: string;
        name?: string;
        real_name?: string;
        deleted?: boolean;
        is_bot?: boolean;
        profile?: { display_name?: string; email?: string };
      }>;
    }>(cfg, "users.list", { limit: 200 }, "GET");
    const matched = (list.members ?? []).find((m) => {
      if (m.deleted || m.is_bot) return false;
      const candidates = [m.name, m.real_name, m.profile?.display_name, m.profile?.email]
        .filter((v): v is string => Boolean(v))
        .map((v) => v.toLowerCase());
      return candidates.some((c) => c === needle || c.includes(needle));
    });
    if (!matched) {
      throw new Error(`Could not find Slack teammate matching "${target}"`);
    }
    const dm = await slackApiCall<{ ok?: boolean; error?: string; channel?: { id?: string } }>(
      cfg,
      "conversations.open",
      { users: matched.id },
      "POST",
    );
    const channelId = dm.channel?.id;
    if (!channelId) throw new Error(`Could not open DM with ${target}`);
    return {
      channelId,
      resolvedLabel: `@${matched.name ?? matched.real_name ?? needle}`,
    };
  }

  // #channel or channel name -> resolve via conversations.list or pass directly
  const cleanChannel = target.replace(/^#/, "");
  try {
    const convs = await slackApiCall<{
      ok?: boolean;
      error?: string;
      channels?: Array<{ id: string; name?: string }>;
    }>(cfg, "conversations.list", { types: "public_channel,private_channel", limit: 200 }, "GET");
    const found = (convs.channels ?? []).find(
      (c) => c.name?.toLowerCase() === cleanChannel.toLowerCase(),
    );
    if (found) {
      return { channelId: found.id, resolvedLabel: `#${found.name ?? cleanChannel}` };
    }
  } catch {
    // Some bot tokens only have chat:write and not channels:read; pass channel name directly.
  }

  return { channelId: cleanChannel, resolvedLabel: `#${cleanChannel}` };
}

export async function sendSlackMessage(
  cfg: SlackClientConfig,
  input: {
    target?: string | null;
    text: string;
    unfurlLinks?: boolean;
    blocks?: SlackBlock[];
    threadTs?: string | null;
    replyBroadcast?: boolean;
  },
): Promise<SlackSendResult> {
  const text = input.text.trim();
  if (!text) {
    throw new Error("Slack message text is required.");
  }

  const target = (input.target?.trim() || cfg.defaultTarget?.trim() || "").trim();

  // Bot API mode (preferred when Bot Token is present)
  if (cfg.token?.trim()) {
    if (!target) {
      throw new Error(
        "Specify a Slack recipient (@handle, email, #channel, or channel ID) or configure a default target.",
      );
    }
    const { channelId, resolvedLabel } = await resolveSlackChannelId(cfg, target);
    const body: Record<string, unknown> = {
      channel: channelId,
      text,
      mrkdwn: true,
      unfurl_links: input.unfurlLinks ?? false,
      unfurl_media: false,
    };
    if (input.blocks && input.blocks.length > 0) {
      body.blocks = input.blocks;
    }
    if (input.threadTs?.trim()) {
      body.thread_ts = input.threadTs.trim();
      if (input.replyBroadcast) {
        body.reply_broadcast = true;
      }
    }
    const posted = await slackApiCall<{
      ok?: boolean;
      error?: string;
      channel?: string;
      ts?: string;
    }>(cfg, "chat.postMessage", body, "POST");

    return {
      ok: true,
      channel: posted.channel ?? channelId,
      ts: posted.ts ?? null,
      resolvedTarget: resolvedLabel,
      deliveryMode: "bot_api",
      formattedText: text,
    };
  }

  // Incoming Webhook fallback
  if (cfg.webhookUrl?.trim()) {
    const payload: Record<string, unknown> = {
      text: target ? `${target} — ${text}` : text,
      mrkdwn: true,
      unfurl_links: input.unfurlLinks ?? false,
      unfurl_media: false,
    };
    if (input.blocks && input.blocks.length > 0) {
      payload.blocks = input.blocks;
    }
    const res = await fetch(cfg.webhookUrl.trim(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Slack webhook returned HTTP ${res.status}: ${body.slice(0, 140)}`);
    }
    return {
      ok: true,
      channel: target || "incoming-webhook",
      ts: null,
      resolvedTarget: target || "Slack Incoming Webhook",
      deliveryMode: "webhook",
      formattedText: text,
    };
  }

  throw new Error("Slack integration has neither a Bot Token nor an Incoming Webhook configured.");
}

export async function updateSlackMessage(
  cfg: SlackClientConfig,
  input: {
    channel: string;
    ts: string;
    text: string;
    blocks?: SlackBlock[];
  },
): Promise<{ ok: true; channel: string; ts: string }> {
  const payload: Record<string, unknown> = {
    channel: input.channel,
    ts: input.ts,
    text: input.text,
  };
  if (input.blocks && input.blocks.length > 0) {
    payload.blocks = input.blocks;
  }
  const updated = await slackApiCall<{
    ok?: boolean;
    error?: string;
    channel?: string;
    ts?: string;
  }>(cfg, "chat.update", payload, "POST");
  return {
    ok: true,
    channel: updated.channel ?? input.channel,
    ts: updated.ts ?? input.ts,
  };
}

export async function postEphemeralMessage(
  cfg: SlackClientConfig,
  input: {
    channel: string;
    user: string;
    text: string;
    blocks?: SlackBlock[];
    threadTs?: string | null;
  },
): Promise<{ ok: true; messageTs: string | null }> {
  const payload: Record<string, unknown> = {
    channel: input.channel,
    user: input.user,
    text: input.text,
  };
  if (input.blocks && input.blocks.length > 0) {
    payload.blocks = input.blocks;
  }
  if (input.threadTs?.trim()) {
    payload.thread_ts = input.threadTs.trim();
  }
  const res = await slackApiCall<{ ok?: boolean; error?: string; message_ts?: string }>(
    cfg,
    "chat.postEphemeral",
    payload,
    "POST",
  );
  return { ok: true, messageTs: res.message_ts ?? null };
}

export async function openSlackModal(
  cfg: SlackClientConfig,
  input: { triggerId: string; view: SlackViewPayload },
): Promise<{ ok: true; viewId: string | null }> {
  const res = await slackApiCall<{ ok?: boolean; error?: string; view?: { id?: string } }>(
    cfg,
    "views.open",
    { trigger_id: input.triggerId, view: input.view },
    "POST",
  );
  return { ok: true, viewId: res.view?.id ?? null };
}

export async function updateSlackModal(
  cfg: SlackClientConfig,
  input: { viewId: string; view: SlackViewPayload },
): Promise<{ ok: true; viewId: string | null }> {
  const res = await slackApiCall<{ ok?: boolean; error?: string; view?: { id?: string } }>(
    cfg,
    "views.update",
    { view_id: input.viewId, view: input.view },
    "POST",
  );
  return { ok: true, viewId: res.view?.id ?? input.viewId };
}

export async function publishSlackHomeView(
  cfg: SlackClientConfig,
  input: { userId: string; view: SlackViewPayload },
): Promise<{ ok: true }> {
  await slackApiCall<{ ok?: boolean; error?: string }>(
    cfg,
    "views.publish",
    { user_id: input.userId, view: input.view },
    "POST",
  );
  return { ok: true };
}

export async function openSlackDmChannel(
  cfg: SlackClientConfig,
  slackUserId: string,
): Promise<string> {
  const dm = await slackApiCall<{ ok?: boolean; error?: string; channel?: { id?: string } }>(
    cfg,
    "conversations.open",
    { users: slackUserId },
    "POST",
  );
  const channelId = dm.channel?.id;
  if (!channelId) {
    throw new Error(`Could not open Slack DM channel for user ${slackUserId}`);
  }
  return channelId;
}

export async function getSlackUserInfo(
  cfg: SlackClientConfig,
  slackUserId: string,
): Promise<SlackUserInfo | null> {
  if (!cfg.token?.trim() || !slackUserId.trim()) return null;
  try {
    const res = await slackApiCall<{
      ok?: boolean;
      error?: string;
      user?: {
        id?: string;
        name?: string;
        real_name?: string;
        tz?: string;
        is_bot?: boolean;
        profile?: { display_name?: string; email?: string };
      };
    }>(cfg, "users.info", { user: slackUserId.trim() }, "GET");
    if (!res.user?.id) return null;
    return {
      id: res.user.id,
      name: res.user.name ?? null,
      realName: res.user.real_name ?? null,
      displayName: res.user.profile?.display_name || res.user.real_name || res.user.name || null,
      email: res.user.profile?.email ?? null,
      tz: res.user.tz ?? null,
      isBot: Boolean(res.user.is_bot),
    };
  } catch {
    return null;
  }
}

export async function getSlackPermalink(
  cfg: SlackClientConfig,
  input: { channel: string; messageTs: string },
): Promise<string | null> {
  if (!cfg.token?.trim()) return null;
  try {
    const res = await slackApiCall<{ ok?: boolean; error?: string; permalink?: string }>(
      cfg,
      "chat.getPermalink",
      { channel: input.channel, message_ts: input.messageTs },
      "GET",
    );
    return res.permalink ?? null;
  } catch {
    return null;
  }
}

export async function respondToSlackUrl(
  responseUrl: string,
  payload: {
    text: string;
    blocks?: SlackBlock[];
    response_type?: "ephemeral" | "in_channel";
    replace_original?: boolean;
    delete_original?: boolean;
  },
): Promise<void> {
  if (!responseUrl?.trim() || !/^https?:\/\//i.test(responseUrl.trim())) return;
  await fetch(responseUrl.trim(), {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(payload),
  });
}

export async function listSlackTargets(cfg: SlackClientConfig): Promise<{
  channels: SlackTargetOption[];
  users: SlackTargetOption[];
}> {
  if (!cfg.token?.trim()) {
    return { channels: [], users: [] };
  }

  const [channelsRes, usersRes] = await Promise.all([
    slackApiCall<{
      ok?: boolean;
      error?: string;
      channels?: Array<{ id: string; name?: string; is_archived?: boolean }>;
    }>(
      cfg,
      "conversations.list",
      { types: "public_channel,private_channel", exclude_archived: true, limit: 100 },
      "GET",
    ).catch(() => ({ channels: [] })),
    slackApiCall<{
      ok?: boolean;
      error?: string;
      members?: Array<{
        id: string;
        name?: string;
        real_name?: string;
        deleted?: boolean;
        is_bot?: boolean;
        profile?: { display_name?: string; email?: string };
      }>;
    }>(cfg, "users.list", { limit: 100 }, "GET").catch(() => ({ members: [] })),
  ]);

  const channels: SlackTargetOption[] = (channelsRes.channels ?? [])
    .filter((c) => !c.is_archived && Boolean(c.name))
    .map((c) => ({
      id: c.id,
      label: `#${c.name}`,
      kind: "channel" as const,
      handle: `#${c.name}`,
      email: null,
    }));

  const users: SlackTargetOption[] = (usersRes.members ?? [])
    .filter((m) => !m.deleted && !m.is_bot && m.id !== "USLACKBOT")
    .map((m) => ({
      id: m.id,
      label: m.real_name || m.profile?.display_name || `@${m.name ?? m.id}`,
      kind: "user" as const,
      handle: m.name ? `@${m.name}` : null,
      email: m.profile?.email ?? null,
    }));

  return { channels, users };
}

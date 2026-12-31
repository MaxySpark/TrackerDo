import type { ApiEnv } from "./env.js";

const DEFAULT_FROM_EMAIL = "info@trackerdo.com";
const DEFAULT_FROM_NAME = "TrackerDo";

export interface EmailSendResult {
  sent: boolean;
  messageId?: string;
  skippedReason?: string;
}

interface SendEmailInput {
  to: string;
  toName?: string | null;
  subject: string;
  html: string;
  text: string;
  category: "welcome" | "password-reset" | "email-verification" | "founder-signup-alert";
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function getFirstName(name?: string | null): string | null {
  const trimmed = name?.trim();
  if (!trimmed) return null;
  const first = trimmed.split(/\s+/)[0]?.trim();
  return first || null;
}

export function isEmailServiceConfigured(env: ApiEnv): boolean {
  return Boolean(env.EMAIL);
}

function getSender(env: ApiEnv): { email: string; name: string } {
  return {
    email: env.EMAIL_FROM_ADDRESS?.trim() || DEFAULT_FROM_EMAIL,
    name: env.EMAIL_FROM_NAME?.trim() || DEFAULT_FROM_NAME,
  };
}

export async function sendViaCloudflareEmail(
  env: ApiEnv,
  input: SendEmailInput,
): Promise<EmailSendResult> {
  if (!env.EMAIL) {
    console.warn(`[email] Cloudflare EMAIL binding is not configured; skipped ${input.category}.`);
    return { sent: false, skippedReason: "Cloudflare EMAIL binding not configured" };
  }

  const from = getSender(env);
  const toEmail = input.to.trim();
  const toRecipient = input.toName?.trim()
    ? { email: toEmail, name: input.toName.trim() }
    : toEmail;

  try {
    const result = await env.EMAIL.send({
      from,
      to: toRecipient,
      subject: input.subject,
      text: input.text,
      html: input.html,
      headers: {
        "X-TrackerDo-Category": input.category,
      },
    });

    return { sent: true, messageId: result.messageId };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[email] Cloudflare Email ${input.category} failed: ${message}`);
    throw new Error(`Cloudflare Email delivery failed: ${message}`);
  }
}

function renderEmailLayout(options: {
  preheader: string;
  eyebrow: string;
  title: string;
  bodyHtml: string;
  footerNote?: string;
}): string {
  const safePreheader = escapeHtml(options.preheader);
  const safeEyebrow = escapeHtml(options.eyebrow);
  const safeTitle = escapeHtml(options.title);
  const safeFooterNote = options.footerNote ? escapeHtml(options.footerNote) : "";

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="light" />
    <title>${safeTitle}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#ebedf1;color:#262a37;font-family:-apple-system,BlinkMacSystemFont,'Inter','Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${safePreheader}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#ebedf1;padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
            <tr>
              <td style="padding:0 4px 18px 4px;">
                <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td style="width:34px;height:34px;border-radius:9px;background-color:#6346e8;text-align:center;vertical-align:middle;font-size:17px;font-weight:800;color:#ffffff;line-height:34px;">
                      &#10003;
                    </td>
                    <td style="padding-left:10px;vertical-align:middle;">
                      <div style="font-size:16px;font-weight:800;letter-spacing:-0.03em;color:#141722;line-height:1.1;">
                        Tracker<span style="color:#6346e8;">Do</span>
                      </div>
                      <div style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:9.5px;letter-spacing:0.08em;text-transform:uppercase;color:#737a8a;margin-top:2px;">
                        DAILY WORKLOG
                      </div>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <tr>
              <td style="background-color:#ffffff;border:1px solid #d6dbe4;border-radius:16px;padding:32px 28px;box-shadow:0 1px 2px rgba(20,23,34,0.05),0 4px 12px rgba(20,23,34,0.04);">
                <div style="display:inline-block;padding:4px 10px;border-radius:9999px;background-color:#f2f0ff;border:1px solid #dcd4ff;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:10px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#4c30cf;">
                  ${safeEyebrow}
                </div>

                <h1 style="margin:16px 0 12px 0;font-size:24px;line-height:1.25;font-weight:800;letter-spacing:-0.03em;color:#141722;">
                  ${safeTitle}
                </h1>

                ${options.bodyHtml}
              </td>
            </tr>

            <tr>
              <td style="padding:20px 8px 0 8px;text-align:center;">
                ${
                  safeFooterNote
                    ? `<p style="margin:0 0 10px 0;font-size:12px;line-height:1.5;color:#737a8a;">${safeFooterNote}</p>`
                    : ""
                }
                <p style="margin:0;font-size:12px;line-height:1.5;color:#737a8a;">
                  TrackerDo &middot; <a href="https://trackerdo.com" style="color:#515766;font-weight:600;text-decoration:none;">trackerdo.com</a> &middot;
                  <a href="https://trackerdo.com" style="color:#0077d6;text-decoration:none;">trackerdo.com</a>
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

export async function sendPasswordResetEmail(
  env: ApiEnv,
  params: {
    to: string;
    name?: string | null;
    resetUrl: string;
    expiresMinutes?: number;
  },
): Promise<EmailSendResult> {
  const firstName = getFirstName(params.name);
  const greeting = firstName ? `Hi ${firstName},` : "Hi there,";
  const expiresMinutes = params.expiresMinutes ?? 60;
  const safeGreeting = escapeHtml(greeting);
  const safeEmail = escapeHtml(params.to.trim());
  const safeResetUrl = escapeHtml(params.resetUrl);

  const bodyHtml = `
    <p style="margin:0 0 16px 0;font-size:15px;line-height:1.6;color:#262a37;">
      ${safeGreeting}
    </p>
    <p style="margin:0 0 22px 0;font-size:15px;line-height:1.6;color:#515766;">
      We received a request to reset the password for your TrackerDo account (<strong style="color:#141722;font-weight:600;">${safeEmail}</strong>). Click the button below to choose a new password.
    </p>

    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px 0;">
      <tr>
        <td style="border-radius:8px;background-color:#1c202c;">
          <a href="${safeResetUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 22px;font-size:14px;font-weight:600;color:#f8f9fb;text-decoration:none;border-radius:8px;">
            Reset password
          </a>
        </td>
      </tr>
    </table>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px 0;background-color:#f2f4f7;border:1px solid #e2e6ee;border-radius:10px;">
      <tr>
        <td style="padding:14px 16px;">
          <div style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:10px;letter-spacing:0.06em;text-transform:uppercase;color:#737a8a;margin-bottom:6px;">
            OR PASTE THIS LINK IN YOUR BROWSER
          </div>
          <div style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:12px;line-height:1.5;color:#4c30cf;word-break:break-all;">
            <a href="${safeResetUrl}" style="color:#4c30cf;text-decoration:none;">${safeResetUrl}</a>
          </div>
        </td>
      </tr>
    </table>

    <p style="margin:0;font-size:13px;line-height:1.6;color:#737a8a;">
      This link expires in <strong style="color:#515766;">${expiresMinutes} minutes</strong> and can only be used once. If you didn&rsquo;t request a password reset, you can safely ignore this email &mdash; your password will stay unchanged.
    </p>
  `;

  const html = renderEmailLayout({
    preheader: `Reset your TrackerDo password. This link expires in ${expiresMinutes} minutes.`,
    eyebrow: "Account Security",
    title: "Reset your password",
    bodyHtml,
    footerNote: "Sent from info@trackerdo.com because a password reset was requested.",
  });

  const text = [
    greeting,
    "",
    `We received a request to reset the password for your TrackerDo account (${params.to.trim()}).`,
    "",
    "Reset your password using this link:",
    params.resetUrl,
    "",
    `This link expires in ${expiresMinutes} minutes and can only be used once.`,
    "If you didn't request this, you can safely ignore this email.",
    "",
    "— TrackerDo",
  ].join("\n");

  const result = await sendViaCloudflareEmail(env, {
    to: params.to,
    toName: params.name,
    subject: "Reset your TrackerDo password",
    html,
    text,
    category: "password-reset",
  });

  if (!result.sent) {
    throw new Error("Password reset email delivery is not configured on this server.");
  }

  return result;
}

export async function sendEmailVerificationEmail(
  env: ApiEnv,
  params: {
    to: string;
    name?: string | null;
    verifyUrl: string;
    expiresHours?: number;
  },
): Promise<EmailSendResult> {
  const firstName = getFirstName(params.name);
  const greeting = firstName ? `Hi ${firstName},` : "Hi there,";
  const expiresHours = params.expiresHours ?? 24;
  const safeGreeting = escapeHtml(greeting);
  const safeEmail = escapeHtml(params.to.trim());
  const safeVerifyUrl = escapeHtml(params.verifyUrl);

  const bodyHtml = `
    <p style="margin:0 0 16px 0;font-size:15px;line-height:1.6;color:#262a37;">
      ${safeGreeting}
    </p>
    <p style="margin:0 0 22px 0;font-size:15px;line-height:1.6;color:#515766;">
      Thanks for signing up for TrackerDo! Please confirm that <strong style="color:#141722;font-weight:600;">${safeEmail}</strong> belongs to you so we can activate your workspace.
    </p>

    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px 0;">
      <tr>
        <td style="border-radius:8px;background-color:#6346e8;">
          <a href="${safeVerifyUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 22px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;">
            Verify email address
          </a>
        </td>
      </tr>
    </table>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px 0;background-color:#f2f4f7;border:1px solid #e2e6ee;border-radius:10px;">
      <tr>
        <td style="padding:14px 16px;">
          <div style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:10px;letter-spacing:0.06em;text-transform:uppercase;color:#737a8a;margin-bottom:6px;">
            OR PASTE THIS LINK IN YOUR BROWSER
          </div>
          <div style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:12px;line-height:1.5;color:#4c30cf;word-break:break-all;">
            <a href="${safeVerifyUrl}" style="color:#4c30cf;text-decoration:none;">${safeVerifyUrl}</a>
          </div>
        </td>
      </tr>
    </table>

    <p style="margin:0;font-size:13px;line-height:1.6;color:#737a8a;">
      This verification link expires in <strong style="color:#515766;">${expiresHours} hours</strong>. If you didn&rsquo;t create a TrackerDo account, you can safely ignore this email.
    </p>
  `;

  const html = renderEmailLayout({
    preheader: `Confirm your email address to activate your TrackerDo account. Link valid for ${expiresHours} hours.`,
    eyebrow: "Verify Your Email",
    title: "Confirm your email address",
    bodyHtml,
    footerNote: "Sent from info@trackerdo.com to verify your new TrackerDo account.",
  });

  const text = [
    greeting,
    "",
    `Thanks for signing up for TrackerDo! Please confirm your email address (${params.to.trim()}) to activate your workspace:`,
    "",
    params.verifyUrl,
    "",
    `This link expires in ${expiresHours} hours.`,
    "If you didn't create a TrackerDo account, you can safely ignore this email.",
    "",
    "— TrackerDo",
  ].join("\n");

  const result = await sendViaCloudflareEmail(env, {
    to: params.to,
    toName: params.name,
    subject: "Verify your TrackerDo email address",
    html,
    text,
    category: "email-verification",
  });

  if (!result.sent) {
    throw new Error("Verification email delivery is not configured on this server.");
  }

  return result;
}

export async function sendWelcomeEmail(
  env: ApiEnv,
  params: {
    to: string;
    name?: string | null;
    appUrl: string;
  },
): Promise<EmailSendResult> {
  const firstName = getFirstName(params.name);
  const greeting = firstName ? `Welcome, ${firstName}!` : "Welcome to TrackerDo!";
  const safeGreeting = escapeHtml(greeting);
  const safeAppUrl = escapeHtml(params.appUrl);

  const highlights = [
    {
      label: "Daily Worklog",
      detail:
        "Capture what you shipped in two minutes with checklists, code blocks, and tomorrow notes.",
    },
    {
      label: "Task & PR Sync",
      detail:
        "Connect Jira, GitHub PRs, Google Tasks, or Custom MCP servers and link work to each day.",
    },
    {
      label: "Hours, Leave & AI Memory",
      detail:
        "Review monthly hours and leave calendars, export CSV/Excel reports, and search past decisions.",
    },
  ];

  const highlightRows = highlights
    .map(
      (item, index) => `
      <tr>
        <td style="padding:${index === 0 ? "12px 14px" : "10px 14px 12px 14px"};${index > 0 ? "border-top:1px solid #e2e6ee;" : ""}">
          <div style="font-size:13px;font-weight:700;color:#141722;margin-bottom:2px;">
            <span style="color:#6346e8;margin-right:6px;">&#9679;</span>${escapeHtml(item.label)}
          </div>
          <div style="font-size:13px;line-height:1.5;color:#515766;">
            ${escapeHtml(item.detail)}
          </div>
        </td>
      </tr>`,
    )
    .join("");

  const bodyHtml = `
    <p style="margin:0 0 14px 0;font-size:15px;line-height:1.6;color:#262a37;">
      ${safeGreeting}
    </p>
    <p style="margin:0 0 22px 0;font-size:15px;line-height:1.6;color:#515766;">
      Your TrackerDo workspace is ready. Here&rsquo;s what you can start doing on Day 1:
    </p>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px 0;background-color:#f8f9fb;border:1px solid #e2e6ee;border-radius:10px;">
      ${highlightRows}
    </table>

    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 22px 0;">
      <tr>
        <td style="border-radius:8px;background-color:#6346e8;">
          <a href="${safeAppUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 22px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;">
            Open TrackerDo &rarr;
          </a>
        </td>
      </tr>
    </table>

    <p style="margin:0;font-size:13px;line-height:1.6;color:#737a8a;">
      Bookmark <a href="${safeAppUrl}" style="color:#0077d6;text-decoration:none;">${safeAppUrl}</a> to jump straight into your daily worklog anytime.
    </p>
  `;

  const html = renderEmailLayout({
    preheader: "Your TrackerDo workspace is ready — log your workday in two minutes.",
    eyebrow: "Welcome to TrackerDo",
    title: "Your workspace is ready",
    bodyHtml,
    footerNote:
      "You received this email because a new TrackerDo account was created with this address.",
  });

  const text = [
    greeting,
    "",
    "Your TrackerDo workspace is ready. Here's what you can start doing on Day 1:",
    "",
    "- Daily Worklog: Capture what you shipped in two minutes with checklists, code blocks, and tomorrow notes.",
    "- Task & PR Sync: Connect Jira, GitHub PRs, Google Tasks, or Custom MCP servers and link work to each day.",
    "- Hours, Leave & AI Memory: Review monthly hours and leave calendars, export CSV/Excel reports, and search past decisions.",
    "",
    `Open your workspace: ${params.appUrl}`,
    "",
    "— TrackerDo",
  ].join("\n");

  return sendViaCloudflareEmail(env, {
    to: params.to,
    toName: params.name,
    subject: "Welcome to TrackerDo — your workspace is ready",
    html,
    text,
    category: "welcome",
  });
}

export interface FounderSignupAlertParams {
  userId: string;
  userEmail: string;
  userName?: string | null;
  totalUsers?: number | null;
  signedUpAtIso: string;
  appUrl: string;
}

export async function sendFounderSignupEmail(
  env: ApiEnv,
  params: FounderSignupAlertParams,
): Promise<EmailSendResult> {
  const notifyTo = env.FOUNDER_NOTIFY_EMAIL?.trim();
  if (!notifyTo) {
    return { sent: false, skippedReason: "FOUNDER_NOTIFY_EMAIL not configured" };
  }

  const displayName = params.userName?.trim() || "New User";
  const countBadge =
    typeof params.totalUsers === "number" && params.totalUsers > 0
      ? ` (#${params.totalUsers})`
      : "";
  const safeName = escapeHtml(displayName);
  const safeEmail = escapeHtml(params.userEmail);
  const safeUserId = escapeHtml(params.userId);
  const safeTime = escapeHtml(params.signedUpAtIso);
  const safeCount =
    typeof params.totalUsers === "number" && params.totalUsers > 0
      ? String(params.totalUsers)
      : "—";

  const bodyHtml = `
    <p style="margin:0 0 18px 0;font-size:15px;line-height:1.6;color:#262a37;">
      A new user just created a TrackerDo account${escapeHtml(countBadge)}.
    </p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 22px 0;background-color:#f8f9fb;border:1px solid #e2e6ee;border-radius:10px;">
      <tr>
        <td style="padding:12px 16px;border-bottom:1px solid #e2e6ee;font-size:13px;color:#515766;">
          <strong style="color:#141722;">Name:</strong> ${safeName}
        </td>
      </tr>
      <tr>
        <td style="padding:12px 16px;border-bottom:1px solid #e2e6ee;font-size:13px;color:#515766;">
          <strong style="color:#141722;">Email:</strong> <a href="mailto:${safeEmail}" style="color:#0077d6;text-decoration:none;">${safeEmail}</a>
        </td>
      </tr>
      <tr>
        <td style="padding:12px 16px;border-bottom:1px solid #e2e6ee;font-size:13px;color:#515766;">
          <strong style="color:#141722;">Total Users:</strong> ${safeCount}
        </td>
      </tr>
      <tr>
        <td style="padding:12px 16px;border-bottom:1px solid #e2e6ee;font-size:13px;color:#515766;">
          <strong style="color:#141722;">Signed Up (UTC):</strong> ${safeTime}
        </td>
      </tr>
      <tr>
        <td style="padding:12px 16px;font-size:12px;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;color:#737a8a;">
          User ID: ${safeUserId}
        </td>
      </tr>
    </table>
    <p style="margin:0;font-size:13px;line-height:1.6;color:#737a8a;">
      App origin: <a href="${escapeHtml(params.appUrl)}" style="color:#0077d6;text-decoration:none;">${escapeHtml(params.appUrl)}</a>
    </p>
  `;

  const html = renderEmailLayout({
    preheader: `${displayName} (${params.userEmail}) just signed up for TrackerDo.`,
    eyebrow: "TrackerDo Signup Alert",
    title: `New signup${countBadge}: ${displayName}`,
    bodyHtml,
    footerNote: "Founder notification sent automatically when a new TrackerDo account is created.",
  });

  const text = [
    `New TrackerDo signup${countBadge}`,
    "",
    `Name: ${displayName}`,
    `Email: ${params.userEmail}`,
    `Total Users: ${safeCount}`,
    `Signed Up (UTC): ${params.signedUpAtIso}`,
    `User ID: ${params.userId}`,
    `App: ${params.appUrl}`,
  ].join("\n");

  return sendViaCloudflareEmail(env, {
    to: notifyTo,
    subject: `New TrackerDo signup${countBadge}: ${displayName} <${params.userEmail}>`,
    html,
    text,
    category: "founder-signup-alert",
  });
}

export async function sendFounderSignupSlackAlert(
  env: ApiEnv,
  params: FounderSignupAlertParams,
): Promise<{ sent: boolean; skippedReason?: string }> {
  const webhookUrl = env.FOUNDER_NOTIFY_SLACK_WEBHOOK_URL?.trim();
  if (!webhookUrl) {
    return { sent: false, skippedReason: "FOUNDER_NOTIFY_SLACK_WEBHOOK_URL not configured" };
  }

  const displayName = params.userName?.trim() || "New User";
  const countBadge =
    typeof params.totalUsers === "number" && params.totalUsers > 0
      ? ` (#${params.totalUsers})`
      : "";
  const fallbackText = `New TrackerDo signup${countBadge}: ${displayName} <${params.userEmail}>`;

  const res = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(8000),
    body: JSON.stringify({
      text: fallbackText,
      blocks: [
        {
          type: "header",
          text: {
            type: "plain_text",
            text: `New TrackerDo Signup${countBadge}`,
            emoji: true,
          },
        },
        {
          type: "section",
          fields: [
            { type: "mrkdwn", text: `*Name*\n${displayName}` },
            { type: "mrkdwn", text: `*Email*\n${params.userEmail}` },
            {
              type: "mrkdwn",
              text: `*Total Users*\n${typeof params.totalUsers === "number" ? params.totalUsers : "—"}`,
            },
            { type: "mrkdwn", text: `*Signed Up (UTC)*\n${params.signedUpAtIso}` },
          ],
        },
        {
          type: "context",
          elements: [
            {
              type: "mrkdwn",
              text: `User ID: \`${params.userId}\` · App: ${params.appUrl}`,
            },
          ],
        },
      ],
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Slack webhook failed (${res.status}): ${body.slice(0, 200)}`);
  }

  return { sent: true };
}

export async function notifyFounderOfNewSignup(
  env: ApiEnv,
  params: FounderSignupAlertParams,
): Promise<void> {
  const results = await Promise.allSettled([
    sendFounderSignupEmail(env, params),
    sendFounderSignupSlackAlert(env, params),
  ]);
  for (const [idx, result] of results.entries()) {
    if (result.status === "rejected") {
      const channel = idx === 0 ? "email" : "slack";
      console.error(`[founder-signup-alert] ${channel} notification failed:`, result.reason);
    }
  }
}

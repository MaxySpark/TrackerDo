import { getTrustedOrigins } from "./auth.js";
import type { ApiEnv } from "./env.js";

const DEFAULT_POW_DIFFICULTY = 16;
const DEFAULT_MIN_SUBMIT_MS = 1500;
const CHALLENGE_TTL_MS = 15 * 60 * 1000;
const CHALLENGE_USED_TTL_MS = 20 * 60 * 1000;
const MAX_AUTH_BODY_BYTES = 16 * 1024;
const MX_CACHE_VALID_TTL_SEC = 24 * 60 * 60;
const MX_CACHE_INVALID_TTL_SEC = 60 * 60;
const DEV_FALLBACK_SIGNING_SECRET = "trackerdo-local-dev-secret-change-in-production-32chars";

export const SIGNUP_CHALLENGE_HEADER = "x-trackerdo-signup-challenge";
export const SIGNUP_NONCE_HEADER = "x-trackerdo-signup-nonce";
export const SIGNUP_HONEYPOT_HEADER = "x-trackerdo-signup-hp";
export const TURNSTILE_TOKEN_HEADER = "x-trackerdo-turnstile-token";

const BLOCKED_BOT_UA_PATTERN =
  /\b(googlebot|bingbot|yandex(bot)?|baiduspider|duckduckbot|slurp|semrushbot|ahrefsbot|mj12bot|dotbot|petalbot|bytespider|gptbot|chatgpt-user|oai-searchbot|claudebot|claude-web|anthropic-ai|ccbot|amazonbot|applebot|dataforseobot|scrapy|headlesschrome|phantomjs|selenium|facebookexternalhit|twitterbot|linkedinbot|discordbot|telegrambot|whatsapp|webcrawler|crawler|spider|sitesucker|httrack|nikto|sqlmap|masscan|zgrab|censys|nmap|gobuster|dirbuster|wpscan)\b/i;

const DISPOSABLE_EMAIL_DOMAINS = new Set<string>([
  "0-mail.com",
  "0815.ru",
  "10minutemail.co.za",
  "10minutemail.com",
  "10minutemail.net",
  "10minutemail.org",
  "10minmail.com",
  "20minutemail.com",
  "20minutemail.it",
  "33mail.com",
  "agentmail.to",
  "anonbox.net",
  "anonymbox.com",
  "armyspy.com",
  "binkmail.com",
  "bobmail.info",
  "burnermail.io",
  "byom.de",
  "chammy.info",
  "cuvox.de",
  "dayrep.com",
  "discard.email",
  "discardmail.com",
  "discardmail.de",
  "disposableaddress.com",
  "disposableemailaddresses.com",
  "disposableinbox.com",
  "disposeamail.com",
  "dispostable.com",
  "dodgeit.com",
  "dodgit.com",
  "dropmail.me",
  "einrot.com",
  "emailnator.com",
  "emailondeck.com",
  "emailtemporanea.com",
  "emailtemporanea.net",
  "emailtemporario.com.br",
  "emailthe.net",
  "emailwarden.com",
  "fakeinbox.com",
  "fakemail.fr",
  "fakemailgenerator.com",
  "filzmail.com",
  "fleckens.hu",
  "getairmail.com",
  "getnada.com",
  "getonemail.com",
  "grr.la",
  "guerrillamail.biz",
  "guerrillamail.com",
  "guerrillamail.de",
  "guerrillamail.info",
  "guerrillamail.net",
  "guerrillamail.org",
  "guerrillamailblock.com",
  "gustr.com",
  "harakirimail.com",
  "hmamail.com",
  "hopemail.biz",
  "ieatspam.eu",
  "ieatspam.info",
  "imails.info",
  "inboxalias.com",
  "inboxbear.com",
  "inboxclean.com",
  "inboxclean.org",
  "inboxkitten.com",
  "incognitomail.com",
  "incognitomail.net",
  "incognitomail.org",
  "internxt.com",
  "jetable.com",
  "jetable.fr.nf",
  "jetable.net",
  "jetable.org",
  "jourrapide.com",
  "kasmail.com",
  "koszmail.pl",
  "kurzepost.de",
  "linshi-email.com",
  "mail-temp.com",
  "mail-temporaire.fr",
  "mail.gw",
  "mail.tm",
  "mailcatch.com",
  "maildrop.cc",
  "mailexpire.com",
  "mailforspam.com",
  "mailfreeonline.com",
  "mailin8r.com",
  "mailinator.com",
  "mailinator.net",
  "mailinator.org",
  "mailinator2.com",
  "mailismagic.com",
  "mailmetrash.com",
  "mailmoat.com",
  "mailnesia.com",
  "mailnull.com",
  "mailsac.com",
  "mailshell.com",
  "mailsiphon.com",
  "mailslite.com",
  "mailslurp.biz",
  "mailslurp.com",
  "mailslurp.mx",
  "mailslurp.net",
  "mailtemp.info",
  "mailtothis.com",
  "mailzilla.com",
  "mintemail.com",
  "minutemailbox.com",
  "mohmal.com",
  "moakt.com",
  "mt2014.com",
  "mt2015.com",
  "mytemp.email",
  "mytrashmail.com",
  "nada.email",
  "nada.ltd",
  "neomailbox.com",
  "neverbox.com",
  "no-spam.ws",
  "nobulk.com",
  "noclickemail.com",
  "nogmailspam.info",
  "nomail.xl.cx",
  "nomail2me.com",
  "nospam.ze.tc",
  "nospam4.us",
  "nospamfor.us",
  "nowmymail.com",
  "objectmail.com",
  "obobbo.com",
  "oneoffemail.com",
  "onewaymail.com",
  "opayq.com",
  "ordinaryamerican.net",
  "otherinbox.com",
  "owlpic.com",
  "pokemail.net",
  "pookmail.com",
  "proxymail.eu",
  "putthisinyourspamdatabase.com",
  "quickinbox.com",
  "rcpt.at",
  "reallymymail.com",
  "recode.me",
  "recursor.net",
  "rhyta.com",
  "rppkn.com",
  "rtrtr.com",
  "s0ny.net",
  "safe-mail.net",
  "safersignup.de",
  "safetymail.info",
  "safetypost.de",
  "sandelf.de",
  "saynotospams.com",
  "selfdestructingmail.com",
  "sendspamhere.com",
  "sharklasers.com",
  "shieldemail.com",
  "shiftmail.com",
  "shitmail.me",
  "shortmail.net",
  "sibmail.com",
  "skeefmail.com",
  "slaskpost.se",
  "slopsbox.com",
  "smellfear.com",
  "snakemail.com",
  "sneakemail.com",
  "sofimail.com",
  "sofort-mail.de",
  "sogetthis.com",
  "soodonims.com",
  "spam.la",
  "spam4.me",
  "spamavert.com",
  "spambob.com",
  "spambob.net",
  "spambob.org",
  "spambog.com",
  "spambog.de",
  "spambog.ru",
  "spambox.info",
  "spambox.us",
  "spamcannon.com",
  "spamcannon.net",
  "spamcero.com",
  "spamcorptastic.com",
  "spamcowboy.com",
  "spamcowboy.net",
  "spamcowboy.org",
  "spamday.com",
  "spamex.com",
  "spamfree.eu",
  "spamfree24.com",
  "spamfree24.de",
  "spamfree24.eu",
  "spamfree24.info",
  "spamfree24.net",
  "spamfree24.org",
  "spamgourmet.com",
  "spamgourmet.net",
  "spamgourmet.org",
  "spamherelots.com",
  "spamhereplease.com",
  "spamhole.com",
  "spamify.com",
  "spaminator.de",
  "spamkill.info",
  "spaml.com",
  "spaml.de",
  "spammotel.com",
  "spamobox.com",
  "spamoff.de",
  "spamslicer.com",
  "spamspot.com",
  "spamthis.co.uk",
  "spamthisplease.com",
  "spamtrail.com",
  "superrito.com",
  "suremail.info",
  "teleworm.us",
  "temp-mail.com",
  "temp-mail.io",
  "temp-mail.org",
  "temp-mail.ru",
  "tempail.com",
  "tempalias.com",
  "tempe-mail.com",
  "tempemail.biz",
  "tempemail.co.za",
  "tempemail.com",
  "tempemail.net",
  "tempinbox.co.uk",
  "tempinbox.com",
  "tempmail.co",
  "tempmail.com",
  "tempmail.de",
  "tempmail.eu",
  "tempmail.it",
  "tempmail.net",
  "tempmail.org",
  "tempmail.us",
  "tempmail2.com",
  "tempmaildemo.com",
  "tempmailer.com",
  "tempmailer.de",
  "tempmailo.com",
  "tempomail.fr",
  "temporarily.de",
  "temporarioemail.com.br",
  "temporaryemail.net",
  "temporaryemail.us",
  "temporaryforwarding.com",
  "temporaryinbox.com",
  "temporarymailaddress.com",
  "tempr.email",
  "tempsky.com",
  "thankyou2010.com",
  "thisisnotmyrealemail.com",
  "throwam.com",
  "throwawayemailaddress.com",
  "throwawaymail.com",
  "tilien.com",
  "tmailinator.com",
  "tmailor.com",
  "tmpmail.net",
  "tmpmail.org",
  "tradermail.info",
  "trash-amil.com",
  "trash-mail.at",
  "trash-mail.com",
  "trash-mail.de",
  "trash2009.com",
  "trashdevil.com",
  "trashdevil.de",
  "trashemail.de",
  "trashmail.at",
  "trashmail.com",
  "trashmail.de",
  "trashmail.me",
  "trashmail.net",
  "trashmail.org",
  "trashmail.ws",
  "trashmailer.com",
  "trashymail.com",
  "trashymail.net",
  "trbvm.com",
  "trbvn.com",
  "tyldd.com",
  "uggsrock.com",
  "upliftnow.com",
  "uplipht.com",
  "venompen.com",
  "veryrealemail.com",
  "viditag.com",
  "viewcastmedia.com",
  "viewcastmedia.net",
  "viewcastmedia.org",
  "webm4il.info",
  "wegwerfadresse.de",
  "wegwerfemail.com",
  "wegwerfemail.de",
  "wegwerfmail.de",
  "wegwerfmail.net",
  "wegwerfmail.org",
  "wh4f.org",
  "whyspam.me",
  "willhackforfood.biz",
  "willselfdestruct.com",
  "winemaven.info",
  "wronghead.com",
  "wuzup.net",
  "wuzupmail.net",
  "wwwnew.eu",
  "xagloo.com",
  "xemaps.com",
  "xents.com",
  "xmaily.com",
  "xoxy.net",
  "yapped.net",
  "yeah.net",
  "yep.it",
  "yogamaven.com",
  "yopmail.com",
  "yopmail.fr",
  "yopmail.net",
  "yourdomain.com",
  "ypmail.webarnak.fr.eu.org",
  "yuurok.com",
  "zehnminuten.de",
  "zehnminutenmail.de",
  "zippymail.info",
  "zoaxe.com",
  "zoemail.org",
]);

const URL_IN_NAME_PATTERN =
  /(https?:\/\/|www\.|\b[a-z0-9-]{2,}\.(com|net|org|io|co|xyz|ru|cn|tk|top|info|biz|me|gg|ly|click|shop|online|site)\b)/i;
const HTML_TAG_PATTERN = /<[^>]+>/;

interface RateLimitRule {
  scope: string;
  identifier: string;
  max: number;
  windowSec: number;
  message: string;
}

interface RateLimitCheckResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
  message?: string;
}

interface ChallengePayload {
  id: string;
  salt: string;
  difficulty: number;
  issuedAt: number;
  expiresAt: number;
  minSubmitMs: number;
  ipHash: string;
}

function isLoopbackAuthUrl(rawUrl?: string | null): boolean {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return false;
  try {
    const hostname = new URL(trimmed).hostname.toLowerCase();
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
  } catch {
    return false;
  }
}

function isProductionHttps(env: ApiEnv): boolean {
  const raw = (env.BETTER_AUTH_URL ?? "").trim();
  return raw.startsWith("https://") && !isLoopbackAuthUrl(raw);
}

function getSigningSecret(env: ApiEnv): string {
  const configured = env.BETTER_AUTH_SECRET?.trim() ?? "";
  if (!isLoopbackAuthUrl(env.BETTER_AUTH_URL)) {
    if (configured.length < 32) {
      throw new Error(
        "BETTER_AUTH_SECRET must be configured with at least 32 characters in non-loopback environments.",
      );
    }
    return configured;
  }
  return configured || DEV_FALLBACK_SIGNING_SECRET;
}

function parseIntEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw?.trim()) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function getPowDifficulty(env: ApiEnv): number {
  return parseIntEnv(env.SIGNUP_POW_DIFFICULTY, DEFAULT_POW_DIFFICULTY, 8, 22);
}

function getMinSubmitMs(env: ApiEnv): number {
  return parseIntEnv(env.SIGNUP_CHALLENGE_MIN_MS, DEFAULT_MIN_SUBMIT_MS, 0, 15000);
}

export function isTurnstileEnabled(env: ApiEnv): boolean {
  return Boolean(env.TURNSTILE_SITE_KEY?.trim() && env.TURNSTILE_SECRET_KEY?.trim());
}

function isTurnstilePartiallyConfigured(env: ApiEnv): boolean {
  const hasSite = Boolean(env.TURNSTILE_SITE_KEY?.trim());
  const hasSecret = Boolean(env.TURNSTILE_SECRET_KEY?.trim());
  return hasSite !== hasSecret;
}

function isEmailMxCheckEnabled(env: ApiEnv, isProdHttps: boolean): boolean {
  const override = env.VERIFY_EMAIL_MX?.trim().toLowerCase();
  if (override === "true" || override === "1") return true;
  if (override === "false" || override === "0") return false;
  return isProdHttps;
}

export function isEmailVerificationRequired(env: ApiEnv): boolean {
  const override = env.REQUIRE_EMAIL_VERIFICATION?.trim().toLowerCase();
  if (override === "false" || override === "0") {
    return false;
  }
  if (override === "true" || override === "1") {
    return true;
  }
  return Boolean(env.EMAIL);
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) {
    out += b.toString(16).padStart(2, "0");
  }
  return out;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function base64UrlDecode(raw: string): Uint8Array | null {
  try {
    const padded = raw.replaceAll("-", "+").replaceAll("_", "/");
    const padLen = (4 - (padded.length % 4)) % 4;
    const binary = atob(padded + "=".repeat(padLen));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function sha256Bytes(value: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return new Uint8Array(digest);
}

async function sha256Hex(value: string): Promise<string> {
  return bytesToHex(await sha256Bytes(value));
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`trackerdo-signup-challenge:${secret}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function normalizeClientIp(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return "unknown";
  // Collapse IPv6 to /64 prefix so privacy address rotation does not break normal users
  if (trimmed.includes(":")) {
    const parts = trimmed.split(":").filter(Boolean);
    return parts.slice(0, 4).join(":") || "ipv6";
  }
  return trimmed;
}

export function getClientIp(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip");
  if (cfIp?.trim()) return normalizeClientIp(cfIp);
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded?.trim()) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return normalizeClientIp(first);
  }
  return "127.0.0.1";
}

export function canonicalizeEmailForLimit(rawEmail: string): string {
  const normalized = rawEmail.trim().toLowerCase();
  const atIndex = normalized.lastIndexOf("@");
  if (atIndex <= 0) return normalized;
  let local = normalized.slice(0, atIndex);
  let domain = normalized.slice(atIndex + 1);
  if (domain === "googlemail.com") {
    domain = "gmail.com";
  }
  const plusIndex = local.indexOf("+");
  if (plusIndex > 0) {
    local = local.slice(0, plusIndex);
  }
  if (domain === "gmail.com") {
    local = local.replaceAll(".", "");
  }
  return `${local}@${domain}`;
}

export function isDisposableEmailDomain(email: string): boolean {
  const atIndex = email.trim().toLowerCase().lastIndexOf("@");
  if (atIndex <= 0) return false;
  const domain = email
    .trim()
    .toLowerCase()
    .slice(atIndex + 1);
  if (!domain) return false;
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) return true;
  const parts = domain.split(".");
  for (let i = 1; i < parts.length - 1; i += 1) {
    const parent = parts.slice(i).join(".");
    if (DISPOSABLE_EMAIL_DOMAINS.has(parent)) {
      return true;
    }
  }
  return false;
}

export function isBlockedBotUserAgent(userAgent: string | null): boolean {
  const trimmed = userAgent?.trim() ?? "";
  if (trimmed.length < 4) {
    return true;
  }
  return BLOCKED_BOT_UA_PATTERN.test(trimmed);
}

function hasLeadingZeroBits(bytes: Uint8Array, bits: number): boolean {
  let remaining = bits;
  for (const byte of bytes) {
    if (remaining <= 0) return true;
    if (remaining >= 8) {
      if (byte !== 0) return false;
      remaining -= 8;
    } else {
      const mask = 0xff << (8 - remaining);
      return (byte & mask) === 0;
    }
  }
  return remaining <= 0;
}

function formatRetryWindow(seconds: number): string {
  if (seconds < 60) {
    return `${seconds} second${seconds === 1 ? "" : "s"}`;
  }
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

function securityJsonResponse(
  status: number,
  body: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store, max-age=0",
    "X-Robots-Tag": "noindex, nofollow",
  });
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      headers.set(key, value);
    }
  }
  return new Response(JSON.stringify(body), { status, headers });
}

export function attachAuthSecurityHeaders(
  response: Response,
  rateLimit?: RateLimitCheckResult | null,
): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Robots-Tag", "noindex, nofollow");
  if (rateLimit) {
    headers.set("X-RateLimit-Limit", String(rateLimit.limit));
    headers.set("X-RateLimit-Remaining", String(rateLimit.remaining));
    headers.set("X-RateLimit-Reset", String(Math.ceil(rateLimit.resetAt / 1000)));
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function hashIpForLog(env: ApiEnv, clientIp: string): Promise<string> {
  const salt = env.BETTER_AUTH_SECRET?.trim() || "signup-security-log-salt";
  return (await sha256Hex(`${clientIp}:${salt}`)).slice(0, 16);
}

async function buildAntiBotErrorResponse(
  env: ApiEnv,
  pathname: string,
  clientIp: string,
  detail: {
    status: number;
    code: string;
    reason: string;
    message: string;
  },
): Promise<Response> {
  if (isProductionHttps(env)) {
    const ipHash = await hashIpForLog(env, clientIp);
    console.warn(
      "[signup-security] blocked",
      JSON.stringify({
        reason: detail.reason,
        code: detail.code,
        path: pathname,
        ipHash,
      }),
    );
    return securityJsonResponse(403, {
      code: "VERIFICATION_FAILED",
      message: "Unable to verify your request. Please refresh the page and try again.",
    });
  }
  return securityJsonResponse(detail.status, {
    code: detail.code,
    message: detail.message,
  });
}

function checkCloudflareBotSignals(
  request: Request,
): { blocked: false } | { blocked: true; reason: string } {
  const cf = (request as Request & { cf?: Record<string, unknown> }).cf;
  if (!cf || typeof cf !== "object") {
    return { blocked: false };
  }
  const botManagement = cf.botManagement;
  if (botManagement && typeof botManagement === "object") {
    const bm = botManagement as Record<string, unknown>;
    if (bm.verifiedBot === true) {
      return { blocked: true, reason: "cf_verified_bot" };
    }
    if (typeof bm.score === "number" && bm.score > 0 && bm.score < 30) {
      return { blocked: true, reason: `cf_bot_score_${bm.score}` };
    }
  }
  if (typeof cf.threatScore === "number" && cf.threatScore >= 25) {
    return { blocked: true, reason: `cf_threat_score_${cf.threatScore}` };
  }
  return { blocked: false };
}

async function checkEdgeRateLimit(
  limiter: RateLimit | undefined,
  key: string,
  message: string,
): Promise<Response | null> {
  if (!limiter) return null;
  try {
    const { success } = await limiter.limit({ key });
    if (!success) {
      return securityJsonResponse(
        429,
        {
          code: "RATE_LIMITED",
          message: `${message} Please try again in 1 minute.`,
          retryAfterSeconds: 60,
        },
        {
          "Retry-After": "60",
          "X-RateLimit-Remaining": "0",
        },
      );
    }
  } catch (err) {
    console.warn("[signup-security] edge rate limiter error:", err);
  }
  return null;
}

async function consumeRateLimit(env: ApiEnv, rule: RateLimitRule): Promise<RateLimitCheckResult> {
  const now = Date.now();
  const idHash = (await sha256Hex(`${rule.scope}:${rule.identifier}`)).slice(0, 32);
  const bucketKey = `rl:${rule.scope}:${idHash}`;
  const newResetAt = now + rule.windowSec * 1000;

  const row = await env.DB.prepare(
    `INSERT INTO auth_rate_limits (bucket_key, count, reset_at)
     VALUES (?1, 1, ?2)
     ON CONFLICT(bucket_key) DO UPDATE SET
       count = CASE WHEN auth_rate_limits.reset_at <= ?3 THEN 1 ELSE auth_rate_limits.count + 1 END,
       reset_at = CASE WHEN auth_rate_limits.reset_at <= ?3 THEN ?2 ELSE auth_rate_limits.reset_at END
     RETURNING count, reset_at`,
  )
    .bind(bucketKey, newResetAt, now)
    .first<{ count: number; reset_at: number }>();

  const count = typeof row?.count === "number" ? row.count : 1;
  const resetAt = typeof row?.reset_at === "number" ? row.reset_at : newResetAt;

  if (count > rule.max) {
    const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000));
    return {
      allowed: false,
      limit: rule.max,
      remaining: 0,
      resetAt,
      retryAfterSeconds,
      message: `${rule.message} Please try again in ${formatRetryWindow(retryAfterSeconds)}.`,
    };
  }

  return {
    allowed: true,
    limit: rule.max,
    remaining: Math.max(0, rule.max - count),
    resetAt,
    retryAfterSeconds: 0,
  };
}

async function enforceRateLimitRules(
  env: ApiEnv,
  rules: RateLimitRule[],
): Promise<{ blockedResponse: Response | null; strictest: RateLimitCheckResult | null }> {
  let strictest: RateLimitCheckResult | null = null;

  for (const rule of rules) {
    const result = await consumeRateLimit(env, rule);
    if (!result.allowed) {
      return {
        strictest: result,
        blockedResponse: securityJsonResponse(
          429,
          {
            code: "RATE_LIMITED",
            message:
              result.message ??
              `Too many requests. Please try again in ${formatRetryWindow(result.retryAfterSeconds)}.`,
            retryAfterSeconds: result.retryAfterSeconds,
          },
          {
            "Retry-After": String(result.retryAfterSeconds),
            "X-RateLimit-Limit": String(result.limit),
            "X-RateLimit-Remaining": "0",
            "X-RateLimit-Reset": String(Math.ceil(result.resetAt / 1000)),
          },
        ),
      };
    }
    if (!strictest || result.remaining < strictest.remaining) {
      strictest = result;
    }
  }

  return { blockedResponse: null, strictest };
}

export async function checkUserAiRateLimit(
  env: ApiEnv,
  userId: string,
): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number; message: string }> {
  const rules: RateLimitRule[] = [
    {
      scope: "ai-user-burst",
      identifier: userId,
      max: parseIntEnv(env.AI_RATE_LIMIT_USER_BURST, 20, 3, 500),
      windowSec: 600,
      message: "Too many AI requests in a short period.",
    },
    {
      scope: "ai-user-daily",
      identifier: userId,
      max: parseIntEnv(env.AI_RATE_LIMIT_USER_DAILY, 80, 10, 5000),
      windowSec: 86400,
      message: "Daily AI request limit reached.",
    },
  ];

  for (const rule of rules) {
    const result = await consumeRateLimit(env, rule);
    if (!result.allowed) {
      return {
        allowed: false,
        retryAfterSeconds: result.retryAfterSeconds,
        message:
          result.message ??
          `Too many AI requests. Please try again in ${formatRetryWindow(result.retryAfterSeconds)}.`,
      };
    }
  }
  return { allowed: true };
}

async function readSafeJsonBody(
  request: Request,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; response: Response }> {
  const contentLength = Number.parseInt(request.headers.get("content-length") ?? "0", 10);
  if (Number.isFinite(contentLength) && contentLength > MAX_AUTH_BODY_BYTES) {
    return {
      ok: false,
      response: securityJsonResponse(413, {
        code: "PAYLOAD_TOO_LARGE",
        message: "Request body is too large.",
      }),
    };
  }
  try {
    const cloned = request.clone();
    const raw = await cloned.text();
    if (raw.length > MAX_AUTH_BODY_BYTES) {
      return {
        ok: false,
        response: securityJsonResponse(413, {
          code: "PAYLOAD_TOO_LARGE",
          message: "Request body is too large.",
        }),
      };
    }
    if (!raw.trim()) {
      return { ok: true, data: {} };
    }
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { ok: true, data: parsed as Record<string, unknown> };
    }
    return { ok: true, data: {} };
  } catch {
    return { ok: true, data: {} };
  }
}

export async function handleSignupChallengeRequest(
  request: Request,
  env: ApiEnv,
): Promise<Response> {
  if (request.method !== "GET") {
    return securityJsonResponse(405, {
      code: "METHOD_NOT_ALLOWED",
      message: "Method not allowed.",
    });
  }

  const clientIp = getClientIp(request);
  const pathname = "/api/auth/signup-challenge";

  if (isBlockedBotUserAgent(request.headers.get("user-agent"))) {
    return buildAntiBotErrorResponse(env, pathname, clientIp, {
      status: 403,
      code: "BOT_BLOCKED",
      reason: "blocked_bot_ua",
      message: "Automated clients cannot request signup challenges.",
    });
  }

  if (isProductionHttps(env)) {
    const cfCheck = checkCloudflareBotSignals(request);
    if (cfCheck.blocked) {
      return buildAntiBotErrorResponse(env, pathname, clientIp, {
        status: 403,
        code: "BOT_BLOCKED",
        reason: cfCheck.reason,
        message: "Automated clients cannot request signup challenges.",
      });
    }
  }

  // Tier 1: Cloudflare native edge rate limiter (before touching D1)
  const edgeBlocked = await checkEdgeRateLimit(
    env.AUTH_EDGE_LIMITER,
    clientIp,
    "Too many signup verification requests from your network.",
  );
  if (edgeBlocked) return edgeBlocked;

  // Tier 2: Atomic D1 rate limiter
  const { blockedResponse, strictest } = await enforceRateLimitRules(env, [
    {
      scope: "signup-challenge-ip",
      identifier: clientIp,
      max: parseIntEnv(env.SIGNUP_CHALLENGE_RATE_LIMIT_MAX, 20, 5, 200),
      windowSec: 600,
      message: "Too many signup verification requests from your network.",
    },
  ]);
  if (blockedResponse) return blockedResponse;

  const saltBytes = new Uint8Array(16);
  crypto.getRandomValues(saltBytes);
  const salt = bytesToHex(saltBytes);
  const issuedAt = Date.now();
  const expiresAt = issuedAt + CHALLENGE_TTL_MS;
  const difficulty = getPowDifficulty(env);
  const minSubmitMs = getMinSubmitMs(env);
  const secret = getSigningSecret(env);
  const ipHash = (await sha256Hex(`${clientIp}:${secret}`)).slice(0, 16);

  const payload: ChallengePayload = {
    id: crypto.randomUUID(),
    salt,
    difficulty,
    issuedAt,
    expiresAt,
    minSubmitMs,
    ipHash,
  };

  const payloadB64 = base64UrlEncode(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret);
  const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64));
  const token = `${payloadB64}.${base64UrlEncode(new Uint8Array(sigBuf))}`;

  return attachAuthSecurityHeaders(
    securityJsonResponse(200, {
      token,
      salt,
      difficulty,
      issuedAt,
      expiresAt,
      minSubmitMs,
      turnstileSiteKey: isTurnstileEnabled(env) ? (env.TURNSTILE_SITE_KEY?.trim() ?? null) : null,
    }),
    strictest,
  );
}

async function verifySignupChallenge(
  env: ApiEnv,
  clientIp: string,
  tokenRaw: string | null,
  nonceRaw: string | null,
): Promise<{ ok: true } | { ok: false; status: number; code: string; message: string }> {
  const token = tokenRaw?.trim() ?? "";
  const nonce = nonceRaw?.trim() ?? "";
  if (!token || !nonce) {
    return {
      ok: false,
      status: 403,
      code: "CHALLENGE_REQUIRED",
      message: "Anti-bot verification is required to create an account. Please refresh the page.",
    };
  }
  if (nonce.length > 64) {
    return {
      ok: false,
      status: 400,
      code: "CHALLENGE_INVALID",
      message: "Invalid anti-bot verification payload. Please refresh and try again.",
    };
  }

  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return {
      ok: false,
      status: 403,
      code: "CHALLENGE_INVALID",
      message: "Invalid signup security token. Please refresh and try again.",
    };
  }
  const [payloadB64, sigB64] = parts;
  const sigBytes = base64UrlDecode(sigB64);
  const payloadBytes = base64UrlDecode(payloadB64);
  if (!sigBytes || !payloadBytes) {
    return {
      ok: false,
      status: 403,
      code: "CHALLENGE_INVALID",
      message: "Malformed signup security token. Please refresh and try again.",
    };
  }

  const secret = getSigningSecret(env);
  const key = await importHmacKey(secret);
  const sigValid = await crypto.subtle.verify(
    "HMAC",
    key,
    new Uint8Array(sigBytes),
    new TextEncoder().encode(payloadB64),
  );
  if (!sigValid) {
    return {
      ok: false,
      status: 403,
      code: "CHALLENGE_SIGNATURE_INVALID",
      message: "Signup security verification failed. Please refresh the page and try again.",
    };
  }

  let payload: ChallengePayload;
  try {
    payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as ChallengePayload;
  } catch {
    return {
      ok: false,
      status: 403,
      code: "CHALLENGE_INVALID",
      message: "Invalid signup challenge data. Please refresh and try again.",
    };
  }

  const now = Date.now();
  if (
    !payload.id ||
    !payload.salt ||
    typeof payload.issuedAt !== "number" ||
    typeof payload.expiresAt !== "number" ||
    typeof payload.difficulty !== "number" ||
    typeof payload.minSubmitMs !== "number"
  ) {
    return {
      ok: false,
      status: 403,
      code: "CHALLENGE_INVALID",
      message: "Incomplete signup security challenge. Please refresh and try again.",
    };
  }

  if (now > payload.expiresAt || payload.issuedAt > now + 5000) {
    return {
      ok: false,
      status: 403,
      code: "CHALLENGE_EXPIRED",
      message: "Your signup verification expired. Please try submitting again.",
    };
  }

  const expectedIpHash = (await sha256Hex(`${clientIp}:${secret}`)).slice(0, 16);
  if (payload.ipHash !== expectedIpHash) {
    return {
      ok: false,
      status: 403,
      code: "CHALLENGE_NETWORK_MISMATCH",
      message: "Your network changed during sign up. Please try submitting again.",
    };
  }

  if (now - payload.issuedAt < payload.minSubmitMs) {
    return {
      ok: false,
      status: 400,
      code: "SUBMITTED_TOO_FAST",
      message: "Form was submitted too quickly. Please wait a second and try again.",
    };
  }

  const powHash = await sha256Bytes(`${payload.salt}:${nonce}`);
  if (!hasLeadingZeroBits(powHash, payload.difficulty)) {
    return {
      ok: false,
      status: 403,
      code: "CHALLENGE_POW_FAILED",
      message: "Anti-bot proof verification failed. Please refresh and try again.",
    };
  }

  const usedExpiresAt = Math.max(payload.expiresAt, now + CHALLENGE_USED_TTL_MS);
  const insertRes = await env.DB.prepare(
    "INSERT OR IGNORE INTO used_signup_challenges (challenge_id, expires_at) VALUES (?1, ?2)",
  )
    .bind(payload.id, usedExpiresAt)
    .run();

  if ((insertRes.meta?.changes ?? 0) === 0) {
    return {
      ok: false,
      status: 403,
      code: "CHALLENGE_REPLAYED",
      message: "This verification token has already been used. Please try again.",
    };
  }

  return { ok: true };
}

interface DohJsonResponse {
  Status?: number;
  Answer?: Array<{ type?: number; data?: string }>;
}

async function queryCloudflareDoh(
  domain: string,
  recordType: "MX" | "A",
): Promise<{ ok: true; data: DohJsonResponse } | { ok: false; transient: boolean }> {
  try {
    const res = await fetch(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=${recordType}`,
      {
        headers: { Accept: "application/dns-json" },
        signal: AbortSignal.timeout(3000),
      },
    );
    if (!res.ok) {
      return { ok: false, transient: res.status >= 500 };
    }
    const data = (await res.json()) as DohJsonResponse;
    return { ok: true, data };
  } catch {
    return { ok: false, transient: true };
  }
}

async function verifyEmailDomainMx(
  env: ApiEnv,
  emailRaw: string,
): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
  const email = emailRaw.trim().toLowerCase();
  const atIndex = email.lastIndexOf("@");
  if (atIndex <= 0) {
    return {
      ok: false,
      code: "INVALID_EMAIL",
      message: "Please enter a valid email address.",
    };
  }
  const domain = email.slice(atIndex + 1).replace(/\.+$/, "");
  if (!domain?.includes(".")) {
    return {
      ok: false,
      code: "INVALID_EMAIL",
      message: "Please enter a valid email address.",
    };
  }

  const cacheKey = `mx:v1:${domain}`;
  try {
    const cached = await env.SESSION_KV.get(cacheKey);
    if (cached === "valid") return { ok: true };
    if (cached === "invalid") {
      return {
        ok: false,
        code: "INVALID_EMAIL",
        message: "Please enter an email address whose domain can receive mail.",
      };
    }
  } catch {
    // Ignore KV cache read error and proceed with DoH lookup
  }

  const cacheResult = async (valid: boolean) => {
    try {
      await env.SESSION_KV.put(cacheKey, valid ? "valid" : "invalid", {
        expirationTtl: valid ? MX_CACHE_VALID_TTL_SEC : MX_CACHE_INVALID_TTL_SEC,
      });
    } catch {
      // Ignore KV cache write error
    }
  };

  const mxQuery = await queryCloudflareDoh(domain, "MX");
  if (!mxQuery.ok) {
    if (mxQuery.transient) return { ok: true };
    await cacheResult(false);
    return {
      ok: false,
      code: "INVALID_EMAIL",
      message: "Please enter an email address whose domain can receive mail.",
    };
  }

  const mxData = mxQuery.data;
  if (mxData.Status === 3) {
    await cacheResult(false);
    return {
      ok: false,
      code: "INVALID_EMAIL",
      message: "Please enter an email address whose domain can receive mail.",
    };
  }
  if (mxData.Status === 2) {
    // SERVFAIL is transient — fail open without caching
    return { ok: true };
  }
  if (mxData.Status !== undefined && mxData.Status !== 0) {
    await cacheResult(false);
    return {
      ok: false,
      code: "INVALID_EMAIL",
      message: "Please enter an email address whose domain can receive mail.",
    };
  }

  const mxAnswers = Array.isArray(mxData.Answer)
    ? mxData.Answer.filter((a) => a.type === 15 && typeof a.data === "string")
    : [];

  if (mxAnswers.length > 0) {
    const hasNullMx = mxAnswers.some((a) => /^0\s+\.$/.test(a.data?.trim() ?? ""));
    if (hasNullMx) {
      await cacheResult(false);
      return {
        ok: false,
        code: "INVALID_EMAIL",
        message: "Please enter an email address whose domain can receive mail.",
      };
    }
    const hasRoutableMx = mxAnswers.some((a) => {
      const trimmed = a.data?.trim() ?? "";
      return trimmed.length > 0 && !/^0\s+\.$/.test(trimmed);
    });
    if (hasRoutableMx) {
      await cacheResult(true);
      return { ok: true };
    }
  }

  // RFC 5321 fallback: if no MX record exists, require at least one A record
  const aQuery = await queryCloudflareDoh(domain, "A");
  if (!aQuery.ok) {
    if (aQuery.transient) return { ok: true };
    await cacheResult(false);
    return {
      ok: false,
      code: "INVALID_EMAIL",
      message: "Please enter an email address whose domain can receive mail.",
    };
  }

  const aData = aQuery.data;
  if (aData.Status === 2) {
    return { ok: true };
  }
  if (aData.Status === 3 || (aData.Status !== undefined && aData.Status !== 0)) {
    await cacheResult(false);
    return {
      ok: false,
      code: "INVALID_EMAIL",
      message: "Please enter an email address whose domain can receive mail.",
    };
  }

  const aAnswers = Array.isArray(aData.Answer)
    ? aData.Answer.filter((a) => a.type === 1 && typeof a.data === "string" && a.data.trim() !== "")
    : [];

  if (aAnswers.length > 0) {
    await cacheResult(true);
    return { ok: true };
  }

  await cacheResult(false);
  return {
    ok: false,
    code: "INVALID_EMAIL",
    message: "Please enter an email address whose domain can receive mail.",
  };
}

async function verifyTurnstileToken(
  env: ApiEnv,
  tokenRaw: string | null,
  clientIp: string,
): Promise<{ ok: true } | { ok: false; reason: string; message: string }> {
  const secretKey = env.TURNSTILE_SECRET_KEY?.trim();
  if (!secretKey) return { ok: true };

  const token = tokenRaw?.trim() ?? "";
  if (!token) {
    return {
      ok: false,
      reason: "turnstile_token_missing",
      message: "Please complete the human verification check to continue.",
    };
  }

  try {
    const formData = new URLSearchParams({
      secret: secretKey,
      response: token,
      remoteip: clientIp,
      idempotency_key: crypto.randomUUID(),
    });
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: formData.toString(),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      console.error(`[signup-security] Turnstile verify HTTP ${res.status}`);
      return {
        ok: false,
        reason: `turnstile_http_${res.status}`,
        message: "Human verification check could not be confirmed. Please try again.",
      };
    }
    const data = (await res.json()) as {
      success?: boolean;
      hostname?: string;
      action?: string;
      "error-codes"?: string[];
    };
    if (!data.success) {
      console.warn("[signup-security] Turnstile verification rejected:", data["error-codes"]);
      return {
        ok: false,
        reason: "turnstile_rejected",
        message: "Human verification failed. Please retry the check.",
      };
    }

    const trustedHostnames = new Set<string>();
    for (const origin of getTrustedOrigins(env)) {
      try {
        trustedHostnames.add(new URL(origin).hostname.toLowerCase());
      } catch {
        // Ignore malformed trusted origin
      }
    }
    const verifiedHostname = data.hostname?.trim().toLowerCase() ?? "";
    if (!verifiedHostname || !trustedHostnames.has(verifiedHostname)) {
      console.warn("[signup-security] Turnstile hostname mismatch:", { hostname: data.hostname });
      return {
        ok: false,
        reason: "turnstile_hostname_mismatch",
        message: "Human verification origin mismatch. Please refresh and try again.",
      };
    }

    if (typeof data.action === "string" && data.action.trim() !== "" && data.action !== "signup") {
      console.warn("[signup-security] Turnstile action mismatch:", { action: data.action });
      return {
        ok: false,
        reason: "turnstile_action_mismatch",
        message: "Human verification action mismatch. Please refresh and try again.",
      };
    }

    return { ok: true };
  } catch (err) {
    console.error("[signup-security] Turnstile verification error:", err);
    return {
      ok: false,
      reason: "turnstile_network_error",
      message: "Human verification check timed out. Please try again.",
    };
  }
}

function validateSignupInputHygiene(
  emailRaw: string,
  nameRaw: string,
): { ok: true } | { ok: false; code: string; message: string } {
  const email = emailRaw.trim().toLowerCase();
  if (!email || email.length > 254) {
    return {
      ok: false,
      code: "INVALID_EMAIL",
      message: "Please enter a valid email address.",
    };
  }
  const atParts = email.split("@");
  if (
    atParts.length !== 2 ||
    !atParts[0] ||
    !atParts[1] ||
    !atParts[1].includes(".") ||
    email.includes("..")
  ) {
    return {
      ok: false,
      code: "INVALID_EMAIL",
      message: "Please enter a valid email address.",
    };
  }
  if (isDisposableEmailDomain(email)) {
    return {
      ok: false,
      code: "DISPOSABLE_EMAIL_NOT_ALLOWED",
      message:
        "Disposable or temporary email addresses are not allowed. Please use your personal or work email.",
    };
  }

  const name = nameRaw.trim();
  if (!name || name.length > 80) {
    return {
      ok: false,
      code: "INVALID_NAME",
      message: "Please enter a valid name (up to 80 characters).",
    };
  }
  if (URL_IN_NAME_PATTERN.test(name) || HTML_TAG_PATTERN.test(name)) {
    return {
      ok: false,
      code: "INVALID_NAME",
      message: "Display name cannot contain website links or HTML markup.",
    };
  }
  for (let i = 0; i < name.length; i += 1) {
    const code = name.charCodeAt(i);
    if (code < 32 || code === 127) {
      return {
        ok: false,
        code: "INVALID_NAME",
        message: "Display name contains unsupported characters.",
      };
    }
  }

  return { ok: true };
}

export interface AuthGuardResult {
  blockedResponse: Response | null;
  rateLimit: RateLimitCheckResult | null;
}

export async function guardAuthRequest(
  request: Request,
  env: ApiEnv,
  pathname: string,
): Promise<AuthGuardResult> {
  if (request.method !== "POST") {
    return { blockedResponse: null, rateLimit: null };
  }

  const normalizedPath = pathname.replace(/\/+$/, "");
  const isSignUp = normalizedPath === "/api/auth/sign-up/email";
  const isSendVerification = normalizedPath === "/api/auth/send-verification-email";
  const isPasswordReset =
    normalizedPath === "/api/auth/request-password-reset" ||
    normalizedPath === "/api/auth/forget-password";
  const isSignIn = normalizedPath === "/api/auth/sign-in/email";

  if (!isSignUp && !isSendVerification && !isPasswordReset && !isSignIn) {
    return { blockedResponse: null, rateLimit: null };
  }

  const clientIp = getClientIp(request);
  const isProdHttps = isProductionHttps(env);

  // 1. Block known crawlers, scrapers, empty User-Agents, Cloudflare bot/threat signals & direct navigation POSTs
  if (isBlockedBotUserAgent(request.headers.get("user-agent"))) {
    return {
      blockedResponse: await buildAntiBotErrorResponse(env, normalizedPath, clientIp, {
        status: 403,
        code: "BOT_BLOCKED",
        reason: "blocked_bot_ua",
        message: "Automated requests are not permitted on authentication endpoints.",
      }),
      rateLimit: null,
    };
  }

  if (isProdHttps) {
    const cfCheck = checkCloudflareBotSignals(request);
    if (cfCheck.blocked) {
      return {
        blockedResponse: await buildAntiBotErrorResponse(env, normalizedPath, clientIp, {
          status: 403,
          code: "BOT_BLOCKED",
          reason: cfCheck.reason,
          message: "Automated requests are not permitted on authentication endpoints.",
        }),
        rateLimit: null,
      };
    }

    const secFetchMode = request.headers.get("sec-fetch-mode")?.trim().toLowerCase();
    const secFetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
    if (secFetchMode === "navigate" || secFetchSite === "none") {
      return {
        blockedResponse: await buildAntiBotErrorResponse(env, normalizedPath, clientIp, {
          status: 403,
          code: "BOT_BLOCKED",
          reason: `sec_fetch_${secFetchMode === "navigate" ? "navigate" : "site_none"}`,
          message: "Direct navigation requests are not permitted on authentication endpoints.",
        }),
        rateLimit: null,
      };
    }
  }

  // 2. Enforce trusted Origin on production HTTPS auth write endpoints
  if ((isSignUp || isSendVerification || isPasswordReset) && isProdHttps) {
    const origin = request.headers.get("origin")?.trim() ?? "";
    if (!origin || !getTrustedOrigins(env).includes(origin)) {
      return {
        blockedResponse: await buildAntiBotErrorResponse(env, normalizedPath, clientIp, {
          status: 403,
          code: "ORIGIN_NOT_ALLOWED",
          reason: "untrusted_origin",
          message: "This action is only allowed from the official TrackerDo app.",
        }),
        rateLimit: null,
      };
    }
  }

  // 3a. Tier 1 Cloudflare native edge rate limiters (before body parsing / D1)
  if (isSignUp) {
    const signupEdgeBlocked = await checkEdgeRateLimit(
      env.SIGNUP_EDGE_LIMITER,
      clientIp,
      "Too many signup attempts from your network.",
    );
    if (signupEdgeBlocked) {
      return { blockedResponse: signupEdgeBlocked, rateLimit: null };
    }
  }
  const authEdgeBlocked = await checkEdgeRateLimit(
    env.AUTH_EDGE_LIMITER,
    clientIp,
    "Too many authentication requests from your network.",
  );
  if (authEdgeBlocked) {
    return { blockedResponse: authEdgeBlocked, rateLimit: null };
  }

  const parsedBody = await readSafeJsonBody(request);
  if (!parsedBody.ok) {
    return { blockedResponse: parsedBody.response, rateLimit: null };
  }
  const body = parsedBody.data;
  const rawEmail = typeof body.email === "string" ? body.email.trim() : "";
  const canonicalEmail = rawEmail ? canonicalizeEmailForLimit(rawEmail) : "";

  // 3b. Tier 2 Multi-window atomic D1 rate limiting (before touching Better Auth / email sending)
  const rules: RateLimitRule[] = [];
  if (isSignUp) {
    rules.push(
      {
        scope: "signup-ip-burst",
        identifier: clientIp,
        max: parseIntEnv(env.SIGNUP_RATE_LIMIT_IP_BURST, 3, 1, 50),
        windowSec: 600,
        message: "Too many signup attempts from your network.",
      },
      {
        scope: "signup-ip-daily",
        identifier: clientIp,
        max: parseIntEnv(env.SIGNUP_RATE_LIMIT_IP_DAILY, 8, 2, 100),
        windowSec: 86400,
        message: "Daily signup limit reached for your network.",
      },
      {
        scope: "signup-global-burst",
        identifier: "global",
        max: parseIntEnv(env.SIGNUP_RATE_LIMIT_GLOBAL_BURST, 50, 10, 1000),
        windowSec: 600,
        message: "Signups are temporarily busy.",
      },
    );
    if (canonicalEmail) {
      rules.push({
        scope: "signup-email-hourly",
        identifier: canonicalEmail,
        max: 3,
        windowSec: 3600,
        message: "Too many signup attempts for this email address.",
      });
    }
  } else if (isSendVerification) {
    rules.push({
      scope: "verify-email-ip",
      identifier: clientIp,
      max: 6,
      windowSec: 900,
      message: "Too many verification email requests from your network.",
    });
    if (canonicalEmail) {
      rules.push(
        {
          scope: "verify-email-cooldown",
          identifier: canonicalEmail,
          max: 1,
          windowSec: 60,
          message: "A verification email was just sent.",
        },
        {
          scope: "verify-email-addr",
          identifier: canonicalEmail,
          max: 3,
          windowSec: 900,
          message: "Too many verification emails requested for this address.",
        },
      );
    }
  } else if (isPasswordReset) {
    rules.push({
      scope: "reset-pw-ip",
      identifier: clientIp,
      max: 6,
      windowSec: 900,
      message: "Too many password reset requests from your network.",
    });
    if (canonicalEmail) {
      rules.push({
        scope: "reset-pw-email",
        identifier: canonicalEmail,
        max: 3,
        windowSec: 900,
        message: "Too many password reset emails requested for this address.",
      });
    }
  } else if (isSignIn) {
    rules.push({
      scope: "signin-ip",
      identifier: clientIp,
      max: 20,
      windowSec: 900,
      message: "Too many sign-in attempts from your network.",
    });
    if (canonicalEmail) {
      rules.push({
        scope: "signin-email",
        identifier: canonicalEmail,
        max: 10,
        windowSec: 900,
        message: "Too many sign-in attempts for this account.",
      });
    }
  }

  const { blockedResponse, strictest } = await enforceRateLimitRules(env, rules);
  if (blockedResponse) {
    return { blockedResponse, rateLimit: strictest };
  }

  if (!isSignUp) {
    return { blockedResponse: null, rateLimit: strictest };
  }

  // 4. Honeypot trap check (header or hidden form body field)
  const hpHeader = request.headers.get(SIGNUP_HONEYPOT_HEADER)?.trim() ?? "";
  const hpBody = [body.website, body.companyUrl, body.company_url, body.honeypot]
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim())
    .find((v) => v.length > 0);
  if (hpHeader || hpBody) {
    return {
      blockedResponse: await buildAntiBotErrorResponse(env, normalizedPath, clientIp, {
        status: 403,
        code: "SIGNUP_REJECTED",
        reason: "honeypot_triggered",
        message: "Unable to verify your signup request. Please refresh and try again.",
      }),
      rateLimit: strictest,
    };
  }

  // 5. Email & display name anti-spam hygiene (disposable domains, link-spam names, optional MX check)
  const rawName = typeof body.name === "string" ? body.name : "";
  const hygiene = validateSignupInputHygiene(rawEmail, rawName);
  if (!hygiene.ok) {
    return {
      blockedResponse: securityJsonResponse(400, {
        code: hygiene.code,
        message: hygiene.message,
      }),
      rateLimit: strictest,
    };
  }

  if (isEmailMxCheckEnabled(env, isProdHttps)) {
    const mxCheck = await verifyEmailDomainMx(env, rawEmail);
    if (!mxCheck.ok) {
      return {
        blockedResponse: securityJsonResponse(400, {
          code: mxCheck.code,
          message: mxCheck.message,
        }),
        rateLimit: strictest,
      };
    }
  }

  // 6. Signed single-use Proof-of-Work + human fill-timing challenge (atomic D1 replay guard)
  const challengeCheck = await verifySignupChallenge(
    env,
    clientIp,
    request.headers.get(SIGNUP_CHALLENGE_HEADER),
    request.headers.get(SIGNUP_NONCE_HEADER),
  );
  if (!challengeCheck.ok) {
    return {
      blockedResponse: await buildAntiBotErrorResponse(env, normalizedPath, clientIp, {
        status: challengeCheck.status,
        code: challengeCheck.code,
        reason: challengeCheck.code.toLowerCase(),
        message: challengeCheck.message,
      }),
      rateLimit: strictest,
    };
  }

  // 7. Hardened Cloudflare Turnstile verification (fail closed if partially configured)
  if (isTurnstilePartiallyConfigured(env)) {
    console.warn(
      "[signup-security] Turnstile misconfigured: only one of TURNSTILE_SITE_KEY or TURNSTILE_SECRET_KEY is set; failing closed on signup.",
    );
    return {
      blockedResponse: await buildAntiBotErrorResponse(env, normalizedPath, clientIp, {
        status: 403,
        code: "TURNSTILE_MISCONFIGURED",
        reason: "turnstile_misconfigured",
        message: "Human verification is temporarily unavailable. Please try again later.",
      }),
      rateLimit: strictest,
    };
  }

  if (isTurnstileEnabled(env)) {
    const turnstileToken =
      request.headers.get(TURNSTILE_TOKEN_HEADER) ?? request.headers.get("x-captcha-response");
    const turnstileCheck = await verifyTurnstileToken(env, turnstileToken, clientIp);
    if (!turnstileCheck.ok) {
      return {
        blockedResponse: await buildAntiBotErrorResponse(env, normalizedPath, clientIp, {
          status: 403,
          code: "TURNSTILE_FAILED",
          reason: turnstileCheck.reason,
          message: turnstileCheck.message,
        }),
        rateLimit: strictest,
      };
    }
  }

  return { blockedResponse: null, rateLimit: strictest };
}

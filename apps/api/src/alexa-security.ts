import type { ApiEnv } from "./env.js";
import { sha256Hex } from "./utils.js";

const TIMESTAMP_TOLERANCE_MS = 150_000;
const CERT_CACHE_TTL_SECONDS = 3600;
const MAX_MEM_CERT_ENTRIES = 16;

interface CachedCertMaterial {
  spkiDer: Uint8Array;
  notBeforeMs: number;
  notAfterMs: number;
  sanDnsNames: string[];
  cachedAtMs: number;
}

interface ParsedMemCert {
  rsaSha256Key: CryptoKey;
  rsaSha1Key: CryptoKey | null;
  notBeforeMs: number;
  notAfterMs: number;
  sanDnsNames: string[];
  cachedAtMs: number;
}

const isolateCertCache = new Map<string, ParsedMemCert>();

/**
 * Amazon Alexa Custom Skill certificate URL validation per ASK spec:
 * - HTTPS only
 * - Hostname must be s3.amazonaws.com (case-insensitive)
 * - Port empty or 443
 * - Normalized path must start with /echo.api/
 */
export function validateSignatureCertChainUrl(rawUrl: string | null | undefined): URL | null {
  if (!rawUrl?.trim()) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.hostname.toLowerCase() !== "s3.amazonaws.com") return null;
  if (parsed.port && parsed.port !== "443") return null;

  // Reject raw path traversal sequences before normalization as well
  if (rawUrl.includes("..")) return null;
  if (!parsed.pathname.startsWith("/echo.api/")) return null;
  return parsed;
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, "");
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(bin);
}

interface Asn1Node {
  tag: number;
  start: number;
  headerLen: number;
  length: number;
  end: number;
  contentStart: number;
}

function readAsn1Node(bytes: Uint8Array, offset: number): Asn1Node | null {
  if (offset >= bytes.length) return null;
  const tag = bytes[offset];
  if (tag === undefined || offset + 1 >= bytes.length) return null;

  const firstLen = bytes[offset + 1] ?? 0;
  let length = 0;
  let headerLen = 2;

  if ((firstLen & 0x80) === 0) {
    length = firstLen;
  } else {
    const numOctets = firstLen & 0x7f;
    if (numOctets === 0 || numOctets > 4 || offset + 2 + numOctets > bytes.length) {
      return null;
    }
    headerLen = 2 + numOctets;
    for (let i = 0; i < numOctets; i++) {
      length = (length << 8) | (bytes[offset + 2 + i] ?? 0);
    }
  }

  const contentStart = offset + headerLen;
  const end = contentStart + length;
  if (end > bytes.length) return null;

  return { tag, start: offset, headerLen, length, end, contentStart };
}

function readAsn1Children(bytes: Uint8Array, parent: Asn1Node): Asn1Node[] {
  const children: Asn1Node[] = [];
  let cursor = parent.contentStart;
  while (cursor < parent.end) {
    const child = readAsn1Node(bytes, cursor);
    if (!child || child.end > parent.end) break;
    children.push(child);
    cursor = child.end;
  }
  return children;
}

function parseAsn1Time(bytes: Uint8Array, node: Asn1Node): number | null {
  const raw = new TextDecoder("ascii").decode(bytes.subarray(node.contentStart, node.end)).trim();
  // UTCTime: YYMMDDHHMMSSZ
  if (node.tag === 0x17) {
    const m = /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(raw);
    if (!m) return null;
    const yy = Number(m[1]);
    const year = yy >= 50 ? 1900 + yy : 2000 + yy;
    return Date.UTC(year, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  }
  // GeneralizedTime: YYYYMMDDHHMMSSZ
  if (node.tag === 0x18) {
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(raw);
    if (!m) return null;
    return Date.UTC(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4]),
      Number(m[5]),
      Number(m[6]),
    );
  }
  return null;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// OID 2.5.29.17 (subjectAltName) encoded in DER value bytes: 55 1d 11
const OID_SUBJECT_ALT_NAME = new Uint8Array([0x55, 0x1d, 0x11]);

/**
 * Minimal zero-dependency X.509 v3 DER leaf certificate parser for Cloudflare Workers.
 * Extracts SubjectPublicKeyInfo, validity window, and SAN dNSName entries.
 */
export function parseX509LeafCertDer(der: Uint8Array): CachedCertMaterial | null {
  const root = readAsn1Node(der, 0);
  if (root?.tag !== 0x30) return null;

  const certFields = readAsn1Children(der, root);
  const tbsCert = certFields[0];
  if (tbsCert?.tag !== 0x30) return null;

  const tbsFields = readAsn1Children(der, tbsCert);
  if (tbsFields.length < 6) return null;

  let idx = 0;
  // Optional [0] EXPLICIT version
  if (tbsFields[idx]?.tag === 0xa0) {
    idx += 1;
  }
  // serialNumber, signature, issuer, validity, subject, subjectPublicKeyInfo
  const validityNode = tbsFields[idx + 3];
  const spkiNode = tbsFields[idx + 5];
  if (validityNode?.tag !== 0x30 || spkiNode?.tag !== 0x30) {
    return null;
  }

  const validityChildren = readAsn1Children(der, validityNode);
  if (validityChildren.length < 2) return null;
  const notBeforeMs = validityChildren[0] ? parseAsn1Time(der, validityChildren[0]) : null;
  const notAfterMs = validityChildren[1] ? parseAsn1Time(der, validityChildren[1]) : null;
  if (notBeforeMs === null || notAfterMs === null) return null;

  const spkiDer = der.slice(spkiNode.start, spkiNode.end);
  const sanDnsNames: string[] = [];

  // Look for [3] EXPLICIT extensions
  for (let i = idx + 6; i < tbsFields.length; i++) {
    const field = tbsFields[i];
    if (field?.tag !== 0xa3) continue;
    const extSeq = readAsn1Children(der, field)[0];
    if (extSeq?.tag !== 0x30) continue;
    for (const ext of readAsn1Children(der, extSeq)) {
      if (ext.tag !== 0x30) continue;
      const extParts = readAsn1Children(der, ext);
      const oidNode = extParts[0];
      if (oidNode?.tag !== 0x06) continue;
      const oidBytes = der.subarray(oidNode.contentStart, oidNode.end);
      if (!bytesEqual(oidBytes, OID_SUBJECT_ALT_NAME)) continue;

      // extnValue is an OCTET STRING (may be preceded by optional critical BOOLEAN)
      const octetNode = extParts.find((p) => p.tag === 0x04);
      if (!octetNode) continue;
      const sanBytes = der.subarray(octetNode.contentStart, octetNode.end);
      const sanSeq = readAsn1Node(sanBytes, 0);
      if (sanSeq?.tag !== 0x30) continue;
      for (const generalName of readAsn1Children(sanBytes, sanSeq)) {
        // [2] IMPLICIT dNSName (IA5String) -> tag 0x82
        if (generalName.tag === 0x82) {
          const dns = new TextDecoder("ascii")
            .decode(sanBytes.subarray(generalName.contentStart, generalName.end))
            .trim()
            .toLowerCase();
          if (dns) sanDnsNames.push(dns);
        }
      }
    }
  }

  return {
    spkiDer,
    notBeforeMs,
    notAfterMs,
    sanDnsNames,
    cachedAtMs: Date.now(),
  };
}

export function extractFirstPemCertDer(pemText: string): Uint8Array | null {
  const match = /-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/.exec(pemText);
  if (!match?.[1]) return null;
  try {
    return base64ToBytes(match[1]);
  } catch {
    return null;
  }
}

async function importCertMaterial(mat: CachedCertMaterial): Promise<ParsedMemCert> {
  // Ensure we pass an ArrayBuffer-backed copy to WebCrypto
  const spkiBuf = new Uint8Array(mat.spkiDer).buffer;
  const rsaSha256Key = await crypto.subtle.importKey(
    "spki",
    spkiBuf,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  let rsaSha1Key: CryptoKey | null = null;
  try {
    rsaSha1Key = await crypto.subtle.importKey(
      "spki",
      spkiBuf,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-1" },
      false,
      ["verify"],
    );
  } catch {
    rsaSha1Key = null;
  }
  return {
    rsaSha256Key,
    rsaSha1Key,
    notBeforeMs: mat.notBeforeMs,
    notAfterMs: mat.notAfterMs,
    sanDnsNames: mat.sanDnsNames,
    cachedAtMs: mat.cachedAtMs,
  };
}

function storeIsolateCert(url: string, cert: ParsedMemCert): void {
  if (isolateCertCache.size >= MAX_MEM_CERT_ENTRIES) {
    const oldestKey = isolateCertCache.keys().next().value;
    if (oldestKey) isolateCertCache.delete(oldestKey);
  }
  isolateCertCache.set(url, cert);
}

async function loadAlexaSigningCert(env: ApiEnv, certUrl: string): Promise<ParsedMemCert | null> {
  const now = Date.now();
  const mem = isolateCertCache.get(certUrl);
  if (mem && now >= mem.notBeforeMs && now <= mem.notAfterMs) {
    return mem;
  }

  const kvKey = `alexa:cert:${await sha256Hex(certUrl)}`;
  const kvRaw = await env.SESSION_KV.get(kvKey);
  if (kvRaw) {
    try {
      const stored = JSON.parse(kvRaw) as {
        spkiB64: string;
        notBeforeMs: number;
        notAfterMs: number;
        sanDnsNames: string[];
      };
      if (now >= stored.notBeforeMs && now <= stored.notAfterMs) {
        const imported = await importCertMaterial({
          spkiDer: base64ToBytes(stored.spkiB64),
          notBeforeMs: stored.notBeforeMs,
          notAfterMs: stored.notAfterMs,
          sanDnsNames: stored.sanDnsNames,
          cachedAtMs: now,
        });
        storeIsolateCert(certUrl, imported);
        return imported;
      }
    } catch {
      // Fall through to network fetch
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(certUrl, {
      method: "GET",
      signal: controller.signal,
    });
    if (!res.ok) {
      console.warn("[alexa] cert fetch failed", { certUrl, status: res.status });
      return null;
    }
    const pem = await res.text();
    const der = extractFirstPemCertDer(pem);
    if (!der) {
      console.warn("[alexa] cert PEM extract failed", { certUrl, pemLen: pem.length });
      return null;
    }
    const parsed = parseX509LeafCertDer(der);
    if (!parsed) {
      console.warn("[alexa] cert DER parse failed", { certUrl, derLen: der.length });
      return null;
    }
    if (now < parsed.notBeforeMs || now > parsed.notAfterMs) {
      console.warn("[alexa] cert outside validity window", {
        certUrl,
        notBefore: new Date(parsed.notBeforeMs).toISOString(),
        notAfter: new Date(parsed.notAfterMs).toISOString(),
        now: new Date(now).toISOString(),
      });
      return null;
    }
    if (!parsed.sanDnsNames.includes("echo-api.amazon.com")) {
      console.warn("[alexa] cert SAN mismatch", { certUrl, sanDnsNames: parsed.sanDnsNames });
      return null;
    }

    const imported = await importCertMaterial(parsed);
    storeIsolateCert(certUrl, imported);

    await env.SESSION_KV.put(
      kvKey,
      JSON.stringify({
        spkiB64: bytesToBase64(parsed.spkiDer),
        notBeforeMs: parsed.notBeforeMs,
        notAfterMs: parsed.notAfterMs,
        sanDnsNames: parsed.sanDnsNames,
      }),
      { expirationTtl: CERT_CACHE_TTL_SECONDS },
    ).catch(() => undefined);

    return imported;
  } catch (err) {
    console.warn("[alexa] cert load error", {
      certUrl,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface AlexaVerificationResult {
  ok: boolean;
  reason?: string;
  mode: "verified-rsa" | "dev-bypass";
}

function isLocalDevRequest(request: Request, env: ApiEnv): boolean {
  try {
    const reqUrl = new URL(request.url);
    if (reqUrl.protocol !== "http:") return false;
    const reqHost = reqUrl.hostname.toLowerCase();
    if (reqHost === "127.0.0.1" || reqHost === "localhost") return true;
    const authUrl = new URL(env.BETTER_AUTH_URL);
    const authHost = authUrl.hostname.toLowerCase();
    return authUrl.protocol === "http:" && (authHost === "127.0.0.1" || authHost === "localhost");
  } catch {
    return false;
  }
}

export function isTimestampFresh(isoTimestamp: string | undefined): boolean {
  if (!isoTimestamp) return false;
  const parsed = Date.parse(isoTimestamp);
  if (!Number.isFinite(parsed)) return false;
  return Math.abs(Date.now() - parsed) <= TIMESTAMP_TOLERANCE_MS;
}

export async function verifyAlexaHttpRequest(opts: {
  request: Request;
  rawBody: Uint8Array;
  timestamp: string | undefined;
  applicationId: string | undefined;
  env: ApiEnv;
}): Promise<AlexaVerificationResult> {
  const { request, rawBody, timestamp, applicationId, env } = opts;

  if (env.ALEXA_SKILL_ID?.trim()) {
    if (!applicationId || applicationId !== env.ALEXA_SKILL_ID.trim()) {
      return { ok: false, reason: "Skill applicationId mismatch", mode: "verified-rsa" };
    }
  }

  if (!isTimestampFresh(timestamp)) {
    return {
      ok: false,
      reason: "Request timestamp is missing or outside 150s window",
      mode: "verified-rsa",
    };
  }

  // Local HTTP dev / E2E bypass only (NEVER active over HTTPS / api.trackerdo.com)
  const localDev = isLocalDevRequest(request, env);
  const sig256Header = request.headers.get("Signature-256");
  const sigLegacyHeader = request.headers.get("Signature");
  const certUrlHeader = request.headers.get("SignatureCertChainUrl");

  if (localDev && !sig256Header && !sigLegacyHeader && !certUrlHeader) {
    const webhookSecret = env.WEBHOOK_SECRET?.trim();
    const providedSecret = request.headers.get("X-TrackerDo-Webhook-Secret")?.trim();
    if (
      env.ALEXA_ALLOW_UNSIGNED_DEV === "true" ||
      (webhookSecret && providedSecret === webhookSecret) ||
      request.headers.get("X-TrackerDo-Alexa-Dev") === "1"
    ) {
      return { ok: true, mode: "dev-bypass" };
    }
  }

  const validCertUrl = validateSignatureCertChainUrl(certUrlHeader);
  if (!validCertUrl) {
    return { ok: false, reason: "Invalid or missing SignatureCertChainUrl", mode: "verified-rsa" };
  }

  const signatureB64 = sig256Header?.trim() || sigLegacyHeader?.trim();
  const useSha256 = Boolean(sig256Header?.trim());
  if (!signatureB64) {
    return { ok: false, reason: "Missing Signature-256 / Signature header", mode: "verified-rsa" };
  }

  let sigBytes: Uint8Array;
  try {
    sigBytes = base64ToBytes(signatureB64);
  } catch {
    return { ok: false, reason: "Malformed base64 signature header", mode: "verified-rsa" };
  }

  const cert = await loadAlexaSigningCert(env, validCertUrl.toString());
  if (!cert) {
    return {
      ok: false,
      reason: "Failed to load or validate Alexa signing certificate",
      mode: "verified-rsa",
    };
  }

  const now = Date.now();
  if (now < cert.notBeforeMs || now > cert.notAfterMs) {
    return {
      ok: false,
      reason: "Alexa signing certificate expired or not yet valid",
      mode: "verified-rsa",
    };
  }

  if (!cert.sanDnsNames.includes("echo-api.amazon.com")) {
    return {
      ok: false,
      reason: "Certificate SAN missing echo-api.amazon.com",
      mode: "verified-rsa",
    };
  }

  const key = useSha256 ? cert.rsaSha256Key : cert.rsaSha1Key;
  if (!key) {
    return { ok: false, reason: "Unsupported signature algorithm", mode: "verified-rsa" };
  }

  const verified = await crypto.subtle.verify(
    { name: "RSASSA-PKCS1-v1_5" },
    key,
    new Uint8Array(sigBytes).buffer,
    new Uint8Array(rawBody).buffer,
  );

  if (!verified) {
    return {
      ok: false,
      reason: "Alexa request signature verification failed",
      mode: "verified-rsa",
    };
  }

  return { ok: true, mode: "verified-rsa" };
}

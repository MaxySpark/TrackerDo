import type { ApiEnv } from "./env.js";

const ENCRYPTED_PREFIX = "enc:v1:";

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(input: string): Uint8Array {
  const padded =
    input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function deriveAesGcmKey(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`trackerdo:creds:v1:${secret}`),
  );
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export function getEncryptionSecret(
  env: Pick<ApiEnv, "CREDENTIALS_ENCRYPTION_KEY" | "BETTER_AUTH_SECRET">,
): string {
  const key = env.CREDENTIALS_ENCRYPTION_KEY?.trim() || env.BETTER_AUTH_SECRET?.trim() || "";
  if (!key) {
    throw new Error(
      "Missing encryption secret (CREDENTIALS_ENCRYPTION_KEY or BETTER_AUTH_SECRET).",
    );
  }
  return key;
}

export function isEncryptedCredential(value: string | null | undefined): boolean {
  return typeof value === "string" && value.startsWith(ENCRYPTED_PREFIX);
}

export async function encryptCredential(
  plaintext: string | null | undefined,
  secret: string,
): Promise<string | null> {
  if (!plaintext) return null;
  if (plaintext.startsWith(ENCRYPTED_PREFIX)) return plaintext;
  const key = await deriveAesGcmKey(secret);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const cipherBuf = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(plaintext),
  );
  return `${ENCRYPTED_PREFIX}${bytesToBase64Url(iv)}:${bytesToBase64Url(new Uint8Array(cipherBuf))}`;
}

export async function decryptCredential(
  stored: string | null | undefined,
  secret: string | null | undefined,
): Promise<string | null> {
  if (!stored) return null;
  if (!stored.startsWith(ENCRYPTED_PREFIX)) {
    // Backward-compatible passthrough for legacy plaintext credential rows
    return stored;
  }
  if (!secret?.trim()) {
    throw new Error("Encrypted credential cannot be decrypted without an encryption key.");
  }
  const rest = stored.slice(ENCRYPTED_PREFIX.length);
  const sep = rest.indexOf(":");
  if (sep <= 0) {
    throw new Error("Malformed encrypted credential payload.");
  }
  const iv = base64UrlToBytes(rest.slice(0, sep));
  const ciphertext = base64UrlToBytes(rest.slice(sep + 1));
  const key = await deriveAesGcmKey(secret.trim());
  const plainBuf = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    ciphertext as BufferSource,
  );
  return new TextDecoder().decode(plainBuf);
}

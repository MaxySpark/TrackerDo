import { API_BASE_URL } from "./auth-client.js";

export interface SignupChallengeResponse {
  token: string;
  salt: string;
  difficulty: number;
  issuedAt: number;
  expiresAt: number;
  minSubmitMs: number;
  turnstileSiteKey: string | null;
}

export interface SolvedSignupChallenge {
  token: string;
  nonce: string;
  issuedAt: number;
  expiresAt: number;
  minSubmitMs: number;
  turnstileSiteKey: string | null;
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

async function solveProofOfWork(salt: string, difficulty: number): Promise<string> {
  const encoder = new TextEncoder();
  const maxAttempts = Math.min(2_500_000, Math.max(200_000, 1 << (difficulty + 4)));

  for (let counter = 0; counter < maxAttempts; counter += 1) {
    const nonce = counter.toString(36);
    const digest = await crypto.subtle.digest("SHA-256", encoder.encode(`${salt}:${nonce}`));
    if (hasLeadingZeroBits(new Uint8Array(digest), difficulty)) {
      return nonce;
    }
    if ((counter & 511) === 511) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  throw new Error("Could not complete security verification. Please refresh and try again.");
}

export async function fetchAndSolveSignupChallenge(): Promise<SolvedSignupChallenge> {
  const res = await fetch(`${API_BASE_URL}/api/auth/signup-challenge`, {
    method: "GET",
    credentials: "include",
    headers: {
      Accept: "application/json",
    },
  });

  if (!res.ok) {
    let message = "Unable to initialize signup verification. Please try again.";
    try {
      const body = (await res.json()) as { message?: string };
      if (body?.message) message = body.message;
    } catch {
      // Ignore parse error
    }
    throw new Error(message);
  }

  const data = (await res.json()) as SignupChallengeResponse;
  const nonce = await solveProofOfWork(data.salt, data.difficulty);

  return {
    token: data.token,
    nonce,
    issuedAt: data.issuedAt,
    expiresAt: data.expiresAt,
    minSubmitMs: data.minSubmitMs,
    turnstileSiteKey: data.turnstileSiteKey ?? null,
  };
}

export async function waitForChallengeTiming(challenge: SolvedSignupChallenge): Promise<void> {
  const elapsed = Date.now() - challenge.issuedAt;
  const remaining = challenge.minSubmitMs - elapsed;
  if (remaining > 0) {
    await new Promise((resolve) => setTimeout(resolve, remaining + 60));
  }
}

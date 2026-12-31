import { createAuthClient } from "better-auth/react";

function resolveDefaultApiUrl(): string {
  if (typeof window !== "undefined") {
    const host = window.location.hostname;
    if (host === "localhost") {
      return "http://localhost:8787";
    }
    if (host === "127.0.0.1") {
      return "http://127.0.0.1:8787";
    }
    if (host === "trackerdo.com" || host.endsWith(".trackerdo.com")) {
      return "https://api.trackerdo.com";
    }
  }
  return "http://localhost:8787";
}

export const API_BASE_URL =
  (import.meta.env.VITE_API_URL as string | undefined) || resolveDefaultApiUrl();

export const authClient = createAuthClient({
  baseURL: API_BASE_URL,
  fetchOptions: {
    credentials: "include",
  },
});

export const {
  useSession,
  signIn,
  signUp,
  signOut,
  requestPasswordReset,
  resetPassword,
  sendVerificationEmail,
} = authClient;

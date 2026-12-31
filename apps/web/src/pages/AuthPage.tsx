import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ActionSpinner, BrandMark, MarbleButton, MarbleCard } from "@trackerdo/ui";
import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import {
  PasswordInput,
  PasswordInputControl,
  PasswordInputToggle,
} from "@ui-sdk/react/password-input";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { toast } from "@ui-sdk/react/toast";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  MailCheck,
  RotateCw,
  ShieldCheck,
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { markPendingOAuthAuth, trackEvent } from "../lib/analytics.js";
import { runApi } from "../lib/api-client.js";
import {
  requestPasswordReset,
  resetPassword,
  sendVerificationEmail,
  signIn,
  signUp,
} from "../lib/auth-client.js";
import { FontScaleControl } from "../lib/font-scale.js";
import {
  fetchAndSolveSignupChallenge,
  type SolvedSignupChallenge,
  waitForChallengeTiming,
} from "../lib/signup-challenge.js";
import { ThemeToggle } from "../lib/theme.js";
import { useWebMcpPageContext, useWebMcpTools } from "../lib/webmcp/index.js";

const INPUT_CLASS =
  "w-full h-10 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)] focus:ring-2 focus:ring-[var(--accent-brand)]/20";

type AuthView = "auth" | "forgot" | "reset" | "verify";
type VerifyStatus = "pending" | "verified" | "error";

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      action?: string;
      callback: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: () => void;
      theme?: "auto" | "light" | "dark";
    },
  ) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

function GoogleGlyph() {
  return (
    <svg className="h-[18px] w-[18px] shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.29v3.1A12 12 0 0 0 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.29 14.29A7.2 7.2 0 0 1 4.91 12c0-.79.14-1.56.38-2.29V6.61H1.29a12 12 0 0 0 0 10.78l4-3.1z"
      />
      <path
        fill="#EA4335"
        d="M12 4.76c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.61l4 3.1c.94-2.84 3.59-4.95 6.71-4.95z"
      />
    </svg>
  );
}

function mapOAuthErrorMessage(code: string | null, description: string | null): string | null {
  if (!code && !description) return null;
  if (description) return description;
  switch (code) {
    case "access_denied":
      return "Google sign-in was cancelled.";
    case "state_mismatch":
      return "Your sign-in session expired or the host changed. Please try signing in with Google again.";
    case "account_not_linked":
      return "This email is already registered with another sign-in method. Sign in with your password first.";
    case "unable_to_create_user":
      return "Could not create your TrackerDo account from Google. Please try again.";
    default:
      return "Could not complete Google sign-in. Please try again.";
  }
}

function readInitialAuthState(): {
  view: AuthView;
  resetToken: string | null;
  resetTokenError: string | null;
  verifyStatus: VerifyStatus;
  verifyError: string | null;
} {
  if (typeof window === "undefined") {
    return {
      view: "auth",
      resetToken: null,
      resetTokenError: null,
      verifyStatus: "pending",
      verifyError: null,
    };
  }
  const pathname = window.location.pathname;
  const params = new URLSearchParams(window.location.search);
  const token = params.get("token")?.trim() || null;
  const error = params.get("error")?.trim() || null;
  const verified = params.get("verified")?.trim() || null;

  if (pathname === "/verify-email") {
    if (error) {
      return {
        view: "verify",
        resetToken: null,
        resetTokenError: null,
        verifyStatus: "error",
        verifyError:
          error === "token_expired"
            ? "This verification link has expired. Request a new verification email below."
            : "This verification link is invalid or was already used. Request a fresh link below.",
      };
    }
    if (verified === "1") {
      return {
        view: "verify",
        resetToken: null,
        resetTokenError: null,
        verifyStatus: "verified",
        verifyError: null,
      };
    }
    return {
      view: "verify",
      resetToken: null,
      resetTokenError: null,
      verifyStatus: "pending",
      verifyError: null,
    };
  }

  if (pathname === "/reset-password" || token || error === "INVALID_TOKEN") {
    return {
      view: "reset",
      resetToken: token,
      resetTokenError:
        error === "INVALID_TOKEN"
          ? "This password reset link is invalid or has expired. Request a fresh link below."
          : !token
            ? "Your password reset link is missing a valid token. Request a fresh link below."
            : null,
      verifyStatus: "pending",
      verifyError: null,
    };
  }
  if (pathname === "/forgot-password") {
    return {
      view: "forgot",
      resetToken: null,
      resetTokenError: null,
      verifyStatus: "pending",
      verifyError: null,
    };
  }
  return {
    view: "auth",
    resetToken: null,
    resetTokenError: null,
    verifyStatus: "pending",
    verifyError: null,
  };
}

function replacePathSafely(nextPath: string) {
  if (typeof window === "undefined") return;
  if (window.location.pathname !== nextPath || window.location.search) {
    window.history.replaceState({}, "", nextPath);
  }
}

export function resolveSafeNextUrl(): string | null {
  if (typeof window === "undefined") return null;
  const raw = new URLSearchParams(window.location.search).get("next")?.trim();
  if (!raw) return null;
  if (raw.startsWith("/") && !raw.startsWith("//")) {
    return `${window.location.origin}${raw}`;
  }
  try {
    const parsed = new URL(raw);
    if (parsed.origin === window.location.origin) {
      return parsed.toString();
    }
    const allowedOAuthOrigins = new Set(["https://mcp.trackerdo.com", "https://api.trackerdo.com"]);
    const allowedAppOrigins = new Set(["https://app.trackerdo.com", "https://trackerdo.com"]);
    const currentHost = window.location.hostname;
    if (currentHost === "localhost" || currentHost === "127.0.0.1") {
      allowedOAuthOrigins.add("http://127.0.0.1:8787");
      allowedOAuthOrigins.add("http://localhost:8787");
      allowedAppOrigins.add("http://127.0.0.1:5173");
      allowedAppOrigins.add("http://localhost:5173");
    }
    if (allowedOAuthOrigins.has(parsed.origin) && parsed.pathname.startsWith("/oauth/")) {
      return parsed.toString();
    }
    if (allowedAppOrigins.has(parsed.origin)) {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

export function AuthPage({
  isSignedIn = false,
  onAuthenticated,
}: {
  isSignedIn?: boolean;
  onAuthenticated: () => Promise<void>;
}) {
  const navigate = useNavigate();
  const initial = readInitialAuthState();
  const [view, setView] = useState<AuthView>(initial.view);
  const [mode, setMode] = useState<string>("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [resetToken, setResetToken] = useState<string | null>(initial.resetToken);
  const [resetTokenError, setResetTokenError] = useState<string | null>(initial.resetTokenError);
  const [resetEmailSentTo, setResetEmailSentTo] = useState<string | null>(null);
  const [resetSucceeded, setResetSucceeded] = useState(false);
  const [verifyStatus, setVerifyStatus] = useState<VerifyStatus>(initial.verifyStatus);
  const [verifyError, setVerifyError] = useState<string | null>(initial.verifyError);
  const [pendingVerificationEmail, setPendingVerificationEmail] = useState<string>("");
  const [unverifiedSignInEmail, setUnverifiedSignInEmail] = useState<string | null>(null);
  const [resendingVerify, setResendingVerify] = useState(false);
  const [resendCooldownSec, setResendCooldownSec] = useState(0);
  const [honeypot, setHoneypot] = useState("");
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [resendingReset, setResendingReset] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);

  const challengeRef = useRef<SolvedSignupChallenge | null>(null);
  const challengePromiseRef = useRef<Promise<SolvedSignupChallenge> | null>(null);
  const turnstileContainerRef = useRef<HTMLDivElement | null>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);

  const authProvidersQuery = useQuery({
    queryKey: ["auth-providers"],
    queryFn: () => runApi((api) => api.system.authProviders()),
    staleTime: 60_000,
    retry: 1,
  });

  const turnstileSiteKey = authProvidersQuery.data?.turnstileSiteKey ?? null;

  const prefetchSignupChallenge = useCallback((force = false) => {
    if (!force && challengeRef.current && challengeRef.current.expiresAt - Date.now() > 60_000) {
      return Promise.resolve(challengeRef.current);
    }
    if (!force && challengePromiseRef.current) {
      return challengePromiseRef.current;
    }
    challengeRef.current = null;
    const promise = fetchAndSolveSignupChallenge()
      .then((solved) => {
        challengeRef.current = solved;
        challengePromiseRef.current = null;
        return solved;
      })
      .catch((err) => {
        challengePromiseRef.current = null;
        throw err;
      });
    challengePromiseRef.current = promise;
    return promise;
  }, []);

  useEffect(() => {
    if (view === "auth" && mode === "signup") {
      void prefetchSignupChallenge(false).catch(() => {
        // Retry automatically on submit
      });
    }
  }, [view, mode, prefetchSignupChallenge]);

  useEffect(() => {
    if (resendCooldownSec <= 0) return;
    const id = window.setInterval(() => {
      setResendCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [resendCooldownSec]);

  useEffect(() => {
    if (view !== "auth" || mode !== "signup" || !turnstileSiteKey) return;
    if (typeof window === "undefined") return;
    let cancelled = false;

    const mountWidget = () => {
      if (cancelled || !turnstileContainerRef.current || !window.turnstile) return;
      if (turnstileWidgetIdRef.current) {
        try {
          window.turnstile.remove(turnstileWidgetIdRef.current);
        } catch {
          // Ignore cleanup errors
        }
        turnstileWidgetIdRef.current = null;
      }
      turnstileWidgetIdRef.current = window.turnstile.render(turnstileContainerRef.current, {
        sitekey: turnstileSiteKey,
        action: "signup",
        theme: "auto",
        callback: (token: string) => {
          if (!cancelled) setTurnstileToken(token);
        },
        "expired-callback": () => {
          if (!cancelled) setTurnstileToken(null);
        },
        "error-callback": () => {
          if (!cancelled) setTurnstileToken(null);
        },
      });
    };

    if (window.turnstile) {
      mountWidget();
    } else {
      const scriptId = "trackerdo-turnstile-script";
      let script = document.getElementById(scriptId) as HTMLScriptElement | null;
      if (!script) {
        script = document.createElement("script");
        script.id = scriptId;
        script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        script.async = true;
        script.defer = true;
        document.head.appendChild(script);
      }
      script.addEventListener("load", mountWidget);
      return () => {
        cancelled = true;
        script?.removeEventListener("load", mountWidget);
      };
    }

    return () => {
      cancelled = true;
      if (turnstileWidgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(turnstileWidgetIdRef.current);
        } catch {
          // Ignore cleanup errors
        }
        turnstileWidgetIdRef.current = null;
      }
    };
  }, [view, mode, turnstileSiteKey]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const errorCode = params.get("error") ?? params.get("auth_error");
    if (errorCode === "INVALID_TOKEN" || window.location.pathname === "/verify-email") return;
    const errorDescription = params.get("error_description");
    const friendly = mapOAuthErrorMessage(errorCode, errorDescription);
    if (friendly) {
      setErrorMessage(friendly);
      params.delete("error");
      params.delete("error_description");
      params.delete("auth_error");
      const nextSearch = params.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
      window.history.replaceState({}, "", nextUrl);
    }
  }, []);

  const syncRoute = (to: "/" | "/forgot-password" | "/verify-email") => {
    void navigate({ to, replace: true });
    replacePathSafely(to);
  };

  const openSignIn = (prefillEmail?: string) => {
    setView("auth");
    setMode("signin");
    if (prefillEmail) setEmail(prefillEmail);
    setPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setResetToken(null);
    setResetTokenError(null);
    setResetEmailSentTo(null);
    setResetSucceeded(false);
    setVerifyError(null);
    setUnverifiedSignInEmail(null);
    setErrorMessage(null);
    syncRoute("/");
  };

  const openVerifyEmail = (targetEmail: string, status: VerifyStatus = "pending") => {
    setView("verify");
    setVerifyStatus(status);
    setVerifyError(null);
    setPendingVerificationEmail(targetEmail);
    if (targetEmail) setEmail(targetEmail);
    setErrorMessage(null);
    syncRoute("/verify-email");
  };

  const openForgotPassword = () => {
    setView("forgot");
    setResetEmailSentTo(null);
    setResetToken(null);
    setResetTokenError(null);
    setResetSucceeded(false);
    setErrorMessage(null);
    syncRoute("/forgot-password");
  };

  const handleGoogleSignIn = async () => {
    setErrorMessage(null);
    if (authProvidersQuery.data && !authProvidersQuery.data.google) {
      if (import.meta.env.DEV) {
        console.info(
          "[Auth] Google sign-in requires GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in apps/api/.dev.vars.",
        );
      }
      setErrorMessage(
        "Google sign-in is not available right now. Please continue with your email and password.",
      );
      return;
    }
    setGoogleLoading(true);
    try {
      const authMode = mode === "signup" ? "signup" : "signin";
      markPendingOAuthAuth("google", authMode);
      trackEvent("auth_oauth_started", { provider: "google", auth_mode: authMode });
      const origin = window.location.origin;
      const safeNext = resolveSafeNextUrl();
      const res = await signIn.social({
        provider: "google",
        callbackURL: safeNext ?? `${origin}/`,
        errorCallbackURL: `${origin}/?auth_error=google`,
      });
      if (res?.error) {
        const msg = res.error.message || "";
        if (/provider not found/i.test(msg)) {
          if (import.meta.env.DEV) {
            console.info(
              "[Auth] Google provider missing: set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in apps/api/.dev.vars.",
            );
          }
          setErrorMessage(
            "Google sign-in is not available right now. Please continue with your email and password.",
          );
        } else {
          setErrorMessage(msg || "Could not start Google sign-in.");
        }
        setGoogleLoading(false);
        return;
      }
      if (res?.data && "url" in res.data && typeof res.data.url === "string" && res.data.url) {
        window.location.assign(res.data.url);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not start Google sign-in.");
      setGoogleLoading(false);
    }
  };

  const handleResendVerification = async (targetEmailRaw: string) => {
    setErrorMessage(null);
    const trimmed = targetEmailRaw.trim();
    if (!trimmed) {
      setErrorMessage("Enter your email address to receive a new verification link.");
      return;
    }
    if (resendCooldownSec > 0) return;

    setResendingVerify(true);
    try {
      const res = await sendVerificationEmail({
        email: trimmed,
        callbackURL: `${window.location.origin}/verify-email?verified=1`,
      });
      if (res?.error) {
        setErrorMessage(res.error.message || "Could not send verification email.");
        return;
      }
      setPendingVerificationEmail(trimmed);
      setVerifyStatus("pending");
      setVerifyError(null);
      setUnverifiedSignInEmail(null);
      setResendCooldownSec(60);
      trackEvent("verification_email_resent", {});
      toast.success("Verification email sent", {
        description: `Check ${trimmed} for a link from info@trackerdo.com.`,
      });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not send verification email.");
    } finally {
      setResendingVerify(false);
    }
  };

  const handleSignIn = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setUnverifiedSignInEmail(null);
    setSubmitting(true);
    try {
      const trimmedEmail = email.trim();
      const res = await signIn.email({ email: trimmedEmail, password });
      if (res.error) {
        const errCode = (res.error as { code?: string }).code ?? "";
        const errMsg = res.error.message || "Invalid email or password.";
        if (
          errCode === "EMAIL_NOT_VERIFIED" ||
          res.error.status === 403 ||
          /email.*not.*verified|verify.*email/i.test(errMsg)
        ) {
          setUnverifiedSignInEmail(trimmedEmail);
          setErrorMessage(
            "Please verify your email address before signing in. Check your inbox or request a fresh link below.",
          );
          return;
        }
        setErrorMessage(errMsg);
        return;
      }
      trackEvent("login", { method: "email" });
      toast.success("Welcome back to TrackerDo");
      const safeNext = resolveSafeNextUrl();
      if (safeNext) {
        window.location.assign(safeNext);
        return;
      }
      replacePathSafely("/");
      await onAuthenticated();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not sign in.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignUp = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    const trimmedName = name.trim();
    const trimmedEmail = email.trim();
    if (password.length < 8) {
      setErrorMessage("Password must be at least 8 characters.");
      return;
    }
    if (turnstileSiteKey && !turnstileToken) {
      setErrorMessage("Please complete the human verification check below before continuing.");
      return;
    }

    setSubmitting(true);
    try {
      const solved = await prefetchSignupChallenge(false);
      await waitForChallengeTiming(solved);
      challengeRef.current = null;

      const headers: Record<string, string> = {
        "X-TrackerDo-Signup-Challenge": solved.token,
        "X-TrackerDo-Signup-Nonce": solved.nonce,
        "X-TrackerDo-Signup-HP": honeypot,
      };
      if (turnstileToken) {
        headers["X-TrackerDo-Turnstile-Token"] = turnstileToken;
      }

      const res = await signUp.email({
        name: trimmedName,
        email: trimmedEmail,
        password,
        callbackURL: `${window.location.origin}/verify-email?verified=1`,
        fetchOptions: { headers },
      });

      if (res.error) {
        setErrorMessage(res.error.message || "Could not create account.");
        if (turnstileWidgetIdRef.current && window.turnstile) {
          try {
            window.turnstile.reset(turnstileWidgetIdRef.current);
          } catch {
            // Ignore reset error
          }
          setTurnstileToken(null);
        }
        void prefetchSignupChallenge(true).catch(() => {});
        return;
      }

      trackEvent("sign_up", { method: "email" });
      const requiresVerification =
        Boolean(authProvidersQuery.data?.emailVerificationRequired) ||
        !(res.data && "token" in res.data && res.data.token);

      if (requiresVerification) {
        setPassword("");
        setResendCooldownSec(60);
        openVerifyEmail(trimmedEmail, "pending");
        toast.success("Check your inbox to verify your email", {
          description: `We sent a confirmation link to ${trimmedEmail} from info@trackerdo.com.`,
        });
        return;
      }

      toast.success("Account created — welcome to TrackerDo", {
        description: authProvidersQuery.data?.email
          ? "We sent a welcome email from info@trackerdo.com."
          : undefined,
      });
      const safeNext = resolveSafeNextUrl();
      if (safeNext) {
        window.location.assign(safeNext);
        return;
      }
      replacePathSafely("/");
      await onAuthenticated();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not create account.");
      void prefetchSignupChallenge(true).catch(() => {});
    } finally {
      setSubmitting(false);
    }
  };

  const submitForgotPassword = async (targetEmail: string, isResend = false) => {
    setErrorMessage(null);
    const trimmed = targetEmail.trim();
    if (!trimmed) {
      setErrorMessage("Enter your account email address.");
      return;
    }
    if (authProvidersQuery.data && !authProvidersQuery.data.email) {
      if (import.meta.env.DEV) {
        console.info(
          "[Auth] Password reset email requires the EMAIL send_email binding in apps/api/wrangler.jsonc.",
        );
      }
      setErrorMessage(
        "Password reset emails are temporarily unavailable. Please try again later or contact support.",
      );
      return;
    }
    if (isResend) {
      setResendingReset(true);
    } else {
      setSubmitting(true);
    }
    try {
      const redirectTo = `${window.location.origin}/reset-password`;
      const res = await requestPasswordReset({
        email: trimmed,
        redirectTo,
      });
      if (res?.error) {
        setErrorMessage(res.error.message || "Could not send password reset email.");
        return;
      }
      setResetEmailSentTo(trimmed);
      trackEvent("password_reset_requested", { is_resend: isResend });
      toast.success(isResend ? "Reset link re-sent" : "Password reset email sent", {
        description: `Check ${trimmed} for a link from info@trackerdo.com.`,
      });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not send password reset email.");
    } finally {
      setSubmitting(false);
      setResendingReset(false);
    }
  };

  const handleForgotSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await submitForgotPassword(email, false);
  };

  const handleResetPasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    if (!resetToken) {
      setResetTokenError("This password reset link is missing a valid token.");
      return;
    }
    if (newPassword.length < 8) {
      setErrorMessage("New password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMessage("Passwords do not match.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await resetPassword({
        newPassword,
        token: resetToken,
      });
      if (res?.error) {
        const msg = res.error.message || "Could not reset password.";
        if (/invalid|expired/i.test(msg)) {
          setResetTokenError(
            "This password reset link has expired or was already used. Request a fresh link below.",
          );
          setResetToken(null);
        } else {
          setErrorMessage(msg);
        }
        return;
      }
      setResetSucceeded(true);
      trackEvent("password_reset_completed", {});
      setResetToken(null);
      setNewPassword("");
      setConfirmPassword("");
      replacePathSafely("/");
      toast.success("Password updated", {
        description: "You can now sign in with your new password.",
      });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not reset password.");
    } finally {
      setSubmitting(false);
    }
  };

  const hasMinLength = newPassword.length >= 8;
  const passwordsMatch = newPassword.length > 0 && newPassword === confirmPassword;

  useWebMcpPageContext(
    view === "forgot"
      ? "/forgot-password"
      : view === "reset"
        ? "/reset-password"
        : view === "verify"
          ? "/verify-email"
          : "/",
    "Authentication",
    {
      view,
      mode,
      isSignedIn,
      pendingVerificationEmail: pendingVerificationEmail || null,
      providers: authProvidersQuery.data ?? null,
    },
  );

  useWebMcpTools("page-auth", [
    {
      name: "trackerdo_auth_get_state",
      title: "Get Auth Screen State",
      description:
        "Returns the current authentication view (auth/forgot/reset/verify), active tab (signin/signup), available OAuth/email providers, email verification requirement, and sign-in status. Never exposes passwords or reset tokens.",
      category: "auth",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: () => ({
        view,
        mode,
        isSignedIn,
        providers: authProvidersQuery.data ?? {
          google: false,
          github: false,
          email: false,
          emailVerificationRequired: true,
          turnstileSiteKey: null,
        },
        pendingVerificationEmail: pendingVerificationEmail || null,
        resetEmailSentTo,
        resetSucceeded,
      }),
    },
    {
      name: "trackerdo_auth_switch_view",
      title: "Switch Auth View",
      description:
        "Switches the authentication screen between sign-in, sign-up, and forgot-password.",
      category: "auth",
      annotations: { idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          target: {
            type: "string",
            enum: ["signin", "signup", "forgot"],
            description: "Target auth screen mode",
          },
          prefillEmail: {
            type: "string",
            description: "Optional email address to prefill",
          },
        },
        required: ["target"],
        additionalProperties: false,
      },
      execute: (args) => {
        const target = String(args.target);
        const prefill = typeof args.prefillEmail === "string" ? args.prefillEmail.trim() : "";
        if (target === "forgot") {
          if (prefill) setEmail(prefill);
          openForgotPassword();
        } else if (target === "signup") {
          setView("auth");
          setMode("signup");
          if (prefill) setEmail(prefill);
          setErrorMessage(null);
          syncRoute("/");
        } else {
          openSignIn(prefill || undefined);
        }
        return { ok: true, target };
      },
    },
    {
      name: "trackerdo_auth_request_password_reset",
      title: "Request Password Reset",
      description: "Sends a password reset email for the given TrackerDo account email address.",
      category: "auth",
      annotations: { consequentialHint: true },
      confirmMessage: (args) => `Send a password reset email to ${String(args.email ?? email)}?`,
      inputSchema: {
        type: "object",
        properties: {
          email: {
            type: "string",
            description: "Account email address to receive the reset link",
          },
        },
        required: ["email"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const targetEmail = String(args.email ?? "").trim();
        setEmail(targetEmail);
        if (view !== "forgot") openForgotPassword();
        await submitForgotPassword(targetEmail, false);
        return { ok: true, email: targetEmail };
      },
    },
  ]);

  return (
    <div className="min-h-dvh bg-[var(--surface-canvas)] text-[var(--text-body)] flex flex-col justify-between">
      <header className="border-b border-[var(--border-default)] bg-[var(--surface-sidebar)] px-4 sm:px-6 pt-[max(1rem,env(safe-area-inset-top))] pb-3.5">
        <div className="mx-auto max-w-6xl flex items-center justify-between gap-3">
          <BrandMark />
          <div className="flex items-center gap-3">
            {isSignedIn && (
              <MarbleButton
                type="button"
                variant="outline"
                size="sm"
                onClick={() => syncRoute("/")}
              >
                <span>Back to workspace</span>
                <ArrowRight
                  className="h-3.5 w-3.5 rtl:-scale-x-100"
                  strokeWidth={2}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
              </MarbleButton>
            )}
            <FontScaleControl />
            <ThemeToggle />
          </div>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-8 sm:px-6 sm:py-10">
        <div className="mx-auto w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
          <section className="order-2 lg:order-1 lg:col-span-6 space-y-5">
            <div className="inline-flex items-center gap-2 rounded-full border border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-1 text-xs font-semibold text-[var(--accent-brand-text)] shadow-[var(--shadow-border)]">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
              <span>Free for 14 days · No credit card required</span>
            </div>

            <h1 className="text-3xl sm:text-4xl lg:text-[44px] font-extrabold tracking-[-0.035em] text-[var(--text-primary)] leading-[1.1]">
              Log your workday in two minutes.
            </h1>

            <p className="text-base text-[var(--text-secondary)] leading-relaxed max-w-lg">
              Keep daily notes, link GitHub PRs, Jira tickets, and connected tools, track hours and
              leave, and draft standups from your real work.
            </p>

            <ul className="space-y-2.5 pt-1">
              {[
                "Rich daily editor with checklists, code blocks, and tomorrow notes",
                "1-click sync for GitHub, Jira, Google Tasks, and Slack updates",
                "Full access free for 14 days, then $10/month (or $96/year)",
              ].map((benefit) => (
                <li
                  key={benefit}
                  className="flex items-start gap-2.5 text-sm text-[var(--text-body)]"
                >
                  <Check
                    className="h-4 w-4 text-[var(--accent-blue)] mt-0.5 shrink-0"
                    strokeWidth={1.5}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                  <span>{benefit}</span>
                </li>
              ))}
            </ul>
          </section>

          <section className="order-1 lg:order-2 lg:col-span-6">
            <MarbleCard variant="white" padding="lg" className="max-w-md mx-auto">
              {view === "verify" ? (
                <div className="space-y-5">
                  <div>
                    <button
                      type="button"
                      onClick={() => openSignIn(pendingVerificationEmail || email)}
                      className="inline-flex items-center gap-1.5 rounded-[8px] ps-2 pe-2.5 py-1.5 -ms-2 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-colors cursor-pointer"
                    >
                      <ArrowLeft
                        className="h-3.5 w-3.5 rtl:-scale-x-100"
                        strokeWidth={2}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                      <span>Back to sign in</span>
                    </button>
                  </div>

                  {verifyStatus === "verified" ? (
                    <div className="space-y-4">
                      <div className="rounded-[10px] border border-transparent bg-[var(--surface-subtle)] p-4 shadow-[var(--shadow-border)] space-y-3">
                        <div className="flex h-10 w-10 items-center justify-center rounded-[8px] bg-emerald-500/14 text-emerald-700 dark:text-emerald-300">
                          <CheckCircle2
                            className="h-5 w-5"
                            strokeWidth={2}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                        </div>
                        <div className="space-y-1">
                          <h2 className="text-lg font-bold tracking-[-0.025em] text-[var(--text-primary)]">
                            Email verified
                          </h2>
                          <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                            Your email address is confirmed. Sign in below to open your TrackerDo
                            workspace.
                          </p>
                        </div>
                      </div>

                      <MarbleButton
                        type="button"
                        variant="primary"
                        size="lg"
                        onClick={() => openSignIn(pendingVerificationEmail || email)}
                        className="w-full"
                      >
                        <span>Continue to sign in</span>
                        <ArrowRight
                          className="h-4 w-4 rtl:-scale-x-100"
                          strokeWidth={2}
                          absoluteStrokeWidth
                          aria-hidden="true"
                        />
                      </MarbleButton>
                    </div>
                  ) : verifyStatus === "error" ? (
                    <div className="space-y-4">
                      <div className="rounded-[10px] border border-red-500/30 bg-red-500/8 p-4 space-y-3">
                        <div className="flex h-10 w-10 items-center justify-center rounded-[8px] bg-red-500/14 text-red-700 dark:text-red-300">
                          <AlertCircle
                            className="h-5 w-5"
                            strokeWidth={2}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                        </div>
                        <div className="space-y-1">
                          <h2 className="text-lg font-bold tracking-[-0.025em] text-[var(--text-primary)]">
                            Verification link expired
                          </h2>
                          <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                            {verifyError ??
                              "This verification link is invalid or has expired. Enter your email below to receive a fresh link."}
                          </p>
                        </div>
                      </div>

                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleResendVerification(email);
                        }}
                        className="space-y-3.5"
                      >
                        <Field name="verify-resend-email" className="space-y-1.5">
                          <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                            Account email
                          </FieldLabel>
                          <Input
                            type="email"
                            required
                            autoComplete="email"
                            placeholder="you@company.com"
                            value={email}
                            onValueChange={setEmail}
                            className={INPUT_CLASS}
                          />
                        </Field>

                        {errorMessage && (
                          <div
                            role="alert"
                            className="rounded-[8px] border border-red-500/35 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300"
                          >
                            {errorMessage}
                          </div>
                        )}

                        <MarbleButton
                          type="submit"
                          variant="primary"
                          size="lg"
                          disabled={resendingVerify || resendCooldownSec > 0}
                          className="w-full"
                        >
                          <RotateCw
                            className={`h-4 w-4 ${resendingVerify ? "animate-spin" : ""}`}
                            strokeWidth={2}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                          <span>
                            {resendingVerify
                              ? "Sending verification link…"
                              : resendCooldownSec > 0
                                ? `Resend available in ${resendCooldownSec}s`
                                : "Send new verification link"}
                          </span>
                        </MarbleButton>
                      </form>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <div className="rounded-[10px] border border-transparent bg-[var(--surface-subtle)] p-4 shadow-[var(--shadow-border)] space-y-3">
                        <div className="flex h-10 w-10 items-center justify-center rounded-[8px] bg-[var(--accent-brand-soft)] text-[var(--accent-brand)]">
                          <MailCheck
                            className="h-5 w-5"
                            strokeWidth={2}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                        </div>
                        <div className="space-y-1">
                          <h2 className="text-lg font-bold tracking-[-0.025em] text-[var(--text-primary)]">
                            Verify your email
                          </h2>
                          <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                            We sent a verification link to{" "}
                            <span className="font-semibold text-[var(--text-primary)]">
                              {pendingVerificationEmail || email || "your email address"}
                            </span>{" "}
                            from{" "}
                            <span className="font-mono text-xs text-[var(--text-primary)]">
                              info@trackerdo.com
                            </span>
                            .
                          </p>
                        </div>
                        <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                          Click the link in that email to activate your workspace. Links remain
                          valid for 24 hours. Check your spam folder if it doesn&rsquo;t arrive
                          within a minute.
                        </p>
                      </div>

                      {!pendingVerificationEmail && (
                        <Field name="verify-pending-email" className="space-y-1.5">
                          <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                            Email address
                          </FieldLabel>
                          <Input
                            type="email"
                            autoComplete="email"
                            placeholder="you@company.com"
                            value={email}
                            onValueChange={setEmail}
                            className={INPUT_CLASS}
                          />
                        </Field>
                      )}

                      {errorMessage && (
                        <div
                          role="alert"
                          className="rounded-[8px] border border-red-500/35 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300"
                        >
                          {errorMessage}
                        </div>
                      )}

                      <div className="flex flex-col gap-2.5">
                        <MarbleButton
                          type="button"
                          variant="outline"
                          size="lg"
                          disabled={resendingVerify || resendCooldownSec > 0}
                          onClick={() =>
                            void handleResendVerification(pendingVerificationEmail || email)
                          }
                          className="w-full"
                        >
                          <RotateCw
                            className={`h-4 w-4 ${resendingVerify ? "animate-spin" : ""}`}
                            strokeWidth={2}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                          <span>
                            {resendingVerify
                              ? "Sending verification link…"
                              : resendCooldownSec > 0
                                ? `Resend verification email (${resendCooldownSec}s)`
                                : "Resend verification email"}
                          </span>
                        </MarbleButton>

                        <MarbleButton
                          type="button"
                          variant="ghost"
                          size="md"
                          onClick={() => openSignIn(pendingVerificationEmail || email)}
                          className="w-full"
                        >
                          Return to sign in
                        </MarbleButton>
                      </div>
                    </div>
                  )}
                </div>
              ) : view === "forgot" ? (
                <div className="space-y-5">
                  <div>
                    <button
                      type="button"
                      onClick={() => openSignIn()}
                      className="inline-flex items-center gap-1.5 rounded-[8px] ps-2 pe-2.5 py-1.5 -ms-2 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-colors cursor-pointer"
                    >
                      <ArrowLeft
                        className="h-3.5 w-3.5 rtl:-scale-x-100"
                        strokeWidth={2}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                      <span>Back to sign in</span>
                    </button>
                  </div>

                  {resetEmailSentTo ? (
                    <div className="space-y-4">
                      <div className="rounded-[10px] border border-transparent bg-[var(--surface-subtle)] p-4 shadow-[var(--shadow-border)] space-y-3">
                        <div className="flex h-10 w-10 items-center justify-center rounded-[8px] bg-[var(--accent-brand-soft)] text-[var(--accent-brand)]">
                          <MailCheck
                            className="h-5 w-5"
                            strokeWidth={2}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                        </div>
                        <div className="space-y-1">
                          <h2 className="text-lg font-bold tracking-[-0.025em] text-[var(--text-primary)]">
                            Check your inbox
                          </h2>
                          <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                            If an account exists for{" "}
                            <span className="font-semibold text-[var(--text-primary)]">
                              {resetEmailSentTo}
                            </span>
                            , we&rsquo;ve sent a password reset link from{" "}
                            <span className="font-mono text-xs text-[var(--text-primary)]">
                              info@trackerdo.com
                            </span>
                            .
                          </p>
                        </div>
                        <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                          The link expires in 60 minutes. Check your spam folder if it doesn&rsquo;t
                          arrive within a minute.
                        </p>
                      </div>

                      {errorMessage && (
                        <div
                          role="alert"
                          className="rounded-[8px] border border-red-500/35 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300"
                        >
                          {errorMessage}
                        </div>
                      )}

                      <div className="flex flex-col gap-2.5">
                        <MarbleButton
                          type="button"
                          variant="outline"
                          size="lg"
                          disabled={resendingReset}
                          onClick={() => void submitForgotPassword(resetEmailSentTo, true)}
                          className="w-full"
                        >
                          <RotateCw
                            className={`h-4 w-4 ${resendingReset ? "animate-spin" : ""}`}
                            strokeWidth={2}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                          <span>
                            {resendingReset ? "Sending another link…" : "Resend reset link"}
                          </span>
                        </MarbleButton>

                        <MarbleButton
                          type="button"
                          variant="ghost"
                          size="md"
                          onClick={() => openSignIn(resetEmailSentTo)}
                          className="w-full"
                        >
                          Return to sign in
                        </MarbleButton>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-5">
                      <div className="space-y-1.5">
                        <div className="flex h-10 w-10 items-center justify-center rounded-[10px] bg-[var(--accent-brand-soft)] text-[var(--accent-brand)] mb-3">
                          <KeyRound
                            className="h-5 w-5"
                            strokeWidth={2}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                        </div>
                        <h2 className="text-xl font-bold tracking-[-0.025em] text-[var(--text-primary)]">
                          Reset your password
                        </h2>
                        <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                          Enter the email address for your TrackerDo account and we&rsquo;ll email
                          you a secure reset link.
                        </p>
                      </div>

                      <form onSubmit={handleForgotSubmit} className="space-y-4">
                        <Field name="forgot-email" className="space-y-1.5">
                          <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                            Email address
                          </FieldLabel>
                          <Input
                            type="email"
                            required
                            autoComplete="email"
                            placeholder="you@company.com"
                            value={email}
                            onValueChange={setEmail}
                            className={INPUT_CLASS}
                          />
                          <FieldError className="text-xs text-red-600 dark:text-red-400" />
                        </Field>

                        {errorMessage && (
                          <div
                            role="alert"
                            className="rounded-[8px] border border-red-500/35 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300"
                          >
                            {errorMessage}
                          </div>
                        )}

                        <MarbleButton
                          type="submit"
                          variant="primary"
                          size="lg"
                          loading={submitting}
                          className="w-full"
                        >
                          <span>{submitting ? "Sending reset link…" : "Send reset link"}</span>
                          <ArrowRight
                            className="h-4 w-4 rtl:-scale-x-100"
                            strokeWidth={2}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                        </MarbleButton>
                      </form>
                    </div>
                  )}
                </div>
              ) : view === "reset" ? (
                <div className="space-y-5">
                  {resetSucceeded ? (
                    <div className="space-y-4">
                      <div className="rounded-[10px] border border-transparent bg-[var(--surface-subtle)] p-4 shadow-[var(--shadow-border)] space-y-3">
                        <div className="flex h-10 w-10 items-center justify-center rounded-[8px] bg-emerald-500/14 text-emerald-700 dark:text-emerald-300">
                          <CheckCircle2
                            className="h-5 w-5"
                            strokeWidth={2}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                        </div>
                        <div className="space-y-1">
                          <h2 className="text-lg font-bold tracking-[-0.025em] text-[var(--text-primary)]">
                            Your password has been reset
                          </h2>
                          <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                            Your TrackerDo credentials are updated. Sign in with your new password
                            to continue to your workspace.
                          </p>
                        </div>
                      </div>

                      <MarbleButton
                        type="button"
                        variant="primary"
                        size="lg"
                        onClick={() => openSignIn()}
                        className="w-full"
                      >
                        <span>Continue to sign in</span>
                        <ArrowRight
                          className="h-4 w-4 rtl:-scale-x-100"
                          strokeWidth={2}
                          absoluteStrokeWidth
                          aria-hidden="true"
                        />
                      </MarbleButton>
                    </div>
                  ) : resetTokenError || !resetToken ? (
                    <div className="space-y-4">
                      <div className="rounded-[10px] border border-red-500/30 bg-red-500/8 p-4 space-y-3">
                        <div className="flex h-10 w-10 items-center justify-center rounded-[8px] bg-red-500/14 text-red-700 dark:text-red-300">
                          <AlertCircle
                            className="h-5 w-5"
                            strokeWidth={2}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                        </div>
                        <div className="space-y-1">
                          <h2 className="text-lg font-bold tracking-[-0.025em] text-[var(--text-primary)]">
                            Invalid or expired reset link
                          </h2>
                          <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                            {resetTokenError ??
                              "This password reset link is invalid or has expired. Request a new one to continue."}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-col gap-2.5">
                        <MarbleButton
                          type="button"
                          variant="primary"
                          size="lg"
                          onClick={openForgotPassword}
                          className="w-full"
                        >
                          Request a new reset link
                        </MarbleButton>
                        <MarbleButton
                          type="button"
                          variant="ghost"
                          size="md"
                          onClick={() => openSignIn()}
                          className="w-full"
                        >
                          Back to sign in
                        </MarbleButton>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-5">
                      <div>
                        <button
                          type="button"
                          onClick={() => openSignIn()}
                          className="inline-flex items-center gap-1.5 rounded-[8px] ps-2 pe-2.5 py-1.5 -ms-2 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-colors cursor-pointer"
                        >
                          <ArrowLeft
                            className="h-3.5 w-3.5 rtl:-scale-x-100"
                            strokeWidth={2}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                          <span>Back to sign in</span>
                        </button>
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex h-10 w-10 items-center justify-center rounded-[10px] bg-[var(--accent-brand-soft)] text-[var(--accent-brand)] mb-3">
                          <KeyRound
                            className="h-5 w-5"
                            strokeWidth={2}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                        </div>
                        <h2 className="text-xl font-bold tracking-[-0.025em] text-[var(--text-primary)]">
                          Choose a new password
                        </h2>
                        <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                          Pick a strong password with at least 8 characters for your TrackerDo
                          account.
                        </p>
                      </div>

                      <form onSubmit={handleResetPasswordSubmit} className="space-y-4">
                        <Field name="reset-new-password" className="space-y-1.5">
                          <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                            New password
                          </FieldLabel>
                          <PasswordInput
                            value={newPassword}
                            onValueChange={setNewPassword}
                            autoComplete="new-password"
                            required
                            className="relative flex items-center"
                          >
                            <PasswordInputControl
                              placeholder="At least 8 characters"
                              className={`${INPUT_CLASS} pr-11`}
                            />
                            <PasswordInputToggle
                              aria-label="Toggle new password visibility"
                              className="absolute right-1.5 inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                            >
                              {(state) =>
                                state.visible ? (
                                  <EyeOff
                                    className="h-4 w-4"
                                    strokeWidth={1.5}
                                    absoluteStrokeWidth
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <Eye
                                    className="h-4 w-4"
                                    strokeWidth={1.5}
                                    absoluteStrokeWidth
                                    aria-hidden="true"
                                  />
                                )
                              }
                            </PasswordInputToggle>
                          </PasswordInput>
                        </Field>

                        <Field name="reset-confirm-password" className="space-y-1.5">
                          <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                            Confirm new password
                          </FieldLabel>
                          <PasswordInput
                            value={confirmPassword}
                            onValueChange={setConfirmPassword}
                            autoComplete="new-password"
                            required
                            className="relative flex items-center"
                          >
                            <PasswordInputControl
                              placeholder="Re-enter your new password"
                              className={`${INPUT_CLASS} pr-11`}
                            />
                            <PasswordInputToggle
                              aria-label="Toggle confirm password visibility"
                              className="absolute right-1.5 inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                            >
                              {(state) =>
                                state.visible ? (
                                  <EyeOff
                                    className="h-4 w-4"
                                    strokeWidth={1.5}
                                    absoluteStrokeWidth
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <Eye
                                    className="h-4 w-4"
                                    strokeWidth={1.5}
                                    absoluteStrokeWidth
                                    aria-hidden="true"
                                  />
                                )
                              }
                            </PasswordInputToggle>
                          </PasswordInput>
                        </Field>

                        <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3 py-2.5 space-y-1.5 text-xs">
                          <div
                            className={`flex items-center gap-2 ${
                              hasMinLength
                                ? "text-emerald-700 dark:text-emerald-300 font-medium"
                                : "text-[var(--text-muted)]"
                            }`}
                          >
                            <Check
                              className="h-3.5 w-3.5 shrink-0"
                              strokeWidth={hasMinLength ? 2 : 1.5}
                              absoluteStrokeWidth
                              aria-hidden="true"
                            />
                            <span>At least 8 characters</span>
                          </div>
                          <div
                            className={`flex items-center gap-2 ${
                              passwordsMatch
                                ? "text-emerald-700 dark:text-emerald-300 font-medium"
                                : "text-[var(--text-muted)]"
                            }`}
                          >
                            <Check
                              className="h-3.5 w-3.5 shrink-0"
                              strokeWidth={passwordsMatch ? 2 : 1.5}
                              absoluteStrokeWidth
                              aria-hidden="true"
                            />
                            <span>Passwords match</span>
                          </div>
                        </div>

                        {errorMessage && (
                          <div
                            role="alert"
                            className="rounded-[8px] border border-red-500/35 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300"
                          >
                            {errorMessage}
                          </div>
                        )}

                        <MarbleButton
                          type="submit"
                          variant="primary"
                          size="lg"
                          loading={submitting}
                          className="w-full"
                        >
                          {submitting ? "Updating password…" : "Update password"}
                        </MarbleButton>
                      </form>
                    </div>
                  )}
                </div>
              ) : (
                <Tabs
                  value={mode}
                  onValueChange={(next) => {
                    if (next) {
                      setMode(next);
                      setErrorMessage(null);
                    }
                  }}
                >
                  {/* Concentric: 6px inner + 4px padding = 10px */}
                  <TabsList
                    aria-label="Authentication mode"
                    className="grid grid-cols-2 rounded-[10px] bg-[var(--surface-muted)] p-1 mb-5"
                  >
                    <TabsTab
                      value="signin"
                      className="rounded-[6px] border border-transparent py-2 text-xs font-semibold text-[var(--text-secondary)] transition-colors data-selected:bg-[var(--surface-card)] data-selected:text-[var(--text-primary)] data-selected:shadow-[var(--shadow-border)] cursor-pointer"
                    >
                      Sign In
                    </TabsTab>
                    <TabsTab
                      value="signup"
                      className="rounded-[6px] border border-transparent py-2 text-xs font-semibold text-[var(--text-secondary)] transition-colors data-selected:bg-[var(--surface-card)] data-selected:text-[var(--text-primary)] data-selected:shadow-[var(--shadow-border)] cursor-pointer"
                    >
                      Create Account
                    </TabsTab>
                  </TabsList>

                  <div className="mb-5 space-y-4">
                    <button
                      type="button"
                      onClick={() => void handleGoogleSignIn()}
                      disabled={submitting || googleLoading}
                      aria-busy={googleLoading || undefined}
                      className="w-full h-10 inline-flex items-center justify-center gap-2.5 rounded-[8px] border border-transparent bg-[var(--surface-card)] ps-3.5 pe-4 text-sm font-semibold text-[var(--text-primary)] shadow-[var(--shadow-border)] hover:bg-[var(--surface-hover)] hover:shadow-[var(--shadow-border-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-[background-color,box-shadow] duration-150 ease-out disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
                    >
                      {googleLoading ? <ActionSpinner size="md" /> : <GoogleGlyph />}
                      <span>
                        {googleLoading
                          ? "Redirecting to Google…"
                          : mode === "signup"
                            ? "Sign up with Google"
                            : "Continue with Google"}
                      </span>
                    </button>

                    <div className="relative flex items-center">
                      <div className="flex-1 border-t border-[var(--border-default)]" />
                      <span className="px-3 font-mono text-[11px] font-medium uppercase tracking-[0.1em] text-[var(--text-muted)] whitespace-nowrap shrink-0">
                        or continue with email
                      </span>
                      <div className="flex-1 border-t border-[var(--border-default)]" />
                    </div>
                  </div>

                  <TabsPanel value="signin">
                    <form onSubmit={handleSignIn} className="space-y-4">
                      <Field name="signin-email" className="space-y-1.5">
                        <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                          Email address
                        </FieldLabel>
                        <Input
                          type="email"
                          required
                          autoComplete="email"
                          placeholder="you@company.com"
                          value={email}
                          onValueChange={setEmail}
                          className={INPUT_CLASS}
                        />
                        <FieldError className="text-xs text-red-600 dark:text-red-400" />
                      </Field>

                      <Field name="signin-password" className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                            Password
                          </FieldLabel>
                          <button
                            type="button"
                            onClick={openForgotPassword}
                            className="rounded-[4px] px-1 py-0.5 -me-1 text-xs font-medium text-[var(--accent-brand-text)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] cursor-pointer"
                          >
                            Forgot password?
                          </button>
                        </div>
                        <PasswordInput
                          value={password}
                          onValueChange={setPassword}
                          required
                          className="relative flex items-center"
                        >
                          <PasswordInputControl
                            placeholder="Enter your password"
                            className={`${INPUT_CLASS} pr-11`}
                          />
                          <PasswordInputToggle
                            aria-label="Toggle sign in password visibility"
                            className="absolute right-1.5 inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                          >
                            {(state) =>
                              state.visible ? (
                                <EyeOff
                                  className="h-4 w-4"
                                  strokeWidth={1.5}
                                  absoluteStrokeWidth
                                  aria-hidden="true"
                                />
                              ) : (
                                <Eye
                                  className="h-4 w-4"
                                  strokeWidth={1.5}
                                  absoluteStrokeWidth
                                  aria-hidden="true"
                                />
                              )
                            }
                          </PasswordInputToggle>
                        </PasswordInput>
                      </Field>

                      {errorMessage && (
                        <div
                          role="alert"
                          className="rounded-[8px] border border-red-500/35 bg-red-500/10 px-3 py-2.5 text-xs text-red-700 dark:text-red-300 space-y-2"
                        >
                          <p>{errorMessage}</p>
                          {unverifiedSignInEmail && (
                            <button
                              type="button"
                              disabled={resendingVerify || resendCooldownSec > 0}
                              onClick={() => void handleResendVerification(unverifiedSignInEmail)}
                              className="inline-flex items-center gap-1.5 font-semibold text-[var(--accent-brand-text)] underline underline-offset-2 hover:opacity-80 disabled:opacity-50 cursor-pointer"
                            >
                              <RotateCw
                                className={`h-3.5 w-3.5 ${resendingVerify ? "animate-spin" : ""}`}
                                strokeWidth={2}
                                absoluteStrokeWidth
                                aria-hidden="true"
                              />
                              <span>
                                {resendingVerify
                                  ? "Sending verification email…"
                                  : resendCooldownSec > 0
                                    ? `Resend available in ${resendCooldownSec}s`
                                    : "Resend verification email"}
                              </span>
                            </button>
                          )}
                        </div>
                      )}

                      <MarbleButton
                        type="submit"
                        variant="primary"
                        size="lg"
                        loading={submitting}
                        className="w-full"
                      >
                        {submitting ? "Signing in…" : "Sign in to TrackerDo"}
                      </MarbleButton>
                    </form>
                  </TabsPanel>

                  <TabsPanel value="signup">
                    <form onSubmit={handleSignUp} className="space-y-4 relative">
                      {/* Honeypot trap for automated form-filling bots */}
                      <div
                        aria-hidden="true"
                        style={{
                          position: "absolute",
                          left: "-10000px",
                          top: "auto",
                          width: "1px",
                          height: "1px",
                          overflow: "hidden",
                          opacity: 0,
                          pointerEvents: "none",
                        }}
                      >
                        <label htmlFor="signup-company-website">Website</label>
                        <input
                          id="signup-company-website"
                          name="website"
                          type="text"
                          tabIndex={-1}
                          autoComplete="off"
                          value={honeypot}
                          onChange={(e) => setHoneypot(e.target.value)}
                        />
                      </div>

                      <Field name="signup-name" className="space-y-1.5">
                        <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                          Full name
                        </FieldLabel>
                        <Input
                          type="text"
                          required
                          autoComplete="name"
                          placeholder="Alex Rivera"
                          value={name}
                          onValueChange={setName}
                          className={INPUT_CLASS}
                        />
                      </Field>

                      <Field name="signup-email" className="space-y-1.5">
                        <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                          Email
                        </FieldLabel>
                        <Input
                          type="email"
                          required
                          autoComplete="email"
                          placeholder="you@example.com"
                          value={email}
                          onValueChange={setEmail}
                          className={INPUT_CLASS}
                        />
                      </Field>

                      <Field name="signup-password" className="space-y-1.5">
                        <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                          Create password
                        </FieldLabel>
                        <PasswordInput
                          value={password}
                          onValueChange={setPassword}
                          autoComplete="new-password"
                          required
                          className="relative flex items-center"
                        >
                          <PasswordInputControl
                            placeholder="At least 8 characters"
                            className={`${INPUT_CLASS} pr-11`}
                          />
                          <PasswordInputToggle
                            aria-label="Toggle create password visibility"
                            className="absolute right-1.5 inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                          >
                            {(state) =>
                              state.visible ? (
                                <EyeOff
                                  className="h-4 w-4"
                                  strokeWidth={1.5}
                                  absoluteStrokeWidth
                                  aria-hidden="true"
                                />
                              ) : (
                                <Eye
                                  className="h-4 w-4"
                                  strokeWidth={1.5}
                                  absoluteStrokeWidth
                                  aria-hidden="true"
                                />
                              )
                            }
                          </PasswordInputToggle>
                        </PasswordInput>
                        <FieldDescription className="text-[11px] text-[var(--text-muted)]">
                          {authProvidersQuery.data?.emailVerificationRequired === false
                            ? "Use at least 8 characters. We’ll send a welcome email to get you started."
                            : "Use at least 8 characters. We’ll send a verification link to confirm your email."}
                        </FieldDescription>
                      </Field>

                      {turnstileSiteKey && (
                        <div ref={turnstileContainerRef} className="min-h-[65px]" />
                      )}

                      {errorMessage && (
                        <div
                          role="alert"
                          className="rounded-[8px] border border-red-500/35 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300"
                        >
                          {errorMessage}
                        </div>
                      )}

                      <MarbleButton
                        type="submit"
                        variant="primary"
                        size="lg"
                        loading={submitting}
                        className="w-full"
                      >
                        {submitting ? "Creating account…" : "Start 14-day free trial"}
                      </MarbleButton>
                      <div className="space-y-1.5 text-center">
                        <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                          Free for 14 days, then $10/month (or $96/year). No credit card needed
                          today.
                        </p>
                        <p className="inline-flex items-center justify-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                          <ShieldCheck
                            className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0"
                            strokeWidth={1.75}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                          <span>Bot-protected signup with email verification</span>
                        </p>
                      </div>
                    </form>
                  </TabsPanel>
                </Tabs>
              )}
            </MarbleCard>
          </section>
        </div>
      </main>

      <footer className="border-t border-[var(--border-default)] px-4 sm:px-6 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto max-w-6xl flex flex-wrap items-center justify-center gap-2.5">
          <a
            href="https://github.com/MaxySpark/TrackerDo"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-3 py-1 text-xs text-[var(--text-secondary)] hover:border-[var(--border-strong)] transition-colors"
          >
            <span>
              <strong className="text-[var(--text-primary)] font-semibold">TrackerDo</strong> · Open
              Source (AGPL-3.0)
            </span>
          </a>
        </div>
      </footer>
    </div>
  );
}

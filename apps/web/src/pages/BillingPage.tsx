import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import type { BillingPlanOption } from "@trackerdo/api-contract";
import { ActionSpinner, MarbleButton } from "@trackerdo/ui";
import { toast } from "@ui-sdk/react/toast";
import {
  Check,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useEffect, useRef } from "react";
import { runApi } from "../lib/api-client.js";
import { useTheme } from "../lib/theme.js";
import { useWebMcpTools } from "../lib/webmcp/index.js";

const INCLUDED_FEATURES = [
  "Unlimited daily worklogs, rich Slack-style editor, and tomorrow carry-over notes",
  "Multiple Project Boards with isolated GitHub repos, Jira boards, and standups",
  "1-click sync for GitHub PRs, Jira Cloud, Google Tasks, and Custom MCP",
  "Interactive Slack App (/trackerdo commands, approvals, and channel auto-post)",
  "Devin AI and T3 Code live runs, playbooks, and verification screenshots",
  "AI Brain search across past logs, tasks, and live connected MCP tools",
  "Remote MCP server (mcp.trackerdo.com/mcp) for Claude Code, Cursor, and ChatGPT",
  "Spotify Focus sprints, Mochi desktop buddy, Amazon Alexa, and CSV/Excel exports",
] as const;

function formatPriceUsd(cents: number): string {
  const dollars = cents / 100;
  return Number.isInteger(dollars) ? `$${dollars}` : `$${dollars.toFixed(2)}`;
}

function formatDate(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(d);
}

export function BillingPage() {
  const queryClient = useQueryClient();
  const { resolvedTheme } = useTheme();
  const location = useRouterState({ select: (s) => s.location });
  const isSuccessRoute = location.pathname === "/billing/success";
  const searchParams = new URLSearchParams(location.searchStr ?? "");
  const checkoutIdParam = searchParams.get("checkout_id")?.trim() || undefined;
  const syncedCheckoutRef = useRef<string | null>(null);

  const statusQuery = useQuery({
    queryKey: ["billing", "status"],
    queryFn: () => runApi((client) => client.billing.status()),
  });

  const syncMutation = useMutation({
    mutationFn: (checkoutId?: string) =>
      runApi((client) =>
        client.billing.sync({
          payload: checkoutId ? { checkoutId } : {},
        }),
      ),
    onSuccess: (next) => {
      queryClient.setQueryData(["billing", "status"], next);
      if (isSuccessRoute && next.plan === "pro") {
        toast.success("TrackerDo Pro is now active on your account.");
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not refresh billing status.");
    },
  });

  useEffect(() => {
    if (!isSuccessRoute) return;
    const key = checkoutIdParam ?? "__success__";
    if (syncedCheckoutRef.current === key) return;
    syncedCheckoutRef.current = key;
    syncMutation.mutate(checkoutIdParam);
  }, [isSuccessRoute, checkoutIdParam, syncMutation.mutate]);

  const checkoutMutation = useMutation({
    mutationFn: (plan: "monthly" | "yearly") =>
      runApi((client) =>
        client.billing.checkout({
          payload: {
            plan,
            theme: resolvedTheme,
          },
        }),
      ),
    onSuccess: (res) => {
      window.location.assign(res.url);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not open Polar checkout.");
    },
  });

  const portalMutation = useMutation({
    mutationFn: () => runApi((client) => client.billing.portal()),
    onSuccess: (res) => {
      window.location.assign(res.url);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not open Polar Customer Portal.");
    },
  });

  useWebMcpTools("billing-page", [
    {
      name: "trackerdo_get_billing_status",
      title: "Get Billing Status",
      description:
        "Returns the signed-in user's Polar subscription status, active plan, trial days remaining, and available monthly/yearly plans.",
      category: "global",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      execute: async () => {
        const data = await runApi((client) => client.billing.status());
        queryClient.setQueryData(["billing", "status"], data);
        return data;
      },
    },
    {
      name: "trackerdo_sync_billing_status",
      title: "Sync Billing Status",
      description:
        "Reconciles the signed-in user's billing account directly with Polar and returns the updated plan status.",
      category: "global",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      annotations: { idempotentHint: true },
      execute: async () => {
        const data = await runApi((client) => client.billing.sync({ payload: {} }));
        queryClient.setQueryData(["billing", "status"], data);
        return data;
      },
    },
  ]);

  const status = statusQuery.data;
  const isPro = status?.plan === "pro";
  const periodEndFormatted = formatDate(status?.currentPeriodEnd ?? null);
  const trialEndsFormatted = formatDate(status?.trialEndsAt ?? null);

  return (
    <div className="space-y-6 pb-8">
      {isSuccessRoute && (
        <div className="rounded-[14px] border border-[var(--accent-emerald)]/35 bg-[var(--accent-emerald-soft)] px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="h-5 w-5 text-[var(--accent-emerald)] shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="text-sm font-bold text-[var(--text-primary)]">
                {isPro
                  ? "Thank you — TrackerDo Pro is active!"
                  : "Checkout received — confirming your Polar subscription…"}
              </div>
              <p className="text-xs text-[var(--text-secondary)]">
                {checkoutIdParam
                  ? `Checkout session ${checkoutIdParam.slice(0, 12)}… verified with Polar.`
                  : "Your workspace billing state syncs automatically via Polar webhooks."}
              </p>
            </div>
          </div>
          <MarbleButton
            variant="outline"
            size="sm"
            disabled={syncMutation.isPending}
            onClick={() => syncMutation.mutate(checkoutIdParam)}
          >
            {syncMutation.isPending ? (
              <ActionSpinner size="sm" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            <span>Refresh status</span>
          </MarbleButton>
        </div>
      )}

      {/* Current Plan Summary */}
      <section className="rounded-[16px] border border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-[var(--shadow-border)] p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[10.5px] font-semibold tracking-[0.08em] uppercase text-[var(--text-muted)]">
                CURRENT SUBSCRIPTION
              </span>
              {status ? (
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                    isPro
                      ? "bg-[var(--accent-emerald-soft)] text-[var(--accent-emerald)]"
                      : status.isTrialActive
                        ? "bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                        : "bg-[var(--surface-muted)] text-[var(--text-secondary)]"
                  }`}
                >
                  {isPro
                    ? status.cancelAtPeriodEnd
                      ? "PRO · CANCELING AT PERIOD END"
                      : "PRO · ACTIVE"
                    : status.isTrialActive
                      ? `FREE TRIAL · ${status.trialDaysRemaining} DAYS LEFT`
                      : "TRIAL ENDED"}
                </span>
              ) : null}
            </div>

            <h2 className="text-xl font-bold tracking-[-0.02em] text-[var(--text-primary)]">
              {statusQuery.isPending
                ? "Loading billing status…"
                : isPro
                  ? `TrackerDo Pro (${status.billingInterval === "year" ? "Yearly" : "Monthly"})`
                  : status?.isTrialActive
                    ? "14-Day Free Trial — Full Pro Access"
                    : "Read & Export Access"}
            </h2>

            <p className="text-sm text-[var(--text-secondary)]">
              {statusQuery.isPending
                ? "Checking your Polar billing account…"
                : isPro
                  ? periodEndFormatted
                    ? status.cancelAtPeriodEnd
                      ? `Your Pro access remains active through ${periodEndFormatted}.`
                      : `Renews automatically on ${periodEndFormatted}. Manage invoices or payment method anytime in Polar.`
                    : "Active Polar subscription. Manage invoices, receipts, or cancellation anytime."
                  : status?.isTrialActive
                    ? `You have full access to every feature through ${trialEndsFormatted ?? "the end of your 14-day trial"}. Subscribe anytime — no surprise charges.`
                    : "Your past worklogs remain readable and exportable forever. Subscribe below to resume automated syncing and AI features."}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {status?.polarCustomerId || isPro ? (
              <MarbleButton
                variant="primary"
                size="sm"
                disabled={portalMutation.isPending}
                onClick={() => portalMutation.mutate()}
              >
                {portalMutation.isPending ? (
                  <ActionSpinner size="sm" />
                ) : (
                  <ExternalLink className="h-3.5 w-3.5" />
                )}
                <span>Manage in Polar Portal</span>
              </MarbleButton>
            ) : null}
            <MarbleButton
              variant="outline"
              size="sm"
              disabled={syncMutation.isPending}
              onClick={() => syncMutation.mutate(undefined)}
            >
              {syncMutation.isPending ? (
                <ActionSpinner size="sm" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              <span>Sync with Polar</span>
            </MarbleButton>
          </div>
        </div>
      </section>

      {/* Plan Selection Cards */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {(status?.plans ?? []).map((plan: BillingPlanOption) => {
          const isYearly = plan.key === "yearly";
          const isCurrentPlan = isPro && status?.billingInterval === plan.interval;
          const isLoading = checkoutMutation.isPending && checkoutMutation.variables === plan.key;

          return (
            <article
              key={plan.key}
              className={`rounded-[16px] border bg-[var(--surface-card)] shadow-[var(--shadow-border)] p-5 sm:p-6 flex flex-col justify-between gap-5 ${
                isYearly ? "border-[var(--accent-brand)]/40" : "border-[var(--border-subtle)]"
              }`}
            >
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="flex h-8 w-8 items-center justify-center rounded-[8px] bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]">
                      {isYearly ? (
                        <Sparkles className="h-4 w-4" />
                      ) : (
                        <CreditCard className="h-4 w-4" />
                      )}
                    </span>
                    <div>
                      <h3 className="text-base font-bold text-[var(--text-primary)]">
                        {plan.name}
                      </h3>
                      <p className="text-xs text-[var(--text-muted)]">
                        {isYearly ? "Billed annually via Polar" : "Billed monthly via Polar"}
                      </p>
                    </div>
                  </div>
                  {plan.savingsPercent > 0 ? (
                    <span className="rounded-full bg-[var(--accent-emerald-soft)] px-2.5 py-0.5 font-mono text-[10px] font-bold text-[var(--accent-emerald)]">
                      SAVE {plan.savingsPercent}%
                    </span>
                  ) : null}
                </div>

                <div className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-4 py-3.5">
                  <div className="flex items-baseline gap-2">
                    <span className="text-3xl font-extrabold tracking-[-0.03em] text-[var(--text-primary)] tabular-nums">
                      {formatPriceUsd(plan.priceCents)}
                    </span>
                    <span className="text-xs font-semibold text-[var(--text-muted)]">
                      / {plan.interval} ({plan.currency.toUpperCase()})
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] mt-1">
                    {isYearly
                      ? "$8/month effective — 2 months free every year. Cancel anytime."
                      : "Flexible month-to-month plan. Cancel in one click anytime."}
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                <MarbleButton
                  variant={isYearly ? "primary" : "outline"}
                  className="w-full"
                  disabled={
                    !status?.configured ||
                    !plan.productId ||
                    isCurrentPlan ||
                    checkoutMutation.isPending ||
                    portalMutation.isPending
                  }
                  onClick={() => {
                    if (isPro) {
                      portalMutation.mutate();
                    } else {
                      checkoutMutation.mutate(plan.key);
                    }
                  }}
                >
                  {isLoading || (isPro && portalMutation.isPending) ? (
                    <>
                      <ActionSpinner size="sm" />
                      <span>{isPro ? "Opening Polar Portal…" : "Opening Polar Checkout…"}</span>
                    </>
                  ) : isCurrentPlan ? (
                    <span>Current Active Plan</span>
                  ) : (
                    <span>
                      {isPro
                        ? `Switch to ${isYearly ? "Yearly" : "Monthly"} in Portal`
                        : `Subscribe ${isYearly ? "Yearly ($96/yr)" : "Monthly ($10/mo)"}`}
                    </span>
                  )}
                </MarbleButton>
              </div>
            </article>
          );
        })}
      </section>

      {/* Included Features & Guarantee */}
      <section className="rounded-[16px] border border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-[var(--shadow-border)] p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="font-mono text-[10.5px] font-semibold tracking-[0.08em] uppercase text-[var(--text-muted)]">
              INCLUDED IN TRACKERDO PRO
            </div>
            <h3 className="text-base font-bold text-[var(--text-primary)] mt-0.5">
              Everything unlocked — zero hidden add-ons
            </h3>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-subtle)] border border-[var(--border-subtle)] px-3 py-1 text-xs font-medium text-[var(--text-secondary)]">
            <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent-emerald)]" />
            <span>Powered by Polar (Merchant of Record)</span>
          </span>
        </div>

        <ul className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-sm text-[var(--text-secondary)]">
          {INCLUDED_FEATURES.map((feat) => (
            <li key={feat} className="flex items-start gap-2.5">
              <Check className="h-4 w-4 text-[var(--accent-emerald)] shrink-0 mt-0.5" />
              <span>{feat}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

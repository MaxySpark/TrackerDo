function parseUsd(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : fallback;
}

const monthlyPriceUsd = parseUsd(import.meta.env.PUBLIC_PRO_MONTHLY_PRICE, 10);
const annualMonthlyPriceUsd = parseUsd(
  import.meta.env.PUBLIC_PRO_ANNUAL_MONTHLY_PRICE,
  Math.max(1, Math.round(monthlyPriceUsd * 0.8)),
);
const annualTotalUsd = annualMonthlyPriceUsd * 12;
const annualSavingsPercent = Math.max(
  0,
  Math.round((1 - annualMonthlyPriceUsd / monthlyPriceUsd) * 100),
);

export const LANDING_PRICING = {
  planName: "TrackerDo Pro",
  trialDays: 14,
  creditCardRequired: false,
  currency: "USD",
  monthlyPriceUsd,
  annualMonthlyPriceUsd,
  annualTotalUsd,
  annualSavingsPercent,
} as const;

export const PRICING_INCLUDED_FEATURES = [
  "Unlimited daily worklogs, rich editor, and tomorrow carry-over notes",
  "Multiple Project Boards with isolated repos, Jira boards, and standups",
  "1-click sync for GitHub PRs, Jira Cloud, Google Tasks, and Custom MCP",
  "Interactive Slack App (/trackerdo commands, approvals, and channel auto-post)",
  "AI Standup drafts and AI Brain search across past logs, tasks, and live tools",
  "Devin AI and T3 Code live runs, playbooks, and session tracking",
  "Spotify Focus sprints, Mochi desktop buddy, and Amazon Alexa voice skill",
  "1-click CSV and Excel (.xlsx) timesheet exports anytime",
] as const;

export const PRICING_FAQS = [
  {
    q: "What happens at the end of my 14-day free trial?",
    a: `We remind you before day ${LANDING_PRICING.trialDays} ends. Because we do not collect a credit card when you sign up, you will never be charged by surprise. Subscribe for $${LANDING_PRICING.monthlyPriceUsd}/month (or $${LANDING_PRICING.annualMonthlyPriceUsd}/month billed yearly) to keep syncing and AI features, or export your worklogs anytime.`,
  },
  {
    q: "Do I have to connect GitHub, Jira, or Slack on Day 1?",
    a: "No. Start by writing daily notes in two minutes. When you want tasks, PRs, or Slack updates pulled in automatically, connect any tool in one click from Integrations.",
  },
  {
    q: "Are my daily notes and private comments visible to anyone else?",
    a: "No. Your worklogs, private tomorrow notes, and personal task comments stay private to your account. Nothing is posted to Slack unless you trigger it or enable a scheduled rule.",
  },
  {
    q: "Can I separate office work, client projects, and side projects?",
    a: "Yes. Create separate Project Boards so each project keeps its own worklogs, GitHub repos, Jira boards, coding agents, Slack channel, and standup drafts without mixing context.",
  },
  {
    q: "Can I export my worklogs or cancel my subscription anytime?",
    a: "Yes. Download your full worklog history, linked ticket IDs, hours, and leave log as CSV or Excel (.xlsx) in one click anytime. Monthly subscriptions cancel in one click with zero lock-in.",
  },
] as const;

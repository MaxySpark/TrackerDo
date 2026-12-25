import { LANDING_PRICING } from "../lib/pricing";

interface BrowserModelContextTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  execute: (args: Record<string, unknown>) => Promise<unknown> | unknown;
}

interface BrowserModelContextLike {
  registerTool?: (tool: BrowserModelContextTool, options?: { signal?: AbortSignal }) => unknown;
  unregisterTool?: (name: string) => void;
}

interface LandingWebMcpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  execute: (args: Record<string, unknown>) => Promise<unknown> | unknown;
}

export function initLandingWebMcp(appUrl: string): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;

  const controller = new AbortController();

  const collectSections = (): Array<{ id: string; title: string; tag: string }> => {
    const els = Array.from(
      document.querySelectorAll<HTMLElement>("section[id], h2[id], div[id='workspace']"),
    );
    const seen = new Set<string>();
    const out: Array<{ id: string; title: string; tag: string }> = [];
    for (const el of els) {
      const id = el.id?.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const heading = el.matches("h2") ? el : el.querySelector("h1, h2, h3");
      const title = (heading?.textContent ?? id).replace(/\s+/g, " ").trim().slice(0, 120);
      out.push({ id, title, tag: el.tagName.toLowerCase() });
    }
    return out;
  };

  const applyTheme = (mode: "light" | "dark" | "toggle"): "light" | "dark" => {
    const currentlyDark = document.documentElement.classList.contains("dark");
    const nextDark = mode === "toggle" ? !currentlyDark : mode === "dark";
    document.documentElement.classList.toggle("dark", nextDark);
    try {
      localStorage.setItem("trackerdo-landing-theme", nextDark ? "dark" : "light");
    } catch {
      // Ignore storage access errors
    }
    document.querySelectorAll<HTMLButtonElement>("[data-theme-toggle]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(nextDark));
      btn.setAttribute("aria-label", nextDark ? "Switch to light mode" : "Switch to dark mode");
      const sun = btn.querySelector<SVGElement>("[data-theme-sun]");
      const moon = btn.querySelector<SVGElement>("[data-theme-moon]");
      const label = btn.querySelector<HTMLElement>("[data-theme-label]");
      if (sun) sun.classList.toggle("hidden", !nextDark);
      if (moon) moon.classList.toggle("hidden", nextDark);
      if (label) label.textContent = nextDark ? "Light" : "Dark";
    });
    return nextDark ? "dark" : "light";
  };

  const tools: LandingWebMcpTool[] = [
    {
      name: "trackerdo_landing_get_page_info",
      title: "Get Landing Page Info",
      description:
        "Returns the current TrackerDo marketing/legal page route, title, description, active theme, section headings, and primary navigation links.",
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: () => ({
        pathname: window.location.pathname,
        title: document.title,
        description:
          document.querySelector('meta[name="description"]')?.getAttribute("content") ?? "",
        theme: document.documentElement.classList.contains("dark") ? "dark" : "light",
        sections: collectSections(),
        pricing: {
          planName: LANDING_PRICING.planName,
          trialDays: LANDING_PRICING.trialDays,
          creditCardRequired: LANDING_PRICING.creditCardRequired,
          currency: LANDING_PRICING.currency,
          monthlyPriceUsd: LANDING_PRICING.monthlyPriceUsd,
          annualMonthlyPriceUsd: LANDING_PRICING.annualMonthlyPriceUsd,
          annualTotalUsd: LANDING_PRICING.annualTotalUsd,
          annualSavingsPercent: LANDING_PRICING.annualSavingsPercent,
        },
        links: {
          home: "/",
          app: appUrl,
          privacy: "/privacy",
          terms: "/terms",
          dataDeletion: "/data-deletion",
        },
      }),
    },
    {
      name: "trackerdo_landing_scroll_to_section",
      title: "Scroll To Section",
      description:
        "Smoothly scrolls the current page to a section or heading by its ID (call trackerdo_landing_get_page_info first to see available IDs).",
      annotations: { idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          sectionId: {
            type: "string",
            description:
              "Target DOM section/heading ID (e.g. mochi, capabilities, ai-brain, overview)",
          },
        },
        required: ["sectionId"],
        additionalProperties: false,
      },
      execute: (args) => {
        const id = String(args.sectionId ?? "")
          .replace(/^#/, "")
          .trim();
        const target = document.getElementById(id);
        if (!target) {
          const available = collectSections().map((s) => s.id);
          return {
            ok: false,
            error: `Section "${id}" not found. Available: ${available.join(", ")}`,
          };
        }
        target.scrollIntoView({ behavior: "smooth", block: "start" });
        return { ok: true, sectionId: id };
      },
    },
    {
      name: "trackerdo_landing_set_theme",
      title: "Set Landing Page Theme",
      description: "Switches the TrackerDo landing/legal page between light and dark theme.",
      annotations: { idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          theme: {
            type: "string",
            enum: ["light", "dark", "toggle"],
          },
        },
        required: ["theme"],
        additionalProperties: false,
      },
      execute: (args) => {
        const mode =
          args.theme === "light" || args.theme === "dark" || args.theme === "toggle"
            ? args.theme
            : "toggle";
        const resolved = applyTheme(mode);
        return { ok: true, theme: resolved };
      },
    },
    {
      name: "trackerdo_landing_navigate",
      title: "Navigate Landing or Open App",
      description:
        "Navigates between TrackerDo's public pages (/, /privacy, /terms, /data-deletion) or opens the TrackerDo web app.",
      annotations: { idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          destination: {
            type: "string",
            enum: ["home", "privacy", "terms", "data-deletion", "app"],
          },
        },
        required: ["destination"],
        additionalProperties: false,
      },
      execute: (args) => {
        const dest = String(args.destination ?? "home");
        const urlMap: Record<string, string> = {
          home: "/",
          privacy: "/privacy",
          terms: "/terms",
          "data-deletion": "/data-deletion",
          app: appUrl,
        };
        const targetUrl = urlMap[dest];
        if (!targetUrl) {
          return { ok: false, error: `Unknown destination "${dest}"` };
        }
        window.location.assign(targetUrl);
        return { ok: true, destination: dest, url: targetUrl };
      },
    },
  ];

  const byName = new Map(tools.map((t) => [t.name, t]));

  const docCtx = (document as unknown as { modelContext?: BrowserModelContextLike }).modelContext;
  const navCtx = (navigator as unknown as { modelContext?: BrowserModelContextLike }).modelContext;

  const registerOn = (ctx: BrowserModelContextLike | undefined) => {
    if (!ctx || typeof ctx.registerTool !== "function") return;
    for (const tool of tools) {
      try {
        ctx.registerTool(
          {
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
            annotations: tool.annotations,
            execute: async (args) => {
              const result = await tool.execute(args ?? {});
              return {
                content: [{ type: "text", text: JSON.stringify(result) }],
                structuredContent: result,
              };
            },
          },
          { signal: controller.signal },
        );
      } catch {
        // Ignore browser registration errors
      }
    }
  };

  registerOn(docCtx);
  if (navCtx && navCtx !== docCtx) {
    registerOn(navCtx);
  }

  (
    window as unknown as {
      __TRACKERDO_WEBMCP__?: {
        listTools: () => Array<Omit<LandingWebMcpTool, "execute">>;
        callTool: (name: string, args?: Record<string, unknown>) => Promise<unknown>;
        getBrowserSupport: () => {
          documentModelContext: boolean;
          navigatorModelContext: boolean;
        };
      };
    }
  ).__TRACKERDO_WEBMCP__ = {
    listTools: () => tools.map(({ execute: _exec, ...summary }) => summary),
    callTool: async (name, args = {}) => {
      const found = byName.get(name);
      if (!found) {
        return { ok: false, error: `Unknown WebMCP tool "${name}"` };
      }
      const result = await found.execute(args);
      return { ok: true, tool: name, result };
    },
    getBrowserSupport: () => ({
      documentModelContext: Boolean(docCtx && typeof docCtx.registerTool === "function"),
      navigatorModelContext: Boolean(navCtx && typeof navCtx.registerTool === "function"),
    }),
  };

  window.addEventListener("pagehide", () => controller.abort(), { once: true });
}

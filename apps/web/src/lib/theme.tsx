import { Button } from "@ui-sdk/react/button";
import { Monitor, Moon, Sun } from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";

export type ThemeMode = "light" | "dark" | "system";

const STORAGE_KEY = "trackerdo-theme";

interface ThemeContextValue {
  theme: ThemeMode;
  resolvedTheme: "light" | "dark";
  setTheme: (next: ThemeMode) => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: "system",
  resolvedTheme: "light",
  setTheme: () => {},
});

function readStoredTheme(): ThemeMode {
  if (typeof window === "undefined") return "system";
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === "light" || raw === "dark" || raw === "system") return raw;
  } catch {
    // ignore storage errors
  }
  return "system";
}

function getSystemDark(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemeMode>(readStoredTheme);
  const [systemDark, setSystemDark] = useState<boolean>(getSystemDark);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const resolvedTheme: "light" | "dark" =
    theme === "dark" || (theme === "system" && systemDark) ? "dark" : "light";

  useEffect(() => {
    const isDark = resolvedTheme === "dark";
    document.documentElement.classList.toggle("dark", isDark);
    const themeColor = isDark ? "#0f121b" : "#f2f4f7";
    let meta = document.querySelector('meta[name="theme-color"]:not([media])');
    if (!meta) {
      meta = document.createElement("meta");
      meta.setAttribute("name", "theme-color");
      document.head.appendChild(meta);
    }
    meta.setAttribute("content", themeColor);
    try {
      window.localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme, resolvedTheme]);

  return (
    <ThemeContext.Provider value={{ theme, resolvedTheme, setTheme: setThemeState }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}

export function ThemeToggle({ className = "" }: { className?: string }) {
  const { theme, setTheme } = useTheme();
  const options: { value: ThemeMode; label: string; icon: typeof Sun }[] = [
    { value: "light", label: "Light mode", icon: Sun },
    { value: "dark", label: "Dark mode", icon: Moon },
    { value: "system", label: "System theme", icon: Monitor },
  ];
  const displayClass = /\bhidden\b/.test(className) ? "" : "inline-flex";

  return (
    <fieldset
      aria-label="Color theme"
      className={`${displayClass} items-center gap-0.5 rounded-[9px] border border-[var(--border-default)] bg-[var(--surface-muted)] p-0.5 m-0 ${className}`}
    >
      {options.map((opt) => {
        const Icon = opt.icon;
        const active = theme === opt.value;
        return (
          <Button
            key={opt.value}
            type="button"
            title={opt.label}
            aria-label={opt.label}
            aria-pressed={active}
            onClick={() => setTheme(opt.value)}
            className={`inline-flex h-7 w-7 sm:h-6 sm:w-6 items-center justify-center rounded-[6px] transition-colors cursor-pointer [-webkit-tap-highlight-color:transparent] ${
              active
                ? "bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-border)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Icon
              className="h-3.5 w-3.5"
              strokeWidth={1.75}
              absoluteStrokeWidth
              aria-hidden="true"
            />
          </Button>
        );
      })}
    </fieldset>
  );
}

export function ThemeMobileRow() {
  const { theme, setTheme } = useTheme();
  const options: { value: ThemeMode; label: string; icon: typeof Sun }[] = [
    { value: "light", label: "Light", icon: Sun },
    { value: "dark", label: "Dark", icon: Moon },
    { value: "system", label: "Auto", icon: Monitor },
  ];

  return (
    <div className="sm:hidden flex items-center justify-between gap-2 rounded-[10px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] px-2.5 py-2">
      <span className="text-xs font-medium text-[var(--text-secondary)]">Theme</span>
      <fieldset
        aria-label="Color theme"
        className="inline-flex items-center gap-0.5 rounded-[8px] bg-[var(--surface-muted)] p-0.5 border-0 m-0"
      >
        {options.map((opt) => {
          const Icon = opt.icon;
          const active = theme === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              aria-pressed={active}
              onClick={() => setTheme(opt.value)}
              className={`inline-flex items-center gap-1 rounded-[6px] px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer [-webkit-tap-highlight-color:transparent] ${
                active
                  ? "bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-border)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Icon className="h-3 w-3" strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
              <span>{opt.label}</span>
            </button>
          );
        })}
      </fieldset>
    </div>
  );
}

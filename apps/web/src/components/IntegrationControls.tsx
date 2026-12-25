import type { IntegrationProvider } from "@trackerdo/api-contract";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import {
  PasswordInput,
  PasswordInputControl,
  PasswordInputToggle,
} from "@ui-sdk/react/password-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { Check, ChevronDown, Eye, EyeOff } from "lucide-react";

export const FIELD_INPUT_CLASS =
  "w-full h-10 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)] focus:ring-2 focus:ring-[var(--accent-brand)]/20 transition-colors";

export const COMPACT_INPUT_CLASS =
  "w-full h-10 sm:h-9 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 text-sm sm:text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)] focus:ring-2 focus:ring-[var(--accent-brand)]/20 transition-colors";

const PROVIDER_TILE_TONES: Record<IntegrationProvider, string> = {
  devin: "bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]",
  t3code: "bg-indigo-500/12 text-indigo-700 dark:text-indigo-300",
  slack: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  spotify: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  github: "bg-[var(--surface-muted)] text-[var(--text-primary)]",
  jira: "bg-sky-500/12 text-sky-700 dark:text-sky-300",
  gtasks: "bg-amber-500/12 text-amber-800 dark:text-amber-300",
  mcp: "bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]",
};

export function ProviderGlyph({
  provider,
  className = "size-5",
}: {
  provider: IntegrationProvider;
  className?: string;
}) {
  switch (provider) {
    case "github":
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
          <path d="M12 2C6.48 2 2 6.58 2 12.23c0 4.52 2.87 8.35 6.84 9.7.5.1.68-.22.68-.49 0-.24-.01-1.05-.01-1.9-2.78.62-3.37-1.21-3.37-1.21-.45-1.19-1.11-1.5-1.11-1.5-.91-.64.07-.63.07-.63 1 .07 1.53 1.06 1.53 1.06.89 1.57 2.34 1.12 2.91.85.09-.66.35-1.12.63-1.38-2.22-.26-4.56-1.14-4.56-5.08 0-1.12.39-2.04 1.03-2.76-.1-.26-.45-1.3.1-2.72 0 0 .84-.28 2.75 1.05A9.38 9.38 0 0 1 12 6.84c.85 0 1.71.12 2.51.35 1.91-1.33 2.75-1.05 2.75-1.05.55 1.42.2 2.46.1 2.72.64.72 1.03 1.64 1.03 2.76 0 3.95-2.34 4.82-4.57 5.07.36.32.68.94.68 1.9 0 1.38-.01 2.49-.01 2.83 0 .27.18.6.69.49A10.22 10.22 0 0 0 22 12.23C22 6.58 17.52 2 12 2Z" />
        </svg>
      );
    case "jira":
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
          <path d="M11.53 2H20a2 2 0 0 1 2 2v8.47a.53.53 0 0 1-.9.37L18.17 9.9a.53.53 0 0 0-.37-.15h-3.55a.53.53 0 0 1-.53-.53V5.67a.53.53 0 0 0-.15-.37L11.16 2.9a.53.53 0 0 1 .37-.9Z" />
          <path
            opacity="0.72"
            d="M7.26 6.26h8.47a2 2 0 0 1 2 2v8.48a.53.53 0 0 1-.9.37L13.9 14.17a.53.53 0 0 0-.37-.15H9.98a.53.53 0 0 1-.53-.53V9.94a.53.53 0 0 0-.15-.37L6.89 7.16a.53.53 0 0 1 .37-.9Z"
          />
          <path
            opacity="0.45"
            d="M3 10.53h8.47a2 2 0 0 1 2 2V21a.53.53 0 0 1-.9.37l-2.93-2.93a.53.53 0 0 0-.38-.16H5.72a.53.53 0 0 1-.53-.53V14.2a.53.53 0 0 0-.16-.37l-2.4-2.4a.53.53 0 0 1 .37-.9Z"
          />
        </svg>
      );
    case "slack":
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
          <path d="M6.19 15.14a1.94 1.94 0 1 1-1.94-1.94h1.94v1.94Zm.98 0a1.94 1.94 0 1 1 3.88 0v4.86a1.94 1.94 0 1 1-3.88 0v-4.86ZM9.11 6.19a1.94 1.94 0 1 1 1.94-1.94v1.94H9.11Zm0 .98a1.94 1.94 0 1 1 0 3.88H4.25a1.94 1.94 0 1 1 0-3.88h4.86ZM18.06 9.11a1.94 1.94 0 1 1 1.94 1.94h-1.94V9.11Zm-.98 0a1.94 1.94 0 1 1-3.88 0V4.25a1.94 1.94 0 1 1 3.88 0v4.86ZM15.14 18.06a1.94 1.94 0 1 1-1.94 1.94v-1.94h1.94Zm0-.98a1.94 1.94 0 1 1 0-3.88H20a1.94 1.94 0 1 1 0 3.88h-4.86Z" />
        </svg>
      );
    case "spotify":
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
          <path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm4.58 14.42a.75.75 0 0 1-1.03.25c-2.82-1.72-6.37-2.11-10.56-1.15a.75.75 0 1 1-.33-1.46c4.58-1.05 8.5-.6 11.67 1.33.36.22.47.68.25 1.03Zm1.22-2.72a.94.94 0 0 1-1.29.31c-3.23-1.98-8.15-2.56-11.97-1.4a.94.94 0 0 1-.54-1.8c4.36-1.32 9.78-.68 13.49 1.6.44.27.58.85.31 1.29Zm.11-2.84C14.04 8.56 7.66 8.35 3.96 9.47a1.12 1.12 0 1 1-.65-2.15c4.25-1.29 11.3-1.04 15.76 1.61a1.12 1.12 0 0 1-1.16 1.93Z" />
        </svg>
      );
    case "devin":
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={className}
          aria-hidden="true"
        >
          <path d="M4.5 7.5 9.5 12l-5 4.5" vectorEffect="non-scaling-stroke" />
          <path d="M12.5 16.5h7" vectorEffect="non-scaling-stroke" />
          <circle cx="17.5" cy="7.5" r="2.25" fill="currentColor" stroke="none" />
        </svg>
      );
    case "gtasks":
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={className}
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9" vectorEffect="non-scaling-stroke" />
          <path d="m8.5 12.25 2.4 2.4 5.1-5.4" vectorEffect="non-scaling-stroke" />
        </svg>
      );
    case "t3code":
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={className}
          aria-hidden="true"
        >
          <rect x="3" y="4" width="18" height="12" rx="2" vectorEffect="non-scaling-stroke" />
          <path d="M8 20h8" vectorEffect="non-scaling-stroke" />
          <path d="M12 16v4" vectorEffect="non-scaling-stroke" />
          <path d="m7.5 8.5 2.5 2-2.5 2" vectorEffect="non-scaling-stroke" />
          <path d="M12 12.5h4" vectorEffect="non-scaling-stroke" />
        </svg>
      );
    case "mcp":
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={className}
          aria-hidden="true"
        >
          <path d="M12 22v-5" vectorEffect="non-scaling-stroke" />
          <path d="M9 8V2" vectorEffect="non-scaling-stroke" />
          <path d="M15 8V2" vectorEffect="non-scaling-stroke" />
          <path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" vectorEffect="non-scaling-stroke" />
        </svg>
      );
  }
}

export function ProviderTile({
  provider,
  size = "md",
}: {
  provider: IntegrationProvider;
  size?: "sm" | "md";
}) {
  const box = size === "sm" ? "size-9 rounded-[9px]" : "size-10 rounded-[10px]";
  const icon = size === "sm" ? "size-[18px]" : "size-5";
  return (
    <div
      className={`inline-flex shrink-0 items-center justify-center border border-transparent shadow-[var(--shadow-border)] ${box} ${PROVIDER_TILE_TONES[provider]}`}
    >
      <ProviderGlyph provider={provider} className={icon} />
    </div>
  );
}

export interface SelectOption {
  value: string;
  label: string;
  description?: string;
}

export function IntegrationSelect({
  value,
  options,
  ariaLabel,
  placeholder,
  disabled,
  className = "",
  align = "start",
  onChange,
}: {
  value: string;
  options: SelectOption[];
  ariaLabel: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  align?: "start" | "center" | "end";
  onChange: (next: string) => void;
}) {
  return (
    <Select<string>
      items={options.map((o) => ({ value: o.value, label: o.label }))}
      value={value}
      disabled={disabled}
      placeholder={placeholder}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <SelectTrigger
        aria-label={ariaLabel}
        className={`inline-flex h-10 sm:h-9 w-full items-center justify-between gap-2 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] ps-3 pe-2.5 text-sm sm:text-xs font-medium text-[var(--text-primary)] transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] data-open:border-[var(--accent-brand)] disabled:opacity-50 disabled:cursor-not-allowed ${className}`}
      >
        {(state) => (
          <>
            <SelectValue className="truncate text-left" />
            <ChevronDown
              className={`size-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${
                state.open ? "rotate-180" : ""
              }`}
              strokeWidth={2}
              aria-hidden="true"
            />
          </>
        )}
      </SelectTrigger>

      {/* Concentric: 7px item + 4px padding + 1px border = 12px */}
      <SelectContent
        side="bottom"
        align={align}
        sideOffset={6}
        collisionPadding={12}
        className="m-0 max-h-[min(280px,var(--available-height))] min-w-[max(180px,var(--anchor-width))] overflow-y-auto overscroll-contain space-y-0.5 rounded-[12px] border border-transparent bg-[var(--surface-card)] p-1 text-[var(--text-primary)] shadow-[var(--shadow-border),0_12px_30px_-6px_rgba(15,23,42,0.16)] dark:shadow-[var(--shadow-border),0_14px_34px_-6px_rgba(0,0,0,0.56)] outline-none origin-(--transform-origin) transition-[opacity,transform] duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 motion-reduce:transition-none"
      >
        {options.map((opt) => (
          <SelectItem
            key={opt.value}
            value={opt.value}
            label={opt.label}
            className="flex w-full items-start gap-2.5 rounded-[7px] px-2.5 py-2 text-xs font-medium text-[var(--text-primary)] cursor-pointer select-none outline-none transition-colors data-selected:font-semibold data-selected:bg-[var(--accent-brand-soft)] data-selected:text-[var(--accent-brand-text)] data-highlighted:bg-[var(--surface-hover)] data-highlighted:text-[var(--text-primary)]"
          >
            <div className="min-w-0 flex-1 text-left">
              <div className="truncate">{opt.label}</div>
              {opt.description && (
                <div className="truncate text-[11px] font-normal text-[var(--text-muted)]">
                  {opt.description}
                </div>
              )}
            </div>
            <SelectItemIndicator className="mt-0.5 inline-flex shrink-0 items-center text-[var(--accent-brand)]">
              <Check className="size-3.5" strokeWidth={2} aria-hidden="true" />
            </SelectItemIndicator>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function IntegrationSwitch({
  checked,
  onCheckedChange,
  label,
  disabled,
  hideLabel,
}: {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
  hideLabel?: boolean;
}) {
  return (
    <Field className="inline-flex items-center gap-2.5 text-xs text-[var(--text-secondary)] select-none">
      <Switch
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
        className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-transparent bg-[var(--surface-muted)] p-0.5 shadow-[inset_0_0_0_1px_var(--border-strong)] transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] data-checked:bg-[var(--accent-brand)] data-checked:shadow-none disabled:opacity-50 disabled:cursor-not-allowed"
      >
        <SwitchThumb className="block size-4 rounded-full bg-white shadow-[0_1px_2px_oklch(0_0_0_/_0.2)] transition-transform duration-150 ease-out data-checked:translate-x-4 rtl:data-checked:-translate-x-4 motion-reduce:transition-none" />
      </Switch>
      <FieldLabel className={hideLabel ? "sr-only" : "cursor-pointer"}>{label}</FieldLabel>
    </Field>
  );
}

export function SecretFieldInput({
  value,
  onValueChange,
  placeholder,
  required,
  toggleLabel,
}: {
  value: string;
  onValueChange: (next: string) => void;
  placeholder: string;
  required?: boolean;
  toggleLabel: string;
}) {
  return (
    <PasswordInput
      value={value}
      onValueChange={onValueChange}
      required={required}
      className="relative flex items-center"
    >
      <PasswordInputControl
        data-agent-secret
        placeholder={placeholder}
        className={`${FIELD_INPUT_CLASS} pe-11 font-mono text-[13px]`}
      />
      <PasswordInputToggle
        aria-label={toggleLabel}
        className="absolute right-1 inline-flex size-8 items-center justify-center rounded-[4px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)]"
      >
        {(state) =>
          state.visible ? (
            <EyeOff className="size-4" strokeWidth={1.5} aria-hidden="true" />
          ) : (
            <Eye className="size-4" strokeWidth={1.5} aria-hidden="true" />
          )
        }
      </PasswordInputToggle>
    </PasswordInput>
  );
}

export function formatRelativeSyncTime(iso: string | null): {
  relative: string;
  exact: string | undefined;
} {
  if (!iso) {
    return { relative: "Never synced", exact: undefined };
  }
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return { relative: iso, exact: iso };
  }
  const exact = `${iso.slice(0, 19).replace("T", " ")} UTC`;
  const diffSec = Math.max(0, Math.floor((Date.now() - parsed.getTime()) / 1000));
  if (diffSec < 45) return { relative: "Synced just now", exact };
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return { relative: `Synced ${diffMin}m ago`, exact };
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return { relative: `Synced ${diffHr}h ago`, exact };
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) return { relative: `Synced ${diffDays}d ago`, exact };
  return {
    relative: `Synced ${parsed.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`,
    exact,
  };
}

export function formatEndpointHost(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    return `${parsed.host}${path}`;
  } catch {
    return url;
  }
}

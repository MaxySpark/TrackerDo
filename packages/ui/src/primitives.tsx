import { Button as UiButton } from "@ui-sdk/react/button";
import { Loader2 } from "lucide-react";
import {
  Children,
  type ComponentProps,
  isValidElement,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";

export type MarbleButtonVariant = "primary" | "outline" | "blue" | "ghost" | "danger";
export type MarbleButtonSize = "sm" | "md" | "lg";

const BUTTON_VARIANTS: Record<MarbleButtonVariant, string> = {
  primary:
    "bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)] border border-transparent font-semibold shadow-[0_1px_2px_oklch(0_0_0_/_0.14)]",
  outline:
    "bg-[var(--surface-card)] text-[var(--text-primary)] border border-transparent hover:bg-[var(--surface-hover)] font-medium shadow-[var(--shadow-border)] hover:shadow-[var(--shadow-border-hover)]",
  blue: "bg-[var(--accent-brand)] text-white border border-transparent hover:bg-[var(--accent-brand-hover)] font-semibold shadow-[0_1px_2px_oklch(0_0_0_/_0.18)]",
  ghost:
    "bg-transparent text-[var(--text-secondary)] border border-transparent hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] font-medium",
  danger:
    "bg-[var(--surface-card)] text-red-600 dark:text-red-400 border border-red-200/80 dark:border-red-900/60 hover:bg-red-50 dark:hover:bg-red-950/40 font-medium",
};

const BUTTON_SIZE_BASE: Record<MarbleButtonSize, string> = {
  sm: "h-9 sm:h-8 text-xs gap-1.5",
  md: "h-10 sm:h-9 text-[13px] gap-2",
  lg: "h-11 sm:h-10 text-sm gap-2",
};

const SPINNER_SIZES: Record<MarbleButtonSize, string> = {
  sm: "h-3.5 w-3.5",
  md: "h-3.5 w-3.5",
  lg: "h-4 w-4",
};

// Optical alignment: give the icon side 2px less padding than the text side (better-ui)
const BUTTON_PADDING: Record<
  MarbleButtonSize,
  { even: string; leadingIcon: string; trailingIcon: string; bothIcons: string }
> = {
  sm: {
    even: "px-3",
    leadingIcon: "ps-[10px] pe-3",
    trailingIcon: "ps-3 pe-[10px]",
    bothIcons: "px-[10px]",
  },
  md: {
    even: "px-4",
    leadingIcon: "ps-[14px] pe-4",
    trailingIcon: "ps-4 pe-[14px]",
    bothIcons: "px-[14px]",
  },
  lg: {
    even: "px-5",
    leadingIcon: "ps-[18px] pe-5",
    trailingIcon: "ps-5 pe-[18px]",
    bothIcons: "px-[18px]",
  },
};

export function ActionSpinner({
  size = "sm",
  className = "",
}: {
  size?: "xs" | "sm" | "md" | "lg";
  className?: string;
}) {
  const sizeClass =
    size === "xs"
      ? "h-3 w-3"
      : size === "sm"
        ? "h-3.5 w-3.5"
        : size === "md"
          ? "h-4 w-4"
          : "h-5 w-5";
  return (
    <Loader2
      className={`animate-spin motion-reduce:animate-pulse shrink-0 ${sizeClass} ${className}`}
      aria-hidden="true"
    />
  );
}

function isIconLikeElement(node: unknown): boolean {
  if (!isValidElement(node)) return false;
  if (typeof node.type === "string") return node.type === "svg";
  const props = node.props as Record<string, unknown> | null;
  return props?.["aria-hidden"] === true || props?.["aria-hidden"] === "true";
}

function getOpticalPadding(
  size: MarbleButtonSize,
  children: MarbleButtonProps["children"],
  hasInjectedLeadingSpinner = false,
): string {
  if (typeof children === "function") return BUTTON_PADDING[size].even;
  const items = Children.toArray(children).filter(
    (child) => !(typeof child === "string" && child.trim() === ""),
  );
  if (hasInjectedLeadingSpinner) {
    if (items.length === 0) return BUTTON_PADDING[size].even;
    const hasTrailing = items.length > 0 && isIconLikeElement(items[items.length - 1]);
    return hasTrailing ? BUTTON_PADDING[size].bothIcons : BUTTON_PADDING[size].leadingIcon;
  }
  if (items.length <= 1) return BUTTON_PADDING[size].even;
  const hasLeading = isIconLikeElement(items[0]);
  const hasTrailing = isIconLikeElement(items[items.length - 1]);
  if (hasLeading && hasTrailing) return BUTTON_PADDING[size].bothIcons;
  if (hasLeading) return BUTTON_PADDING[size].leadingIcon;
  if (hasTrailing) return BUTTON_PADDING[size].trailingIcon;
  return BUTTON_PADDING[size].even;
}

type UiButtonOnClick = NonNullable<ComponentProps<typeof UiButton>["onClick"]>;

export interface MarbleButtonProps extends Omit<ComponentProps<typeof UiButton>, "className"> {
  variant?: MarbleButtonVariant;
  size?: MarbleButtonSize;
  loading?: boolean;
  loadingText?: ReactNode;
  className?: string;
}

export function MarbleButton({
  variant = "primary",
  size = "md",
  loading = false,
  loadingText,
  disabled,
  className = "",
  children,
  onClick,
  ...props
}: MarbleButtonProps) {
  const [asyncPending, setAsyncPending] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isLoading = Boolean(loading || asyncPending);
  const isDisabled = Boolean(disabled || isLoading);

  const handleClick: UiButtonOnClick = (event, details) => {
    if (isDisabled) {
      event.preventDefault();
      return;
    }
    if (!onClick) return;
    const result = onClick(event, details);
    if (
      result != null &&
      typeof result === "object" &&
      "then" in result &&
      typeof (result as PromiseLike<unknown>).then === "function"
    ) {
      setAsyncPending(true);
      void Promise.resolve(result).finally(() => {
        if (mountedRef.current) {
          setAsyncPending(false);
        }
      });
    }
  };

  let renderedChildren: MarbleButtonProps["children"] = children;
  let injectedSpinner = false;

  if (isLoading && typeof children !== "function") {
    const spinner = (
      <Loader2
        key="__marble-spinner"
        className={`animate-spin motion-reduce:animate-pulse shrink-0 ${SPINNER_SIZES[size]}`}
        aria-hidden="true"
      />
    );

    if (loadingText !== undefined) {
      renderedChildren = (
        <>
          {spinner}
          <span>{loadingText}</span>
        </>
      );
      injectedSpinner = true;
    } else {
      const items = Children.toArray(children).filter(
        (child) => !(typeof child === "string" && child.trim() === ""),
      );
      if (items.length === 1 && isIconLikeElement(items[0])) {
        // Icon-only button: replace the single icon with the spinner
        renderedChildren = spinner;
      } else if (items.length > 1 && isIconLikeElement(items[0])) {
        // Button with leading icon + label: swap the leading icon for the spinner so width stays steady
        renderedChildren = [spinner, ...items.slice(1)];
      } else {
        // Text-only (or non-icon leading) button: prepend the spinner cleanly
        renderedChildren = [spinner, ...items];
        injectedSpinner = true;
      }
    }
  }

  const paddingClass = getOpticalPadding(size, renderedChildren, injectedSpinner);
  const displayClass = /(?:^|\s)hidden(?:\s|$)/.test(className) ? "" : "inline-flex";
  return (
    <UiButton
      {...props}
      disabled={isDisabled}
      aria-busy={isLoading || undefined}
      data-loading={isLoading ? "true" : undefined}
      onClick={onClick ? handleClick : undefined}
      className={`${displayClass} items-center justify-center rounded-[8px] transition-[background-color,box-shadow,color,border-color,transform,opacity] duration-150 ease-out active:scale-[0.98] motion-reduce:active:scale-100 cursor-pointer whitespace-nowrap [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] disabled:opacity-50 data-[loading=true]:opacity-80 disabled:cursor-not-allowed data-[loading=true]:cursor-progress ${BUTTON_VARIANTS[variant]} ${BUTTON_SIZE_BASE[size]} ${paddingClass} ${className}`}
    >
      {renderedChildren}
    </UiButton>
  );
}

export interface MarbleCardProps {
  variant?: "white" | "mist" | "dark";
  padding?: "sm" | "md" | "lg";
  className?: string;
  children: ReactNode;
}

const CARD_VARIANTS = {
  white:
    "bg-[var(--surface-card)] border border-transparent text-[var(--text-body)] shadow-[var(--shadow-border)]",
  mist: "bg-[var(--surface-subtle)] border border-transparent text-[var(--text-body)] shadow-[var(--shadow-border)]",
  dark: "dark-panel border border-transparent text-white shadow-[0_0_0_1px_oklch(1_0_0_/_0.1),0_6px_20px_rgba(0,0,0,0.22)]",
};

const CARD_PADDINGS = {
  sm: "p-3.5 sm:p-4",
  md: "p-4 sm:p-5",
  lg: "p-5 sm:p-6",
};

export function MarbleCard({
  variant = "white",
  padding = "md",
  className = "",
  children,
}: MarbleCardProps) {
  return (
    <div
      className={`rounded-[12px] ${CARD_VARIANTS[variant]} ${CARD_PADDINGS[padding]} ${className}`}
    >
      {children}
    </div>
  );
}

export type PillTone = "mint" | "blue" | "violet" | "neutral" | "amber";

const PILL_TONES: Record<PillTone, string> = {
  mint: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 font-semibold",
  blue: "bg-sky-500/12 text-sky-700 dark:text-sky-300 border border-sky-500/25 font-semibold",
  violet:
    "bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)] border border-[var(--accent-brand)]/25 font-semibold",
  neutral:
    "bg-[var(--surface-muted)] text-[var(--text-secondary)] border border-[var(--border-default)] font-medium",
  amber:
    "bg-amber-500/12 text-amber-800 dark:text-amber-300 border border-amber-500/25 font-semibold",
};

export function StatusPill({
  tone = "neutral",
  className = "",
  children,
}: {
  tone?: PillTone;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] leading-4 whitespace-nowrap shrink-0 ${PILL_TONES[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function StatCallout({
  label,
  value,
  hint,
  accent,
}: {
  label: string;
  value: string | number;
  hint: string;
  accent?: ReactNode;
}) {
  return (
    <MarbleCard
      variant="white"
      padding="sm"
      className="flex flex-col justify-between gap-1.5 sm:gap-2 sm:p-5 min-w-0"
    >
      <div className="flex items-center justify-between gap-1.5 flex-wrap">
        <span className="text-[11px] sm:text-xs font-medium text-[var(--text-secondary)]">
          {label}
        </span>
        {accent}
      </div>
      <div
        className="text-xl sm:text-3xl font-bold tracking-[-0.03em] text-[var(--text-primary)] tabular-nums"
        style={{ fontFamily: "var(--font-display)" }}
      >
        {value}
      </div>
      <p className="text-[11px] sm:text-xs text-[var(--text-muted)]">{hint}</p>
    </MarbleCard>
  );
}

export function EmptyStateCard({
  icon,
  title,
  description,
  primaryAction,
  secondaryAction,
}: {
  icon: ReactNode;
  eyebrow?: string;
  title: string;
  description: string;
  primaryAction?: ReactNode;
  secondaryAction?: ReactNode;
}) {
  return (
    <div className="rounded-[12px] bg-[var(--surface-card)] border border-dashed border-[var(--border-strong)] p-4 sm:p-6 flex flex-col items-start gap-3.5 sm:gap-4">
      <div className="flex h-10 w-10 items-center justify-center rounded-[10px] bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]">
        {icon}
      </div>
      <div className="space-y-1 max-w-xl">
        <h2 className="text-lg font-bold text-[var(--text-primary)] tracking-[-0.025em]">
          {title}
        </h2>
        <p className="text-sm text-[var(--text-secondary)] leading-relaxed">{description}</p>
      </div>
      {(primaryAction || secondaryAction) && (
        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          {primaryAction}
          {secondaryAction}
        </div>
      )}
    </div>
  );
}

export function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <div className="inline-flex items-center gap-2.5 select-none">
      <svg
        aria-hidden="true"
        viewBox="0 0 128 128"
        className="h-8 w-8 shrink-0"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <rect width="128" height="128" rx="30" fill="#6647f0" />
        <path d="M30 46H56" stroke="#6ee7b7" strokeWidth="14" strokeLinecap="round" />
        <path
          d="M30 74L48 92L98 38"
          stroke="#ffffff"
          strokeWidth="14"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      {!compact && (
        <div className="flex flex-col leading-none">
          <span
            className="text-[15px] font-extrabold tracking-[-0.03em] text-[var(--text-primary)]"
            style={{ fontFamily: "var(--font-display)" }}
          >
            Tracker<span className="text-[var(--accent-brand-text)]">Do</span>
          </span>
          <span className="mono-label mt-0.5">DAILY WORKLOG</span>
        </div>
      )}
    </div>
  );
}

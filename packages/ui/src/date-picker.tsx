import {
  CalendarDay,
  CalendarGrid,
  CalendarHeading,
  CalendarNext,
  CalendarPrevious,
  CalendarWeekday,
  CalendarWeekdays,
  CalendarWeeks,
  DatePicker,
  DatePickerClear,
  DatePickerContent,
  DatePickerInput,
  DatePickerPreset,
  DatePickerTrigger,
} from "@ui-sdk/react/date-picker";
import { Calendar as CalendarIcon, ChevronLeft, ChevronRight, X } from "lucide-react";

export interface MarbleDatePickerProps {
  value: string;
  onChange: (nextIso: string) => void;
  placeholder?: string;
  ariaLabel: string;
  clearable?: boolean;
  size?: "sm" | "md";
  className?: string;
}

function todayLocalIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function MarbleDatePicker({
  value,
  onChange,
  placeholder = "Select date…",
  ariaLabel,
  clearable = false,
  size = "md",
  className = "",
}: MarbleDatePickerProps) {
  const isoValue = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
  const heightCls = size === "sm" ? "h-10 sm:h-9 text-sm sm:text-xs" : "h-10 text-sm";

  return (
    <DatePicker
      mode="single"
      value={isoValue}
      onValueChange={(next) => {
        if (typeof next === "string") {
          onChange(next);
        } else {
          onChange("");
        }
      }}
      closeOnSelect
      showOutsideDays
      className={`relative w-full ${className}`}
    >
      <div
        className={`flex w-full items-center rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface-card)] transition-colors focus-within:border-[var(--accent-brand)] focus-within:ring-2 focus-within:ring-[var(--accent-brand)]/20 ${heightCls}`}
      >
        <DatePickerInput
          aria-label={ariaLabel}
          placeholder={placeholder}
          className="h-full flex-1 min-w-0 bg-transparent px-3 text-inherit text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
        />
        {clearable && isoValue ? (
          <DatePickerClear
            aria-label={`Clear ${ariaLabel}`}
            className="inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-[5px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </DatePickerClear>
        ) : null}
        <DatePickerTrigger
          aria-label={`Open calendar for ${ariaLabel}`}
          className="mr-1 inline-flex h-8 w-8 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-[5px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
        >
          <CalendarIcon className="h-4 w-4" aria-hidden="true" />
        </DatePickerTrigger>
      </div>

      {/* Concentric radius: 7px inner + 10px padding + 1px border = 18px */}
      <DatePickerContent
        sideOffset={6}
        align="start"
        className="z-50 w-[min(280px,calc(100vw-24px))] overscroll-contain rounded-[18px] border border-transparent bg-[var(--surface-card)] p-2.5 shadow-[var(--shadow-border),0_12px_28px_-6px_rgba(9,12,29,0.16)] text-[var(--text-primary)]"
      >
        <div className="flex items-center justify-between gap-2 pb-2.5">
          <CalendarPrevious
            aria-label="Previous month"
            className="inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-[7px] border border-transparent bg-[var(--surface-subtle)] shadow-[var(--shadow-border)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <ChevronLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
          </CalendarPrevious>
          <CalendarHeading className="text-xs font-bold tracking-[-0.01em] text-[var(--text-primary)]" />
          <CalendarNext
            aria-label="Next month"
            className="inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-[7px] border border-transparent bg-[var(--surface-subtle)] shadow-[var(--shadow-border)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <ChevronRight className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
          </CalendarNext>
        </div>

        <CalendarGrid className="w-full border-collapse">
          <CalendarWeekdays>
            {(index) => (
              <CalendarWeekday
                index={index}
                className="pb-1.5 text-center font-mono text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]"
              />
            )}
          </CalendarWeekdays>
          <CalendarWeeks>
            {(cell) => (
              <CalendarDay
                value={cell.date}
                className="h-9 w-9 sm:h-8 sm:w-8 rounded-[7px] text-center text-xs font-medium tabular-nums text-[var(--text-body)] transition-colors cursor-pointer hover:bg-[var(--surface-hover)] data-[outside]:text-[var(--text-muted)]/45 data-[today]:ring-1 data-[today]:ring-[var(--accent-brand)] data-[selected]:bg-[var(--btn-primary-bg)] data-[selected]:text-[var(--btn-primary-fg)] data-[selected]:font-bold data-[disabled]:opacity-35 data-[disabled]:pointer-events-none"
              />
            )}
          </CalendarWeeks>
        </CalendarGrid>

        <div className="mt-2.5 flex items-center justify-between border-t border-[var(--border-subtle)] pt-2">
          <DatePickerPreset
            value={todayLocalIso()}
            className="rounded-[6px] px-2 py-1 text-[11px] font-semibold text-[var(--accent-brand-text)] hover:bg-[var(--accent-brand-soft)] transition-colors cursor-pointer"
          >
            Today
          </DatePickerPreset>
          {clearable ? (
            <DatePickerClear className="rounded-[6px] px-2 py-1 text-[11px] font-medium text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer">
              Clear
            </DatePickerClear>
          ) : null}
        </div>
      </DatePickerContent>
    </DatePicker>
  );
}

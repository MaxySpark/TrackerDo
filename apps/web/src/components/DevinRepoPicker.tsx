import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { DevinRepositoryOption } from "@trackerdo/api-contract";
import {
  Combobox,
  ComboboxChip,
  ComboboxChipRemove,
  ComboboxChips,
  ComboboxContent,
  ComboboxCreate,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxItemIndicator,
  ComboboxLabel,
  ComboboxList,
  ComboboxTrigger,
  ComboboxValue,
} from "@ui-sdk/react/combobox";
import { Check, ChevronDown, GitBranch, Lock, Plus, RefreshCw, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { runApi } from "../lib/api-client.js";

const SOURCE_LABELS: Record<DevinRepositoryOption["source"] | "task_pr" | "custom", string> = {
  project_default: "Board default",
  task_pr: "Task PR",
  devin: "Devin",
  github: "GitHub",
  history: "Recent",
  custom: "Custom",
};

interface MergedRepoOption {
  fullName: string;
  name: string;
  owner: string;
  source: DevinRepositoryOption["source"] | "task_pr" | "custom";
  description?: string | null;
  language?: string | null;
  isPrivate?: boolean;
}

export interface DevinRepoPickerProps {
  id?: string;
  label?: string;
  value: string[];
  onChange: (repos: string[]) => void;
  projectId?: string | null;
  integrationId?: string | null;
  suggestedRepos?: readonly string[];
  placeholder?: string;
  disabled?: boolean;
  compact?: boolean;
  includeUnfiltered?: boolean;
  onDefaultsLoaded?: (defaults: string[]) => void;
}

function normalizeRepoString(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\/(?:www\.)?github\.com\//i, "")
    .replace(/\.git$/i, "")
    .replace(/^\/+|\/+$/g, "");
}

function splitOwnerName(fullName: string): { owner: string; name: string } {
  const parts = fullName.split("/").filter(Boolean);
  return {
    owner: parts.length >= 2 ? (parts[0] ?? "") : "",
    name: parts.length >= 2 ? parts.slice(1).join("/") : fullName,
  };
}

export function DevinRepoPicker({
  id,
  label = "Target repositories (optional)",
  value,
  onChange,
  projectId,
  integrationId,
  suggestedRepos = [],
  placeholder = "Choose or search repositories…",
  disabled = false,
  compact = false,
  includeUnfiltered = false,
  onDefaultsLoaded,
}: DevinRepoPickerProps) {
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);

  const queryKey = [
    "devin",
    "repositories",
    projectId ?? "all",
    integrationId ?? "default",
    includeUnfiltered ? "unfiltered" : "filtered",
  ];
  const reposQuery = useQuery({
    queryKey,
    queryFn: () =>
      runApi((api) =>
        api.devin.listRepositories({
          query: {
            projectId: projectId ?? undefined,
            integrationId: integrationId ?? undefined,
            unfiltered: includeUnfiltered ? "1" : undefined,
          },
        }),
      ),
    staleTime: 60_000,
  });

  const onDefaultsLoadedRef = useRef(onDefaultsLoaded);
  onDefaultsLoadedRef.current = onDefaultsLoaded;

  const serverDefaults = reposQuery.data?.defaultRepos;
  useEffect(() => {
    if (serverDefaults && serverDefaults.length > 0 && onDefaultsLoadedRef.current) {
      onDefaultsLoadedRef.current([...serverDefaults]);
    }
  }, [serverDefaults]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      const fresh = await runApi((api) =>
        api.devin.listRepositories({
          query: {
            projectId: projectId ?? undefined,
            integrationId: integrationId ?? undefined,
            unfiltered: includeUnfiltered ? "1" : undefined,
            refresh: "1",
          },
        }),
      );
      queryClient.setQueryData(queryKey, fresh);
    } catch {
      // keep existing list
    } finally {
      setRefreshing(false);
    }
  };

  const isFilteredByBoard = Boolean(reposQuery.data?.filteredByBoard);

  const options = useMemo<MergedRepoOption[]>(() => {
    const byKey = new Map<string, MergedRepoOption>();

    const addOption = (opt: MergedRepoOption) => {
      const clean = normalizeRepoString(opt.fullName);
      if (!clean) return;
      const key = clean.toLowerCase();
      if (!byKey.has(key)) {
        byKey.set(key, { ...opt, fullName: clean });
      }
    };

    const serverItems = reposQuery.data?.items ?? [];
    const serverKeys = new Set(
      serverItems.map((i) => normalizeRepoString(i.fullName).toLowerCase()),
    );

    for (const raw of suggestedRepos) {
      const clean = normalizeRepoString(raw);
      if (!clean) continue;
      if (isFilteredByBoard && !serverKeys.has(clean.toLowerCase())) continue;
      const { owner, name } = splitOwnerName(clean);
      addOption({
        fullName: clean,
        name,
        owner,
        source: "task_pr",
        description: "Linked to this task",
      });
    }

    for (const item of serverItems) {
      addOption({
        fullName: item.fullName,
        name: item.name,
        owner: item.owner,
        source: item.source,
        description: item.description,
        language: item.language,
        isPrivate: item.isPrivate,
      });
    }

    for (const selected of value) {
      const clean = normalizeRepoString(selected);
      if (!clean) continue;
      const { owner, name } = splitOwnerName(clean);
      addOption({
        fullName: clean,
        name,
        owner,
        source: "custom",
      });
    }

    return Array.from(byKey.values());
  }, [reposQuery.data?.items, isFilteredByBoard, suggestedRepos, value]);

  const handleCreateCustom = (rawQuery: string) => {
    const parsed = rawQuery.split(",").map(normalizeRepoString).filter(Boolean);
    if (parsed.length === 0) return;
    const existingKeys = new Set(value.map((v) => v.toLowerCase()));
    const merged = [...value];
    for (const repo of parsed) {
      if (!existingKeys.has(repo.toLowerCase())) {
        existingKeys.add(repo.toLowerCase());
        merged.push(repo);
      }
    }
    onChange(merged);
  };

  return (
    <Combobox
      multiple
      disabled={disabled}
      autoHighlight
      value={value}
      onValueChange={(next) => {
        onChange(next.map(normalizeRepoString).filter(Boolean));
      }}
      itemToLabel={(v) => String(v)}
      status={reposQuery.isLoading ? "loading" : "idle"}
    >
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <ComboboxLabel
              htmlFor={id}
              className={`block font-semibold text-[var(--text-secondary)] truncate ${
                compact ? "text-[11px]" : "text-xs"
              }`}
            >
              {label}
            </ComboboxLabel>
            {isFilteredByBoard && (
              <span
                title="Only showing repositories filtered in this board's integration settings"
                className="shrink-0 rounded-full border border-[var(--accent-brand)]/30 bg-[var(--accent-brand-soft)] px-1.5 py-0.2 text-[10px] font-semibold text-[var(--accent-brand-text)]"
              >
                Board filter
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {value.length > 0 && (
              <button
                type="button"
                onClick={() => onChange([])}
                className="text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                Clear
              </button>
            )}
            <button
              type="button"
              disabled={refreshing || reposQuery.isFetching}
              onClick={() => void handleRefresh()}
              title="Refresh repository list from Devin & GitHub"
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent-brand-text)] hover:underline disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw
                className={`size-3 ${refreshing || reposQuery.isFetching ? "animate-spin" : ""}`}
                strokeWidth={2}
                aria-hidden="true"
              />
              Refresh
            </button>
          </div>
        </div>

        <div className="relative flex items-center gap-1 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-2 py-1 focus-within:border-[var(--accent-brand)] focus-within:ring-2 focus-within:ring-[var(--accent-brand)]/20 transition-colors">
          <ComboboxChips className="flex flex-1 min-w-0 flex-wrap items-center gap-1.5">
            <ComboboxValue>
              {(state) =>
                (state.value as string[]).map((repo) => (
                  <ComboboxChip
                    key={repo}
                    value={repo}
                    className="inline-flex max-w-full items-center gap-1 rounded-full border border-[var(--accent-brand)]/35 bg-[var(--accent-brand-soft)] pl-2 pr-1 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent-brand-text)]"
                  >
                    <GitBranch className="size-3 shrink-0 opacity-80" aria-hidden="true" />
                    <span className="truncate max-w-[220px]">{repo}</span>
                    <ComboboxChipRemove
                      value={repo}
                      aria-label={`Remove ${repo}`}
                      className="inline-flex size-4 shrink-0 items-center justify-center rounded-full hover:bg-rose-500/20 hover:text-rose-600 cursor-pointer"
                    >
                      <X className="size-2.5" aria-hidden="true" />
                    </ComboboxChipRemove>
                  </ComboboxChip>
                ))
              }
            </ComboboxValue>
            <ComboboxInput
              id={id}
              placeholder={
                value.length > 0
                  ? "Add another repo…"
                  : reposQuery.isLoading
                    ? "Loading repositories…"
                    : placeholder
              }
              className={`flex-1 min-w-[140px] bg-transparent px-1 py-1 text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${
                compact ? "text-sm sm:text-xs" : "text-sm"
              }`}
            />
          </ComboboxChips>

          <ComboboxTrigger
            aria-label="Toggle repository dropdown"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
          >
            <ChevronDown className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </ComboboxTrigger>
        </div>
      </div>

      <ComboboxContent
        side="bottom"
        align="start"
        sideOffset={6}
        collisionPadding={12}
        className="z-[80] m-0 max-h-[min(280px,var(--available-height))] min-w-[max(260px,var(--anchor-width))] overflow-y-auto overscroll-contain rounded-[12px] border border-[var(--border-default)] bg-[var(--surface-card)] p-1 text-[var(--text-primary)] shadow-[var(--shadow-border),0_12px_30px_-6px_rgba(15,23,42,0.18)] dark:shadow-[var(--shadow-border),0_14px_34px_-6px_rgba(0,0,0,0.58)] outline-none"
      >
        <ComboboxEmpty className="px-3 py-2.5 text-xs text-[var(--text-muted)]">
          {reposQuery.isLoading
            ? "Loading repositories from Devin & GitHub…"
            : reposQuery.data?.warning ||
              "No matching repositories. Type owner/repo and press Enter to add it."}
        </ComboboxEmpty>

        <ComboboxList className="space-y-0.5">
          {options.map((opt) => (
            <ComboboxItem
              key={opt.fullName}
              value={opt.fullName}
              label={opt.fullName}
              keywords={[
                opt.name,
                opt.owner,
                opt.description ?? "",
                opt.language ?? "",
                opt.source,
              ]}
              className="flex w-full items-center justify-between gap-2 rounded-[8px] px-2.5 py-2 text-xs cursor-pointer select-none outline-none transition-colors data-selected:bg-[var(--accent-brand-soft)] data-selected:text-[var(--accent-brand-text)] data-highlighted:bg-[var(--surface-hover)]"
            >
              <div className="min-w-0 flex-1 text-left">
                <div className="flex items-center gap-1.5 min-w-0">
                  <GitBranch
                    className="size-3.5 shrink-0 text-[var(--text-muted)]"
                    aria-hidden="true"
                  />
                  <span className="font-mono font-semibold truncate">{opt.fullName}</span>
                  {opt.isPrivate && (
                    <Lock
                      className="size-3 shrink-0 text-[var(--text-muted)]"
                      aria-label="Private repository"
                    />
                  )}
                </div>
                {(opt.description || opt.language) && (
                  <div className="mt-0.5 flex items-center gap-2 pl-5 text-[11px] text-[var(--text-muted)] truncate">
                    {opt.language && <span className="font-mono shrink-0">{opt.language}</span>}
                    {opt.description && <span className="truncate">{opt.description}</span>}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <span className="rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-muted)]">
                  {SOURCE_LABELS[opt.source]}
                </span>
                <ComboboxItemIndicator className="inline-flex size-4 items-center justify-center text-[var(--accent-brand)]">
                  <Check className="size-3.5" strokeWidth={2.25} aria-hidden="true" />
                </ComboboxItemIndicator>
              </div>
            </ComboboxItem>
          ))}

          <ComboboxCreate
            minLength={2}
            onCreate={(query) => handleCreateCustom(query)}
            className="flex w-full items-center gap-2 rounded-[8px] px-2.5 py-2 text-xs font-semibold text-[var(--accent-brand-text)] cursor-pointer select-none outline-none data-highlighted:bg-[var(--accent-brand-soft)]"
          >
            {(state) => (
              <>
                <Plus className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">Add custom repo &ldquo;{state.query.trim()}&rdquo;</span>
              </>
            )}
          </ComboboxCreate>
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}

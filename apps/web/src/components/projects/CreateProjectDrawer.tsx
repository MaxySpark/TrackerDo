import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { CommunicationProfile, ProjectKind, ProjectSummary } from "@trackerdo/api-contract";
import { ActionSpinner, MarbleButton } from "@trackerdo/ui";
import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@ui-sdk/react/drawer";
import { toast } from "@ui-sdk/react/toast";
import { Briefcase, FolderKanban, Rocket, Sparkles, Trash2, User, X } from "lucide-react";
import { useEffect, useState } from "react";
import { extractApiErrorMessage, runApi } from "../../lib/api-client.js";
import { useProjectScope } from "../../lib/project-scope.js";

const COLOR_SWATCHES = [
  "#6647f0",
  "#0091ff",
  "#10b981",
  "#f59e0b",
  "#ef4444",
  "#ec4899",
  "#0ea5e9",
  "#6366f1",
];

const TEMPLATES: Array<{
  id: string;
  label: string;
  name: string;
  kind: ProjectKind;
  color: string;
  communicationProfile: CommunicationProfile;
  aiBrief: string;
  columnLabels: { todo: string; in_progress: string; in_review: string; done: string };
}> = [
  {
    id: "office",
    label: "Office Work",
    name: "Office Work",
    kind: "office",
    color: "#0091ff",
    communicationProfile: "office_standup",
    aiBrief:
      "Primary engineering role. Focus standups on Jira sprint tickets, GitHub PRs, reviews, and production reliability.",
    columnLabels: {
      todo: "Backlog",
      in_progress: "In Sprint",
      in_review: "PR Review",
      done: "Shipped",
    },
  },
  {
    id: "freelance",
    label: "Freelance Client",
    name: "Freelance — Client",
    kind: "freelance",
    color: "#10b981",
    communicationProfile: "client_update",
    aiBrief:
      "External client engagement. Keep client digests outcome-focused with clear milestones, billable hours, and next deliverables.",
    columnLabels: {
      todo: "Scoped",
      in_progress: "Building",
      in_review: "Client QA",
      done: "Delivered",
    },
  },
  {
    id: "hobby",
    label: "Hobby Lab",
    name: "Hobby Lab",
    kind: "hobby",
    color: "#6647f0",
    communicationProfile: "devlog",
    aiBrief:
      "Personal indie / weekend side project. Optimize for fast resume notes, creative momentum, and build-in-public devlogs.",
    columnLabels: {
      todo: "Ideas",
      in_progress: "Hacking",
      in_review: "Polishing",
      done: "Launched",
    },
  },
  {
    id: "personal",
    label: "Personal / Life",
    name: "Personal",
    kind: "personal",
    color: "#f59e0b",
    communicationProfile: "async_handoff",
    aiBrief: "Personal tasks, errands, learning goals, and life admin.",
    columnLabels: { todo: "To Do", in_progress: "Doing", in_review: "Waiting", done: "Done" },
  },
];

const KIND_OPTIONS: Array<{ value: ProjectKind; label: string; icon: typeof Briefcase }> = [
  { value: "office", label: "Work / Office", icon: Briefcase },
  { value: "freelance", label: "Freelance", icon: FolderKanban },
  { value: "hobby", label: "Hobby / Indie", icon: Rocket },
  { value: "personal", label: "Personal", icon: User },
  { value: "custom", label: "Custom", icon: Sparkles },
];

const PROFILE_OPTIONS: Array<{ value: CommunicationProfile; label: string; hint: string }> = [
  {
    value: "office_standup",
    label: "Office Standup",
    hint: "Crisp ticket/PR standup for your team",
  },
  { value: "client_update", label: "Client Digest", hint: "Polished milestones & billable hours" },
  { value: "devlog", label: "Indie Devlog", hint: "Build-in-public release highlights" },
  { value: "async_handoff", label: "Async Handoff", hint: "Clear state & next-step resume notes" },
];

export function CreateProjectDrawer() {
  const queryClient = useQueryClient();
  const { drawerState, closeProjectDrawer, setScope, projects, scope } = useProjectScope();

  const isOpen = Boolean(drawerState);
  const editingProject: ProjectSummary | undefined =
    drawerState?.mode === "edit" ? drawerState.project : undefined;

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [kind, setKind] = useState<ProjectKind>("office");
  const [color, setColor] = useState("#6647f0");
  const [communicationProfile, setCommunicationProfile] =
    useState<CommunicationProfile>("office_standup");
  const [aiBrief, setAiBrief] = useState("");
  const [voiceAliasesRaw, setVoiceAliasesRaw] = useState("");
  const [colTodo, setColTodo] = useState("");
  const [colInProgress, setColInProgress] = useState("");
  const [colInReview, setColInReview] = useState("");
  const [colDone, setColDone] = useState("");
  const [isDefault, setIsDefault] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setConfirmDelete(false);
    if (editingProject) {
      setName(editingProject.name);
      setDescription(editingProject.description);
      setKind(editingProject.kind);
      setColor(editingProject.color);
      setCommunicationProfile(editingProject.communicationProfile);
      setAiBrief(editingProject.aiBrief);
      setVoiceAliasesRaw(editingProject.voiceAliases.join(", "));
      setColTodo(editingProject.columnLabels.todo ?? "");
      setColInProgress(editingProject.columnLabels.in_progress ?? "");
      setColInReview(editingProject.columnLabels.in_review ?? "");
      setColDone(editingProject.columnLabels.done ?? "");
      setIsDefault(editingProject.isDefault);
    } else if (isOpen) {
      setName("");
      setDescription("");
      setKind("office");
      setColor("#6647f0");
      setCommunicationProfile("office_standup");
      setAiBrief("");
      setVoiceAliasesRaw("");
      setColTodo("");
      setColInProgress("");
      setColInReview("");
      setColDone("");
      setIsDefault(false);
    }
  }, [editingProject, isOpen]);

  const applyTemplate = (tpl: (typeof TEMPLATES)[number]) => {
    setName(tpl.name);
    setKind(tpl.kind);
    setColor(tpl.color);
    setCommunicationProfile(tpl.communicationProfile);
    setAiBrief(tpl.aiBrief);
    setColTodo(tpl.columnLabels.todo);
    setColInProgress(tpl.columnLabels.in_progress);
    setColInReview(tpl.columnLabels.in_review);
    setColDone(tpl.columnLabels.done);
  };

  const invalidateAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["projects"] }),
      queryClient.invalidateQueries({ queryKey: ["tasks"] }),
      queryClient.invalidateQueries({ queryKey: ["integrations"] }),
    ]);
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      const cleanName = name.trim();
      if (!cleanName) throw new Error("Board name is required.");
      const voiceAliases = voiceAliasesRaw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const columnLabels = {
        ...(colTodo.trim() ? { todo: colTodo.trim() } : {}),
        ...(colInProgress.trim() ? { in_progress: colInProgress.trim() } : {}),
        ...(colInReview.trim() ? { in_review: colInReview.trim() } : {}),
        ...(colDone.trim() ? { done: colDone.trim() } : {}),
      };

      if (editingProject) {
        return runApi((api) =>
          api.projects.update({
            params: { id: editingProject.id },
            payload: {
              name: cleanName,
              description: description.trim(),
              kind,
              color,
              communicationProfile,
              aiBrief: aiBrief.trim(),
              columnLabels,
              voiceAliases,
              isDefault: isDefault || undefined,
            },
          }),
        );
      }

      return runApi((api) =>
        api.projects.create({
          payload: {
            name: cleanName,
            description: description.trim(),
            kind,
            color,
            communicationProfile,
            aiBrief: aiBrief.trim(),
            columnLabels,
            voiceAliases,
            isDefault,
          },
        }),
      );
    },
    onSuccess: async (saved) => {
      await invalidateAll();
      toast.success(
        editingProject
          ? `Updated "${saved.project.name}"`
          : `Created board "${saved.project.name}"`,
      );
      if (!editingProject) {
        setScope(saved.project.id);
      }
      closeProjectDrawer();
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "Could not save project board"));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      if (!editingProject) throw new Error("No board selected");
      return runApi((api) => api.projects.remove({ params: { id: editingProject.id } }));
    },
    onSuccess: async (res) => {
      await invalidateAll();
      if (editingProject && scope === editingProject.id) {
        setScope("all");
      }
      toast.success(
        res.movedTasksToProjectId
          ? "Board deleted · its tasks were safely moved to your Default Board"
          : "Board deleted",
      );
      closeProjectDrawer();
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "Could not delete project board"));
    },
  });

  return (
    <Drawer
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) closeProjectDrawer();
      }}
      side="right"
    >
      <DrawerBackdrop className="fixed inset-0 z-40 bg-black/45 backdrop-blur-[2px]" />
      <DrawerContent className="fixed inset-y-0 right-0 z-50 w-[min(500px,95vw)] h-dvh bg-[var(--surface-card)] border-l border-[var(--border-default)] flex flex-col shadow-2xl overscroll-contain">
        {/* Header */}
        <div className="shrink-0 px-5 py-4 border-b border-[var(--border-subtle)] flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span
                className="size-2.5 rounded-full shrink-0"
                style={{ backgroundColor: color }}
                aria-hidden="true"
              />
              <DrawerTitle className="text-base font-bold text-[var(--text-primary)] truncate">
                {editingProject ? `Edit Board · ${editingProject.name}` : "New Project / Board"}
              </DrawerTitle>
            </div>
            <DrawerDescription className="text-xs text-[var(--text-muted)] mt-1">
              {editingProject?.isDefault
                ? "This is your Default Board — rename it anytime (e.g. Office Work) with zero data loss."
                : "Isolate tasks, filtered integrations, Devin orgs, AI Brain context, and updates per project."}
            </DrawerDescription>
          </div>
          <DrawerClose
            aria-label="Close board drawer"
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </DrawerClose>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-4 space-y-5">
          {!editingProject && (
            <div className="space-y-2">
              <div className="mono-label">Starter Templates</div>
              <div className="grid grid-cols-2 gap-2">
                {TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => applyTemplate(tpl)}
                    className="flex items-center gap-2 rounded-[10px] border border-transparent bg-[var(--surface-subtle)] shadow-[var(--shadow-border)] px-3 py-2 text-left text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                  >
                    <span
                      className="size-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: tpl.color }}
                      aria-hidden="true"
                    />
                    <span className="truncate">{tpl.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Name & Color */}
          <div className="space-y-3">
            <div>
              <label
                htmlFor="proj-name"
                className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5"
              >
                Board Name
              </label>
              <input
                id="proj-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Office Work, Freelancing — Acme, Hobby Lab"
                className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-brand)]/40"
              />
            </div>

            <div>
              <span className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5">
                Accent Color
              </span>
              <div className="flex items-center gap-2 flex-wrap">
                {COLOR_SWATCHES.map((swatch) => (
                  <button
                    key={swatch}
                    type="button"
                    aria-label={`Select color ${swatch}`}
                    aria-pressed={color === swatch}
                    onClick={() => setColor(swatch)}
                    className={`size-7 rounded-full transition-transform cursor-pointer ${
                      color === swatch
                        ? "ring-2 ring-offset-2 ring-offset-[var(--surface-card)] ring-[var(--text-primary)] scale-105"
                        : "opacity-80 hover:opacity-100"
                    }`}
                    style={{ backgroundColor: swatch }}
                  />
                ))}
              </div>
            </div>

            <div>
              <label
                htmlFor="proj-desc"
                className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5"
              >
                Short Description (optional)
              </label>
              <input
                id="proj-desc"
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What lives on this board?"
                className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-brand)]/40"
              />
            </div>
          </div>

          {/* Board Kind */}
          <div className="space-y-1.5">
            <span className="block text-xs font-semibold text-[var(--text-secondary)]">
              Board Type
            </span>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
              {KIND_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const active = kind === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setKind(opt.value)}
                    className={`flex items-center gap-1.5 rounded-[8px] border px-2.5 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                      active
                        ? "border-[var(--accent-brand)] bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                        : "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <Icon className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                    <span className="truncate">{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Communication Profile */}
          <div className="space-y-1.5">
            <span className="block text-xs font-semibold text-[var(--text-secondary)]">
              Default Communication Style
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {PROFILE_OPTIONS.map((opt) => {
                const active = communicationProfile === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setCommunicationProfile(opt.value)}
                    className={`rounded-[10px] border p-2.5 text-left transition-colors cursor-pointer ${
                      active
                        ? "border-[var(--accent-brand)] bg-[var(--accent-brand-soft)]"
                        : "border-[var(--border-default)] bg-[var(--surface-subtle)] hover:bg-[var(--surface-hover)]"
                    }`}
                  >
                    <div
                      className={`text-xs font-semibold ${
                        active ? "text-[var(--accent-brand-text)]" : "text-[var(--text-primary)]"
                      }`}
                    >
                      {opt.label}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] mt-0.5">{opt.hint}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* AI Brain & Devin Context Brief */}
          <div>
            <label
              htmlFor="proj-ai-brief"
              className="block text-xs font-semibold text-[var(--text-secondary)] mb-1"
            >
              AI Brain & Devin Context Brief
            </label>
            <p className="text-[11px] text-[var(--text-muted)] mb-1.5">
              Injected automatically into AI Brain answers, project update drafts, and Devin prompts
              whenever you are working inside this board.
            </p>
            <textarea
              id="proj-ai-brief"
              rows={3}
              value={aiBrief}
              onChange={(e) => setAiBrief(e.target.value)}
              placeholder="e.g. Stack: Cloudflare Workers + Drizzle D1. Client prefers weekly Friday summaries with hours and business impact."
              className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-brand)]/40"
            />
          </div>

          {/* Optional Custom Kanban Column Labels */}
          <div className="space-y-1.5">
            <span className="block text-xs font-semibold text-[var(--text-secondary)]">
              Custom Kanban Column Names (optional)
            </span>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={colTodo}
                onChange={(e) => setColTodo(e.target.value)}
                placeholder="To Do (e.g. Ideas)"
                className="rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
              />
              <input
                type="text"
                value={colInProgress}
                onChange={(e) => setColInProgress(e.target.value)}
                placeholder="In Progress (e.g. Hacking)"
                className="rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
              />
              <input
                type="text"
                value={colInReview}
                onChange={(e) => setColInReview(e.target.value)}
                placeholder="In Review (e.g. Client QA)"
                className="rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
              />
              <input
                type="text"
                value={colDone}
                onChange={(e) => setColDone(e.target.value)}
                placeholder="Done (e.g. Shipped)"
                className="rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
              />
            </div>
          </div>

          {/* Voice / Slack Routing Aliases */}
          <div>
            <label
              htmlFor="proj-aliases"
              className="block text-xs font-semibold text-[var(--text-secondary)] mb-1"
            >
              Slack & Alexa Aliases (comma-separated)
            </label>
            <input
              id="proj-aliases"
              type="text"
              value={voiceAliasesRaw}
              onChange={(e) => setVoiceAliasesRaw(e.target.value)}
              placeholder="e.g. work, dayjob, acme"
              className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-3 py-1.5 text-xs text-[var(--text-primary)]"
            />
          </div>

          {/* Make Default */}
          <label className="flex items-start gap-2.5 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-3 cursor-pointer">
            <input
              type="checkbox"
              checked={isDefault}
              disabled={editingProject?.isDefault}
              onChange={(e) => setIsDefault(e.target.checked)}
              className="mt-0.5 rounded border-[var(--border-strong)]"
            />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[var(--text-primary)]">Default Board</div>
              <div className="text-[11px] text-[var(--text-muted)]">
                New tasks without an explicit board and legacy synced items automatically land here.
              </div>
            </div>
          </label>

          {/* Safe Delete (only when editing and > 1 board exists) */}
          {editingProject && projects.length > 1 && (
            <div className="rounded-[10px] border border-rose-500/25 bg-rose-500/5 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-rose-700 dark:text-rose-300">
                    Delete Board
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Zero data loss: all tasks on this board are automatically moved to your Default
                    Board.
                  </div>
                </div>
                {!confirmDelete ? (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="inline-flex items-center gap-1 rounded-[8px] border border-rose-500/30 px-2.5 py-1.5 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 cursor-pointer shrink-0"
                  >
                    <Trash2 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    Delete
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={deleteMutation.isPending}
                    onClick={() => deleteMutation.mutate()}
                    className="inline-flex items-center gap-1.5 rounded-[8px] bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-60 cursor-pointer shrink-0"
                  >
                    {deleteMutation.isPending && <ActionSpinner size="sm" />}
                    Confirm Delete
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="shrink-0 px-5 py-3.5 border-t border-[var(--border-subtle)] bg-[var(--surface-sidebar-footer)] flex items-center justify-end gap-2">
          <MarbleButton variant="outline" size="sm" onClick={closeProjectDrawer}>
            Cancel
          </MarbleButton>
          <MarbleButton
            variant="primary"
            size="sm"
            disabled={saveMutation.isPending || !name.trim()}
            onClick={() => saveMutation.mutate()}
          >
            {saveMutation.isPending && <ActionSpinner size="sm" />}
            <span>{editingProject ? "Save Board" : "Create Board"}</span>
          </MarbleButton>
        </div>
      </DrawerContent>
    </Drawer>
  );
}

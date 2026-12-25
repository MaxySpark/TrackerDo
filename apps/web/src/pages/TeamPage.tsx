import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Mood } from "@trackerdo/api-contract";
import {
  EmptyStateCard,
  MarbleButton,
  MarbleCard,
  MarbleDatePicker,
  StatusPill,
} from "@trackerdo/ui";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { Textarea } from "@ui-sdk/react/textarea";
import { toast } from "@ui-sdk/react/toast";
import {
  BarChart2,
  CheckCircle2,
  ExternalLink,
  Headphones,
  Lock,
  MessageSquare,
  Plus,
  Send,
  ShieldCheck,
  UserPlus,
  Users,
} from "lucide-react";
import { type FormEvent, useState } from "react";
import { trackEvent } from "../lib/analytics.js";
import { runApi } from "../lib/api-client.js";
import { API_BASE_URL } from "../lib/auth-client.js";
import { useWebMcpPageContext, useWebMcpTools } from "../lib/webmcp/index.js";

const INPUT_CLASS =
  "w-full h-10 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)] focus:ring-2 focus:ring-[var(--accent-brand)]/20";

const TEXTAREA_CLASS =
  "w-full rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] p-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)] focus:ring-2 focus:ring-[var(--accent-brand)]/20";

function sourceBadgeTone(source: "web" | "slack" | "teams"): "mint" | "violet" | "blue" {
  if (source === "slack") return "violet";
  if (source === "teams") return "blue";
  return "mint";
}

export function TeamPage() {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState("feed");

  // Workspace setup form
  const [orgName, setOrgName] = useState("");

  // Quick Team Feed composer
  const [feedSummary, setFeedSummary] = useState("");
  const [feedHours, setFeedHours] = useState("7.5");
  const [feedMood, setFeedMood] = useState<Mood>("good");

  // Pulse Survey creator
  const [surveyQuestion, setSurveyQuestion] = useState("");
  const [surveyOptionsRaw, setSurveyOptionsRaw] = useState("Smooth, Steady, Blocked");

  // Member add + Private manager note forms
  const [memberEmail, setMemberEmail] = useState("");
  const [memberRole, setMemberRole] = useState<"member" | "manager" | "admin">("member");
  const [subjectUserId, setSubjectUserId] = useState("");
  const [noteDate, setNoteDate] = useState("");
  const [noteBody, setNoteBody] = useState("");
  const [teamPlaylistUrl, setTeamPlaylistUrl] = useState("");

  const workspaceQuery = useQuery({
    queryKey: ["team-workspace"],
    queryFn: () => runApi((api) => api.team.workspace()),
  });

  const org = workspaceQuery.data?.organization ?? null;
  const role = workspaceQuery.data?.role ?? "member";
  const isManager = role === "owner" || role === "admin" || role === "manager";
  const members = workspaceQuery.data?.members ?? [];

  const feedQuery = useQuery({
    queryKey: ["team-feed"],
    enabled: Boolean(org),
    queryFn: () => runApi((api) => api.team.feed()),
  });

  const surveysQuery = useQuery({
    queryKey: ["team-surveys"],
    enabled: Boolean(org),
    queryFn: () => runApi((api) => api.team.surveys()),
  });

  const notesQuery = useQuery({
    queryKey: ["team-manager-notes"],
    enabled: Boolean(org) && isManager,
    queryFn: () => runApi((api) => api.team.listManagerNotes()),
  });

  const teamVibesQuery = useQuery({
    queryKey: ["spotify", "team-vibes"],
    enabled: Boolean(org),
    refetchInterval: 30_000,
    queryFn: () => runApi((api) => api.spotify.teamVibes()),
  });

  const setTeamPlaylistMutation = useMutation({
    mutationFn: (spotifyUrl: string | null) =>
      runApi((api) => api.spotify.setTeamPlaylist({ payload: { spotifyUrl } })),
    onSuccess: () => {
      setTeamPlaylistUrl("");
      void queryClient.invalidateQueries({ queryKey: ["spotify", "team-vibes"] });
      toast.success("Team Focus Playlist updated");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not update team playlist");
    },
  });

  const createOrgMutation = useMutation({
    mutationFn: (name: string) => runApi((api) => api.team.createWorkspace({ payload: { name } })),
    onSuccess: (created) => {
      trackEvent("team_org_created", {});
      toast.success(`Team workspace "${created.organization?.name}" created`);
      setOrgName("");
      void queryClient.invalidateQueries({ queryKey: ["team-workspace"] });
      void queryClient.invalidateQueries({ queryKey: ["team-feed"] });
      void queryClient.invalidateQueries({ queryKey: ["team-surveys"] });
      void queryClient.invalidateQueries({ queryKey: ["team-manager-notes"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not create workspace");
    },
  });

  const postFeedMutation = useMutation({
    mutationFn: () =>
      runApi((api) =>
        api.team.postFeed({
          payload: {
            summary: feedSummary.trim(),
            hoursLogged: Number.parseFloat(feedHours) || 0,
            mood: feedMood,
          },
        }),
      ),
    onSuccess: () => {
      toast.success("Update posted to Team Feed");
      setFeedSummary("");
      void queryClient.invalidateQueries({ queryKey: ["team-feed"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not post update");
    },
  });

  const createSurveyMutation = useMutation({
    mutationFn: () =>
      runApi((api) =>
        api.team.createSurvey({
          payload: {
            question: surveyQuestion.trim(),
            options: surveyOptionsRaw
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean),
          },
        }),
      ),
    onSuccess: () => {
      toast.success("Pulse survey published");
      setSurveyQuestion("");
      void queryClient.invalidateQueries({ queryKey: ["team-surveys"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not publish survey");
    },
  });

  const voteMutation = useMutation({
    mutationFn: ({ surveyId, optionId }: { surveyId: string; optionId: string }) =>
      runApi((api) =>
        api.team.voteSurvey({
          params: { id: surveyId },
          payload: { optionId },
        }),
      ),
    onSuccess: () => {
      toast.success("Vote recorded");
      void queryClient.invalidateQueries({ queryKey: ["team-surveys"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not submit vote");
    },
  });

  const addMemberMutation = useMutation({
    mutationFn: () =>
      runApi((api) =>
        api.team.addMember({
          payload: { email: memberEmail.trim(), role: memberRole },
        }),
      ),
    onSuccess: (added) => {
      toast.success(`${added.name} added as ${added.role}`);
      setMemberEmail("");
      void queryClient.invalidateQueries({ queryKey: ["team-workspace"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not add teammate");
    },
  });

  const createNoteMutation = useMutation({
    mutationFn: () => {
      const targetId = subjectUserId || members[0]?.userId || "";
      return runApi((api) =>
        api.team.createManagerNote({
          payload: {
            subjectUserId: targetId,
            note: noteBody.trim(),
            worklogDate: noteDate.trim() || null,
          },
        }),
      );
    },
    onSuccess: () => {
      toast.success("Private evaluation note saved");
      setNoteBody("");
      setNoteDate("");
      void queryClient.invalidateQueries({ queryKey: ["team-manager-notes"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not save manager note");
    },
  });

  const handleCreateOrg = (e: FormEvent) => {
    e.preventDefault();
    if (orgName.trim().length < 2) return;
    createOrgMutation.mutate(orgName.trim());
  };

  useWebMcpPageContext("/team", "Team Hub", {
    hasWorkspace: Boolean(org),
    organizationName: org?.name ?? null,
    role,
    activeTab,
    membersCount: members.length,
    feedCount: feedQuery.data?.length ?? 0,
    surveysCount: surveysQuery.data?.length ?? 0,
  });

  useWebMcpTools("page-team", [
    {
      name: "trackerdo_team_get_workspace",
      title: "Get Team Workspace",
      description:
        "Returns the current Team workspace info, role, members, Team Feed entries, Pulse Surveys, Team Listening Room vibes, and (for managers) Manager Notes.",
      category: "team",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: () => ({
        organization: org,
        role,
        isManager,
        activeTab,
        members,
        feed: feedQuery.data ?? [],
        surveys: surveysQuery.data ?? [],
        teamVibes: teamVibesQuery.data ?? null,
        managerNotes: isManager ? (notesQuery.data ?? []) : null,
      }),
    },
    {
      name: "trackerdo_team_switch_tab",
      title: "Switch Team Hub Tab",
      description: "Switches between feed, surveys, and notes tabs on Team Hub.",
      category: "team",
      annotations: { idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          tab: { type: "string", enum: ["feed", "surveys", "notes"] },
        },
        required: ["tab"],
        additionalProperties: false,
      },
      execute: (args) => {
        const next = String(args.tab);
        setActiveTab(next);
        return { ok: true, tab: next };
      },
    },
    {
      name: "trackerdo_team_create_workspace",
      title: "Create Team Workspace",
      description: "Creates a new Team organization workspace if none exists yet.",
      category: "team",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Organization name (min 2 chars)" },
        },
        required: ["name"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const trimmed = String(args.name ?? "").trim();
        if (trimmed.length < 2) throw new Error("Workspace name must be at least 2 characters.");
        return await createOrgMutation.mutateAsync(trimmed);
      },
    },
    {
      name: "trackerdo_team_post_feed",
      title: "Post to Team Feed",
      description: "Posts a daily async standup update to the Team Feed.",
      category: "team",
      inputSchema: {
        type: "object",
        properties: {
          summary: { type: "string" },
          hoursLogged: { type: "number", minimum: 0, maximum: 24, default: 7.5 },
          mood: {
            type: "string",
            enum: ["energized", "good", "steady", "tired", "blocked"],
            default: "good",
          },
        },
        required: ["summary"],
        additionalProperties: false,
      },
      execute: async (args) => {
        setActiveTab("feed");
        const created = await runApi((api) =>
          api.team.postFeed({
            payload: {
              summary: String(args.summary).trim(),
              hoursLogged: typeof args.hoursLogged === "number" ? args.hoursLogged : 7.5,
              mood: (args.mood as Mood | undefined) ?? "good",
            },
          }),
        );
        await queryClient.invalidateQueries({ queryKey: ["team-feed"] });
        toast.success("Update posted to Team Feed");
        return created;
      },
    },
    {
      name: "trackerdo_team_create_survey",
      title: "Create Pulse Survey",
      description: "Publishes a new Team Pulse Survey with question and answer options.",
      category: "team",
      inputSchema: {
        type: "object",
        properties: {
          question: { type: "string" },
          options: { type: "array", items: { type: "string" } },
        },
        required: ["question", "options"],
        additionalProperties: false,
      },
      execute: async (args) => {
        setActiveTab("surveys");
        const options = Array.isArray(args.options)
          ? args.options.map((o) => String(o).trim()).filter(Boolean)
          : [];
        if (options.length < 2) throw new Error("Provide at least 2 survey options.");
        const created = await runApi((api) =>
          api.team.createSurvey({
            payload: { question: String(args.question).trim(), options },
          }),
        );
        await queryClient.invalidateQueries({ queryKey: ["team-surveys"] });
        toast.success("Pulse survey published");
        return created;
      },
    },
    {
      name: "trackerdo_team_vote_survey",
      title: "Vote on Pulse Survey",
      description: "Records a vote on an active Team Pulse Survey.",
      category: "team",
      inputSchema: {
        type: "object",
        properties: {
          surveyId: { type: "string" },
          optionId: { type: "string" },
        },
        required: ["surveyId", "optionId"],
        additionalProperties: false,
      },
      execute: async (args) => {
        return await voteMutation.mutateAsync({
          surveyId: String(args.surveyId),
          optionId: String(args.optionId),
        });
      },
    },
    {
      name: "trackerdo_team_add_member",
      title: "Add Team Member",
      description: "Adds a teammate by email to the team organization (requires confirmation).",
      category: "team",
      annotations: { consequentialHint: true },
      confirmMessage: (args) =>
        `Add ${String(args.email)} to ${org?.name ?? "your team"} as ${String(args.role ?? "member")}?`,
      inputSchema: {
        type: "object",
        properties: {
          email: { type: "string" },
          role: { type: "string", enum: ["member", "manager", "admin"], default: "member" },
        },
        required: ["email"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const added = await runApi((api) =>
          api.team.addMember({
            payload: {
              email: String(args.email).trim(),
              role: (args.role as "member" | "manager" | "admin" | undefined) ?? "member",
            },
          }),
        );
        await queryClient.invalidateQueries({ queryKey: ["team-workspace"] });
        toast.success(`${added.name} added as ${added.role}`);
        return added;
      },
    },
    {
      name: "trackerdo_team_create_manager_note",
      title: "Create Private Manager Note",
      description: "Saves a private RBAC manager evaluation note for a team member.",
      category: "team",
      inputSchema: {
        type: "object",
        properties: {
          subjectUserId: { type: "string" },
          note: { type: "string" },
          worklogDate: { type: "string", description: "Optional YYYY-MM-DD reference date" },
        },
        required: ["subjectUserId", "note"],
        additionalProperties: false,
      },
      execute: async (args) => {
        setActiveTab("notes");
        const created = await runApi((api) =>
          api.team.createManagerNote({
            payload: {
              subjectUserId: String(args.subjectUserId),
              note: String(args.note).trim(),
              worklogDate:
                typeof args.worklogDate === "string" ? args.worklogDate.trim() || null : null,
            },
          }),
        );
        await queryClient.invalidateQueries({ queryKey: ["team-manager-notes"] });
        toast.success("Private evaluation note saved");
        return created;
      },
    },
    {
      name: "trackerdo_team_set_playlist",
      title: "Set Team Focus Spotify Playlist",
      description: "Updates or clears the shared Team Focus Spotify Playlist URL.",
      category: "team",
      inputSchema: {
        type: "object",
        properties: {
          spotifyUrl: { type: "string", description: "Spotify playlist URL (or empty to clear)" },
        },
        additionalProperties: false,
      },
      execute: async (args) => {
        const url =
          typeof args.spotifyUrl === "string" && args.spotifyUrl.trim()
            ? args.spotifyUrl.trim()
            : null;
        return await setTeamPlaylistMutation.mutateAsync(url);
      },
    },
  ]);

  if (workspaceQuery.isLoading) {
    return (
      <div className="space-y-4">
        <div className="mono-label">TEAM HUB</div>
        <MarbleCard variant="mist" padding="lg">
          <p className="text-sm text-[var(--text-secondary)]">Loading team workspace…</p>
        </MarbleCard>
      </div>
    );
  }

  if (!org) {
    return (
      <div className="space-y-5">
        <EmptyStateCard
          icon={<Users className="h-5 w-5 text-[var(--accent-brand)]" aria-hidden="true" />}
          eyebrow="TEAM WORKSPACE"
          title="Launch your team workspace"
          description="Create an organization to unlock Team Feed, Pulse Surveys, and Manager Notes."
          primaryAction={
            <form
              onSubmit={handleCreateOrg}
              className="flex flex-col sm:flex-row gap-2.5 w-full max-w-md pt-2"
            >
              <Field name="org-name" className="flex-1">
                <FieldLabel className="sr-only">Workspace name</FieldLabel>
                <Input
                  placeholder="e.g. Platform Engineering"
                  value={orgName}
                  onValueChange={setOrgName}
                  className={INPUT_CLASS}
                />
              </Field>
              <MarbleButton
                type="submit"
                variant="primary"
                loading={createOrgMutation.isPending}
                disabled={orgName.trim().length < 2}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                {createOrgMutation.isPending ? "Creating…" : "Create Team"}
              </MarbleButton>
            </form>
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-base font-bold tracking-[-0.02em] text-[var(--text-primary)]">
            {org.name}
          </span>
          <span className="rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2.5 py-0.5 font-mono text-[11px] font-medium text-[var(--text-muted)]">
            {org.slug}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <StatusPill tone="violet">ROLE: {role.toUpperCase()}</StatusPill>
          <StatusPill tone="neutral">{members.length} MEMBERS</StatusPill>
        </div>
      </div>

      <Tabs
        value={activeTab}
        onValueChange={(value) => {
          if (value) setActiveTab(value);
        }}
        className="space-y-5"
      >
        {/* Concentric: 7px inner + 4px padding + 1px border = 12px */}
        <TabsList className="inline-flex max-w-full flex-nowrap overflow-x-auto no-scrollbar gap-1 rounded-[12px] bg-[var(--surface-muted)] p-1 border border-[var(--border-default)]">
          <TabsTab
            value="feed"
            className="shrink-0 whitespace-nowrap rounded-[7px] border border-transparent px-3.5 py-2 sm:py-1.5 text-xs font-semibold text-[var(--text-secondary)] data-[selected]:bg-[var(--surface-card)] data-[selected]:text-[var(--text-primary)] data-[selected]:shadow-[var(--shadow-border)] transition-colors cursor-pointer"
          >
            Team Feed ({feedQuery.data?.length ?? 0})
          </TabsTab>
          <TabsTab
            value="surveys"
            className="shrink-0 whitespace-nowrap rounded-[7px] border border-transparent px-3.5 py-2 sm:py-1.5 text-xs font-semibold text-[var(--text-secondary)] data-[selected]:bg-[var(--surface-card)] data-[selected]:text-[var(--text-primary)] data-[selected]:shadow-[var(--shadow-border)] transition-colors cursor-pointer"
          >
            Pulse Surveys ({surveysQuery.data?.length ?? 0})
          </TabsTab>
          <TabsTab
            value="notes"
            className="shrink-0 whitespace-nowrap rounded-[7px] border border-transparent px-3.5 py-2 sm:py-1.5 text-xs font-semibold text-[var(--text-secondary)] data-[selected]:bg-[var(--surface-card)] data-[selected]:text-[var(--text-primary)] data-[selected]:shadow-[var(--shadow-border)] transition-colors cursor-pointer"
          >
            Manager Notes {isManager ? `(${notesQuery.data?.length ?? 0})` : "(Managers)"}
          </TabsTab>
        </TabsList>

        <TabsPanel value="feed" className="space-y-4">
          {/* Compact Team Listening Room */}
          <MarbleCard variant="white" padding="md" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="inline-flex size-7 items-center justify-center rounded-[8px] bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                  <Headphones
                    className="size-4"
                    strokeWidth={2}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                </span>
                <div>
                  <div className="mono-label">TEAM LISTENING ROOM</div>
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    Opt-in live vibes &amp; shared team focus playlist
                  </div>
                </div>
              </div>
              {teamVibesQuery.data?.teamPlaylist && (
                <a
                  href={teamVibesQuery.data.teamPlaylist.openUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2.5 py-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/18 transition-colors"
                >
                  <span>Open · {teamVibesQuery.data.teamPlaylist.title}</span>
                  <ExternalLink
                    className="size-3 rtl:-scale-x-100"
                    strokeWidth={2}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                </a>
              )}
            </div>

            {(teamVibesQuery.data?.vibes ?? []).length > 0 && (
              <div className="flex flex-wrap gap-2">
                {(teamVibesQuery.data?.vibes ?? []).map((v) => (
                  <div
                    key={v.userId}
                    className="inline-flex items-center gap-2 rounded-[10px] border border-transparent bg-[var(--surface-subtle)] shadow-[var(--shadow-border)] px-2.5 py-1.5 text-xs"
                  >
                    {v.albumImageUrl ? (
                      <img
                        src={v.albumImageUrl}
                        alt={v.trackName}
                        width={24}
                        height={24}
                        className="size-6 rounded-[5px] object-cover outline outline-1 -outline-offset-1 outline-[var(--image-outline)]"
                      />
                    ) : (
                      <span className="size-2 rounded-full bg-emerald-500" aria-hidden="true" />
                    )}
                    <span className="font-semibold text-[var(--text-primary)]">{v.userName}</span>
                    <span className="text-[var(--text-secondary)] truncate max-w-[180px]">
                      {v.trackName} · {v.artists}
                    </span>
                    {v.externalUrl && (
                      <a
                        href={v.externalUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Open ${v.trackName} in Spotify`}
                        className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      >
                        <ExternalLink
                          className="size-3 rtl:-scale-x-100"
                          strokeWidth={1.5}
                          absoluteStrokeWidth
                          aria-hidden="true"
                        />
                      </a>
                    )}
                  </div>
                ))}
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!teamPlaylistUrl.trim()) return;
                setTeamPlaylistMutation.mutate(teamPlaylistUrl.trim());
              }}
              className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
            >
              <Input
                aria-label="Shared team Spotify playlist URL"
                placeholder="Paste a Spotify playlist URL for the whole team…"
                value={teamPlaylistUrl}
                onChange={(e) => setTeamPlaylistUrl(e.target.value)}
                className="h-9 flex-1 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)]"
              />
              <MarbleButton
                type="submit"
                variant="outline"
                size="sm"
                loading={setTeamPlaylistMutation.isPending}
                disabled={!teamPlaylistUrl.trim()}
              >
                {teamVibesQuery.data?.teamPlaylist ? "Update Team Playlist" : "Set Team Playlist"}
              </MarbleButton>
            </form>
          </MarbleCard>

          <MarbleCard variant="mist" padding="md" className="space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="mono-label">SHARE ASYNC UPDATE</div>
              <span className="text-xs text-[var(--text-secondary)] min-w-0 max-w-full">
                Slack &amp; Teams webhooks POST to{" "}
                <code className="block sm:inline mt-1 sm:mt-0 w-fit max-w-full font-mono text-[11px] bg-[var(--surface-card)] text-[var(--text-primary)] px-1.5 py-0.5 rounded border border-[var(--border-default)] break-all">
                  {API_BASE_URL}/api/v1/webhooks/slack
                </code>
              </span>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!feedSummary.trim()) return;
                postFeedMutation.mutate();
              }}
              className="space-y-3"
            >
              <Field name="team-feed-summary">
                <FieldLabel className="sr-only">Standup update</FieldLabel>
                <Textarea
                  rows={3}
                  placeholder="Share what you shipped today, blockers, or PR links with the team…"
                  value={feedSummary}
                  onValueChange={setFeedSummary}
                  className={TEXTAREA_CLASS}
                />
              </Field>
              <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <label className="inline-flex items-center text-xs font-semibold text-[var(--text-secondary)]">
                    Hours
                    <input
                      type="number"
                      step="0.5"
                      min="0"
                      max="24"
                      value={feedHours}
                      onChange={(e) => setFeedHours(e.target.value)}
                      className="ml-1.5 w-20 h-10 sm:h-9 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 text-sm sm:text-xs text-[var(--text-primary)]"
                    />
                  </label>
                  <label className="inline-flex items-center text-xs font-semibold text-[var(--text-secondary)]">
                    Mood
                    <select
                      value={feedMood}
                      onChange={(e) => setFeedMood(e.target.value as Mood)}
                      className="ml-1.5 h-10 sm:h-9 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 text-sm sm:text-xs text-[var(--text-primary)]"
                    >
                      <option value="energized">Energized</option>
                      <option value="good">Good</option>
                      <option value="steady">Steady</option>
                      <option value="tired">Tired</option>
                      <option value="blocked">Blocked</option>
                    </select>
                  </label>
                </div>
                <MarbleButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  className="w-full sm:w-auto"
                  loading={postFeedMutation.isPending}
                  disabled={!feedSummary.trim()}
                >
                  <Send className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
                  {postFeedMutation.isPending ? "Posting…" : "Post to Team Feed"}
                </MarbleButton>
              </div>
            </form>
          </MarbleCard>

          {(feedQuery.data ?? []).length === 0 ? (
            <EmptyStateCard
              icon={
                <MessageSquare className="h-5 w-5 text-[var(--accent-brand)]" aria-hidden="true" />
              }
              eyebrow="TEAM FEED"
              title="No team updates yet"
              description="Post your first standup update above or connect your Slack / MS Teams bot webhook."
            />
          ) : (
            <div className="space-y-3">
              {(feedQuery.data ?? []).map((item) => (
                <MarbleCard key={item.id} variant="white" padding="md" className="space-y-2">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-sm text-[var(--text-primary)]">
                        {item.userName}
                      </span>
                      <StatusPill tone={sourceBadgeTone(item.source)}>
                        {item.source.toUpperCase()}
                      </StatusPill>
                      {item.hoursLogged > 0 ? (
                        <StatusPill tone="neutral">{item.hoursLogged}h</StatusPill>
                      ) : null}
                      <StatusPill tone="neutral">{item.mood.toUpperCase()}</StatusPill>
                    </div>
                    <span className="mono-label">{new Date(item.createdAt).toLocaleString()}</span>
                  </div>
                  <p className="text-sm text-[var(--text-body)] leading-relaxed">{item.summary}</p>
                </MarbleCard>
              ))}
            </div>
          )}
        </TabsPanel>

        <TabsPanel value="surveys" className="space-y-4">
          <div className="space-y-3">
            {(surveysQuery.data ?? []).map((survey) => {
              const totalVotes = survey.options.reduce((sum, opt) => sum + opt.votes, 0);
              return (
                <MarbleCard key={survey.id} variant="white" padding="md" className="space-y-3">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <BarChart2
                        className="h-4 w-4 text-[var(--accent-brand)]"
                        aria-hidden="true"
                      />
                      <h2 className="font-bold text-base text-[var(--text-primary)]">
                        {survey.question}
                      </h2>
                    </div>
                    <span className="mono-label">{totalVotes} VOTES</span>
                  </div>

                  <div className="space-y-2">
                    {survey.options.map((opt) => {
                      const pct = totalVotes > 0 ? Math.round((opt.votes / totalVotes) * 100) : 0;
                      const isVoted = survey.userVotedOptionId === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() =>
                            voteMutation.mutate({ surveyId: survey.id, optionId: opt.id })
                          }
                          className={`w-full text-left rounded-[10px] border px-3.5 py-2.5 transition-colors cursor-pointer ${
                            isVoted
                              ? "border-[var(--accent-blue)] bg-[var(--accent-blue-soft)]"
                              : "border-[var(--border-default)] bg-[var(--surface-subtle)] hover:border-[var(--border-strong)]"
                          }`}
                        >
                          <div className="flex items-center justify-between text-xs font-semibold text-[var(--text-primary)] mb-1.5">
                            <span className="inline-flex items-center gap-1.5">
                              {isVoted ? (
                                <CheckCircle2
                                  className="h-3.5 w-3.5 text-[var(--accent-blue)]"
                                  aria-hidden="true"
                                />
                              ) : null}
                              {opt.label}
                            </span>
                            <span className="mono-label text-[var(--text-secondary)] tabular-nums">
                              {opt.votes} ({pct}%)
                            </span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-[var(--surface-muted)] overflow-hidden">
                            <div
                              className="h-full rounded-full bg-[var(--btn-primary-bg)] transition-all duration-300"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </MarbleCard>
              );
            })}
          </div>

          <MarbleCard variant="mist" padding="md" className="space-y-3">
            <div className="mono-label">CREATE PULSE SURVEY</div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!surveyQuestion.trim()) return;
                createSurveyMutation.mutate();
              }}
              className="grid grid-cols-1 md:grid-cols-12 gap-3"
            >
              <Field name="survey-question" className="md:col-span-6">
                <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)] mb-1">
                  Question
                </FieldLabel>
                <Input
                  placeholder="e.g. Ready for Friday release freeze?"
                  value={surveyQuestion}
                  onValueChange={setSurveyQuestion}
                  className={INPUT_CLASS}
                />
              </Field>
              <Field name="survey-options" className="md:col-span-4">
                <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)] mb-1">
                  Options (comma-separated)
                </FieldLabel>
                <Input
                  placeholder="Ship it, Needs QA, Hold"
                  value={surveyOptionsRaw}
                  onValueChange={setSurveyOptionsRaw}
                  className={INPUT_CLASS}
                />
              </Field>
              <div className="md:col-span-2 flex items-end">
                <MarbleButton
                  type="submit"
                  variant="primary"
                  className="w-full"
                  loading={createSurveyMutation.isPending}
                  disabled={!surveyQuestion.trim()}
                >
                  Publish
                </MarbleButton>
              </div>
            </form>
          </MarbleCard>
        </TabsPanel>

        <TabsPanel value="notes" className="space-y-4">
          {!isManager ? (
            <EmptyStateCard
              icon={<Lock className="h-5 w-5 text-[var(--accent-brand)]" aria-hidden="true" />}
              eyebrow="MANAGERS ONLY"
              title="Private Manager Evaluation Notes"
              description="Only organization owners, admins, and managers can read or author private evaluation notes."
            />
          ) : (
            <div className="space-y-5">
              <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_380px] xl:grid-cols-[minmax(0,1fr)_420px] gap-4">
                <MarbleCard variant="white" padding="md" className="min-w-0 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ShieldCheck
                        className="h-4 w-4 text-[var(--accent-brand)]"
                        aria-hidden="true"
                      />
                      <span className="mono-label">NEW PRIVATE EVALUATION NOTE</span>
                    </div>
                    <StatusPill tone="violet">MANAGERS ONLY</StatusPill>
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!noteBody.trim()) return;
                      createNoteMutation.mutate();
                    }}
                    className="space-y-3"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="block text-xs font-semibold text-[var(--text-primary)]">
                        Team Member
                        <select
                          value={subjectUserId || members[0]?.userId || ""}
                          onChange={(e) => setSubjectUserId(e.target.value)}
                          className={`mt-1 ${INPUT_CLASS}`}
                        >
                          {members.map((m) => (
                            <option key={m.userId} value={m.userId}>
                              {m.name} ({m.role})
                            </option>
                          ))}
                        </select>
                      </label>
                      <div className="block text-xs font-semibold text-[var(--text-primary)] space-y-1">
                        <span>Worklog Date (optional)</span>
                        <MarbleDatePicker
                          value={noteDate}
                          onChange={setNoteDate}
                          ariaLabel="Worklog date"
                          placeholder="Select date…"
                          clearable
                        />
                      </div>
                    </div>
                    <Field name="manager-note-body">
                      <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)] mb-1">
                        Private Evaluation Note
                      </FieldLabel>
                      <Textarea
                        rows={3}
                        placeholder="Strictly private to managers and admins…"
                        value={noteBody}
                        onValueChange={setNoteBody}
                        className={TEXTAREA_CLASS}
                      />
                    </Field>
                    <MarbleButton
                      type="submit"
                      variant="primary"
                      size="sm"
                      loading={createNoteMutation.isPending}
                      disabled={!noteBody.trim()}
                    >
                      <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                      {createNoteMutation.isPending ? "Saving…" : "Save Private Note"}
                    </MarbleButton>
                  </form>
                </MarbleCard>

                <MarbleCard variant="white" padding="md" className="space-y-3">
                  <div className="flex items-center gap-2">
                    <UserPlus className="h-4 w-4 text-[var(--accent-blue)]" aria-hidden="true" />
                    <span className="mono-label">MANAGE TEAM MEMBERS</span>
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!memberEmail.trim()) return;
                      addMemberMutation.mutate();
                    }}
                    className="space-y-2.5"
                  >
                    <Field name="member-email">
                      <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)] mb-1">
                        Registered user email
                      </FieldLabel>
                      <Input
                        type="email"
                        placeholder="teammate@company.com"
                        value={memberEmail}
                        onValueChange={setMemberEmail}
                        className={INPUT_CLASS}
                      />
                    </Field>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                      <select
                        value={memberRole}
                        onChange={(e) =>
                          setMemberRole(e.target.value as "member" | "manager" | "admin")
                        }
                        className={`flex-1 min-w-0 ${INPUT_CLASS}`}
                      >
                        <option value="member">Member (No manager notes)</option>
                        <option value="manager">Manager (Private notes access)</option>
                        <option value="admin">Admin</option>
                      </select>
                      <MarbleButton
                        type="submit"
                        variant="outline"
                        size="sm"
                        className="w-full sm:w-auto shrink-0"
                        loading={addMemberMutation.isPending}
                        disabled={!memberEmail.trim()}
                      >
                        Add
                      </MarbleButton>
                    </div>
                  </form>
                  <div className="pt-2 border-t border-[var(--border-subtle)] space-y-1.5">
                    {members.map((m) => (
                      <div
                        key={m.userId}
                        className="flex items-center justify-between text-xs text-[var(--text-body)]"
                      >
                        <span className="truncate">{m.name}</span>
                        <StatusPill tone={m.role === "member" ? "neutral" : "violet"}>
                          {m.role.toUpperCase()}
                        </StatusPill>
                      </div>
                    ))}
                  </div>
                </MarbleCard>
              </div>

              <div className="space-y-3">
                <div className="mono-label">
                  RECORDED MANAGER NOTES ({notesQuery.data?.length ?? 0})
                </div>
                {(notesQuery.data ?? []).length === 0 ? (
                  <EmptyStateCard
                    icon={
                      <Lock className="h-5 w-5 text-[var(--accent-brand)]" aria-hidden="true" />
                    }
                    eyebrow="PRIVATE EVALUATION LOG"
                    title="No manager notes recorded yet"
                    description="Add private 1:1 coaching or sprint evaluation notes above."
                  />
                ) : (
                  (notesQuery.data ?? []).map((note) => (
                    <MarbleCard key={note.id} variant="white" padding="sm" className="space-y-1.5">
                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-bold text-sm text-[var(--text-primary)]">
                            {note.subjectUserName}
                          </span>
                          {note.worklogDate ? (
                            <StatusPill tone="blue">{note.worklogDate}</StatusPill>
                          ) : null}
                          <StatusPill tone="violet">PRIVATE</StatusPill>
                        </div>
                        <span className="mono-label">
                          {new Date(note.createdAt).toLocaleString()}
                        </span>
                      </div>
                      <p className="text-sm text-[var(--text-body)]">{note.note}</p>
                    </MarbleCard>
                  ))
                )}
              </div>
            </div>
          )}
        </TabsPanel>
      </Tabs>
    </div>
  );
}

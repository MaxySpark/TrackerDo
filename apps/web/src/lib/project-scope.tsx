import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProjectSummary } from "@trackerdo/api-contract";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { runApi } from "./api-client.js";

const SCOPE_STORAGE_KEY = "trackerdo-active-project-scope";

export type ProjectScopeValue = "all" | string;

export interface ProjectDrawerState {
  mode: "create" | "edit";
  project?: ProjectSummary;
}

interface ProjectScopeContextValue {
  scope: ProjectScopeValue;
  setScope: (next: ProjectScopeValue) => void;
  projects: ProjectSummary[];
  isLoading: boolean;
  activeProject: ProjectSummary | null;
  defaultProject: ProjectSummary | null;
  /** Real project UUID when scoped to a board, or undefined for All Boards */
  queryProjectId: string | undefined;
  /** True only when scoped to a specific project board (not "all") */
  isProjectScoped: boolean;
  /** Convenience label for headers & pills */
  scopeLabel: string;
  scopeColor: string;
  drawerState: ProjectDrawerState | null;
  openCreateProjectDrawer: () => void;
  openEditProjectDrawer: (project: ProjectSummary) => void;
  closeProjectDrawer: () => void;
  refreshProjects: () => Promise<void>;
}

const ProjectScopeContext = createContext<ProjectScopeContextValue | null>(null);

function readStoredScope(): ProjectScopeValue {
  if (typeof window === "undefined") return "all";
  try {
    const raw = window.localStorage.getItem(SCOPE_STORAGE_KEY)?.trim();
    if (!raw || raw === "inbox") return "all";
    return raw;
  } catch {
    return "all";
  }
}

export function ProjectScopeProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [scope, setScopeState] = useState<ProjectScopeValue>(readStoredScope);
  const [drawerState, setDrawerState] = useState<ProjectDrawerState | null>(null);

  const projectsQuery = useQuery({
    queryKey: ["projects", "list"],
    queryFn: () => runApi((api) => api.projects.list({ query: {} })),
    staleTime: 20_000,
  });

  const projects = useMemo(() => [...(projectsQuery.data ?? [])], [projectsQuery.data]);

  const setScope = useCallback((next: ProjectScopeValue) => {
    const raw = next.trim();
    const clean = !raw || raw === "inbox" ? "all" : raw;
    setScopeState(clean);
    try {
      window.localStorage.setItem(SCOPE_STORAGE_KEY, clean);
    } catch {
      // ignore storage failures
    }
  }, []);

  // If the stored project ID was deleted or archived, safely fall back to "all"
  useEffect(() => {
    if (projectsQuery.isLoading || !projectsQuery.data) return;
    if (scope === "all") return;
    const exists = projectsQuery.data.some((p) => p.id === scope);
    if (!exists) {
      setScope("all");
    }
  }, [projectsQuery.isLoading, projectsQuery.data, scope, setScope]);

  const activeProject = useMemo(() => {
    if (scope === "all") return null;
    return projects.find((p) => p.id === scope) ?? null;
  }, [projects, scope]);

  const defaultProject = useMemo(
    () => projects.find((p) => p.isDefault) ?? projects[0] ?? null,
    [projects],
  );

  const openCreateProjectDrawer = useCallback(() => {
    setDrawerState({ mode: "create" });
  }, []);

  const openEditProjectDrawer = useCallback((project: ProjectSummary) => {
    setDrawerState({ mode: "edit", project });
  }, []);

  const closeProjectDrawer = useCallback(() => {
    setDrawerState(null);
  }, []);

  const refreshProjects = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ["projects"] });
  }, [queryClient]);

  const queryProjectId = scope === "all" ? undefined : scope;
  const isProjectScoped = Boolean(activeProject);
  const scopeLabel = activeProject ? activeProject.name : "All Boards";
  const scopeColor = activeProject ? activeProject.color : "#6647f0";

  const value = useMemo<ProjectScopeContextValue>(
    () => ({
      scope,
      setScope,
      projects,
      isLoading: projectsQuery.isLoading,
      activeProject,
      defaultProject,
      queryProjectId,
      isProjectScoped,
      scopeLabel,
      scopeColor,
      drawerState,
      openCreateProjectDrawer,
      openEditProjectDrawer,
      closeProjectDrawer,
      refreshProjects,
    }),
    [
      scope,
      setScope,
      projects,
      projectsQuery.isLoading,
      activeProject,
      defaultProject,
      queryProjectId,
      isProjectScoped,
      scopeLabel,
      scopeColor,
      drawerState,
      openCreateProjectDrawer,
      openEditProjectDrawer,
      closeProjectDrawer,
      refreshProjects,
    ],
  );

  return <ProjectScopeContext.Provider value={value}>{children}</ProjectScopeContext.Provider>;
}

export function useProjectScope(): ProjectScopeContextValue {
  const ctx = useContext(ProjectScopeContext);
  if (!ctx) {
    throw new Error("useProjectScope must be used within a ProjectScopeProvider");
  }
  return ctx;
}

/**
 * Pure project sorting and derived-state helpers for the Projects display.
 *
 * Kept DOM-free so Node tests can validate ordering and inferred status rules
 * directly. The "blocked" state is never persisted on the project itself; it is
 * inferred solely from the project's constituent tasks.
 */

import type { Project, Task } from "./types";

export interface ProjectTaskCounts {
  nNext: number;
  nBlocked: number;
  nOnHold: number;
  nDone: number;
}

const PRIORITY_RANK: Record<string, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

export function projectPriorityRank(priority: string | null | undefined): number {
  return PRIORITY_RANK[(priority || "medium").toLowerCase()] ?? 1;
}

export function getProjectCounts(projTasks: Task[]): ProjectTaskCounts {
  const nNext = projTasks.filter(
    (t) => (t.status === "todo" || t.status === "in_progress") && !(t.blockers || []).length
  ).length;
  const nBlocked = projTasks.filter(
    (t) => (t.status === "todo" || t.status === "in_progress") && (t.blockers || []).length > 0
  ).length;
  const nOnHold = projTasks.filter((t) => t.status === "on_hold").length;
  const nDone = projTasks.filter((t) => t.status === "done").length;
  return { nNext, nBlocked, nOnHold, nDone };
}

/**
 * True when an active, non-queued project has at least one blocked task and
 * every incomplete task under it is blocked (no unblocked or on-hold tasks).
 */
export function isProjectInferredBlocked(project: Project, counts: ProjectTaskCounts): boolean {
  if (project.status !== "active" || project._queued) return false;
  return counts.nBlocked > 0 && counts.nNext === 0 && counts.nOnHold === 0;
}

export function getProjectLastActivityMs(project: Project, allTasks: Task[]): number {
  if (project._queued) return Number.MAX_SAFE_INTEGER;
  let latest = 0;
  const bump = (iso: string | null | undefined) => {
    if (!iso) return;
    const ms = Date.parse(iso);
    if (!Number.isNaN(ms) && ms > latest) latest = ms;
  };
  bump(project.updated_at);
  bump(project.created_at);
  for (const t of allTasks) {
    if (t.project_id !== project.id) continue;
    bump(t.updated_at);
    bump(t.completed_at);
    bump(t.created_at);
  }
  return latest;
}

/** Sort projects by priority (high -> medium -> low), then most-recently-modified, then title. */
export function sortProjects(projects: Project[], allTasks: Task[]): Project[] {
  const activity = new Map<string, number>();
  for (const p of projects) {
    activity.set(p.id, getProjectLastActivityMs(p, allTasks));
  }
  return [...projects].sort((a, b) => {
    const prioDiff = projectPriorityRank(a.priority) - projectPriorityRank(b.priority);
    if (prioDiff !== 0) return prioDiff;
    const timeDiff = (activity.get(b.id) ?? 0) - (activity.get(a.id) ?? 0);
    if (timeDiff !== 0) return timeDiff;
    return a.title.localeCompare(b.title);
  });
}

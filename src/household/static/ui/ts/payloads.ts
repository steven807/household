/**
 * Pure request payload builders for UI -> REST API mutations.
 *
 * Kept DOM-free and import-free so Node tests and Python contract tests can
 * validate emitted payloads directly against FastAPI/Pydantic models
 * (which use `ConfigDict(extra="forbid")`).
 */

export interface ProjectCreateInput {
  title: string;
  description?: string;
  scope?: string | null;
  priority?: string;
  status?: string;
  place?: string | null;
  dueAt?: string | null;
  deferUntil?: string | null;
  recurrence?: object | null;
  tags?: string[] | null;
  notes?: string;
  actor: string;
}

export interface ProjectUpdateInput {
  title?: string;
  description?: string;
  scope?: string | null;
  priority?: string;
  status?: string;
  hasPlaceField?: boolean;
  place?: string | null;
  dueAt?: string | null;
  deferUntil?: string | null;
  recurrence?: object | null;
  tags?: string[];
  notes?: string;
  actor: string;
}

export interface ProjectMoveInput {
  newScope: string;
  cascadeTasks?: string;
  actor: string;
}

export interface TaskCreateInput {
  title: string;
  description?: string;
  projectId?: string | null;
  scope?: string | null;
  priority?: string | null;
  status?: string | null;
  place?: string | null;
  includePlace?: boolean;
  dueAt?: string | null;
  deferUntil?: string | null;
  recurrence?: object | null;
  remindAt?: string | null;
  tags?: string[] | null;
  clientRequestId?: string | null;
  notes?: string;
  checklist?: unknown[] | null;
  checklistOrdered?: boolean | null;
  actor: string;
}

export interface TaskUpdateInput {
  title: string;
  description?: string;
  projectId?: string | null;
  scope?: string | null;
  priority?: string | null;
  status?: string | null;
  hasPlaceField?: boolean;
  place?: string | null;
  dueAt?: string | null;
  deferUntil?: string | null;
  recurrence?: object | null;
  remindAt?: string | null;
  tags?: string[];
  notes?: string;
  actor: string;
}

export interface DependencyCreateInput {
  depType: string;
  targetTaskId?: string | null;
  targetProjectId?: string | null;
  unlockAt?: string | null;
  description?: string;
  sourceQuery?: string;
  rearmOnComplete?: boolean;
  actor: string;
}

export interface DependencyUpdateInput {
  description?: string;
  sourceQuery?: string;
  unlockAt?: string;
  metadata?: Record<string, unknown>;
  actor: string;
}

export interface DependencyResolveInput {
  status?: string;
  satisfiedBy: string;
  note?: string;
}

export function buildProjectCreatePayload(input: ProjectCreateInput): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    title: input.title,
    description: input.description ?? "",
    scope: input.scope ?? null,
    priority: input.priority ?? "medium",
    status: input.status ?? "active",
    metadata: { notes: input.notes ?? "" },
    actor: input.actor,
  };
  if (input.place !== undefined) {
    payload.place = input.place || null;
  }
  if (input.dueAt) payload.due_at = input.dueAt;
  if (input.deferUntil) payload.defer_until = input.deferUntil;
  if (input.recurrence) payload.recurrence = input.recurrence;
  if (input.tags && input.tags.length) payload.tags = input.tags;
  return payload;
}

export function buildProjectUpdatePayload(input: ProjectUpdateInput): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    title: input.title,
    description: input.description ?? "",
    scope: input.scope ?? null,
    priority: input.priority ?? "medium",
    status: input.status ?? "active",
    metadata: { notes: input.notes ?? "" },
    actor: input.actor,
  };
  if (input.hasPlaceField) {
    payload.place = input.place || null;
    payload.clear_place = !input.place;
  }
  if (input.dueAt !== undefined) {
    payload.due_at = input.dueAt || null;
    payload.clear_due_at = !input.dueAt;
  }
  if (input.deferUntil !== undefined) {
    payload.defer_until = input.deferUntil || null;
    payload.clear_defer_until = !input.deferUntil;
  }
  if (input.recurrence !== undefined) {
    payload.recurrence = input.recurrence || null;
    payload.clear_recurrence = !input.recurrence;
  }
  if (input.tags !== undefined) {
    payload.tags = input.tags;
  }
  return payload;
}

export function buildProjectMovePayload(input: ProjectMoveInput): Record<string, unknown> {
  return {
    new_scope: input.newScope,
    cascade_tasks: input.cascadeTasks ?? "none",
    actor: input.actor,
  };
}

export function buildTaskCreatePayload(input: TaskCreateInput): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    title: input.title,
    project_id: input.projectId ?? null,
    scope: input.scope ?? null,
    priority: input.priority ?? "inherit",
    actor: input.actor,
  };
  if (input.status) payload.status = input.status;
  if (input.description !== undefined) payload.description = input.description;
  if (input.includePlace) {
    payload.place = input.place || "inherit";
  } else if (input.place) {
    payload.place = input.place;
  }
  if (input.dueAt !== undefined) payload.due_at = input.dueAt;
  if (input.deferUntil !== undefined) payload.defer_until = input.deferUntil;
  if (input.recurrence !== undefined) payload.recurrence = input.recurrence;
  if (input.remindAt !== undefined) payload.remind_at = input.remindAt;
  if (input.tags !== undefined && input.tags !== null) payload.tags = input.tags;
  if (input.clientRequestId !== undefined && input.clientRequestId !== null) {
    payload.client_request_id = input.clientRequestId;
  }
  if (input.notes !== undefined || input.checklist !== undefined || input.checklistOrdered !== undefined) {
    payload.metadata = {
      notes: input.notes ?? "",
      ...(input.checklist !== undefined && input.checklist !== null ? { checklist: input.checklist } : {}),
      ...(input.checklistOrdered !== undefined && input.checklistOrdered !== null
        ? { checklist_ordered: input.checklistOrdered }
        : {}),
    };
  }
  return payload;
}

export function buildTaskGraphCreatePayload(
  input: TaskCreateInput,
  blockers: Record<string, unknown>[]
): Record<string, unknown> {
  return {
    ...buildTaskCreatePayload(input),
    blockers,
  };
}

export function buildTaskUpdatePayload(input: TaskUpdateInput): Record<string, unknown> {
  const projVal = input.projectId ?? null;
  const dueVal = input.dueAt ?? null;
  const deferVal = input.deferUntil ?? null;
  const recVal = input.recurrence ?? null;
  const remVal = input.remindAt ?? null;
  const payload: Record<string, unknown> = {
    title: input.title,
    description: input.description ?? "",
    project_id: projVal,
    clear_project: !projVal,
    scope: input.scope ?? null,
    priority: input.priority ?? "inherit",
    due_at: dueVal,
    clear_due_at: !dueVal,
    defer_until: deferVal,
    clear_defer_until: !deferVal,
    recurrence: recVal,
    clear_recurrence: !recVal,
    remind_at: remVal,
    clear_remind_at: !remVal,
    tags: input.tags ?? [],
    metadata: { notes: input.notes ?? "" },
    actor: input.actor,
  };
  if (input.status) {
    payload.status = input.status;
  }
  if (input.hasPlaceField) {
    payload.place = input.place || "inherit";
    payload.clear_place = !input.place || input.place === "inherit";
  }
  return payload;
}

export function buildDependencyCreatePayload(
  input: DependencyCreateInput
): Record<string, unknown> | null {
  if (!input.depType) return null;
  const payload: Record<string, unknown> = { dep_type: input.depType, actor: input.actor };
  if (input.depType === "task") {
    if (!input.targetTaskId) return null;
    payload.target_task_id = input.targetTaskId;
    return payload;
  }
  if (input.depType === "project") {
    if (!input.targetProjectId) return null;
    payload.target_project_id = input.targetProjectId;
    return payload;
  }
  if (input.depType === "date") {
    if (!input.unlockAt) return null;
    payload.unlock_at = input.unlockAt;
    return payload;
  }
  if (input.depType === "email") {
    const desc = (input.description ?? "").trim();
    const q = (input.sourceQuery ?? "").trim();
    if (!desc && !q) return null;
    payload.description = desc || `Waiting on email (${q})`;
    payload.source_query = q;
    if (input.rearmOnComplete) {
      payload.metadata = { rearm_on_complete: true };
    }
    return payload;
  }
  return null;
}

export function buildDependencyUpdatePayload(input: DependencyUpdateInput): Record<string, unknown> {
  const payload: Record<string, unknown> = { actor: input.actor };
  if (input.description !== undefined) payload.description = input.description;
  if (input.sourceQuery !== undefined) payload.source_query = input.sourceQuery;
  if (input.unlockAt !== undefined) payload.unlock_at = input.unlockAt;
  if (input.metadata !== undefined) payload.metadata = input.metadata;
  return payload;
}

export function buildDependencyResolvePayload(input: DependencyResolveInput): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    status: input.status ?? "satisfied",
    satisfied_by: input.satisfiedBy,
  };
  if (input.note !== undefined) payload.note = input.note;
  return payload;
}

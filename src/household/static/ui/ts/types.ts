/** Shared TypeScript domain and client-state models for the Household PWA. */

export type Priority = "low" | "medium" | "high";
export type TaskPriority = "low" | "medium" | "high" | "inherit";
export type ProjectStatus = "active" | "list" | "on_hold" | "completed";
export type TaskStatus = "todo" | "in_progress" | "on_hold" | "done";
export type DependencyType = "task" | "date" | "email" | "external";
export type DependencyStatus = "pending" | "satisfied" | "waived";
export type ActiveTab = "next" | "browse";
export type DetailTabName = "notes" | "checklist" | "blockers" | "schedule";
export type AgentStatus = "ok" | "error";

export interface ChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export interface Recurrence {
  frequency: string;
  interval: number;
  mode: string;
  lead_days: number;
  ends_on?: string | null;
}

export interface TaskMetadata {
  notes?: string;
  checklist?: ChecklistItem[];
  checklist_ordered?: boolean;
  [key: string]: unknown;
}

export interface ProjectMetadata {
  notes?: string;
  [key: string]: unknown;
}

export interface Dependency {
  id: string | null;
  task_id: string;
  dep_type: DependencyType | string;
  description: string;
  status: DependencyStatus | string;
  target_task_id?: string | null;
  target_project_id?: string | null;
  source?: string;
  unlock_at?: string | null;
  source_query?: string | null;
  satisfied_at?: string | null;
  satisfied_by?: string | null;
  metadata?: Record<string, unknown>;
  created_at?: string;
  is_satisfied?: boolean;
  target_status?: string | null;
  target_project_status?: string | null;
  target_project_title?: string | null;
  task_title?: string;
  task_scope?: string;
  task_status?: string;
  project_id?: string | null;
}

export interface Project {
  id: string;
  title: string;
  description: string;
  scope: string;
  status: ProjectStatus | string;
  priority: Priority | string;
  place?: string | null;
  due_at?: string | null;
  defer_until?: string | null;
  recurrence?: Recurrence | null;
  can_undo_roll?: boolean;
  tags?: string[];
  metadata: ProjectMetadata;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  tasks?: Task[];
  open_task_count?: number;
  total_task_count?: number;
  dependencies?: Dependency[];
  blockers?: Dependency[];
  is_blocked?: boolean;
  _queued?: boolean;
}

export interface Task {
  id: string;
  project_id: string | null;
  project_title?: string | null;
  project_scope?: string | null;
  project_status?: string | null;
  project_priority?: string | null;
  project_place?: string | null;
  project_tags?: string[];
  project_due_at?: string | null;
  project_defer_until?: string | null;
  project_recurrence?: Recurrence | null;
  own_tags?: string[];
  title: string;
  description: string;
  scope: string;
  status: TaskStatus | string;
  effective_status?: TaskStatus | string;
  priority: TaskPriority | string;
  effective_priority: Priority | string;
  place?: string;
  effective_place?: string | null;
  due_escalated: boolean;
  due_at: string | null;
  defer_until: string | null;
  recurrence: Recurrence | null;
  remind_at: string | null;
  reminded_at: string | null;
  due_reminded_at: string | null;
  last_completed_at: string | null;
  can_undo_roll: boolean;
  tags: string[];
  metadata: TaskMetadata;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  deleted_at: string | null;
  dependencies?: Dependency[];
  blockers?: Dependency[];
  is_actionable?: boolean;
  unblocks_count?: number;
  constraint_warnings?: string[];
  priority_warning?: boolean;
  _queued?: boolean;
}

export interface CompleteTaskResult {
  task: Task | null;
  newly_unblocked: Task[];
  next_occurrence: Task | null;
  rolled_in_place: boolean;
  project_rolled_in_place?: boolean;
  project_roll_id?: string | null;
  project_completed?: boolean;
  rearmed_email_count?: number;
  already_completed?: boolean;
  already_rolled?: boolean;
}

export interface ReopenTaskResult {
  task?: Task | null;
  removed_spawned_task_ids?: string[];
  rolled_back?: boolean;
}

export interface ActivityEntry {
  id: number;
  entity_type: string;
  entity_id: string;
  action: string;
  actor: string;
  details: Record<string, unknown>;
  created_at: string;
}

export interface NotificationEntry {
  id: number;
  title: string;
  body: string;
  scope: string;
  action: string;
  sent: number;
  matched_devices: number;
  errors: string[];
  created_at: string;
}

export interface PlaceConfig {
  slug: string;
  label: string;
}

export interface PresenceEntry {
  member: string;
  place: string;
  present: boolean;
  source: string;
  updated_at: string;
}

export interface HouseholdFeatures {
  agent?: boolean;
  gmail?: boolean;
  presence?: boolean;
  push?: boolean;
}

export interface HouseholdConfig {
  members: string[];
  shared_scope: string;
  scopes: string[];
  admin: string;
  places?: PlaceConfig[];
  features?: HouseholdFeatures;
}

export interface FilterState {
  open: boolean;
  projectId: string | null;
  noProject: boolean;
  tags: string[];
  query: string;
  includeDone: boolean;
  blockedOnly: boolean;
  upcoming: boolean;
  showLater: boolean;
  scope: string | null;
}

export interface GmailAuthErrorInfo {
  member: string;
  error: string;
  since: string;
  blocked_count: number;
}

export interface SystemWarningInfo {
  key: string;
  kind: string;
  severity: "warning" | "error" | string;
  member: string;
  scope: string;
  visible_to?: string[];
  title: string;
  message: string;
  detail: string;
  since: string;
  blocked_count: number;
  command: string;
  acknowledged: boolean;
  task_id: string | null;
  task_title: string | null;
}

export interface StateCache {
  projects: Project[];
  allTasks: Task[];
  nextActions: Task[];
  blockedTasks: Task[];
  completedTasks: Task[];
  presence?: PresenceEntry[];
  gmailAuthErrors?: GmailAuthErrorInfo[];
  systemWarnings?: SystemWarningInfo[];
  lastSyncedAt: string | null;
}

export interface ChatMessage {
  id?: string;
  role: "user" | "agent" | "queued" | "system";
  text: string;
  ts: string;
}

export interface ToastOptions {
  actionLabel?: string;
  duration?: number;
  onAction?: () => void;
}

export interface PendingBlockerPayload {
  dep_type: DependencyType | "task_new" | string;
  description?: string;
  target_task_id?: string;
  target_project_id?: string;
  unlock_at?: string;
  source_query?: string;
  metadata?: Record<string, unknown>;
  title?: string;
  project_id?: string | null;
  scope?: string;
  priority?: string;
  place?: string;
  actor?: string;
}

export interface PendingBlockerEntry {
  payload: PendingBlockerPayload;
  label: string;
}

export interface ChecklistOp {
  op: "add" | "set_done" | "remove" | "rename" | "move" | "set_ordered" | "clear_checked";
  id?: string;
  text?: string;
  new_text?: string;
  done?: boolean;
  delta?: number;
  ordered?: boolean;
  ids?: string[];
}

export interface OutboxItem {
  id: string;
  kind:
    | "complete_task"
    | "reopen_task"
    | "delete_task"
    | "delete_project"
    | "create_task"
    | "create_project"
    | "update_task"
    | "update_project"
    | "move_project"
    | "checklist_ops"
    | "add_dependency"
    | "resolve_dep"
    | "agent_message";
  taskId?: string;
  projectId?: string;
  depId?: string;
  tempId?: string;
  actor?: string;
  deleteDownstream?: boolean;
  deleteTasks?: boolean;
  pendingBlockers?: Array<{ payload?: PendingBlockerPayload } & Partial<PendingBlockerPayload>>;
  payload?: Record<string, unknown>;
  ops?: ChecklistOp[];
  createdAt?: string;
  attempts?: number;
  lastError?: string;
}

export interface AgentOutboxItem {
  id: string;
  kind: "agent_message";
  payload: {
    message: string;
    sender: string;
  };
  createdAt?: string;
  attempts?: number;
  lastError?: string;
}

export interface DetailTarget {
  mode: "create" | "edit";
  kind: "task" | "project";
  id: string | null;
  isQueuedCreate?: boolean;
  loadedUpdatedAt?: string | null;
}

export interface PendingConfirmAction {
  type:
    | "delete"
    | "clear_blocker"
    | "complete_project"
    | "complete_project_detail"
    | "project_now_empty"
    | "cleanup_empty_projects"
    | "explode_checklist"
    | "discard_detail"
    | "dirty_external_action";
  externalAction?: "ask_agent" | "explode_checklist";
  kind?: "task" | "project";
  id?: string;
  title?: string;
  depId?: string;
  depType?: string;
  description?: string;
  projectId?: string;
  projectIds?: string[];
  selectEl?: HTMLSelectElement | null;
  prevStatus?: string;
  payload?: Record<string, unknown>;
}

export interface ApiError extends Error {
  isNetworkError?: boolean;
  status?: number;
  data?: Record<string, unknown>;
}

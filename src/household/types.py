"""Shared TypedDict domain models for Household."""

from __future__ import annotations

from typing import Any, Literal, NotRequired, TypedDict

Priority = Literal["low", "medium", "high"]
TaskPriority = Literal["low", "medium", "high", "inherit"]
ProjectStatus = Literal["active", "list", "on_hold", "completed"]
TaskStatus = Literal["todo", "in_progress", "on_hold", "done"]
DependencyType = Literal["task", "project", "date", "email", "external"]
DependencyStatus = Literal["pending", "satisfied", "waived"]
ResolveDependencyStatus = Literal["satisfied", "waived"]
CascadeMode = Literal["none", "matching", "all"]
RecurrenceFrequency = Literal["daily", "weekly", "monthly", "yearly"]
RecurrenceMode = Literal["schedule", "after_completion"]


class ChecklistItem(TypedDict):
    id: str
    text: str
    done: bool


class RecurrenceDict(TypedDict):
    frequency: str
    interval: int
    mode: str
    lead_days: int
    ends_on: NotRequired[str | None]


class DependencyDict(TypedDict):
    id: str | None
    task_id: str | None
    dep_type: str
    description: str
    status: str
    target_task_id: NotRequired[str | None]
    target_project_id: NotRequired[str | None]
    unlock_at: NotRequired[str | None]
    source_query: NotRequired[str | None]
    satisfied_at: NotRequired[str | None]
    satisfied_by: NotRequired[str | None]
    metadata: NotRequired[dict[str, Any]]
    created_at: NotRequired[str]
    is_satisfied: NotRequired[bool]
    source: NotRequired[str]
    target_status: NotRequired[str | None]
    target_project_status: NotRequired[str | None]
    target_project_title: NotRequired[str | None]
    # Present on list_pending_external_dependencies() results
    task_title: NotRequired[str]
    task_scope: NotRequired[str]
    task_status: NotRequired[str]
    project_id: NotRequired[str | None]


class ProjectDict(TypedDict):
    id: str
    title: str
    description: str
    scope: str
    status: str
    priority: str
    place: str | None
    due_at: str | None
    defer_until: str | None
    recurrence: RecurrenceDict | None
    can_undo_roll: bool
    tags: list[str]
    metadata: dict[str, Any]
    created_at: str
    updated_at: str
    deleted_at: str | None
    # Present when requested with include_tasks=True or task counts
    tasks: NotRequired[list[TaskDict]]
    open_task_count: NotRequired[int]
    total_task_count: NotRequired[int]
    dependencies: NotRequired[list[DependencyDict]]
    blockers: NotRequired[list[DependencyDict]]
    is_blocked: NotRequired[bool]


class TaskDict(TypedDict):
    id: str
    project_id: str | None
    project_title: str | None
    project_scope: str | None
    project_status: str | None
    project_priority: str | None
    project_place: str | None
    project_tags: NotRequired[list[str]]
    project_due_at: NotRequired[str | None]
    project_defer_until: NotRequired[str | None]
    project_recurrence: NotRequired[RecurrenceDict | None]
    own_tags: NotRequired[list[str]]
    title: str
    description: str
    scope: str
    status: str
    effective_status: str
    priority: str
    effective_priority: str
    place: str
    effective_place: str | None
    due_escalated: bool
    due_at: str | None
    defer_until: str | None
    recurrence: RecurrenceDict | None
    remind_at: str | None
    reminded_at: str | None
    due_reminded_at: str | None
    last_completed_at: str | None
    can_undo_roll: bool
    tags: list[str]
    metadata: dict[str, Any]
    created_at: str
    updated_at: str
    completed_at: str | None
    deleted_at: str | None
    dependencies: list[DependencyDict]
    blockers: list[DependencyDict]
    is_actionable: bool
    unblocks_count: int
    constraint_warnings: list[str]
    priority_warning: bool


class ConstraintWarningDict(TypedDict):
    task_id: str
    title: str
    scope: str
    due_at: str | None
    warnings: list[str]


class CompleteTaskResult(TypedDict):
    task: TaskDict | None
    newly_unblocked: list[TaskDict]
    next_occurrence: TaskDict | None
    rolled_in_place: bool
    project_rolled_in_place: NotRequired[bool]
    project_roll_id: NotRequired[str | None]
    project_completed: NotRequired[bool]
    rearmed_email_count: NotRequired[int]
    already_completed: NotRequired[bool]
    already_rolled: NotRequired[bool]


class ActivityEntry(TypedDict):
    id: int
    entity_type: str
    entity_id: str
    action: str
    actor: str
    details: dict[str, Any]
    created_at: str

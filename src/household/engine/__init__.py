"""Core domain logic: projects, tasks, dependency resolution, and Next Actions."""

from __future__ import annotations

from household.db import connect
from household.engine.base import ConflictError
from household.engine.checklists import ChecklistsMixin
from household.engine.dependencies import DependenciesMixin
from household.engine.lifecycle import LifecycleMixin
from household.engine.tags_trash import TagsTrashMixin
from household.engine_helpers import (
    PRIORITY_RANK,
    _add_recurrence_interval,
    _dumps_json,
    _loads_json,
    compute_next_occurrence_dates,
    default_scope_for_actor,
    normalize_checklist,
    normalize_priority,
    normalize_recurrence,
    normalize_remind_at,
    normalize_tag,
    normalize_tags,
    parse_iso,
    parse_reminder_iso,
    slugify,
    utc_now,
    utc_now_iso,
    validate_timezone,
)


class HouseholdEngine(
    TagsTrashMixin,
    LifecycleMixin,
    ChecklistsMixin,
    DependenciesMixin,
):
    """High-level interface for managing household projects, tasks, and blockers."""


__all__ = [
    "ConflictError",
    "HouseholdEngine",
    "PRIORITY_RANK",
    "_add_recurrence_interval",
    "_dumps_json",
    "_loads_json",
    "compute_next_occurrence_dates",
    "connect",
    "default_scope_for_actor",
    "normalize_checklist",
    "normalize_priority",
    "normalize_recurrence",
    "normalize_remind_at",
    "normalize_tag",
    "normalize_tags",
    "parse_iso",
    "parse_reminder_iso",
    "slugify",
    "utc_now",
    "utc_now_iso",
    "validate_timezone",
]

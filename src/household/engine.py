"""Core domain logic: projects, tasks, dependency resolution, and Next Actions."""

from __future__ import annotations

import calendar
from collections import deque
from collections.abc import Iterator
from contextlib import contextmanager
import json
import os
import re
import sqlite3
import uuid
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from household.config import SHARED_SCOPE, get_members, resolve_member
from household.db import connect, init_db
from household.presence import (
    normalize_project_place,
    normalize_task_place,
    resolve_effective_place,
)
from household.types import (
    ActivityEntry,
    CascadeMode,
    ChecklistItem,
    CompleteTaskResult,
    ConstraintWarningDict,
    DependencyDict,
    DependencyType,
    Priority,
    ProjectDict,
    ProjectStatus,
    RecurrenceDict,
    ResolveDependencyStatus,
    TaskDict,
    TaskPriority,
    TaskStatus,
)


CounterKind = Literal["project", "task", "dependency"]

_ID_SPECS: dict[CounterKind, tuple[str, str]] = {
    "project": ("p", "projects"),
    "task": ("t", "tasks"),
    "dependency": ("d", "dependencies"),
}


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


_UNSET: Any = object()


class ConflictError(RuntimeError):
    """Raised when an optimistic concurrency check (`expected_updated_at`) fails."""

    def __init__(
        self,
        message: str,
        *,
        entity_type: str,
        entity_id: str,
        expected_updated_at: str,
        actual_updated_at: str,
        current: ProjectDict | TaskDict | dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.entity_type = entity_type
        self.entity_id = entity_id
        self.expected_updated_at = expected_updated_at
        self.actual_updated_at = actual_updated_at
        self.current = current


class HouseholdEngine:
    """High-level interface for managing household projects, tasks, and blockers."""

    def __init__(self, db_path: Path | str | None = None) -> None:
        self.db_path = init_db(db_path)

    @contextmanager
    def _conn(self) -> Iterator[sqlite3.Connection]:
        conn = connect(self.db_path)
        try:
            with conn:
                yield conn
        finally:
            conn.close()

    @contextmanager
    def _write_conn(self) -> Iterator[sqlite3.Connection]:
        """Open a write transaction with BEGIN IMMEDIATE to prevent TOCTOU lost updates."""
        conn = connect(self.db_path)
        conn.isolation_level = None
        try:
            conn.execute("BEGIN IMMEDIATE")
            try:
                yield conn
                conn.execute("COMMIT")
            except BaseException:
                conn.execute("ROLLBACK")
                raise
        finally:
            conn.close()

    # ------------------------------------------------------------------
    # Timezone settings (household default + per-member IANA timezones)
    # ------------------------------------------------------------------

    def _resolve_tz_in_conn(
        self, conn: sqlite3.Connection, scope: str | None = None
    ) -> ZoneInfo:
        candidates: list[str] = []
        if scope and scope.strip().lower() != "shared":
            row = conn.execute(
                "SELECT value FROM settings WHERE key = ?",
                (f"timezone.scope.{scope.strip().lower()}",),
            ).fetchone()
            if row and row["value"]:
                candidates.append(str(row["value"]))
        row_def = conn.execute(
            "SELECT value FROM settings WHERE key = 'timezone.default'"
        ).fetchone()
        if row_def and row_def["value"]:
            candidates.append(str(row_def["value"]))
        env_tz = os.environ.get("HOUSEHOLD_TIMEZONE", "").strip()
        if env_tz:
            candidates.append(env_tz)
        for name in candidates:
            try:
                return ZoneInfo(name)
            except (ZoneInfoNotFoundError, KeyError, ValueError):
                continue
        return ZoneInfo("UTC")

    def get_timezone(self, scope: str | None = None) -> str:
        """Return the resolved IANA timezone name for a scope (or household default)."""
        with self._conn() as conn:
            return self._resolve_tz_in_conn(conn, scope).key

    def get_all_timezones(self) -> dict[str, Any]:
        """Return the household default timezone and any per-scope overrides."""
        with self._conn() as conn:
            default_tz = self._resolve_tz_in_conn(conn, None).key
            rows = conn.execute(
                "SELECT key, value FROM settings WHERE key LIKE 'timezone.scope.%'"
            ).fetchall()
            scopes = {
                r["key"].removeprefix("timezone.scope."): r["value"]
                for r in rows
            }
        return {"default": default_tz, "scopes": scopes}

    def set_timezone(
        self,
        tz_name: str,
        *,
        scope: str | None = None,
        set_default_if_unset: bool = False,
        actor: str = "Shared",
    ) -> dict[str, Any]:
        """Persist a validated IANA timezone for a member scope or as household default."""
        zi = validate_timezone(tz_name)
        now_iso = utc_now_iso()
        key = (
            f"timezone.scope.{scope.strip().lower()}"
            if scope and scope.strip().lower() != "shared"
            else "timezone.default"
        )
        with self._conn() as conn:
            conn.execute(
                "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                (key, zi.key, now_iso),
            )
            if set_default_if_unset and key != "timezone.default":
                conn.execute(
                    "INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('timezone.default', ?, ?)",
                    (zi.key, now_iso),
                )
            self._log(
                conn,
                "setting",
                key,
                "updated",
                actor=actor,
                details={"timezone": zi.key, "scope": scope},
            )
        return self.get_all_timezones()

    def get_digest_settings(self, scope: str) -> dict[str, Any]:
        """Return per-member morning briefing settings (enabled, time HH:MM, last_sent_date)."""
        clean_scope = scope.strip()
        if not clean_scope or clean_scope.lower() == "shared":
            raise ValueError("Digest settings require a configured member scope.")
        key = f"digest.scope.{clean_scope.lower()}"
        sent_key = f"digest.last_sent.{clean_scope.lower()}"
        enabled = False
        send_time = "08:00"
        last_sent_date: str | None = None
        with self._conn() as conn:
            tz_name = self._resolve_tz_in_conn(conn, clean_scope).key
            row = conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
            if row and row["value"]:
                try:
                    data = json.loads(row["value"])
                    if isinstance(data, dict):
                        enabled = bool(data.get("enabled", False))
                        if isinstance(data.get("time"), str) and re.fullmatch(
                            r"(?:[01]\d|2[0-3]):[0-5]\d", data["time"].strip()
                        ):
                            send_time = data["time"].strip()
                except Exception:
                    pass
            row_sent = conn.execute(
                "SELECT value FROM settings WHERE key = ?", (sent_key,)
            ).fetchone()
            if row_sent and row_sent["value"]:
                last_sent_date = str(row_sent["value"])
        return {
            "scope": clean_scope,
            "enabled": enabled,
            "time": send_time,
            "last_sent_date": last_sent_date,
            "timezone": tz_name,
        }

    def get_all_digest_settings(self) -> dict[str, dict[str, Any]]:
        """Return morning briefing settings for all configured household members."""
        return {m: self.get_digest_settings(m) for m in get_members()}

    def set_digest_settings(
        self,
        scope: str,
        *,
        enabled: bool | None = None,
        time: str | None = None,
        actor: str = "Shared",
    ) -> dict[str, Any]:
        """Update per-member morning briefing enabled flag and/or HH:MM local time."""
        current = self.get_digest_settings(scope)
        next_enabled = current["enabled"] if enabled is None else bool(enabled)
        next_time = current["time"]
        if time is not None:
            candidate = str(time).strip()
            if not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", candidate):
                raise ValueError(f"Invalid digest time '{time}'; expected 24-hour HH:MM (e.g. '08:00').")
            next_time = candidate
        key = f"digest.scope.{current['scope'].lower()}"
        now_iso = utc_now_iso()
        with self._conn() as conn:
            conn.execute(
                "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                (key, json.dumps({"enabled": next_enabled, "time": next_time}), now_iso),
            )
            self._log(
                conn,
                "setting",
                key,
                "updated",
                actor=actor,
                details={"scope": current["scope"], "enabled": next_enabled, "time": next_time},
            )
        return self.get_digest_settings(current["scope"])

    def mark_digest_sent(self, scope: str, local_date: str) -> None:
        """Record the member's local YYYY-MM-DD date on which a morning briefing was sent."""
        clean_scope = scope.strip().lower()
        key = f"digest.last_sent.{clean_scope}"
        now_iso = utc_now_iso()
        with self._conn() as conn:
            conn.execute(
                "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                (key, local_date, now_iso),
            )

    def _alloc_id(self, conn: sqlite3.Connection, kind: CounterKind) -> str:
        prefix, table = _ID_SPECS[kind]
        while True:
            conn.execute(
                "INSERT INTO counters (name, value) VALUES (?, 1) "
                "ON CONFLICT(name) DO UPDATE SET value = value + 1",
                (kind,),
            )
            val = conn.execute(
                "SELECT value FROM counters WHERE name = ?", (kind,)
            ).fetchone()["value"]
            candidate = f"{prefix}-{val}"
            if not conn.execute(f"SELECT 1 FROM {table} WHERE id = ?", (candidate,)).fetchone():
                return candidate

    def _insert_dependency(
        self,
        conn: sqlite3.Connection,
        task_id: str | None,
        dep_type: str,
        *,
        project_id: str | None = None,
        target_task_id: str | None = None,
        target_project_id: str | None = None,
        unlock_at: str | None = None,
        description: str = "",
        source_query: str = "",
        metadata: dict[str, Any] | None = None,
        created_at: str | None = None,
    ) -> str:
        if bool(task_id) == bool(project_id):
            raise ValueError("Exactly one of task_id or project_id must be provided")
        did = self._alloc_id(conn, "dependency")
        conn.execute(
            "INSERT INTO dependencies "
            "(id, task_id, project_id, dep_type, target_task_id, target_project_id, "
            "unlock_at, description, source_query, status, metadata, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)",
            (
                did,
                task_id,
                project_id,
                dep_type,
                target_task_id,
                target_project_id,
                unlock_at,
                description,
                source_query,
                _dumps_json(metadata),
                created_at or utc_now_iso(),
            ),
        )
        return did

    def _log(
        self,
        conn: sqlite3.Connection,
        entity_type: str,
        entity_id: str,
        action: str,
        actor: str = "system",
        details: dict[str, Any] | None = None,
    ) -> None:
        conn.execute(
            "INSERT INTO activity_log (entity_type, entity_id, action, actor, details, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (entity_type, entity_id, action, actor, _dumps_json(details), utc_now_iso()),
        )

    def state_version(self) -> str:
        """Return a fast, cross-process version token that changes on any DB mutation."""
        with self._conn() as conn:
            act = conn.execute("SELECT COALESCE(MAX(id), 0) AS v FROM activity_log").fetchone()["v"]
            t_row = conn.execute(
                "SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), '') AS u FROM tasks"
            ).fetchone()
            p_row = conn.execute(
                "SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), '') AS u FROM projects"
            ).fetchone()
            d_row = conn.execute(
                "SELECT COUNT(*) AS c, COALESCE(MAX(satisfied_at), '') AS s FROM dependencies"
            ).fetchone()
            pr_row = conn.execute(
                "SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), '') AS u FROM member_presence"
            ).fetchone()
        return (
            f"{act}:{t_row['c']}:{t_row['u']}:{p_row['c']}:{p_row['u']}:"
            f"{d_row['c']}:{d_row['s']}:{pr_row['c']}:{pr_row['u']}"
        )

    # ------------------------------------------------------------------
    # Projects
    # ------------------------------------------------------------------

    def _resolve_project_id(
        self, conn: sqlite3.Connection, ref: str, *, include_deleted: bool = False
    ) -> str | None:
        """Resolve a project reference by exact ID or unique case-insensitive title."""
        del_clause = "" if include_deleted else " AND deleted_at IS NULL"
        row = conn.execute(
            f"SELECT id FROM projects WHERE id = ?{del_clause}", (ref,)
        ).fetchone()
        if row:
            return str(row["id"])
        matches = conn.execute(
            f"SELECT id FROM projects WHERE LOWER(title) = LOWER(?){del_clause}", (ref,)
        ).fetchall()
        if len(matches) == 1:
            return str(matches[0]["id"])
        if len(matches) > 1:
            ids = ", ".join(str(r["id"]) for r in matches)
            raise ValueError(f"Ambiguous project title '{ref}'; use project ID instead ({ids})")
        return None

    def _fold_description_into_meta(self, description: str | None, meta: dict[str, Any]) -> None:
        """Fold legacy `description` text into `metadata.notes` (first line) so notes is the single source of truth."""
        desc = (description or "").strip()
        if not desc:
            return
        existing_notes = str(meta.get("notes") or "").strip()
        if not existing_notes:
            meta["notes"] = desc
        elif not existing_notes.startswith(desc):
            meta["notes"] = f"{desc}\n\n{existing_notes}"

    def _validate_project_schedule(self, meta: dict[str, Any]) -> None:
        rec = normalize_recurrence(meta.get("recurrence"))
        if rec is not None and rec["mode"] == "schedule" and not meta.get("due_at"):
            raise ValueError("Scheduled repeating projects require a due date.")

    def create_project(
        self,
        title: str,
        *,
        scope: str | None = None,
        description: str = "",
        status: ProjectStatus = "active",
        priority: Priority | int = "medium",
        place: str | None = None,
        due_at: str | None = None,
        defer_until: str | None = None,
        recurrence: dict[str, Any] | RecurrenceDict | None = None,
        tags: list[str] | str | None = None,
        project_id: str | None = None,
        metadata: dict[str, Any] | None = None,
        actor: str = "Shared",
    ) -> ProjectDict:
        resolved_scope = scope if scope is not None else default_scope_for_actor(actor)
        norm_priority = normalize_priority(priority, allow_inherit=False)
        meta = dict(metadata or {})
        self._fold_description_into_meta(description, meta)
        if place is not None:
            norm_place = normalize_project_place(place)
            if norm_place is not None:
                meta["place"] = norm_place
            else:
                meta.pop("place", None)
        elif "place" in meta:
            norm_place = normalize_project_place(meta.get("place"))
            if norm_place is not None:
                meta["place"] = norm_place
            else:
                meta.pop("place", None)
        if due_at is not None:
            clean_due = str(due_at).strip()
            if clean_due:
                meta["due_at"] = clean_due
            else:
                meta.pop("due_at", None)
        if defer_until is not None:
            clean_defer = str(defer_until).strip()
            if clean_defer:
                meta["defer_until"] = clean_defer
            else:
                meta.pop("defer_until", None)
        if recurrence is not None:
            norm_rec = normalize_recurrence(recurrence)
            if norm_rec is not None:
                meta["recurrence"] = norm_rec
            else:
                meta.pop("recurrence", None)
        elif "recurrence" in meta:
            norm_rec = normalize_recurrence(meta.get("recurrence"))
            if norm_rec is not None:
                meta["recurrence"] = norm_rec
            else:
                meta.pop("recurrence", None)
        if tags is not None:
            norm_tags = normalize_tags(tags)
            if norm_tags:
                meta["tags"] = norm_tags
            else:
                meta.pop("tags", None)
        elif "tags" in meta:
            norm_tags = normalize_tags(meta.get("tags"))
            if norm_tags:
                meta["tags"] = norm_tags
            else:
                meta.pop("tags", None)
        self._validate_project_schedule(meta)
        now = utc_now_iso()
        with self._conn() as conn:
            if project_id:
                base_id = slugify(project_id)
                pid = base_id
                suffix = 2
                while conn.execute("SELECT 1 FROM projects WHERE id = ?", (pid,)).fetchone():
                    pid = f"{base_id}-{suffix}"
                    suffix += 1
            else:
                pid = self._alloc_id(conn, "project")
            conn.execute(
                "INSERT INTO projects (id, title, description, scope, status, priority, metadata, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (pid, title, "", resolved_scope, status, norm_priority, _dumps_json(meta), now, now),
            )
            self._log(
                conn,
                "project",
                pid,
                "created",
                actor=actor,
                details={"title": title, "scope": resolved_scope, "priority": norm_priority},
            )
        return self.get_project(pid)  # type: ignore[return-value]

    def _enrich_project_deps(
        self,
        conn: sqlite3.Connection,
        proj: ProjectDict,
        now: datetime,
    ) -> ProjectDict:
        pid = proj["id"]
        proj_tz = self._resolve_tz_in_conn(conn, proj["scope"])
        dep_rows = conn.execute(
            "SELECT * FROM dependencies WHERE project_id = ? ORDER BY created_at ASC",
            (pid,),
        ).fetchall()
        dependencies: list[DependencyDict] = []
        active_blockers: list[DependencyDict] = []
        for d in dep_rows:
            d_dict = self._row_to_dep(d)
            satisfied = self._is_dep_satisfied(conn, d, now, task_tz=proj_tz)
            d_dict["is_satisfied"] = satisfied
            self._attach_dep_target_status(conn, d_dict)
            dependencies.append(d_dict)
            if not satisfied:
                active_blockers.append(d_dict)
        proj["dependencies"] = dependencies
        proj["blockers"] = active_blockers
        proj["is_blocked"] = len(active_blockers) > 0
        return proj

    def _attach_dep_target_status(
        self,
        conn: sqlite3.Connection,
        d_dict: DependencyDict,
    ) -> None:
        if d_dict["dep_type"] == "task":
            target_row = (
                conn.execute(
                    "SELECT t.status, t.deleted_at, p.status AS project_status, p.title AS project_title "
                    "FROM tasks t LEFT JOIN projects p ON p.id = t.project_id WHERE t.id = ?",
                    (d_dict["target_task_id"],),
                ).fetchone()
                if d_dict.get("target_task_id")
                else None
            )
            if target_row is None:
                d_dict["target_status"] = "missing"
                d_dict["target_project_status"] = None
                d_dict["target_project_title"] = None
            else:
                d_dict["target_status"] = (
                    "trashed" if target_row["deleted_at"] is not None else target_row["status"]
                )
                d_dict["target_project_status"] = target_row["project_status"]
                d_dict["target_project_title"] = target_row["project_title"]
        elif d_dict["dep_type"] == "project":
            target_proj = (
                conn.execute(
                    "SELECT status, deleted_at, title FROM projects WHERE id = ?",
                    (d_dict["target_project_id"],),
                ).fetchone()
                if d_dict.get("target_project_id")
                else None
            )
            if target_proj is None:
                d_dict["target_status"] = "missing"
                d_dict["target_project_status"] = None
                d_dict["target_project_title"] = None
            else:
                t_status = (
                    "trashed" if target_proj["deleted_at"] is not None else target_proj["status"]
                )
                d_dict["target_status"] = t_status
                d_dict["target_project_status"] = target_proj["status"]
                d_dict["target_project_title"] = target_proj["title"]

    def get_project(
        self, project_id: str, *, include_deleted: bool = False, as_of: datetime | None = None
    ) -> ProjectDict | None:
        now = as_of or utc_now()
        with self._conn() as conn:
            resolved = self._resolve_project_id(conn, project_id, include_deleted=include_deleted)
            if not resolved:
                return None
            del_clause = "" if include_deleted else " AND deleted_at IS NULL"
            row = conn.execute(
                f"SELECT * FROM projects WHERE id = ?{del_clause}", (resolved,)
            ).fetchone()
            if not row:
                return None
            return self._enrich_project_deps(conn, self._row_to_project(row), now)

    def list_projects(
        self,
        *,
        scope: str | None = None,
        status: ProjectStatus | None = None,
        include_deleted: bool = False,
        as_of: datetime | None = None,
    ) -> list[ProjectDict]:
        now = as_of or utc_now()
        clauses: list[str] = []
        params: list[Any] = []
        if not include_deleted:
            clauses.append("deleted_at IS NULL")
        if scope:
            clauses.append("LOWER(scope) = LOWER(?)")
            params.append(scope)
        if status:
            clauses.append("LOWER(status) = LOWER(?)")
            params.append(status)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        sql = f"SELECT * FROM projects {where} ORDER BY updated_at DESC"
        with self._conn() as conn:
            rows = conn.execute(sql, params).fetchall()
            projects = [self._enrich_project_deps(conn, self._row_to_project(r), now) for r in rows]
        projects.sort(key=lambda p: (-PRIORITY_RANK.get(p["priority"], 2), p["title"].lower()))
        return projects

    def update_project(
        self,
        project_id: str,
        *,
        title: str | None = None,
        description: str | None = None,
        scope: str | None = None,
        status: ProjectStatus | None = None,
        priority: Priority | int | None = None,
        place: str | None = None,
        clear_place: bool = False,
        due_at: str | None = None,
        clear_due_at: bool = False,
        defer_until: str | None = None,
        clear_defer_until: bool = False,
        recurrence: dict[str, Any] | RecurrenceDict | None = None,
        clear_recurrence: bool = False,
        tags: list[str] | str | None = None,
        metadata: dict[str, Any] | None = None,
        merge_metadata: bool = True,
        complete_open_tasks: bool = False,
        expected_updated_at: str | None = None,
        actor: str = "system",
    ) -> ProjectDict:
        with self._write_conn() as conn:
            resolved_id = self._resolve_project_id(conn, project_id)
            if not resolved_id:
                raise KeyError(f"Project not found: {project_id}")
            project_id = resolved_id
            existing = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
            if not existing:
                raise KeyError(f"Project not found: {project_id}")
            if expected_updated_at is not None and existing["updated_at"] != expected_updated_at:
                raise ConflictError(
                    f"Project {project_id} was updated elsewhere since you opened it.",
                    entity_type="project",
                    entity_id=project_id,
                    expected_updated_at=expected_updated_at,
                    actual_updated_at=str(existing["updated_at"]),
                    current=self._row_to_project(existing),
                )
            updates: dict[str, Any] = {}
            if title is not None:
                updates["title"] = title
            if description is not None:
                updates["description"] = ""
            if scope is not None:
                updates["scope"] = scope
            if status is not None:
                updates["status"] = status
            if priority is not None:
                updates["priority"] = normalize_priority(priority, allow_inherit=False)
            if (
                metadata is not None
                or (description is not None and description.strip())
                or place is not None
                or clear_place
                or due_at is not None
                or clear_due_at
                or defer_until is not None
                or clear_defer_until
                or recurrence is not None
                or clear_recurrence
                or tags is not None
            ):
                merged = _loads_json(existing["metadata"]) if merge_metadata else {}
                if metadata is not None:
                    merged.update(metadata)
                self._fold_description_into_meta(description, merged)
                if clear_place:
                    merged.pop("place", None)
                elif place is not None:
                    norm_place = normalize_project_place(place)
                    if norm_place is not None:
                        merged["place"] = norm_place
                    else:
                        merged.pop("place", None)
                elif "place" in merged:
                    norm_place = normalize_project_place(merged.get("place"))
                    if norm_place is not None:
                        merged["place"] = norm_place
                    else:
                        merged.pop("place", None)
                if clear_due_at:
                    merged.pop("due_at", None)
                elif due_at is not None:
                    clean_due = str(due_at).strip()
                    if clean_due:
                        merged["due_at"] = clean_due
                    else:
                        merged.pop("due_at", None)
                if clear_defer_until:
                    merged.pop("defer_until", None)
                elif defer_until is not None:
                    clean_defer = str(defer_until).strip()
                    if clean_defer:
                        merged["defer_until"] = clean_defer
                    else:
                        merged.pop("defer_until", None)
                if clear_recurrence:
                    merged.pop("recurrence", None)
                elif recurrence is not None:
                    norm_rec = normalize_recurrence(recurrence)
                    if norm_rec is not None:
                        merged["recurrence"] = norm_rec
                    else:
                        merged.pop("recurrence", None)
                elif "recurrence" in merged:
                    norm_rec = normalize_recurrence(merged.get("recurrence"))
                    if norm_rec is not None:
                        merged["recurrence"] = norm_rec
                    else:
                        merged.pop("recurrence", None)
                if tags is not None:
                    norm_tags = normalize_tags(tags)
                    if norm_tags:
                        merged["tags"] = norm_tags
                    else:
                        merged.pop("tags", None)
                elif "tags" in merged:
                    norm_tags = normalize_tags(merged.get("tags"))
                    if norm_tags:
                        merged["tags"] = norm_tags
                    else:
                        merged.pop("tags", None)
                self._validate_project_schedule(merged)
                if normalize_recurrence(merged.get("recurrence")) is not None:
                    child_rows = conn.execute(
                        "SELECT id, title, metadata FROM tasks WHERE project_id = ? AND deleted_at IS NULL",
                        (project_id,),
                    ).fetchall()
                    for crow in child_rows:
                        cmeta = _loads_json(crow["metadata"])
                        if normalize_recurrence(cmeta.get("recurrence")) is not None:
                            raise ValueError(
                                f"Child task '{crow['title']}' has its own recurrence. "
                                "Clear it before making this project repeat."
                            )
                updates["metadata"] = _dumps_json(merged)
            if updates:
                now_iso = utc_now_iso()
                updates["updated_at"] = now_iso
                set_sql = ", ".join(f"{k} = ?" for k in updates)
                conn.execute(
                    f"UPDATE projects SET {set_sql} WHERE id = ?",
                    [*updates.values(), project_id],
                )
                completed_task_ids: list[str] = []
                if status and status.lower() == "completed":
                    if complete_open_tasks:
                        open_rows = conn.execute(
                            "SELECT id FROM tasks WHERE project_id = ? AND status IN ('todo', 'in_progress', 'on_hold')",
                            (project_id,),
                        ).fetchall()
                        completed_task_ids = [r["id"] for r in open_rows]
                        if completed_task_ids:
                            conn.execute(
                                "UPDATE tasks SET status = 'done', completed_at = ?, updated_at = ? "
                                "WHERE project_id = ? AND status IN ('todo', 'in_progress', 'on_hold')",
                                (now_iso, now_iso, project_id),
                            )
                    # Auto-satisfy any pending dependencies waiting on this project
                    conn.execute(
                        "UPDATE dependencies SET status = 'satisfied', satisfied_at = ?, satisfied_by = ? "
                        "WHERE dep_type = 'project' AND target_project_id = ? AND status = 'pending'",
                        (now_iso, f"project:{project_id}", project_id),
                    )
                self._log(
                    conn,
                    "project",
                    project_id,
                    "updated",
                    actor=actor,
                    details={**updates, **({"completed_task_ids": completed_task_ids} if completed_task_ids else {})},
                )
        return self.get_project(project_id)  # type: ignore[return-value]

    def move_project_scope(
        self,
        project_id: str,
        new_scope: str,
        *,
        cascade_tasks: CascadeMode = "none",
        actor: str = "Shared",
    ) -> dict[str, Any]:
        """Move a project to a different scope (e.g., member <-> Shared).

        cascade_tasks:
          - 'none': update only the project's scope; keep individual task scopes intact.
          - 'matching': also move open tasks whose scope matched the project's old scope.
          - 'all': also move all open tasks in this project to new_scope.
        """
        if cascade_tasks not in ("none", "matching", "all"):
            raise ValueError("cascade_tasks must be 'none', 'matching', or 'all'")

        now = utc_now_iso()
        updated_task_ids: list[str] = []
        with self._conn() as conn:
            resolved_id = self._resolve_project_id(conn, project_id)
            if not resolved_id:
                raise KeyError(f"Project not found: {project_id}")
            project_id = resolved_id
            existing = conn.execute(
                "SELECT * FROM projects WHERE id = ?", (project_id,)
            ).fetchone()
            if not existing:
                raise KeyError(f"Project not found: {project_id}")
            from_scope = existing["scope"]

            conn.execute(
                "UPDATE projects SET scope = ?, updated_at = ? WHERE id = ?",
                (new_scope, now, project_id),
            )

            if cascade_tasks == "matching":
                rows = conn.execute(
                    "SELECT id FROM tasks WHERE project_id = ? "
                    "AND status IN ('todo', 'in_progress', 'on_hold') AND LOWER(scope) = LOWER(?)",
                    (project_id, from_scope),
                ).fetchall()
                updated_task_ids = [r["id"] for r in rows]
            elif cascade_tasks == "all":
                rows = conn.execute(
                    "SELECT id FROM tasks WHERE project_id = ? "
                    "AND status IN ('todo', 'in_progress', 'on_hold')",
                    (project_id,),
                ).fetchall()
                updated_task_ids = [r["id"] for r in rows]

            for tid in updated_task_ids:
                conn.execute(
                    "UPDATE tasks SET scope = ?, updated_at = ? WHERE id = ?",
                    (new_scope, now, tid),
                )

            self._log(
                conn,
                "project",
                project_id,
                "scope_moved",
                actor=actor,
                details={
                    "from_scope": from_scope,
                    "to_scope": new_scope,
                    "cascade_tasks": cascade_tasks,
                    "updated_task_ids": updated_task_ids,
                },
            )

        return {
            "project": self.get_project(project_id),
            "from_scope": from_scope,
            "to_scope": new_scope,
            "cascade_tasks": cascade_tasks,
            "updated_task_ids": updated_task_ids,
        }

    def delete_project(
        self,
        project_id: str,
        *,
        delete_tasks: bool = False,
        permanent: bool = False,
        actor: str = "Shared",
    ) -> dict[str, Any]:
        """Soft-delete (Trash) a project by default; pass permanent=True to purge forever."""
        now_iso = utc_now_iso()
        with self._conn() as conn:
            resolved_id = self._resolve_project_id(conn, project_id, include_deleted=permanent)
            if not resolved_id:
                raise KeyError(f"Project not found: {project_id}")
            project_id = resolved_id
            existing = conn.execute(
                "SELECT id, title, scope, deleted_at FROM projects WHERE id = ?", (project_id,)
            ).fetchone()
            if not existing:
                raise KeyError(f"Project not found: {project_id}")

            deleted_task_ids: list[str] = []
            if permanent:
                if delete_tasks:
                    rows = conn.execute(
                        "SELECT id FROM tasks WHERE project_id = ?", (project_id,)
                    ).fetchall()
                    deleted_task_ids = [r["id"] for r in rows]
                    conn.execute("DELETE FROM tasks WHERE project_id = ?", (project_id,))
                else:
                    conn.execute(
                        "UPDATE tasks SET project_id = NULL, updated_at = ? WHERE project_id = ?",
                        (now_iso, project_id),
                    )
                conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
                action = "deleted"
            else:
                if delete_tasks:
                    rows = conn.execute(
                        "SELECT id FROM tasks WHERE project_id = ? AND deleted_at IS NULL",
                        (project_id,),
                    ).fetchall()
                    deleted_task_ids = [r["id"] for r in rows]
                    conn.execute(
                        "UPDATE tasks SET deleted_at = ?, updated_at = ? "
                        "WHERE project_id = ? AND deleted_at IS NULL",
                        (now_iso, now_iso, project_id),
                    )
                else:
                    conn.execute(
                        "UPDATE tasks SET project_id = NULL, updated_at = ? "
                        "WHERE project_id = ? AND deleted_at IS NULL",
                        (now_iso, project_id),
                    )
                conn.execute(
                    "UPDATE projects SET deleted_at = ?, updated_at = ? WHERE id = ?",
                    (now_iso, now_iso, project_id),
                )
                action = "trashed"

            self._log(
                conn,
                "project",
                project_id,
                action,
                actor=actor,
                details={
                    "title": existing["title"],
                    "delete_tasks": delete_tasks,
                    "deleted_task_ids": deleted_task_ids,
                    "permanent": permanent,
                },
            )
        return {
            "deleted": True,
            "trashed": not permanent,
            "permanent": permanent,
            "project_id": project_id,
            "title": existing["title"],
            "deleted_task_ids": deleted_task_ids,
        }

    def restore_project(
        self,
        project_id: str,
        *,
        restore_tasks: bool = True,
        actor: str = "Shared",
    ) -> dict[str, Any]:
        """Restore a soft-deleted project from Trash (optionally restoring its trashed tasks)."""
        now_iso = utc_now_iso()
        restored_task_ids: list[str] = []
        with self._conn() as conn:
            existing = conn.execute(
                "SELECT id, title, deleted_at FROM projects WHERE id = ?", (project_id,)
            ).fetchone()
            if not existing:
                raise KeyError(f"Project not found: {project_id}")
            conn.execute(
                "UPDATE projects SET deleted_at = NULL, updated_at = ? WHERE id = ?",
                (now_iso, project_id),
            )
            if restore_tasks:
                rows = conn.execute(
                    "SELECT id FROM tasks WHERE project_id = ? AND deleted_at IS NOT NULL",
                    (project_id,),
                ).fetchall()
                restored_task_ids = [r["id"] for r in rows]
                if restored_task_ids:
                    conn.execute(
                        "UPDATE tasks SET deleted_at = NULL, updated_at = ? "
                        "WHERE project_id = ? AND deleted_at IS NOT NULL",
                        (now_iso, project_id),
                    )
            self._log(
                conn,
                "project",
                project_id,
                "restored",
                actor=actor,
                details={"title": existing["title"], "restored_task_ids": restored_task_ids},
            )
        return {
            "restored": True,
            "project": self.get_project(project_id),
            "restored_task_ids": restored_task_ids,
        }

    def _row_to_project(self, row: sqlite3.Row) -> ProjectDict:
        meta = _loads_json(row["metadata"])
        due_raw = meta.get("due_at")
        defer_raw = meta.get("defer_until")
        return {
            "id": row["id"],
            "title": row["title"],
            "description": row["description"],
            "scope": row["scope"],
            "status": row["status"],
            "priority": normalize_priority(row["priority"], allow_inherit=False),
            "place": normalize_project_place(meta.get("place")),
            "due_at": str(due_raw).strip() if due_raw else None,
            "defer_until": str(defer_raw).strip() if defer_raw else None,
            "recurrence": normalize_recurrence(meta.get("recurrence")),
            "can_undo_roll": bool(meta.get("last_roll")),
            "tags": normalize_tags(meta.get("tags")),
            "metadata": meta,
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "deleted_at": row["deleted_at"],
        }

    # ------------------------------------------------------------------
    # Tasks
    # ------------------------------------------------------------------

    def _find_task_by_client_request_id(
        self, conn: sqlite3.Connection, client_request_id: str | None
    ) -> str | None:
        if not client_request_id:
            return None
        key = str(client_request_id).strip()[:128]
        if not key:
            return None
        row = conn.execute(
            "SELECT id FROM tasks WHERE json_extract(metadata, '$.client_request_id') = ? LIMIT 1",
            (key,),
        ).fetchone()
        return str(row["id"]) if row else None

    def create_task(
        self,
        title: str,
        *,
        project_id: str | None = None,
        scope: str | None = None,
        description: str = "",
        status: TaskStatus = "todo",
        priority: TaskPriority | int | None = None,
        place: str | None = None,
        due_at: str | None = None,
        defer_until: str | None = None,
        recurrence: dict[str, Any] | RecurrenceDict | None = None,
        remind_at: str | None = None,
        checklist: list[Any] | None = None,
        checklist_ordered: bool | None = None,
        tags: list[str] | str | None = None,
        metadata: dict[str, Any] | None = None,
        client_request_id: str | None = None,
        actor: str = "Shared",
    ) -> TaskDict:
        resolved_scope = scope if scope is not None else default_scope_for_actor(actor)
        norm_priority = normalize_priority(priority, allow_inherit=True)
        meta = dict(metadata or {})
        req_id = str(client_request_id or meta.get("client_request_id") or "").strip()[:128]
        if req_id:
            meta["client_request_id"] = req_id
        else:
            meta.pop("client_request_id", None)
        self._fold_description_into_meta(description, meta)
        if place is not None:
            norm_task_place = normalize_task_place(place)
            if norm_task_place == "inherit":
                meta.pop("place", None)
            else:
                meta["place"] = norm_task_place
        elif "place" in meta:
            norm_task_place = normalize_task_place(meta.get("place"))
            if norm_task_place == "inherit":
                meta.pop("place", None)
            else:
                meta["place"] = norm_task_place
        if recurrence is not None:
            norm_rec = normalize_recurrence(recurrence)
            if norm_rec is not None:
                meta["recurrence"] = norm_rec
            else:
                meta.pop("recurrence", None)
        elif "recurrence" in meta:
            norm_rec = normalize_recurrence(meta.get("recurrence"))
            if norm_rec is not None:
                meta["recurrence"] = norm_rec
            else:
                meta.pop("recurrence", None)
        if remind_at is not None:
            norm_rem = normalize_remind_at(remind_at)
            if norm_rem is not None:
                meta["remind_at"] = norm_rem
                meta.pop("reminded_at", None)
            else:
                meta.pop("remind_at", None)
                meta.pop("reminded_at", None)
        elif "remind_at" in meta:
            norm_rem = normalize_remind_at(meta.get("remind_at"))
            if norm_rem is not None:
                meta["remind_at"] = norm_rem
            else:
                meta.pop("remind_at", None)
        if checklist is not None:
            meta["checklist"] = normalize_checklist(checklist)
        elif "checklist" in meta and isinstance(meta["checklist"], list):
            meta["checklist"] = normalize_checklist(meta["checklist"])
        if checklist_ordered is not None:
            meta["checklist_ordered"] = bool(checklist_ordered)
        if tags is not None:
            norm_tags = normalize_tags(tags)
            if norm_tags:
                meta["tags"] = norm_tags
            else:
                meta.pop("tags", None)
        elif "tags" in meta:
            norm_tags = normalize_tags(meta.get("tags"))
            if norm_tags:
                meta["tags"] = norm_tags
            else:
                meta.pop("tags", None)
        now = utc_now_iso()
        existing_tid: str | None = None
        with self._write_conn() as conn:
            existing_tid = self._find_task_by_client_request_id(conn, req_id or None)
            if existing_tid is None:
                if project_id:
                    resolved_proj = self._resolve_project_id(conn, project_id)
                    if not resolved_proj:
                        raise KeyError(f"Project not found: {project_id}")
                    project_id = resolved_proj
                    if meta.get("recurrence"):
                        prow = conn.execute(
                            "SELECT title, metadata FROM projects WHERE id = ?",
                            (project_id,),
                        ).fetchone()
                        if prow and normalize_recurrence(_loads_json(prow["metadata"]).get("recurrence")):
                            raise ValueError(
                                f"Tasks inside repeating project '{prow['title']}' cannot have their own recurrence."
                            )
                tid = self._alloc_id(conn, "task")
                completed_at = now if status == "done" else None
                conn.execute(
                    "INSERT INTO tasks "
                    "(id, project_id, title, description, scope, status, priority, due_at, defer_until, metadata, created_at, updated_at, completed_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        tid,
                        project_id,
                        title,
                        "",
                        resolved_scope,
                        status,
                        norm_priority,
                        due_at,
                        defer_until,
                        _dumps_json(meta),
                        now,
                        now,
                        completed_at,
                    ),
                )
                self._log(
                    conn,
                    "task",
                    tid,
                    "created",
                    actor=actor,
                    details={"title": title, "project_id": project_id, "scope": resolved_scope},
                )
        return self.get_task(existing_tid or tid)  # type: ignore[return-value]

    def create_task_graph(
        self,
        title: str,
        *,
        project_id: str | None = None,
        scope: str | None = None,
        description: str = "",
        status: TaskStatus = "todo",
        priority: TaskPriority | int | None = None,
        place: str | None = None,
        due_at: str | None = None,
        defer_until: str | None = None,
        recurrence: dict[str, Any] | RecurrenceDict | None = None,
        remind_at: str | None = None,
        checklist: list[Any] | None = None,
        checklist_ordered: bool | None = None,
        tags: list[str] | str | None = None,
        metadata: dict[str, Any] | None = None,
        blockers: list[dict[str, Any]] | None = None,
        client_request_id: str | None = None,
        actor: str = "Shared",
    ) -> dict[str, Any]:
        """Atomically create a task along with staged blockers (including new prerequisite tasks).

        Uses sequential ``t-N`` / ``d-N`` IDs assigned server-side inside one SQLite
        transaction. A blocker with ``dep_type == "task_new"`` creates a prerequisite
        task first and links the new parent task to it. Idempotent on ``client_request_id``.
        """
        resolved_scope = scope if scope is not None else default_scope_for_actor(actor)
        norm_priority = normalize_priority(priority, allow_inherit=True)
        meta = dict(metadata or {})
        req_id = str(client_request_id or meta.get("client_request_id") or "").strip()[:128]
        if req_id:
            meta["client_request_id"] = req_id
        else:
            meta.pop("client_request_id", None)
        self._fold_description_into_meta(description, meta)
        if place is not None:
            norm_task_place = normalize_task_place(place)
            if norm_task_place == "inherit":
                meta.pop("place", None)
            else:
                meta["place"] = norm_task_place
        elif "place" in meta:
            norm_task_place = normalize_task_place(meta.get("place"))
            if norm_task_place == "inherit":
                meta.pop("place", None)
            else:
                meta["place"] = norm_task_place
        if recurrence is not None:
            norm_rec = normalize_recurrence(recurrence)
            if norm_rec is not None:
                meta["recurrence"] = norm_rec
            else:
                meta.pop("recurrence", None)
        if remind_at is not None:
            norm_rem = normalize_remind_at(remind_at)
            if norm_rem is not None:
                meta["remind_at"] = norm_rem
                meta.pop("reminded_at", None)
            else:
                meta.pop("remind_at", None)
        if checklist is not None:
            meta["checklist"] = normalize_checklist(checklist)
        if checklist_ordered is not None:
            meta["checklist_ordered"] = bool(checklist_ordered)
        if tags is not None:
            norm_tags = normalize_tags(tags)
            if norm_tags:
                meta["tags"] = norm_tags
            else:
                meta.pop("tags", None)

        now_iso = utc_now_iso()
        prereq_ids: list[str] = []
        existing_tid: str | None = None
        existing_prereq_ids: list[str] = []
        with self._write_conn() as conn:
            existing_tid = self._find_task_by_client_request_id(conn, req_id or None)
            if existing_tid is not None:
                dep_rows = conn.execute(
                    "SELECT target_task_id FROM dependencies WHERE task_id = ? AND dep_type = 'task' AND target_task_id IS NOT NULL",
                    (existing_tid,),
                ).fetchall()
                existing_prereq_ids = [str(r["target_task_id"]) for r in dep_rows]
                tid = existing_tid
            else:
                resolved_proj: str | None = None
                if project_id:
                    resolved_proj = self._resolve_project_id(conn, project_id)
                    if not resolved_proj:
                        raise KeyError(f"Project not found: {project_id}")
                tid = self._alloc_id(conn, "task")
                conn.execute(
                    "INSERT INTO tasks (id, project_id, title, description, scope, status, priority, due_at, defer_until, metadata, created_at, updated_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        tid,
                        resolved_proj,
                        title,
                        "",
                        resolved_scope,
                        status,
                        norm_priority,
                        due_at,
                        defer_until,
                        _dumps_json(meta),
                        now_iso,
                        now_iso,
                    ),
                )
                self._log(
                    conn,
                    "task",
                    tid,
                    "created",
                    actor=actor,
                    details={"title": title, "project_id": resolved_proj, "scope": resolved_scope},
                )

                for raw_b in blockers or []:
                    dep_type = str(raw_b.get("dep_type") or "").strip().lower()
                    if dep_type == "task_new":
                        pre_title = str(raw_b.get("title") or "").strip()
                        if not pre_title:
                            raise ValueError("Prerequisite task title cannot be empty.")
                        pre_proj = resolved_proj
                        raw_pre_proj = raw_b.get("project_id")
                        if raw_pre_proj is not None:
                            if str(raw_pre_proj).strip():
                                pre_proj = self._resolve_project_id(conn, str(raw_pre_proj))
                                if not pre_proj:
                                    raise KeyError(f"Project not found: {raw_pre_proj}")
                            else:
                                pre_proj = None
                        pre_scope = str(raw_b.get("scope") or resolved_scope)
                        pre_prio = normalize_priority(
                            raw_b.get("priority") if raw_b.get("priority") is not None else norm_priority,
                            allow_inherit=True,
                        )
                        pre_meta: dict[str, Any] = {}
                        raw_pre_place = raw_b.get("place")
                        if raw_pre_place is not None:
                            norm_pp = normalize_task_place(str(raw_pre_place))
                            if norm_pp != "inherit":
                                pre_meta["place"] = norm_pp
                        elif meta.get("place"):
                            pre_meta["place"] = meta["place"]
                        pre_id = self._alloc_id(conn, "task")
                        conn.execute(
                            "INSERT INTO tasks (id, project_id, title, description, scope, status, priority, due_at, defer_until, metadata, created_at, updated_at) "
                            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                            (
                                pre_id,
                                pre_proj,
                                pre_title,
                                "",
                                pre_scope,
                                "todo",
                                pre_prio,
                                None,
                                None,
                                _dumps_json(pre_meta),
                                now_iso,
                                now_iso,
                            ),
                        )
                        prereq_ids.append(pre_id)
                        self._log(
                            conn,
                            "task",
                            pre_id,
                            "created",
                            actor=actor,
                            details={"title": pre_title, "project_id": pre_proj, "scope": pre_scope, "blocker_for": tid},
                        )
                        self._insert_dependency(
                            conn,
                            tid,
                            "task",
                            target_task_id=pre_id,
                            description=pre_title,
                            created_at=now_iso,
                        )
                    elif dep_type == "task":
                        target_id = str(raw_b.get("target_task_id") or "").strip()
                        if not target_id:
                            raise ValueError("Task blocker requires target_task_id.")
                        t_row = conn.execute("SELECT id, title FROM tasks WHERE id = ?", (target_id,)).fetchone()
                        if not t_row:
                            raise KeyError(f"Task not found: {target_id}")
                        desc = str(raw_b.get("description") or t_row["title"])
                        self._insert_dependency(
                            conn,
                            tid,
                            "task",
                            target_task_id=target_id,
                            description=desc,
                            created_at=now_iso,
                        )
                    elif dep_type == "date":
                        unlock_at = str(raw_b.get("unlock_at") or "").strip()
                        if not unlock_at:
                            raise ValueError("Date blocker requires unlock_at.")
                        desc = str(raw_b.get("description") or f"Until {unlock_at}")
                        self._insert_dependency(
                            conn,
                            tid,
                            "date",
                            unlock_at=unlock_at,
                            description=desc,
                            created_at=now_iso,
                        )
                    elif dep_type in ("email", "external"):
                        source_query = str(raw_b.get("source_query") or "").strip()
                        desc = str(raw_b.get("description") or source_query or "Waiting")
                        self._insert_dependency(
                            conn,
                            tid,
                            dep_type,
                            description=desc,
                            source_query=source_query,
                            created_at=now_iso,
                        )
                    else:
                        raise ValueError(f"Unsupported blocker dep_type: {dep_type!r}")

        if existing_tid is not None:
            existing_task = self.get_task(existing_tid)
            existing_prereqs: list[TaskDict] = []
            if existing_prereq_ids:
                now_dt = utc_now()
                with self._conn() as conn:
                    p_rows = conn.execute(
                        "SELECT t.*, p.title AS project_title, p.scope AS project_scope, "
                        "p.status AS project_status, p.priority AS project_priority, "
                        "p.metadata AS project_metadata "
                        "FROM tasks t LEFT JOIN projects p ON p.id = t.project_id "
                        f"WHERE t.id IN ({','.join('?' for _ in existing_prereq_ids)}) ORDER BY t.rowid ASC",
                        existing_prereq_ids,
                    ).fetchall()
                    existing_prereqs = self._enrich_tasks_batch(conn, p_rows, now_dt)
            return {"task": existing_task, "created_prereqs": existing_prereqs, "idempotent_replay": True}

        parent_task = self.get_task(tid)
        created_prereqs: list[TaskDict] = []
        if prereq_ids:
            now_dt = utc_now()
            with self._conn() as conn:
                p_rows = conn.execute(
                    "SELECT t.*, p.title AS project_title, p.scope AS project_scope, "
                    "p.status AS project_status, p.priority AS project_priority, "
                    "p.metadata AS project_metadata "
                    "FROM tasks t LEFT JOIN projects p ON p.id = t.project_id "
                    f"WHERE t.id IN ({','.join('?' for _ in prereq_ids)}) ORDER BY t.rowid ASC",
                    prereq_ids,
                ).fetchall()
                created_prereqs = [self._enrich_task(conn, r, now_dt) for r in p_rows]
        return {"task": parent_task, "created_prereqs": created_prereqs}

    def get_task(
        self,
        task_id: str,
        *,
        as_of: datetime | None = None,
        include_deleted: bool = False,
    ) -> TaskDict | None:
        now = as_of or utc_now()
        del_clause = "" if include_deleted else " AND t.deleted_at IS NULL"
        with self._conn() as conn:
            row = conn.execute(
                "SELECT t.*, p.title AS project_title, p.scope AS project_scope, "
                "p.status AS project_status, p.priority AS project_priority, p.metadata AS project_metadata "
                "FROM tasks t LEFT JOIN projects p ON p.id = t.project_id "
                f"WHERE t.id = ?{del_clause}",
                (task_id,),
            ).fetchone()
            if not row:
                return None
            return self._enrich_task(conn, row, now)

    def list_tasks(
        self,
        *,
        project_id: str | None = None,
        scope: str | None = None,
        include_shared: bool = False,
        status: TaskStatus | None = None,
        tag: str | None = None,
        only_blocked: bool = False,
        include_deleted: bool = False,
        as_of: datetime | None = None,
    ) -> list[TaskDict]:
        now = as_of or utc_now()
        clauses: list[str] = []
        params: list[Any] = []
        if not include_deleted:
            clauses.append("t.deleted_at IS NULL")
        if scope:
            if include_shared and scope.lower() != "shared":
                clauses.append("(LOWER(t.scope) = LOWER(?) OR LOWER(t.scope) = 'shared')")
                params.append(scope)
            else:
                clauses.append("LOWER(t.scope) = LOWER(?)")
                params.append(scope)
        if status:
            clauses.append("LOWER(t.status) = LOWER(?)")
            params.append(status)
        with self._conn() as conn:
            if project_id:
                if project_id.strip().lower() == "none":
                    clauses.append("t.project_id IS NULL")
                else:
                    resolved_proj = self._resolve_project_id(conn, project_id)
                    clauses.append("t.project_id = ?")
                    params.append(resolved_proj or project_id)
            where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
            sql = (
                "SELECT t.*, p.title AS project_title, p.scope AS project_scope, "
                "p.status AS project_status, p.priority AS project_priority, p.metadata AS project_metadata "
                f"FROM tasks t LEFT JOIN projects p ON p.id = t.project_id {where} "
                "ORDER BY t.rowid DESC"
            )
            rows = conn.execute(sql, params).fetchall()
            tasks = self._enrich_tasks_batch(conn, rows, now)
        if tag:
            want_tag = normalize_tag(tag)
            tasks = [t for t in tasks if want_tag in (t.get("tags") or [])]
        if only_blocked:
            tasks = [
                t
                for t in tasks
                if t["status"] in ("todo", "in_progress")
                and (t["project_id"] is None or t["project_status"] == "active")
                and len(t["blockers"]) > 0
            ]
        if status and status.lower() == "done":
            tasks.sort(
                key=lambda t: t["completed_at"] or t["updated_at"] or "",
                reverse=True,
            )
        else:
            tasks.sort(key=lambda t: t["created_at"], reverse=True)
            tasks.sort(
                key=lambda t: (
                    -PRIORITY_RANK.get(t["effective_priority"], 2),
                    0 if t.get("priority_warning") else 1,
                    t["due_at"] or "9999-12-31",
                )
            )
        return tasks

    def update_task(
        self,
        task_id: str,
        *,
        title: str | None = None,
        description: str | None = None,
        project_id: str | None = None,
        clear_project: bool = False,
        scope: str | None = None,
        status: TaskStatus | None = None,
        priority: TaskPriority | int | None = None,
        place: str | None = None,
        clear_place: bool = False,
        due_at: str | None = None,
        clear_due_at: bool = False,
        defer_until: str | None = None,
        clear_defer_until: bool = False,
        recurrence: dict[str, Any] | RecurrenceDict | None = None,
        clear_recurrence: bool = False,
        remind_at: str | None = None,
        clear_remind_at: bool = False,
        checklist: list[Any] | None = None,
        checklist_ordered: bool | None = None,
        tags: list[str] | str | None = None,
        metadata: dict[str, Any] | None = None,
        merge_metadata: bool = True,
        expected_updated_at: str | None = None,
        actor: str = "system",
    ) -> TaskDict:
        with self._write_conn() as conn:
            existing = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
            if not existing:
                raise KeyError(f"Task not found: {task_id}")
            if expected_updated_at is not None and existing["updated_at"] != expected_updated_at:
                current_row = conn.execute(
                    "SELECT t.*, p.title AS project_title, p.scope AS project_scope, "
                    "p.status AS project_status, p.priority AS project_priority, p.metadata AS project_metadata "
                    "FROM tasks t LEFT JOIN projects p ON p.id = t.project_id WHERE t.id = ?",
                    (task_id,),
                ).fetchone()
                raise ConflictError(
                    f"Task {task_id} was updated elsewhere since you opened it.",
                    entity_type="task",
                    entity_id=task_id,
                    expected_updated_at=expected_updated_at,
                    actual_updated_at=str(existing["updated_at"]),
                    current=self._enrich_task(conn, current_row, utc_now()) if current_row else None,
                )
            updates: dict[str, Any] = {}
            if title is not None:
                updates["title"] = title
            if description is not None:
                updates["description"] = ""
            if clear_project:
                updates["project_id"] = None
            elif project_id is not None:
                resolved_proj = self._resolve_project_id(conn, project_id)
                if not resolved_proj:
                    raise KeyError(f"Project not found: {project_id}")
                updates["project_id"] = resolved_proj
            if scope is not None:
                updates["scope"] = scope
            if status is not None:
                updates["status"] = status
                if status == "done" and existing["completed_at"] is None:
                    updates["completed_at"] = utc_now_iso()
                elif status != "done":
                    updates["completed_at"] = None
            if priority is not None:
                updates["priority"] = normalize_priority(priority, allow_inherit=True)
            if clear_due_at:
                updates["due_at"] = None
            elif due_at is not None:
                updates["due_at"] = due_at
            if clear_defer_until:
                updates["defer_until"] = None
            elif defer_until is not None:
                updates["defer_until"] = defer_until
            if (
                metadata is not None
                or (description is not None and description.strip())
                or recurrence is not None
                or clear_recurrence
                or remind_at is not None
                or clear_remind_at
                or checklist is not None
                or checklist_ordered is not None
                or tags is not None
                or place is not None
                or clear_place
            ):
                merged = _loads_json(existing["metadata"]) if merge_metadata else {}
                prev_remind_at = merged.get("remind_at")
                if metadata is not None:
                    merged.update(metadata)
                self._fold_description_into_meta(description, merged)
                if clear_place:
                    merged.pop("place", None)
                elif place is not None:
                    norm_task_place = normalize_task_place(place)
                    if norm_task_place == "inherit":
                        merged.pop("place", None)
                    else:
                        merged["place"] = norm_task_place
                elif "place" in merged:
                    norm_task_place = normalize_task_place(merged.get("place"))
                    if norm_task_place == "inherit":
                        merged.pop("place", None)
                    else:
                        merged["place"] = norm_task_place
                if clear_recurrence:
                    merged.pop("recurrence", None)
                elif recurrence is not None:
                    norm_rec = normalize_recurrence(recurrence)
                    if norm_rec is not None:
                        merged["recurrence"] = norm_rec
                    else:
                        merged.pop("recurrence", None)
                elif "recurrence" in merged:
                    norm_rec = normalize_recurrence(merged.get("recurrence"))
                    if norm_rec is not None:
                        merged["recurrence"] = norm_rec
                    else:
                        merged.pop("recurrence", None)
                if clear_remind_at:
                    merged.pop("remind_at", None)
                    merged.pop("reminded_at", None)
                elif remind_at is not None:
                    norm_rem = normalize_remind_at(remind_at)
                    if norm_rem is not None:
                        merged["remind_at"] = norm_rem
                        if norm_rem != prev_remind_at:
                            merged.pop("reminded_at", None)
                    else:
                        merged.pop("remind_at", None)
                        merged.pop("reminded_at", None)
                if checklist is not None:
                    merged["checklist"] = normalize_checklist(checklist)
                elif "checklist" in merged and isinstance(merged["checklist"], list):
                    merged["checklist"] = normalize_checklist(merged["checklist"])
                if checklist_ordered is not None:
                    merged["checklist_ordered"] = bool(checklist_ordered)
                if tags is not None:
                    norm_tags = normalize_tags(tags)
                    if norm_tags:
                        merged["tags"] = norm_tags
                    else:
                        merged.pop("tags", None)
                elif "tags" in merged:
                    norm_tags = normalize_tags(merged.get("tags"))
                    if norm_tags:
                        merged["tags"] = norm_tags
                    else:
                        merged.pop("tags", None)
                updates["metadata"] = _dumps_json(merged)
            if updates:
                eff_proj_id = updates.get("project_id", existing["project_id"])
                eff_meta = (
                    _loads_json(updates["metadata"])
                    if "metadata" in updates
                    else _loads_json(existing["metadata"])
                )
                if eff_proj_id and normalize_recurrence(eff_meta.get("recurrence")) is not None:
                    prow = conn.execute(
                        "SELECT title, metadata FROM projects WHERE id = ?",
                        (eff_proj_id,),
                    ).fetchone()
                    if prow and normalize_recurrence(_loads_json(prow["metadata"]).get("recurrence")):
                        raise ValueError(
                            f"Tasks inside repeating project '{prow['title']}' cannot have their own recurrence."
                        )
                updates["updated_at"] = utc_now_iso()
                set_sql = ", ".join(f"{k} = ?" for k in updates)
                conn.execute(
                    f"UPDATE tasks SET {set_sql} WHERE id = ?",
                    [*updates.values(), task_id],
                )
                self._log(conn, "task", task_id, "updated", actor=actor, details=updates)
        return self.get_task(task_id)  # type: ignore[return-value]

    def apply_checklist_ops(
        self,
        task_id: str,
        ops: list[dict[str, Any]],
        *,
        actor: str = "Shared",
    ) -> TaskDict:
        """Atomically apply per-item checklist operations without clobbering concurrent edits.

        Supported ops:
          - {"op": "add", "text": "...", "id": optional_id}
          - {"op": "rename", "id": optional_id, "text": optional_old_text, "new_text": "..."}
          - {"op": "set_done", "id": optional_id, "text": optional_text, "done": bool}
          - {"op": "toggle", "id": optional_id, "text": optional_text}
          - {"op": "remove", "id": optional_id, "text": optional_text}
          - {"op": "clear_checked", "ids": optional_list_of_ids}
          - {"op": "set_ordered", "ordered": bool}
          - {"op": "move", "id": optional_id, "text": optional_text, "delta": int}
        """
        if not isinstance(ops, list):
            raise ValueError("ops must be a list of checklist operation objects")

        def _find_idx(items: list[ChecklistItem], item_id: str | None, text: str | None) -> int | None:
            if item_id:
                for idx, it in enumerate(items):
                    if it.get("id") == item_id:
                        return idx
            if text:
                needle = text.strip().lower()
                for idx, it in enumerate(items):
                    if str(it.get("text", "")).strip().lower() == needle:
                        return idx
            return None

        conn = connect(self.db_path)
        try:
            conn.isolation_level = None
            conn.execute("BEGIN IMMEDIATE;")
            existing = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
            if not existing:
                conn.execute("ROLLBACK;")
                raise KeyError(f"Task not found: {task_id}")

            meta = _loads_json(existing["metadata"])
            items = normalize_checklist(meta.get("checklist") if isinstance(meta.get("checklist"), list) else [])

            for raw_op in ops:
                if not isinstance(raw_op, dict):
                    raise ValueError("Each checklist op must be a JSON object")
                kind = str(raw_op.get("op", "")).strip().lower()
                item_id = str(raw_op.get("id") or "").strip() or None
                text = str(raw_op.get("text") or "").strip() or None

                if kind == "add":
                    if not text:
                        continue
                    idx = _find_idx(items, item_id, text)
                    if idx is not None:
                        if items[idx]["done"]:
                            items[idx]["done"] = False
                    else:
                        new_id = item_id if item_id and all(it["id"] != item_id for it in items) else uuid.uuid4().hex[:8]
                        items.append({"id": new_id, "text": text, "done": False})
                elif kind == "rename":
                    new_text = str(raw_op.get("new_text") or "").strip()
                    if new_text:
                        idx = _find_idx(items, item_id, text)
                    elif item_id and text:
                        idx = _find_idx(items, item_id, None)
                        new_text = text
                    else:
                        idx = None
                    if idx is not None and new_text:
                        items[idx]["text"] = new_text
                elif kind == "set_done":
                    idx = _find_idx(items, item_id, text)
                    if idx is not None:
                        items[idx]["done"] = bool(raw_op.get("done", False))
                elif kind == "toggle":
                    idx = _find_idx(items, item_id, text)
                    if idx is not None:
                        items[idx]["done"] = not bool(items[idx]["done"])
                elif kind == "remove":
                    idx = _find_idx(items, item_id, text)
                    if idx is not None:
                        items.pop(idx)
                elif kind == "clear_checked":
                    raw_ids = raw_op.get("ids")
                    if isinstance(raw_ids, list) and len(raw_ids) > 0:
                        id_set = {str(x) for x in raw_ids}
                        items = [it for it in items if not (it["done"] and it["id"] in id_set)]
                    else:
                        items = [it for it in items if not it["done"]]
                elif kind == "set_ordered":
                    meta["checklist_ordered"] = bool(raw_op.get("ordered", False))
                elif kind == "move":
                    idx = _find_idx(items, item_id, text)
                    delta = int(raw_op.get("delta", 0))
                    if idx is not None and delta != 0:
                        new_idx = max(0, min(len(items) - 1, idx + delta))
                        if new_idx != idx:
                            moved = items.pop(idx)
                            items.insert(new_idx, moved)
                else:
                    raise ValueError(f"Unsupported checklist op: {kind!r}")

            meta["checklist"] = items
            now_iso = utc_now_iso()
            conn.execute(
                "UPDATE tasks SET metadata = ?, updated_at = ? WHERE id = ?",
                (_dumps_json(meta), now_iso, task_id),
            )
            self._log(
                conn,
                "task",
                task_id,
                "checklist_updated",
                actor=actor,
                details={"ops_count": len(ops), "checklist_count": len(items)},
            )
            conn.execute("COMMIT;")
        except Exception:
            if conn.in_transaction:
                conn.execute("ROLLBACK;")
            raise
        finally:
            conn.close()

        return self.get_task(task_id)  # type: ignore[return-value]

    def explode_checklist(
        self,
        task_id: str,
        *,
        actor: str = "Shared",
    ) -> dict[str, Any]:
        """Atomically promote a task with a checklist into a new Project with tasks.

        - Only unchecked checklist items become tasks (checked items are skipped).
        - The new Project inherits the task's scope, base effective priority (not
          due-soon escalation), effective place, and notes.
        - New tasks inherit priority and place from the new Project.
        - If ``checklist_ordered`` is True (Steps mode), tasks are chained with
          pending ``task`` dependencies (step 2 waits on step 1, etc.) and any
          pending downstream blockers waiting on the original task are re-pointed
          to the final step.
        - The original task is soft-deleted (moved to Trash).
        """
        now_iso = utc_now_iso()
        with self._conn() as conn:
            row = conn.execute(
                "SELECT t.*, p.title AS project_title, p.scope AS project_scope, "
                "p.status AS project_status, p.priority AS project_priority, "
                "p.metadata AS project_metadata "
                "FROM tasks t LEFT JOIN projects p ON p.id = t.project_id "
                "WHERE t.id = ? AND t.deleted_at IS NULL",
                (task_id,),
            ).fetchone()
            if not row:
                raise KeyError(f"Task not found: {task_id}")
            meta = _loads_json(row["metadata"])
            raw_items = meta.get("checklist")
            if not isinstance(raw_items, list):
                raw_items = []
            items = normalize_checklist(raw_items)
            ordered = bool(meta.get("checklist_ordered", False))
            task_rec = normalize_recurrence(meta.get("recurrence"))
            if task_rec is not None:
                items_to_convert = [it for it in items if it["text"].strip()]
                skipped_checked = 0
                if not items_to_convert:
                    raise ValueError("No checklist items to turn into tasks.")
            else:
                items_to_convert = [it for it in items if not it["done"] and it["text"].strip()]
                skipped_checked = sum(1 for it in items if it["done"])
                if not items_to_convert:
                    raise ValueError("No unchecked checklist items to turn into tasks.")

            own_priority = normalize_priority(row["priority"], allow_inherit=True)
            has_project = row["project_id"] is not None
            proj_priority = (
                normalize_priority(row["project_priority"], allow_inherit=False)
                if has_project
                else "medium"
            )
            base_priority = proj_priority if own_priority == "inherit" else own_priority

            proj_meta_src = (
                _loads_json(row["project_metadata"])
                if has_project and "project_metadata" in row.keys()
                else {}
            )
            src_proj_place = normalize_project_place(proj_meta_src.get("place")) if has_project else None
            own_place = normalize_task_place(meta.get("place"))
            eff_place = resolve_effective_place(own_place, src_proj_place, has_project=has_project)

            new_proj_meta: dict[str, Any] = {"promoted_from_task_id": task_id}
            notes_text = str(meta.get("notes") or "").strip()
            if notes_text:
                new_proj_meta["notes"] = notes_text
            if eff_place:
                new_proj_meta["place"] = eff_place
            if row["due_at"]:
                new_proj_meta["due_at"] = str(row["due_at"]).strip()
            if row["defer_until"]:
                new_proj_meta["defer_until"] = str(row["defer_until"]).strip()
            if task_rec is not None:
                new_proj_meta["recurrence"] = task_rec
            task_tags = normalize_tags(meta.get("tags"))
            if task_tags:
                new_proj_meta["tags"] = task_tags

            new_pid = self._alloc_id(conn, "project")

            conn.execute(
                "INSERT INTO projects (id, title, description, scope, status, priority, metadata, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    new_pid,
                    str(row["title"]),
                    "",
                    str(row["scope"]),
                    "active",
                    base_priority,
                    _dumps_json(new_proj_meta),
                    now_iso,
                    now_iso,
                ),
            )

            created_ids: list[str] = []
            created_titles: list[str] = []
            for it in items_to_convert:
                tid = self._alloc_id(conn, "task")
                title = it["text"].strip()
                item_done = bool(it["done"]) and task_rec is not None
                conn.execute(
                    "INSERT INTO tasks (id, project_id, title, description, scope, status, priority, due_at, defer_until, metadata, created_at, updated_at, completed_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        tid,
                        new_pid,
                        title,
                        "",
                        str(row["scope"]),
                        "done" if item_done else "todo",
                        "inherit",
                        None,
                        None,
                        "{}",
                        now_iso,
                        now_iso,
                        now_iso if item_done else None,
                    ),
                )
                created_ids.append(tid)
                created_titles.append(title)

            if ordered and len(created_ids) > 1:
                for idx in range(1, len(created_ids)):
                    prev_id = created_ids[idx - 1]
                    prev_title = created_titles[idx - 1]
                    self._insert_dependency(
                        conn,
                        created_ids[idx],
                        "task",
                        target_task_id=prev_id,
                        description=prev_title,
                        created_at=now_iso,
                    )

            # Lossless blocker transfer (Option B):
            # - Pending upstream blockers move from promoted task -> new project (inherited by all children)
            # - Pending downstream blockers waiting on promoted task -> wait on new project
            conn.execute(
                "UPDATE dependencies SET task_id = NULL, project_id = ? "
                "WHERE task_id = ? AND status = 'pending'",
                (new_pid, task_id),
            )
            conn.execute(
                "UPDATE dependencies SET dep_type = 'project', target_task_id = NULL, "
                "target_project_id = ?, description = ? "
                "WHERE dep_type = 'task' AND target_task_id = ? AND status = 'pending'",
                (new_pid, f"Waiting on project {new_pid}: {row['title']}", task_id),
            )

            conn.execute(
                "UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE id = ?",
                (now_iso, now_iso, task_id),
            )
            self._log(
                conn,
                "project",
                new_pid,
                "promoted_from_checklist",
                actor=actor,
                details={
                    "source_task_id": task_id,
                    "title": str(row["title"]),
                    "ordered": ordered,
                    "created_task_ids": created_ids,
                    "skipped_checked": skipped_checked,
                    "note": (
                        f"Promoted {task_id} into project {new_pid} with "
                        f"{len(created_ids)} {'sequential' if ordered else 'parallel'} task(s)"
                    ),
                },
            )

        new_project = self.get_project(new_pid)
        now_dt = utc_now()
        with self._conn() as conn:
            t_rows = conn.execute(
                "SELECT t.*, p.title AS project_title, p.scope AS project_scope, "
                "p.status AS project_status, p.priority AS project_priority, "
                "p.metadata AS project_metadata "
                "FROM tasks t LEFT JOIN projects p ON p.id = t.project_id "
                f"WHERE t.id IN ({','.join('?' for _ in created_ids)}) ORDER BY t.rowid ASC",
                created_ids,
            ).fetchall()
            created_tasks = [self._enrich_task(conn, r, now_dt) for r in t_rows]
        return {
            "project": new_project,
            "tasks": created_tasks,
            "ordered": ordered,
            "source_task_id": task_id,
            "skipped_checked": skipped_checked,
        }

    def complete_task(
        self,
        task_id: str,
        *,
        actor: str = "system",
        as_of: datetime | None = None,
        expected_due_at: Any = _UNSET,
    ) -> CompleteTaskResult:
        """Mark a task done and return the completed task plus newly unblocked downstream tasks."""
        now = as_of or utc_now()
        with self._conn() as conn:
            existing = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
            if not existing:
                raise KeyError(f"Task not found: {task_id}")

            existing_meta = _loads_json(existing["metadata"])
            rec = normalize_recurrence(existing_meta.get("recurrence"))
            if (
                rec is not None
                and existing["status"] != "done"
                and expected_due_at is not _UNSET
                and existing["due_at"] != expected_due_at
            ):
                current_task = self.get_task(task_id, as_of=now)
                return {
                    "task": current_task,
                    "newly_unblocked": [],
                    "next_occurrence": current_task,
                    "rolled_in_place": False,
                    "already_rolled": True,
                }

            # Identify downstream tasks that were blocked before completion
            downstream_rows = conn.execute(
                "SELECT DISTINCT task_id FROM dependencies "
                "WHERE dep_type = 'task' AND target_task_id = ? AND status = 'pending'",
                (task_id,),
            ).fetchall()
            downstream_ids = [r["task_id"] for r in downstream_rows]
            was_actionable = {
                did: self._is_task_actionable_by_id(conn, did, now) for did in downstream_ids
            }

            now_iso = now.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            rolled_in_place = False
            recurrence_ended = False
            next_due: str | None = None
            next_defer: str | None = None
            ends_on_raw: str | None = None
            rearmed_email_snapshots: list[dict[str, Any]] = []

            if existing["status"] != "done":
                email_dep_rows = conn.execute(
                    "SELECT id, status, satisfied_at, satisfied_by, metadata FROM dependencies "
                    "WHERE task_id = ? AND dep_type = 'email'",
                    (task_id,),
                ).fetchall()
                for edr in email_dep_rows:
                    edr_meta = _loads_json(edr["metadata"])
                    if edr_meta.get("rearm_on_complete"):
                        rearmed_email_snapshots.append(
                            {
                                "id": edr["id"],
                                "status": edr["status"],
                                "satisfied_at": edr["satisfied_at"],
                                "satisfied_by": edr["satisfied_by"],
                                "prev_rearmed_at": edr_meta.get("rearmed_at"),
                                "metadata": edr_meta,
                            }
                        )

            def _rearm_email_deps(target_meta: dict[str, Any]) -> list[str]:
                rearmed_ids: list[str] = []
                saved_snaps: list[dict[str, Any]] = []
                for snap in rearmed_email_snapshots:
                    new_dep_meta = dict(snap["metadata"])
                    new_dep_meta["rearmed_at"] = now_iso
                    conn.execute(
                        "UPDATE dependencies SET status = 'pending', satisfied_at = NULL, "
                        "satisfied_by = '', metadata = ? WHERE id = ?",
                        (_dumps_json(new_dep_meta), snap["id"]),
                    )
                    rearmed_ids.append(snap["id"])
                    saved_snaps.append(
                        {
                            "id": snap["id"],
                            "status": snap["status"],
                            "satisfied_at": snap["satisfied_at"],
                            "satisfied_by": snap["satisfied_by"],
                            "prev_rearmed_at": snap["prev_rearmed_at"],
                        }
                    )
                if saved_snaps:
                    target_meta["last_roll"]["rearmed_email_deps"] = saved_snaps
                return rearmed_ids

            if rec is not None and existing["status"] != "done":
                task_tz = self._resolve_tz_in_conn(conn, existing["scope"])
                # Repeating task: roll the SAME task ID forward in-place using local calendar date
                next_due, next_defer = compute_next_occurrence_dates(
                    rec,
                    completed_on=now.astimezone(task_tz).date(),
                    previous_due_at=existing["due_at"],
                )
                ends_on_raw = rec.get("ends_on")
                if ends_on_raw and date.fromisoformat(next_due[:10]) > date.fromisoformat(
                    ends_on_raw[:10]
                ):
                    recurrence_ended = True

            rearmed_dep_ids: list[str] = []
            if rec is not None and existing["status"] != "done" and not recurrence_ended:
                assert next_due is not None
                task_tz = self._resolve_tz_in_conn(conn, existing["scope"])
                next_meta = dict(existing_meta)
                next_meta["recurrence"] = rec
                next_meta["last_roll"] = {
                    "due_at": existing["due_at"],
                    "defer_until": existing["defer_until"],
                    "remind_at": existing_meta.get("remind_at"),
                    "reminded_at": existing_meta.get("reminded_at"),
                    "due_reminded_at": existing_meta.get("due_reminded_at"),
                    "last_completed_at": existing_meta.get("last_completed_at"),
                    "checklist": existing_meta.get("checklist"),
                }
                next_meta["last_completed_at"] = now_iso
                next_meta.pop("reminded_at", None)
                next_meta.pop("due_reminded_at", None)

                # Reset checklist items to unchecked for the next occurrence (preserving IDs)
                if isinstance(next_meta.get("checklist"), list):
                    next_meta["checklist"] = normalize_checklist(
                        [
                            {"id": i.get("id"), "text": str(i.get("text", "")), "done": False}
                            for i in next_meta["checklist"]
                            if isinstance(i, dict) and str(i.get("text", "")).strip()
                        ]
                    )

                # Preserve local wall-clock reminder time across DST transitions
                prev_rem_raw = existing_meta.get("remind_at")
                prev_rem_dt = parse_reminder_iso(prev_rem_raw, tz=task_tz)
                if prev_rem_dt is not None:
                    prev_local = prev_rem_dt.astimezone(task_tz)
                    next_due_d = date.fromisoformat(next_due[:10])
                    prev_due_dt = parse_iso(existing["due_at"], tz=task_tz)
                    day_offset = (
                        (prev_local.date() - prev_due_dt.astimezone(task_tz).date()).days
                        if prev_due_dt is not None
                        else 0
                    )
                    target_date = next_due_d + timedelta(days=day_offset)
                    if isinstance(prev_rem_raw, str) and not (
                        prev_rem_raw.endswith("Z") or re.search(r"[+-]\d{2}:?\d{2}$", prev_rem_raw)
                    ):
                        next_meta["remind_at"] = (
                            f"{target_date.isoformat()}T{prev_local.hour:02d}:{prev_local.minute:02d}"
                        )
                    else:
                        next_local_dt = datetime(
                            target_date.year,
                            target_date.month,
                            target_date.day,
                            prev_local.hour,
                            prev_local.minute,
                            tzinfo=task_tz,
                        )
                        next_meta["remind_at"] = next_local_dt.astimezone(timezone.utc).strftime(
                            "%Y-%m-%dT%H:%M:%SZ"
                        )

                rearmed_dep_ids = _rearm_email_deps(next_meta)
                conn.execute(
                    "UPDATE tasks SET status = 'todo', due_at = ?, defer_until = ?, metadata = ?, "
                    "completed_at = NULL, updated_at = ? WHERE id = ?",
                    (next_due, next_defer, _dumps_json(next_meta), now_iso, task_id),
                )
                # Satisfy any pending downstream task-dependencies waiting on this occurrence
                conn.execute(
                    "UPDATE dependencies SET status = 'satisfied', satisfied_at = ?, satisfied_by = ? "
                    "WHERE dep_type = 'task' AND target_task_id = ? AND status = 'pending'",
                    (now_iso, f"task:{task_id}", task_id),
                )
                roll_details: dict[str, Any] = {
                    "rolled_in_place": True,
                    "previous_due_at": existing["due_at"],
                    "next_due_at": next_due,
                    "next_defer_until": next_defer,
                }
                if rearmed_dep_ids:
                    roll_details["rearmed_email_dependency_ids"] = rearmed_dep_ids
                self._log(
                    conn,
                    "task",
                    task_id,
                    "completed",
                    actor=actor,
                    details=roll_details,
                )
                rolled_in_place = True
            elif existing["status"] != "done" and rearmed_email_snapshots:
                next_meta = dict(existing_meta)
                next_meta["last_roll"] = {
                    "due_at": existing["due_at"],
                    "defer_until": existing["defer_until"],
                    "remind_at": existing_meta.get("remind_at"),
                    "reminded_at": existing_meta.get("reminded_at"),
                    "due_reminded_at": existing_meta.get("due_reminded_at"),
                    "last_completed_at": existing_meta.get("last_completed_at"),
                    "checklist": existing_meta.get("checklist"),
                }
                next_meta["last_completed_at"] = now_iso
                next_meta.pop("reminded_at", None)
                next_meta.pop("due_reminded_at", None)
                if isinstance(next_meta.get("checklist"), list):
                    next_meta["checklist"] = normalize_checklist(
                        [
                            {"id": i.get("id"), "text": str(i.get("text", "")), "done": False}
                            for i in next_meta["checklist"]
                            if isinstance(i, dict) and str(i.get("text", "")).strip()
                        ]
                    )
                rearmed_dep_ids = _rearm_email_deps(next_meta)
                conn.execute(
                    "UPDATE tasks SET status = 'todo', metadata = ?, "
                    "completed_at = NULL, updated_at = ? WHERE id = ?",
                    (_dumps_json(next_meta), now_iso, task_id),
                )
                conn.execute(
                    "UPDATE dependencies SET status = 'satisfied', satisfied_at = ?, satisfied_by = ? "
                    "WHERE dep_type = 'task' AND target_task_id = ? AND status = 'pending'",
                    (now_iso, f"task:{task_id}", task_id),
                )
                self._log(
                    conn,
                    "task",
                    task_id,
                    "completed",
                    actor=actor,
                    details={
                        "rolled_in_place": True,
                        "rearmed_email_dependency_ids": rearmed_dep_ids,
                    },
                )
                rolled_in_place = True
            else:
                conn.execute(
                    "UPDATE tasks SET status = 'done', completed_at = ?, updated_at = ? WHERE id = ?",
                    (now_iso, now_iso, task_id),
                )
                # Mark matching task-dependencies as satisfied for clear audit history
                conn.execute(
                    "UPDATE dependencies SET status = 'satisfied', satisfied_at = ?, satisfied_by = ? "
                    "WHERE dep_type = 'task' AND target_task_id = ? AND status = 'pending'",
                    (now_iso, f"task:{task_id}", task_id),
                )
                details: dict[str, Any] | None = (
                    {"recurrence_ended": True, "ends_on": ends_on_raw}
                    if recurrence_ended
                    else None
                )
                self._log(conn, "task", task_id, "completed", actor=actor, details=details)

            project_rolled_in_place = False
            project_roll_id: str | None = None
            project_completed = False
            if (
                not rolled_in_place
                and existing["status"] != "done"
                and existing["project_id"]
            ):
                proj_roll_info = self._maybe_roll_repeating_project(
                    conn,
                    str(existing["project_id"]),
                    now=now,
                    now_iso=now_iso,
                    trigger_task_id=task_id,
                    actor=actor,
                )
                project_rolled_in_place = bool(proj_roll_info.get("rolled"))
                project_roll_id = proj_roll_info.get("roll_id")
                project_completed = bool(proj_roll_info.get("completed"))

        newly_unblocked: list[TaskDict] = []
        for did in downstream_ids:
            if not was_actionable.get(did, False):
                t = self.get_task(did, as_of=now)
                if t and t["is_actionable"]:
                    newly_unblocked.append(t)

        updated_task = self.get_task(task_id, as_of=now)
        res_payload: CompleteTaskResult = {
            "task": updated_task,
            "newly_unblocked": newly_unblocked,
            "next_occurrence": updated_task if rolled_in_place and not rearmed_dep_ids else None,
            "rolled_in_place": rolled_in_place,
        }
        if project_rolled_in_place:
            res_payload["project_rolled_in_place"] = True
            res_payload["project_roll_id"] = project_roll_id
        if project_completed:
            res_payload["project_completed"] = True
        if rearmed_dep_ids:
            res_payload["rearmed_email_count"] = len(rearmed_dep_ids)
        return res_payload

    def _shift_date_or_iso(self, raw: str | None, delta_days: int, *, tz: ZoneInfo) -> str | None:
        if not raw or delta_days == 0:
            return raw
        text = str(raw).strip()
        if not text:
            return None
        if len(text) == 10 and re.match(r"^\d{4}-\d{2}-\d{2}$", text):
            return (date.fromisoformat(text) + timedelta(days=delta_days)).isoformat()
        dt = parse_reminder_iso(text, tz=tz)
        if dt is None:
            dt = parse_iso(text, tz=tz)
        if dt is None:
            return raw
        local_dt = dt.astimezone(tz)
        target_d = local_dt.date() + timedelta(days=delta_days)
        if not (text.endswith("Z") or re.search(r"[+-]\d{2}:?\d{2}$", text)):
            return f"{target_d.isoformat()}T{local_dt.hour:02d}:{local_dt.minute:02d}"
        shifted = datetime(
            target_d.year,
            target_d.month,
            target_d.day,
            local_dt.hour,
            local_dt.minute,
            tzinfo=tz,
        )
        return shifted.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    def _maybe_roll_repeating_project(
        self,
        conn: sqlite3.Connection,
        project_id: str,
        *,
        now: datetime,
        now_iso: str,
        trigger_task_id: str,
        actor: str,
    ) -> dict[str, Any]:
        prow = conn.execute(
            "SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL",
            (project_id,),
        ).fetchone()
        if not prow or prow["status"] != "active":
            return {"rolled": False}
        proj_meta = _loads_json(prow["metadata"])
        proj_rec = normalize_recurrence(proj_meta.get("recurrence"))
        if proj_rec is None:
            return {"rolled": False}

        open_count = conn.execute(
            "SELECT COUNT(*) AS c FROM tasks "
            "WHERE project_id = ? AND deleted_at IS NULL "
            "AND status IN ('todo', 'in_progress', 'on_hold')",
            (project_id,),
        ).fetchone()["c"]
        if open_count > 0:
            return {"rolled": False}

        proj_tz = self._resolve_tz_in_conn(conn, prow["scope"])
        completed_on = now.astimezone(proj_tz).date()
        old_proj_due = str(proj_meta.get("due_at") or "").strip() or None
        old_proj_defer = str(proj_meta.get("defer_until") or "").strip() or None

        next_proj_due, next_proj_defer = compute_next_occurrence_dates(
            proj_rec,
            completed_on=completed_on,
            previous_due_at=old_proj_due,
        )
        ends_on_raw = proj_rec.get("ends_on")
        if ends_on_raw and date.fromisoformat(next_proj_due[:10]) > date.fromisoformat(ends_on_raw[:10]):
            conn.execute(
                "UPDATE projects SET status = 'completed', updated_at = ? WHERE id = ?",
                (now_iso, project_id),
            )
            self._log(
                conn,
                "project",
                project_id,
                "completed",
                actor=actor,
                details={"recurrence_ended": True, "ends_on": ends_on_raw},
            )
            return {"rolled": False, "completed": True}

        anchor_date = (
            date.fromisoformat(old_proj_due[:10])
            if old_proj_due and len(old_proj_due) >= 10
            else completed_on
        )
        delta_days = (date.fromisoformat(next_proj_due[:10]) - anchor_date).days
        roll_id = f"proll-{uuid.uuid4().hex[:10]}"

        done_children = conn.execute(
            "SELECT * FROM tasks WHERE project_id = ? AND deleted_at IS NULL AND status = 'done'",
            (project_id,),
        ).fetchall()
        all_child_ids = [
            r["id"]
            for r in conn.execute(
                "SELECT id FROM tasks WHERE project_id = ? AND deleted_at IS NULL",
                (project_id,),
            ).fetchall()
        ]
        child_id_set = set(all_child_ids)

        rolled_child_ids: list[str] = []
        for crow in done_children:
            cid = str(crow["id"])
            c_tz = self._resolve_tz_in_conn(conn, crow["scope"])
            c_meta = _loads_json(crow["metadata"])
            c_old_due = crow["due_at"]
            c_old_defer = crow["defer_until"]
            c_old_rem = c_meta.get("remind_at")

            date_dep_snaps: list[dict[str, Any]] = []
            email_dep_snaps: list[dict[str, Any]] = []
            c_deps = conn.execute(
                "SELECT id, dep_type, unlock_at, status, satisfied_at, satisfied_by, metadata "
                "FROM dependencies WHERE task_id = ?",
                (cid,),
            ).fetchall()
            for dr in c_deps:
                dr_meta = _loads_json(dr["metadata"])
                if dr["dep_type"] == "date":
                    new_unlock = self._shift_date_or_iso(dr["unlock_at"], delta_days, tz=c_tz)
                    date_dep_snaps.append(
                        {
                            "id": dr["id"],
                            "unlock_at": dr["unlock_at"],
                            "status": dr["status"],
                            "satisfied_at": dr["satisfied_at"],
                            "satisfied_by": dr["satisfied_by"],
                        }
                    )
                    conn.execute(
                        "UPDATE dependencies SET unlock_at = ?, status = 'pending', "
                        "satisfied_at = NULL, satisfied_by = '' WHERE id = ?",
                        (new_unlock, dr["id"]),
                    )
                elif dr["dep_type"] == "email" and dr_meta.get("rearm_on_complete"):
                    email_dep_snaps.append(
                        {
                            "id": dr["id"],
                            "status": dr["status"],
                            "satisfied_at": dr["satisfied_at"],
                            "satisfied_by": dr["satisfied_by"],
                            "prev_rearmed_at": dr_meta.get("rearmed_at"),
                        }
                    )
                    dr_meta["rearmed_at"] = now_iso
                    conn.execute(
                        "UPDATE dependencies SET status = 'pending', satisfied_at = NULL, "
                        "satisfied_by = '', metadata = ? WHERE id = ?",
                        (_dumps_json(dr_meta), dr["id"]),
                    )

            c_last_roll: dict[str, Any] = {
                "project_roll_id": roll_id,
                "status": crow["status"],
                "completed_at": crow["completed_at"],
                "due_at": c_old_due,
                "defer_until": c_old_defer,
                "remind_at": c_old_rem,
                "reminded_at": c_meta.get("reminded_at"),
                "due_reminded_at": c_meta.get("due_reminded_at"),
                "last_completed_at": c_meta.get("last_completed_at"),
                "checklist": c_meta.get("checklist"),
                "date_deps": date_dep_snaps,
                "rearmed_email_deps": email_dep_snaps,
            }
            next_c_meta = dict(c_meta)
            next_c_meta["last_roll"] = c_last_roll
            next_c_meta["last_completed_at"] = now_iso
            next_c_meta.pop("reminded_at", None)
            next_c_meta.pop("due_reminded_at", None)
            if isinstance(next_c_meta.get("checklist"), list):
                next_c_meta["checklist"] = normalize_checklist(
                    [
                        {"id": i.get("id"), "text": str(i.get("text", "")), "done": False}
                        for i in next_c_meta["checklist"]
                        if isinstance(i, dict) and str(i.get("text", "")).strip()
                    ]
                )
            if c_old_rem:
                next_c_meta["remind_at"] = self._shift_date_or_iso(c_old_rem, delta_days, tz=c_tz)

            new_c_due = self._shift_date_or_iso(c_old_due, delta_days, tz=c_tz)
            new_c_defer = self._shift_date_or_iso(c_old_defer, delta_days, tz=c_tz)

            conn.execute(
                "UPDATE tasks SET status = 'todo', due_at = ?, defer_until = ?, metadata = ?, "
                "completed_at = NULL, updated_at = ? WHERE id = ?",
                (new_c_due, new_c_defer, _dumps_json(next_c_meta), now_iso, cid),
            )
            rolled_child_ids.append(cid)

        # Re-arm intra-project task dependencies back to pending
        intra_dep_snaps: list[dict[str, Any]] = []
        if child_id_set:
            placeholders = ",".join("?" for _ in all_child_ids)
            intra_rows = conn.execute(
                f"SELECT id, status, satisfied_at, satisfied_by FROM dependencies "
                f"WHERE dep_type = 'task' AND status = 'satisfied' "
                f"AND task_id IN ({placeholders}) AND target_task_id IN ({placeholders})",
                [*all_child_ids, *all_child_ids],
            ).fetchall()
            for ir in intra_rows:
                intra_dep_snaps.append(
                    {
                        "id": ir["id"],
                        "status": ir["status"],
                        "satisfied_at": ir["satisfied_at"],
                        "satisfied_by": ir["satisfied_by"],
                    }
                )
                conn.execute(
                    "UPDATE dependencies SET status = 'pending', satisfied_at = NULL, satisfied_by = '' "
                    "WHERE id = ?",
                    (ir["id"],),
                )

        next_proj_meta = dict(proj_meta)
        next_proj_meta["due_at"] = next_proj_due
        if next_proj_defer:
            next_proj_meta["defer_until"] = next_proj_defer
        else:
            next_proj_meta.pop("defer_until", None)
        next_proj_meta["last_completed_at"] = now_iso
        next_proj_meta["last_roll"] = {
            "roll_id": roll_id,
            "due_at": old_proj_due,
            "defer_until": old_proj_defer,
            "status": prow["status"],
            "last_completed_at": proj_meta.get("last_completed_at"),
            "child_ids": rolled_child_ids,
            "intra_deps": intra_dep_snaps,
            "trigger_task_id": trigger_task_id,
        }
        conn.execute(
            "UPDATE projects SET metadata = ?, updated_at = ? WHERE id = ?",
            (_dumps_json(next_proj_meta), now_iso, project_id),
        )
        # Auto-satisfy any pending dependencies waiting on this repeating project cycle
        conn.execute(
            "UPDATE dependencies SET status = 'satisfied', satisfied_at = ?, satisfied_by = ? "
            "WHERE dep_type = 'project' AND target_project_id = ? AND status = 'pending'",
            (now_iso, f"project:{project_id}", project_id),
        )
        self._log(
            conn,
            "project",
            project_id,
            "rolled_in_place",
            actor=actor,
            details={
                "roll_id": roll_id,
                "previous_due_at": old_proj_due,
                "next_due_at": next_proj_due,
                "next_defer_until": next_proj_defer,
                "delta_days": delta_days,
                "rolled_child_count": len(rolled_child_ids),
                "rearmed_intra_deps": len(intra_dep_snaps),
                "trigger_task_id": trigger_task_id,
            },
        )
        return {"rolled": True, "roll_id": roll_id}

    def delete_task(
        self,
        task_id: str,
        *,
        permanent: bool = False,
        delete_downstream: bool = False,
        actor: str = "Shared",
    ) -> dict[str, Any]:
        """Soft-delete (Trash) a task by default; pass permanent=True to purge forever.

        When `delete_downstream=True`, also trashes/deletes open tasks that directly depend
        on this task so deleting a prerequisite doesn't unexpectedly unblock them.
        """
        now_iso = utc_now_iso()
        downstream_deleted_ids: list[str] = []
        with self._conn() as conn:
            del_clause = "" if permanent else " AND deleted_at IS NULL"
            existing = conn.execute(
                f"SELECT id, title, project_id, deleted_at FROM tasks WHERE id = ?{del_clause}",
                (task_id,),
            ).fetchone()
            if not existing:
                raise KeyError(f"Task not found: {task_id}")
            if delete_downstream:
                dep_rows = conn.execute(
                    "SELECT DISTINCT t.id, t.title, t.project_id FROM dependencies d "
                    "JOIN tasks t ON t.id = d.task_id "
                    "WHERE d.dep_type = 'task' AND d.target_task_id = ? "
                    "AND d.status = 'pending' AND t.deleted_at IS NULL "
                    "AND t.status IN ('todo', 'in_progress')",
                    (task_id,),
                ).fetchall()
                for dr in dep_rows:
                    if dr["id"] == task_id:
                        continue
                    downstream_deleted_ids.append(dr["id"])
                    if permanent:
                        conn.execute("DELETE FROM tasks WHERE id = ?", (dr["id"],))
                    else:
                        conn.execute(
                            "UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE id = ?",
                            (now_iso, now_iso, dr["id"]),
                        )
                    self._log(
                        conn,
                        "task",
                        dr["id"],
                        "deleted" if permanent else "trashed",
                        actor=actor,
                        details={
                            "title": dr["title"],
                            "project_id": dr["project_id"],
                            "permanent": permanent,
                            "cascaded_from_blocker": task_id,
                        },
                    )
            if permanent:
                conn.execute("DELETE FROM tasks WHERE id = ?", (task_id,))
                action = "deleted"
            else:
                conn.execute(
                    "UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE id = ?",
                    (now_iso, now_iso, task_id),
                )
                action = "trashed"
            self._log(
                conn,
                "task",
                task_id,
                action,
                actor=actor,
                details={
                    "title": existing["title"],
                    "project_id": existing["project_id"],
                    "permanent": permanent,
                    "downstream_deleted_ids": downstream_deleted_ids,
                },
            )
        return {
            "deleted": True,
            "trashed": not permanent,
            "permanent": permanent,
            "task_id": task_id,
            "title": existing["title"],
            "downstream_deleted_ids": downstream_deleted_ids,
        }

    def restore_task(
        self,
        task_id: str,
        *,
        actor: str = "Shared",
    ) -> dict[str, Any]:
        """Restore a soft-deleted task from Trash."""
        now_iso = utc_now_iso()
        with self._conn() as conn:
            existing = conn.execute(
                "SELECT id, title, project_id, deleted_at FROM tasks WHERE id = ?",
                (task_id,),
            ).fetchone()
            if not existing:
                raise KeyError(f"Task not found: {task_id}")
            new_project_id = existing["project_id"]
            if new_project_id:
                proj = conn.execute(
                    "SELECT deleted_at FROM projects WHERE id = ?", (new_project_id,)
                ).fetchone()
                if not proj or proj["deleted_at"] is not None:
                    new_project_id = None
            conn.execute(
                "UPDATE tasks SET deleted_at = NULL, project_id = ?, updated_at = ? WHERE id = ?",
                (new_project_id, now_iso, task_id),
            )
            self._log(
                conn,
                "task",
                task_id,
                "restored",
                actor=actor,
                details={"title": existing["title"], "project_id": new_project_id},
            )
        return {
            "restored": True,
            "task": self.get_task(task_id),
        }

    def list_trash(self, *, as_of: datetime | None = None) -> dict[str, Any]:
        """List all soft-deleted projects and tasks currently in Trash."""
        now = as_of or utc_now()
        with self._conn() as conn:
            proj_rows = conn.execute(
                "SELECT * FROM projects WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC"
            ).fetchall()
            task_rows = conn.execute(
                "SELECT t.*, p.title AS project_title, p.scope AS project_scope, "
                "p.status AS project_status, p.priority AS project_priority, p.metadata AS project_metadata "
                "FROM tasks t LEFT JOIN projects p ON p.id = t.project_id "
                "WHERE t.deleted_at IS NOT NULL ORDER BY t.deleted_at DESC"
            ).fetchall()
            projects = [self._row_to_project(r) for r in proj_rows]
            tasks = [self._enrich_task(conn, r, now) for r in task_rows]
        return {"projects": projects, "tasks": tasks}

    def empty_trash(self, *, actor: str = "Shared") -> dict[str, Any]:
        """Permanently purge all soft-deleted tasks and projects from Trash."""
        with self._conn() as conn:
            t_count = conn.execute(
                "DELETE FROM tasks WHERE deleted_at IS NOT NULL"
            ).rowcount
            p_count = conn.execute(
                "DELETE FROM projects WHERE deleted_at IS NOT NULL"
            ).rowcount
            self._log(
                conn,
                "system",
                "trash",
                "trash_emptied",
                actor=actor,
                details={"deleted_tasks": t_count, "deleted_projects": p_count},
            )
        return {
            "emptied": True,
            "deleted_tasks": t_count,
            "deleted_projects": p_count,
        }

    def list_activity(
        self,
        *,
        limit: int = 50,
        before_id: int | None = None,
        entity_type: str | None = None,
        entity_id: str | None = None,
        actor: str | None = None,
        automations_only: bool = False,
    ) -> list[ActivityEntry]:
        """Return recent audit/event log entries (newest first), with optional cursor & filters."""
        capped = max(1, min(int(limit), 500))
        clauses: list[str] = []
        params: list[Any] = []
        if before_id is not None:
            clauses.append("id < ?")
            params.append(int(before_id))
        if entity_type:
            clauses.append("LOWER(entity_type) = LOWER(?)")
            params.append(entity_type)
        if entity_id:
            clauses.append("entity_id = ?")
            params.append(entity_id)
        if actor:
            clauses.append("LOWER(actor) = LOWER(?)")
            params.append(actor)
        if automations_only:
            clauses.append("LOWER(actor) IN ('gmail-monitor', 'reminder-monitor', 'notifications', 'system')")
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        sql = f"SELECT * FROM activity_log {where} ORDER BY id DESC LIMIT ?"
        params.append(capped)
        with self._conn() as conn:
            rows = conn.execute(sql, params).fetchall()
        return [
            {
                "id": r["id"],
                "entity_type": r["entity_type"],
                "entity_id": r["entity_id"],
                "action": r["action"],
                "actor": r["actor"],
                "details": _loads_json(r["details"]),
                "created_at": r["created_at"],
            }
            for r in rows
        ]

    def reopen_task(
        self,
        task_id: str,
        *,
        actor: str = "Shared",
    ) -> dict[str, Any]:
        """Smart reopen (undo Done): restores a completed task to 'todo' (or rolls back
        an in-place repeating task's last completion), cleans up any legacy auto-spawned
        repeat occurrence, and re-arms task dependencies satisfied by it.
        """
        now_iso = utc_now_iso()
        removed_spawned: list[str] = []
        rearmed_deps: list[str] = []
        rolled_back = False

        with self._conn() as conn:
            existing = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
            if not existing:
                raise KeyError(f"Task not found: {task_id}")

            existing_meta = _loads_json(existing["metadata"])
            last_roll = existing_meta.get("last_roll")
            proj_roll_id = last_roll.get("project_roll_id") if isinstance(last_roll, dict) else None
            if (
                existing["status"] != "done"
                and proj_roll_id
                and existing["project_id"]
            ):
                pid = str(existing["project_id"])
                prow = conn.execute("SELECT * FROM projects WHERE id = ?", (pid,)).fetchone()
                pmeta = _loads_json(prow["metadata"]) if prow else {}
                plast = pmeta.get("last_roll") if isinstance(pmeta.get("last_roll"), dict) else None
                if prow and plast and plast.get("roll_id") == proj_roll_id:
                    # Restore all children rolled by this project_roll_id
                    child_ids = list(plast.get("child_ids") or [])
                    for cid in child_ids:
                        crow = conn.execute("SELECT * FROM tasks WHERE id = ?", (cid,)).fetchone()
                        if not crow:
                            continue
                        cmeta = _loads_json(crow["metadata"])
                        clast = cmeta.get("last_roll")
                        if not isinstance(clast, dict) or clast.get("project_roll_id") != proj_roll_id:
                            continue
                        c_restored = dict(cmeta)
                        c_restored.pop("last_roll", None)
                        for key in ("remind_at", "reminded_at", "due_reminded_at", "last_completed_at", "checklist"):
                            if clast.get(key) is not None:
                                c_restored[key] = clast[key]
                            else:
                                c_restored.pop(key, None)
                        # Trigger task goes back to todo so user can redo/review it; other children go back to done
                        target_status = "todo" if cid == task_id else str(clast.get("status") or "done")
                        target_completed_at = None if cid == task_id else clast.get("completed_at")
                        conn.execute(
                            "UPDATE tasks SET status = ?, due_at = ?, defer_until = ?, metadata = ?, "
                            "completed_at = ?, updated_at = ? WHERE id = ?",
                            (
                                target_status,
                                clast.get("due_at"),
                                clast.get("defer_until"),
                                _dumps_json(c_restored),
                                target_completed_at,
                                now_iso,
                                cid,
                            ),
                        )
                        for dsnap in clast.get("date_deps") or []:
                            conn.execute(
                                "UPDATE dependencies SET unlock_at = ?, status = ?, satisfied_at = ?, satisfied_by = ? "
                                "WHERE id = ?",
                                (
                                    dsnap.get("unlock_at"),
                                    dsnap.get("status", "pending"),
                                    dsnap.get("satisfied_at"),
                                    dsnap.get("satisfied_by") or "",
                                    dsnap["id"],
                                ),
                            )
                        for esnap in clast.get("rearmed_email_deps") or []:
                            ed_row = conn.execute(
                                "SELECT metadata FROM dependencies WHERE id = ?",
                                (esnap["id"],),
                            ).fetchone()
                            if not ed_row:
                                continue
                            ed_meta = _loads_json(ed_row["metadata"])
                            if esnap.get("prev_rearmed_at"):
                                ed_meta["rearmed_at"] = esnap["prev_rearmed_at"]
                            else:
                                ed_meta.pop("rearmed_at", None)
                            conn.execute(
                                "UPDATE dependencies SET status = ?, satisfied_at = ?, satisfied_by = ?, metadata = ? "
                                "WHERE id = ?",
                                (
                                    esnap.get("status", "satisfied"),
                                    esnap.get("satisfied_at"),
                                    esnap.get("satisfied_by") or "",
                                    _dumps_json(ed_meta),
                                    esnap["id"],
                                ),
                            )
                    # Restore intra-project dependency statuses
                    for isnap in plast.get("intra_deps") or []:
                        conn.execute(
                            "UPDATE dependencies SET status = ?, satisfied_at = ?, satisfied_by = ? WHERE id = ?",
                            (
                                isnap.get("status", "satisfied"),
                                isnap.get("satisfied_at"),
                                isnap.get("satisfied_by") or "",
                                isnap["id"],
                            ),
                        )
                    # Restore project dates/status
                    p_restored = dict(pmeta)
                    p_restored.pop("last_roll", None)
                    for key in ("due_at", "defer_until", "last_completed_at"):
                        if plast.get(key) is not None:
                            p_restored[key] = plast[key]
                        else:
                            p_restored.pop(key, None)
                    conn.execute(
                        "UPDATE projects SET status = ?, metadata = ?, updated_at = ? WHERE id = ?",
                        (plast.get("status", "active"), _dumps_json(p_restored), now_iso, pid),
                    )
                    self._log(
                        conn,
                        "project",
                        pid,
                        "roll_undone",
                        actor=actor,
                        details={"roll_id": proj_roll_id, "trigger_task_id": task_id},
                    )
                    rolled_back = True
            elif existing["status"] != "done" and isinstance(last_roll, dict):
                restored_meta = dict(existing_meta)
                restored_meta.pop("last_roll", None)
                for key in ("remind_at", "reminded_at", "due_reminded_at", "last_completed_at", "checklist"):
                    if last_roll.get(key) is not None:
                        restored_meta[key] = last_roll[key]
                    else:
                        restored_meta.pop(key, None)
                conn.execute(
                    "UPDATE tasks SET status = 'todo', due_at = ?, defer_until = ?, metadata = ?, "
                    "completed_at = NULL, updated_at = ? WHERE id = ?",
                    (
                        last_roll.get("due_at"),
                        last_roll.get("defer_until"),
                        _dumps_json(restored_meta),
                        now_iso,
                        task_id,
                    ),
                )
                rolled_back = True
                saved_email_snaps = last_roll.get("rearmed_email_deps")
                if isinstance(saved_email_snaps, list):
                    for snap in saved_email_snaps:
                        if not isinstance(snap, dict) or not snap.get("id"):
                            continue
                        ed_row = conn.execute(
                            "SELECT metadata FROM dependencies WHERE id = ?",
                            (snap["id"],),
                        ).fetchone()
                        if not ed_row:
                            continue
                        ed_meta = _loads_json(ed_row["metadata"])
                        if snap.get("prev_rearmed_at"):
                            ed_meta["rearmed_at"] = snap["prev_rearmed_at"]
                        else:
                            ed_meta.pop("rearmed_at", None)
                        conn.execute(
                            "UPDATE dependencies SET status = ?, satisfied_at = ?, "
                            "satisfied_by = ?, metadata = ? WHERE id = ?",
                            (
                                snap.get("status", "satisfied"),
                                snap.get("satisfied_at"),
                                snap.get("satisfied_by") or "",
                                _dumps_json(ed_meta),
                                snap["id"],
                            ),
                        )
            else:
                conn.execute(
                    "UPDATE tasks SET status = 'todo', completed_at = NULL, updated_at = ? WHERE id = ?",
                    (now_iso, task_id),
                )

                # Remove any legacy untouched auto-spawned next occurrence for this repeating task
                candidates = conn.execute(
                    "SELECT id, metadata, created_at, updated_at FROM tasks "
                    "WHERE status = 'todo' AND id != ?",
                    (task_id,),
                ).fetchall()
                for cand in candidates:
                    meta = _loads_json(cand["metadata"])
                    if meta.get("previous_task_id") == task_id and cand["created_at"] == cand["updated_at"]:
                        conn.execute("DELETE FROM tasks WHERE id = ?", (cand["id"],))
                        removed_spawned.append(cand["id"])

            # Re-arm any task dependencies that were automatically satisfied by completing this task
            dep_rows = conn.execute(
                "SELECT id FROM dependencies "
                "WHERE dep_type = 'task' AND target_task_id = ? AND satisfied_by = ? AND status = 'satisfied'",
                (task_id, f"task:{task_id}"),
            ).fetchall()
            for dr in dep_rows:
                conn.execute(
                    "UPDATE dependencies SET status = 'pending', satisfied_at = NULL, satisfied_by = '' "
                    "WHERE id = ?",
                    (dr["id"],),
                )
                rearmed_deps.append(dr["id"])

            self._log(
                conn,
                "task",
                task_id,
                "reopened",
                actor=actor,
                details={
                    "rolled_back": rolled_back,
                    "removed_spawned_task_ids": removed_spawned,
                    "rearmed_dependency_ids": rearmed_deps,
                },
            )

        return {
            "task": self.get_task(task_id),
            "rolled_back": rolled_back,
            "removed_spawned_task_ids": removed_spawned,
            "rearmed_dependency_ids": rearmed_deps,
        }

    # ------------------------------------------------------------------
    # Dependencies / Blockers
    # ------------------------------------------------------------------

    def add_dependency(
        self,
        task_id: str | None,
        dep_type: DependencyType,
        *,
        project_id: str | None = None,
        target_task_id: str | None = None,
        target_project_id: str | None = None,
        unlock_at: str | None = None,
        description: str = "",
        source_query: str = "",
        metadata: dict[str, Any] | None = None,
        actor: str = "system",
    ) -> DependencyDict:
        if bool(task_id) == bool(project_id):
            raise ValueError("Exactly one of task_id or project_id must be provided")
        dep_type_norm = dep_type.strip().lower()
        source_kind = "task" if task_id else "project"
        source_id = str(task_id or project_id)
        with self._conn() as conn:
            conn.execute("BEGIN IMMEDIATE")
            if task_id:
                t_row = conn.execute(
                    "SELECT id, project_id FROM tasks WHERE id = ?", (task_id,)
                ).fetchone()
                if not t_row:
                    raise KeyError(f"Task not found: {task_id}")
            else:
                resolved_src = self._resolve_project_id(conn, source_id)
                if not resolved_src:
                    raise KeyError(f"Project not found: {source_id}")
                project_id = resolved_src
                source_id = resolved_src

            if dep_type_norm == "task":
                if not target_task_id:
                    raise ValueError("target_task_id is required for dep_type='task'")
                if task_id and target_task_id == task_id:
                    raise ValueError("A task cannot depend on itself")
                target = conn.execute(
                    "SELECT id, title, project_id FROM tasks WHERE id = ?", (target_task_id,)
                ).fetchone()
                if not target:
                    raise KeyError(f"Target task not found: {target_task_id}")
                if project_id and target["project_id"] == project_id:
                    raise ValueError("A project cannot depend on one of its own tasks")
                if self._creates_cycle_any(conn, source_kind, source_id, "task", target_task_id):
                    raise ValueError(
                        f"Adding dependency {source_id} -> {target_task_id} would create a cycle"
                    )
                if not description:
                    description = f"Waiting on task {target_task_id}: {target['title']}"
            elif dep_type_norm == "project":
                if not target_project_id:
                    raise ValueError("target_project_id is required for dep_type='project'")
                resolved_tgt = self._resolve_project_id(conn, target_project_id)
                if not resolved_tgt:
                    raise KeyError(f"Target project not found: {target_project_id}")
                target_project_id = resolved_tgt
                if project_id and target_project_id == project_id:
                    raise ValueError("A project cannot depend on itself")
                if task_id:
                    src_proj_row = conn.execute(
                        "SELECT project_id FROM tasks WHERE id = ?", (task_id,)
                    ).fetchone()
                    if src_proj_row and src_proj_row["project_id"] == target_project_id:
                        raise ValueError("A task cannot depend on its own project")
                target_p = conn.execute(
                    "SELECT id, title FROM projects WHERE id = ?", (target_project_id,)
                ).fetchone()
                if not target_p:
                    raise KeyError(f"Target project not found: {target_project_id}")
                if self._creates_cycle_any(conn, source_kind, source_id, "project", target_project_id):
                    raise ValueError(
                        f"Adding dependency {source_id} -> {target_project_id} would create a cycle"
                    )
                if not description:
                    description = f"Waiting on project {target_project_id}: {target_p['title']}"
            elif dep_type_norm == "date":
                if not unlock_at:
                    raise ValueError("unlock_at (ISO date/datetime) is required for dep_type='date'")
                parse_iso(unlock_at)  # validate format
                if not description:
                    description = f"Blocked until {unlock_at}"

            did = self._insert_dependency(
                conn,
                task_id,
                dep_type_norm,
                project_id=project_id,
                target_task_id=target_task_id,
                target_project_id=target_project_id,
                unlock_at=unlock_at,
                description=description,
                source_query=source_query,
                metadata=metadata,
            )
            self._log(
                conn,
                "dependency",
                did,
                "created",
                actor=actor,
                details={
                    "task_id": task_id,
                    "project_id": project_id,
                    "dep_type": dep_type_norm,
                    "target_task_id": target_task_id,
                    "target_project_id": target_project_id,
                    "unlock_at": unlock_at,
                },
            )
            row = conn.execute("SELECT * FROM dependencies WHERE id = ?", (did,)).fetchone()
            return self._row_to_dep(row)

    def add_project_dependency(
        self,
        project_id: str,
        dep_type: DependencyType,
        *,
        target_task_id: str | None = None,
        target_project_id: str | None = None,
        unlock_at: str | None = None,
        description: str = "",
        source_query: str = "",
        metadata: dict[str, Any] | None = None,
        actor: str = "system",
    ) -> DependencyDict:
        return self.add_dependency(
            None,
            dep_type,
            project_id=project_id,
            target_task_id=target_task_id,
            target_project_id=target_project_id,
            unlock_at=unlock_at,
            description=description,
            source_query=source_query,
            metadata=metadata,
            actor=actor,
        )

    def resolve_dependency(
        self,
        dependency_id: str,
        *,
        status: ResolveDependencyStatus = "satisfied",
        satisfied_by: str = "system",
        note: str | None = None,
        metadata: dict[str, Any] | None = None,
        as_of: datetime | None = None,
    ) -> dict[str, Any]:
        """Clear or waive a dependency and return the updated dependency + task actionability."""
        now = as_of or utc_now()
        now_iso = now.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        with self._conn() as conn:
            row = conn.execute(
                "SELECT * FROM dependencies WHERE id = ?", (dependency_id,)
            ).fetchone()
            if not row:
                raise KeyError(f"Dependency not found: {dependency_id}")

            merged_meta = _loads_json(row["metadata"])
            if metadata:
                merged_meta.update(metadata)
            if note:
                merged_meta["resolution_note"] = note

            conn.execute(
                "UPDATE dependencies SET status = ?, satisfied_at = ?, satisfied_by = ?, metadata = ? "
                "WHERE id = ?",
                (status, now_iso, satisfied_by, _dumps_json(merged_meta), dependency_id),
            )
            self._log(
                conn,
                "dependency",
                dependency_id,
                f"resolved:{status}",
                actor=satisfied_by,
                details={"task_id": row["task_id"], "note": note},
            )
            updated_row = conn.execute(
                "SELECT * FROM dependencies WHERE id = ?", (dependency_id,)
            ).fetchone()
            dep = self._row_to_dep(updated_row)

        task = self.get_task(row["task_id"], as_of=now)
        return {
            "dependency": dep,
            "task": task,
            "task_now_actionable": bool(task and task["is_actionable"]),
        }

    def update_dependency(
        self,
        dependency_id: str,
        *,
        description: str | None = None,
        source_query: str | None = None,
        unlock_at: str | None = None,
        metadata: dict[str, Any] | None = None,
        actor: str = "Shared",
    ) -> DependencyDict:
        """Update a dependency's description, source_query, unlock_at, or metadata in-place (preserving created_at)."""
        with self._conn() as conn:
            existing = conn.execute(
                "SELECT * FROM dependencies WHERE id = ?", (dependency_id,)
            ).fetchone()
            if not existing:
                raise KeyError(f"Dependency not found: {dependency_id}")

            updates: dict[str, Any] = {}
            if description is not None:
                updates["description"] = description.strip()
            if source_query is not None:
                updates["source_query"] = source_query.strip()
            if unlock_at is not None:
                if existing["dep_type"] == "date" and parse_iso(unlock_at) is None:
                    raise ValueError(f"Invalid unlock_at date: {unlock_at}")
                updates["unlock_at"] = unlock_at.strip()
            if metadata is not None:
                merged_meta = _loads_json(existing["metadata"])
                merged_meta.update(metadata)
                updates["metadata"] = _dumps_json(merged_meta)

            if updates:
                set_sql = ", ".join(f"{k} = ?" for k in updates)
                conn.execute(
                    f"UPDATE dependencies SET {set_sql} WHERE id = ?",
                    [*updates.values(), dependency_id],
                )
                self._log(
                    conn,
                    "dependency",
                    dependency_id,
                    "updated",
                    actor=actor,
                    details={"task_id": existing["task_id"], **updates},
                )
            row = conn.execute(
                "SELECT * FROM dependencies WHERE id = ?", (dependency_id,)
            ).fetchone()
            return self._row_to_dep(row)

    def list_pending_external_dependencies(
        self,
        *,
        dep_type: DependencyType | None = None,
    ) -> list[DependencyDict]:
        """List pending non-task/non-date dependencies (e.g., email/external) for monitors."""
        clauses = [
            "d.status = 'pending'",
            "t.status IN ('todo', 'in_progress')",
            "t.deleted_at IS NULL",
        ]
        params: list[Any] = []
        if dep_type:
            clauses.append("LOWER(d.dep_type) = LOWER(?)")
            params.append(dep_type)
        else:
            clauses.append("d.dep_type NOT IN ('task', 'date')")
        sql = (
            "SELECT d.*, t.title AS task_title, t.scope AS task_scope, t.project_id AS project_id "
            f"FROM dependencies d JOIN tasks t ON t.id = d.task_id "
            f"WHERE {' AND '.join(clauses)} ORDER BY d.created_at ASC"
        )
        with self._conn() as conn:
            rows = conn.execute(sql, params).fetchall()
            results: list[DependencyDict] = []
            for r in rows:
                item = self._row_to_dep(r)
                item["task_title"] = r["task_title"]
                item["task_scope"] = r["task_scope"]
                item["project_id"] = r["project_id"]
                results.append(item)
            return results

    # ------------------------------------------------------------------
    # Next Actions
    # ------------------------------------------------------------------

    def list_tags(
        self,
        *,
        scope: str | None = None,
        include_shared: bool = True,
        include_done: bool = False,
        sort: str = "count_desc",
    ) -> list[dict[str, Any]]:
        """Return unique normalized tags with open, done, and project counts."""
        tasks = self.list_tasks(scope=scope, include_shared=include_shared)
        projects = self.list_projects(scope=None)
        if scope:
            want_scope = scope.lower()
            if include_shared and want_scope != "shared":
                projects = [
                    p
                    for p in projects
                    if p["scope"].lower() in (want_scope, "shared")
                ]
            else:
                projects = [p for p in projects if p["scope"].lower() == want_scope]

        open_counts: dict[str, int] = {}
        done_counts: dict[str, int] = {}
        proj_counts: dict[str, int] = {}

        for p in projects:
            p_tags = normalize_tags((p.get("metadata") or {}).get("tags"))
            for slug in p_tags:
                proj_counts[slug] = proj_counts.get(slug, 0) + 1

        for t in tasks:
            is_done = t["status"] == "done"
            # Count raw task tags (not inherited project tags) so counts reflect direct usage
            own_tags = normalize_tags((t.get("metadata") or {}).get("tags"))
            target = done_counts if is_done else open_counts
            for slug in own_tags:
                target[slug] = target.get(slug, 0) + 1

        all_slugs = set(open_counts) | set(proj_counts)
        if include_done:
            all_slugs |= set(done_counts)

        items: list[dict[str, Any]] = []
        for slug in all_slugs:
            oc = open_counts.get(slug, 0)
            dc = done_counts.get(slug, 0)
            pc = proj_counts.get(slug, 0)
            total = (oc + dc + pc) if include_done else (oc + pc)
            items.append(
                {
                    "tag": slug,
                    "count": total,
                    "open_count": oc,
                    "done_count": dc,
                    "project_count": pc,
                }
            )

        sort_key = (sort or "count_desc").strip().lower()
        if sort_key in ("count_asc", "fewest"):
            items.sort(key=lambda x: (x["count"], x["open_count"] + x["done_count"] + x["project_count"], x["tag"]))
        elif sort_key in ("alpha", "name"):
            items.sort(key=lambda x: x["tag"])
        else:
            items.sort(key=lambda x: (-x["count"], -(x["open_count"] + x["done_count"] + x["project_count"]), x["tag"]))
        return items

    def rename_tag(
        self,
        old_tag: str,
        new_tag: str,
        *,
        actor: str = "Shared",
    ) -> dict[str, Any]:
        """Rename (or merge if target exists) a tag across all non-deleted tasks and projects."""
        src = normalize_tag(old_tag)
        dst = normalize_tag(new_tag)
        if not src:
            raise ValueError("Source tag is required.")
        if not dst:
            raise ValueError("New tag is required.")
        if src == dst:
            return {
                "old_tag": src,
                "new_tag": dst,
                "updated_tasks": 0,
                "updated_projects": 0,
                "merged": False,
            }

        now_iso = utc_now_iso()
        updated_tasks = 0
        updated_projects = 0
        merged = False

        with self._write_conn() as conn:
            for table in ("tasks", "projects"):
                rows = conn.execute(
                    f"SELECT id, metadata FROM {table} WHERE deleted_at IS NULL"
                ).fetchall()
                for row in rows:
                    meta = _loads_json(row["metadata"])
                    tags = normalize_tags(meta.get("tags"))
                    if src not in tags:
                        if dst in tags:
                            merged = True
                        continue
                    if dst in tags:
                        merged = True
                    new_tags: list[str] = []
                    seen: set[str] = set()
                    for slug in tags:
                        rep = dst if slug == src else slug
                        if rep not in seen:
                            seen.add(rep)
                            new_tags.append(rep)
                    if new_tags:
                        meta["tags"] = new_tags
                    else:
                        meta.pop("tags", None)
                    conn.execute(
                        f"UPDATE {table} SET metadata = ?, updated_at = ? WHERE id = ?",
                        (_dumps_json(meta), now_iso, row["id"]),
                    )
                    if table == "tasks":
                        updated_tasks += 1
                    else:
                        updated_projects += 1

            if updated_tasks or updated_projects:
                self._log(
                    conn,
                    "system",
                    "tags",
                    "tag_renamed",
                    actor=actor,
                    details={
                        "old_tag": src,
                        "new_tag": dst,
                        "updated_tasks": updated_tasks,
                        "updated_projects": updated_projects,
                        "merged": merged,
                    },
                )

        return {
            "old_tag": src,
            "new_tag": dst,
            "updated_tasks": updated_tasks,
            "updated_projects": updated_projects,
            "merged": merged,
        }

    def delete_tag(
        self,
        tag: str,
        *,
        actor: str = "Shared",
    ) -> dict[str, Any]:
        """Remove a tag from all non-deleted tasks and projects."""
        src = normalize_tag(tag)
        if not src:
            raise ValueError("Tag is required.")

        now_iso = utc_now_iso()
        updated_tasks = 0
        updated_projects = 0

        with self._write_conn() as conn:
            for table in ("tasks", "projects"):
                rows = conn.execute(
                    f"SELECT id, metadata FROM {table} WHERE deleted_at IS NULL"
                ).fetchall()
                for row in rows:
                    meta = _loads_json(row["metadata"])
                    tags = normalize_tags(meta.get("tags"))
                    if src not in tags:
                        continue
                    new_tags = [slug for slug in tags if slug != src]
                    if new_tags:
                        meta["tags"] = new_tags
                    else:
                        meta.pop("tags", None)
                    conn.execute(
                        f"UPDATE {table} SET metadata = ?, updated_at = ? WHERE id = ?",
                        (_dumps_json(meta), now_iso, row["id"]),
                    )
                    if table == "tasks":
                        updated_tasks += 1
                    else:
                        updated_projects += 1

            if updated_tasks or updated_projects:
                self._log(
                    conn,
                    "system",
                    "tags",
                    "tag_deleted",
                    actor=actor,
                    details={
                        "tag": src,
                        "updated_tasks": updated_tasks,
                        "updated_projects": updated_projects,
                    },
                )

        return {
            "tag": src,
            "updated_tasks": updated_tasks,
            "updated_projects": updated_projects,
        }

    def next_actions(
        self,
        *,
        scope: str | None = None,
        include_shared: bool = False,
        project_id: str | None = None,
        tag: str | None = None,
        as_of: datetime | None = None,
    ) -> list[TaskDict]:
        """Return all currently unblocked, actionable tasks."""
        now = as_of or utc_now()
        tasks = self.list_tasks(
            project_id=project_id,
            scope=scope,
            include_shared=include_shared,
            tag=tag,
            as_of=now,
        )
        return [t for t in tasks if t["is_actionable"]]

    # ------------------------------------------------------------------
    # Internal dependency evaluation helpers
    # ------------------------------------------------------------------

    def _creates_cycle(
        self, conn: sqlite3.Connection, task_id: str, target_task_id: str
    ) -> bool:
        return self._creates_cycle_any(conn, "task", task_id, "task", target_task_id)

    def _creates_cycle_any(
        self,
        conn: sqlite3.Connection,
        source_kind: str,
        source_id: str,
        target_kind: str,
        target_id: str,
    ) -> bool:
        """Return True if target transitively depends on source across task & project edges."""
        visited: set[tuple[str, str]] = set()
        stack: list[tuple[str, str]] = [(target_kind, target_id)]
        target_node = (source_kind, source_id)
        while stack:
            cur_kind, cur_id = stack.pop()
            if (cur_kind, cur_id) == target_node:
                return True
            if (cur_kind, cur_id) in visited:
                continue
            visited.add((cur_kind, cur_id))
            if cur_kind == "task":
                # Follow task's direct deps
                rows = conn.execute(
                    "SELECT dep_type, target_task_id, target_project_id FROM dependencies "
                    "WHERE task_id = ? AND status = 'pending'",
                    (cur_id,),
                ).fetchall()
                for r in rows:
                    if r["dep_type"] == "task" and r["target_task_id"]:
                        stack.append(("task", str(r["target_task_id"])))
                    elif r["dep_type"] == "project" and r["target_project_id"]:
                        stack.append(("project", str(r["target_project_id"])))
                # A task inherits its parent project's blockers
                prow = conn.execute(
                    "SELECT project_id FROM tasks WHERE id = ?", (cur_id,)
                ).fetchone()
                if prow and prow["project_id"]:
                    stack.append(("project", str(prow["project_id"])))
            else:
                # Follow project's direct deps
                rows = conn.execute(
                    "SELECT dep_type, target_task_id, target_project_id FROM dependencies "
                    "WHERE project_id = ? AND status = 'pending'",
                    (cur_id,),
                ).fetchall()
                for r in rows:
                    if r["dep_type"] == "task" and r["target_task_id"]:
                        stack.append(("task", str(r["target_task_id"])))
                    elif r["dep_type"] == "project" and r["target_project_id"]:
                        stack.append(("project", str(r["target_project_id"])))
        return False

    def _is_dep_satisfied(
        self,
        conn: sqlite3.Connection,
        dep: sqlite3.Row,
        now: datetime,
        *,
        task_tz: ZoneInfo | None = None,
    ) -> bool:
        if dep["status"] in ("satisfied", "waived"):
            return True
        if dep["dep_type"] == "task":
            if not dep["target_task_id"]:
                return False
            target = conn.execute(
                "SELECT status, deleted_at FROM tasks WHERE id = ?", (dep["target_task_id"],)
            ).fetchone()
            return bool(target and (target["status"] == "done" or target["deleted_at"] is not None))
        if dep["dep_type"] == "project":
            if not dep["target_project_id"]:
                return False
            target_p = conn.execute(
                "SELECT status, deleted_at FROM projects WHERE id = ?",
                (dep["target_project_id"],),
            ).fetchone()
            return bool(
                target_p and (target_p["status"] == "completed" or target_p["deleted_at"] is not None)
            )
        if dep["dep_type"] == "date":
            unlock_dt = parse_iso(dep["unlock_at"], tz=task_tz)
            return unlock_dt is not None and unlock_dt <= now
        return False

    def _is_task_actionable_by_id(
        self, conn: sqlite3.Connection, task_id: str, now: datetime
    ) -> bool:
        row = conn.execute(
            "SELECT t.*, p.title AS project_title, p.scope AS project_scope, "
            "p.status AS project_status, p.priority AS project_priority, p.metadata AS project_metadata "
            "FROM tasks t LEFT JOIN projects p ON p.id = t.project_id WHERE t.id = ?",
            (task_id,),
        ).fetchone()
        if not row:
            return False
        return self._enrich_task(conn, row, now)["is_actionable"]

    def _enrich_tasks_batch(
        self, conn: sqlite3.Connection, rows: list[sqlite3.Row], now: datetime
    ) -> list[TaskDict]:
        """Batch-enrich task rows in constant SQL round-trips (eliminates N+1 queries)."""
        if not rows:
            return []

        # 1. Load timezone settings once
        tz_rows = conn.execute(
            "SELECT key, value FROM settings WHERE key LIKE 'timezone.%'"
        ).fetchall()
        tz_map: dict[str, str] = {str(r["key"]): str(r["value"]) for r in tz_rows}
        default_tz_name = tz_map.get("timezone.default") or "UTC"
        tz_cache: dict[str, ZoneInfo] = {}

        def _get_tz(scope: str | None) -> ZoneInfo:
            key = (scope or "").strip().lower()
            if key in tz_cache:
                return tz_cache[key]
            candidates: list[str] = []
            if key and key != "shared":
                scoped_val = tz_map.get(f"timezone.scope.{key}")
                if scoped_val:
                    candidates.append(scoped_val)
            candidates.append(default_tz_name)
            for cand in candidates:
                try:
                    zi = ZoneInfo(cand)
                    tz_cache[key] = zi
                    return zi
                except (ZoneInfoNotFoundError, ValueError):
                    continue
            zi = ZoneInfo("UTC")
            tz_cache[key] = zi
            return zi

        # 2. Load all dependencies once (feeds per-task deps, unblocks_count, and downstream BFS)
        all_deps = conn.execute(
            "SELECT * FROM dependencies ORDER BY created_at ASC"
        ).fetchall()
        deps_by_task: dict[str, list[sqlite3.Row]] = {}
        deps_by_project: dict[str, list[sqlite3.Row]] = {}
        downstream_adj: dict[str, list[str]] = {}
        for d in all_deps:
            if d["task_id"] is not None:
                deps_by_task.setdefault(str(d["task_id"]), []).append(d)
                if (
                    d["dep_type"] == "task"
                    and d["target_task_id"] is not None
                    and d["status"] == "pending"
                ):
                    downstream_adj.setdefault(str(d["target_task_id"]), []).append(str(d["task_id"]))
            elif d["project_id"] is not None:
                deps_by_project.setdefault(str(d["project_id"]), []).append(d)

        # 3. Load compact task/project metadata map once
        meta_rows = conn.execute(
            "SELECT t.id, t.title, t.status, t.deleted_at, t.due_at, t.priority, t.project_id, "
            "p.status AS project_status, p.title AS project_title, p.priority AS project_priority "
            "FROM tasks t LEFT JOIN projects p ON p.id = t.project_id"
        ).fetchall()
        task_info: dict[str, sqlite3.Row] = {str(r["id"]): r for r in meta_rows}
        proj_info_rows = conn.execute(
            "SELECT id, title, status, deleted_at FROM projects"
        ).fetchall()
        project_info: dict[str, sqlite3.Row] = {str(r["id"]): r for r in proj_info_rows}

        def _is_dep_sat_mem(dep: sqlite3.Row, task_tz: ZoneInfo) -> bool:
            if dep["status"] in ("satisfied", "waived"):
                return True
            if dep["dep_type"] == "task":
                target_id = dep["target_task_id"]
                if not target_id:
                    return False
                target = task_info.get(str(target_id))
                return bool(
                    target is not None
                    and (target["status"] == "done" or target["deleted_at"] is not None)
                )
            if dep["dep_type"] == "project":
                target_pid = dep["target_project_id"]
                if not target_pid:
                    return False
                target_p = project_info.get(str(target_pid))
                return bool(
                    target_p is not None
                    and (target_p["status"] == "completed" or target_p["deleted_at"] is not None)
                )
            if dep["dep_type"] == "date":
                unlock_dt = parse_iso(dep["unlock_at"], tz=task_tz)
                return unlock_dt is not None and unlock_dt <= now
            return False

        def _is_open_row(r: sqlite3.Row) -> bool:
            return r["deleted_at"] is None and r["status"] in ("todo", "in_progress", "on_hold")

        def _downstream_warnings_mem(
            task_id: str,
            task_due_at: str | None,
            task_priority: str,
            task_effective_status: str,
        ) -> list[str]:
            visited: set[str] = {task_id}
            queue: deque[str] = deque([task_id])
            downstream_with_due: list[tuple[datetime, str, str, str]] = []
            downstream_priorities: list[tuple[int, str, str, str]] = []
            downstream_active: list[str] = []
            while queue:
                current = queue.popleft()
                for did in downstream_adj.get(current, ()):
                    if did in visited:
                        continue
                    r = task_info.get(did)
                    if r is None or not _is_open_row(r):
                        continue
                    visited.add(did)
                    queue.append(did)
                    dt = parse_iso(r["due_at"])
                    if dt is not None:
                        downstream_with_due.append((dt, r["due_at"], did, r["title"]))
                    d_own = normalize_priority(r["priority"], allow_inherit=True)
                    d_proj = (
                        normalize_priority(r["project_priority"], allow_inherit=False)
                        if r["project_id"] is not None
                        else "medium"
                    )
                    d_prio = d_proj if d_own == "inherit" else d_own
                    downstream_priorities.append(
                        (PRIORITY_RANK.get(d_prio, 2), d_prio, did, r["title"])
                    )
                    if r["status"] in ("todo", "in_progress") and (
                        r["project_id"] is None or r["project_status"] == "active"
                    ):
                        downstream_active.append(r["title"])
            warnings: list[str] = []
            if task_effective_status == "on_hold" and downstream_active:
                first_title = downstream_active[0]
                warnings.append(
                    f"On hold, but blocks active task '{first_title}' — "
                    f"consider resuming this task, waiving the blocker, or putting that task on hold."
                )
            if downstream_with_due:
                downstream_with_due.sort(key=lambda item: item[0])
                earliest_dt, earliest_raw, earliest_id, earliest_title = downstream_with_due[0]
                task_due_dt = parse_iso(task_due_at)
                if task_due_dt is None:
                    warnings.append(
                        f"Blocks '{earliest_title}' ({earliest_id}, due {earliest_raw}), "
                        f"so this task should have a due date on or before {earliest_raw}."
                    )
                elif task_due_dt > earliest_dt:
                    warnings.append(
                        f"Due {task_due_at} is after downstream task '{earliest_title}' "
                        f"({earliest_id}, due {earliest_raw}); should be due on or before {earliest_raw}."
                    )
            if downstream_priorities:
                downstream_priorities.sort(key=lambda item: (-item[0], item[2]))
                top_rank, top_prio, top_id, top_title = downstream_priorities[0]
                if top_rank > PRIORITY_RANK.get(task_priority, 2):
                    warnings.append(
                        f"Priority is {task_priority}, but this blocks higher-priority task "
                        f"'{top_title}' ({top_id}, {top_prio}); consider raising priority to {top_prio}."
                    )
            return warnings

        results: list[TaskDict] = []
        for row in rows:
            tid = str(row["id"])
            task_tz = _get_tz(row["scope"])
            dependencies: list[DependencyDict] = []
            active_blockers: list[DependencyDict] = []
            for d in deps_by_task.get(tid, ()):
                d_dict = self._row_to_dep(d)
                satisfied = _is_dep_sat_mem(d, task_tz)
                d_dict["is_satisfied"] = satisfied
                if d_dict["dep_type"] == "task":
                    target_id = d_dict.get("target_task_id")
                    target_row = task_info.get(str(target_id)) if target_id else None
                    if target_row is None:
                        d_dict["target_status"] = "missing"
                        d_dict["target_project_status"] = None
                        d_dict["target_project_title"] = None
                    else:
                        d_dict["target_status"] = (
                            "trashed" if target_row["deleted_at"] is not None else target_row["status"]
                        )
                        d_dict["target_project_status"] = target_row["project_status"]
                        d_dict["target_project_title"] = target_row["project_title"]
                elif d_dict["dep_type"] == "project":
                    target_pid = d_dict.get("target_project_id")
                    target_p = project_info.get(str(target_pid)) if target_pid else None
                    if target_p is None:
                        d_dict["target_status"] = "missing"
                        d_dict["target_project_status"] = None
                        d_dict["target_project_title"] = None
                    else:
                        d_dict["target_status"] = (
                            "trashed" if target_p["deleted_at"] is not None else target_p["status"]
                        )
                        d_dict["target_project_status"] = target_p["status"]
                        d_dict["target_project_title"] = target_p["title"]
                dependencies.append(d_dict)
                if not satisfied:
                    active_blockers.append(d_dict)

            # Inherit pending project-level blockers onto every child task
            if row["project_id"] is not None:
                for pd in deps_by_project.get(str(row["project_id"]), ()):
                    pd_dict = self._row_to_dep(pd)
                    p_sat = _is_dep_sat_mem(pd, task_tz)
                    pd_dict["is_satisfied"] = p_sat
                    pd_dict["source"] = "project"
                    if pd_dict["dep_type"] == "task":
                        target_id = pd_dict.get("target_task_id")
                        target_row = task_info.get(str(target_id)) if target_id else None
                        if target_row is None:
                            pd_dict["target_status"] = "missing"
                            pd_dict["target_project_status"] = None
                            pd_dict["target_project_title"] = None
                        else:
                            pd_dict["target_status"] = (
                                "trashed" if target_row["deleted_at"] is not None else target_row["status"]
                            )
                            pd_dict["target_project_status"] = target_row["project_status"]
                            pd_dict["target_project_title"] = target_row["project_title"]
                    elif pd_dict["dep_type"] == "project":
                        target_pid = pd_dict.get("target_project_id")
                        target_p = project_info.get(str(target_pid)) if target_pid else None
                        if target_p is None:
                            pd_dict["target_status"] = "missing"
                            pd_dict["target_project_status"] = None
                            pd_dict["target_project_title"] = None
                        else:
                            pd_dict["target_status"] = (
                                "trashed" if target_p["deleted_at"] is not None else target_p["status"]
                            )
                            pd_dict["target_project_status"] = target_p["status"]
                            pd_dict["target_project_title"] = target_p["title"]
                    if not p_sat:
                        active_blockers.append(pd_dict)

            defer_dt = parse_iso(row["defer_until"], tz=task_tz)
            if defer_dt is not None and defer_dt > now:
                active_blockers.append(
                    {
                        "id": None,
                        "task_id": row["id"],
                        "dep_type": "defer",
                        "description": f"Deferred until {row['defer_until']}",
                        "unlock_at": row["defer_until"],
                        "status": "pending",
                        "is_satisfied": False,
                    }
                )

            has_project = row["project_id"] is not None
            proj_meta = (
                _loads_json(row["project_metadata"])
                if has_project and "project_metadata" in row.keys()
                else {}
            )
            project_defer_raw = str(proj_meta.get("defer_until") or "").strip() if has_project else ""
            project_defer_until = project_defer_raw or None
            if project_defer_until:
                proj_defer_dt = parse_iso(project_defer_until, tz=task_tz)
                if proj_defer_dt is not None and proj_defer_dt > now:
                    active_blockers.append(
                        {
                            "id": None,
                            "task_id": row["id"],
                            "dep_type": "defer",
                            "description": f"Project deferred until {project_defer_until}",
                            "unlock_at": project_defer_until,
                            "status": "pending",
                            "is_satisfied": False,
                            "source": "project",
                        }
                    )

            is_deleted = row["deleted_at"] is not None
            project_active = row["project_id"] is None or row["project_status"] == "active"
            is_open = row["status"] in ("todo", "in_progress", "on_hold")
            if row["status"] in ("done", "on_hold"):
                effective_status = row["status"]
            elif row["project_id"] is not None and row["project_status"] in (
                "on_hold",
                "list",
                "completed",
            ):
                effective_status = row["project_status"]
            else:
                effective_status = row["status"]
            is_actionable = (
                (not is_deleted)
                and row["status"] in ("todo", "in_progress")
                and project_active
                and len(active_blockers) == 0
            )

            unblocks_count = len(
                {
                    did
                    for did in downstream_adj.get(tid, ())
                    if (dr := task_info.get(did)) is not None and _is_open_row(dr)
                }
            )

            own_priority = normalize_priority(row["priority"], allow_inherit=True)
            project_priority = (
                normalize_priority(row["project_priority"], allow_inherit=False)
                if row["project_id"] is not None
                else "medium"
            )
            base_priority = project_priority if own_priority == "inherit" else own_priority

            constraint_warnings = (
                _downstream_warnings_mem(tid, row["due_at"], base_priority, effective_status)
                if is_open
                else []
            )

            due_dt = parse_iso(row["due_at"], tz=task_tz, end_of_day=True)
            due_soon = bool(
                is_open and due_dt is not None and due_dt <= now + timedelta(days=1)
            )
            effective_priority = "high" if due_soon else base_priority

            meta = _loads_json(row["metadata"])
            rec = normalize_recurrence(meta.get("recurrence"))
            project_place = normalize_project_place(proj_meta.get("place")) if has_project else None
            project_due_raw = str(proj_meta.get("due_at") or "").strip() if has_project else ""
            project_due_at = project_due_raw or None
            project_recurrence = (
                normalize_recurrence(proj_meta.get("recurrence")) if has_project else None
            )
            project_tags = normalize_tags(proj_meta.get("tags")) if has_project else []
            own_tags = normalize_tags(meta.get("tags"))
            effective_tags = normalize_tags([*own_tags, *project_tags])
            if has_project and is_open and due_dt is not None and project_due_at:
                proj_due_dt = parse_iso(project_due_at, tz=task_tz, end_of_day=True)
                if proj_due_dt is not None and due_dt > proj_due_dt:
                    constraint_warnings.append(
                        f"Due after project deadline ({project_due_at})"
                    )
            own_place = normalize_task_place(meta.get("place"))
            effective_place = resolve_effective_place(
                own_place, project_place, has_project=has_project
            )

            results.append(
                {
                    "id": row["id"],
                    "project_id": row["project_id"],
                    "project_title": row["project_title"],
                    "project_scope": row["project_scope"],
                    "project_status": row["project_status"],
                    "project_priority": project_priority if row["project_id"] is not None else None,
                    "project_place": project_place if has_project else None,
                    "project_tags": project_tags,
                    "project_due_at": project_due_at,
                    "project_defer_until": project_defer_until,
                    "project_recurrence": project_recurrence,
                    "own_tags": own_tags,
                    "title": row["title"],
                    "description": row["description"],
                    "scope": row["scope"],
                    "status": row["status"],
                    "effective_status": effective_status,
                    "priority": own_priority,
                    "effective_priority": effective_priority,
                    "place": own_place,
                    "effective_place": effective_place,
                    "due_escalated": due_soon and base_priority != "high",
                    "due_at": row["due_at"],
                    "defer_until": row["defer_until"],
                    "recurrence": rec,
                    "remind_at": meta.get("remind_at"),
                    "reminded_at": meta.get("reminded_at"),
                    "due_reminded_at": meta.get("due_reminded_at"),
                    "last_completed_at": meta.get("last_completed_at"),
                    "can_undo_roll": bool(meta.get("last_roll")),
                    "tags": effective_tags,
                    "metadata": meta,
                    "created_at": row["created_at"],
                    "updated_at": row["updated_at"],
                    "completed_at": row["completed_at"],
                    "deleted_at": row["deleted_at"],
                    "dependencies": dependencies,
                    "blockers": active_blockers,
                    "is_actionable": is_actionable,
                    "unblocks_count": unblocks_count,
                    "constraint_warnings": constraint_warnings,
                    "priority_warning": any(w.startswith("Priority is ") for w in constraint_warnings),
                }
            )
        return results

    def _enrich_task(
        self, conn: sqlite3.Connection, row: sqlite3.Row, now: datetime
    ) -> TaskDict:
        task_tz = self._resolve_tz_in_conn(conn, row["scope"])
        dep_rows = conn.execute(
            "SELECT * FROM dependencies WHERE task_id = ? ORDER BY created_at ASC",
            (row["id"],),
        ).fetchall()
        dependencies: list[DependencyDict] = []
        active_blockers: list[DependencyDict] = []
        for d in dep_rows:
            d_dict = self._row_to_dep(d)
            satisfied = self._is_dep_satisfied(conn, d, now, task_tz=task_tz)
            d_dict["is_satisfied"] = satisfied
            self._attach_dep_target_status(conn, d_dict)
            dependencies.append(d_dict)
            if not satisfied:
                active_blockers.append(d_dict)

        # Inherit pending project-level blockers onto every child task
        if row["project_id"] is not None:
            pdep_rows = conn.execute(
                "SELECT * FROM dependencies WHERE project_id = ? ORDER BY created_at ASC",
                (row["project_id"],),
            ).fetchall()
            for pd in pdep_rows:
                pd_dict = self._row_to_dep(pd)
                p_sat = self._is_dep_satisfied(conn, pd, now, task_tz=task_tz)
                pd_dict["is_satisfied"] = p_sat
                pd_dict["source"] = "project"
                self._attach_dep_target_status(conn, pd_dict)
                if not p_sat:
                    active_blockers.append(pd_dict)

        defer_dt = parse_iso(row["defer_until"], tz=task_tz)
        is_deferred = defer_dt is not None and defer_dt > now
        if is_deferred:
            active_blockers.append(
                {
                    "id": None,
                    "task_id": row["id"],
                    "dep_type": "defer",
                    "description": f"Deferred until {row['defer_until']}",
                    "unlock_at": row["defer_until"],
                    "status": "pending",
                    "is_satisfied": False,
                }
            )

        has_project = row["project_id"] is not None
        proj_meta = (
            _loads_json(row["project_metadata"])
            if has_project and "project_metadata" in row.keys()
            else {}
        )
        project_defer_raw = str(proj_meta.get("defer_until") or "").strip() if has_project else ""
        project_defer_until = project_defer_raw or None
        if project_defer_until:
            proj_defer_dt = parse_iso(project_defer_until, tz=task_tz)
            if proj_defer_dt is not None and proj_defer_dt > now:
                active_blockers.append(
                    {
                        "id": None,
                        "task_id": row["id"],
                        "dep_type": "defer",
                        "description": f"Project deferred until {project_defer_until}",
                        "unlock_at": project_defer_until,
                        "status": "pending",
                        "is_satisfied": False,
                        "source": "project",
                    }
                )

        is_deleted = row["deleted_at"] is not None
        project_active = row["project_id"] is None or row["project_status"] == "active"
        is_open = row["status"] in ("todo", "in_progress", "on_hold")
        if row["status"] in ("done", "on_hold"):
            effective_status = row["status"]
        elif row["project_id"] is not None and row["project_status"] in (
            "on_hold",
            "list",
            "completed",
        ):
            effective_status = row["project_status"]
        else:
            effective_status = row["status"]
        is_actionable = (
            (not is_deleted)
            and row["status"] in ("todo", "in_progress")
            and project_active
            and len(active_blockers) == 0
        )

        unblocks_count = conn.execute(
            "SELECT COUNT(DISTINCT d.task_id) AS cnt "
            "FROM dependencies d JOIN tasks dt ON dt.id = d.task_id "
            "WHERE d.dep_type = 'task' AND d.target_task_id = ? "
            "AND d.status = 'pending' AND dt.status IN ('todo', 'in_progress', 'on_hold') "
            "AND dt.deleted_at IS NULL",
            (row["id"],),
        ).fetchone()["cnt"]

        own_priority = normalize_priority(row["priority"], allow_inherit=True)
        project_priority = (
            normalize_priority(row["project_priority"], allow_inherit=False)
            if row["project_id"] is not None
            else "medium"
        )
        base_priority = project_priority if own_priority == "inherit" else own_priority

        constraint_warnings = (
            self._downstream_constraint_warnings(
                conn, row["id"], row["due_at"], base_priority, effective_status
            )
            if is_open
            else []
        )

        due_dt = parse_iso(row["due_at"], tz=task_tz, end_of_day=True)
        due_soon = bool(
            is_open and due_dt is not None and due_dt <= now + timedelta(days=1)
        )
        effective_priority = "high" if due_soon else base_priority

        meta = _loads_json(row["metadata"])
        rec = normalize_recurrence(meta.get("recurrence"))
        project_place = normalize_project_place(proj_meta.get("place")) if has_project else None
        project_due_raw = str(proj_meta.get("due_at") or "").strip() if has_project else ""
        project_due_at = project_due_raw or None
        project_recurrence = (
            normalize_recurrence(proj_meta.get("recurrence")) if has_project else None
        )
        project_tags = normalize_tags(proj_meta.get("tags")) if has_project else []
        own_tags = normalize_tags(meta.get("tags"))
        effective_tags = normalize_tags([*own_tags, *project_tags])
        if has_project and is_open and due_dt is not None and project_due_at:
            proj_due_dt = parse_iso(project_due_at, tz=task_tz, end_of_day=True)
            if proj_due_dt is not None and due_dt > proj_due_dt:
                constraint_warnings.append(
                    f"Due after project deadline ({project_due_at})"
                )
        own_place = normalize_task_place(meta.get("place"))
        effective_place = resolve_effective_place(own_place, project_place, has_project=has_project)

        return {
            "id": row["id"],
            "project_id": row["project_id"],
            "project_title": row["project_title"],
            "project_scope": row["project_scope"],
            "project_status": row["project_status"],
            "project_priority": project_priority if row["project_id"] is not None else None,
            "project_place": project_place if has_project else None,
            "project_tags": project_tags,
            "project_due_at": project_due_at,
            "project_defer_until": project_defer_until,
            "project_recurrence": project_recurrence,
            "own_tags": own_tags,
            "title": row["title"],
            "description": row["description"],
            "scope": row["scope"],
            "status": row["status"],
            "effective_status": effective_status,
            "priority": own_priority,
            "effective_priority": effective_priority,
            "place": own_place,
            "effective_place": effective_place,
            "due_escalated": due_soon and base_priority != "high",
            "due_at": row["due_at"],
            "defer_until": row["defer_until"],
            "recurrence": rec,
            "remind_at": meta.get("remind_at"),
            "reminded_at": meta.get("reminded_at"),
            "due_reminded_at": meta.get("due_reminded_at"),
            "last_completed_at": meta.get("last_completed_at"),
            "can_undo_roll": bool(meta.get("last_roll")),
            "tags": effective_tags,
            "metadata": meta,
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "completed_at": row["completed_at"],
            "deleted_at": row["deleted_at"],
            "dependencies": dependencies,
            "blockers": active_blockers,
            "is_actionable": is_actionable,
            "unblocks_count": unblocks_count,
            "constraint_warnings": constraint_warnings,
            "priority_warning": any(w.startswith("Priority is ") for w in constraint_warnings),
        }

    def _downstream_constraint_warnings(
        self,
        conn: sqlite3.Connection,
        task_id: str,
        task_due_at: str | None,
        task_priority: str,
        task_effective_status: str,
    ) -> list[str]:
        """Soft transitivity constraints over all open downstream tasks B that
        transitively depend on task_id:
        1. On-hold: if task_id is effectively on hold and any active B depends on it, warn.
        2. Due-date: if any B has a due_at, task_id should have due_at <= B.due_at.
        3. Priority: if any B has a higher resolved priority than task_id, warn.
        """
        # Single BFS over open, non-deleted downstream tasks that depend on task_id
        visited: set[str] = {task_id}
        queue: deque[str] = deque([task_id])
        downstream_with_due: list[tuple[datetime, str, str, str]] = []
        downstream_priorities: list[tuple[int, str, str, str]] = []
        downstream_active: list[str] = []

        while queue:
            current = queue.popleft()
            rows = conn.execute(
                "SELECT dt.id, dt.title, dt.status, dt.due_at, dt.priority, dt.project_id, "
                "p.priority AS project_priority, p.status AS project_status "
                "FROM dependencies d "
                "JOIN tasks dt ON dt.id = d.task_id "
                "LEFT JOIN projects p ON p.id = dt.project_id "
                "WHERE d.dep_type = 'task' AND d.target_task_id = ? "
                "AND d.status = 'pending' AND dt.status IN ('todo', 'in_progress', 'on_hold') "
                "AND dt.deleted_at IS NULL",
                (current,),
            ).fetchall()
            for r in rows:
                did = r["id"]
                if did in visited:
                    continue
                visited.add(did)
                queue.append(did)
                dt = parse_iso(r["due_at"])
                if dt is not None:
                    downstream_with_due.append((dt, r["due_at"], did, r["title"]))
                d_own = normalize_priority(r["priority"], allow_inherit=True)
                d_proj = (
                    normalize_priority(r["project_priority"], allow_inherit=False)
                    if r["project_id"] is not None
                    else "medium"
                )
                d_prio = d_proj if d_own == "inherit" else d_own
                downstream_priorities.append(
                    (PRIORITY_RANK.get(d_prio, 2), d_prio, did, r["title"])
                )
                if r["status"] in ("todo", "in_progress") and (
                    r["project_id"] is None or r["project_status"] == "active"
                ):
                    downstream_active.append(r["title"])

        warnings: list[str] = []

        if task_effective_status == "on_hold" and downstream_active:
            first_title = downstream_active[0]
            warnings.append(
                f"On hold, but blocks active task '{first_title}' — "
                f"consider resuming this task, waiving the blocker, or putting that task on hold."
            )

        if downstream_with_due:
            downstream_with_due.sort(key=lambda item: item[0])
            earliest_dt, earliest_raw, earliest_id, earliest_title = downstream_with_due[0]
            task_due_dt = parse_iso(task_due_at)
            if task_due_dt is None:
                warnings.append(
                    f"Blocks '{earliest_title}' ({earliest_id}, due {earliest_raw}), "
                    f"so this task should have a due date on or before {earliest_raw}."
                )
            elif task_due_dt > earliest_dt:
                warnings.append(
                    f"Due {task_due_at} is after downstream task '{earliest_title}' "
                    f"({earliest_id}, due {earliest_raw}); should be due on or before {earliest_raw}."
                )

        if downstream_priorities:
            downstream_priorities.sort(key=lambda item: (-item[0], item[2]))
            top_rank, top_prio, top_id, top_title = downstream_priorities[0]
            if top_rank > PRIORITY_RANK.get(task_priority, 2):
                warnings.append(
                    f"Priority is {task_priority}, but this blocks higher-priority task "
                    f"'{top_title}' ({top_id}, {top_prio}); consider raising priority to {top_prio}."
                )

        return warnings

    def list_constraint_warnings(self) -> list[ConstraintWarningDict]:
        """Return all open tasks that currently violate a soft transitivity constraint (due date or priority)."""
        tasks = self.list_tasks()
        out: list[ConstraintWarningDict] = []
        for t in tasks:
            if t.get("constraint_warnings"):
                out.append(
                    {
                        "task_id": t["id"],
                        "title": t["title"],
                        "scope": t["scope"],
                        "due_at": t["due_at"],
                        "warnings": t["constraint_warnings"],
                    }
                )
        return out

    def clear_past_defer_dates(
        self,
        *,
        as_of: datetime | None = None,
        dry_run: bool = False,
        actor: str = "system",
    ) -> dict[str, Any]:
        """Clear `defer_until` on open tasks and projects once the date is strictly in the past.

        Keeps `defer_until == local_today` intact so Morning Briefing can still report
        "Newly Visible Today" items on the day they unlock; clears dates from yesterday
        or earlier (in each item's scope timezone). Completed and trashed items are
        left untouched so history and recurring-project roll shifts stay intact.
        """
        now = as_of or utc_now()
        now_iso = now.strftime("%Y-%m-%dT%H:%M:%SZ")
        cleared_task_ids: list[str] = []
        cleared_project_ids: list[str] = []

        with self._conn() as conn:
            task_rows = conn.execute(
                "SELECT id, scope, defer_until FROM tasks "
                "WHERE deleted_at IS NULL "
                "AND status != 'done' "
                "AND defer_until IS NOT NULL "
                "AND TRIM(defer_until) != ''"
            ).fetchall()
            for row in task_rows:
                raw_defer = str(row["defer_until"] or "").strip()
                task_tz = self._resolve_tz_in_conn(conn, row["scope"])
                defer_dt = parse_iso(raw_defer, tz=task_tz)
                if defer_dt is None:
                    continue
                local_today = now.astimezone(task_tz).date()
                if defer_dt.astimezone(task_tz).date() < local_today:
                    cleared_task_ids.append(row["id"])
                    if not dry_run:
                        conn.execute(
                            "UPDATE tasks SET defer_until = NULL, updated_at = ? WHERE id = ?",
                            (now_iso, row["id"]),
                        )
                        self._log(
                            conn,
                            "task",
                            row["id"],
                            "defer_cleared",
                            actor=actor,
                            details={"previous_defer_until": raw_defer},
                        )

            proj_rows = conn.execute(
                "SELECT id, scope, metadata FROM projects "
                "WHERE deleted_at IS NULL AND status != 'completed'"
            ).fetchall()
            for row in proj_rows:
                meta = _loads_json(row["metadata"])
                raw_defer = str(meta.get("defer_until") or "").strip()
                if not raw_defer:
                    continue
                proj_tz = self._resolve_tz_in_conn(conn, row["scope"])
                defer_dt = parse_iso(raw_defer, tz=proj_tz)
                if defer_dt is None:
                    continue
                local_today = now.astimezone(proj_tz).date()
                if defer_dt.astimezone(proj_tz).date() < local_today:
                    cleared_project_ids.append(row["id"])
                    if not dry_run:
                        meta.pop("defer_until", None)
                        conn.execute(
                            "UPDATE projects SET metadata = ?, updated_at = ? WHERE id = ?",
                            (_dumps_json(meta), now_iso, row["id"]),
                        )
                        self._log(
                            conn,
                            "project",
                            row["id"],
                            "defer_cleared",
                            actor=actor,
                            details={"previous_defer_until": raw_defer},
                        )

        return {
            "cleared_tasks": cleared_task_ids,
            "cleared_projects": cleared_project_ids,
            "cleared_task_count": len(cleared_task_ids),
            "cleared_project_count": len(cleared_project_ids),
            "dry_run": dry_run,
        }

    def _row_to_dep(self, row: sqlite3.Row) -> DependencyDict:
        keys = row.keys()
        return {
            "id": row["id"],
            "task_id": row["task_id"],
            "project_id": row["project_id"] if "project_id" in keys else None,
            "dep_type": row["dep_type"],
            "target_task_id": row["target_task_id"],
            "target_project_id": row["target_project_id"] if "target_project_id" in keys else None,
            "unlock_at": row["unlock_at"],
            "description": row["description"],
            "source_query": row["source_query"],
            "status": row["status"],
            "satisfied_at": row["satisfied_at"],
            "satisfied_by": row["satisfied_by"],
            "metadata": _loads_json(row["metadata"]),
            "created_at": row["created_at"],
        }

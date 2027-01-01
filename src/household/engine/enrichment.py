"""Dependency satisfaction, task/project enrichment, constraint warnings, and defer cleanup."""

from __future__ import annotations

from collections import deque
from datetime import datetime, timedelta
import os
import sqlite3
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from household.engine.base import _TASK_JOIN_SQL
from household.engine.settings import SettingsMixin
from household.engine_helpers import (
    PRIORITY_RANK,
    _dumps_json,
    _loads_json,
    normalize_priority,
    normalize_recurrence,
    normalize_tags,
    parse_iso,
    utc_now,
)
from household.presence import (
    normalize_project_place,
    normalize_task_place,
    resolve_effective_place,
)
from household.types import DependencyDict, ProjectDict, TaskDict


def _is_past_local_date(raw_defer: str, tz: ZoneInfo, now: datetime) -> bool:
    defer_dt = parse_iso(raw_defer, tz=tz)
    if defer_dt is None:
        return False
    return defer_dt.astimezone(tz).date() < now.astimezone(tz).date()


class EnrichmentMixin(SettingsMixin):
    """Unified enrichment pipeline and dependency evaluation helpers."""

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
                d_dict["target_status"] = (
                    "trashed" if target_proj["deleted_at"] is not None else target_proj["status"]
                )
                d_dict["target_project_status"] = target_proj["status"]
                d_dict["target_project_title"] = target_proj["title"]

    def _enrich_project_deps(
        self,
        conn: sqlite3.Connection,
        proj: ProjectDict,
        now: datetime,
    ) -> ProjectDict:
        proj_tz = self._resolve_tz_in_conn(conn, proj["scope"])
        dep_rows = conn.execute(
            "SELECT * FROM dependencies WHERE project_id = ? ORDER BY created_at ASC",
            (proj["id"],),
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

    def _is_task_actionable_by_id(
        self, conn: sqlite3.Connection, task_id: str, now: datetime
    ) -> bool:
        row = conn.execute(
            f"{_TASK_JOIN_SQL} WHERE t.id = ?",
            (task_id,),
        ).fetchone()
        if not row:
            return False
        return self._enrich_task(conn, row, now)["is_actionable"]

    def _enrich_task(
        self, conn: sqlite3.Connection, row: sqlite3.Row, now: datetime
    ) -> TaskDict:
        """Enrich a single task row via the unified batch pipeline."""
        return self._enrich_tasks_batch(conn, [row], now)[0]

    def _enrich_tasks_batch(
        self, conn: sqlite3.Connection, rows: list[sqlite3.Row], now: datetime
    ) -> list[TaskDict]:
        """Batch-enrich task rows in constant SQL round-trips (4 SELECTs total)."""
        if not rows:
            return []

        # 1. Load timezone settings once
        tz_rows = conn.execute(
            "SELECT key, value FROM settings WHERE key LIKE 'timezone.%'"
        ).fetchall()
        tz_map: dict[str, str] = {str(r["key"]): str(r["value"]) for r in tz_rows}
        default_tz_name = tz_map.get("timezone.default") or ""
        env_tz = os.environ.get("HOUSEHOLD_TIMEZONE", "").strip()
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
            if default_tz_name:
                candidates.append(default_tz_name)
            if env_tz:
                candidates.append(env_tz)
            for cand in candidates:
                try:
                    zi = ZoneInfo(cand)
                    tz_cache[key] = zi
                    return zi
                except (ZoneInfoNotFoundError, KeyError, ValueError):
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

        # 3 & 4. Load compact task and project metadata maps once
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

        def _attach_target_status_mem(d_dict: DependencyDict) -> None:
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
                _attach_target_status_mem(d_dict)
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
                    _attach_target_status_mem(pd_dict)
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
        conn_cm = self._conn() if dry_run else self._write_conn()

        with conn_cm as conn:
            task_rows = conn.execute(
                "SELECT id, scope, defer_until FROM tasks "
                "WHERE deleted_at IS NULL "
                "AND status != 'done' "
                "AND defer_until IS NOT NULL "
                "AND TRIM(defer_until) != ''"
            ).fetchall()
            for row in task_rows:
                raw_defer = str(row["defer_until"] or "").strip()
                if not _is_past_local_date(raw_defer, self._resolve_tz_in_conn(conn, row["scope"]), now):
                    continue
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
                if not _is_past_local_date(raw_defer, self._resolve_tz_in_conn(conn, row["scope"]), now):
                    continue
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

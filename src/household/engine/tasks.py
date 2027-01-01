"""Task CRUD, metadata normalization, task-graph creation, Next Actions, and constraint warnings."""

from __future__ import annotations

from datetime import datetime
import sqlite3
from typing import Any

from household.engine.base import ConflictError, _TASK_JOIN_SQL
from household.engine.projects import ProjectsMixin, _set_or_pop
from household.engine_helpers import (
    PRIORITY_RANK,
    _dumps_json,
    _loads_json,
    default_scope_for_actor,
    normalize_checklist,
    normalize_priority,
    normalize_recurrence,
    normalize_remind_at,
    normalize_tag,
    normalize_tags,
    utc_now,
    utc_now_iso,
)
from household.presence import normalize_task_place
from household.types import (
    ConstraintWarningDict,
    RecurrenceDict,
    TaskDict,
    TaskPriority,
    TaskStatus,
)


class TasksMixin(ProjectsMixin):
    """Task creation, querying, updates, deletion, and actionable task views."""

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

    def _apply_task_metadata(
        self,
        meta: dict[str, Any],
        *,
        description: str | None = None,
        place: str | None = None,
        clear_place: bool = False,
        recurrence: dict[str, Any] | RecurrenceDict | None = None,
        clear_recurrence: bool = False,
        remind_at: str | None = None,
        clear_remind_at: bool = False,
        prev_remind_at: Any = None,
        checklist: list[Any] | None = None,
        checklist_ordered: bool | None = None,
        tags: list[str] | str | None = None,
        client_request_id: str | None = None,
        apply_client_request_id: bool = False,
        normalize_existing_remind_at: bool = False,
    ) -> str:
        req_id = ""
        if apply_client_request_id:
            req_id = str(client_request_id or meta.get("client_request_id") or "").strip()[:128]
            _set_or_pop(meta, "client_request_id", req_id or None)

        self._fold_description_into_meta(description, meta)

        if clear_place:
            meta.pop("place", None)
        elif place is not None:
            norm_place = normalize_task_place(place)
            _set_or_pop(meta, "place", None if norm_place == "inherit" else norm_place)
        elif "place" in meta:
            norm_place = normalize_task_place(meta.get("place"))
            _set_or_pop(meta, "place", None if norm_place == "inherit" else norm_place)

        if clear_recurrence:
            meta.pop("recurrence", None)
        elif recurrence is not None:
            _set_or_pop(meta, "recurrence", normalize_recurrence(recurrence))
        elif "recurrence" in meta:
            _set_or_pop(meta, "recurrence", normalize_recurrence(meta.get("recurrence")))

        if clear_remind_at:
            meta.pop("remind_at", None)
            meta.pop("reminded_at", None)
        elif remind_at is not None:
            norm_rem = normalize_remind_at(remind_at)
            if norm_rem is not None:
                meta["remind_at"] = norm_rem
                if norm_rem != prev_remind_at:
                    meta.pop("reminded_at", None)
            else:
                meta.pop("remind_at", None)
                meta.pop("reminded_at", None)
        elif normalize_existing_remind_at and "remind_at" in meta:
            _set_or_pop(meta, "remind_at", normalize_remind_at(meta.get("remind_at")))

        if checklist is not None:
            meta["checklist"] = normalize_checklist(checklist)
        elif "checklist" in meta and isinstance(meta["checklist"], list):
            meta["checklist"] = normalize_checklist(meta["checklist"])

        if checklist_ordered is not None:
            meta["checklist_ordered"] = bool(checklist_ordered)

        if tags is not None:
            _set_or_pop(meta, "tags", normalize_tags(tags) or None)
        elif "tags" in meta:
            _set_or_pop(meta, "tags", normalize_tags(meta.get("tags")) or None)

        return req_id

    def _ensure_not_repeating_inside_repeating_project(
        self, conn: sqlite3.Connection, project_id: str | None, meta: dict[str, Any]
    ) -> None:
        if not project_id or normalize_recurrence(meta.get("recurrence")) is None:
            return
        prow = conn.execute(
            "SELECT title, metadata FROM projects WHERE id = ?",
            (project_id,),
        ).fetchone()
        if prow and normalize_recurrence(_loads_json(prow["metadata"]).get("recurrence")):
            raise ValueError(
                f"Tasks inside repeating project '{prow['title']}' cannot have their own recurrence."
            )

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
        req_id = self._apply_task_metadata(
            meta,
            description=description,
            place=place,
            recurrence=recurrence,
            remind_at=remind_at,
            checklist=checklist,
            checklist_ordered=checklist_ordered,
            tags=tags,
            client_request_id=client_request_id,
            apply_client_request_id=True,
            normalize_existing_remind_at=True,
        )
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
                    self._ensure_not_repeating_inside_repeating_project(conn, project_id, meta)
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
        req_id = self._apply_task_metadata(
            meta,
            description=description,
            place=place,
            recurrence=recurrence,
            remind_at=remind_at,
            checklist=checklist,
            checklist_ordered=checklist_ordered,
            tags=tags,
            client_request_id=client_request_id,
            apply_client_request_id=True,
            normalize_existing_remind_at=True,
        )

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
                    self._ensure_not_repeating_inside_repeating_project(conn, resolved_proj, meta)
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
                            details={
                                "title": pre_title,
                                "project_id": pre_proj,
                                "scope": pre_scope,
                                "blocker_for": tid,
                            },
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
                        t_row = conn.execute(
                            "SELECT id, title FROM tasks WHERE id = ?", (target_id,)
                        ).fetchone()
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

        is_replay = existing_tid is not None
        out_prereq_ids = existing_prereq_ids if is_replay else prereq_ids
        parent_task = self.get_task(tid)
        created_prereqs: list[TaskDict] = []
        if out_prereq_ids:
            now_dt = utc_now()
            with self._conn() as conn:
                p_rows = self._fetch_task_rows_by_ids(conn, out_prereq_ids)
                created_prereqs = self._enrich_tasks_batch(conn, p_rows, now_dt)
        result: dict[str, Any] = {"task": parent_task, "created_prereqs": created_prereqs}
        if is_replay:
            result["idempotent_replay"] = True
        return result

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
                f"{_TASK_JOIN_SQL} WHERE t.id = ?{del_clause}",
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
            sql = f"{_TASK_JOIN_SQL} {where} ORDER BY t.rowid DESC"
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
                    f"{_TASK_JOIN_SQL} WHERE t.id = ?",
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
                self._apply_task_metadata(
                    merged,
                    description=description,
                    place=place,
                    clear_place=clear_place,
                    recurrence=recurrence,
                    clear_recurrence=clear_recurrence,
                    remind_at=remind_at,
                    clear_remind_at=clear_remind_at,
                    prev_remind_at=prev_remind_at,
                    checklist=checklist,
                    checklist_ordered=checklist_ordered,
                    tags=tags,
                )
                updates["metadata"] = _dumps_json(merged)
            if updates:
                eff_proj_id = updates.get("project_id", existing["project_id"])
                eff_meta = (
                    _loads_json(updates["metadata"])
                    if "metadata" in updates
                    else _loads_json(existing["metadata"])
                )
                self._ensure_not_repeating_inside_repeating_project(conn, eff_proj_id, eff_meta)
                updates["updated_at"] = utc_now_iso()
                set_sql = ", ".join(f"{k} = ?" for k in updates)
                conn.execute(
                    f"UPDATE tasks SET {set_sql} WHERE id = ?",
                    [*updates.values(), task_id],
                )
                self._log(conn, "task", task_id, "updated", actor=actor, details=updates)
        return self.get_task(task_id)  # type: ignore[return-value]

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
        with self._write_conn() as conn:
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
        with self._write_conn() as conn:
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

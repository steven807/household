"""Project CRUD, metadata normalization, scope moves, and Trash operations."""

from __future__ import annotations

from datetime import datetime
import sqlite3
from typing import Any

from household.engine.base import ConflictError
from household.engine.enrichment import EnrichmentMixin
from household.engine_helpers import (
    PRIORITY_RANK,
    _dumps_json,
    _loads_json,
    default_scope_for_actor,
    normalize_priority,
    normalize_recurrence,
    normalize_tags,
    slugify,
    utc_now,
    utc_now_iso,
)
from household.presence import normalize_project_place
from household.types import (
    CascadeMode,
    Priority,
    ProjectDict,
    ProjectStatus,
    RecurrenceDict,
)


def _set_or_pop(meta: dict[str, Any], key: str, value: Any) -> None:
    if value is not None and value != [] and value != "":
        meta[key] = value
    else:
        meta.pop(key, None)


class ProjectsMixin(EnrichmentMixin):
    """Project creation, listing, updates, scope cascades, and soft/hard deletion."""

    def _apply_project_metadata(
        self,
        meta: dict[str, Any],
        *,
        description: str | None = None,
        place: str | None = None,
        clear_place: bool = False,
        due_at: str | None = None,
        clear_due_at: bool = False,
        defer_until: str | None = None,
        clear_defer_until: bool = False,
        recurrence: dict[str, Any] | RecurrenceDict | None = None,
        clear_recurrence: bool = False,
        tags: list[str] | str | None = None,
    ) -> None:
        self._fold_description_into_meta(description, meta)
        if clear_place:
            meta.pop("place", None)
        elif place is not None:
            _set_or_pop(meta, "place", normalize_project_place(place))
        elif "place" in meta:
            _set_or_pop(meta, "place", normalize_project_place(meta.get("place")))

        if clear_due_at:
            meta.pop("due_at", None)
        elif due_at is not None:
            _set_or_pop(meta, "due_at", str(due_at).strip() or None)

        if clear_defer_until:
            meta.pop("defer_until", None)
        elif defer_until is not None:
            _set_or_pop(meta, "defer_until", str(defer_until).strip() or None)

        if clear_recurrence:
            meta.pop("recurrence", None)
        elif recurrence is not None:
            _set_or_pop(meta, "recurrence", normalize_recurrence(recurrence))
        elif "recurrence" in meta:
            _set_or_pop(meta, "recurrence", normalize_recurrence(meta.get("recurrence")))

        if tags is not None:
            _set_or_pop(meta, "tags", normalize_tags(tags) or None)
        elif "tags" in meta:
            _set_or_pop(meta, "tags", normalize_tags(meta.get("tags")) or None)

        self._validate_project_schedule(meta)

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
        self._apply_project_metadata(
            meta,
            description=description,
            place=place,
            due_at=due_at,
            defer_until=defer_until,
            recurrence=recurrence,
            tags=tags,
        )
        now = utc_now_iso()
        with self._write_conn() as conn:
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
                self._apply_project_metadata(
                    merged,
                    description=description,
                    place=place,
                    clear_place=clear_place,
                    due_at=due_at,
                    clear_due_at=clear_due_at,
                    defer_until=defer_until,
                    clear_defer_until=clear_defer_until,
                    recurrence=recurrence,
                    clear_recurrence=clear_recurrence,
                    tags=tags,
                )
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
                    self._satisfy_target_deps(conn, "project", project_id, now_iso)
                self._log(
                    conn,
                    "project",
                    project_id,
                    "updated",
                    actor=actor,
                    details={
                        **updates,
                        **({"completed_task_ids": completed_task_ids} if completed_task_ids else {}),
                    },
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
        with self._write_conn() as conn:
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
        with self._write_conn() as conn:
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
        with self._write_conn() as conn:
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

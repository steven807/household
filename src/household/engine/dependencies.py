"""Dependency CRUD, cycle detection, and pending external blocker queries."""

from __future__ import annotations

from datetime import datetime, timezone
import sqlite3
from typing import Any

from household.engine.tasks import TasksMixin
from household.engine_helpers import _dumps_json, _loads_json, parse_iso, utc_now
from household.types import DependencyDict, DependencyType, ResolveDependencyStatus


class DependenciesMixin(TasksMixin):
    """Task and project dependency management with cross-entity cycle detection."""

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
            col = "task_id" if cur_kind == "task" else "project_id"
            rows = conn.execute(
                f"SELECT dep_type, target_task_id, target_project_id FROM dependencies "
                f"WHERE {col} = ? AND status = 'pending'",
                (cur_id,),
            ).fetchall()
            for r in rows:
                if r["dep_type"] == "task" and r["target_task_id"]:
                    stack.append(("task", str(r["target_task_id"])))
                elif r["dep_type"] == "project" and r["target_project_id"]:
                    stack.append(("project", str(r["target_project_id"])))
            if cur_kind == "task":
                # A task inherits its parent project's blockers
                prow = conn.execute(
                    "SELECT project_id FROM tasks WHERE id = ?", (cur_id,)
                ).fetchone()
                if prow and prow["project_id"]:
                    stack.append(("project", str(prow["project_id"])))
        return False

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
        with self._write_conn() as conn:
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
        with self._write_conn() as conn:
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
        with self._write_conn() as conn:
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

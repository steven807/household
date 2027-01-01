"""Shared engine base class, connection helpers, conflict errors, and core DB primitives."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
import sqlite3
from pathlib import Path
from typing import Any, Literal

from household.db import init_db
from household.engine_helpers import (
    _dumps_json,
    _loads_json,
    normalize_recurrence,
    utc_now_iso,
)
from household.types import DependencyDict, ProjectDict, TaskDict

CounterKind = Literal["project", "task", "dependency"]

_ID_SPECS: dict[CounterKind, tuple[str, str]] = {
    "project": ("p", "projects"),
    "task": ("t", "tasks"),
    "dependency": ("d", "dependencies"),
}

_TASK_JOIN_SQL = (
    "SELECT t.*, p.title AS project_title, p.scope AS project_scope, "
    "p.status AS project_status, p.priority AS project_priority, "
    "p.metadata AS project_metadata "
    "FROM tasks t LEFT JOIN projects p ON p.id = t.project_id"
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


class EngineBase:
    """Base database, transaction, ID allocation, and audit-logging helpers."""

    def __init__(self, db_path: Path | str | None = None) -> None:
        self.db_path = init_db(db_path)

    @contextmanager
    def _conn(self) -> Iterator[sqlite3.Connection]:
        import household.engine as _engine_pkg

        conn = _engine_pkg.connect(self.db_path)
        try:
            with conn:
                yield conn
        finally:
            conn.close()

    @contextmanager
    def _write_conn(self) -> Iterator[sqlite3.Connection]:
        """Open a write transaction with BEGIN IMMEDIATE to prevent TOCTOU lost updates."""
        import household.engine as _engine_pkg

        conn = _engine_pkg.connect(self.db_path)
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

    def _fetch_task_rows_by_ids(
        self, conn: sqlite3.Connection, task_ids: list[str]
    ) -> list[sqlite3.Row]:
        if not task_ids:
            return []
        placeholders = ",".join("?" for _ in task_ids)
        return conn.execute(
            f"{_TASK_JOIN_SQL} WHERE t.id IN ({placeholders}) ORDER BY t.rowid ASC",
            task_ids,
        ).fetchall()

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

    def _satisfy_target_deps(
        self,
        conn: sqlite3.Connection,
        target_kind: Literal["task", "project"],
        target_id: str,
        now_iso: str,
    ) -> None:
        col = "target_task_id" if target_kind == "task" else "target_project_id"
        conn.execute(
            f"UPDATE dependencies SET status = 'satisfied', satisfied_at = ?, satisfied_by = ? "
            f"WHERE dep_type = ? AND {col} = ? AND status = 'pending'",
            (now_iso, f"{target_kind}:{target_id}", target_kind, target_id),
        )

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

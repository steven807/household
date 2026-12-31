"""SQLite connection management and schema initialization."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from household.config import get_db_path

SCHEMA_VERSION = 10

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS counters (
    name TEXT PRIMARY KEY,
    value INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    scope TEXT NOT NULL DEFAULT 'Shared',
    status TEXT NOT NULL DEFAULT 'active',
    priority INTEGER NOT NULL DEFAULT 0,
    metadata TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    scope TEXT NOT NULL DEFAULT 'Shared',
    status TEXT NOT NULL DEFAULT 'todo',
    priority INTEGER NOT NULL DEFAULT 0,
    due_at TEXT,
    defer_until TEXT,
    metadata TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT,
    deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS dependencies (
    id TEXT PRIMARY KEY,
    task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    dep_type TEXT NOT NULL,
    target_task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
    target_project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    unlock_at TEXT,
    description TEXT NOT NULL DEFAULT '',
    source_query TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    satisfied_at TEXT,
    satisfied_by TEXT NOT NULL DEFAULT '',
    metadata TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS activity_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    action TEXT NOT NULL,
    actor TEXT NOT NULL DEFAULT 'system',
    details TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope TEXT NOT NULL,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    user_agent TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS processed_emails (
    member TEXT NOT NULL,
    message_id TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT '',
    created_task_ids TEXT NOT NULL DEFAULT '[]',
    processed_at TEXT NOT NULL,
    PRIMARY KEY (member, message_id)
);

CREATE TABLE IF NOT EXISTS member_presence (
    member TEXT NOT NULL,
    place TEXT NOT NULL,
    present INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'webhook',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (member, place)
);

CREATE INDEX IF NOT EXISTS idx_projects_deleted_at ON projects(deleted_at);
CREATE INDEX IF NOT EXISTS idx_tasks_deleted_at ON tasks(deleted_at);
CREATE INDEX IF NOT EXISTS idx_tasks_project_id ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_scope_status ON tasks(scope, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_client_request_id
    ON tasks(json_extract(metadata, '$.client_request_id'))
    WHERE json_extract(metadata, '$.client_request_id') IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_deps_task_id ON dependencies(task_id);
CREATE INDEX IF NOT EXISTS idx_deps_project_id ON dependencies(project_id);
CREATE INDEX IF NOT EXISTS idx_deps_target_task_id ON dependencies(target_task_id);
CREATE INDEX IF NOT EXISTS idx_deps_target_project_id ON dependencies(target_project_id);
CREATE INDEX IF NOT EXISTS idx_deps_type_status ON dependencies(dep_type, status);
CREATE INDEX IF NOT EXISTS idx_activity_entity ON activity_log(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_push_scope ON push_subscriptions(scope);
CREATE INDEX IF NOT EXISTS idx_processed_emails_at ON processed_emails(processed_at);
"""


def connect(db_path: Path | str | None = None) -> sqlite3.Connection:
    """Open a SQLite connection with WAL mode, foreign keys, and Row factory."""
    path = Path(db_path) if db_path is not None else get_db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA synchronous = NORMAL;")
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA busy_timeout = 5000;")
    return conn


def _migrate_v6_merge_descriptions_into_notes(conn: sqlite3.Connection) -> None:
    """Fold legacy non-empty `description` summaries into `metadata.notes` and clear `description`."""
    for table in ("projects", "tasks"):
        rows = conn.execute(
            f"SELECT id, description, metadata FROM {table} "
            "WHERE TRIM(COALESCE(description, '')) != ''"
        ).fetchall()
        for row in rows:
            desc = str(row["description"]).strip()
            try:
                meta = json.loads(row["metadata"] or "{}")
                if not isinstance(meta, dict):
                    meta = {}
            except (TypeError, ValueError):
                meta = {}
            existing_notes = str(meta.get("notes") or "").strip()
            if not existing_notes:
                meta["notes"] = desc
            elif not existing_notes.startswith(desc):
                meta["notes"] = f"{desc}\n\n{existing_notes}"
            conn.execute(
                f"UPDATE {table} SET description = '', metadata = ? WHERE id = ?",
                (json.dumps(meta, ensure_ascii=False), row["id"]),
            )


def _migrate_v8_retire_archived_projects(conn: sqlite3.Connection) -> None:
    """Fold the retired `archived` project status into `completed`."""
    conn.execute("UPDATE projects SET status = 'completed' WHERE LOWER(status) = 'archived'")


def _migrate_v9_retire_cancelled_tasks(conn: sqlite3.Connection) -> None:
    """Move legacy `cancelled` tasks to Trash (status='todo', deleted_at set)."""
    conn.execute(
        "UPDATE tasks SET status = 'todo', "
        "deleted_at = COALESCE(deleted_at, strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) "
        "WHERE LOWER(status) = 'cancelled'"
    )


def _migrate_v10_project_blockers(conn: sqlite3.Connection) -> None:
    """Rebuild `dependencies` so task_id is nullable and project_id / target_project_id exist."""
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(dependencies)").fetchall()}
    if "project_id" in cols and "target_project_id" in cols:
        return
    conn.execute("PRAGMA foreign_keys = OFF;")
    try:
        conn.execute(
            """
            CREATE TABLE dependencies_new (
                id TEXT PRIMARY KEY,
                task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
                project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
                dep_type TEXT NOT NULL,
                target_task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
                target_project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
                unlock_at TEXT,
                description TEXT NOT NULL DEFAULT '',
                source_query TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'pending',
                satisfied_at TEXT,
                satisfied_by TEXT NOT NULL DEFAULT '',
                metadata TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            INSERT INTO dependencies_new (
                id, task_id, project_id, dep_type, target_task_id, target_project_id,
                unlock_at, description, source_query, status, satisfied_at, satisfied_by,
                metadata, created_at
            )
            SELECT
                id, task_id, NULL, dep_type, target_task_id, NULL,
                unlock_at, description, source_query, status, satisfied_at, satisfied_by,
                metadata, created_at
            FROM dependencies
            """
        )
        conn.execute("DROP TABLE dependencies")
        conn.execute("ALTER TABLE dependencies_new RENAME TO dependencies")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_deps_task_id ON dependencies(task_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_deps_project_id ON dependencies(project_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_deps_target_task_id ON dependencies(target_task_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_deps_target_project_id ON dependencies(target_project_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_deps_type_status ON dependencies(dep_type, status)")
    finally:
        conn.execute("PRAGMA foreign_keys = ON;")


def init_db(db_path: Path | str | None = None) -> Path:
    """Initialize database schema if needed and return the resolved path."""
    path = Path(db_path) if db_path is not None else get_db_path()
    conn = connect(path)
    try:
        # Migrate legacy dependencies table BEFORE executescript tries creating idx_deps_project_id
        has_deps = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='dependencies'"
        ).fetchone()
        if has_deps:
            _migrate_v10_project_blockers(conn)
        conn.executescript(SCHEMA_SQL)
        with conn:
            row = conn.execute(
                "SELECT MAX(version) AS v FROM schema_migrations"
            ).fetchone()
            current_v = row["v"] or 0
            if current_v < 6:
                _migrate_v6_merge_descriptions_into_notes(conn)
            if current_v < 8:
                _migrate_v8_retire_archived_projects(conn)
            if current_v < 9:
                _migrate_v9_retire_cancelled_tasks(conn)
            if current_v < 10:
                _migrate_v10_project_blockers(conn)
            if current_v < SCHEMA_VERSION:
                conn.execute(
                    "INSERT OR REPLACE INTO schema_migrations (version, applied_at) "
                    "VALUES (?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))",
                    (SCHEMA_VERSION,),
                )
    finally:
        conn.close()
    return path

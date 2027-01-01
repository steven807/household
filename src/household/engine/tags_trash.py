"""Tag aggregation/rewriting, Trash listing/emptying, and activity log queries."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime
import sqlite3
from typing import Any

from household.engine.base import _TASK_JOIN_SQL
from household.engine.tasks import TasksMixin
from household.engine_helpers import (
    _dumps_json,
    _loads_json,
    normalize_tag,
    normalize_tags,
    utc_now,
    utc_now_iso,
)
from household.types import ActivityEntry


class TagsTrashMixin(TasksMixin):
    """Tag management, Trash views/purges, and audit activity log."""

    def _rewrite_tags(
        self,
        conn: sqlite3.Connection,
        transform: Callable[[list[str]], tuple[list[str] | None, bool]],
        now_iso: str,
    ) -> tuple[int, int, bool]:
        updated_tasks = 0
        updated_projects = 0
        any_flag = False
        for table in ("tasks", "projects"):
            rows = conn.execute(
                f"SELECT id, metadata FROM {table} WHERE deleted_at IS NULL"
            ).fetchall()
            for row in rows:
                meta = _loads_json(row["metadata"])
                tags = normalize_tags(meta.get("tags"))
                new_tags, flag = transform(tags)
                if flag:
                    any_flag = True
                if new_tags is None:
                    continue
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
        return updated_tasks, updated_projects, any_flag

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
            for slug in normalize_tags((p.get("metadata") or {}).get("tags")):
                proj_counts[slug] = proj_counts.get(slug, 0) + 1

        for t in tasks:
            # Count raw task tags (not inherited project tags) so counts reflect direct usage
            target = done_counts if t["status"] == "done" else open_counts
            for slug in normalize_tags((t.get("metadata") or {}).get("tags")):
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

        def _transform(tags: list[str]) -> tuple[list[str] | None, bool]:
            has_dst = dst in tags
            if src not in tags:
                return None, has_dst
            new_tags: list[str] = []
            seen: set[str] = set()
            for slug in tags:
                rep = dst if slug == src else slug
                if rep not in seen:
                    seen.add(rep)
                    new_tags.append(rep)
            return new_tags, has_dst

        now_iso = utc_now_iso()
        with self._write_conn() as conn:
            updated_tasks, updated_projects, merged = self._rewrite_tags(conn, _transform, now_iso)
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

        def _transform(tags: list[str]) -> tuple[list[str] | None, bool]:
            if src not in tags:
                return None, False
            return [slug for slug in tags if slug != src], False

        now_iso = utc_now_iso()
        with self._write_conn() as conn:
            updated_tasks, updated_projects, _ = self._rewrite_tags(conn, _transform, now_iso)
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

    def list_trash(self, *, as_of: datetime | None = None) -> dict[str, Any]:
        """List all soft-deleted projects and tasks currently in Trash."""
        now = as_of or utc_now()
        with self._conn() as conn:
            proj_rows = conn.execute(
                "SELECT * FROM projects WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC"
            ).fetchall()
            task_rows = conn.execute(
                f"{_TASK_JOIN_SQL} WHERE t.deleted_at IS NOT NULL ORDER BY t.deleted_at DESC"
            ).fetchall()
            projects = [self._row_to_project(r) for r in proj_rows]
            tasks = self._enrich_tasks_batch(conn, task_rows, now)
        return {"projects": projects, "tasks": tasks}

    def empty_trash(self, *, actor: str = "Shared") -> dict[str, Any]:
        """Permanently purge all soft-deleted tasks and projects from Trash."""
        with self._write_conn() as conn:
            t_count = conn.execute("DELETE FROM tasks WHERE deleted_at IS NOT NULL").rowcount
            p_count = conn.execute("DELETE FROM projects WHERE deleted_at IS NOT NULL").rowcount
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

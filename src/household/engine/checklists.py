"""Atomic checklist operations and task-checklist-to-project promotion."""

from __future__ import annotations

import uuid
from typing import Any

from household.engine.base import _TASK_JOIN_SQL
from household.engine.tasks import TasksMixin
from household.engine_helpers import (
    _dumps_json,
    _loads_json,
    normalize_checklist,
    normalize_priority,
    normalize_recurrence,
    normalize_tags,
    utc_now,
    utc_now_iso,
)
from household.presence import (
    normalize_project_place,
    normalize_task_place,
    resolve_effective_place,
)
from household.types import ChecklistItem, TaskDict


class ChecklistsMixin(TasksMixin):
    """Per-item checklist patching and promoting checklists into projects."""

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

        with self._write_conn() as conn:
            existing = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
            if not existing:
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
        with self._write_conn() as conn:
            row = conn.execute(
                f"{_TASK_JOIN_SQL} WHERE t.id = ? AND t.deleted_at IS NULL",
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
                    self._insert_dependency(
                        conn,
                        created_ids[idx],
                        "task",
                        target_task_id=created_ids[idx - 1],
                        description=created_titles[idx - 1],
                        created_at=now_iso,
                    )

            # Lossless blocker transfer:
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
            t_rows = self._fetch_task_rows_by_ids(conn, created_ids)
            created_tasks = self._enrich_tasks_batch(conn, t_rows, now_dt)
        return {
            "project": new_project,
            "tasks": created_tasks,
            "ordered": ordered,
            "source_task_id": task_id,
            "skipped_checked": skipped_checked,
        }

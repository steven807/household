"""Task completion, repeating task/project rolling, and smart reopen (undo Done)."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import re
import sqlite3
import uuid
from typing import Any
from zoneinfo import ZoneInfo

from household.engine.base import _UNSET
from household.engine.tasks import TasksMixin
from household.engine_helpers import (
    _dumps_json,
    _loads_json,
    compute_next_occurrence_dates,
    normalize_checklist,
    normalize_recurrence,
    parse_iso,
    parse_reminder_iso,
    utc_now,
    utc_now_iso,
)
from household.types import CompleteTaskResult, TaskDict

_RESTORABLE_ROLL_KEYS = (
    "remind_at",
    "reminded_at",
    "due_reminded_at",
    "last_completed_at",
    "checklist",
)


def _reset_checklist_unchecked(meta: dict[str, Any]) -> None:
    if isinstance(meta.get("checklist"), list):
        meta["checklist"] = normalize_checklist(
            [
                {"id": i.get("id"), "text": str(i.get("text", "")), "done": False}
                for i in meta["checklist"]
                if isinstance(i, dict) and str(i.get("text", "")).strip()
            ]
        )


def _build_task_roll_snapshot(
    row: sqlite3.Row,
    meta: dict[str, Any],
    **extra: Any,
) -> dict[str, Any]:
    snap: dict[str, Any] = {
        **extra,
        "due_at": row["due_at"],
        "defer_until": row["defer_until"],
        "remind_at": meta.get("remind_at"),
        "reminded_at": meta.get("reminded_at"),
        "due_reminded_at": meta.get("due_reminded_at"),
        "last_completed_at": meta.get("last_completed_at"),
        "checklist": meta.get("checklist"),
    }
    return snap


def _restore_roll_meta(
    current_meta: dict[str, Any],
    last_roll: dict[str, Any],
    keys: tuple[str, ...] = _RESTORABLE_ROLL_KEYS,
) -> dict[str, Any]:
    restored = dict(current_meta)
    restored.pop("last_roll", None)
    for key in keys:
        if last_roll.get(key) is not None:
            restored[key] = last_roll[key]
        else:
            restored.pop(key, None)
    return restored


def _rearm_email_deps(
    conn: sqlite3.Connection, task_id: str, now_iso: str
) -> tuple[list[str], list[dict[str, Any]]]:
    rearmed_ids: list[str] = []
    snapshots: list[dict[str, Any]] = []
    email_dep_rows = conn.execute(
        "SELECT id, status, satisfied_at, satisfied_by, metadata FROM dependencies "
        "WHERE task_id = ? AND dep_type = 'email'",
        (task_id,),
    ).fetchall()
    for edr in email_dep_rows:
        edr_meta = _loads_json(edr["metadata"])
        if not edr_meta.get("rearm_on_complete"):
            continue
        snapshots.append(
            {
                "id": edr["id"],
                "status": edr["status"],
                "satisfied_at": edr["satisfied_at"],
                "satisfied_by": edr["satisfied_by"],
                "prev_rearmed_at": edr_meta.get("rearmed_at"),
            }
        )
        new_dep_meta = dict(edr_meta)
        new_dep_meta["rearmed_at"] = now_iso
        conn.execute(
            "UPDATE dependencies SET status = 'pending', satisfied_at = NULL, "
            "satisfied_by = '', metadata = ? WHERE id = ?",
            (_dumps_json(new_dep_meta), edr["id"]),
        )
        rearmed_ids.append(edr["id"])
    return rearmed_ids, snapshots


def _restore_email_dep_snapshots(
    conn: sqlite3.Connection, snapshots: Any
) -> None:
    if not isinstance(snapshots, list):
        return
    for snap in snapshots:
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


class LifecycleMixin(TasksMixin):
    """Task completion, recurring roll-in-place mechanics, and undo/reopen."""

    def _shift_date_or_iso(self, raw: str | None, delta_days: int, *, tz: ZoneInfo) -> str | None:
        if not raw or delta_days == 0:
            return raw
        text = str(raw).strip()
        if not text:
            return None
        if len(text) == 10 and re.match(r"^\d{4}-\d{2}-\d{2}$", text):
            return (date.fromisoformat(text) + timedelta(days=delta_days)).isoformat()
        dt = parse_reminder_iso(text, tz=tz) or parse_iso(text, tz=tz)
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
        already_rolled = False
        downstream_ids: list[str] = []
        was_actionable: dict[str, bool] = {}
        rolled_in_place = False
        rearmed_dep_ids: list[str] = []
        project_rolled_in_place = False
        project_roll_id: str | None = None
        project_completed = False

        with self._write_conn() as conn:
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
                already_rolled = True
            else:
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
                recurrence_ended = False
                next_due: str | None = None
                next_defer: str | None = None
                ends_on_raw: str | None = None
                is_recurring_roll = False

                if rec is not None and existing["status"] != "done":
                    task_tz = self._resolve_tz_in_conn(conn, existing["scope"])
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
                    else:
                        is_recurring_roll = True

                rearm_snaps: list[dict[str, Any]] = []
                if existing["status"] != "done":
                    rearmed_dep_ids, rearm_snaps = _rearm_email_deps(conn, task_id, now_iso)

                should_roll = is_recurring_roll or (
                    existing["status"] != "done" and bool(rearm_snaps)
                )

                if should_roll:
                    next_meta = dict(existing_meta)
                    next_meta["last_roll"] = _build_task_roll_snapshot(existing, existing_meta)
                    if rearm_snaps:
                        next_meta["last_roll"]["rearmed_email_deps"] = rearm_snaps
                    next_meta["last_completed_at"] = now_iso
                    next_meta.pop("reminded_at", None)
                    next_meta.pop("due_reminded_at", None)
                    _reset_checklist_unchecked(next_meta)

                    roll_details: dict[str, Any] = {"rolled_in_place": True}
                    if is_recurring_roll:
                        assert next_due is not None
                        assert rec is not None
                        task_tz = self._resolve_tz_in_conn(conn, existing["scope"])
                        next_meta["recurrence"] = rec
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
                                prev_rem_raw.endswith("Z")
                                or re.search(r"[+-]\d{2}:?\d{2}$", prev_rem_raw)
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
                                next_meta["remind_at"] = next_local_dt.astimezone(
                                    timezone.utc
                                ).strftime("%Y-%m-%dT%H:%M:%SZ")
                        conn.execute(
                            "UPDATE tasks SET status = 'todo', due_at = ?, defer_until = ?, metadata = ?, "
                            "completed_at = NULL, updated_at = ? WHERE id = ?",
                            (next_due, next_defer, _dumps_json(next_meta), now_iso, task_id),
                        )
                        roll_details.update(
                            {
                                "previous_due_at": existing["due_at"],
                                "next_due_at": next_due,
                                "next_defer_until": next_defer,
                            }
                        )
                    else:
                        conn.execute(
                            "UPDATE tasks SET status = 'todo', metadata = ?, "
                            "completed_at = NULL, updated_at = ? WHERE id = ?",
                            (_dumps_json(next_meta), now_iso, task_id),
                        )

                    self._satisfy_target_deps(conn, "task", task_id, now_iso)
                    if rearmed_dep_ids:
                        roll_details["rearmed_email_dependency_ids"] = rearmed_dep_ids
                    self._log(conn, "task", task_id, "completed", actor=actor, details=roll_details)
                    rolled_in_place = True
                else:
                    conn.execute(
                        "UPDATE tasks SET status = 'done', completed_at = ?, updated_at = ? WHERE id = ?",
                        (now_iso, now_iso, task_id),
                    )
                    self._satisfy_target_deps(conn, "task", task_id, now_iso)
                    details: dict[str, Any] | None = (
                        {"recurrence_ended": True, "ends_on": ends_on_raw}
                        if recurrence_ended
                        else None
                    )
                    self._log(conn, "task", task_id, "completed", actor=actor, details=details)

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

        if already_rolled:
            current_task = self.get_task(task_id, as_of=now)
            return {
                "task": current_task,
                "newly_unblocked": [],
                "next_occurrence": current_task,
                "rolled_in_place": False,
                "already_rolled": True,
            }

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

        rolled_child_ids: list[str] = []
        for crow in done_children:
            cid = str(crow["id"])
            c_tz = self._resolve_tz_in_conn(conn, crow["scope"])
            c_meta = _loads_json(crow["metadata"])
            c_old_rem = c_meta.get("remind_at")

            date_dep_snaps: list[dict[str, Any]] = []
            c_date_deps = conn.execute(
                "SELECT id, unlock_at, status, satisfied_at, satisfied_by "
                "FROM dependencies WHERE task_id = ? AND dep_type = 'date'",
                (cid,),
            ).fetchall()
            for dr in c_date_deps:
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
            _, email_dep_snaps = _rearm_email_deps(conn, cid, now_iso)

            next_c_meta = dict(c_meta)
            next_c_meta["last_roll"] = _build_task_roll_snapshot(
                crow,
                c_meta,
                project_roll_id=roll_id,
                status=crow["status"],
                completed_at=crow["completed_at"],
                date_deps=date_dep_snaps,
                rearmed_email_deps=email_dep_snaps,
            )
            next_c_meta["last_completed_at"] = now_iso
            next_c_meta.pop("reminded_at", None)
            next_c_meta.pop("due_reminded_at", None)
            _reset_checklist_unchecked(next_c_meta)
            if c_old_rem:
                next_c_meta["remind_at"] = self._shift_date_or_iso(c_old_rem, delta_days, tz=c_tz)

            new_c_due = self._shift_date_or_iso(crow["due_at"], delta_days, tz=c_tz)
            new_c_defer = self._shift_date_or_iso(crow["defer_until"], delta_days, tz=c_tz)
            conn.execute(
                "UPDATE tasks SET status = 'todo', due_at = ?, defer_until = ?, metadata = ?, "
                "completed_at = NULL, updated_at = ? WHERE id = ?",
                (new_c_due, new_c_defer, _dumps_json(next_c_meta), now_iso, cid),
            )
            rolled_child_ids.append(cid)

        # Re-arm intra-project task dependencies back to pending
        intra_dep_snaps: list[dict[str, Any]] = []
        if all_child_ids:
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
        self._satisfy_target_deps(conn, "project", project_id, now_iso)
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

        with self._write_conn() as conn:
            existing = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
            if not existing:
                raise KeyError(f"Task not found: {task_id}")

            existing_meta = _loads_json(existing["metadata"])
            last_roll = existing_meta.get("last_roll")
            proj_roll_id = last_roll.get("project_roll_id") if isinstance(last_roll, dict) else None
            if existing["status"] != "done" and proj_roll_id and existing["project_id"]:
                pid = str(existing["project_id"])
                prow = conn.execute("SELECT * FROM projects WHERE id = ?", (pid,)).fetchone()
                pmeta = _loads_json(prow["metadata"]) if prow else {}
                plast = pmeta.get("last_roll") if isinstance(pmeta.get("last_roll"), dict) else None
                if prow and plast and plast.get("roll_id") == proj_roll_id:
                    for cid in list(plast.get("child_ids") or []):
                        crow = conn.execute("SELECT * FROM tasks WHERE id = ?", (cid,)).fetchone()
                        if not crow:
                            continue
                        cmeta = _loads_json(crow["metadata"])
                        clast = cmeta.get("last_roll")
                        if not isinstance(clast, dict) or clast.get("project_roll_id") != proj_roll_id:
                            continue
                        c_restored = _restore_roll_meta(cmeta, clast)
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
                        _restore_email_dep_snapshots(conn, clast.get("rearmed_email_deps"))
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
                    p_restored = _restore_roll_meta(
                        pmeta, plast, keys=("due_at", "defer_until", "last_completed_at")
                    )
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
                restored_meta = _restore_roll_meta(existing_meta, last_roll)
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
                _restore_email_dep_snapshots(conn, last_roll.get("rearmed_email_deps"))
            else:
                conn.execute(
                    "UPDATE tasks SET status = 'todo', completed_at = NULL, updated_at = ? WHERE id = ?",
                    (now_iso, task_id),
                )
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

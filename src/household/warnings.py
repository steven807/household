"""System warning registry, task-based acknowledgement, and auto-resolution."""

from __future__ import annotations

from collections.abc import Sequence
import json
from typing import Any

from household.config import get_admin, get_members
from household.db import connect
from household.engine import HouseholdEngine
from household.types import CompleteTaskResult, TaskDict

SYSTEM_WARNING_META_KEY = "system_warning_key"
OPEN_TASK_STATUSES = ("todo", "in_progress", "on_hold")


def gmail_auth_warning_key(member: str | None) -> str:
    """Return the canonical warning key / activity_log entity_id for a member's Gmail OAuth state."""
    return f"gmail_auth:{member.lower()}" if member else "gmail_auth"


def latest_gmail_auth_row(engine: HouseholdEngine, member: str | None) -> tuple[str, str, str] | None:
    """Return (action, details_json, created_at) for the latest gmail_auth activity_log entry."""
    entity_id = gmail_auth_warning_key(member)
    with connect(engine.db_path) as conn:
        row = conn.execute(
            "SELECT action, details, created_at FROM activity_log "
            "WHERE entity_type = 'system' AND entity_id = ? "
            "ORDER BY id DESC LIMIT 1",
            (entity_id,),
        ).fetchone()
    if not row:
        return None
    return str(row["action"]), str(row["details"] or "{}"), str(row["created_at"] or "")


def find_linked_warning_tasks(
    engine: HouseholdEngine,
    warning_key: str,
    *,
    tasks: Sequence[TaskDict] | None = None,
) -> list[TaskDict]:
    """Return open tasks linked to `warning_key` via metadata.system_warning_key."""
    all_tasks: Sequence[TaskDict] = tasks if tasks is not None else engine.list_tasks()
    matches: list[TaskDict] = []
    for task in all_tasks:
        if task.get("status") not in OPEN_TASK_STATUSES:
            continue
        meta = task.get("metadata") or {}
        if str(meta.get(SYSTEM_WARNING_META_KEY) or "") == warning_key:
            matches.append(task)
    return matches


def list_active_warnings(engine: HouseholdEngine) -> list[dict[str, Any]]:
    """Return all currently active system warnings derived from local DB state."""
    all_tasks = engine.list_tasks()
    blocked_count = 0
    open_by_key: dict[str, TaskDict] = {}
    for task in all_tasks:
        if task.get("status") not in OPEN_TASK_STATUSES:
            continue
        blockers = task.get("blockers") or []
        if any(b.get("dep_type") == "email" and b.get("status") == "pending" for b in blockers):
            blocked_count += 1
        meta = task.get("metadata") or {}
        wkey = str(meta.get(SYSTEM_WARNING_META_KEY) or "").strip()
        if wkey and wkey not in open_by_key:
            open_by_key[wkey] = task

    warnings: list[dict[str, Any]] = []
    members = get_members()
    candidates: list[str | None] = list(members) if members else [None]
    seen_members: set[str] = set()
    for member in candidates:
        low = (member or "").lower()
        if low in seen_members:
            continue
        seen_members.add(low)
        last = latest_gmail_auth_row(engine, member)
        if not last or last[0] != "auth_alert_sent":
            continue
        try:
            details = json.loads(last[1])
        except Exception:
            details = {}
        key = gmail_auth_warning_key(member)
        display_member = member or "Household"
        scope = member or get_admin()
        command = f"hh gmail auth --member {member}" if member else "hh gmail auth"
        raw_error = str(details.get("error") or "Gmail OAuth token expired or revoked.")
        impact = (
            f"{blocked_count} email-blocked task{'s' if blocked_count == 1 else ''} can't auto-unblock until reconnected."
            if blocked_count > 0
            else "Email blocker checks and inbox scans can't run until reconnected."
        )
        linked = open_by_key.get(key)
        warnings.append(
            {
                "key": key,
                "kind": "gmail_auth",
                "severity": "warning",
                "member": display_member,
                "scope": scope,
                "title": f"Gmail disconnected ({display_member})",
                "message": impact,
                "detail": raw_error,
                "since": last[2],
                "blocked_count": blocked_count,
                "command": command,
                "acknowledged": linked is not None,
                "task_id": linked["id"] if linked else None,
                "task_title": linked["title"] if linked else None,
                "suggested_task": {
                    "title": f"Reconnect Gmail for {display_member}",
                    "scope": scope,
                    "priority": "high",
                    "tags": ["system"],
                    "notes": (
                        f"Gmail OAuth access for {display_member} expired or was revoked.\n\n"
                        f"Run on the Household host:\n{command}"
                    ),
                },
            }
        )

    return warnings


def track_warning_as_task(
    engine: HouseholdEngine,
    warning_key: str,
    *,
    actor: str = "system-warning",
) -> dict[str, Any]:
    """Acknowledge an active warning by linking it to a normal task (idempotent)."""
    active = {w["key"]: w for w in list_active_warnings(engine)}
    warning = active.get(warning_key)
    if warning is None:
        raise KeyError(f"No active warning found for key '{warning_key}'")

    existing = find_linked_warning_tasks(engine, warning_key)
    if existing:
        task = existing[0]
        warning = {
            **warning,
            "acknowledged": True,
            "task_id": task["id"],
            "task_title": task["title"],
        }
        return {"warning": warning, "task": task, "created": False}

    suggested = warning["suggested_task"]
    created_task = engine.create_task(
        suggested["title"],
        scope=suggested["scope"],
        priority=suggested["priority"],
        tags=suggested["tags"],
        metadata={
            SYSTEM_WARNING_META_KEY: warning_key,
            "notes": suggested["notes"],
        },
        actor=actor,
    )
    warning = {
        **warning,
        "acknowledged": True,
        "task_id": created_task["id"],
        "task_title": created_task["title"],
    }
    return {"warning": warning, "task": created_task, "created": True}


def resolve_warning_tasks(
    engine: HouseholdEngine,
    warning_key: str,
    *,
    reason: str,
    actor: str = "system-warning",
) -> list[CompleteTaskResult]:
    """Auto-complete all open tasks linked to `warning_key` once the condition clears."""
    linked = find_linked_warning_tasks(engine, warning_key)
    completed: list[CompleteTaskResult] = []
    for task in linked:
        meta = dict(task.get("metadata") or {})
        existing_notes = str(meta.get("notes") or "").strip()
        resolution_line = f"Auto-resolved: {reason}"
        if resolution_line not in existing_notes:
            meta["notes"] = f"{existing_notes}\n\n{resolution_line}".strip()
            engine.update_task(task["id"], metadata=meta, actor=actor)
        done = engine.complete_task(task["id"], actor=actor)
        completed.append(done)
    return completed

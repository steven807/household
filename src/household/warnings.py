"""System warning registry, task-based acknowledgement, and auto-resolution."""

from __future__ import annotations

import json
from collections.abc import Sequence
from datetime import datetime, timedelta, timezone
from typing import Any

from household.backup import list_backups
from household.config import get_admin, get_members
from household.db import connect
from household.engine import HouseholdEngine, parse_iso, utc_now
from household.types import CompleteTaskResult, TaskDict

SYSTEM_WARNING_META_KEY = "system_warning_key"
OPEN_TASK_STATUSES = ("todo", "in_progress", "on_hold")
BACKUP_STALE_HOURS = 48.0
MONITOR_STALE_HOURS = 6.0
MONITOR_HEARTBEAT_INTERVAL_SECONDS = 1800


def gmail_auth_warning_key(member: str | None) -> str:
    """Return the canonical warning key / activity_log entity_id for a member's Gmail OAuth state."""
    return f"gmail_auth:{member.lower()}" if member else "gmail_auth"


def inbox_scan_warning_key(member: str) -> str:
    """Return the canonical warning key for a member's non-OAuth inbox scan failures."""
    return f"inbox_scan_error:{member.lower()}"


def _format_utc(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _visible_to_member_and_admin(member: str | None) -> list[str]:
    admin = get_admin()
    out: list[str] = []
    seen: set[str] = set()
    for name in (member, admin):
        if not name:
            continue
        low = name.lower()
        if low not in seen:
            seen.add(low)
            out.append(name)
    return out


def latest_system_event(engine: HouseholdEngine, entity_id: str) -> tuple[str, str, str] | None:
    """Return (action, details_json, created_at) for the latest system activity_log row."""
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


def record_system_event(
    engine: HouseholdEngine,
    entity_id: str,
    action: str,
    *,
    actor: str,
    details: dict[str, Any] | None = None,
    now_iso: str | None = None,
) -> None:
    """Append a system status event to activity_log."""
    ts = now_iso or _format_utc(utc_now())
    with connect(engine.db_path) as conn:
        conn.execute(
            "INSERT INTO activity_log (entity_type, entity_id, action, actor, details, created_at) "
            "VALUES ('system', ?, ?, ?, ?, ?)",
            (entity_id, action, actor, json.dumps(details or {}, sort_keys=True), ts),
        )


def latest_gmail_auth_row(engine: HouseholdEngine, member: str | None) -> tuple[str, str, str] | None:
    """Return (action, details_json, created_at) for the latest gmail_auth activity_log entry."""
    return latest_system_event(engine, gmail_auth_warning_key(member))


def record_monitor_heartbeat(
    engine: HouseholdEngine,
    *,
    source: str,
    now: datetime | None = None,
) -> None:
    """Record a throttled monitor heartbeat and auto-resolve any stale-monitor warning."""
    ts_dt = now or utc_now()
    last = latest_system_event(engine, "monitor_heartbeat")
    if last is not None:
        last_dt = parse_iso(last[2])
        if last_dt is not None and (ts_dt - last_dt).total_seconds() < MONITOR_HEARTBEAT_INTERVAL_SECONDS:
            return
    record_system_event(
        engine,
        "monitor_heartbeat",
        "ok",
        actor=source,
        details={"source": source},
        now_iso=_format_utc(ts_dt),
    )
    resolve_warning_tasks(
        engine,
        "monitor_stale",
        reason="Background monitor resumed",
        actor=source,
    )


def record_inbox_scan_status(
    engine: HouseholdEngine,
    member: str,
    *,
    ok: bool,
    error: str | None = None,
    now_iso: str | None = None,
) -> None:
    """Record non-OAuth inbox scan failure/recovery and auto-resolve linked warning tasks."""
    key = inbox_scan_warning_key(member)
    last = latest_system_event(engine, key)
    last_action = last[0] if last else None
    if ok:
        if last_action != "error":
            return
        record_system_event(
            engine,
            key,
            "recovered",
            actor="inbox-scan",
            details={"member": member},
            now_iso=now_iso,
        )
        resolve_warning_tasks(
            engine,
            key,
            reason="Inbox scan succeeded",
            actor="inbox-scan",
        )
        return
    record_system_event(
        engine,
        key,
        "error",
        actor="inbox-scan",
        details={"member": member, "error": error or "Inbox scan failed"},
        now_iso=now_iso,
    )


def record_agent_status(
    engine: HouseholdEngine,
    *,
    ok: bool,
    error: str | None = None,
    sender: str | None = None,
    now_iso: str | None = None,
) -> None:
    """Record AI Agent (OpenClaw) failure/recovery and auto-resolve linked warning tasks."""
    key = "agent_error"
    last = latest_system_event(engine, key)
    last_action = last[0] if last else None
    if ok:
        if last_action != "error":
            return
        record_system_event(
            engine,
            key,
            "recovered",
            actor="agent-web",
            details={"sender": sender or ""},
            now_iso=now_iso,
        )
        resolve_warning_tasks(
            engine,
            key,
            reason="AI Agent responded normally",
            actor="agent-web",
        )
        return
    record_system_event(
        engine,
        key,
        "error",
        actor="agent-web",
        details={"error": error or "AI Agent request failed", "sender": sender or ""},
        now_iso=now_iso,
    )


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


def _build_warning(
    *,
    key: str,
    kind: str,
    title: str,
    message: str,
    detail: str,
    since: str,
    scope: str,
    visible_to: list[str],
    member: str,
    command: str,
    suggested_title: str,
    suggested_notes: str,
    blocked_count: int,
    open_by_key: dict[str, TaskDict],
) -> dict[str, Any]:
    linked = open_by_key.get(key)
    return {
        "key": key,
        "kind": kind,
        "severity": "warning",
        "member": member,
        "scope": scope,
        "visible_to": visible_to,
        "title": title,
        "message": message,
        "detail": detail,
        "since": since,
        "blocked_count": blocked_count,
        "command": command,
        "acknowledged": linked is not None,
        "task_id": linked["id"] if linked else None,
        "task_title": linked["title"] if linked else None,
        "suggested_task": {
            "title": suggested_title,
            "scope": scope,
            "priority": "high",
            "tags": ["system"],
            "notes": suggested_notes,
        },
    }


def list_active_warnings(
    engine: HouseholdEngine,
    *,
    member: str | None = None,
    as_of: datetime | None = None,
) -> list[dict[str, Any]]:
    """Return currently active system warnings derived from local DB & filesystem state."""
    now = as_of or utc_now()
    admin = get_admin()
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

    # 1. Per-member Gmail OAuth disconnection
    for m in candidates:
        low = (m or "").lower()
        if low in seen_members:
            continue
        seen_members.add(low)
        last = latest_gmail_auth_row(engine, m)
        if last and last[0] == "auth_alert_sent":
            try:
                details = json.loads(last[1])
            except Exception:
                details = {}
            display_member = m or "Household"
            scope = m or admin
            command = f"hh gmail auth --member {m}" if m else "hh gmail auth"
            raw_error = str(details.get("error") or "Gmail OAuth token expired or revoked.")
            impact = (
                f"{blocked_count} email-blocked task{'s' if blocked_count == 1 else ''} can't auto-unblock until reconnected."
                if blocked_count > 0
                else "Email blocker checks and inbox scans can't run until reconnected."
            )
            warnings.append(
                _build_warning(
                    key=gmail_auth_warning_key(m),
                    kind="gmail_auth",
                    title=f"Gmail disconnected ({display_member})",
                    message=impact,
                    detail=raw_error,
                    since=last[2],
                    scope=scope,
                    visible_to=_visible_to_member_and_admin(m),
                    member=display_member,
                    command=command,
                    suggested_title=f"Reconnect Gmail for {display_member}",
                    suggested_notes=(
                        f"Gmail OAuth access for {display_member} expired or was revoked.\n\n"
                        f"Run on the Household host:\n{command}"
                    ),
                    blocked_count=blocked_count,
                    open_by_key=open_by_key,
                )
            )

        # 2. Per-member non-OAuth inbox scan failures
        if m:
            scan_key = inbox_scan_warning_key(m)
            last_scan = latest_system_event(engine, scan_key)
            if last_scan and last_scan[0] == "error":
                try:
                    sdetails = json.loads(last_scan[1])
                except Exception:
                    sdetails = {}
                err_msg = str(sdetails.get("error") or "Inbox scan failed.")
                command = f"hh monitor inbox --member {m} --dry-run"
                warnings.append(
                    _build_warning(
                        key=scan_key,
                        kind="inbox_scan_error",
                        title=f"Inbox scan failing ({m})",
                        message="Daily inbox scan hit an error. Check OpenClaw / Gemini API status.",
                        detail=err_msg,
                        since=last_scan[2],
                        scope=admin,
                        visible_to=_visible_to_member_and_admin(m),
                        member=m,
                        command=command,
                        suggested_title=f"Fix inbox scan for {m}",
                        suggested_notes=(
                            f"Latest error: {err_msg}\n\n"
                            f"Test on the Household host:\n{command}"
                        ),
                        blocked_count=0,
                        open_by_key=open_by_key,
                    )
                )

    # 3. Stale SQLite backups (admin only; only alerts once backups have ever existed)
    backups = list_backups(db_path=engine.db_path)
    if backups:
        newest_backup = max(backups, key=lambda b: str(b.get("modified_at") or ""))
        newest_ts = str(newest_backup.get("modified_at") or "")
        newest_dt = parse_iso(newest_ts)
        if newest_dt is not None and (now - newest_dt) > timedelta(hours=BACKUP_STALE_HOURS):
            age_hours = int((now - newest_dt).total_seconds() // 3600)
            command = "hh backup run --keep 14"
            warnings.append(
                _build_warning(
                    key="backup_stale",
                    kind="backup_stale",
                    title="SQLite backups stale",
                    message=f"Latest backup is {age_hours}h old (expected daily).",
                    detail=f"Last backup: {newest_backup.get('name', '')} ({newest_ts})",
                    since=newest_ts,
                    scope=admin,
                    visible_to=[admin],
                    member=admin,
                    command=command,
                    suggested_title="Check Household SQLite backups",
                    suggested_notes=(
                        f"Latest verified backup is {age_hours}h old ({newest_backup.get('name', '')}).\n\n"
                        f"Run manually on the Household host:\n{command}"
                    ),
                    blocked_count=0,
                    open_by_key=open_by_key,
                )
            )

    # 4. Stalled background monitor / crons (admin only; only alerts once a heartbeat has ever existed)
    hb = latest_system_event(engine, "monitor_heartbeat")
    if hb is not None:
        hb_dt = parse_iso(hb[2])
        if hb_dt is not None and (now - hb_dt) > timedelta(hours=MONITOR_STALE_HOURS):
            age_hours = int((now - hb_dt).total_seconds() // 3600)
            command = "openclaw cron list --all"
            warnings.append(
                _build_warning(
                    key="monitor_stale",
                    kind="monitor_stale",
                    title="Background monitor stalled",
                    message=f"No reminder/email monitor run in {age_hours}h.",
                    detail=f"Last heartbeat: {hb[2]}",
                    since=hb[2],
                    scope=admin,
                    visible_to=[admin],
                    member=admin,
                    command=command,
                    suggested_title="Check Household background monitors",
                    suggested_notes=(
                        f"Last monitor heartbeat was {age_hours}h ago ({hb[2]}).\n\n"
                        f"Check crons on the Household host:\n{command}"
                    ),
                    blocked_count=0,
                    open_by_key=open_by_key,
                )
            )

    # 5. AI Agent (OpenClaw) failures (admin only, even if another household member triggered it)
    agent_ev = latest_system_event(engine, "agent_error")
    if agent_ev is not None and agent_ev[0] == "error":
        try:
            adetails = json.loads(agent_ev[1])
        except Exception:
            adetails = {}
        err_msg = str(adetails.get("error") or "AI Agent request failed.")
        sender = str(adetails.get("sender") or "").strip()
        who_note = f" (triggered by {sender})" if sender else ""
        command = "openclaw gateway restart"
        warnings.append(
            _build_warning(
                key="agent_error",
                kind="agent_error",
                title="AI Agent failing",
                message=f"Last Agent chat request failed{who_note}.",
                detail=err_msg,
                since=agent_ev[2],
                scope=admin,
                visible_to=[admin],
                member=admin,
                command=command,
                suggested_title="Fix Household AI Agent",
                suggested_notes=(
                    f"Latest AI Agent error{who_note}: {err_msg}\n\n"
                    f"Try restarting on the Household host:\n{command}"
                ),
                blocked_count=0,
                open_by_key=open_by_key,
            )
        )

    if member:
        low_viewer = member.lower()
        warnings = [w for w in warnings if low_viewer in {v.lower() for v in w["visible_to"]}]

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

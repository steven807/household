"""Pure stateless helpers for HouseholdEngine: timezones, dates, tags, checklists, recurrence, and priority."""

from __future__ import annotations

import calendar
import json
import re
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from household.config import SHARED_SCOPE, resolve_member
from household.types import ChecklistItem, RecurrenceDict


def validate_timezone(tz_name: str) -> ZoneInfo:
    """Validate and return a ZoneInfo for an IANA timezone name (e.g. 'America/Los_Angeles')."""
    name = (tz_name or "").strip()
    if not name:
        raise ValueError("Timezone name cannot be empty")
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, KeyError, ValueError) as exc:
        raise ValueError(f"Invalid IANA timezone: {tz_name!r}") from exc


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def utc_now_iso() -> str:
    return utc_now().strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(
    value: str | None,
    *,
    tz: ZoneInfo | None = None,
    end_of_day: bool = False,
) -> datetime | None:
    """Parse an ISO-8601 date or datetime string into an aware UTC datetime.

    - Date-only strings (`YYYY-MM-DD`) are treated as floating calendar dates in `tz`
      (start of day 00:00:00 by default, or 23:59:59 when `end_of_day=True`).
    - Naive datetimes (`YYYY-MM-DDTHH:MM`) are interpreted in `tz` (or UTC if None).
    - Offset-aware datetimes (`...Z` or `...+HH:MM`) are fixed instants converted to UTC.
    """
    if not value:
        return None
    raw = value.strip()
    if not raw:
        return None
    target_tz = tz or timezone.utc
    if len(raw) == 10 and re.match(r"^\d{4}-\d{2}-\d{2}$", raw):
        suffix = "T23:59:59" if end_of_day else "T00:00:00"
        return datetime.fromisoformat(f"{raw}{suffix}").replace(tzinfo=target_tz).astimezone(timezone.utc)
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"
    dt = datetime.fromisoformat(raw)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=target_tz)
    return dt.astimezone(timezone.utc)


def parse_reminder_iso(value: str | None, *, tz: ZoneInfo | None = None) -> datetime | None:
    """Parse a reminder ISO datetime into aware UTC (naive datetimes use `tz` or host local timezone)."""
    if not value:
        return None
    raw = value.strip()
    if not raw:
        return None
    local_tz = tz or datetime.now().astimezone().tzinfo or timezone.utc
    if len(raw) == 10 and re.match(r"^\d{4}-\d{2}-\d{2}$", raw):
        dt = datetime.fromisoformat(f"{raw}T09:00:00").replace(tzinfo=local_tz)
        return dt.astimezone(timezone.utc)
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"
    dt = datetime.fromisoformat(raw)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=local_tz)
    return dt.astimezone(timezone.utc)


def normalize_remind_at(value: str | None, *, tz: ZoneInfo | None = None) -> str | None:
    """Validate and normalize a reminder timestamp.

    - Offset-aware timestamps (`...Z` / `...+HH:MM`) are normalized to UTC (`...Z`).
    - Naive wall-clock datetimes (`YYYY-MM-DDTHH:MM`) are preserved as floating local wall-clock strings
      so they stay aligned to local time across DST and travel.
    """
    if value is None:
        return None
    raw = str(value).strip()
    if not raw:
        return None
    if len(raw) == 10 and re.match(r"^\d{4}-\d{2}-\d{2}$", raw):
        return f"{raw}T09:00"
    if raw.endswith("Z") or re.search(r"[+-]\d{2}:?\d{2}$", raw):
        dt = parse_reminder_iso(raw, tz=tz)
        return dt.strftime("%Y-%m-%dT%H:%M:%SZ") if dt else None
    dt = datetime.fromisoformat(raw)
    return dt.strftime("%Y-%m-%dT%H:%M")


def normalize_tag(raw: Any) -> str:
    """Normalize a single tag into a lowercase slug without leading '#'."""
    text = str(raw or "").strip().lstrip("#").lower()
    text = re.sub(r"\s+", "-", text)
    text = re.sub(r"[^a-z0-9_-]", "", text)
    return text.strip("-_")


def normalize_tags(items: list[Any] | str | None) -> list[str]:
    """Normalize a list (or comma/space-separated string) of tags into unique slugs."""
    if not items:
        return []
    raw_list = re.split(r"[,\s]+", items) if isinstance(items, str) else list(items)
    out: list[str] = []
    seen: set[str] = set()
    for item in raw_list:
        slug = normalize_tag(item)
        if slug and slug not in seen:
            seen.add(slug)
            out.append(slug)
    return out


def normalize_checklist(items: list[Any] | None) -> list[ChecklistItem]:
    """Normalize a checklist of strings or {id?, text, done} dicts into [{id, text, done}]."""
    if not items:
        return []
    out: list[ChecklistItem] = []
    seen_ids: set[str] = set()
    for item in items:
        if isinstance(item, str):
            text = item.strip()
            if text:
                cid = uuid.uuid4().hex[:8]
                seen_ids.add(cid)
                out.append({"id": cid, "text": text, "done": False})
        elif isinstance(item, dict):
            text = str(item.get("text", "")).strip()
            if text:
                raw_id = str(item.get("id") or "").strip()
                cid = raw_id if raw_id and raw_id not in seen_ids else uuid.uuid4().hex[:8]
                seen_ids.add(cid)
                out.append({"id": cid, "text": text, "done": bool(item.get("done", False))})
    return out


def slugify(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return slug[:48] or "project"


def _loads_json(raw: str | None) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {"value": parsed}
    except json.JSONDecodeError:
        return {}


def _dumps_json(data: dict[str, Any] | None) -> str:
    return json.dumps(data or {}, sort_keys=True)


PRIORITY_RANK: dict[str, int] = {"low": 1, "medium": 2, "high": 3}
RECURRENCE_FREQUENCIES: tuple[str, ...] = ("daily", "weekly", "monthly", "yearly")
RECURRENCE_MODES: tuple[str, ...] = ("schedule", "after_completion")


def normalize_recurrence(value: dict[str, Any] | RecurrenceDict | None) -> RecurrenceDict | None:
    """Validate and normalize a recurrence rule dict, or return None if disabled."""
    if not value:
        return None
    if not isinstance(value, dict):
        raise ValueError("recurrence must be a dict or None")
    freq = str(value.get("frequency", "")).strip().lower()
    if not freq or freq == "none":
        return None
    if freq not in RECURRENCE_FREQUENCIES:
        raise ValueError(
            f"Invalid recurrence frequency '{freq}'. Expected one of {RECURRENCE_FREQUENCIES}."
        )
    try:
        interval = int(value.get("interval", 1))
    except (TypeError, ValueError) as exc:
        raise ValueError("recurrence.interval must be an integer >= 1") from exc
    if interval < 1:
        raise ValueError("recurrence.interval must be >= 1")

    mode = str(value.get("mode", "schedule")).strip().lower()
    if mode not in RECURRENCE_MODES:
        raise ValueError(
            f"Invalid recurrence mode '{mode}'. Expected 'schedule' or 'after_completion'."
        )
    try:
        lead_days = int(value.get("lead_days", 0))
    except (TypeError, ValueError) as exc:
        raise ValueError("recurrence.lead_days must be an integer >= 0") from exc
    if lead_days < 0:
        raise ValueError("recurrence.lead_days must be >= 0")

    result: RecurrenceDict = {
        "frequency": freq,
        "interval": interval,
        "mode": mode,
        "lead_days": lead_days,
    }
    raw_ends_on = value.get("ends_on")
    if raw_ends_on is not None and str(raw_ends_on).strip():
        ends_str = str(raw_ends_on).strip()
        try:
            ends_date = date.fromisoformat(ends_str[:10])
        except ValueError as exc:
            raise ValueError("recurrence.ends_on must be an ISO date (YYYY-MM-DD)") from exc
        result["ends_on"] = ends_date.isoformat()

    return result


def _add_recurrence_interval(anchor: date, frequency: str, interval: int) -> date:
    if frequency == "daily":
        return anchor + timedelta(days=interval)
    if frequency == "weekly":
        return anchor + timedelta(weeks=interval)
    if frequency == "monthly":
        total_months = (anchor.year * 12 + (anchor.month - 1)) + interval
        year = total_months // 12
        month = (total_months % 12) + 1
        max_day = calendar.monthrange(year, month)[1]
        return date(year, month, min(anchor.day, max_day))
    if frequency == "yearly":
        year = anchor.year + interval
        max_day = calendar.monthrange(year, anchor.month)[1]
        return date(year, anchor.month, min(anchor.day, max_day))
    raise ValueError(f"Unsupported frequency: {frequency}")


def compute_next_occurrence_dates(
    recurrence: RecurrenceDict,
    *,
    completed_on: date,
    previous_due_at: str | None = None,
) -> tuple[str, str | None]:
    """Compute (next_due_at_iso, next_defer_until_iso) for a repeating task."""
    freq = recurrence["frequency"]
    interval = recurrence["interval"]
    mode = recurrence["mode"]
    lead_days = recurrence["lead_days"]

    if mode == "after_completion":
        next_due = _add_recurrence_interval(completed_on, freq, interval)
    else:
        prev_dt = parse_iso(previous_due_at)
        anchor = prev_dt.date() if prev_dt is not None else completed_on
        next_due = _add_recurrence_interval(anchor, freq, interval)
        while next_due <= completed_on:
            next_due = _add_recurrence_interval(next_due, freq, interval)

    defer_date = next_due - timedelta(days=lead_days)
    defer_iso = defer_date.isoformat() if defer_date > completed_on else None
    return next_due.isoformat(), defer_iso


def normalize_priority(value: str | int | None, *, allow_inherit: bool = False) -> str:
    """Normalize priority to 'high', 'medium', 'low', or (for tasks) 'inherit'."""
    if value is None:
        return "inherit" if allow_inherit else "medium"
    if isinstance(value, int):
        if value == 0:
            return "inherit" if allow_inherit else "medium"
        if value >= 2:
            return "high"
        if value < 0:
            return "low"
        return "medium"
    raw = str(value).strip().lower()
    if not raw or raw in ("inherit", "default", "0"):
        return "inherit" if allow_inherit else "medium"
    if raw in ("high", "h", "urgent", "2", "3"):
        return "high"
    if raw in ("low", "l", "-1"):
        return "low"
    if raw in ("medium", "med", "m", "normal", "1"):
        return "medium"
    raise ValueError(f"Invalid priority '{value}'. Expected 'high', 'medium', or 'low'.")


def default_scope_for_actor(actor: str | None) -> str:
    """Resolve the default scope for a given actor/sender (member name, or 'Shared' if unspecified)."""
    return resolve_member(actor) or SHARED_SCOPE



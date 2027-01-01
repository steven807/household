"""Timezone and morning-briefing digest settings for HouseholdEngine."""

from __future__ import annotations

import json
import os
import re
import sqlite3
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from household.config import get_members
from household.engine.base import EngineBase
from household.engine_helpers import utc_now_iso, validate_timezone

_HHMM_RE = re.compile(r"(?:[01]\d|2[0-3]):[0-5]\d")


class SettingsMixin(EngineBase):
    """Household default and per-member timezone and digest preferences."""

    def _upsert_setting(
        self, conn: sqlite3.Connection, key: str, value: str, now_iso: str
    ) -> None:
        conn.execute(
            "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            (key, value, now_iso),
        )

    def _resolve_tz_in_conn(
        self, conn: sqlite3.Connection, scope: str | None = None
    ) -> ZoneInfo:
        candidates: list[str] = []
        if scope and scope.strip().lower() != "shared":
            row = conn.execute(
                "SELECT value FROM settings WHERE key = ?",
                (f"timezone.scope.{scope.strip().lower()}",),
            ).fetchone()
            if row and row["value"]:
                candidates.append(str(row["value"]))
        row_def = conn.execute(
            "SELECT value FROM settings WHERE key = 'timezone.default'"
        ).fetchone()
        if row_def and row_def["value"]:
            candidates.append(str(row_def["value"]))
        env_tz = os.environ.get("HOUSEHOLD_TIMEZONE", "").strip()
        if env_tz:
            candidates.append(env_tz)
        for name in candidates:
            try:
                return ZoneInfo(name)
            except (ZoneInfoNotFoundError, KeyError, ValueError):
                continue
        return ZoneInfo("UTC")

    def get_timezone(self, scope: str | None = None) -> str:
        """Return the resolved IANA timezone name for a scope (or household default)."""
        with self._conn() as conn:
            return self._resolve_tz_in_conn(conn, scope).key

    def get_all_timezones(self) -> dict[str, Any]:
        """Return the household default timezone and any per-scope overrides."""
        with self._conn() as conn:
            default_tz = self._resolve_tz_in_conn(conn, None).key
            rows = conn.execute(
                "SELECT key, value FROM settings WHERE key LIKE 'timezone.scope.%'"
            ).fetchall()
            scopes = {
                r["key"].removeprefix("timezone.scope."): r["value"]
                for r in rows
            }
        return {"default": default_tz, "scopes": scopes}

    def set_timezone(
        self,
        tz_name: str,
        *,
        scope: str | None = None,
        set_default_if_unset: bool = False,
        actor: str = "Shared",
    ) -> dict[str, Any]:
        """Persist a validated IANA timezone for a member scope or as household default."""
        zi = validate_timezone(tz_name)
        now_iso = utc_now_iso()
        key = (
            f"timezone.scope.{scope.strip().lower()}"
            if scope and scope.strip().lower() != "shared"
            else "timezone.default"
        )
        with self._write_conn() as conn:
            self._upsert_setting(conn, key, zi.key, now_iso)
            if set_default_if_unset and key != "timezone.default":
                conn.execute(
                    "INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES ('timezone.default', ?, ?)",
                    (zi.key, now_iso),
                )
            self._log(
                conn,
                "setting",
                key,
                "updated",
                actor=actor,
                details={"timezone": zi.key, "scope": scope},
            )
        return self.get_all_timezones()

    def get_digest_settings(self, scope: str) -> dict[str, Any]:
        """Return per-member morning briefing settings (enabled, time HH:MM, last_sent_date)."""
        clean_scope = scope.strip()
        if not clean_scope or clean_scope.lower() == "shared":
            raise ValueError("Digest settings require a configured member scope.")
        key = f"digest.scope.{clean_scope.lower()}"
        sent_key = f"digest.last_sent.{clean_scope.lower()}"
        enabled = False
        send_time = "08:00"
        last_sent_date: str | None = None
        with self._conn() as conn:
            tz_name = self._resolve_tz_in_conn(conn, clean_scope).key
            row = conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
            if row and row["value"]:
                try:
                    data = json.loads(row["value"])
                    if isinstance(data, dict):
                        enabled = bool(data.get("enabled", False))
                        if isinstance(data.get("time"), str) and _HHMM_RE.fullmatch(
                            data["time"].strip()
                        ):
                            send_time = data["time"].strip()
                except Exception:
                    pass
            row_sent = conn.execute(
                "SELECT value FROM settings WHERE key = ?", (sent_key,)
            ).fetchone()
            if row_sent and row_sent["value"]:
                last_sent_date = str(row_sent["value"])
        return {
            "scope": clean_scope,
            "enabled": enabled,
            "time": send_time,
            "last_sent_date": last_sent_date,
            "timezone": tz_name,
        }

    def get_all_digest_settings(self) -> dict[str, dict[str, Any]]:
        """Return morning briefing settings for all configured household members."""
        return {m: self.get_digest_settings(m) for m in get_members()}

    def set_digest_settings(
        self,
        scope: str,
        *,
        enabled: bool | None = None,
        time: str | None = None,
        actor: str = "Shared",
    ) -> dict[str, Any]:
        """Update per-member morning briefing enabled flag and/or HH:MM local time."""
        current = self.get_digest_settings(scope)
        next_enabled = current["enabled"] if enabled is None else bool(enabled)
        next_time = current["time"]
        if time is not None:
            candidate = str(time).strip()
            if not _HHMM_RE.fullmatch(candidate):
                raise ValueError(
                    f"Invalid digest time '{time}'; expected 24-hour HH:MM (e.g. '08:00')."
                )
            next_time = candidate
        key = f"digest.scope.{current['scope'].lower()}"
        now_iso = utc_now_iso()
        with self._write_conn() as conn:
            self._upsert_setting(
                conn,
                key,
                json.dumps({"enabled": next_enabled, "time": next_time}),
                now_iso,
            )
            self._log(
                conn,
                "setting",
                key,
                "updated",
                actor=actor,
                details={"scope": current["scope"], "enabled": next_enabled, "time": next_time},
            )
        return self.get_digest_settings(current["scope"])

    def mark_digest_sent(self, scope: str, local_date: str) -> None:
        """Record the member's local YYYY-MM-DD date on which a morning briefing was sent."""
        key = f"digest.last_sent.{scope.strip().lower()}"
        with self._write_conn() as conn:
            self._upsert_setting(conn, key, local_date, utc_now_iso())

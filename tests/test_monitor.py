"""Unit tests for strictly read-only Gmail query policy and automated blocker monitor."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest
from google.auth.exceptions import RefreshError

from household.engine import HouseholdEngine
from household.gmail_client import (
    GmailAuthError,
    GmailPolicy,
    READONLY_SCOPES,
    ReadOnlyGmailClient,
    build_effective_query,
)
from household.monitor import (
    build_morning_briefing,
    check_email_blockers,
    check_morning_briefings,
    check_task_reminders,
)


class _FakeGmail:
    def __init__(self, responses: dict[str, list[dict[str, Any]]]) -> None:
        self.responses = responses
        self.seen_queries: list[str] = []
        self.seen_apply_excludes: list[bool] = []

    def search_messages(
        self,
        query: str,
        *,
        max_results: int = 10,
        include_body: bool = False,
        apply_excludes: bool = True,
    ) -> list[dict[str, Any]]:
        self.seen_queries.append(query)
        self.seen_apply_excludes.append(apply_excludes)
        for key, msgs in self.responses.items():
            if key in query:
                return msgs[:max_results]
        return []


class _FakeNotifier:
    def __init__(self) -> None:
        self.sent: list[dict[str, Any]] = []

    def send_push(
        self,
        title: str,
        body: str,
        *,
        scope: str = "Shared",
        url: str = "/",
    ) -> dict[str, Any]:
        self.sent.append({"title": title, "body": body, "scope": scope, "url": url})
        return {"sent": 1, "matched_devices": 1, "removed_expired": 0, "errors": []}


def test_readonly_scope_and_query_policy() -> None:
    assert READONLY_SCOPES == ["https://www.googleapis.com/auth/gmail.readonly"]

    policy = GmailPolicy(base_query="in:inbox", exclude_queries=["category:promotions"])
    assert (
        build_effective_query("from:attorney@firm.com", policy)
        == "in:inbox (from:attorney@firm.com) -(category:promotions)"
    )
    # Explicit label: query skips duplicating in:inbox
    assert (
        build_effective_query("label:legal-trust", policy)
        == "(label:legal-trust) -(category:promotions)"
    )
    # Explicit email blockers can opt out of policy exclude_queries
    assert (
        build_effective_query(
            "from:boardgamearena.com",
            GmailPolicy(base_query="in:inbox", exclude_queries=["from:boardgamearena.com"]),
            apply_excludes=False,
        )
        == "in:inbox (from:boardgamearena.com)"
    )


def test_email_blocker_monitor_clears_and_notifies(tmp_path: Path) -> None:
    engine = HouseholdEngine(db_path=tmp_path / "monitor_test.db")
    task = engine.create_task("Review updated trust draft", scope="Shared")
    dep = engine.add_dependency(
        task["id"],
        "email",
        description="Waiting for attorney draft email",
        source_query="from:attorney@firm.com trust",
    )
    fetched = engine.get_task(task["id"])
    assert fetched is not None and not fetched["is_actionable"]

    fake_gmail = _FakeGmail(
        {
            "from:attorney@firm.com": [
                {
                    "id": "msg-abc-123",
                    "thread_id": "thr-1",
                    "from": "Attorney <attorney@firm.com>",
                    "subject": "Updated Trust Draft Attached",
                    "date": "Sat, 5 Dec 2026 11:00:00 -0800",
                    "snippet": "Please review...",
                }
            ]
        }
    )
    fake_notifier = _FakeNotifier()

    # Dry run should detect the match without modifying DB or sending alerts
    dry = check_email_blockers(engine, fake_gmail, notifier=fake_notifier, dry_run=True)  # type: ignore[arg-type]
    assert dry["cleared_count"] == 1
    assert dry["dry_run"] is True
    assert fake_notifier.sent == []
    fetched = engine.get_task(task["id"])
    assert fetched is not None and not fetched["is_actionable"]

    # Live run should clear blocker, unblock task, and push notification
    live = check_email_blockers(engine, fake_gmail, notifier=fake_notifier, dry_run=False)  # type: ignore[arg-type]
    assert live["cleared_count"] == 1
    assert live["notifications_sent"] == 1
    assert [t["id"] for t in live["unblocked_tasks"]] == [task["id"]]
    fetched_live = engine.get_task(task["id"])
    assert fetched_live is not None and fetched_live["is_actionable"] is True
    assert fake_notifier.sent[0]["scope"] == "Shared"
    assert "Updated Trust Draft Attached" in fake_notifier.sent[0]["body"]

    # Second run finds no remaining pending email blockers
    again = check_email_blockers(engine, fake_gmail, notifier=fake_notifier, dry_run=False)  # type: ignore[arg-type]
    assert again["pending_email_blockers"] == 0
    assert again["cleared_count"] == 0
    assert dep["id"] == live["cleared"][0]["dependency_id"]


def test_task_reminders_explicit_and_due_soon(tmp_path: Path) -> None:
    engine = HouseholdEngine(db_path=tmp_path / "reminders_test.db")
    notifier = _FakeNotifier()

    t_rem = engine.create_task(
        "Call dentist",
        scope="Bob",
        remind_at="2026-12-06T17:00:00Z",
    )
    t_due = engine.create_task(
        "Submit FSA receipt",
        scope="Alice",
        due_at="2026-12-07T12:00:00Z",
    )

    # Before either is due -> nothing fires
    t0 = datetime(2026, 12, 6, 10, 0, tzinfo=timezone.utc)
    r0 = check_task_reminders(engine, notifier=notifier, as_of=t0)  # type: ignore[arg-type]
    assert r0["triggered_count"] == 0
    assert notifier.sent == []

    # At 17:05Z -> t_rem fires (Bob) AND t_due enters 24h window (Alice)
    t1 = datetime(2026, 12, 6, 17, 5, tzinfo=timezone.utc)
    r1 = check_task_reminders(engine, notifier=notifier, as_of=t1)  # type: ignore[arg-type]
    assert r1["triggered_count"] == 2
    assert r1["notifications_sent"] == 2
    by_id = {x["task_id"]: x for x in r1["triggered"]}
    assert by_id[t_rem["id"]]["kind"] == "remind_at"
    assert by_id[t_due["id"]]["kind"] == "due_soon"
    assert {m["scope"] for m in notifier.sent} == {"Bob", "Alice"}

    # Second run at 17:10Z -> neither fires again
    r2 = check_task_reminders(engine, notifier=notifier, as_of=datetime(2026, 12, 6, 17, 10, tzinfo=timezone.utc))  # type: ignore[arg-type]
    assert r2["triggered_count"] == 0

    # Snooze/reschedule t_rem -> resets reminded_at and fires at new time
    engine.update_task(t_rem["id"], remind_at="2026-12-06T19:00:00Z")
    r3 = check_task_reminders(engine, notifier=notifier, as_of=datetime(2026, 12, 6, 19, 1, tzinfo=timezone.utc))  # type: ignore[arg-type]
    assert r3["triggered_count"] == 1
    assert r3["triggered"][0]["task_id"] == t_rem["id"]

    # Blocked task must NOT fire reminders (neither remind_at nor due_soon)
    t_blocked = engine.create_task(
        "Blocked task with reminder",
        scope="Alice",
        due_at="2026-12-06T20:00:00Z",
        remind_at="2026-12-06T18:00:00Z",
    )
    engine.add_dependency(t_blocked["id"], "task", target_task_id=t_rem["id"])
    r4 = check_task_reminders(engine, notifier=notifier, as_of=datetime(2026, 12, 6, 19, 30, tzinfo=timezone.utc))  # type: ignore[arg-type]
    assert r4["triggered_count"] == 0


class _AuthFailingGmail:
    def __init__(self, *, fail: bool = True) -> None:
        self.fail = fail

    def verify_auth(self) -> None:
        if self.fail:
            raise GmailAuthError("Gmail OAuth token refresh failed (invalid_grant). Re-run `hh gmail auth`.")

    def search_messages(
        self,
        query: str,
        *,
        max_results: int = 10,
        include_body: bool = False,
        apply_excludes: bool = True,
    ) -> list[dict[str, Any]]:
        self.verify_auth()
        return []


def test_gmail_auth_error_triggers_deduplicated_push_alert(tmp_path: Path) -> None:
    engine = HouseholdEngine(db_path=tmp_path / "auth_alert.db")
    task = engine.create_task("Wait for receipt", scope="Alice")
    engine.add_dependency(task["id"], "email", source_query="from:billing@example.com")

    gmail = _AuthFailingGmail(fail=True)
    notifier = _FakeNotifier()
    t0 = datetime(2026, 12, 6, 12, 0, tzinfo=timezone.utc)

    # First failure -> sends push alert
    r1 = check_email_blockers(engine, gmail, notifier=notifier, as_of=t0)  # type: ignore[arg-type]
    assert r1["auth_error"] is not None
    assert r1["auth_alert_sent"] is True
    assert r1["notifications_sent"] == 1
    assert len(notifier.sent) == 1
    assert notifier.sent[0]["title"] == "Gmail Re-Auth Needed"
    assert notifier.sent[0]["scope"] == "Alice"

    # 15 minutes later -> deduplicated (no spam)
    r2 = check_email_blockers(
        engine, gmail, notifier=notifier, as_of=t0 + timedelta(minutes=15)  # type: ignore[arg-type]
    )
    assert r2["auth_error"] is not None
    assert r2["auth_alert_sent"] is False
    assert r2["notifications_sent"] == 0
    assert len(notifier.sent) == 1

    # 25 hours later -> cooldown elapsed, sends reminder alert again
    r3 = check_email_blockers(
        engine, gmail, notifier=notifier, as_of=t0 + timedelta(hours=25)  # type: ignore[arg-type]
    )
    assert r3["auth_alert_sent"] is True
    assert len(notifier.sent) == 2

    # Auth recovers -> clears alert state so a future failure alerts immediately
    gmail.fail = False
    r4 = check_email_blockers(
        engine, gmail, notifier=notifier, as_of=t0 + timedelta(hours=26)  # type: ignore[arg-type]
    )
    assert r4["auth_error"] is None
    assert r4["auth_alert_sent"] is False

    gmail.fail = True
    r5 = check_email_blockers(
        engine, gmail, notifier=notifier, as_of=t0 + timedelta(hours=26, minutes=15)  # type: ignore[arg-type]
    )
    assert r5["auth_alert_sent"] is True
    assert len(notifier.sent) == 3


def test_gmail_auth_checked_even_without_pending_blockers(tmp_path: Path) -> None:
    engine = HouseholdEngine(db_path=tmp_path / "no_blockers_auth.db")
    gmail = _AuthFailingGmail(fail=True)
    notifier = _FakeNotifier()
    t0 = datetime(2026, 12, 6, 12, 0, tzinfo=timezone.utc)

    res = check_email_blockers(engine, gmail, notifier=notifier, as_of=t0)  # type: ignore[arg-type]
    assert res["pending_email_blockers"] == 0
    assert res["auth_error"] is not None
    assert res["auth_alert_sent"] is True
    assert len(notifier.sent) == 1


def test_gmail_client_wraps_refresh_error_as_gmail_auth_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    token_path = tmp_path / "gmail_token.json"
    token_path.write_text("{}", encoding="utf-8")

    class _ExpiredCreds:
        expired = True
        refresh_token = "1//stale-refresh-token"
        valid = False

        def refresh(self, request: Any) -> None:
            raise RefreshError("invalid_grant: Token has been expired or revoked.")

    monkeypatch.setattr(
        "household.gmail_client.Credentials.from_authorized_user_file",
        lambda path, scopes: _ExpiredCreds(),
    )

    client = ReadOnlyGmailClient(token_path=token_path)
    with pytest.raises(GmailAuthError, match="invalid_grant"):
        client.verify_auth()


def test_floating_wall_clock_reminder_respects_member_timezone(tmp_path: Path) -> None:
    engine = HouseholdEngine(db_path=tmp_path / "tz_reminders.db")
    engine.set_timezone("America/Los_Angeles", scope="Alice", set_default_if_unset=True)
    notifier = _FakeNotifier()

    t = engine.create_task("Take meds", scope="Alice", remind_at="2026-12-20T08:00")
    assert t["remind_at"] == "2026-12-20T08:00"

    # 08:05Z is 12:05 AM PST -> must NOT fire yet
    r_early = check_task_reminders(
        engine, notifier=notifier, as_of=datetime(2026, 12, 20, 8, 5, tzinfo=timezone.utc)  # type: ignore[arg-type]
    )
    assert r_early["triggered_count"] == 0

    # 16:05Z is 8:05 AM PST -> fires!
    r_due = check_task_reminders(
        engine, notifier=notifier, as_of=datetime(2026, 12, 20, 16, 5, tzinfo=timezone.utc)  # type: ignore[arg-type]
    )
    assert r_due["triggered_count"] == 1
    assert r_due["triggered"][0]["task_id"] == t["id"]


def test_morning_briefing_ordering_dedup_timezone_and_quiet_day(tmp_path: Path) -> None:
    engine = HouseholdEngine(db_path=tmp_path / "digest_test.db")
    engine.set_timezone("America/Los_Angeles", scope="Alice", set_default_if_unset=True)
    engine.set_timezone("America/Los_Angeles", scope="Bob")
    engine.set_digest_settings("Alice", enabled=True, time="08:00")
    engine.set_digest_settings("Bob", enabled=True, time="08:00")
    notifier = _FakeNotifier()

    # 1. Overdue & high-priority -> should only appear in Due (deduplicated)
    engine.create_task("Pay water bill", scope="Alice", priority="high", due_at="2026-12-07")
    # 2. Newly visible today via defer_until
    engine.create_task("Call plumber", scope="Alice", priority="medium", defer_until="2026-12-08")
    # 3. High priority with no due date
    engine.create_task("Backup photos", scope="Shared", priority="high")
    # 4. Due tomorrow (24h heads-up)
    engine.create_task("Return library books", scope="Alice", priority="medium", due_at="2026-12-09")
    # 5. Medium task with explicit remind_at later today -> must NOT be pulled into morning briefing
    engine.create_task("Afternoon walk", scope="Alice", priority="medium", remind_at="2026-12-08T15:00")

    # 2026-12-08 07:30 PST = 15:30Z -> outside window (too early)
    early = check_morning_briefings(
        engine,
        notifier=notifier,  # type: ignore[arg-type]
        as_of=datetime(2026, 12, 8, 15, 30, tzinfo=timezone.utc),
    )
    assert early["sent_count"] == 0

    # 2026-12-08 08:05 PST = 16:05Z -> fires for Alice and Bob (Bob sees Shared high-prio)
    on_time = check_morning_briefings(
        engine,
        notifier=notifier,  # type: ignore[arg-type]
        as_of=datetime(2026, 12, 8, 16, 5, tzinfo=timezone.utc),
    )
    assert on_time["sent_count"] == 2
    assert on_time["notifications_sent"] == 2

    alice_push = next(m for m in notifier.sent if m["scope"] == "Alice")
    assert alice_push["title"] == "Morning Briefing — 4 items"
    lines = alice_push["body"].splitlines()
    assert lines[0] == "Due: Pay water bill (overdue)"
    assert lines[1] == "New: Call plumber"
    assert lines[2] == "High: Backup photos"
    assert lines[3] == "Tomorrow: Return library books"
    assert "Afternoon walk" not in alice_push["body"]

    # Second run at 08:15 PST -> already sent today, must not duplicate
    again = check_morning_briefings(
        engine,
        notifier=notifier,  # type: ignore[arg-type]
        as_of=datetime(2026, 12, 8, 16, 15, tzinfo=timezone.utc),
    )
    assert again["sent_count"] == 0

    # Quiet day for a fresh member with 0 matching items -> skipped
    quiet_engine = HouseholdEngine(db_path=tmp_path / "quiet.db")
    quiet_engine.set_timezone("America/Los_Angeles", scope="Alice", set_default_if_unset=True)
    quiet_engine.set_digest_settings("Alice", enabled=True, time="08:00")
    quiet_engine.create_task("Low prio someday", scope="Alice", priority="low")
    b = build_morning_briefing(
        quiet_engine, "Alice", as_of=datetime(2026, 12, 8, 16, 5, tzinfo=timezone.utc)
    )
    assert b["total"] == 0
    q_res = check_morning_briefings(
        quiet_engine,
        notifier=notifier,  # type: ignore[arg-type]
        scopes=["Alice"],
        as_of=datetime(2026, 12, 8, 16, 5, tzinfo=timezone.utc),
    )
    assert q_res["sent_count"] == 0
    assert q_res["results"][0]["reason"] == "nothing_to_report"


def test_due_soon_suppressed_when_morning_briefing_enabled(tmp_path: Path) -> None:
    engine = HouseholdEngine(db_path=tmp_path / "due_soon_coord.db")
    # Alice turns ON Morning Briefing; Bob keeps it OFF
    engine.set_digest_settings("Alice", enabled=True, time="08:00")
    engine.set_digest_settings("Bob", enabled=False, time="08:00")
    notifier = _FakeNotifier()

    t_alice_due = engine.create_task("Alice due", scope="Alice", due_at="2026-12-07T12:00:00Z")
    t_alice_rem = engine.create_task("Alice explicit", scope="Alice", remind_at="2026-12-06T17:00:00Z")
    t_shared_due = engine.create_task("Shared due", scope="Shared", due_at="2026-12-07T12:00:00Z")

    res = check_task_reminders(
        engine,
        notifier=notifier,  # type: ignore[arg-type]
        as_of=datetime(2026, 12, 6, 17, 5, tzinfo=timezone.utc),
    )
    by_id = {x["task_id"]: x for x in res["triggered"]}
    # Alice's due_soon is suppressed (covered by Morning Briefing)
    assert t_alice_due["id"] not in by_id
    # Alice's explicit remind_at STILL fires
    assert by_id[t_alice_rem["id"]]["kind"] == "remind_at"
    assert by_id[t_alice_rem["id"]]["scope"] == "Alice"
    # Shared due_soon routes ONLY to Bob (since Alice has Morning Briefing ON)
    assert by_id[t_shared_due["id"]]["kind"] == "due_soon"
    assert by_id[t_shared_due["id"]]["scope"] == "Bob"


def test_ongoing_daily_tasks_excluded_from_morning_briefing_and_due_soon(tmp_path: Path) -> None:
    engine = HouseholdEngine(db_path=tmp_path / "daily_filter.db")
    engine.set_timezone("America/Los_Angeles", scope="Alice", set_default_if_unset=True)
    engine.set_timezone("America/Los_Angeles", scope="Bob")
    engine.set_digest_settings("Alice", enabled=True, time="08:00")
    engine.set_digest_settings("Bob", enabled=False, time="08:00")
    notifier = _FakeNotifier()

    daily_rule = {"frequency": "daily", "interval": 1, "mode": "schedule", "lead_days": 0}
    temp_daily_rule = {
        "frequency": "daily",
        "interval": 1,
        "mode": "schedule",
        "lead_days": 0,
        "ends_on": "2026-12-15",
    }
    every_two_days_rule = {"frequency": "daily", "interval": 2, "mode": "schedule", "lead_days": 0}

    # Excluded: ongoing daily, due today, medium priority
    engine.create_task("Floss", scope="Alice", priority="medium", due_at="2026-12-08", recurrence=daily_rule)
    # Excluded: ongoing daily, due tomorrow, medium priority
    engine.create_task("Make bed", scope="Alice", priority="medium", due_at="2026-12-09", recurrence=daily_rule)
    # Excluded: ongoing daily, deferred until today, medium priority
    engine.create_task("Check mail", scope="Alice", priority="medium", defer_until="2026-12-08", recurrence=daily_rule)
    # Included: ongoing daily, OVERDUE
    engine.create_task("Take vitamins", scope="Alice", priority="medium", due_at="2026-12-07", recurrence=daily_rule)
    # Included: ongoing daily, HIGH priority
    engine.create_task("Dog insulin", scope="Alice", priority="high", due_at="2026-12-08", recurrence=daily_rule)
    # Included: temporary daily (has ends_on)
    engine.create_task("Take antibiotics", scope="Alice", priority="medium", due_at="2026-12-08", recurrence=temp_daily_rule)
    # Included: interval > 1 (every 2 days)
    engine.create_task("Water plants", scope="Alice", priority="medium", due_at="2026-12-08", recurrence=every_two_days_rule)

    # Bob has Morning Briefing OFF: check automatic 24h due_soon suppression too
    t_bob_daily = engine.create_task("Bob floss", scope="Bob", priority="medium", due_at="2026-12-08", recurrence=daily_rule)
    t_bob_high = engine.create_task("Bob meds", scope="Bob", priority="high", due_at="2026-12-08", recurrence=daily_rule)
    t_bob_overdue = engine.create_task("Bob stretch", scope="Bob", priority="medium", due_at="2026-12-07", recurrence=daily_rule)

    as_of = datetime(2026, 12, 8, 16, 5, tzinfo=timezone.utc)  # 08:05 PST
    briefing = build_morning_briefing(engine, "Alice", as_of=as_of, max_items=10)
    assert briefing["total"] == 4
    due_titles = [item["title"] for item in briefing["sections"]["due_today"]]
    assert "Take vitamins" in due_titles
    assert "Dog insulin" in due_titles
    assert "Take antibiotics" in due_titles
    assert "Water plants" in due_titles
    assert "Floss" not in briefing["body"]
    assert "Make bed" not in briefing["body"]
    assert "Check mail" not in briefing["body"]
    assert briefing["sections"]["new_today"] == []
    assert briefing["sections"]["due_tomorrow"] == []

    # Quiet day when ONLY ongoing daily tasks are due
    quiet_engine = HouseholdEngine(db_path=tmp_path / "daily_quiet.db")
    quiet_engine.set_timezone("America/Los_Angeles", scope="Alice", set_default_if_unset=True)
    quiet_engine.create_task("Floss", scope="Alice", priority="medium", due_at="2026-12-08", recurrence=daily_rule)
    quiet_briefing = build_morning_briefing(quiet_engine, "Alice", as_of=as_of)
    assert quiet_briefing["total"] == 0

    rem = check_task_reminders(engine, notifier=notifier, as_of=as_of)  # type: ignore[arg-type]
    triggered_ids = {item["task_id"] for item in rem["triggered"]}
    assert t_bob_daily["id"] not in triggered_ids
    assert t_bob_high["id"] in triggered_ids
    assert t_bob_overdue["id"] in triggered_ids


def test_per_member_gmail_token_paths_and_privacy_isolation(
    tmp_path: Path, monkeypatch: Any
) -> None:
    import pytest
    from household.gmail_client import get_gmail_token_path, list_connected_gmail_members

    monkeypatch.setenv("HOUSEHOLD_HOME", str(tmp_path))
    monkeypatch.delenv("HOUSEHOLD_GMAIL_TOKEN", raising=False)
    data_dir = tmp_path / "data"
    data_dir.mkdir(parents=True, exist_ok=True)

    # Strictly per-member paths (default/None resolves to configured admin Alice)
    alice_tok = data_dir / "gmail_token_alice.json"
    bob_tok = data_dir / "gmail_token_bob.json"
    assert get_gmail_token_path() == alice_tok
    assert get_gmail_token_path("Alice") == alice_tok
    assert get_gmail_token_path("Bob") == bob_tok
    assert list_connected_gmail_members() == []

    alice_tok.write_text("{}", encoding="utf-8")
    assert list_connected_gmail_members() == [("Alice", alice_tok)]

    bob_tok.write_text("{}", encoding="utf-8")
    assert list_connected_gmail_members() == [("Alice", alice_tok), ("Bob", bob_tok)]

    # Unknown member raises ValueError
    with pytest.raises(ValueError, match="Unknown household member"):
        get_gmail_token_path("Charlie")


def test_per_member_email_blocker_routing_and_reauth_alerts(tmp_path: Path) -> None:
    engine = HouseholdEngine(db_path=tmp_path / "per_member_gmail.db")

    # Alice personal task, Bob personal task, and Shared task
    t_alice = engine.create_task("Alice receipt", scope="Alice")
    t_bob = engine.create_task("Bob invoice", scope="Bob")
    t_shared = engine.create_task("Shared contractor quote", scope="Shared")

    engine.add_dependency(t_alice["id"], "email", source_query="from:alice-vendor@example.com")
    engine.add_dependency(t_bob["id"], "email", source_query="from:bob-vendor@example.com")
    engine.add_dependency(t_shared["id"], "email", source_query="from:roofer@example.com")

    # Alice's mailbox has BOTH alice-vendor AND bob-vendor (to prove Bob's task never queries Alice's mail!)
    alice_gmail = _FakeGmail(
        {
            "alice-vendor@example.com": [
                {"id": "m-a1", "from": "alice-vendor@example.com", "subject": "Alice Receipt", "date": "2026-12-10"}
            ],
            "bob-vendor@example.com": [
                {"id": "m-leak", "from": "bob-vendor@example.com", "subject": "Should Not Match Bob", "date": "2026-12-10"}
            ],
            "roofer@example.com": [
                {"id": "m-s1", "from": "roofer@example.com", "subject": "Roof Quote", "date": "2026-12-10"}
            ],
        }
    )

    class _ExpiredGmail(_FakeGmail):
        def verify_auth(self) -> None:
            raise GmailAuthError("Bob token expired")

    bob_gmail = _ExpiredGmail({})
    notifier = _FakeNotifier()

    res = check_email_blockers(
        engine,
        gmail_by_member={"Alice": alice_gmail, "Bob": bob_gmail},
        notifier=notifier,  # type: ignore[arg-type]
        dry_run=False,
        as_of=datetime(2026, 12, 10, 12, 0, tzinfo=timezone.utc),
    )

    # Bob's expired token alerted Bob specifically, without breaking Alice's or Shared blockers
    assert res["auth_alert_sent"] is True
    reauth_pushes = [p for p in notifier.sent if p["title"] == "Gmail Re-Auth Needed"]
    assert len(reauth_pushes) == 1
    assert reauth_pushes[0]["scope"] == "Bob"
    assert "--member Bob" in reauth_pushes[0]["body"]

    # Alice's personal task and the Shared task both cleared via Alice's mailbox; Bob's stayed blocked!
    cleared_ids = {c["task_id"]: c for c in res["cleared"]}
    assert set(cleared_ids.keys()) == {t_alice["id"], t_shared["id"]}
    assert cleared_ids[t_alice["id"]]["gmail_account"] == "Alice"
    assert cleared_ids[t_shared["id"]]["gmail_account"] == "Alice"
    bob_after = engine.get_task(t_bob["id"])
    assert bob_after is not None and bob_after["is_actionable"] is False


def test_clean_email_body_and_deterministic_noise_filter() -> None:
    from household.gmail_client import clean_email_body, should_ignore_email

    html_body = (
        "<html><head><style>body{color:red;}</style><script>alert(1)</script></head>"
        "<body><div>Please sign the HOA form by Friday.</div>"
        "<p>Track: https://tracker.example.com/" + ("a" * 120) + "</p>"
        "<div>On Mon, Dec 7, 2026 at 9:00 AM Alice &lt;a@example.com&gt; wrote:</div>"
        "<div>&gt; Old quoted thread text that should be stripped</div>"
        "</body></html>"
    )
    cleaned = clean_email_body(html_body)
    assert "Please sign the HOA form by Friday." in cleaned
    assert "color:red" not in cleaned
    assert "alert(1)" not in cleaned
    assert "[link]" in cleaned
    assert "Old quoted thread text" not in cleaned

    assert should_ignore_email({"from": "newsletter@shop.com", "subject": "Deals"}) is not None
    assert should_ignore_email({"from": "bank@chase.com", "subject": "Your verification code"}) is not None
    assert should_ignore_email({"from": "dentist@clinic.org", "subject": "Appointment reminder"}) is None


def test_inbox_scan_prefilter_dedup_dry_run_and_idempotency(tmp_path: Path) -> None:
    from household.monitor import get_processed_email_ids, run_inbox_scan

    engine = HouseholdEngine(db_path=tmp_path / "inbox_scan.db")
    engine.create_task("Pay water bill", scope="Shared")
    engine.create_task("Schedule dentist", scope="Alice")

    class _InboxGmail:
        def search_messages(
            self,
            query: str,
            *,
            max_results: int = 10,
            include_body: bool = False,
            apply_excludes: bool = True,
        ) -> list[dict[str, Any]]:
            return [
                {
                    "id": "m-noise",
                    "thread_id": "th-0",
                    "from": "newsletter@store.example",
                    "to": "alice@example.com",
                    "subject": "Weekend Sale",
                    "date": "2026-12-13",
                    "snippet": "50% off",
                    "body_text": "Buy now!",
                },
                {
                    "id": "m-real",
                    "thread_id": "th-1",
                    "from": "hoa@neighborhood.org",
                    "to": "alice@example.com",
                    "subject": "Annual HOA assessment due Dec 20",
                    "date": "2026-12-13",
                    "snippet": "Please submit your form",
                    "body_text": (
                        "Hi Alice,\nPlease submit the annual HOA assessment by 2026-12-20.\n\n"
                        "On Dec 1, 2026 at 8:00 AM HOA wrote:\n> Previous email"
                    ),
                },
            ]

    prompts_seen: list[str] = []

    def fake_llm(prompt: str) -> str:
        prompts_seen.append(prompt)
        return (
            "```json\n"
            '{"tasks": ['
            '{"title": "Pay water bill", "due_at": null, "priority": "medium", "notes": "dup", "source_message_id": "m-real"}, '
            '{"title": "Submit annual HOA assessment", "due_at": "2026-12-20", "priority": "high", '
            '"notes": "HOA email", "source_message_id": "m-real"}'
            "]}\n"
            "```"
        )

    notifier = _FakeNotifier()

    # 1. Dry-run proposes the new task without writing to DB or marking processed
    dry = run_inbox_scan(
        engine,
        _InboxGmail(),
        member="Alice",
        llm_extractor=fake_llm,
        notifier=notifier,  # type: ignore[arg-type]
        dry_run=True,
    )
    assert dry["dry_run"] is True
    assert dry["skipped_filtered"] == 1
    assert dry["candidates"] == 1
    assert dry["llm_called"] is True
    assert [p["title"] for p in dry["proposed"]] == ["Submit annual HOA assessment"]
    assert dry["created"] == []
    assert get_processed_email_ids(engine, "Alice") == set()
    assert notifier.sent == []
    # Verify untrusted framing + quote stripping reached the prompt
    assert "<untrusted_email_content>" in prompts_seen[0]
    assert "Previous email" not in prompts_seen[0]

    # 2. Live run creates only the non-duplicate task tagged #daily-update, records processed IDs, and notifies
    live = run_inbox_scan(
        engine,
        _InboxGmail(),
        member="Alice",
        llm_extractor=fake_llm,
        notifier=notifier,  # type: ignore[arg-type]
        dry_run=False,
    )
    assert live["llm_called"] is True
    assert len(live["created"]) == 1
    created_task = engine.get_task(live["created"][0]["id"])
    assert created_task is not None
    assert created_task["scope"] == "Alice"
    assert created_task["tags"] == ["daily-update"]
    assert created_task["due_at"] == "2026-12-20"
    assert "Source email: Annual HOA assessment" in created_task["metadata"]["notes"]
    assert get_processed_email_ids(engine, "Alice") == {"m-noise", "m-real"}
    assert len(notifier.sent) == 1
    assert "#daily-update" in notifier.sent[0]["body"]

    # 3. Second run is completely idempotent: skips all processed IDs with ZERO LLM calls
    again = run_inbox_scan(
        engine,
        _InboxGmail(),
        member="Alice",
        llm_extractor=fake_llm,
        notifier=notifier,  # type: ignore[arg-type]
        dry_run=False,
    )
    assert again["skipped_processed"] == 2
    assert again["candidates"] == 0
    assert again["llm_called"] is False
    assert len(prompts_seen) == 2  # only dry-run + first live run


def test_scheduler_tick_intervals_error_isolation_and_cli_once(tmp_path: Path) -> None:
    from household.cli import main as cli_main
    from household.monitor import SchedulerState, run_scheduler_tick

    calls: list[str] = []

    def fake_reminders(**kwargs: object) -> dict[str, object]:
        calls.append("reminders")
        return {"sent": 0}

    def fake_digest(**kwargs: object) -> dict[str, object]:
        calls.append("digest")
        raise RuntimeError("transient digest error")

    def fake_email(**kwargs: object) -> dict[str, object]:
        calls.append("email")
        return {"checked": 0}

    def fake_backup(**kwargs: object) -> dict[str, object]:
        calls.append("backup")
        return {"created": "snap.db"}

    state = SchedulerState()

    # Tick 1 (t=1000): all intervals fire; email skipped when no Gmail connected; digest error isolated
    r1 = run_scheduler_tick(
        state,
        now_mono=1000.0,
        reminders_fn=fake_reminders,
        digest_fn=fake_digest,
        email_fn=fake_email,
        backup_fn=fake_backup,
        gmail_members_fn=lambda: [],
    )
    assert r1["reminders"]["ok"] is True
    assert r1["digest"]["ok"] is False
    assert "transient digest error" in r1["digest"]["error"]
    assert r1["email"]["skipped"] == "no connected Gmail members"
    assert r1["backup"]["ok"] is True
    assert calls == ["reminders", "digest", "backup"]

    # Tick 2 (t=1100): within 5m interval -> nothing fires
    r2 = run_scheduler_tick(
        state,
        now_mono=1100.0,
        reminders_fn=fake_reminders,
        digest_fn=fake_digest,
        email_fn=fake_email,
        backup_fn=fake_backup,
        gmail_members_fn=lambda: ["Alice"],
    )
    assert r2 == {}

    # Tick 3 (t=1950): >15m later with connected Gmail -> reminders, digest, and email fire; backup still gated
    r3 = run_scheduler_tick(
        state,
        now_mono=1950.0,
        reminders_fn=fake_reminders,
        digest_fn=fake_digest,
        email_fn=fake_email,
        backup_fn=fake_backup,
        gmail_members_fn=lambda: ["Alice"],
    )
    assert set(r3.keys()) == {"reminders", "digest", "email"}
    assert r3["email"]["ok"] is True
    assert "backup" not in r3

    # CLI smoke test: `hh --db ... monitor loop --once --dry-run --no-notify`
    db_file = tmp_path / "sched_cli.db"
    rc = cli_main(["--db", str(db_file), "--json", "monitor", "loop", "--once", "--dry-run", "--no-notify"])
    assert rc == 0


def test_due_soon_shared_fans_out_to_all_disabled_members(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import json

    cfg_path = tmp_path / "household_config.json"
    cfg_path.write_text(
        json.dumps({"members": ["Alice", "Bob", "Carol"], "admin": "Alice"}),
        encoding="utf-8",
    )
    monkeypatch.setenv("HOUSEHOLD_CONFIG_PATH", str(cfg_path))

    engine = HouseholdEngine(db_path=tmp_path / "fanout.db")
    engine.set_digest_settings("Alice", enabled=True, time="07:30")
    engine.set_digest_settings("Bob", enabled=False, time="07:30")
    engine.set_digest_settings("Carol", enabled=False, time="07:30")

    now = datetime(2026, 12, 23, 15, 0, tzinfo=timezone.utc)
    task = engine.create_task(
        "Take out trash",
        scope="Shared",
        due_at="2026-12-23",
    )

    sent_scopes: list[str] = []

    class _FakeNotifier:
        def send_push(self, *, title: str, body: str, scope: str, url: str) -> dict[str, Any]:
            # Verify due_reminded_at was persisted BEFORE send_push was called
            fresh = engine.get_task(task["id"])
            assert fresh is not None and fresh["metadata"].get("due_reminded_at")
            sent_scopes.append(scope)
            return {"sent": 1}

    res = check_task_reminders(
        engine,
        notifier=_FakeNotifier(),  # type: ignore[arg-type]
        as_of=now,
    )
    assert res["triggered_count"] == 1
    assert sent_scopes == ["Bob", "Carol"]


def test_scheduler_survives_gmail_discovery_error_and_retries_backup() -> None:
    from household.monitor import SchedulerState, run_scheduler_tick

    state = SchedulerState()
    backup_calls = 0

    def flaky_backup(*, keep: int) -> dict[str, Any]:
        nonlocal backup_calls
        backup_calls += 1
        if backup_calls == 1:
            raise RuntimeError("disk busy")
        return {"ok": True}

    def boom_gmail() -> list[str]:
        raise OSError("config unreadable")

    r1 = run_scheduler_tick(
        state,
        now_mono=100.0,
        reminders_fn=lambda **kw: {},
        digest_fn=lambda **kw: {},
        email_fn=lambda **kw: {},
        backup_fn=flaky_backup,
        gmail_members_fn=boom_gmail,
    )
    assert r1["gmail_discovery"]["ok"] is False
    assert r1["backup"]["ok"] is False
    assert state.last_backup_at is None  # must NOT advance on failure

    r2 = run_scheduler_tick(
        state,
        now_mono=130.0,
        reminders_fn=lambda **kw: {},
        digest_fn=lambda **kw: {},
        email_fn=lambda **kw: {},
        backup_fn=flaky_backup,
        gmail_members_fn=lambda: [],
    )
    assert r2["backup"]["ok"] is True
    assert state.last_backup_at == 130.0
    assert backup_calls == 2


def test_rearming_email_blocker_rolls_in_place_resets_watermark_and_undoes(tmp_path: Path) -> None:
    engine = HouseholdEngine(db_path=tmp_path / "bga.db")
    task = engine.create_task("Take turn on BGA", scope="Alice", priority="high")
    dep = engine.add_dependency(
        task["id"],
        "email",
        description="Waiting for BGA turn notification",
        source_query="from:boardgamearena.com",
        metadata={"rearm_on_complete": True},
        actor="Alice",
    )
    assert dep["id"] is not None
    dep_id = dep["id"]
    orig_created_at = dep["created_at"]

    # Initially blocked
    t_init = engine.get_task(task["id"])
    assert t_init is not None and t_init["is_actionable"] is False

    # First email arrives -> unblocks task
    gmail = _FakeGmail(
        {
            "boardgamearena.com": [
                {
                    "id": "m1",
                    "thread_id": "th1",
                    "subject": "It's your turn!",
                    "from": "noreply@boardgamearena.com",
                    "date": "2026-12-29",
                }
            ]
        }
    )
    t1 = datetime(2026, 12, 29, 17, 0, 0, tzinfo=timezone.utc)
    res1 = check_email_blockers(engine, gmail, as_of=t1)
    assert gmail.seen_apply_excludes == [False]
    assert len(res1["cleared"]) == 1
    t_unblocked = engine.get_task(task["id"])
    assert t_unblocked is not None and t_unblocked["is_actionable"] is True

    # Complete task -> rolls in-place, re-arms email blocker, resets watermark to t2
    t2 = datetime(2026, 12, 29, 17, 30, 0, tzinfo=timezone.utc)
    comp = engine.complete_task(task["id"], as_of=t2, actor="Alice")
    assert comp["rolled_in_place"] is True
    assert comp["rearmed_email_count"] == 1
    assert comp["next_occurrence"] is None
    assert comp["task"] is not None
    assert comp["task"]["status"] == "todo"
    assert comp["task"]["is_actionable"] is False
    assert comp["task"]["can_undo_roll"] is True

    rearmed_dep = comp["task"]["dependencies"][0]
    assert rearmed_dep["status"] == "pending"
    assert rearmed_dep["metadata"]["rearm_on_complete"] is True
    assert rearmed_dep["metadata"]["rearmed_at"] == "2026-12-29T17:30:00Z"

    # Next email check uses after:<t2_epoch> rather than created_at
    gmail.seen_queries.clear()
    gmail.responses = {}
    check_email_blockers(engine, gmail, as_of=t2 + timedelta(minutes=5))
    expected_epoch = int(t2.timestamp())
    assert len(gmail.seen_queries) == 1
    assert f"after:{expected_epoch}" in gmail.seen_queries[0]

    # Undo rolls back task & restores satisfied dependency
    reopened = engine.reopen_task(task["id"], actor="Alice")
    assert reopened["rolled_back"] is True
    restored_task = reopened["task"]
    assert restored_task["is_actionable"] is True
    assert restored_task["dependencies"][0]["status"] == "satisfied"
    assert "rearmed_at" not in restored_task["dependencies"][0]["metadata"]

    # update_dependency toggles metadata in-place without losing created_at
    updated_dep = engine.update_dependency(
        dep_id,
        metadata={"rearm_on_complete": False},
        actor="Alice",
    )
    assert updated_dep["created_at"] == orig_created_at
    assert updated_dep["metadata"]["rearm_on_complete"] is False









def test_morning_briefing_surfaces_project_defer_unlocking_today(tmp_path: Path) -> None:
    eng = HouseholdEngine(db_path=tmp_path / "proj_defer_brief.db")
    proj = eng.create_project("Spring Prep", scope="Alice", defer_until="2027-03-01")
    t = eng.create_task("Clean gutters", project_id=proj["id"], scope="Alice")

    # Day before: task is deferred by project and not actionable
    before = build_morning_briefing(
        eng, "Alice", as_of=datetime(2027, 2, 28, 16, 0, tzinfo=timezone.utc)
    )
    assert before["total"] == 0

    # Unlock day: task appears in newly visible today
    on_day = build_morning_briefing(
        eng, "Alice", as_of=datetime(2027, 3, 1, 16, 0, tzinfo=timezone.utc)
    )
    assert on_day["total"] == 1
    assert [i["id"] for i in on_day["sections"]["new_today"]] == [t["id"]]


def test_reminder_monitor_clears_past_defer_dates(tmp_path: Path) -> None:
    eng = HouseholdEngine(db_path=tmp_path / "rem_defer_clear.db")
    t_past = eng.create_task("Stale defer", scope="Alice", defer_until="2026-12-24")
    p_past = eng.create_project("Stale proj defer", scope="Alice", defer_until="2026-12-24")
    t_today = eng.create_task("Today defer", scope="Alice", defer_until="2026-12-31")

    now = datetime(2026, 12, 31, 16, 0, tzinfo=timezone.utc)
    dry = check_task_reminders(eng, dry_run=True, as_of=now)
    assert dry["cleared_defer_tasks"] == 1
    assert dry["cleared_defer_projects"] == 1
    assert eng.get_task(t_past["id"])["defer_until"] == "2026-12-24"  # type: ignore[index]

    res = check_task_reminders(eng, dry_run=False, as_of=now)
    assert res["cleared_defer_tasks"] == 1
    assert res["cleared_defer_projects"] == 1
    assert eng.get_task(t_past["id"])["defer_until"] is None  # type: ignore[index]
    assert eng.get_project(p_past["id"])["defer_until"] is None  # type: ignore[index]
    assert eng.get_task(t_today["id"])["defer_until"] == "2026-12-31"  # type: ignore[index]


def test_inbox_scan_sends_auth_alert_and_auto_resolves_warning_task(tmp_path: Path) -> None:
    from household.monitor import run_inbox_scan
    from household.warnings import list_active_warnings, track_warning_as_task

    eng = HouseholdEngine(db_path=tmp_path / "inbox_warn.db")
    gmail = _AuthFailingGmail(fail=True)
    notifier = _FakeNotifier()
    t0 = datetime(2026, 12, 31, 15, 30, tzinfo=timezone.utc)

    with pytest.raises(GmailAuthError):
        run_inbox_scan(eng, gmail, member="Alice", notifier=notifier, as_of=t0)  # type: ignore[arg-type]

    assert len(notifier.sent) == 1
    assert notifier.sent[0]["title"] == "Gmail Re-Auth Needed"
    warnings = list_active_warnings(eng)
    assert len(warnings) == 1
    assert warnings[0]["key"] == "gmail_auth:alice"
    assert warnings[0]["acknowledged"] is False

    tracked = track_warning_as_task(eng, "gmail_auth:alice", actor="Alice")
    assert tracked["created"] is True
    task_id = tracked["task"]["id"]

    # Recover via inbox scan -> logs auth_recovered and auto-completes linked task
    gmail.fail = False
    run_inbox_scan(
        eng,
        gmail,
        member="Alice",
        notifier=notifier,  # type: ignore[arg-type]
        as_of=t0 + timedelta(hours=1),
    )
    assert list_active_warnings(eng) == []
    task = eng.get_task(task_id)
    assert task is not None
    assert task["status"] == "done"
    assert "Auto-resolved: Gmail access restored" in str((task.get("metadata") or {}).get("notes") or "")

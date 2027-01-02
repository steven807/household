"""Unit tests for HouseholdEngine, dependency resolution, and Markdown export."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import TypeVar

import pytest

from household.engine import ConflictError, HouseholdEngine
from household.exporter import export_all_markdown

_T = TypeVar("_T")


def _must(val: _T | None) -> _T:
    assert val is not None
    return val


@pytest.fixture
def engine(tmp_path: Path) -> HouseholdEngine:
    return HouseholdEngine(db_path=tmp_path / "test_household.db")


def test_project_and_task_independent_scopes(engine: HouseholdEngine) -> None:
    proj = engine.create_project(
        "Estate Trust Update",
        scope="Shared",
        description="Update family revocable trust",
        metadata={"attorney": "Smith LLP"},
    )
    assert proj["id"] == "p-1"
    assert _must(engine.get_project("estate trust update"))["id"] == "p-1"
    assert proj["scope"] == "Shared"
    assert proj["description"] == ""
    assert proj["metadata"] == {"attorney": "Smith LLP", "notes": "Update family revocable trust"}

    t1 = engine.create_task("Gather brokerage statements", project_id=proj["id"], scope="Alice")
    t2 = engine.create_task("Review beneficiary names", project_id=proj["id"], scope="Bob")
    t3 = engine.create_task("Sign notarized trust", project_id=proj["id"], scope="Shared")

    engine.add_dependency(t3["id"], "task", target_task_id=t1["id"])
    engine.add_dependency(t3["id"], "task", target_task_id=t2["id"])

    alice_next = engine.next_actions(scope="Alice")
    assert [t["id"] for t in alice_next] == [t1["id"]]
    assert alice_next[0]["unblocks_count"] == 1

    bob_next = engine.next_actions(scope="Bob", include_shared=True)
    assert [t["id"] for t in bob_next] == [t2["id"]]

    # Complete t1: t3 still blocked by t2
    res1 = engine.complete_task(t1["id"], actor="Alice")
    assert res1["newly_unblocked"] == []

    # Complete t2: t3 is now unblocked!
    res2 = engine.complete_task(t2["id"], actor="Bob")
    assert [t["id"] for t in res2["newly_unblocked"]] == [t3["id"]]
    assert [t["id"] for t in engine.next_actions(scope="Shared")] == [t3["id"]]


def test_date_and_email_dependencies(engine: HouseholdEngine) -> None:
    t_date = engine.create_task("Renew umbrella insurance", scope="Alice")
    engine.add_dependency(t_date["id"], "date", unlock_at="2026-12-10")

    before = datetime(2026, 12, 5, 12, 0, tzinfo=timezone.utc)
    after = datetime(2026, 12, 11, 12, 0, tzinfo=timezone.utc)

    assert engine.next_actions(as_of=before) == []
    assert [t["id"] for t in engine.next_actions(as_of=after)] == [t_date["id"]]

    t_email = engine.create_task("Submit signed claim form", scope="Shared")
    dep = engine.add_dependency(
        t_email["id"],
        "email",
        description="Waiting for adjuster estimate email",
        source_query="label:insurance-claim",
    )

    pending = engine.list_pending_external_dependencies(dep_type="email")
    assert len(pending) == 1
    assert pending[0]["id"] == dep["id"]
    assert pending[0]["source_query"] == "label:insurance-claim"
    assert not _must(engine.get_task(t_email["id"]))["is_actionable"]

    resolved = engine.resolve_dependency(
        _must(dep["id"]),
        satisfied_by="gmail-monitor",
        note="Matched email msg-123",
    )
    assert resolved["task_now_actionable"] is True


def test_cycle_detection(engine: HouseholdEngine) -> None:
    t1 = engine.create_task("Step A", scope="Alice")
    t2 = engine.create_task("Step B", scope="Alice")
    t3 = engine.create_task("Step C", scope="Alice")

    engine.add_dependency(t2["id"], "task", target_task_id=t1["id"])
    engine.add_dependency(t3["id"], "task", target_task_id=t2["id"])

    with pytest.raises(ValueError, match="cycle"):
        engine.add_dependency(t1["id"], "task", target_task_id=t3["id"])


def test_markdown_export(engine: HouseholdEngine, tmp_path: Path) -> None:
    p = engine.create_project("Home Maintenance", scope="Shared", metadata={"season": "Winter"})
    t1 = engine.create_task("Call plumber", project_id=p["id"], scope="Alice", priority=2)
    t2 = engine.create_task("Inspect pipe repair", project_id=p["id"], scope="Bob")
    engine.add_dependency(t2["id"], "task", target_task_id=t1["id"])

    out_dir = tmp_path / "exports"
    result = export_all_markdown(engine, output_dir=out_dir)

    next_md = (out_dir / "next-actions.md").read_text(encoding="utf-8")
    proj_md = (out_dir / "projects" / "home-maintenance.md").read_text(encoding="utf-8")
    index_md = (out_dir / "index.md").read_text(encoding="utf-8")

    assert "Call plumber" in next_md
    assert "Inspect pipe repair" not in next_md
    assert "Blocked by [task]" in proj_md
    assert "Home Maintenance" in index_md
    assert len(result["files"]) == 3

    # Renaming the project updates the exported filename and removes the stale file
    engine.update_project("Home Maintenance", title="House Upkeep")
    export_all_markdown(engine, output_dir=out_dir)
    assert not (out_dir / "projects" / "home-maintenance.md").exists()
    assert (out_dir / "projects" / "house-upkeep.md").exists()
    assert "./projects/house-upkeep.md" in (out_dir / "index.md").read_text(encoding="utf-8")


def test_sender_default_scopes_and_move_project(engine: HouseholdEngine) -> None:
    # Unspecified actor -> scope defaults to Shared
    p_shared = engine.create_project("House Maintenance")
    assert p_shared["scope"] == "Shared"

    # Explicit Alice actor -> scope defaults to Alice
    p_alice = engine.create_project("Mac Mini Migration", actor="Alice")
    assert p_alice["scope"] == "Alice"
    t_alice = engine.create_task("Order Mac mini", project_id=p_alice["id"], actor="Alice")
    assert t_alice["scope"] == "Alice"

    # Explicit Bob actor -> scope defaults to Bob
    t_bob = engine.create_task("Pick desk spot", project_id=p_alice["id"], actor="Bob")
    assert t_bob["scope"] == "Bob"

    # Move project from Alice -> Shared with cascade='none' keeps task scopes intact
    m1 = engine.move_project_scope(p_alice["id"], "Shared", cascade_tasks="none")
    assert m1["from_scope"] == "Alice"
    assert m1["to_scope"] == "Shared"
    assert m1["updated_task_ids"] == []
    assert _must(engine.get_project(p_alice["id"]))["scope"] == "Shared"
    assert _must(engine.get_task(t_alice["id"]))["scope"] == "Alice"

    # Move project back to Alice -> then to Shared with cascade='matching'
    engine.move_project_scope(p_alice["id"], "Alice", cascade_tasks="none")
    m2 = engine.move_project_scope(p_alice["id"], "Shared", cascade_tasks="matching")
    assert m2["updated_task_ids"] == [t_alice["id"]]
    assert _must(engine.get_task(t_alice["id"]))["scope"] == "Shared"
    assert _must(engine.get_task(t_bob["id"]))["scope"] == "Bob"


def test_priority_inheritance_due_escalation_and_sorting(engine: HouseholdEngine) -> None:
    now = datetime(2026, 12, 5, 12, 0, tzinfo=timezone.utc)

    p_high = engine.create_project("Urgent Roof Leak", priority="high")
    p_low = engine.create_project("Someday Garage", priority="low")

    t_low = engine.create_task("Sweep garage", project_id=p_low["id"])
    t_med = engine.create_task("Order filters")  # standalone -> medium
    t_inh_high = engine.create_task("Call roofer", project_id=p_high["id"])  # inherits high
    t_due_soon = engine.create_task(
        "Pay property tax",
        project_id=p_low["id"],
        due_at="2026-12-06T10:00:00Z",  # within 24h -> escalates from low to high!
    )
    t_deferred = engine.create_task(
        "File Q1 estimate",
        defer_until="2026-12-10",
    )

    # Deferred task is hidden before 2026-12-10
    actions = engine.next_actions(as_of=now)
    ids = [t["id"] for t in actions]
    assert t_deferred["id"] not in ids

    # High tasks come first (due_soon sorted before undated high), then medium, then low
    assert ids == [t_due_soon["id"], t_inh_high["id"], t_med["id"], t_low["id"]]

    by_id = {t["id"]: t for t in actions}
    assert by_id[t_inh_high["id"]]["effective_priority"] == "high"
    assert by_id[t_inh_high["id"]]["due_escalated"] is False
    assert by_id[t_due_soon["id"]]["effective_priority"] == "high"
    assert by_id[t_due_soon["id"]]["due_escalated"] is True
    assert by_id[t_med["id"]]["effective_priority"] == "medium"
    assert by_id[t_low["id"]]["effective_priority"] == "low"

    # Once defer_until passes, t_deferred surfaces in next_actions
    later = datetime(2026, 12, 11, 0, 0, tzinfo=timezone.utc)
    assert t_deferred["id"] in [t["id"] for t in engine.next_actions(as_of=later)]


def test_repeating_tasks_schedule_and_after_completion(engine: HouseholdEngine) -> None:
    # 1. Calendar schedule with lead_days=3, completed late -> rolls same task ID forward
    t_bill = engine.create_task(
        "Pay HOA dues",
        scope="Shared",
        due_at="2026-10-01",
        recurrence={"frequency": "monthly", "interval": 1, "mode": "schedule", "lead_days": 3},
        metadata={"notes": "Account #999", "checklist": [{"text": "Log into portal", "done": True}]},
    )
    completed_on = datetime(2026, 12, 5, 12, 0, tzinfo=timezone.utc)
    res = engine.complete_task(t_bill["id"], actor="Alice", as_of=completed_on)

    assert res["rolled_in_place"] is True
    nxt = res["next_occurrence"]
    assert nxt is not None
    assert nxt["id"] == t_bill["id"]
    assert nxt["status"] == "todo"
    assert nxt["due_at"] == "2027-01-01"
    assert nxt["defer_until"] == "2026-12-29"  # 3 days early
    assert nxt["metadata"]["notes"] == "Account #999"
    assert len(nxt["metadata"]["checklist"]) == 1
    assert nxt["metadata"]["checklist"][0]["text"] == "Log into portal"
    assert nxt["metadata"]["checklist"][0]["done"] is False
    assert nxt["metadata"]["checklist"][0]["id"] == t_bill["metadata"]["checklist"][0]["id"]
    assert nxt["last_completed_at"] == "2026-12-05T12:00:00Z"
    assert nxt["can_undo_roll"] is True
    assert _must(nxt["recurrence"])["frequency"] == "monthly"
    assert nxt["is_actionable"] is False  # hidden until 2026-12-29
    # Should NOT clutter the Done list
    assert engine.list_tasks(status="done") == []

    # 1b. Replaying completion with stale expected_due_at is a no-op (prevents double-roll)
    dup_res = engine.complete_task(
        t_bill["id"], actor="Bob", as_of=completed_on, expected_due_at="2026-10-01"
    )
    assert dup_res["already_rolled"] is True
    assert dup_res["rolled_in_place"] is False
    assert _must(dup_res["task"])["due_at"] == "2027-01-01"

    # 2. Month-end clamping (Jan 31 + 1 month -> Feb 28)
    t_eom = engine.create_task(
        "Month-end check",
        due_at="2027-01-31",
        recurrence={"frequency": "monthly", "interval": 1, "mode": "schedule", "lead_days": 0},
    )
    res_eom = engine.complete_task(
        t_eom["id"], as_of=datetime(2027, 1, 31, 18, 0, tzinfo=timezone.utc)
    )
    nxt_eom = _must(res_eom["next_occurrence"])
    assert nxt_eom["id"] == t_eom["id"]
    assert nxt_eom["due_at"] == "2027-02-28"
    assert nxt_eom["defer_until"] == "2027-02-28"

    # 3. After-completion mode (every 3 months after done)
    t_hvac = engine.create_task(
        "Replace HVAC filter",
        scope="Alice",
        recurrence={"frequency": "monthly", "interval": 3, "mode": "after_completion", "lead_days": 0},
    )
    res_hvac = engine.complete_task(t_hvac["id"], as_of=completed_on)
    nxt_hvac = _must(res_hvac["next_occurrence"])
    assert nxt_hvac["id"] == t_hvac["id"]
    assert nxt_hvac["due_at"] == "2027-03-05"
    assert nxt_hvac["defer_until"] == "2027-03-05"

    # 4. Stop repeating via clear_recurrence=True -> next completion marks Done normally
    stopped = engine.update_task(nxt_hvac["id"], clear_recurrence=True)
    assert stopped["recurrence"] is None
    res_final = engine.complete_task(nxt_hvac["id"], as_of=datetime(2027, 3, 5, 12, 0, tzinfo=timezone.utc))
    assert res_final["rolled_in_place"] is False
    assert res_final["next_occurrence"] is None
    assert _must(res_final["task"])["status"] == "done"


def test_repeating_task_ends_on(engine: HouseholdEngine) -> None:
    # 1. Invalid ends_on raises ValueError
    with pytest.raises(ValueError, match="ends_on"):
        engine.create_task(
            "Bad end date",
            scope="Alice",
            recurrence={"frequency": "daily", "interval": 1, "ends_on": "not-a-date"},
        )

    # 2. Schedule mode: rolls inclusively on ends_on, then completes permanently past ends_on
    t = engine.create_task(
        "Physical therapy",
        scope="Alice",
        due_at="2026-12-25",
        recurrence={
            "frequency": "weekly",
            "interval": 1,
            "mode": "schedule",
            "lead_days": 0,
            "ends_on": "2027-01-01",
        },
    )
    assert t["recurrence"] is not None
    assert t["recurrence"]["ends_on"] == "2027-01-01"

    # Completing Dec 25 -> next due is Jan 1 (== ends_on, inclusive) -> rolls forward
    r1 = engine.complete_task(t["id"], as_of=datetime(2026, 12, 25, 18, 0, tzinfo=timezone.utc))
    assert r1["rolled_in_place"] is True
    nxt = _must(r1["next_occurrence"])
    assert nxt["due_at"] == "2027-01-01"
    assert nxt["status"] == "todo"

    # Completing Jan 1 -> next due would be Jan 8 (> ends_on) -> marks done permanently
    r2 = engine.complete_task(t["id"], as_of=datetime(2027, 1, 1, 18, 0, tzinfo=timezone.utc))
    assert r2["rolled_in_place"] is False
    assert r2["next_occurrence"] is None
    assert _must(r2["task"])["status"] == "done"

    # Reopening the final occurrence restores status=todo with same due_at
    reopened = engine.reopen_task(t["id"])
    assert reopened["task"]["status"] == "todo"
    assert reopened["task"]["due_at"] == "2027-01-01"

    # 3. After-completion mode respects ends_on too
    t_ac = engine.create_task(
        "Take antibiotics",
        scope="Alice",
        due_at="2026-12-25",
        recurrence={
            "frequency": "daily",
            "interval": 5,
            "mode": "after_completion",
            "lead_days": 0,
            "ends_on": "2026-12-29",
        },
    )
    r_ac = engine.complete_task(t_ac["id"], as_of=datetime(2026, 12, 25, 12, 0, tzinfo=timezone.utc))
    assert r_ac["rolled_in_place"] is False
    assert r_ac["next_occurrence"] is None
    assert _must(r_ac["task"])["status"] == "done"


def test_delete_task_and_project(engine: HouseholdEngine) -> None:
    p1 = engine.create_project("Temp Project 1")
    t1 = engine.create_task("Keep me", project_id=p1["id"])
    t2 = engine.create_task("Delete me", project_id=p1["id"])

    del_t = engine.delete_task(t2["id"])
    assert del_t["deleted"] is True
    assert engine.get_task(t2["id"]) is None

    # Delete project keeping tasks (default) -> t1 remains as standalone task
    del_p1 = engine.delete_project(p1["id"], delete_tasks=False)
    assert del_p1["deleted"] is True
    assert engine.get_project(p1["id"]) is None
    kept = engine.get_task(t1["id"])
    assert kept is not None and kept["project_id"] is None

    # Delete project with delete_tasks=True -> cascades to its tasks
    p2 = engine.create_project("Temp Project 2")
    t3 = engine.create_task("Cascade delete me", project_id=p2["id"])
    del_p2 = engine.delete_project(p2["id"], delete_tasks=True)
    assert del_p2["deleted_task_ids"] == [t3["id"]]
    assert engine.get_task(t3["id"]) is None


def test_smart_reopen_undoes_repeat_and_rearms_dependencies(engine: HouseholdEngine) -> None:
    t1 = engine.create_task(
        "Monthly backup",
        due_at="2026-12-05",
        recurrence={"frequency": "monthly", "interval": 1, "mode": "schedule", "lead_days": 0},
    )
    t2 = engine.create_task("Verify backup log")
    engine.add_dependency(t2["id"], "task", target_task_id=t1["id"])
    assert _must(engine.get_task(t2["id"]))["is_actionable"] is False

    done_res = engine.complete_task(t1["id"], as_of=datetime(2026, 12, 5, 12, 0, tzinfo=timezone.utc))
    assert done_res["rolled_in_place"] is True
    done_t = _must(done_res["task"])
    assert done_t["id"] == t1["id"]
    assert done_t["due_at"] == "2027-01-05"
    assert _must(engine.get_task(t2["id"]))["is_actionable"] is True

    # Smart reopen: rolls back t1's dates in-place and re-arms t2's blocker
    reopen_res = engine.reopen_task(t1["id"], actor="Alice")
    assert reopen_res["rolled_back"] is True
    assert reopen_res["task"]["status"] == "todo"
    assert reopen_res["task"]["due_at"] == "2026-12-05"
    assert reopen_res["task"]["defer_until"] is None
    assert reopen_res["task"]["can_undo_roll"] is False
    assert len(reopen_res["rearmed_dependency_ids"]) == 1
    assert _must(engine.get_task(t2["id"]))["is_actionable"] is False


def test_transitive_due_date_constraint_warnings(engine: HouseholdEngine) -> None:
    # Chain: A blocks B, B blocks C (C due 2026-12-01)
    a = engine.create_task("Step A")
    b = engine.create_task("Step B", due_at="2026-12-05")  # too late!
    c = engine.create_task("Step C", due_at="2026-12-01")
    engine.add_dependency(b["id"], "task", target_task_id=a["id"])
    engine.add_dependency(c["id"], "task", target_task_id=b["id"])

    # Both A (missing due date) and B (due after C) should emit soft warnings
    a_cur = _must(engine.get_task(a["id"]))
    b_cur = _must(engine.get_task(b["id"]))
    c_cur = _must(engine.get_task(c["id"]))
    assert len(a_cur["constraint_warnings"]) == 1
    assert "2026-12-01" in a_cur["constraint_warnings"][0]
    assert len(b_cur["constraint_warnings"]) == 1
    assert "after downstream" in b_cur["constraint_warnings"][0]
    assert c_cur["constraint_warnings"] == []

    warnings = engine.list_constraint_warnings()
    assert {w["task_id"] for w in warnings} == {a["id"], b["id"]}

    # Setting A and B to <= 2026-12-01 clears all warnings
    engine.update_task(a["id"], due_at="2026-11-28")
    engine.update_task(b["id"], due_at="2026-12-01")
    assert engine.list_constraint_warnings() == []


def test_transitive_priority_constraint_warnings(engine: HouseholdEngine) -> None:
    # Chain: A (low) blocks B (medium), B blocks C (inherits high from project)
    proj = engine.create_project("Urgent Fix", priority="high")
    a = engine.create_task("Step A", priority="low")
    b = engine.create_task("Step B", priority="medium")
    c = engine.create_task("Step C", project_id=proj["id"], priority="inherit", due_at="2026-12-01")
    engine.add_dependency(b["id"], "task", target_task_id=a["id"])
    engine.add_dependency(c["id"], "task", target_task_id=b["id"])

    # Both A and B should emit BOTH due-date and priority warnings from C
    a_cur = _must(engine.get_task(a["id"]))
    b_cur = _must(engine.get_task(b["id"]))
    c_cur = _must(engine.get_task(c["id"]))
    assert len(a_cur["constraint_warnings"]) == 2
    assert any("2026-12-01" in w for w in a_cur["constraint_warnings"])
    assert any("Priority is low" in w and "high" in w for w in a_cur["constraint_warnings"])
    assert len(b_cur["constraint_warnings"]) == 2
    assert any("Priority is medium" in w and "high" in w for w in b_cur["constraint_warnings"])
    assert c_cur["constraint_warnings"] == []

    # Raising B to high clears B's priority warning (leaving only due-date warning)
    engine.update_task(b["id"], priority="high", due_at="2026-11-30")
    assert _must(engine.get_task(b["id"]))["constraint_warnings"] == []

    # Raising A to high + setting due date clears all warnings
    engine.update_task(a["id"], priority="high", due_at="2026-11-29")
    assert engine.list_constraint_warnings() == []

    # Soft-deleted downstream high-priority task should NOT emit a warning
    d = engine.create_task("Step D", priority="medium")
    e = engine.create_task("Step E", priority="high")
    engine.add_dependency(e["id"], "task", target_task_id=d["id"])
    assert _must(engine.get_task(d["id"]))["priority_warning"] is True
    assert any("Priority is medium" in w for w in _must(engine.get_task(d["id"]))["constraint_warnings"])

    # Within the Medium priority bucket, tasks with priority warnings sort to the top
    # (ahead of earlier/dated medium tasks, but still below High-priority tasks)
    m_plain = engine.create_task("Plain Medium", priority="medium", due_at="2027-06-15")
    h_plain = engine.create_task("Plain High", priority="high")
    ordered_ids = [t["id"] for t in engine.next_actions()]
    assert ordered_ids.index(h_plain["id"]) < ordered_ids.index(d["id"]) < ordered_ids.index(m_plain["id"])

    engine.delete_task(e["id"])
    assert _must(engine.get_task(d["id"]))["constraint_warnings"] == []
    assert _must(engine.get_task(d["id"]))["priority_warning"] is False


def test_project_status_transitions_and_blocked_filter(engine: HouseholdEngine) -> None:
    p = engine.create_project("Kitchen Remodel")
    t1 = engine.create_task("Pick tiles", project_id=p["id"])
    assert [t["id"] for t in engine.next_actions()] == [t1["id"]]

    # Putting project on_hold hides t1 from BOTH next_actions and only_blocked
    engine.update_project(p["id"], status="on_hold")
    assert engine.next_actions() == []
    assert engine.list_tasks(only_blocked=True) == []

    # Resuming to active brings t1 back
    engine.update_project(p["id"], status="active")
    assert [t["id"] for t in engine.next_actions()] == [t1["id"]]

    # Completing project with complete_open_tasks=True marks t1 done
    engine.update_project(p["id"], status="completed", complete_open_tasks=True)
    assert _must(engine.get_task(t1["id"]))["status"] == "done"
    assert engine.next_actions() == []
    assert engine.list_tasks(only_blocked=True) == []


def test_checklist_concurrent_per_item_ops_merge(engine: HouseholdEngine) -> None:
    # Shared grocery list with initial items (each gets a stable ID)
    task = engine.create_task("Groceries", scope="Shared", checklist=["Milk", "Eggs", "Bread"])
    initial = task["metadata"]["checklist"]
    assert len(initial) == 3
    by_text = {it["text"]: it["id"] for it in initial}
    assert all(by_text.values())

    # Alice checks off Milk and adds Apples
    engine.apply_checklist_ops(
        task["id"],
        [
            {"op": "set_done", "id": by_text["Milk"], "done": True},
            {"op": "add", "text": "Apples"},
        ],
        actor="Alice",
    )

    # Bob (working off the pre-Alice snapshot) checks off Eggs and adds Coffee
    updated = engine.apply_checklist_ops(
        task["id"],
        [
            {"op": "set_done", "id": by_text["Eggs"], "done": True},
            {"op": "add", "text": "Coffee"},
        ],
        actor="Bob",
    )

    final_by_text = {it["text"]: it for it in updated["metadata"]["checklist"]}
    assert set(final_by_text.keys()) == {"Milk", "Eggs", "Bread", "Apples", "Coffee"}
    assert final_by_text["Milk"]["done"] is True
    assert final_by_text["Eggs"]["done"] is True
    assert final_by_text["Bread"]["done"] is False
    assert final_by_text["Apples"]["done"] is False
    assert final_by_text["Coffee"]["done"] is False

    # Re-adding a checked item ("milk", case-insensitive) unchecks it without duplicating
    readded = engine.apply_checklist_ops(task["id"], [{"op": "add", "text": "milk"}], actor="Alice")
    readded_by_text = {it["text"]: it for it in readded["metadata"]["checklist"]}
    assert len(readded_by_text) == 5
    assert readded_by_text["Milk"]["done"] is False

    # Scoped clear_checked only removes the specific IDs Alice saw as checked
    engine.apply_checklist_ops(task["id"], [{"op": "set_done", "id": by_text["Bread"], "done": True}], actor="Bob")
    cleared = engine.apply_checklist_ops(
        task["id"],
        [{"op": "clear_checked", "ids": [by_text["Eggs"]]}],
        actor="Alice",
    )
    remaining = {it["text"]: it for it in cleared["metadata"]["checklist"]}
    assert "Eggs" not in remaining
    assert remaining["Bread"]["done"] is True

    # Rename an item in-place by id (preserves id, done state, and position)
    renamed = engine.apply_checklist_ops(
        task["id"],
        [{"op": "rename", "id": by_text["Bread"], "new_text": "Sourdough Bread"}],
        actor="Alice",
    )
    sourdough = next(it for it in renamed["metadata"]["checklist"] if it["id"] == by_text["Bread"])
    assert sourdough["text"] == "Sourdough Bread"
    assert sourdough["done"] is True

    # Rename by old text works too
    renamed2 = engine.apply_checklist_ops(
        task["id"],
        [{"op": "rename", "text": "Coffee", "new_text": "Decaf Coffee"}],
        actor="Bob",
    )
    assert any(it["text"] == "Decaf Coffee" for it in renamed2["metadata"]["checklist"])


def test_soft_delete_trash_restore_and_empty(engine: HouseholdEngine) -> None:
    proj = engine.create_project("Garage Cleanup", scope="Shared")
    blocker = engine.create_task("Buy shelves", project_id=proj["id"], scope="Alice")
    downstream = engine.create_task("Assemble shelves", project_id=proj["id"], scope="Alice")
    engine.add_dependency(downstream["id"], "task", target_task_id=blocker["id"])
    engine.add_dependency(blocker["id"], "email", source_query="from:store@example.com")

    assert not _must(engine.get_task(downstream["id"]))["is_actionable"]
    assert len(engine.list_pending_external_dependencies(dep_type="email")) == 1

    # Soft-delete blocker -> hidden everywhere, stops email monitoring, unblocks downstream
    del_res = engine.delete_task(blocker["id"], actor="Alice")
    assert del_res["deleted"] is True and del_res["trashed"] is True
    assert engine.get_task(blocker["id"]) is None
    assert blocker["id"] not in [t["id"] for t in engine.list_tasks()]
    assert engine.list_pending_external_dependencies(dep_type="email") == []
    assert _must(engine.get_task(downstream["id"]))["is_actionable"] is True

    # Appears in Trash and can be restored cleanly (re-blocking downstream)
    trash = engine.list_trash()
    assert [t["id"] for t in trash["tasks"]] == [blocker["id"]]
    restored = engine.restore_task(blocker["id"], actor="Alice")
    assert restored["restored"] is True
    assert engine.get_task(blocker["id"]) is not None
    assert not _must(engine.get_task(downstream["id"]))["is_actionable"]

    # Soft-delete project with delete_tasks=True -> both move to Trash and restore together
    engine.delete_project(proj["id"], delete_tasks=True, actor="Alice")
    assert engine.get_project(proj["id"]) is None
    assert engine.list_tasks() == []
    trash2 = engine.list_trash()
    assert [p["id"] for p in trash2["projects"]] == [proj["id"]]
    assert {t["id"] for t in trash2["tasks"]} == {blocker["id"], downstream["id"]}

    rp = engine.restore_project(proj["id"], restore_tasks=True, actor="Alice")
    assert rp["restored"] is True
    assert set(rp["restored_task_ids"]) == {blocker["id"], downstream["id"]}
    assert engine.get_project(proj["id"]) is not None

    # Empty trash purges trashed items permanently
    engine.delete_task(downstream["id"], actor="Alice")
    emptied = engine.empty_trash(actor="Alice")
    assert emptied["deleted_tasks"] == 1
    assert engine.list_trash() == {"projects": [], "tasks": []}
    assert engine.get_task(downstream["id"], include_deleted=True) is None


def test_stale_edit_conflict_detection_for_tasks_and_projects(engine: HouseholdEngine) -> None:
    proj = engine.create_project("Roof Repair", scope="Shared")
    task = engine.create_task("Call roofer", project_id=proj["id"], scope="Alice")

    # Matching expected_updated_at succeeds
    updated_t = engine.update_task(
        task["id"],
        title="Call roofer A",
        expected_updated_at=task["updated_at"],
        actor="Alice",
    )
    assert updated_t["title"] == "Call roofer A"

    # Stale expected_updated_at raises ConflictError with current state
    with pytest.raises(ConflictError) as exc_t:
        engine.update_task(
            task["id"],
            title="Stale title",
            expected_updated_at="2020-01-01T00:00:00Z",
            actor="Bob",
        )
    assert exc_t.value.entity_type == "task"
    assert exc_t.value.current is not None
    assert exc_t.value.current["title"] == "Call roofer A"

    # Same for projects
    with pytest.raises(ConflictError) as exc_p:
        engine.update_project(
            proj["id"],
            title="Stale project",
            expected_updated_at="2020-01-01T00:00:00Z",
            actor="Bob",
        )
    assert exc_p.value.entity_type == "project"
    assert exc_p.value.current is not None
    assert exc_p.value.current["title"] == "Roof Repair"


def test_timezone_floating_dates_and_per_member_travel(engine: HouseholdEngine) -> None:
    engine.set_timezone("America/Los_Angeles", scope="Alice", set_default_if_unset=True)
    engine.set_timezone("Europe/Paris", scope="Bob")

    t_alice = engine.create_task("Pacific task", scope="Alice", defer_until="2026-12-20")
    t_bob = engine.create_task("Paris task", scope="Bob", defer_until="2026-12-20")

    # 2026-12-20 03:00Z = Dec 19 7:00 PM PST (Alice), Dec 20 4:00 AM CET (Bob)
    t_mid = datetime(2026, 12, 20, 3, 0, tzinfo=timezone.utc)
    assert not _must(engine.get_task(t_alice["id"], as_of=t_mid))["is_actionable"]
    assert _must(engine.get_task(t_bob["id"], as_of=t_mid))["is_actionable"] is True

    # 2026-12-20 08:05Z = Dec 20 12:05 AM PST -> Alice's task now unlocks
    t_pacific_day = datetime(2026, 12, 20, 8, 5, tzinfo=timezone.utc)
    assert _must(engine.get_task(t_alice["id"], as_of=t_pacific_day))["is_actionable"] is True


def test_repeating_reminder_preserves_local_wall_clock_across_dst(engine: HouseholdEngine) -> None:
    # US Spring Forward is 2026-03-08 (PST UTC-8 -> PDT UTC-7)
    engine.set_timezone("America/Los_Angeles")
    t = engine.create_task(
        "Morning vitamins",
        scope="Alice",
        due_at="2026-03-07",
        remind_at="2026-03-07T16:00:00Z",  # 8:00 AM PST
        recurrence={"frequency": "daily", "interval": 1, "mode": "schedule"},
    )
    res = engine.complete_task(
        t["id"],
        actor="Alice",
        as_of=datetime(2026, 3, 7, 17, 0, tzinfo=timezone.utc),  # 9:00 AM PST on Mar 7
    )
    nxt = res["next_occurrence"]
    assert nxt is not None
    assert nxt["due_at"] == "2026-03-08"
    # Next day is PDT (UTC-7), so 8:00 AM local is 15:00Z (not 16:00Z!)
    assert nxt["remind_at"] == "2026-03-08T15:00:00Z"


def test_update_dependency_preserves_created_at(engine: HouseholdEngine) -> None:
    t = engine.create_task("Sign contract", scope="Alice")
    dep = engine.add_dependency(
        t["id"],
        "email",
        description="Waiting for eSign",
        source_query="eSign Acme",
    )
    updated = engine.update_dependency(
        _must(dep["id"]),
        source_query="eSign OR (Acme eDelivery)",
        actor="Alice",
    )
    assert updated["source_query"] == "eSign OR (Acme eDelivery)"
    assert updated["description"] == "Waiting for eSign"
    assert updated["created_at"] == dep["created_at"]


def test_ordered_checklist_ops_and_markdown_export(
    engine: HouseholdEngine, tmp_path: Path
) -> None:
    proj = engine.create_project("Setup", scope="Alice")
    task = engine.create_task(
        "Configure OAuth",
        project_id=proj["id"],
        scope="Alice",
        checklist=["Create app", "Add redirect URI", "Copy client secret"],
        checklist_ordered=True,
    )
    assert task["metadata"]["checklist_ordered"] is True
    assert [i["text"] for i in task["metadata"]["checklist"]] == [
        "Create app",
        "Add redirect URI",
        "Copy client secret",
    ]

    # Mark step 1 done and move step 3 up to position 2
    updated = engine.apply_checklist_ops(
        task["id"],
        [
            {"op": "set_done", "text": "Create app", "done": True},
            {"op": "move", "text": "Copy client secret", "delta": -1},
        ],
        actor="Alice",
    )
    items = updated["metadata"]["checklist"]
    assert [(i["text"], i["done"]) for i in items] == [
        ("Create app", True),
        ("Copy client secret", False),
        ("Add redirect URI", False),
    ]

    # Markdown export should render numbered steps (1., 2., 3.) in exact order
    out_dir = tmp_path / "exports"
    export_all_markdown(engine, output_dir=out_dir)
    proj_md = (out_dir / "projects" / "setup.md").read_text(encoding="utf-8")
    assert "1. [x] Create app" in proj_md
    assert "2. [ ] Copy client secret" in proj_md
    assert "3. [ ] Add redirect URI" in proj_md

    # Switch to unordered via set_ordered op -> Markdown renders bullets
    unordered = engine.apply_checklist_ops(
        task["id"], [{"op": "set_ordered", "ordered": False}], actor="Alice"
    )
    assert unordered["metadata"]["checklist_ordered"] is False
    export_all_markdown(engine, output_dir=out_dir)
    proj_md2 = (out_dir / "projects" / "setup.md").read_text(encoding="utf-8")
    assert "- [x] Create app" in proj_md2
    assert "1. [x] Create app" not in proj_md2


def test_task_tags_normalization_filtering_counts_and_export(
    engine: HouseholdEngine, tmp_path: Path
) -> None:
    proj = engine.create_project("Household", scope="Alice")
    t1 = engine.create_task(
        "Write install guide",
        project_id=proj["id"],
        scope="Alice",
        tags=["#Distribute", "docs", "DISTRIBUTE", "public release"],
    )
    assert t1["tags"] == ["distribute", "docs", "public-release"]

    t2 = engine.create_task(
        "Clean up scripts",
        project_id=proj["id"],
        scope="Alice",
        tags=["distribute"],
    )
    t3 = engine.create_task("Private note", project_id=proj["id"], scope="Alice")
    assert t3["tags"] == []

    # Filtering by tag (with or without leading '#')
    by_tag = engine.list_tasks(tag="#Distribute")
    assert {t["id"] for t in by_tag} == {t1["id"], t2["id"]}
    next_by_tag = engine.next_actions(tag="docs")
    assert [t["id"] for t in next_by_tag] == [t1["id"]]

    # list_tags returns counts sorted by count desc then alpha
    counts = engine.list_tags(scope="Alice")
    assert [{"tag": c["tag"], "count": c["count"]} for c in counts] == [
        {"tag": "distribute", "count": 2},
        {"tag": "docs", "count": 1},
        {"tag": "public-release", "count": 1},
    ]

    # Updating tags replaces the list; empty list clears tags
    updated = engine.update_task(t2["id"], tags=[], actor="Alice")
    assert updated["tags"] == []
    assert "tags" not in updated["metadata"]

    # Markdown export includes #tags inline
    out_dir = tmp_path / "exports"
    export_all_markdown(engine, output_dir=out_dir)
    proj_md = (out_dir / "projects" / "household.md").read_text(encoding="utf-8")
    assert "#distribute #docs #public-release" in proj_md


def test_blocker_target_status_and_delete_downstream(engine: HouseholdEngine) -> None:
    proj_hold = engine.create_project("Kitchen Remodel", scope="Shared", status="on_hold")
    t_hold = engine.create_task("Pick tile", project_id=proj_hold["id"], scope="Shared")
    t_wait_hold = engine.create_task("Order tile", scope="Alice")
    engine.add_dependency(t_wait_hold["id"], "task", target_task_id=t_hold["id"])

    enriched = engine.get_task(t_wait_hold["id"])
    assert enriched is not None
    assert enriched["blockers"][0]["target_status"] == "todo"
    assert enriched["blockers"][0]["target_project_status"] == "on_hold"

    # On-hold blocking task is flagged as target_status == 'on_hold'
    t_paused = engine.create_task("Get second quote", scope="Alice")
    t_wait_paused = engine.create_task("Compare quotes", scope="Alice")
    engine.add_dependency(t_wait_paused["id"], "task", target_task_id=t_paused["id"])
    engine.update_task(t_paused["id"], status="on_hold", actor="Alice")
    enriched_p = engine.get_task(t_wait_paused["id"])
    assert enriched_p is not None
    assert enriched_p["blockers"][0]["target_status"] == "on_hold"

    # delete_task with delete_downstream=True also trashes open dependent tasks
    t_parent = engine.create_task("Buy paint", scope="Alice")
    t_child = engine.create_task("Paint wall", scope="Alice")
    engine.add_dependency(t_child["id"], "task", target_task_id=t_parent["id"])

    res = engine.delete_task(t_parent["id"], delete_downstream=True, actor="Alice")
    assert res["trashed"] is True
    assert res["downstream_deleted_ids"] == [t_child["id"]]

    assert engine.get_task(t_child["id"]) is None
    trash_ids = {t["id"] for t in engine.list_trash()["tasks"]}
    assert {t_parent["id"], t_child["id"]}.issubset(trash_ids)


def test_render_project_md_clean_share_mode(engine: HouseholdEngine) -> None:
    from household.exporter import ExportOptions, render_project_md

    lst = engine.create_project("Camping Packing", scope="Shared", status="list")
    t1 = engine.create_task("Tent", project_id=lst["id"], scope="Shared")
    t2 = engine.create_task("Sleeping bag", project_id=lst["id"], scope="Shared")
    engine.complete_task(t2["id"], actor="Alice")

    clean_no_done = render_project_md(
        engine,
        lst,
        options=ExportOptions(
            include_completed=False,
            include_metadata=False,
            include_ids=False,
            include_frontmatter=False,
        ),
    )
    assert clean_no_done.startswith("# Camping Packing\n")
    assert "---" not in clean_no_done
    assert lst["id"] not in clean_no_done
    assert t1["id"] not in clean_no_done
    assert "- [ ] **Tent**" in clean_no_done
    assert "Sleeping bag" not in clean_no_done
    assert "Next Actions" not in clean_no_done

    clean_with_done = render_project_md(
        engine,
        lst,
        options=ExportOptions(
            include_completed=True,
            include_metadata=False,
            include_ids=False,
            include_frontmatter=False,
        ),
    )
    assert "## Done" in clean_with_done
    assert "- [x] **Sleeping bag**" in clean_with_done
    assert t2["id"] not in clean_with_done

    proj = engine.create_project("Deck Repair", scope="Shared", status="active")
    pt = engine.create_task("Buy screws", project_id=proj["id"], scope="Shared")
    proj_md = render_project_md(
        engine,
        proj,
        options=ExportOptions(
            include_completed=False,
            include_metadata=False,
            include_ids=False,
            include_frontmatter=False,
        ),
    )
    assert "## To Do" in proj_md
    assert "## Waiting" in proj_md
    assert pt["id"] not in proj_md
    assert proj["id"] not in proj_md


def test_list_project_keeps_items_out_of_next_actions_and_briefing(
    engine: HouseholdEngine,
) -> None:
    from household.monitor import build_morning_briefing

    media = engine.create_project("Media to See", scope="Shared", status="list")
    m1 = engine.create_task(
        "Slow Horses",
        project_id=media["id"],
        scope="Shared",
        tags=["tv", "apple-tv"],
    )
    m2 = engine.create_task(
        "Past Lives",
        project_id=media["id"],
        scope="Shared",
        tags=["movie"],
    )
    real_todo = engine.create_task("Pay electric bill", scope="Alice")

    # List items never clutter Next Actions, Blocked, or Morning Briefing
    next_ids = [t["id"] for t in engine.next_actions(scope="Alice", include_shared=True)]
    assert next_ids == [real_todo["id"]]
    assert engine.list_tasks(only_blocked=True) == []
    briefing = build_morning_briefing(engine, "Alice")
    assert all(m1["title"] not in s and m2["title"] not in s for s in [briefing["body"]])

    # Inside the List project, items are cleanly browseable (newest first), tag-filterable, unblocked, and completable
    all_list_items = engine.list_tasks(project_id=media["id"])
    assert [t["id"] for t in all_list_items] == [m2["id"], m1["id"]]
    tv_items = engine.list_tasks(project_id=media["id"], tag="tv")
    assert [t["id"] for t in tv_items] == [m1["id"]]
    assert tv_items[0]["project_status"] == "list"
    assert tv_items[0]["blockers"] == []

    engine.complete_task(m1["id"], actor="Alice")
    done_m1 = engine.get_task(m1["id"])
    assert done_m1 is not None and done_m1["status"] == "done"


def test_v6_migration_and_description_folding_into_notes(tmp_path: Path) -> None:
    from household.db import connect, init_db

    db_path = tmp_path / "legacy_v5.db"
    init_db(db_path)

    # Simulate a legacy v5 DB with summaries in `description` (both with and without existing notes)
    conn = connect(db_path)
    try:
        with conn:
            conn.execute("DELETE FROM schema_migrations")
            conn.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (5, '2026-01-01T00:00:00Z')"
            )
            conn.execute(
                "INSERT INTO projects (id, title, description, scope, status, priority, metadata, created_at, updated_at) "
                "VALUES ('p-1', 'Yard', 'Spring refresh', 'Shared', 'active', 2, '{\"notes\": \"Order bark mulch\"}', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')"
            )
            conn.execute(
                "INSERT INTO tasks (id, project_id, title, description, scope, status, priority, metadata, created_at, updated_at) "
                "VALUES ('t-1', 'p-1', 'Buy mulch', 'Need 6 bags', 'Shared', 'todo', 2, '{}', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')"
            )
            conn.execute(
                "INSERT INTO tasks (id, project_id, title, description, scope, status, priority, metadata, created_at, updated_at) "
                "VALUES ('t-2', 'p-1', 'Call landscaper', 'Ask for quote', 'Alice', 'todo', 2, '{\"notes\": \"555-0100\"}', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')"
            )
            conn.execute("INSERT OR REPLACE INTO counters (name, value) VALUES ('project', 1)")
            conn.execute("INSERT OR REPLACE INTO counters (name, value) VALUES ('task', 2)")
    finally:
        conn.close()

    # Re-running init_db triggers v6 migration cleanly
    init_db(db_path)
    eng = HouseholdEngine(db_path)

    p1 = _must(eng.get_project("p-1"))
    assert p1["description"] == ""
    assert p1["metadata"]["notes"] == "Spring refresh\n\nOrder bark mulch"

    t1 = _must(eng.get_task("t-1"))
    assert t1["description"] == ""
    assert t1["metadata"]["notes"] == "Need 6 bags"

    t2 = _must(eng.get_task("t-2"))
    assert t2["description"] == ""
    assert t2["metadata"]["notes"] == "Ask for quote\n\n555-0100"

    # Creating/updating via legacy description= param folds into metadata.notes
    p2 = eng.create_project("Roof", description="Annual checkup", scope="Shared")
    assert p2["description"] == ""
    assert p2["metadata"]["notes"] == "Annual checkup"

    t3 = eng.create_task("Schedule inspector", project_id=p2["id"], description="Call Acme Roofing", metadata={"notes": "Policy #42"})
    assert t3["description"] == ""
    assert t3["metadata"]["notes"] == "Call Acme Roofing\n\nPolicy #42"


def test_dependency_counter_consistency_collision_skip_and_concurrency(tmp_path: Path) -> None:
    """Ensure graph create, checklist explode, and add_dependency share the 'dependency' counter."""
    from concurrent.futures import ThreadPoolExecutor

    from household.db import connect, init_db

    db_path = tmp_path / "dep_seq.db"
    init_db(db_path)
    eng = HouseholdEngine(db_path)

    base = eng.create_task("Base task", scope="Alice")
    # 1. create_task_graph with task_new + existing task + date + email blockers
    graph = eng.create_task_graph(
        "Parent task",
        scope="Alice",
        blockers=[
            {"dep_type": "task_new", "title": "Prereq task"},
            {"dep_type": "task", "target_task_id": base["id"]},
            {"dep_type": "date", "unlock_at": "2030-01-01"},
            {"dep_type": "email", "source_query": "from:vendor@example.com", "description": "Reply"},
        ],
    )
    assert len(graph["task"]["dependencies"]) == 4

    # 2. explode_checklist(ordered=True) creates chained dependencies
    seq_task = eng.create_task("Sequential task", scope="Alice")
    eng.apply_checklist_ops(
        seq_task["id"],
        [
            {"op": "set_ordered", "ordered": True},
            {"op": "add", "text": "Step 1"},
            {"op": "add", "text": "Step 2"},
            {"op": "add", "text": "Step 3"},
        ],
        actor="Alice",
    )
    eng.explode_checklist(seq_task["id"], actor="Alice")

    # No split 'dep' counter row should ever exist
    conn = connect(db_path)
    try:
        rows = {r["name"]: r["value"] for r in conn.execute("SELECT name, value FROM counters").fetchall()}
        assert set(rows) <= {"project", "task", "dependency"}
        assert rows["dependency"] == 6
    finally:
        conn.close()

    # 3. add_dependency works immediately after graph/explode and skips stale counter collisions
    target = eng.create_task("Main task", scope="Alice")
    b1 = eng.create_task("Blocker 1", scope="Alice")
    b2 = eng.create_task("Blocker 2", scope="Alice")
    b3 = eng.create_task("Blocker 3", scope="Alice")

    conn = connect(db_path)
    try:
        with conn:
            conn.execute("UPDATE counters SET value = 1 WHERE name = 'dependency'")
    finally:
        conn.close()

    dep = eng.add_dependency(target["id"], "task", target_task_id=b1["id"], actor="Alice")
    assert dep["id"] == "d-7"

    # 4. Concurrent add_dependency calls serialize cleanly without UNIQUE or BUSY errors
    t_conc = eng.create_task("Concurrent target", scope="Alice")
    blockers = [b1["id"], b2["id"], b3["id"]]
    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(
            pool.map(
                lambda bid: eng.add_dependency(t_conc["id"], "task", target_task_id=bid, actor="Alice"),
                blockers,
            )
        )
    assert len({r["id"] for r in results}) == 3
    loaded = _must(eng.get_task(t_conc["id"]))
    assert {b["target_task_id"] for b in loaded["dependencies"]} == set(blockers)


def test_client_request_id_unique_index_enforced(tmp_path: Path) -> None:
    import json
    import sqlite3

    eng = HouseholdEngine(db_path=tmp_path / "uniq_req.db")
    t1 = eng.create_task("First", metadata={"client_request_id": "req-abc-123"})
    t2 = eng.create_task("Replay", metadata={"client_request_id": "req-abc-123"})
    assert t1["id"] == t2["id"]

    # Direct raw duplicate insert must fail at the SQLite index level
    with pytest.raises(sqlite3.IntegrityError):
        with eng._conn() as conn:
            conn.execute(
                "INSERT INTO tasks (id, title, description, scope, status, priority, metadata, created_at, updated_at) "
                "VALUES (?, ?, '', 'Shared', 'todo', 'medium', ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
                ("t-dup", "Dup", json.dumps({"client_request_id": "req-abc-123"})),
            )


def test_list_tasks_uses_constant_sql_queries_with_chains(tmp_path: Path) -> None:
    import sqlite3
    from household.db import connect as real_connect

    eng = HouseholdEngine(db_path=tmp_path / "batch_enrich.db")
    prev_id: str | None = None
    for i in range(25):
        t = eng.create_task(f"Step {i}", due_at="2026-12-30" if i == 24 else None)
        if prev_id is not None:
            eng.add_dependency(t["id"], "task", target_task_id=prev_id)
        prev_id = t["id"]

    query_count = 0

    def counting_connect(db_path: object = None) -> sqlite3.Connection:
        conn = real_connect(db_path)  # type: ignore[arg-type]

        def trace(sql: str) -> None:
            nonlocal query_count
            if sql.lstrip().upper().startswith("SELECT"):
                query_count += 1

        conn.set_trace_callback(trace)
        return conn

    import household.engine as engine_mod

    orig_connect = engine_mod.connect
    engine_mod.connect = counting_connect
    try:
        tasks = eng.list_tasks()
    finally:
        engine_mod.connect = orig_connect

    assert len(tasks) == 25
    # 1 task/project query + 1 tz settings + 1 deps + 1 task meta map = 4 SELECTs
    assert query_count <= 5, f"Expected constant queries, got {query_count}"
    by_title = {t["title"]: t for t in tasks}
    assert by_title["Step 0"]["is_actionable"] is True
    assert by_title["Step 0"]["unblocks_count"] == 1
    assert by_title["Step 1"]["is_actionable"] is False
    assert any("Step 24" in w for w in by_title["Step 0"]["constraint_warnings"])


def test_task_on_hold_and_project_status_inheritance(tmp_path: Path) -> None:
    eng = HouseholdEngine(tmp_path / "hh.db")

    # Standalone on_hold task stays out of next_actions
    solo = eng.create_task("Pause me", scope="Alice", status="on_hold")
    assert solo["status"] == "on_hold"
    assert solo["effective_status"] == "on_hold"
    assert solo["is_actionable"] is False
    assert all(t["id"] != solo["id"] for t in eng.next_actions(scope="Alice", include_shared=True))

    # Project on_hold makes child todo tasks effectively on_hold without overwriting status
    proj = eng.create_project("Kitchen remodel", scope="Shared", status="active")
    child_todo = eng.create_task("Measure cabinets", scope="Shared", project_id=proj["id"])
    child_hold = eng.create_task("Pick backsplash", scope="Shared", project_id=proj["id"], status="on_hold")
    assert child_todo["effective_status"] == "todo"
    assert child_todo["is_actionable"] is True

    eng.update_project(proj["id"], status="on_hold")
    t_todo = eng.get_task(child_todo["id"])
    assert t_todo is not None
    assert t_todo["status"] == "todo"
    assert t_todo["effective_status"] == "on_hold"
    assert t_todo["is_actionable"] is False

    # Resuming project restores child_todo, keeps child_hold paused
    eng.update_project(proj["id"], status="active")
    t_todo = eng.get_task(child_todo["id"])
    t_hold = eng.get_task(child_hold["id"])
    assert t_todo is not None and t_todo["is_actionable"] is True
    assert t_hold is not None and t_hold["effective_status"] == "on_hold"
    assert t_hold["is_actionable"] is False

    # On-hold tasks count as open when completing a project with complete_open_tasks=True
    eng.update_project(proj["id"], status="completed", complete_open_tasks=True)
    t_hold_done = eng.get_task(child_hold["id"])
    assert t_hold_done is not None and t_hold_done["status"] == "done"


def test_on_hold_dependency_warning(tmp_path: Path) -> None:
    eng = HouseholdEngine(tmp_path / "hh.db")

    prereq = eng.create_task("Order part", scope="Alice", status="on_hold")
    downstream = eng.create_task("Install part", scope="Alice", status="todo")
    eng.add_dependency(downstream["id"], "task", target_task_id=prereq["id"])

    # Active downstream task blocked by on-hold prereq triggers warning (no internal IDs)
    fetched_prereq = eng.get_task(prereq["id"])
    assert fetched_prereq is not None
    hold_warnings = [w for w in fetched_prereq["constraint_warnings"] if w.startswith("On hold")]
    assert len(hold_warnings) == 1
    assert "Install part" in hold_warnings[0]
    assert downstream["id"] not in hold_warnings[0]

    # list_tasks batch enrichment agrees with get_task
    listed = {t["id"]: t for t in eng.list_tasks()}
    assert any(w.startswith("On hold") for w in listed[prereq["id"]]["constraint_warnings"])

    # Putting downstream on hold too clears the warning
    eng.update_task(downstream["id"], status="on_hold")
    fetched_prereq = eng.get_task(prereq["id"])
    assert fetched_prereq is not None
    assert not any(w.startswith("On hold") for w in fetched_prereq["constraint_warnings"])

    # Project-inherited on_hold prereq also warns when blocking an active task
    proj = eng.create_project("Yard work", scope="Shared", status="on_hold")
    p_prereq = eng.create_task("Rent chipper", scope="Shared", project_id=proj["id"])
    active_dep = eng.create_task("Mulch beds", scope="Shared", status="todo")
    eng.add_dependency(active_dep["id"], "task", target_task_id=p_prereq["id"])
    fetched_p_prereq = eng.get_task(p_prereq["id"])
    assert fetched_p_prereq is not None
    assert any("Mulch beds" in w and w.startswith("On hold") for w in fetched_p_prereq["constraint_warnings"])



















def test_list_tasks_no_project_filter(engine: HouseholdEngine) -> None:
    proj = engine.create_project("Kitchen Remodel", scope="Shared")
    in_proj = engine.create_task("Pick faucet", project_id=proj["id"], scope="Shared")
    standalone = engine.create_task("Renew passport", scope="Shared")

    all_tasks = engine.list_tasks()
    assert {t["id"] for t in all_tasks} == {in_proj["id"], standalone["id"]}

    no_proj = engine.list_tasks(project_id="none")
    assert [t["id"] for t in no_proj] == [standalone["id"]]

    no_proj_ci = engine.list_tasks(project_id="NONE")
    assert [t["id"] for t in no_proj_ci] == [standalone["id"]]


def test_migration_v8_folds_archived_projects_into_completed(tmp_path: Path) -> None:
    from household.db import connect, init_db

    db_path = tmp_path / "legacy_v7.db"
    init_db(db_path)
    conn = connect(db_path)
    try:
        with conn:
            conn.execute("DELETE FROM schema_migrations")
            conn.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (7, '2026-01-01T00:00:00Z')"
            )
            conn.execute(
                "INSERT INTO projects (id, title, scope, status, priority, metadata, created_at, updated_at) "
                "VALUES ('p-1', 'Old effort', 'Shared', 'archived', 2, '{}', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')"
            )
    finally:
        conn.close()

    init_db(db_path)
    conn = connect(db_path)
    try:
        assert conn.execute("SELECT status FROM projects WHERE id = 'p-1'").fetchone()["status"] == "completed"
        assert conn.execute("SELECT MAX(version) AS v FROM schema_migrations").fetchone()["v"] >= 8
    finally:
        conn.close()


def test_migration_v9_retires_cancelled_tasks_to_trash(tmp_path: Path) -> None:
    from household.db import connect, init_db

    db_path = tmp_path / "legacy_v8.db"
    init_db(db_path)
    conn = connect(db_path)
    try:
        with conn:
            conn.execute("DELETE FROM schema_migrations")
            conn.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (8, '2026-01-01T00:00:00Z')"
            )
            conn.execute(
                "INSERT INTO tasks (id, title, scope, status, priority, metadata, created_at, updated_at) "
                "VALUES ('t-1', 'Dropped idea', 'Shared', 'cancelled', 2, '{}', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')"
            )
    finally:
        conn.close()

    init_db(db_path)
    conn = connect(db_path)
    try:
        row = conn.execute("SELECT status, deleted_at FROM tasks WHERE id = 't-1'").fetchone()
        assert row["status"] == "todo"
        assert row["deleted_at"] is not None
        assert conn.execute("SELECT MAX(version) AS v FROM schema_migrations").fetchone()["v"] >= 9
    finally:
        conn.close()


def test_tag_list_rename_merge_and_delete_across_all_non_deleted(engine: HouseholdEngine) -> None:
    t1 = engine.create_task("Pay electric", scope="Shared", tags=["money", "bills"])
    t2 = engine.create_task("Check budget", scope="Shared", tags=["money", "finance"])
    t3 = engine.create_task("Old tax task", scope="Shared", tags=["legacy"])
    engine.complete_task(t3["id"])
    t_del = engine.create_task("Deleted task", scope="Shared", tags=["money"])
    engine.delete_task(t_del["id"])

    # Default list excludes done-only tags
    open_tags = engine.list_tags(sort="count_asc")
    assert {x["tag"] for x in open_tags} == {"bills", "finance", "money"}
    assert open_tags[-1]["tag"] == "money"
    assert open_tags[-1]["open_count"] == 2

    # Including done exposes legacy tag
    all_tags = engine.list_tags(include_done=True, sort="alpha")
    assert [x["tag"] for x in all_tags] == ["bills", "finance", "legacy", "money"]

    # Rename/merge money -> finance (t2 already has finance so deduplicates)
    res = engine.rename_tag("#Money", "finance", actor="Alice")
    assert res["merged"] is True
    assert res["updated_tasks"] == 2
    t1_after = engine.get_task(t1["id"])
    t2_after = engine.get_task(t2["id"])
    t_del_after = engine.get_task(t_del["id"], include_deleted=True)
    assert t1_after is not None and t1_after["tags"] == ["finance", "bills"]
    assert t2_after is not None and t2_after["tags"] == ["finance"]
    # Deleted task untouched
    assert t_del_after is not None and t_del_after["tags"] == ["money"]

    # Delete legacy removes from completed task too
    del_res = engine.delete_tag("legacy", actor="Alice")
    assert del_res["updated_tasks"] == 1
    t3_after = engine.get_task(t3["id"])
    assert t3_after is not None and t3_after["tags"] == []


def test_project_tags_defer_due_and_repeat_validation(engine: HouseholdEngine) -> None:
    import pytest

    # Scheduled repeat requires due_at
    with pytest.raises(ValueError, match="require a due date"):
        engine.create_project(
            "Quarterly Review",
            scope="Shared",
            recurrence={"frequency": "monthly", "interval": 3, "mode": "schedule"},
        )

    proj = engine.create_project(
        "Finance",
        scope="Shared",
        tags=["#Finance", "admin"],
        due_at="2027-01-10",
        defer_until="2099-01-01",
    )
    assert proj["tags"] == ["finance", "admin"]
    assert proj["due_at"] == "2027-01-10"
    assert proj["defer_until"] == "2099-01-01"

    child = engine.create_task(
        "Reconcile accounts",
        project_id=proj["id"],
        scope="Shared",
        tags=["bank"],
        due_at="2027-01-15",
    )
    # Effective tags = union(own, project)
    assert child["own_tags"] == ["bank"]
    assert child["project_tags"] == ["finance", "admin"]
    assert child["tags"] == ["bank", "finance", "admin"]
    # Inherited tag works with list_tasks(tag=...)
    assert [t["id"] for t in engine.list_tasks(tag="finance")] == [child["id"]]
    # Project defer creates synthetic defer blocker
    assert child["is_actionable"] is False
    assert any(b.get("source") == "project" and b["dep_type"] == "defer" for b in child["blockers"])
    # Due after project deadline produces warning
    assert any("project deadline" in w for w in child["constraint_warnings"])

    # Validation: repeating project <-> non-repeating children
    rep_proj = engine.create_project(
        "Annual Taxes",
        scope="Shared",
        due_at="2027-04-15",
        recurrence={"frequency": "yearly", "interval": 1, "mode": "schedule"},
    )
    with pytest.raises(ValueError, match="repeating project"):
        engine.create_task(
            "Gather W-2",
            project_id=rep_proj["id"],
            recurrence={"frequency": "yearly", "interval": 1, "mode": "schedule"},
        )
    plain_proj = engine.create_project("House", scope="Shared", due_at="2027-06-01")
    engine.create_task(
        "Change filter",
        project_id=plain_proj["id"],
        recurrence={"frequency": "monthly", "interval": 1, "mode": "schedule"},
    )
    with pytest.raises(ValueError, match="Clear it before making this project repeat"):
        engine.update_project(
            plain_proj["id"],
            recurrence={"frequency": "yearly", "interval": 1, "mode": "schedule"},
        )


def test_repeating_project_roll_in_place_and_whole_project_undo(engine: HouseholdEngine) -> None:
    proj = engine.create_project(
        "Monthly Close",
        scope="Shared",
        due_at="2026-12-31",
        recurrence={"frequency": "monthly", "interval": 1, "mode": "schedule", "lead_days": 5},
        tags=["finance"],
    )
    step1 = engine.create_task(
        "Download statements",
        project_id=proj["id"],
        scope="Shared",
        due_at="2026-12-28",
        checklist=["Checking", "Credit card"],
        metadata={"remind_at": "2026-12-28T09:00", "reminded_at": "2026-12-28T09:01:00Z"},
    )
    step2 = engine.create_task(
        "Reconcile ledger",
        project_id=proj["id"],
        scope="Shared",
        due_at="2026-12-30",
    )
    dep = engine.add_dependency(step2["id"], "task", target_task_id=step1["id"])
    # Check off one checklist item on step1
    engine.apply_checklist_ops(step1["id"], [{"op": "set_done", "text": "Checking", "done": True}])

    # Completing step1 does NOT roll the project yet
    r1 = engine.complete_task(step1["id"], as_of=datetime(2026, 12, 31, 12, 0, tzinfo=timezone.utc))
    assert not r1.get("project_rolled_in_place")

    # Completing step2 (last open child) rolls the whole project forward!
    r2 = engine.complete_task(step2["id"], as_of=datetime(2026, 12, 31, 12, 0, tzinfo=timezone.utc))
    assert r2.get("project_rolled_in_place") is True
    assert r2.get("project_roll_id")

    p_after = engine.get_project(proj["id"])
    assert p_after is not None
    assert p_after["due_at"] == "2027-01-31"
    assert p_after["defer_until"] == "2027-01-26"

    s1_after = engine.get_task(step1["id"])
    s2_after = engine.get_task(step2["id"])
    assert s1_after is not None and s1_after["status"] == "todo"
    assert s1_after["due_at"] == "2027-01-28"
    assert s1_after["reminded_at"] is None
    assert all(not i["done"] for i in s1_after["metadata"]["checklist"])
    assert s2_after is not None and s2_after["status"] == "todo"
    assert s2_after["due_at"] == "2027-01-30"
    # Intra-project dep re-armed -> step2 blocked on step1 again
    assert any(b["id"] == dep["id"] and b["status"] == "pending" for b in s2_after["blockers"])

    # Undo via reopen_task on step2 restores the whole project roll
    undo = engine.reopen_task(step2["id"])
    assert undo["rolled_back"] is True
    p_undone = engine.get_project(proj["id"])
    assert p_undone is not None
    assert p_undone["due_at"] == "2026-12-31"
    assert p_undone["defer_until"] is None
    s1_undone = engine.get_task(step1["id"])
    s2_undone = engine.get_task(step2["id"])
    assert s1_undone is not None and s1_undone["status"] == "done"
    assert s1_undone["due_at"] == "2026-12-28"
    assert s1_undone["reminded_at"] == "2026-12-28T09:01:00Z"
    assert s2_undone is not None and s2_undone["status"] == "todo"
    assert s2_undone["due_at"] == "2026-12-30"


def test_explode_checklist_repeating_task_preserves_schedule_and_checked_items(
    engine: HouseholdEngine,
) -> None:
    t = engine.create_task(
        "Trip prep",
        scope="Shared",
        due_at="2027-05-10",
        defer_until="2027-05-01",
        recurrence={"frequency": "yearly", "interval": 1, "mode": "schedule"},
        tags=["travel"],
        checklist=[{"text": "Book flights", "done": True}, {"text": "Pack bags", "done": False}],
        checklist_ordered=True,
    )
    res = engine.explode_checklist(t["id"], actor="Alice")
    proj = res["project"]
    assert proj["due_at"] == "2027-05-10"
    assert proj["defer_until"] == "2027-05-01"
    assert proj["recurrence"]["frequency"] == "yearly"
    assert proj["tags"] == ["travel"]
    tasks = engine.list_tasks(project_id=proj["id"])
    by_title = {x["title"]: x for x in tasks}
    assert set(by_title) == {"Book flights", "Pack bags"}
    assert by_title["Book flights"]["status"] == "done"
    assert by_title["Pack bags"]["status"] == "todo"


def test_project_blockers_inheritance_cycles_and_lossless_explode(
    engine: HouseholdEngine,
) -> None:
    import pytest

    gate = engine.create_task("Rung 1 Gate", scope="Shared")
    p = engine.create_project("Rung 2 Effort", scope="Shared")
    c1 = engine.create_task("Step A", project_id=p["id"], scope="Shared")

    # Project blocked on task -> child inherits blocker
    dep = engine.add_project_dependency(p["id"], "task", target_task_id=gate["id"])
    p_loaded = engine.get_project(p["id"])
    assert p_loaded is not None and p_loaded["is_blocked"] is True
    c1_loaded = engine.get_task(c1["id"])
    assert c1_loaded is not None and c1_loaded["is_actionable"] is False
    assert any(b.get("source") == "project" and b["id"] == dep["id"] for b in c1_loaded["blockers"])

    # New child added later also inherits project blocker
    c2 = engine.create_task("Step B", project_id=p["id"], scope="Shared")
    assert c2["is_actionable"] is False

    # Cycle protection: project cannot depend on its own child task
    with pytest.raises(ValueError, match="own tasks"):
        engine.add_project_dependency(p["id"], "task", target_task_id=c1["id"])

    # Cycle protection: task inside P cannot be depended on by something P waits on
    with pytest.raises(ValueError, match="cycle"):
        engine.add_dependency(gate["id"], "task", target_task_id=c1["id"])

    # Completing gate unblocks project and all children
    engine.complete_task(gate["id"])
    p_unblocked = engine.get_project(p["id"])
    assert p_unblocked is not None and p_unblocked["is_blocked"] is False
    c1_after = engine.get_task(c1["id"])
    assert c1_after is not None and c1_after["is_actionable"] is True

    # Task waiting on a project is satisfied when project is marked completed
    downstream = engine.create_task("Rung 3 Start", scope="Shared")
    engine.add_dependency(downstream["id"], "project", target_project_id=p["id"])
    d_before = engine.get_task(downstream["id"])
    assert d_before is not None and d_before["is_actionable"] is False
    engine.update_project(p["id"], status="completed", complete_open_tasks=True)
    d_after = engine.get_task(downstream["id"])
    assert d_after is not None and d_after["is_actionable"] is True

    # Lossless explode_checklist moves upstream blockers to project and re-points downstream to project
    up = engine.create_task("Upstream prereq", scope="Shared")
    mid = engine.create_task("Mid checklist", scope="Shared", checklist=["One", "Two"])
    down = engine.create_task("Downstream gate", scope="Shared")
    engine.add_dependency(mid["id"], "task", target_task_id=up["id"])
    engine.add_dependency(down["id"], "task", target_task_id=mid["id"])
    exploded = engine.explode_checklist(mid["id"])
    new_pid = exploded["project"]["id"]
    new_proj = engine.get_project(new_pid)
    assert new_proj is not None and new_proj["is_blocked"] is True
    for child in engine.list_tasks(project_id=new_pid):
        assert child["is_actionable"] is False
    down_after = engine.get_task(down["id"])
    assert down_after is not None and down_after["is_actionable"] is False
    assert any(
        b["dep_type"] == "project" and b["target_project_id"] == new_pid
        for b in down_after["blockers"]
    )
    engine.complete_task(up["id"])
    engine.update_project(new_pid, status="completed", complete_open_tasks=True)
    down_done = engine.get_task(down["id"])
    assert down_done is not None and down_done["is_actionable"] is True


def test_clear_past_defer_dates_tasks_projects_and_boundaries(engine: HouseholdEngine) -> None:
    t_past = engine.create_task("Past defer", scope="Alice", defer_until="2026-12-24")
    t_today = engine.create_task("Today defer", scope="Alice", defer_until="2026-12-31")
    t_future = engine.create_task("Future defer", scope="Alice", defer_until="2027-01-05")
    t_done = engine.create_task("Done past defer", scope="Alice", defer_until="2026-12-20")
    engine.complete_task(t_done["id"])

    p_past = engine.create_project("Past proj", scope="Alice", defer_until="2026-12-24")
    p_today = engine.create_project("Today proj", scope="Alice", defer_until="2026-12-31")
    p_done = engine.create_project("Done proj", scope="Alice", defer_until="2026-12-20")
    engine.update_project(p_done["id"], status="completed")

    # 2026-12-31 16:00 UTC (08:00 PST in America/Los_Angeles)
    now = datetime(2026, 12, 31, 16, 0, tzinfo=timezone.utc)

    dry = engine.clear_past_defer_dates(as_of=now, dry_run=True)
    assert dry["cleared_tasks"] == [t_past["id"]]
    assert dry["cleared_projects"] == [p_past["id"]]
    assert engine.get_task(t_past["id"])["defer_until"] == "2026-12-24"  # type: ignore[index]
    assert engine.get_project(p_past["id"])["defer_until"] == "2026-12-24"  # type: ignore[index]

    res = engine.clear_past_defer_dates(as_of=now)
    assert res["cleared_task_count"] == 1
    assert res["cleared_project_count"] == 1
    assert engine.get_task(t_past["id"])["defer_until"] is None  # type: ignore[index]
    assert engine.get_task(t_today["id"])["defer_until"] == "2026-12-31"  # type: ignore[index]
    assert engine.get_task(t_future["id"])["defer_until"] == "2027-01-05"  # type: ignore[index]
    assert engine.get_task(t_done["id"])["defer_until"] == "2026-12-20"  # type: ignore[index]
    assert engine.get_project(p_past["id"])["defer_until"] is None  # type: ignore[index]
    assert engine.get_project(p_today["id"])["defer_until"] == "2026-12-31"  # type: ignore[index]
    assert engine.get_project(p_done["id"])["defer_until"] == "2026-12-20"  # type: ignore[index]

    # Idempotent on second run
    again = engine.clear_past_defer_dates(as_of=now)
    assert again["cleared_task_count"] == 0
    assert again["cleared_project_count"] == 0


def test_clear_past_defer_dates_respects_scope_timezone(engine: HouseholdEngine) -> None:
    engine.set_timezone("America/Los_Angeles", scope="Alice")  # UTC-8
    engine.set_timezone("Europe/Paris", scope="Bob")  # UTC+1

    t_alice = engine.create_task("LA task", scope="Alice", defer_until="2026-12-31")
    t_bob = engine.create_task("Paris task", scope="Bob", defer_until="2026-12-31")

    # 2026-12-31 23:30 UTC -> 2026-12-31 15:30 in LA (today), 2027-01-01 00:30 in Paris (past)
    now = datetime(2026, 12, 31, 23, 30, tzinfo=timezone.utc)
    res = engine.clear_past_defer_dates(as_of=now)
    assert res["cleared_tasks"] == [t_bob["id"]]
    assert engine.get_task(t_alice["id"])["defer_until"] == "2026-12-31"  # type: ignore[index]
    assert engine.get_task(t_bob["id"])["defer_until"] is None  # type: ignore[index]


def test_migration_v10_rebuilds_dependencies_table(tmp_path: Path) -> None:
    from household.db import connect, init_db

    db_path = tmp_path / "legacy_v9.db"
    init_db(db_path)
    conn = connect(db_path)
    try:
        with conn:
            conn.execute("DROP TABLE dependencies")
            conn.execute(
                """
                CREATE TABLE dependencies (
                    id TEXT PRIMARY KEY,
                    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
                    dep_type TEXT NOT NULL,
                    target_task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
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
            conn.execute("DELETE FROM schema_migrations")
            conn.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (9, '2026-01-01T00:00:00Z')"
            )
    finally:
        conn.close()

    init_db(db_path)
    conn = connect(db_path)
    try:
        cols = {r["name"] for r in conn.execute("PRAGMA table_info(dependencies)").fetchall()}
        assert "project_id" in cols and "target_project_id" in cols
        assert conn.execute("SELECT MAX(version) AS v FROM schema_migrations").fetchone()["v"] == 10
    finally:
        conn.close()

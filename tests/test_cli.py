"""CLI tests for hh task/checklist commands."""

from __future__ import annotations

import json
from pathlib import Path

from household.cli import main


def test_cli_task_add_with_items_and_notes_and_checklist_commands(
    tmp_path: Path, capsys: object
) -> None:
    db = str(tmp_path / "cli_test.db")

    # Create task with --item (repeatable) and --notes
    rc = main(
        [
            "--db",
            db,
            "--json",
            "task",
            "add",
            "Hardware Store",
            "--notes",
            "Use 10% coupon",
            "--item",
            "Wood screws",
            "--item",
            "Painter tape",
        ]
    )
    assert rc == 0
    created = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    tid = created["id"]
    assert created["metadata"]["notes"] == "Use 10% coupon"
    assert [i["text"] for i in created["metadata"]["checklist"]] == [
        "Wood screws",
        "Painter tape",
    ]

    # Add another item via `hh checklist add`
    assert main(["--db", db, "--json", "checklist", "add", tid, "Sandpaper"]) == 0
    capsys.readouterr()  # type: ignore[attr-defined]

    # Check off by text via `hh checklist check`
    assert main(["--db", db, "--json", "checklist", "check", tid, "Wood screws"]) == 0
    checked = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    by_text = {i["text"]: i["done"] for i in checked["metadata"]["checklist"]}
    assert by_text == {"Wood screws": True, "Painter tape": False, "Sandpaper": False}

    # Uncheck, remove, and clear-checked
    assert main(["--db", db, "--json", "checklist", "rm", tid, "Painter tape"]) == 0
    capsys.readouterr()  # type: ignore[attr-defined]
    assert main(["--db", db, "--json", "checklist", "clear-checked", tid]) == 0
    final = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert [i["text"] for i in final["metadata"]["checklist"]] == ["Sandpaper"]


def test_cli_trash_list_restore_and_empty(tmp_path: Path, capsys: object) -> None:
    db = str(tmp_path / "cli_trash.db")
    assert main(["--db", db, "--json", "task", "add", "Temporary Errand"]) == 0
    tid = json.loads(capsys.readouterr().out)["id"]  # type: ignore[attr-defined]

    # Soft-delete moves to Trash
    assert main(["--db", db, "--json", "task", "delete", tid]) == 0
    assert json.loads(capsys.readouterr().out)["trashed"] is True  # type: ignore[attr-defined]

    assert main(["--db", db, "--json", "trash", "list"]) == 0
    trash = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert [t["id"] for t in trash["tasks"]] == [tid]

    # Restore brings it back
    assert main(["--db", db, "--json", "trash", "restore", tid]) == 0
    assert json.loads(capsys.readouterr().out)["restored"] is True  # type: ignore[attr-defined]

    # Soft-delete again and empty Trash
    assert main(["--db", db, "--json", "task", "delete", tid]) == 0
    capsys.readouterr()  # type: ignore[attr-defined]
    assert main(["--db", db, "--json", "trash", "empty"]) == 0
    emptied = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert emptied["deleted_tasks"] == 1


def test_cli_activity_command(tmp_path: Path, capsys: object) -> None:
    db = str(tmp_path / "cli_act.db")
    assert main(["--db", db, "--json", "task", "add", "Audit check"]) == 0
    capsys.readouterr()  # type: ignore[attr-defined]
    assert main(["--db", db, "--json", "activity", "--limit", "5"]) == 0
    events = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert len(events) >= 1
    assert events[0]["action"] == "created"


def test_cli_ordered_checklist_flag_and_mode(tmp_path: Path, capsys: object) -> None:
    db = str(tmp_path / "cli_ordered.db")
    assert (
        main(
            [
                "--db",
                db,
                "--json",
                "task",
                "add",
                "Deploy steps",
                "--item",
                "Run tests",
                "--item",
                "Push release",
                "--ordered",
            ]
        )
        == 0
    )
    created = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    tid = created["id"]
    assert created["metadata"]["checklist_ordered"] is True

    assert main(["--db", db, "--json", "checklist", "mode", tid, "unordered"]) == 0
    unord = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert unord["metadata"]["checklist_ordered"] is False

    assert main(["--db", db, "--json", "checklist", "mode", tid, "ordered"]) == 0
    reord = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert reord["metadata"]["checklist_ordered"] is True


def test_cli_task_tags_add_filter_and_clear(tmp_path: Path, capsys: object) -> None:
    db = str(tmp_path / "cli_tags.db")
    assert (
        main(
            [
                "--db",
                db,
                "--json",
                "task",
                "add",
                "Package installer",
                "--tag",
                "#Distribute",
                "--tag",
                "macmini",
            ]
        )
        == 0
    )
    created = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    tid = created["id"]
    assert created["tags"] == ["distribute", "macmini"]

    assert main(["--db", db, "--json", "next", "--tag", "distribute"]) == 0
    nxt = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert [t["id"] for t in nxt] == [tid]

    assert main(["--db", db, "--json", "task", "update", tid, "--tag", "none"]) == 0
    cleared = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert cleared["tags"] == []


def test_cli_init_noninteractive_dry_run_and_idempotent(tmp_path: Path, capsys: object) -> None:
    from household.init_wizard import render_launchagent_plist, run_init_wizard

    # 1. Dry run writes nothing
    dry_home = tmp_path / "dry_home"
    rc_dry = main(
        [
            "--json",
            "init",
            "--home",
            str(dry_home),
            "--members",
            "Alice, Bob",
            "--timezone",
            "America/Los_Angeles",
            "--dry-run",
        ]
    )
    assert rc_dry == 0
    dry_res = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert dry_res["dry_run"] is True
    assert not (dry_home / "data").exists()

    # 2. Live non-interactive init creates config, DB, timezone, and VAPID keys
    live_home = tmp_path / "live_home"
    rc = main(
        [
            "--json",
            "init",
            "--home",
            str(live_home),
            "--members",
            "Alice, Bob, Shared",
            "--admin",
            "Bob",
            "--timezone",
            "America/New_York",
            "--vapid-subject",
            "https://home.example.ts.net",
        ]
    )
    assert rc == 0
    res = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert res["config"] == {"members": ["Alice", "Bob"], "admin": "Bob"}
    assert res["timezone"] == "America/New_York"
    assert (live_home / "data" / "household_config.json").exists()
    assert (live_home / "data" / "household.db").exists()
    vapid_data = json.loads((live_home / "data" / "vapid_keys.json").read_text(encoding="utf-8"))
    assert vapid_data["subject"] == "https://home.example.ts.net"
    assert any("openclaw mcp set household" in c for c in res["service_commands"])
    assert any("Morning briefing" in c for c in res["service_commands"])

    # 3. Interactive mode + idempotent re-run preserves existing VAPID keys
    orig_priv = vapid_data["private_pem"]
    answers = iter(["", "", "America/New_York", ""])
    re_res = run_init_wizard(
        home_dir=live_home,
        input_fn=lambda _prompt: next(answers),
    )
    assert re_res["config"] == {"members": ["Alice", "Bob"], "admin": "Bob"}
    vapid_after = json.loads((live_home / "data" / "vapid_keys.json").read_text(encoding="utf-8"))
    assert vapid_after["private_pem"] == orig_priv

    # 4. LaunchAgent plist rendering substitutes {{REPO_DIR}} and {{HOME}}
    plist_xml = render_launchagent_plist(live_home, user_home=tmp_path / "fakehome")
    assert "{{REPO_DIR}}" not in plist_xml
    assert "{{HOME}}" not in plist_xml
    assert str(live_home.resolve()) in plist_xml


def test_sqlite_backup_rotation_and_restore_cli(tmp_path: Path, capsys: object) -> None:
    from datetime import datetime, timedelta, timezone

    from household.backup import list_backups, run_backup
    from household.engine import HouseholdEngine

    db_path = tmp_path / "household.db"
    bdir = tmp_path / "backups"
    engine = HouseholdEngine(db_path=db_path)
    t1 = engine.create_task("Important task", scope="Alice")

    # Take 5 backups with keep=3 -> oldest 2 rotated away
    base = datetime(2026, 12, 1, 4, 0, tzinfo=timezone.utc)
    for i in range(5):
        res = run_backup(
            db_path=db_path,
            backup_dir=bdir,
            keep=3,
            now=base + timedelta(days=i),
        )
        assert res["integrity"] == "ok"
    snaps = list_backups(db_path=db_path, backup_dir=bdir)
    assert len(snaps) == 3
    assert [s["name"] for s in snaps] == [
        "household-2026-12-05-040000.db",
        "household-2026-12-04-040000.db",
        "household-2026-12-03-040000.db",
    ]

    # CLI backup run + list
    assert main(["--db", str(db_path), "--json", "backup", "run", "--keep", "3"]) == 0
    cli_run = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert cli_run["integrity"] == "ok"
    assert cli_run["total_backups"] == 3

    assert main(["--db", str(db_path), "--json", "backup", "list"]) == 0
    cli_list = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert len(cli_list) == 3

    # Permanently delete task, then restore from snapshot via CLI -> task is back!
    engine.delete_task(t1["id"], permanent=True)
    assert engine.get_task(t1["id"]) is None

    assert (
        main(
            [
                "--db",
                str(db_path),
                "--json",
                "backup",
                "restore",
                cli_run["backup_path"],
            ]
        )
        == 0
    )
    restored = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert restored["integrity"] == "ok"
    assert restored["safety_backup"] is not None
    assert engine.get_task(t1["id"]) is not None
    assert engine.get_task(t1["id"])["title"] == "Important task"  # type: ignore[index]


def test_systemd_unit_render_and_cross_platform_web_degradation(
    tmp_path: Path, monkeypatch: object, capsys: object
) -> None:
    from household.init_wizard import build_service_commands, render_systemd_unit

    unit_text = render_systemd_unit(tmp_path / "hh-repo", user_home=tmp_path / "home")
    assert "{{REPO_DIR}}" not in unit_text
    assert "{{HOME}}" not in unit_text
    assert f"ExecStart={(tmp_path / 'hh-repo').resolve()}/.venv/bin/hh-web" in unit_text
    assert "WantedBy=default.target" in unit_text

    linux_cmds = build_service_commands(tmp_path / "hh-repo", platform="linux")
    assert "systemd" in linux_cmds[0]["label"].lower()

    win_cmds = build_service_commands(tmp_path / "hh-repo", platform="win32")
    assert "hh-web" in win_cmds[0]["shell"]

    # On unsupported platforms (e.g., win32), `hh web start` degrades cleanly without crashing
    monkeypatch.setattr("household.cli.sys.platform", "win32")  # type: ignore[attr-defined]
    rc = main(["--db", str(tmp_path / "plat.db"), "web", "start"])
    assert rc == 1
    err = capsys.readouterr().err  # type: ignore[attr-defined]
    assert "supported on macOS (launchd) and Linux (systemd)" in err


def test_cli_skill_markdown_json_and_uninitialized_config(
    tmp_path: Path, monkeypatch: object, capsys: object
) -> None:
    import argparse

    from household.cli import build_parser

    # Collect every top-level subcommand registered in the CLI parser
    parser = build_parser()
    sub_actions = [
        a for a in parser._actions if isinstance(a, argparse._SubParsersAction)
    ]
    assert len(sub_actions) == 1
    expected_commands = set(sub_actions[0].choices.keys())

    # 1. Markdown output with configured household (from autouse conftest fixture)
    unused_db = tmp_path / "should_not_exist.db"
    rc = main(["--db", str(unused_db), "skill"])
    assert rc == 0
    assert not unused_db.exists()
    md = capsys.readouterr().out  # type: ignore[attr-defined]
    assert md.startswith("---\nname: household\n")
    assert "## Household Scopes & Sender Attribution" in md
    assert "Alice, Bob" in md
    for cmd in expected_commands:
        assert f"### `hh {cmd}`" in md

    # 2. JSON output
    rc_json = main(["--db", str(unused_db), "--json", "skill"])
    assert rc_json == 0
    assert not unused_db.exists()
    payload = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert payload["name"] == "household"
    assert set(payload["commands"].keys()) == expected_commands
    assert payload["runtime_config"]["members"] == ["Alice", "Bob"]
    assert payload["runtime_config"]["admin"] == "Alice"
    assert len(payload["zero_llm_cron_jobs"]) == 4

    # 3. Graceful degradation when household_config.json does not exist
    monkeypatch.setenv("HOUSEHOLD_CONFIG_PATH", str(tmp_path / "missing_config.json"))  # type: ignore[attr-defined]
    assert main(["skill"]) == 0
    md_uninit = capsys.readouterr().out  # type: ignore[attr-defined]
    assert "Not initialized yet" in md_uninit

    assert main(["--json", "skill"]) == 0
    payload_uninit = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert payload_uninit["runtime_config"] is None

    # 4. --api introspects live HouseholdEngine method signatures without creating a DB
    assert main(["--db", str(unused_db), "skill", "--api"]) == 0
    assert not unused_db.exists()
    api_md = capsys.readouterr().out  # type: ignore[attr-defined]
    assert "HouseholdEngine" in api_md
    assert "create_task(" in api_md
    assert "move_project_scope(" in api_md

    assert main(["--db", str(unused_db), "--json", "skill", "--api"]) == 0
    api_json = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    method_names = {m["name"] for m in api_json["methods"]}
    assert {"create_project", "create_task", "update_task", "complete_task"}.issubset(method_names)


def test_cli_web_auth_enable_rotate_disable_status(
    tmp_path: Path, capsys: object, monkeypatch: object
) -> None:
    auth_file = tmp_path / "web_auth.json"
    monkeypatch.setenv("HOUSEHOLD_AUTH_PATH", str(auth_file))  # type: ignore[attr-defined]

    # Initially disabled
    assert main(["--json", "web", "auth", "status"]) == 0
    st0 = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert st0["enabled"] is False

    # Enable with --trust-tailnet
    assert main(["--json", "web", "auth", "enable", "--trust-tailnet"]) == 0
    en = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert en["enabled"] is True
    assert en["trust_tailnet"] is True
    assert len(en["passphrase"]) >= 16
    assert auth_file.exists()

    # Rotate with custom passphrase and --no-trust-tailnet
    assert main(["--json", "web", "auth", "rotate", "--passphrase", "my-new-secret-99", "--no-trust-tailnet"]) == 0
    rot = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert rot["enabled"] is True
    assert rot["trust_tailnet"] is False
    assert rot["passphrase"] == "my-new-secret-99"

    # Disable
    assert main(["--json", "web", "auth", "disable"]) == 0
    dis = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert dis["enabled"] is False


def test_backup_restore_works_when_live_db_is_corrupt(tmp_path: Path) -> None:
    db_file = tmp_path / "live.db"
    bak_dir = tmp_path / "backups"
    assert main(["--db", str(db_file), "--json", "project", "add", "Keep Me", "--scope", "Shared"]) == 0
    assert main(["--db", str(db_file), "--json", "backup", "run", "--dir", str(bak_dir)]) == 0
    backups = sorted(bak_dir.glob("household-*.db"))
    assert len(backups) == 1

    # Corrupt live DB so HouseholdEngine(db_path=db_file) would crash
    db_file.write_bytes(b"not a sqlite database at all")
    rc = main(
        [
            "--db",
            str(db_file),
            "--json",
            "backup",
            "restore",
            str(backups[0]),
            "--no-safety-backup",
        ]
    )
    assert rc == 0
    assert main(["--db", str(db_file), "--json", "project", "list"]) == 0


def test_skill_manifest_covers_all_cli_commands() -> None:
    import argparse

    from household.cli import build_parser
    from household.skill import build_skill_data

    parser = build_parser()
    sub_action = next(
        a for a in parser._actions if isinstance(a, argparse._SubParsersAction)
    )
    cli_commands = set(sub_action.choices.keys())
    skill_commands = set(build_skill_data()["commands"].keys())
    assert cli_commands <= skill_commands, f"Missing from hh skill: {sorted(cli_commands - skill_commands)}"











def test_cli_task_list_no_project_filter(tmp_path: Path, capsys: object) -> None:
    db = str(tmp_path / "cli_no_proj.db")
    assert main(["--db", db, "--json", "project", "add", "Tax Prep"]) == 0
    proj = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]

    assert main(["--db", db, "--json", "task", "add", "Find W-2", "--project", proj["id"]]) == 0
    _ = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]

    assert main(["--db", db, "--json", "task", "add", "Water plants"]) == 0
    standalone = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]

    assert main(["--db", db, "--json", "task", "list", "--no-project"]) == 0
    by_flag = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert [t["id"] for t in by_flag] == [standalone["id"]]

    assert main(["--db", db, "--json", "task", "list", "--project", "none"]) == 0
    by_arg = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert [t["id"] for t in by_arg] == [standalone["id"]]


def test_cli_tag_list_rename_and_delete(tmp_path: Path, capsys: object) -> None:
    db = str(tmp_path / "cli_tag_mgr.db")
    assert main(["--db", db, "--json", "task", "add", "Pay rent", "--tag", "money"]) == 0
    _ = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert main(["--db", db, "--json", "task", "add", "Review 401k", "--tag", "finance"]) == 0
    _ = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]

    assert main(["--db", db, "--json", "tag", "list", "--sort", "alpha"]) == 0
    tags = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert [t["tag"] for t in tags] == ["finance", "money"]

    assert main(["--db", db, "--json", "tag", "rename", "money", "finance"]) == 0
    ren = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert ren["updated_tasks"] == 1

    assert main(["--db", db, "--json", "tag", "delete", "finance"]) == 0
    dele = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert dele["updated_tasks"] == 2


def test_cli_export_single_project_clean(tmp_path: Path, capsys: object) -> None:
    db = str(tmp_path / "cli_export.db")
    assert main(["--db", db, "--json", "project", "add", "Grocery List", "--status", "list"]) == 0
    proj = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]

    assert main(["--db", db, "--json", "task", "add", "Apples", "--project", proj["id"]]) == 0
    t1 = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert main(["--db", db, "--json", "task", "add", "Milk", "--project", proj["id"]]) == 0
    t2 = json.loads(capsys.readouterr().out)  # type: ignore[attr-defined]
    assert main(["--db", db, "--json", "task", "done", t2["id"]]) == 0
    _ = capsys.readouterr()  # type: ignore[attr-defined]

    assert main(["--db", db, "export", "--project", proj["id"], "--clean", "--no-completed"]) == 0
    out = capsys.readouterr().out  # type: ignore[attr-defined]
    assert out.startswith("# Grocery List\n")
    assert "- [ ] **Apples**" in out
    assert "Milk" not in out
    assert t1["id"] not in out
    assert proj["id"] not in out


"""Command-line interface (`hh`) for Household Agent."""

from __future__ import annotations

import argparse
from collections import deque
import json
import os
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path
from typing import Any

from household.auth import (
    disable_web_auth,
    enable_web_auth,
    get_web_auth_status,
    rotate_web_auth,
    create_api_token,
    list_api_tokens,
    revoke_api_token,
)
from household.backup import DEFAULT_KEEP, list_backups, restore_backup, run_backup
from household.config import SHARED_SCOPE, get_members, get_project_root
from household.engine import HouseholdEngine
from household.exporter import ExportOptions, export_all_markdown, render_project_md
from household.gmail_client import (
    ReadOnlyGmailClient,
    get_gmail_token_path,
    list_connected_gmail_members,
)
from household.init_wizard import (
    render_launchagent_plist,
    render_systemd_unit,
    run_init_wizard,
)
from household.monitor import (
    DEFAULT_INBOX_SCAN_QUERY,
    DEFAULT_INBOX_SCAN_TAG,
    check_morning_briefings,
    run_default_email_monitor,
    run_default_inbox_scan,
    run_default_reminder_monitor,
    run_monitor_loop,
)
from household.notifications import NotificationService
from household.presence import (
    add_geofency_forward,
    get_geofency_status,
    list_geofency_forwards,
    list_presence,
    remove_geofency_forward,
    revoke_geofency_token,
    set_geofency_token,
)
from household.skill import (
    build_engine_api_summary,
    build_skill_data,
    render_engine_api_markdown,
    render_skill_markdown,
)


def _parse_kv_metadata(items: list[str] | None) -> dict[str, Any] | None:
    if not items:
        return None
    result: dict[str, Any] = {}
    for item in items:
        if "=" not in item:
            raise ValueError(f"Metadata must be key=value, got: {item}")
        k, v = item.split("=", 1)
        result[k.strip()] = v.strip()
    return result


def _print_output(data: Any, *, as_json: bool) -> None:
    if as_json:
        print(json.dumps(data, indent=2))
        return
    if isinstance(data, list):
        if not data:
            print("(none)")
            return
        for item in data:
            _print_item(item)
    elif isinstance(data, dict):
        _print_item(data)
    else:
        print(data)


def _print_item(item: dict[str, Any]) -> None:
    if "is_actionable" in item:
        proj = f" [{item.get('project_title') or item['project_id']}]" if item.get("project_id") else ""
        due = f" due:{item['due_at']}" if item.get("due_at") else ""
        prio = item.get("effective_priority", "medium").upper()
        state = "NEXT" if item["is_actionable"] else item["status"].upper()
        if item["status"] == "on_hold":
            state = "ON HOLD"
        elif item["status"] in ("todo", "in_progress") and not item["is_actionable"]:
            state = "BLOCKED"
        print(f"{item['id']} | {state:7} | {prio:6} | {item['scope']:6} | {item['title']}{proj}{due}")
        for b in item.get("blockers", []):
            bid = f" ({b['id']})" if b.get("id") else ""
            print(f"    ↳ blocked [{b['dep_type']}]{bid}: {b['description']}")
        for w in item.get("constraint_warnings", []):
            print(f"    ⚠ {w}")
    elif "dep_type" in item:
        print(
            f"{item['id']} | {item['dep_type']:8} | {item['status']:9} | "
            f"task={item['task_id']} | {item['description']}"
        )
    elif "id" in item and "title" in item:
        print(f"{item['id']} | {item['status']:9} | {item['scope']:6} | {item['title']}")
    else:
        print(json.dumps(item, indent=2))


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="hh",
        description="Household Agent CLI (projects, tasks, dependencies, Markdown export)",
    )
    parser.add_argument("--db", help="Override SQLite database path")
    parser.add_argument("--json", action="store_true", help="Output JSON")
    parser.add_argument("--actor", default=SHARED_SCOPE, help="Actor name for activity log (defaults to Shared)")

    sub = parser.add_subparsers(dest="command", required=True)

    # hh init
    p_init = sub.add_parser("init", help="Interactive onboarding wizard (config, DB, VAPID keys, service setup)")
    p_init.add_argument("--home", dest="home_dir", help="Target Household directory (defaults to HOUSEHOLD_HOME or repo root)")
    p_init.add_argument("--members", help="Comma-separated household member names (e.g. 'Alice,Bob')")
    p_init.add_argument("--admin", help="Admin member for system alerts (defaults to first member)")
    p_init.add_argument("--timezone", dest="timezone_name", help="Default IANA timezone (e.g. America/Los_Angeles)")
    p_init.add_argument("--vapid-subject", help="Tailscale HTTPS URL for Web Push (e.g. https://host.tailnet.ts.net)")
    p_init.add_argument("--force", action="store_true", help="Overwrite existing household_config.json")
    p_init.add_argument("--dry-run", action="store_true", help="Preview actions without writing files or running commands")
    p_init.add_argument("--install-services", action="store_true", help="Also install/register LaunchAgent, Tailscale serve, and OpenClaw MCP/crons")
    p_init.add_argument("--non-interactive", action="store_true", help="Fail instead of prompting for missing values")

    # hh next
    p_next = sub.add_parser("next", help="Show unblocked Next Actions")
    p_next.add_argument("--scope", help="Filter by scope (member name or Shared)")
    p_next.add_argument("--include-shared", action="store_true", help="Include Shared tasks when filtering by person")
    p_next.add_argument("--project", help="Filter by project ID")
    p_next.add_argument("--tag", help="Filter by tag slug (e.g. distribute or #distribute)")

    # hh project ...
    p_proj = sub.add_parser("project", help="Manage projects")
    proj_sub = p_proj.add_subparsers(dest="subcommand", required=True)

    p_proj_add = proj_sub.add_parser("add", help="Create a project")
    p_proj_add.add_argument("title")
    p_proj_add.add_argument("--scope", default=None, help="Defaults to sender/actor scope (Shared if unspecified)")
    p_proj_add.add_argument("--description", default="")
    p_proj_add.add_argument("--status", default="active")
    p_proj_add.add_argument("--priority", default="medium", choices=["high", "medium", "low"])
    p_proj_add.add_argument("--due", dest="due_at", help="Optional project deadline (YYYY-MM-DD)")
    p_proj_add.add_argument("--defer", dest="defer_until", help="Optional project defer date (YYYY-MM-DD)")
    p_proj_add.add_argument("--repeat", choices=["daily", "weekly", "monthly", "yearly"])
    p_proj_add.add_argument("--repeat-interval", type=int, default=1)
    p_proj_add.add_argument("--repeat-mode", choices=["schedule", "after_completion"], default="schedule")
    p_proj_add.add_argument("--lead-days", type=int, default=0)
    p_proj_add.add_argument("--repeat-end", dest="repeat_end", help="Optional ISO end date (YYYY-MM-DD)")
    p_proj_add.add_argument("--tag", dest="tags", action="append", help="Tag slug (repeatable)")
    p_proj_add.add_argument("--id", dest="project_id")
    p_proj_add.add_argument("--meta", action="append", help="key=value metadata (repeatable)")

    p_proj_list = proj_sub.add_parser("list", help="List projects")
    p_proj_list.add_argument("--scope")
    p_proj_list.add_argument("--status")

    p_proj_show = proj_sub.add_parser("show", help="Show a project")
    p_proj_show.add_argument("project_id")

    p_proj_upd = proj_sub.add_parser("update", help="Update a project")
    p_proj_upd.add_argument("project_id")
    p_proj_upd.add_argument("--title")
    p_proj_upd.add_argument("--description")
    p_proj_upd.add_argument("--scope")
    p_proj_upd.add_argument("--status")
    p_proj_upd.add_argument("--priority", choices=["high", "medium", "low"])
    p_proj_upd.add_argument("--due", dest="due_at", help="ISO date (or 'none' to clear)")
    p_proj_upd.add_argument("--defer", dest="defer_until", help="ISO date (or 'none' to clear)")
    p_proj_upd.add_argument("--repeat", choices=["none", "daily", "weekly", "monthly", "yearly"])
    p_proj_upd.add_argument("--repeat-interval", type=int, default=1)
    p_proj_upd.add_argument("--repeat-mode", choices=["schedule", "after_completion"], default="schedule")
    p_proj_upd.add_argument("--lead-days", type=int, default=0)
    p_proj_upd.add_argument("--repeat-end", dest="repeat_end", help="Optional ISO end date (YYYY-MM-DD)")
    p_proj_upd.add_argument("--tag", dest="tags", action="append", help="Replace tags with these slug(s) (repeatable, or --tag none to clear)")
    p_proj_upd.add_argument("--meta", action="append", help="key=value metadata (repeatable)")

    p_proj_move = proj_sub.add_parser("move", help="Move a project to another scope")
    p_proj_move.add_argument("project_id")
    p_proj_move.add_argument("new_scope", help="Target scope (member name or Shared)")
    p_proj_move.add_argument(
        "--cascade",
        choices=["none", "matching", "all"],
        default="none",
        help="Also move open tasks: none (default), matching (same old scope), or all",
    )

    p_proj_del = proj_sub.add_parser("delete", help="Move a project to Trash (or --permanent to purge)")
    p_proj_del.add_argument("project_id")
    p_proj_del.add_argument("--delete-tasks", action="store_true", help="Also trash/delete all tasks in this project")
    p_proj_del.add_argument("--permanent", action="store_true", help="Permanently delete instead of moving to Trash")

    # hh task ...
    p_task = sub.add_parser("task", help="Manage tasks")
    task_sub = p_task.add_subparsers(dest="subcommand", required=True)

    p_task_add = task_sub.add_parser("add", help="Create a task")
    p_task_add.add_argument("title")
    p_task_add.add_argument("--project", dest="project_id")
    p_task_add.add_argument("--scope", default=None, help="Defaults to sender/actor scope (Shared if unspecified)")
    p_task_add.add_argument("--description", default="")
    p_task_add.add_argument("--priority", default=None, choices=["high", "medium", "low", "inherit"])
    p_task_add.add_argument("--due", dest="due_at")
    p_task_add.add_argument("--defer", dest="defer_until")
    p_task_add.add_argument("--remind-at", dest="remind_at", help="ISO datetime for push reminder")
    p_task_add.add_argument("--repeat", choices=["daily", "weekly", "monthly", "yearly"])
    p_task_add.add_argument("--repeat-interval", type=int, default=1)
    p_task_add.add_argument("--repeat-mode", choices=["schedule", "after_completion"], default="schedule")
    p_task_add.add_argument("--lead-days", type=int, default=0)
    p_task_add.add_argument("--repeat-end", dest="repeat_end", help="Optional ISO end date (YYYY-MM-DD) for repeating tasks")
    p_task_add.add_argument("--notes", help="Markdown notes stored in metadata.notes")
    p_task_add.add_argument("--item", dest="checklist", action="append", help="Checklist item (repeatable)")
    p_task_add.add_argument("--ordered", action="store_true", help="Mark checklist as ordered steps (keeps order when checked)")
    p_task_add.add_argument("--tag", dest="tags", action="append", help="Tag slug (repeatable, e.g. --tag distribute)")
    p_task_add.add_argument("--meta", action="append", help="key=value metadata (repeatable)")

    p_task_list = task_sub.add_parser("list", help="List tasks")
    p_task_list.add_argument(
        "--project",
        dest="project_id",
        help="Project ID (or 'none' for tasks with no project)",
    )
    p_task_list.add_argument(
        "--no-project",
        action="store_true",
        help="List only tasks with no project",
    )
    p_task_list.add_argument("--scope")
    p_task_list.add_argument("--include-shared", action="store_true")
    p_task_list.add_argument("--status")
    p_task_list.add_argument("--tag", help="Filter by tag slug")
    p_task_list.add_argument("--blocked", action="store_true")

    p_task_show = task_sub.add_parser("show", help="Show task details")
    p_task_show.add_argument("task_id")

    p_task_upd = task_sub.add_parser("update", help="Update a task")
    p_task_upd.add_argument("task_id")
    p_task_upd.add_argument("--title")
    p_task_upd.add_argument("--description")
    p_task_upd.add_argument("--project", dest="project_id")
    p_task_upd.add_argument("--scope")
    p_task_upd.add_argument("--status", choices=["todo", "in_progress", "on_hold", "done"])
    p_task_upd.add_argument("--priority", choices=["high", "medium", "low", "inherit"])
    p_task_upd.add_argument("--due", dest="due_at")
    p_task_upd.add_argument("--defer", dest="defer_until")
    p_task_upd.add_argument("--remind-at", dest="remind_at", help="ISO datetime (or 'none' to clear)")
    p_task_upd.add_argument("--repeat", choices=["none", "daily", "weekly", "monthly", "yearly"])
    p_task_upd.add_argument("--repeat-interval", type=int, default=1)
    p_task_upd.add_argument("--repeat-mode", choices=["schedule", "after_completion"], default="schedule")
    p_task_upd.add_argument("--lead-days", type=int, default=0)
    p_task_upd.add_argument("--repeat-end", dest="repeat_end", help="Optional ISO end date (YYYY-MM-DD) for repeating tasks")
    p_task_upd.add_argument("--notes", help="Markdown notes stored in metadata.notes")
    p_task_upd.add_argument("--tag", dest="tags", action="append", help="Replace tags with these slug(s) (repeatable, or --tag none to clear)")
    p_task_upd.add_argument("--meta", action="append", help="key=value metadata (repeatable)")

    p_task_done = task_sub.add_parser("done", help="Complete a task")
    p_task_done.add_argument("task_id")

    p_task_reopen = task_sub.add_parser("reopen", help="Reopen a completed task (smart undo for repeats & deps)")
    p_task_reopen.add_argument("task_id")

    p_task_del = task_sub.add_parser("delete", help="Move a task to Trash (or --permanent to purge)")
    p_task_del.add_argument("task_id")
    p_task_del.add_argument("--permanent", action="store_true", help="Permanently delete instead of moving to Trash")

    task_sub.add_parser("warnings", help="List soft due-date constraint warnings across open tasks")

    # hh checklist ...
    p_chk = sub.add_parser("checklist", help="Manage checklist items on a task (concurrency-safe)")
    chk_sub = p_chk.add_subparsers(dest="subcommand", required=True)

    p_chk_list = chk_sub.add_parser("list", help="List checklist items for a task")
    p_chk_list.add_argument("task_id")

    p_chk_add = chk_sub.add_parser("add", help="Add one or more checklist items")
    p_chk_add.add_argument("task_id")
    p_chk_add.add_argument("items", nargs="+", help="Checklist item text(s)")

    p_chk_check = chk_sub.add_parser("check", help="Mark checklist item(s) done by ID or text")
    p_chk_check.add_argument("task_id")
    p_chk_check.add_argument("items", nargs="+", help="Item ID(s) or exact text(s)")

    p_chk_uncheck = chk_sub.add_parser("uncheck", help="Mark checklist item(s) not done by ID or text")
    p_chk_uncheck.add_argument("task_id")
    p_chk_uncheck.add_argument("items", nargs="+", help="Item ID(s) or exact text(s)")

    p_chk_rm = chk_sub.add_parser("rm", help="Remove checklist item(s) by ID or text")
    p_chk_rm.add_argument("task_id")
    p_chk_rm.add_argument("items", nargs="+", help="Item ID(s) or exact text(s)")

    p_chk_clear = chk_sub.add_parser("clear-checked", help="Remove all checked items from a task")
    p_chk_clear.add_argument("task_id")

    p_chk_mode = chk_sub.add_parser("mode", help="Set checklist mode to ordered or unordered")
    p_chk_mode.add_argument("task_id")
    p_chk_mode.add_argument("mode", choices=["ordered", "unordered"])

    # hh tag ...
    p_tag = sub.add_parser("tag", help="List, rename/merge, or delete tags across non-deleted items")
    tag_sub = p_tag.add_subparsers(dest="subcommand", required=True)
    p_tag_list = tag_sub.add_parser("list", help="List tags with usage counts")
    p_tag_list.add_argument("--scope", help="Optional member scope filter")
    p_tag_list.add_argument("--include-done", action="store_true", help="Include tags that only appear on completed tasks")
    p_tag_list.add_argument(
        "--sort",
        choices=["most", "fewest", "alpha"],
        default="most",
        help="Sort order: most (default), fewest, or alpha",
    )
    p_tag_rename = tag_sub.add_parser("rename", help="Rename (or merge) a tag across all non-deleted tasks and projects")
    p_tag_rename.add_argument("old_tag")
    p_tag_rename.add_argument("new_tag")
    p_tag_del = tag_sub.add_parser("delete", help="Remove a tag from all non-deleted tasks and projects")
    p_tag_del.add_argument("tag")

    # hh trash ...
    p_trash = sub.add_parser("trash", help="View, restore, or empty soft-deleted tasks and projects")
    trash_sub = p_trash.add_subparsers(dest="subcommand", required=True)
    trash_sub.add_parser("list", help="List trashed projects and tasks")
    p_trash_restore = trash_sub.add_parser("restore", help="Restore a trashed task or project by ID")
    p_trash_restore.add_argument("item_id", help="Task ID (t-N) or project ID (p-N)")
    trash_sub.add_parser("empty", help="Permanently purge all items in Trash")

    # hh tz ...
    p_tz = sub.add_parser("tz", help="View or set household / per-member IANA timezone")
    tz_sub = p_tz.add_subparsers(dest="subcommand", required=True)
    tz_sub.add_parser("show", help="Show household default and per-member timezones")
    p_tz_set = tz_sub.add_parser("set", help="Set household default or per-member IANA timezone")
    p_tz_set.add_argument("timezone", help="IANA timezone name, e.g. America/Los_Angeles")
    p_tz_set.add_argument("--scope", default=None, help="Optional member scope; omit for household default")

    # hh activity
    p_act = sub.add_parser("activity", help="Show recent activity / automation event log")
    p_act.add_argument("--limit", type=int, default=30, help="Max events to show (default: 30)")
    p_act.add_argument("--actor", help="Filter by actor (e.g. gmail-monitor, reminder-monitor, member name)")
    p_act.add_argument("--type", dest="entity_type", help="Filter by entity type (task, project, dependency, system)")
    p_act.add_argument("--automations", action="store_true", help="Show only background monitor/system events")

    # hh dep ...
    p_dep = sub.add_parser("dep", help="Manage task dependencies / blockers")
    dep_sub = p_dep.add_subparsers(dest="subcommand", required=True)

    p_dep_add = dep_sub.add_parser("add", help="Add a dependency to a task or project")
    p_dep_add.add_argument("task_id", help="Task ID (t-N) or project ID (p-N)")
    p_dep_add.add_argument("--type", dest="dep_type", required=True, help="task, project, date, email, external, ...")
    p_dep_add.add_argument("--on-task", dest="target_task_id")
    p_dep_add.add_argument("--on-project", dest="target_project_id")
    p_dep_add.add_argument("--until", dest="unlock_at")
    p_dep_add.add_argument("--description", default="")
    p_dep_add.add_argument("--query", dest="source_query", default="")
    p_dep_add.add_argument(
        "--rearm-on-complete",
        action="store_true",
        help="For email blockers: re-arm blocker (and reset after: cutoff) on task completion instead of marking done",
    )
    p_dep_add.add_argument("--meta", action="append")

    p_dep_res = dep_sub.add_parser("resolve", help="Mark a dependency satisfied or waived")
    p_dep_res.add_argument("dependency_id")
    p_dep_res.add_argument("--status", default="satisfied", choices=["satisfied", "waived"])
    p_dep_res.add_argument("--note")

    p_dep_pend = dep_sub.add_parser("pending", help="List pending external/email dependencies")
    p_dep_pend.add_argument("--type", dest="dep_type")

    p_dep_upd = dep_sub.add_parser("update", help="Update a dependency's description, Gmail query, or date in-place")
    p_dep_upd.add_argument("dependency_id")
    p_dep_upd.add_argument("--description")
    p_dep_upd.add_argument("--query", dest="source_query")
    p_dep_upd.add_argument("--until", dest="unlock_at")
    p_dep_upd.add_argument(
        "--rearm-on-complete",
        dest="rearm_on_complete",
        action="store_true",
        default=None,
        help="Enable re-arming this email blocker when its task is completed",
    )
    p_dep_upd.add_argument(
        "--no-rearm-on-complete",
        dest="rearm_on_complete",
        action="store_false",
        help="Disable re-arming this email blocker when its task is completed",
    )

    # hh export
    p_exp = sub.add_parser("export", help="Export projects/lists and Next Actions to Markdown")
    p_exp.add_argument("--dir", dest="output_dir", help="Output directory (default: ./exports)")
    p_exp.add_argument("--project", help="Export a single project or list by ID or title to stdout")
    p_exp.add_argument("--clean", action="store_true", help="Omit internal IDs and YAML frontmatter (for sharing)")
    p_exp.add_argument("--no-completed", action="store_true", help="Omit completed items")

    # hh gmail ...
    p_gmail = sub.add_parser("gmail", help="Strictly read-only Gmail helpers")
    gmail_sub = p_gmail.add_subparsers(dest="subcommand", required=True)

    p_gmail_auth = gmail_sub.add_parser("auth", help="Authorize read-only Gmail OAuth token via browser")
    p_gmail_auth.add_argument("--member", help="Household member name to authorize (saves data/gmail_token_<member>.json)")
    p_gmail_search = gmail_sub.add_parser("search", help="Search Gmail (read-only)")
    p_gmail_search.add_argument("query", help="Gmail search query (e.g. 'from:attorney' or 'in:inbox')")
    p_gmail_search.add_argument("--member", help="Household member whose Gmail to search")
    p_gmail_search.add_argument("--max", dest="max_results", type=int, default=10)
    p_gmail_search.add_argument("--body", action="store_true", help="Include plain-text body preview")
    gmail_sub.add_parser("status", help="Show which household members have read-only Gmail connected")

    # hh monitor ...
    p_mon = sub.add_parser("monitor", help="Run automated blocker monitors")
    mon_sub = p_mon.add_subparsers(dest="subcommand", required=True)
    p_mon_run = mon_sub.add_parser("run", help="Check pending email blockers and notify on updates")
    p_mon_run.add_argument("--dry-run", action="store_true", help="Report matches without clearing blockers")
    p_mon_run.add_argument("--no-notify", action="store_true", help="Skip iPhone push notifications")

    p_mon_rem = mon_sub.add_parser("reminders", help="Check due task reminders and 24h due-soon alerts")
    p_mon_rem.add_argument("--dry-run", action="store_true", help="Report due reminders without sending")
    p_mon_rem.add_argument("--no-notify", action="store_true", help="Mark reminders sent without pushing")

    p_mon_dig = mon_sub.add_parser("digest", help="Check and send per-member morning briefings")
    p_mon_dig.add_argument("--dry-run", action="store_true", help="Preview briefing without sending or marking sent")
    p_mon_dig.add_argument("--no-notify", action="store_true", help="Mark sent without pushing")
    p_mon_dig.add_argument("--force", action="store_true", help="Ignore schedule window and enabled/already-sent guards")
    p_mon_dig.add_argument("--scope", help="Only run for one configured member")

    p_mon_dig_cfg = mon_sub.add_parser("digest-config", help="View or configure per-member morning briefing settings")
    p_mon_dig_cfg.add_argument("--scope", help="Configured member scope; omit to show all")
    p_mon_dig_cfg.add_argument("--enable", action="store_true", help="Enable morning briefing for --scope")
    p_mon_dig_cfg.add_argument("--disable", action="store_true", help="Disable morning briefing for --scope")
    p_mon_dig_cfg.add_argument("--time", help="Local send time in 24-hour HH:MM format (e.g. 08:00)")

    p_mon_inbox = mon_sub.add_parser(
        "inbox",
        help="Scan a member's Gmail inbox for new tasks (pre-filtered & idempotent)",
    )
    p_mon_inbox.add_argument("--member", help="Configured member whose Gmail to scan (defaults to admin)")
    p_mon_inbox.add_argument("--query", default=DEFAULT_INBOX_SCAN_QUERY, help="Gmail search query")
    p_mon_inbox.add_argument("--max", dest="max_results", type=int, default=20, help="Max emails to fetch (default 20)")
    p_mon_inbox.add_argument("--tag", default=DEFAULT_INBOX_SCAN_TAG, help=f"Tag applied to new tasks (default {DEFAULT_INBOX_SCAN_TAG})")
    p_mon_inbox.add_argument("--dry-run", action="store_true", help="Preview candidate tasks without creating or marking processed")
    p_mon_inbox.add_argument("--no-notify", action="store_true", help="Skip push notification on newly added tasks")

    p_mon_loop = mon_sub.add_parser(
        "loop",
        help="Run built-in scheduler loop for reminders, briefings, email blockers, and daily backups",
    )
    p_mon_loop.add_argument("--once", action="store_true", help="Run a single scheduler tick and exit")
    p_mon_loop.add_argument("--dry-run", action="store_true", help="Preview monitor checks without sending or modifying")
    p_mon_loop.add_argument("--no-notify", action="store_true", help="Skip push notifications")

    # hh backup ...
    p_bak = sub.add_parser("backup", help="Manage hot SQLite database backups and rotation")
    bak_sub = p_bak.add_subparsers(dest="subcommand", required=True)
    p_bak_run = bak_sub.add_parser("run", help="Create a verified hot SQLite backup and rotate older snapshots")
    p_bak_run.add_argument("--keep", type=int, default=DEFAULT_KEEP, help=f"Number of snapshots to retain (default {DEFAULT_KEEP})")
    p_bak_run.add_argument("--dir", dest="backup_dir", help="Override backup directory (default: data/backups/)")

    p_bak_list = bak_sub.add_parser("list", help="List existing SQLite backup snapshots")
    p_bak_list.add_argument("--dir", dest="backup_dir", help="Override backup directory (default: data/backups/)")

    p_bak_res = bak_sub.add_parser("restore", help="Restore a SQLite backup snapshot into the live database")
    p_bak_res.add_argument("backup_file", help="Path or filename (inside data/backups/) to restore")
    p_bak_res.add_argument("--no-safety-backup", action="store_true", help="Skip creating a pre-restore safety snapshot")

    # hh web ...
    p_web = sub.add_parser("web", help="Manage the background hh-web service (macOS LaunchAgent / Linux systemd)")
    web_sub = p_web.add_subparsers(dest="subcommand", required=True)
    web_sub.add_parser("start", help="Start the background hh-web service")
    web_sub.add_parser("stop", help="Stop the background hh-web service")
    web_sub.add_parser("restart", help="Restart the background hh-web service")
    web_sub.add_parser("status", help="Show hh-web service and health status")
    p_web_logs = web_sub.add_parser("logs", help="Show recent hh-web logs")
    p_web_logs.add_argument("-n", "--lines", type=int, default=40)
    p_web_auth = web_sub.add_parser("auth", help="Manage optional lightweight web authentication")
    web_auth_sub = p_web_auth.add_subparsers(dest="auth_action", required=True)
    p_auth_en = web_auth_sub.add_parser("enable", help="Enable web auth (generates a strong passphrase if omitted)")
    p_auth_en.add_argument("--passphrase", default=None, help="Custom passphrase (>= 8 chars); auto-generated if omitted")
    p_auth_en.add_argument(
        "--trust-tailnet",
        action="store_true",
        help="Allow verified Tailscale tailnet peers (non-Funnel) to bypass the passphrase prompt",
    )
    p_auth_rot = web_auth_sub.add_parser("rotate", help="Rotate passphrase & invalidate all existing sessions")
    p_auth_rot.add_argument("--passphrase", default=None, help="Custom passphrase (>= 8 chars); auto-generated if omitted")
    p_auth_rot.add_argument(
        "--trust-tailnet",
        dest="trust_tailnet",
        action="store_true",
        default=None,
        help="Allow verified Tailscale tailnet peers to bypass auth",
    )
    p_auth_rot.add_argument(
        "--no-trust-tailnet",
        dest="trust_tailnet",
        action="store_false",
        help="Require passphrase even for Tailscale tailnet peers",
    )
    web_auth_sub.add_parser("disable", help="Disable web auth")
    web_auth_sub.add_parser("status", help="Show web auth status")
    p_tok_add = web_auth_sub.add_parser("token-add", help="Create a revocable Bearer API token for external agents")
    p_tok_add.add_argument("--label", required=True, help="Human-readable label (e.g. \"ChatGPT\", \"Claude\")")
    p_tok_add.add_argument("--member", default=None, help="Optional household member name associated with this token")
    web_auth_sub.add_parser("token-list", help="List configured Bearer API tokens (without secrets)")
    p_tok_rev = web_auth_sub.add_parser("token-revoke", help="Revoke a Bearer API token by ID")
    p_tok_rev.add_argument("token_id", help="Token ID (from `hh web auth token-list`)")

    # hh presence
    p_pres = sub.add_parser("presence", help="Inspect presence state and manage Geofency webhook tokens")
    pres_sub = p_pres.add_subparsers(dest="subcommand", required=True)
    p_pres_status = pres_sub.add_parser("status", help="Show current recorded presence by member and place")
    p_pres_status.add_argument("--member", default=None, help="Filter by household member")
    p_pres_status.add_argument("--place", default=None, help="Filter by place slug")
    p_pres_log = pres_sub.add_parser("log", help="Show recent presence / Geofency events from activity_log")
    p_pres_log.add_argument("-n", "--limit", type=int, default=30)
    p_pres_tok = pres_sub.add_parser("token", help="Manage per-member Geofency webhook tokens (data/webhooks.json)")
    pres_tok_sub = p_pres_tok.add_subparsers(dest="token_action", required=True)
    p_ptok_set = pres_tok_sub.add_parser("set", help="Generate (or set) a Geofency webhook token for a member")
    p_ptok_set.add_argument("member", help="Household member name")
    p_ptok_set.add_argument("--token", default=None, help="Custom token (>= 16 chars); auto-generated if omitted")
    p_ptok_rev = pres_tok_sub.add_parser("revoke", help="Revoke a member's Geofency webhook token")
    p_ptok_rev.add_argument("member", help="Household member name")
    pres_tok_sub.add_parser("status", help="Show which members have Geofency tokens configured")
    p_pres_fwd = pres_sub.add_parser("forward", help="Manage Geofency webhook tee forwarding targets (e.g. Hubitat)")
    pres_fwd_sub = p_pres_fwd.add_subparsers(dest="forward_action", required=True)
    p_pfwd_add = pres_fwd_sub.add_parser("add", help="Add or replace a forwarding target for a member")
    p_pfwd_add.add_argument("member", help="Household member name")
    p_pfwd_add.add_argument("url", help="Downstream webhook URL (stored in data/webhooks.json, mode 0600)")
    p_pfwd_add.add_argument("--name", default="hubitat", help="Target label (default: hubitat)")
    p_pfwd_add.add_argument("--method", default="POST", choices=["POST", "GET"], help="HTTP method (default: POST)")
    p_pfwd_rm = pres_fwd_sub.add_parser("remove", help="Remove forwarding target(s) for a member")
    p_pfwd_rm.add_argument("member", help="Household member name")
    p_pfwd_rm.add_argument("--name", default=None, help="Target label to remove (removes all if omitted)")
    p_pfwd_ls = pres_fwd_sub.add_parser("list", help="List configured forwarding targets (tokens redacted)")
    p_pfwd_ls.add_argument("--member", default=None, help="Filter by household member")

    # hh skill
    p_skill = sub.add_parser("skill", help="Print agent skill guide for using hh (Markdown, or JSON with --json)")
    p_skill.add_argument("--api", action="store_true", help="Print live HouseholdEngine Python method signatures for bulk scripting")

    return parser


def _check_web_health() -> bool:
    host = os.environ.get("HOUSEHOLD_WEB_HOST", "127.0.0.1").strip() or "127.0.0.1"
    if host == "0.0.0.0":
        host = "127.0.0.1"
    port = os.environ.get("HOUSEHOLD_WEB_PORT", "8787").strip() or "8787"
    try:
        with urllib.request.urlopen(f"http://{host}:{port}/api/health", timeout=2) as r:
            return bool(r.status == 200)
    except Exception:
        return False


def _handle_web_systemd(args: argparse.Namespace) -> int:
    unit = "household-web.service"
    unit_dst = Path.home() / ".config" / "systemd" / "user" / unit
    if not shutil.which("systemctl"):
        print(
            "systemctl not found on this Linux host. Run `.venv/bin/hh-web` directly or under your process supervisor.",
            file=sys.stderr,
        )
        return 1

    def _run(cmd: list[str]) -> subprocess.CompletedProcess[str]:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=15)

    if args.subcommand == "start":
        if not unit_dst.exists():
            unit_dst.parent.mkdir(parents=True, exist_ok=True)
            unit_dst.write_text(render_systemd_unit(get_project_root()), encoding="utf-8")
            _run(["systemctl", "--user", "daemon-reload"])
        res = _run(["systemctl", "--user", "enable", "--now", unit])
        if res.returncode != 0:
            print(res.stderr.strip() or res.stdout.strip(), file=sys.stderr)
            return 1
        print("hh-web started (systemd user service).")
        return 0

    if args.subcommand == "stop":
        res = _run(["systemctl", "--user", "stop", unit])
        if res.returncode != 0:
            print(res.stderr.strip() or res.stdout.strip(), file=sys.stderr)
            return 1
        print("hh-web stopped.")
        return 0

    if args.subcommand == "restart":
        if not unit_dst.exists():
            print("hh-web is not installed; run `hh web start`.", file=sys.stderr)
            return 1
        res = _run(["systemctl", "--user", "restart", unit])
        if res.returncode != 0:
            print(res.stderr.strip() or res.stdout.strip(), file=sys.stderr)
            return 1
        print("hh-web restarted.")
        return 0

    if args.subcommand == "status":
        loaded = _run(["systemctl", "--user", "is-active", "--quiet", unit]).returncode == 0
        healthy = _check_web_health()
        if args.json:
            print(json.dumps({"service": unit, "manager": "systemd", "loaded": loaded, "healthy": healthy}, indent=2))
        else:
            state = "running (healthy)" if (loaded and healthy) else ("active (unhealthy)" if loaded else "stopped")
            print(f"hh-web (systemd): {state}")
        return 0 if (loaded and healthy) else 1

    if args.subcommand == "logs":
        if not shutil.which("journalctl"):
            print("journalctl not found.", file=sys.stderr)
            return 1
        res = _run(["journalctl", "--user", "-u", unit, "-n", str(args.lines), "--no-pager"])
        if res.returncode != 0:
            print(res.stderr.strip(), file=sys.stderr)
            return 1
        print(res.stdout.rstrip())
        return 0

    return 1


def _handle_web_auth(args: argparse.Namespace) -> int:
    action = args.auth_action
    if action == "status":
        status = get_web_auth_status()
        if args.json:
            _print_output(status, as_json=True)
        else:
            state = "enabled" if status["enabled"] else "disabled"
            trust = "yes (Tailscale peers skip login)" if status["trust_tailnet"] else "no"
            print(f"Web auth: {state}")
            print(f"Trust tailnet: {trust}")
            print(f"API tokens: {status.get('api_token_count', 0)}")
            print(f"Config: {status['path']}")
        return 0

    if action == "token-add":
        record, plain = create_api_token(label=args.label, member=args.member)
        if args.json:
            _print_output({**record, "token": plain}, as_json=True)
        else:
            print(f"API token created: {record['id']} ({record['label']})")
            if record.get("member"):
                print(f"Member: {record['member']}")
            print(f"Token: {plain}")
            print("Save this token now — only its salted scrypt hash is stored on disk.")
            print("Use with header: Authorization: Bearer " + plain)
        return 0

    if action == "token-list":
        tokens = list_api_tokens()
        if args.json:
            _print_output(tokens, as_json=True)
        elif not tokens:
            print("No API tokens configured.")
        else:
            for t in tokens:
                member_part = f" · member={t['member']}" if t.get("member") else ""
                print(f"{t['id']}  {t['label']} ({t['prefix']}…){member_part}  created={t['created_at']}")
        return 0

    if action == "token-revoke":
        removed = revoke_api_token(args.token_id)
        if args.json:
            _print_output({"id": args.token_id, "revoked": removed}, as_json=True)
        elif removed:
            print(f"Revoked API token: {args.token_id}")
        else:
            print(f"API token not found: {args.token_id}", file=sys.stderr)
            return 1
        return 0

    if action == "enable":
        status, plain = enable_web_auth(
            passphrase=args.passphrase,
            trust_tailnet=bool(args.trust_tailnet),
        )
        if args.json:
            _print_output({**status, "passphrase": plain}, as_json=True)
        else:
            print("Web auth enabled (takes effect immediately — no restart needed).")
            print(f"Passphrase: {plain}")
            print(f"One-tap link fragment: #token={plain}")
            print(
                f"Trust tailnet: {'yes (Tailscale devices skip login)' if status['trust_tailnet'] else 'no (all devices sign in once)'}"
            )
            print("Save this passphrase — only its salted scrypt hash is stored on disk.")
        return 0

    if action == "rotate":
        status, plain = rotate_web_auth(
            passphrase=args.passphrase,
            trust_tailnet=args.trust_tailnet,
        )
        if args.json:
            _print_output({**status, "passphrase": plain}, as_json=True)
        else:
            print("Web auth rotated — all existing browser/phone sessions have been signed out.")
            print(f"New passphrase: {plain}")
            print(f"One-tap link fragment: #token={plain}")
            print(
                f"Trust tailnet: {'yes (Tailscale devices skip login)' if status['trust_tailnet'] else 'no (all devices sign in once)'}"
            )
        return 0

    if action == "disable":
        status = disable_web_auth()
        if args.json:
            _print_output(status, as_json=True)
        else:
            print("Web auth disabled (takes effect immediately).")
        return 0

    return 1


def _handle_web_command(args: argparse.Namespace) -> int:
    if args.subcommand == "auth":
        return _handle_web_auth(args)
    if sys.platform.startswith("linux"):
        return _handle_web_systemd(args)
    if sys.platform != "darwin":
        if args.subcommand == "status":
            healthy = _check_web_health()
            if args.json:
                print(json.dumps({"service": "hh-web", "manager": "none", "loaded": False, "healthy": healthy}, indent=2))
            else:
                print(f"hh-web: {'reachable (healthy)' if healthy else 'not running'} (no background service manager on {sys.platform})")
            return 0 if healthy else 1
        print(
            f"Background service management via `hh web {args.subcommand}` is supported on macOS (launchd) and Linux (systemd). "
            f"On {sys.platform}, run `.venv/bin/hh-web` directly.",
            file=sys.stderr,
        )
        return 1

    label = "com.household.web"
    uid = os.getuid()
    domain = f"gui/{uid}"
    service = f"{domain}/{label}"
    plist_dst = Path.home() / "Library" / "LaunchAgents" / f"{label}.plist"
    plist_src = get_project_root() / "deploy" / f"{label}.plist"
    log_path = Path.home() / "Library" / "Logs" / "household-web.log"

    def _run(cmd: list[str]) -> subprocess.CompletedProcess[str]:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=15)

    if args.subcommand == "start":
        if not plist_dst.exists():
            if not plist_src.exists():
                print(f"LaunchAgent template not found: {plist_src}", file=sys.stderr)
                return 1
            plist_dst.parent.mkdir(parents=True, exist_ok=True)
            plist_dst.write_text(
                render_launchagent_plist(get_project_root()),
                encoding="utf-8",
            )
        res = _run(["launchctl", "bootstrap", domain, str(plist_dst)])
        if res.returncode != 0:
            # Already bootstrapped -> kickstart it
            res2 = _run(["launchctl", "kickstart", "-k", service])
            if res2.returncode != 0:
                print(res.stderr.strip() or res2.stderr.strip(), file=sys.stderr)
                return 1
        print("hh-web started.")
        return 0

    if args.subcommand == "stop":
        res = _run(["launchctl", "bootout", service])
        if res.returncode != 0 and "Could not find service" not in res.stderr:
            print(res.stderr.strip(), file=sys.stderr)
            return 1
        print("hh-web stopped.")
        return 0

    if args.subcommand == "restart":
        res = _run(["launchctl", "kickstart", "-k", service])
        if res.returncode != 0:
            if plist_dst.exists():
                res2 = _run(["launchctl", "bootstrap", domain, str(plist_dst)])
                if res2.returncode != 0:
                    print(res2.stderr.strip(), file=sys.stderr)
                    return 1
            else:
                print("hh-web is not installed; run `hh web start`.", file=sys.stderr)
                return 1
        print("hh-web restarted.")
        return 0

    if args.subcommand == "status":
        loaded = _run(["launchctl", "print", service]).returncode == 0
        healthy = _check_web_health()
        if args.json:
            print(json.dumps({"service": service, "manager": "launchd", "loaded": loaded, "healthy": healthy}, indent=2))
        else:
            state = "running (healthy)" if (loaded and healthy) else ("loaded (unhealthy)" if loaded else "stopped")
            print(f"hh-web: {state}")
        return 0 if (loaded and healthy) else 1

    if args.subcommand == "logs":
        if not log_path.exists():
            print(f"No log file yet at {log_path}")
            return 0
        if args.lines <= 0:
            return 0
        with log_path.open("r", encoding="utf-8", errors="replace") as fh:
            tail = deque(fh, maxlen=args.lines)
        print("".join(tail), end="" if (not tail or tail[-1].endswith("\n")) else "\n")
        return 0

    return 1


def _handle_backup(args: argparse.Namespace) -> int:
    try:
        backup_res: Any = None
        if args.subcommand == "run":
            backup_res = run_backup(
                db_path=args.db,
                backup_dir=args.backup_dir,
                keep=args.keep,
            )
            if not args.json:
                removed_note = (
                    f" (rotated {len(backup_res['removed'])} old)"
                    if backup_res["removed"]
                    else ""
                )
                print(
                    f"Backup created: {backup_res['backup_path']} ({backup_res['size_bytes']} bytes, "
                    f"integrity: {backup_res['integrity']}, total: {backup_res['total_backups']}){removed_note}"
                )
                return 0
            _print_output(backup_res, as_json=True)
        elif args.subcommand == "list":
            backup_res = list_backups(db_path=args.db, backup_dir=args.backup_dir)
            if not args.json:
                if not backup_res:
                    print("(no backups found)")
                    return 0
                for b in backup_res:
                    print(f"{b['name']} | {b['size_bytes']:>8} bytes | {b['modified_at']}")
                return 0
            _print_output(backup_res, as_json=True)
        elif args.subcommand == "restore":
            backup_res = restore_backup(
                args.backup_file,
                db_path=args.db,
                safety_backup=not args.no_safety_backup,
            )
            if not args.json:
                print(f"Restored {backup_res['db_path']} from {backup_res['restored_from']}")
                if backup_res.get("safety_backup"):
                    print(f"Pre-restore safety backup saved to {backup_res['safety_backup']}")
                return 0
            _print_output(backup_res, as_json=True)
        return 0
    except (ValueError, RuntimeError, FileNotFoundError, OSError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.command == "skill":
        if args.api:
            api_data = build_engine_api_summary()
            if args.json:
                print(json.dumps(api_data, indent=2))
            else:
                print(render_engine_api_markdown(api_data), end="")
            return 0
        skill_data = build_skill_data()
        if args.json:
            print(json.dumps(skill_data, indent=2))
        else:
            print(render_skill_markdown(skill_data), end="")
        return 0

    if args.command == "init":
        try:
            init_res = run_init_wizard(
                home_dir=args.home_dir,
                members=args.members,
                admin=args.admin,
                timezone_name=args.timezone_name,
                vapid_subject=args.vapid_subject,
                force=args.force,
                dry_run=args.dry_run,
                install_services=args.install_services,
                non_interactive=args.non_interactive or args.json,
            )
            if args.json:
                print(json.dumps(init_res, indent=2, default=str))
            else:
                for line in init_res["actions"]:
                    print(f"  ✓ {line}")
                if init_res["installed_services"]:
                    print("\nService setup:")
                    for svc in init_res["installed_services"]:
                        mark = "✓" if svc.get("ok") else "✗"
                        detail = svc.get("error") or svc.get("output") or ""
                        print(f"  {mark} {svc['label']}" + (f" — {detail}" if detail else ""))
                else:
                    print("\nNext steps (run these or re-run with --install-services):")
                    for cmd in init_res["service_commands"]:
                        print(f"  {cmd}")
            return 0
        except (ValueError, RuntimeError, FileNotFoundError) as exc:
            print(f"Error: {exc}", file=sys.stderr)
            return 1

    if args.command == "backup":
        return _handle_backup(args)

    engine = HouseholdEngine(db_path=args.db)
    res: Any = None

    try:
        if args.command == "next":
            res = engine.next_actions(
                scope=args.scope,
                include_shared=args.include_shared,
                project_id=args.project,
                tag=args.tag,
            )
            _print_output(res, as_json=args.json)

        elif args.command == "project":
            if args.subcommand == "add":
                rec = (
                    {
                        "frequency": args.repeat,
                        "interval": args.repeat_interval,
                        "mode": args.repeat_mode,
                        "lead_days": args.lead_days,
                        "ends_on": args.repeat_end,
                    }
                    if args.repeat
                    else None
                )
                res = engine.create_project(
                    args.title,
                    scope=args.scope,
                    description=args.description,
                    status=args.status,
                    priority=args.priority,
                    due_at=args.due_at,
                    defer_until=args.defer_until,
                    recurrence=rec,
                    tags=args.tags,
                    project_id=args.project_id,
                    metadata=_parse_kv_metadata(args.meta),
                    actor=args.actor,
                )
            elif args.subcommand == "list":
                res = engine.list_projects(scope=args.scope, status=args.status)
            elif args.subcommand == "show":
                res = engine.get_project(args.project_id)
                if res is None:
                    print(f"Project not found: {args.project_id}", file=sys.stderr)
                    return 1
            elif args.subcommand == "update":
                clear_rec = args.repeat == "none"
                rec = (
                    {
                        "frequency": args.repeat,
                        "interval": args.repeat_interval,
                        "mode": args.repeat_mode,
                        "lead_days": args.lead_days,
                        "ends_on": args.repeat_end,
                    }
                    if args.repeat and args.repeat != "none"
                    else None
                )
                clear_due = bool(args.due_at and args.due_at.strip().lower() == "none")
                clear_defer = bool(args.defer_until and args.defer_until.strip().lower() == "none")
                upd_tags = None
                if args.tags is not None:
                    upd_tags = [] if [t.strip().lower() for t in args.tags] == ["none"] else args.tags
                res = engine.update_project(
                    args.project_id,
                    title=args.title,
                    description=args.description,
                    scope=args.scope,
                    status=args.status,
                    priority=args.priority,
                    due_at=None if clear_due else args.due_at,
                    clear_due_at=clear_due,
                    defer_until=None if clear_defer else args.defer_until,
                    clear_defer_until=clear_defer,
                    recurrence=rec,
                    clear_recurrence=clear_rec,
                    tags=upd_tags,
                    metadata=_parse_kv_metadata(args.meta),
                    actor=args.actor,
                )
            elif args.subcommand == "move":
                res = engine.move_project_scope(
                    args.project_id,
                    args.new_scope,
                    cascade_tasks=args.cascade,
                    actor=args.actor,
                )
                if not args.json:
                    moved_n = len(res["updated_task_ids"])
                    print(
                        f"Moved project {args.project_id}: {res['from_scope']} -> {res['to_scope']} "
                        f"(cascaded {moved_n} open task(s))"
                    )
                    return 0
            elif args.subcommand == "delete":
                res = engine.delete_project(
                    args.project_id,
                    delete_tasks=args.delete_tasks,
                    permanent=args.permanent,
                    actor=args.actor,
                )
                if not args.json:
                    verb = "Permanently deleted" if args.permanent else "Moved to Trash"
                    print(f"{verb} project {args.project_id}: {res['title']}")
                    return 0
            _print_output(res, as_json=args.json)

        elif args.command == "task":
            if args.subcommand == "add":
                rec = (
                    {
                        "frequency": args.repeat,
                        "interval": args.repeat_interval,
                        "mode": args.repeat_mode,
                        "lead_days": args.lead_days,
                        **({"ends_on": args.repeat_end} if args.repeat_end else {}),
                    }
                    if args.repeat
                    else None
                )
                meta = _parse_kv_metadata(args.meta) or {}
                if args.notes is not None:
                    meta["notes"] = args.notes
                res = engine.create_task(
                    args.title,
                    project_id=args.project_id,
                    scope=args.scope,
                    description=args.description,
                    priority=args.priority,
                    due_at=args.due_at,
                    defer_until=args.defer_until,
                    recurrence=rec,
                    remind_at=args.remind_at,
                    checklist=args.checklist,
                    checklist_ordered=True if args.ordered else None,
                    tags=args.tags,
                    metadata=meta or None,
                    actor=args.actor,
                )
            elif args.subcommand == "list":
                res = engine.list_tasks(
                    project_id="none" if args.no_project else args.project_id,
                    scope=args.scope,
                    include_shared=args.include_shared,
                    status=args.status,
                    tag=args.tag,
                    only_blocked=args.blocked,
                )
            elif args.subcommand == "show":
                res = engine.get_task(args.task_id)
                if res is None:
                    print(f"Task not found: {args.task_id}", file=sys.stderr)
                    return 1
            elif args.subcommand == "update":
                clear_rec = args.repeat == "none"
                rec = (
                    {
                        "frequency": args.repeat,
                        "interval": args.repeat_interval,
                        "mode": args.repeat_mode,
                        "lead_days": args.lead_days,
                        **({"ends_on": args.repeat_end} if args.repeat_end else {}),
                    }
                    if args.repeat and args.repeat != "none"
                    else None
                )
                clear_rem = bool(args.remind_at and args.remind_at.strip().lower() == "none")
                rem_val = None if clear_rem else args.remind_at
                meta = _parse_kv_metadata(args.meta) or {}
                if args.notes is not None:
                    meta["notes"] = args.notes
                upd_tags = None
                if args.tags is not None:
                    upd_tags = [] if [t.strip().lower() for t in args.tags] == ["none"] else args.tags
                res = engine.update_task(
                    args.task_id,
                    title=args.title,
                    description=args.description,
                    project_id=args.project_id,
                    scope=args.scope,
                    status=args.status,
                    priority=args.priority,
                    due_at=args.due_at,
                    defer_until=args.defer_until,
                    recurrence=rec,
                    clear_recurrence=clear_rec,
                    remind_at=rem_val,
                    clear_remind_at=clear_rem,
                    tags=upd_tags,
                    metadata=meta or None,
                    actor=args.actor,
                )
            elif args.subcommand == "done":
                res = engine.complete_task(args.task_id, actor=args.actor)
                if not args.json:
                    print(f"Completed {args.task_id}: {res['task']['title']}")
                    if res.get("next_occurrence"):
                        nxt = res["next_occurrence"]
                        print(f"Next occurrence: {nxt['id']} (due {nxt['due_at']})")
                    if res["newly_unblocked"]:
                        print("Newly unblocked:")
                        for t in res["newly_unblocked"]:
                            _print_item(t)
                    return 0
            elif args.subcommand == "reopen":
                res = engine.reopen_task(args.task_id, actor=args.actor)
                if not args.json:
                    extra = ""
                    if res["removed_spawned_task_ids"]:
                        extra = f" (removed spawned repeat {', '.join(res['removed_spawned_task_ids'])})"
                    print(f"Reopened {args.task_id}: {res['task']['title']}{extra}")
                    return 0
            elif args.subcommand == "delete":
                res = engine.delete_task(
                    args.task_id, permanent=args.permanent, actor=args.actor
                )
                if not args.json:
                    verb = "Permanently deleted" if args.permanent else "Moved to Trash"
                    print(f"{verb} task {args.task_id}: {res['title']}")
                    return 0
            elif args.subcommand == "warnings":
                res = engine.list_constraint_warnings()
                if not args.json:
                    if not res:
                        print("(no constraint warnings)")
                    for item in res:
                        print(f"{item['task_id']} | {item['scope']:6} | {item['title']}")
                        for w in item["warnings"]:
                            print(f"    ⚠ {w}")
                    return 0
            _print_output(res, as_json=args.json)

        elif args.command == "checklist":
            if args.subcommand == "list":
                task = engine.get_task(args.task_id)
                if task is None:
                    print(f"Task not found: {args.task_id}", file=sys.stderr)
                    return 1
                items = (task.get("metadata") or {}).get("checklist") or []
                if args.json:
                    print(json.dumps(items, indent=2, default=str))
                    return 0
                if not items:
                    print("(empty checklist)")
                    return 0
                for it in items:
                    mark = "[x]" if it.get("done") else "[ ]"
                    cid = it.get("id", "")
                    print(f"{mark} {it.get('text', '')} ({cid})")
                return 0
            elif args.subcommand == "add":
                ops = [{"op": "add", "text": txt} for txt in args.items]
                res = engine.apply_checklist_ops(args.task_id, ops, actor=args.actor)
            elif args.subcommand == "check":
                ops = [{"op": "set_done", "id": ref, "text": ref, "done": True} for ref in args.items]
                res = engine.apply_checklist_ops(args.task_id, ops, actor=args.actor)
            elif args.subcommand == "uncheck":
                ops = [{"op": "set_done", "id": ref, "text": ref, "done": False} for ref in args.items]
                res = engine.apply_checklist_ops(args.task_id, ops, actor=args.actor)
            elif args.subcommand == "rm":
                ops = [{"op": "remove", "id": ref, "text": ref} for ref in args.items]
                res = engine.apply_checklist_ops(args.task_id, ops, actor=args.actor)
            elif args.subcommand == "clear-checked":
                res = engine.apply_checklist_ops(args.task_id, [{"op": "clear_checked"}], actor=args.actor)
            elif args.subcommand == "mode":
                res = engine.apply_checklist_ops(
                    args.task_id,
                    [{"op": "set_ordered", "ordered": args.mode == "ordered"}],
                    actor=args.actor,
                )
            else:
                parser.error("Unknown checklist subcommand")
            if args.json:
                _print_output(res, as_json=True)
                return 0
            items = (res.get("metadata") or {}).get("checklist") or []
            for it in items:
                mark = "[x]" if it.get("done") else "[ ]"
                print(f"{mark} {it.get('text', '')} ({it.get('id', '')})")
            if not items:
                print("(empty checklist)")
            return 0

        elif args.command == "tag":
            if args.subcommand == "list":
                sort_map = {"most": "count_desc", "fewest": "count_asc", "alpha": "alpha"}
                res = engine.list_tags(
                    scope=args.scope,
                    include_shared=True,
                    include_done=args.include_done,
                    sort=sort_map[args.sort],
                )
                if args.json:
                    _print_output(res, as_json=True)
                    return 0
                if not res:
                    print("No tags found.")
                    return 0
                for item in res:
                    parts = [f"{item['open_count']} open"]
                    if item.get("done_count"):
                        parts.append(f"{item['done_count']} done")
                    if item.get("project_count"):
                        parts.append(f"{item['project_count']} proj")
                    print(f"  #{item['tag']} ({', '.join(parts)})")
                return 0
            elif args.subcommand == "rename":
                res = engine.rename_tag(args.old_tag, args.new_tag, actor=args.actor)
                if args.json:
                    _print_output(res, as_json=True)
                    return 0
                verb = "Merged" if res["merged"] else "Renamed"
                print(
                    f"{verb} #{res['old_tag']} -> #{res['new_tag']} "
                    f"({res['updated_tasks']} task(s), {res['updated_projects']} project(s))."
                )
                return 0
            elif args.subcommand == "delete":
                res = engine.delete_tag(args.tag, actor=args.actor)
                if args.json:
                    _print_output(res, as_json=True)
                    return 0
                print(
                    f"Deleted #{res['tag']} from {res['updated_tasks']} task(s), "
                    f"{res['updated_projects']} project(s)."
                )
                return 0

        elif args.command == "trash":
            if args.subcommand == "list":
                res = engine.list_trash()
                if args.json:
                    _print_output(res, as_json=True)
                    return 0
                if not res["projects"] and not res["tasks"]:
                    print("Trash is empty.")
                    return 0
                if res["projects"]:
                    print("Trashed Projects:")
                    for p in res["projects"]:
                        print(f"  {p['id']} | {p['scope']} | {p['title']} (deleted {p['deleted_at']})")
                if res["tasks"]:
                    print("Trashed Tasks:")
                    for t in res["tasks"]:
                        print(f"  {t['id']} | {t['scope']} | {t['title']} (deleted {t['deleted_at']})")
                return 0
            elif args.subcommand == "restore":
                item_id = args.item_id
                if item_id.startswith("p-") or engine.get_project(item_id, include_deleted=True):
                    res = engine.restore_project(item_id, actor=args.actor)
                    if not args.json:
                        print(f"Restored project {item_id}: {res['project']['title']}")
                        return 0
                else:
                    res = engine.restore_task(item_id, actor=args.actor)
                    if not args.json:
                        print(f"Restored task {item_id}: {res['task']['title']}")
                        return 0
                _print_output(res, as_json=True)
                return 0
            elif args.subcommand == "empty":
                res = engine.empty_trash(actor=args.actor)
                if args.json:
                    _print_output(res, as_json=True)
                    return 0
                print(
                    f"Emptied Trash ({res['deleted_projects']} project(s), {res['deleted_tasks']} task(s) purged)."
                )
                return 0

        elif args.command == "tz":
            if args.subcommand == "show":
                res = engine.get_all_timezones()
                if args.json:
                    _print_output(res, as_json=True)
                    return 0
                print(f"Default timezone: {res['default']}")
                for sc, tz_val in sorted(res["scopes"].items()):
                    print(f"  {sc}: {tz_val}")
                return 0
            elif args.subcommand == "set":
                res = engine.set_timezone(args.timezone, scope=args.scope, actor=args.actor)
                if args.json:
                    _print_output(res, as_json=True)
                    return 0
                target = f"scope '{args.scope}'" if args.scope else "household default"
                print(f"Set timezone for {target} to {args.timezone}")
                return 0

        elif args.command == "activity":
            rows = engine.list_activity(
                limit=args.limit,
                entity_type=args.entity_type,
                actor=args.actor,
                automations_only=args.automations,
            )
            if args.json:
                _print_output(rows, as_json=True)
                return 0
            if not rows:
                print("(no activity events)")
                return 0
            for ev in rows:
                det = ev.get("details") or {}
                summary = (
                    f"{det['title']}: {det['body']} (sent={det.get('sent', 0)}/{det.get('matched_devices', 0)})"
                    if ev["entity_type"] == "notification" and "title" in det and "body" in det
                    else (
                        det.get("note")
                        or det.get("title")
                        or det.get("error")
                        or (f"ops={det['ops_count']}" if "ops_count" in det else "")
                    )
                )
                extra = f" — {summary}" if summary else ""
                print(
                    f"{ev['created_at']} | {ev['actor']:16s} | {ev['entity_type']}:{ev['entity_id']} {ev['action']}{extra}"
                )
            return 0

        elif args.command == "dep":
            if args.subcommand == "add":
                dep_meta = _parse_kv_metadata(args.meta)
                if args.rearm_on_complete:
                    dep_meta = dict(dep_meta or {})
                    dep_meta["rearm_on_complete"] = True
                entity_id = args.task_id
                is_proj = entity_id.startswith("p-") or (
                    not entity_id.startswith("t-") and engine.get_project(entity_id) is not None
                )
                if is_proj:
                    res = engine.add_project_dependency(
                        entity_id,
                        args.dep_type,
                        target_task_id=args.target_task_id,
                        target_project_id=args.target_project_id,
                        unlock_at=args.unlock_at,
                        description=args.description,
                        source_query=args.source_query,
                        metadata=dep_meta,
                        actor=args.actor,
                    )
                else:
                    res = engine.add_dependency(
                        entity_id,
                        args.dep_type,
                        target_task_id=args.target_task_id,
                        target_project_id=args.target_project_id,
                        unlock_at=args.unlock_at,
                        description=args.description,
                        source_query=args.source_query,
                        metadata=dep_meta,
                        actor=args.actor,
                    )
            elif args.subcommand == "resolve":
                res = engine.resolve_dependency(
                    args.dependency_id,
                    status=args.status,
                    satisfied_by=args.actor,
                    note=args.note,
                )
            elif args.subcommand == "pending":
                res = engine.list_pending_external_dependencies(dep_type=args.dep_type)
            elif args.subcommand == "update":
                upd_meta = (
                    {"rearm_on_complete": bool(args.rearm_on_complete)}
                    if args.rearm_on_complete is not None
                    else None
                )
                res = engine.update_dependency(
                    args.dependency_id,
                    description=args.description,
                    source_query=args.source_query,
                    unlock_at=args.unlock_at,
                    metadata=upd_meta,
                    actor=args.actor,
                )
            _print_output(res, as_json=args.json)

        elif args.command == "export":
            opts = ExportOptions(
                include_completed=not args.no_completed,
                include_metadata=not args.clean,
                include_ids=not args.clean,
                include_frontmatter=not args.clean,
            )
            if args.project:
                proj = engine.get_project(args.project)
                if proj is None:
                    raise KeyError(f"Project not found: {args.project}")
                md = render_project_md(engine, proj, options=opts)
                if args.json:
                    _print_output({"project_id": proj["id"], "title": proj["title"], "markdown": md}, as_json=True)
                else:
                    print(md, end="")
            else:
                res = export_all_markdown(engine, output_dir=args.output_dir, options=opts)
                _print_output(res, as_json=args.json)

        elif args.command == "gmail":
            if args.subcommand == "status":
                connected_map = dict(list_connected_gmail_members())
                status_rows = [
                    {
                        "member": m,
                        "connected": m in connected_map,
                        "token_path": str(connected_map[m] if m in connected_map else get_gmail_token_path(m)),
                    }
                    for m in get_members()
                ]
                if args.json:
                    _print_output(status_rows, as_json=True)
                else:
                    for row in status_rows:
                        mark = "✓ connected" if row["connected"] else "✗ not connected"
                        print(f"{row['member']:12} | {mark:15} | {row['token_path']}")
                return 0
            client = ReadOnlyGmailClient(member=args.member)
            if args.subcommand == "auth":
                token_path = client.authorize_interactive()
                try:
                    from datetime import datetime, timezone
                    from household.monitor import _last_gmail_auth_event, _log_gmail_auth_event

                    eng = HouseholdEngine(db_path=args.db)
                    last = _last_gmail_auth_event(eng, member=client.member)
                    if last is not None and last[0] == "auth_alert_sent":
                        _log_gmail_auth_event(
                            eng,
                            "auth_recovered",
                            now_iso=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                            member=client.member,
                            details={"source": "hh gmail auth"},
                        )
                except Exception:
                    pass
                who = f" for {client.member}" if client.member else ""
                print(f"Saved read-only Gmail token{who} to {token_path}")
                return 0
            elif args.subcommand == "search":
                res = client.search_messages(
                    args.query,
                    max_results=args.max_results,
                    include_body=args.body,
                )
                if args.json:
                    _print_output(res, as_json=True)
                else:
                    if not res:
                        print("(no matching emails)")
                    for m in res:
                        print(f"{m['id']} | {m['date']} | {m['from']} | {m['subject']}")
                        if m.get("snippet"):
                            print(f"    {m['snippet'][:120]}")
                return 0

        elif args.command == "monitor":
            if args.subcommand == "run":
                res = run_default_email_monitor(
                    dry_run=args.dry_run,
                    notify=not args.no_notify,
                )
                _print_output(res, as_json=args.json)
            elif args.subcommand == "reminders":
                res = run_default_reminder_monitor(
                    dry_run=args.dry_run,
                    notify=not args.no_notify,
                )
                _print_output(res, as_json=args.json)
            elif args.subcommand == "digest":
                notifier = None if args.no_notify else NotificationService()
                scopes = [args.scope] if args.scope else None
                res = check_morning_briefings(
                    engine,
                    notifier=notifier,
                    dry_run=args.dry_run,
                    force=args.force,
                    scopes=scopes,
                )
                _print_output(res, as_json=args.json)
            elif args.subcommand == "digest-config":
                if args.enable and args.disable:
                    raise ValueError("Cannot pass both --enable and --disable")
                if args.enable or args.disable or args.time:
                    target_scope = args.scope or args.actor
                    enabled_val = True if args.enable else (False if args.disable else None)
                    res = engine.set_digest_settings(
                        target_scope,
                        enabled=enabled_val,
                        time=args.time,
                        actor=args.actor,
                    )
                elif args.scope:
                    res = engine.get_digest_settings(args.scope)
                else:
                    res = engine.get_all_digest_settings()
                _print_output(res, as_json=args.json)
            elif args.subcommand == "inbox":
                res = run_default_inbox_scan(
                    member=args.member,
                    query=args.query,
                    max_results=args.max_results,
                    tag=args.tag,
                    dry_run=args.dry_run,
                    notify=not args.no_notify,
                )
                if args.json:
                    _print_output(res, as_json=True)
                else:
                    mode = " (dry-run)" if res["dry_run"] else ""
                    print(
                        f"Inbox scan for {res['member']}{mode}: "
                        f"fetched={res['fetched']}, already_processed={res['skipped_processed']}, "
                        f"filtered={res['skipped_filtered']}, candidates={res['candidates']}, "
                        f"llm_called={res['llm_called']}"
                    )
                    items = res["proposed"] if res["dry_run"] else res["created"]
                    if not items:
                        print("  (no new tasks)")
                    for it in items:
                        tid = f"{it['id']} | " if it.get("id") else ""
                        due = f" due:{it['due_at']}" if it.get("due_at") else ""
                        print(f"  + {tid}{it['title']} #{res['tag']}{due}")
                return 0
            elif args.subcommand == "loop":
                res = run_monitor_loop(
                    once=args.once,
                    dry_run=args.dry_run,
                    notify=not args.no_notify,
                )
                if args.once:
                    _print_output(res, as_json=args.json)
                return 0

        elif args.command == "presence":
            if args.subcommand == "status":
                presence_rows = list_presence(member=args.member, place=args.place, db_path=args.db)
                if not args.json:
                    if not presence_rows:
                        print("(no presence events recorded yet)")
                        return 0
                    for pr in presence_rows:
                        state = "present" if pr["present"] else "away"
                        print(f"{pr['member']:<12} | {pr['place']:<12} | {state:<7} | {pr['source']} | {pr['updated_at']}")
                    return 0
                _print_output(presence_rows, as_json=True)
            elif args.subcommand == "log":
                entries = engine.list_activity(entity_type="presence", limit=args.limit)
                if not args.json:
                    if not entries:
                        print("(no presence activity logged yet)")
                        return 0
                    for ev in entries:
                        note = ev.get("details", {}).get("note") or ev.get("action")
                        print(f"{ev['created_at']} | {ev['entity_id']:<20} | {note}")
                    return 0
                _print_output(entries, as_json=True)
            elif args.subcommand == "token":
                if args.token_action == "set":
                    status, plain = set_geofency_token(args.member, token=args.token)
                    if not args.json:
                        print(f"Geofency webhook token configured for {args.member} (stored hashed in {status['path']}).")
                        print(f"Token (shown once — store safely):\n  {plain}")
                        print("Send POST to /api/webhooks/geofency using any of:")
                        print(f"  - HTTP Basic Auth (Geofency): Username={args.member} (or blank), Password={plain}")
                        print(f"  - Header: Authorization: Bearer {plain}")
                        print("  - Fallback query param: /api/webhooks/geofency?token=<TOKEN>")
                        return 0
                    _print_output({"status": status, "token": plain}, as_json=True)
                elif args.token_action == "revoke":
                    removed = revoke_geofency_token(args.member)
                    status = get_geofency_status()
                    if not args.json:
                        if removed:
                            print(f"Revoked Geofency webhook token for {args.member}.")
                        else:
                            print(f"No Geofency webhook token was configured for {args.member}.")
                        return 0
                    _print_output({"revoked": removed, "status": status}, as_json=True)
                elif args.token_action == "status":
                    status = get_geofency_status()
                    if not args.json:
                        print(f"Webhooks file: {status['path']}")
                        for m, info in status["members"].items():
                            state = f"configured (updated {info['updated_at']})" if info["configured"] else "not configured"
                            print(f"  {m}: {state}")
                        return 0
                    _print_output(status, as_json=True)
            elif args.subcommand == "forward":
                if args.forward_action == "add":
                    added = add_geofency_forward(
                        args.member,
                        args.url,
                        name=args.name,
                        method=args.method,
                    )
                    if not args.json:
                        print(
                            f"Configured Geofency forward '{added['name']}' for {added['member']}: "
                            f"{added['method']} {added['url_redacted']}"
                        )
                        return 0
                    _print_output(added, as_json=True)
                elif args.forward_action == "remove":
                    removed_count = remove_geofency_forward(args.member, name=args.name)
                    if not args.json:
                        print(f"Removed {removed_count} forwarding target(s) for {args.member}.")
                        return 0
                    _print_output({"removed": removed_count}, as_json=True)
                elif args.forward_action == "list":
                    fwd_rows = list_geofency_forwards(member=args.member)
                    if not args.json:
                        if not fwd_rows:
                            print("(no Geofency forwarding targets configured)")
                            return 0
                        for f in fwd_rows:
                            print(f"{f['member']:<12} | {f['name']:<12} | {f['method']:<4} | {f['url_redacted']}")
                        return 0
                    _print_output(fwd_rows, as_json=True)

        elif args.command == "web":
            return _handle_web_command(args)

    except (KeyError, ValueError, FileNotFoundError, RuntimeError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main())

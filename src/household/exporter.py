"""Customizable Markdown exporter for household projects and Next Actions."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

from household.config import get_export_dir, get_scopes
from household.engine import HouseholdEngine, slugify, utc_now
from household.types import ProjectDict, TaskDict


@dataclass
class ExportOptions:
    scopes_order: tuple[str, ...] | None = None
    include_completed: bool = True
    include_metadata: bool = True
    include_ids: bool = True
    include_frontmatter: bool = True


def _format_task_line(
    task: TaskDict,
    *,
    include_project: bool = True,
    include_ids: bool = True,
) -> str:
    checkbox = "[x]" if task["status"] == "done" else "[ ]"
    id_suffix = f" (`{task['id']}`)" if include_ids else ""
    parts: list[str] = [f"- {checkbox} **{task['title']}**{id_suffix}"]
    badges: list[str] = []
    if include_project and task.get("project_title"):
        badges.append(f"project: {task['project_title']}")
    eff_prio = task.get("effective_priority") or task.get("priority")
    if eff_prio == "high":
        badges.append("HIGH" + (" (due soon)" if task.get("due_escalated") else ""))
    elif eff_prio == "low":
        badges.append("low")
    if task.get("due_at"):
        badges.append(f"due: {task['due_at']}")
    if task.get("remind_at") and not task.get("reminded_at"):
        badges.append(f"remind: {task['remind_at']}")
    rec = task.get("recurrence")
    if rec:
        freq = rec["frequency"]
        iv = rec.get("interval", 1)
        label = freq if iv == 1 else f"every {iv} {freq}"
        if rec.get("mode") == "after_completion":
            label += " (after done)"
        badges.append(f"repeat: {label}")
    if task.get("unblocks_count", 0) > 0:
        badges.append(f"unblocks: {task['unblocks_count']}")
    tags = task.get("tags") or []
    if tags:
        badges.append(" ".join(f"#{t}" for t in tags))
    if badges:
        parts.append(f" — _{', '.join(badges)}_")
    return "".join(parts)


def _append_task_details(lines: list[str], task: TaskDict) -> None:
    if task.get("description"):
        lines.append(f"  - {task['description']}")
    meta = task.get("metadata") or {}
    checklist = meta.get("checklist")
    ordered = bool(meta.get("checklist_ordered", False))
    if isinstance(checklist, list):
        step = 0
        for item in checklist:
            if isinstance(item, dict) and item.get("text"):
                step += 1
                mark = "[x]" if item.get("done") else "[ ]"
                prefix = f"{step}." if ordered else "-"
                lines.append(f"  {prefix} {mark} {item['text']}")
    notes = meta.get("notes")
    if notes:
        for note_line in str(notes).splitlines():
            lines.append(f"  - {note_line}" if note_line.strip() else "")


def render_next_actions_md(
    engine: HouseholdEngine,
    *,
    options: ExportOptions | None = None,
    as_of: datetime | None = None,
) -> str:
    opts = options or ExportOptions()
    now = as_of or utc_now()
    actions = engine.next_actions(as_of=now)

    lines: list[str] = [
        "# Next Actions",
        "",
        f"_Generated: {now.strftime('%Y-%m-%d %H:%M UTC')}_",
        "",
    ]

    if not actions:
        lines.append("All clear! No unblocked tasks right now.")
        lines.append("")
        return "\n".join(lines)

    # Group by scope preserving configured order, plus any custom scopes
    scopes_order = opts.scopes_order if opts.scopes_order is not None else get_scopes()
    grouped: dict[str, list[TaskDict]] = {s: [] for s in scopes_order}
    for task in actions:
        scope = task["scope"]
        grouped.setdefault(scope, []).append(task)

    for scope, tasks in grouped.items():
        if not tasks:
            continue
        lines.append(f"## {scope}")
        lines.append("")
        for t in tasks:
            lines.append(_format_task_line(t, include_project=True, include_ids=opts.include_ids))
            _append_task_details(lines, t)
        lines.append("")

    return "\n".join(lines)


def render_project_md(
    engine: HouseholdEngine,
    project: ProjectDict,
    *,
    options: ExportOptions | None = None,
    as_of: datetime | None = None,
) -> str:
    opts = options or ExportOptions()
    now = as_of or utc_now()
    tasks = engine.list_tasks(project_id=project["id"], as_of=now)

    actionable = [t for t in tasks if t["is_actionable"]]
    blocked = [t for t in tasks if t["status"] in ("todo", "in_progress") and not t["is_actionable"]]
    completed = [t for t in tasks if t["status"] == "done"]

    lines: list[str] = []
    if opts.include_frontmatter:
        lines.extend([
            "---",
            f"id: {project['id']}",
            f"scope: {project['scope']}",
            f"status: {project['status']}",
            f"priority: {project['priority']}",
        ])
        if project.get("due_at"):
            lines.append(f"due_at: {project['due_at']}")
        if project.get("defer_until"):
            lines.append(f"defer_until: {project['defer_until']}")
        proj_rec = project.get("recurrence")
        if proj_rec:
            lines.append(f"repeat: {proj_rec['frequency']}/{proj_rec['interval']} ({proj_rec['mode']})")
        if project.get("tags"):
            lines.append(f"tags: {', '.join(project['tags'])}")
        lines.extend([
            f"updated_at: {project['updated_at']}",
            "---",
            "",
        ])

    lines.extend([
        f"# {project['title']}",
        "",
    ])
    if project.get("description"):
        lines.extend([project["description"], ""])

    if project.get("metadata"):
        notes = project["metadata"].get("notes")
        if notes and (opts.include_metadata or not opts.include_frontmatter):
            if opts.include_metadata:
                lines.append("## Notes")
                lines.append("")
            lines.append(str(notes))
            lines.append("")
        if opts.include_metadata:
            other_meta = {
                k: v
                for k, v in project["metadata"].items()
                if k not in ("notes", "due_at", "defer_until", "recurrence", "tags", "last_roll")
            }
            if other_meta:
                lines.append("## Metadata")
                lines.append("")
                for k, v in sorted(other_meta.items()):
                    lines.append(f"- **{k}:** {v}")
                lines.append("")

    is_share_mode = not opts.include_frontmatter
    is_list = project.get("status") == "list"
    scope_suffix = (lambda t: f" _[{t['scope']}]_") if opts.include_ids else (lambda _t: "")

    if is_share_mode and is_list:
        open_items = [*actionable, *blocked]
        if open_items:
            for t in open_items:
                lines.append(
                    f"{_format_task_line(t, include_project=False, include_ids=opts.include_ids)}{scope_suffix(t)}"
                )
                _append_task_details(lines, t)
            lines.append("")
        elif not (opts.include_completed and completed):
            lines.append("_No items yet_")
            lines.append("")

        if opts.include_completed and completed:
            lines.append("## Done")
            lines.append("")
            for t in completed:
                lines.append(
                    f"{_format_task_line(t, include_project=False, include_ids=opts.include_ids)}{scope_suffix(t)}"
                )
                _append_task_details(lines, t)
            lines.append("")

        return "\n".join(lines)

    next_heading = "## To Do" if is_share_mode else f"## Next Actions ({len(actionable)})"
    blocked_heading = "## Waiting" if is_share_mode else f"## Blocked / Waiting ({len(blocked)})"
    done_heading = "## Completed" if is_share_mode else f"## Completed ({len(completed)})"

    lines.append(next_heading)
    lines.append("")
    if actionable:
        for t in actionable:
            lines.append(
                f"{_format_task_line(t, include_project=False, include_ids=opts.include_ids)}{scope_suffix(t)}"
            )
            _append_task_details(lines, t)
    else:
        lines.append("_None_")
    lines.append("")

    lines.append(blocked_heading)
    lines.append("")
    if blocked:
        for t in blocked:
            lines.append(
                f"{_format_task_line(t, include_project=False, include_ids=opts.include_ids)}{scope_suffix(t)}"
            )
            _append_task_details(lines, t)
            for b in t["blockers"]:
                bid = f" (`{b['id']}`)" if (opts.include_ids and b.get("id")) else ""
                lines.append(f"  - Blocked by [{b['dep_type']}]{bid}: {b['description']}")
    else:
        lines.append("_None_")
    lines.append("")

    if opts.include_completed and completed:
        lines.append(done_heading)
        lines.append("")
        for t in completed:
            lines.append(
                f"{_format_task_line(t, include_project=False, include_ids=opts.include_ids)}{scope_suffix(t)}"
            )
            _append_task_details(lines, t)
        lines.append("")

    return "\n".join(lines)


def _project_export_filenames(projects: list[ProjectDict]) -> dict[str, str]:
    """Map each project's ID to a collision-free readable filename stem."""
    base_counts: dict[str, int] = {}
    bases: dict[str, str] = {}
    for p in projects:
        base = slugify(p["title"])
        bases[p["id"]] = base
        base_counts[base] = base_counts.get(base, 0) + 1
    out: dict[str, str] = {}
    used: set[str] = set()
    for p in projects:
        pid = p["id"]
        base = bases[pid]
        stem = f"{base}-{pid}" if base_counts[base] > 1 else base
        if stem in used:
            stem = f"{base}-{pid}"
        idx = 2
        candidate = stem
        while candidate in used:
            candidate = f"{stem}-{idx}"
            idx += 1
        used.add(candidate)
        out[pid] = candidate
    return out


def _escape_md_cell(value: str) -> str:
    return value.replace("\n", " ").replace("\r", " ").replace("|", "\\|").replace("[", "\\[").replace("]", "\\]")


def render_index_md(
    engine: HouseholdEngine,
    *,
    as_of: datetime | None = None,
    filenames: dict[str, str] | None = None,
    tasks_by_project: dict[str, list[TaskDict]] | None = None,
) -> str:
    now = as_of or utc_now()
    projects = engine.list_projects()
    file_map = filenames if filenames is not None else _project_export_filenames(projects)
    lines: list[str] = [
        "# Household Projects",
        "",
        f"_Generated: {now.strftime('%Y-%m-%d %H:%M UTC')}_",
        "",
        "- [Next Actions](./next-actions.md)",
        "",
        "| Project | Scope | Status | Due | Repeat | Tags | Next | Blocked | Done |",
        "| :--- | :--- | :--- | :--- | :--- | :--- | ---: | ---: | ---: |",
    ]
    for p in projects:
        tasks = (
            tasks_by_project.get(p["id"], [])
            if tasks_by_project is not None
            else engine.list_tasks(project_id=p["id"], as_of=now)
        )
        n_next = sum(1 for t in tasks if t["is_actionable"])
        n_blocked = sum(1 for t in tasks if t["status"] in ("todo", "in_progress") and not t["is_actionable"])
        n_done = sum(1 for t in tasks if t["status"] == "done")
        due_cell = p.get("due_at") or "—"
        rec = p.get("recurrence")
        rep_cell = f"{rec['frequency']}/{rec['interval']}" if rec else "—"
        tags_cell = " ".join(f"#{t}" for t in (p.get("tags") or [])) or "—"
        stem = file_map[p["id"]]
        lines.append(
            f"| [{_escape_md_cell(p['title'])}](./projects/{stem}.md) | {_escape_md_cell(p['scope'])} | {p['status']} | {due_cell} | {rep_cell} | {_escape_md_cell(tags_cell)} | {n_next} | {n_blocked} | {n_done} |"
        )
    lines.append("")
    return "\n".join(lines)


def export_all_markdown(
    engine: HouseholdEngine,
    output_dir: Path | str | None = None,
    *,
    options: ExportOptions | None = None,
    as_of: datetime | None = None,
) -> dict[str, Any]:
    """Write index.md, next-actions.md, and per-project markdown files."""
    out = Path(output_dir) if output_dir is not None else get_export_dir()
    projects_dir = out / "projects"
    projects_dir.mkdir(parents=True, exist_ok=True)

    now = as_of or utc_now()
    written: list[str] = []

    projects = engine.list_projects()
    file_map = _project_export_filenames(projects)
    all_tasks = engine.list_tasks(as_of=now)
    tasks_by_project: dict[str, list[TaskDict]] = {}
    for t in all_tasks:
        pid = t.get("project_id")
        if pid is not None:
            tasks_by_project.setdefault(pid, []).append(t)

    next_path = out / "next-actions.md"
    next_path.write_text(render_next_actions_md(engine, options=options, as_of=now), encoding="utf-8")
    written.append(str(next_path))

    index_path = out / "index.md"
    index_path.write_text(
        render_index_md(engine, as_of=now, filenames=file_map, tasks_by_project=tasks_by_project),
        encoding="utf-8",
    )
    written.append(str(index_path))

    expected_names: set[str] = set()
    for project in projects:
        filename = f"{file_map[project['id']]}.md"
        expected_names.add(filename)
        proj_path = projects_dir / filename
        proj_path.write_text(
            render_project_md(engine, project, options=options, as_of=now),
            encoding="utf-8",
        )
        written.append(str(proj_path))

    # Clean up stale exported project files (e.g. after a project rename or delete)
    for existing_md in projects_dir.glob("*.md"):
        if existing_md.name not in expected_names:
            existing_md.unlink()

    return {"output_dir": str(out), "files": written}

"""Interactive & non-interactive onboarding wizard (`hh init`)."""

from __future__ import annotations

import json
import os
import shlex
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any, Callable
from xml.sax.saxutils import escape as xml_escape

from household.config import SHARED_SCOPE, get_project_root
from household.engine import HouseholdEngine, validate_timezone
from household.notifications import ensure_vapid_keys, update_vapid_subject


def detect_local_timezone() -> str:
    """Best-effort detection of the host's IANA timezone name (macOS/Linux)."""
    tz_env = os.environ.get("TZ", "").strip()
    if tz_env:
        try:
            return validate_timezone(tz_env).key
        except ValueError:
            pass
    localtime = Path("/etc/localtime")
    try:
        if localtime.is_symlink():
            target = str(localtime.resolve())
            marker = "/zoneinfo/"
            if marker in target:
                candidate = target.split(marker, 1)[1]
                return validate_timezone(candidate).key
    except Exception:
        pass
    etc_timezone = Path("/etc/timezone")
    try:
        if etc_timezone.is_file():
            candidate = etc_timezone.read_text(encoding="utf-8").strip()
            if candidate:
                return validate_timezone(candidate).key
    except Exception:
        pass
    return "UTC"


def detect_tailscale_url() -> str | None:
    """Best-effort detection of this host's Tailscale HTTPS hostname."""
    candidates = [
        shutil.which("tailscale"),
        "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
    ]
    for binary in candidates:
        if not binary or not Path(binary).exists():
            continue
        try:
            res = subprocess.run(
                [binary, "status", "--json"],
                capture_output=True,
                text=True,
                timeout=3,
            )
            if res.returncode != 0:
                continue
            data = json.loads(res.stdout)
            dns = str((data.get("Self") or {}).get("DNSName") or "").strip().rstrip(".")
            if dns:
                return f"https://{dns}"
        except Exception:
            continue
    return None


def _validate_no_newlines(value: str, label: str) -> str:
    if "\n" in value or "\r" in value or "\x00" in value:
        raise ValueError(f"{label} must not contain newline or NUL characters")
    return value


def _systemd_quote(value: str) -> str:
    escaped = value.replace("%", "%%").replace("\\", "\\\\").replace('"', '\\"')
    return f'"{escaped}"'


def render_launchagent_plist(repo_dir: Path, user_home: Path | None = None) -> str:
    """Render deploy/com.household.web.plist with concrete REPO_DIR and HOME paths."""
    home = _validate_no_newlines(str((user_home or Path.home()).expanduser().resolve()), "user_home")
    repo = _validate_no_newlines(str(repo_dir.expanduser().resolve()), "repo_dir")
    template_path = Path(repo) / "deploy" / "com.household.web.plist"
    if not template_path.exists():
        # Fall back to the package's own repo template (e.g., when initializing a separate HOUSEHOLD_HOME)
        template_path = get_project_root() / "deploy" / "com.household.web.plist"
    raw = template_path.read_text(encoding="utf-8")
    return raw.replace("{{REPO_DIR}}", xml_escape(repo)).replace("{{HOME}}", xml_escape(home))


def render_systemd_unit(repo_dir: Path, user_home: Path | None = None) -> str:
    """Render deploy/household-web.service with concrete REPO_DIR and HOME paths."""
    home = _validate_no_newlines(str((user_home or Path.home()).expanduser().resolve()), "user_home")
    repo = _validate_no_newlines(str(repo_dir.expanduser().resolve()), "repo_dir")
    template_path = Path(repo) / "deploy" / "household-web.service"
    if not template_path.exists():
        template_path = get_project_root() / "deploy" / "household-web.service"
    raw = template_path.read_text(encoding="utf-8")
    needs_systemd_escape = any(ch in repo for ch in (' ', '\t', '%', '"', '\\'))
    safe_repo = _systemd_quote(repo) if needs_systemd_escape else repo
    safe_exec = (
        _systemd_quote(f"{repo}/.venv/bin/hh-web")
        if needs_systemd_escape
        else f"{repo}/.venv/bin/hh-web"
    )
    rendered = raw.replace("ExecStart={{REPO_DIR}}/.venv/bin/hh-web", f"ExecStart={safe_exec}")
    return rendered.replace("{{REPO_DIR}}", safe_repo).replace("{{HOME}}", _systemd_quote(home) if any(ch in home for ch in (' ', '\t', '%', '"', '\\')) else home)


def build_service_commands(
    repo_dir: Path,
    user_home: Path | None = None,
    *,
    platform: str | None = None,
) -> list[dict[str, Any]]:
    """Return the exact service/OpenClaw setup commands for a given repo directory."""
    repo = repo_dir.expanduser().resolve()
    home = (user_home or Path.home()).expanduser().resolve()
    plat = platform or sys.platform
    hh_bin = repo / ".venv" / "bin" / "hh"
    mcp_bin = repo / ".venv" / "bin" / "hh-mcp"
    if plat == "darwin":
        svc_dst = home / "Library" / "LaunchAgents" / "com.household.web.plist"
        svc_label = "Start hh-web LaunchAgent"
    elif plat.startswith("linux"):
        svc_dst = home / ".config" / "systemd" / "user" / "household-web.service"
        svc_label = "Start hh-web systemd user service"
    else:
        svc_dst = None
        svc_label = "Start hh-web server"
    mcp_json = json.dumps(
        {
            "command": str(mcp_bin),
            "cwd": str(repo),
            "env": {"HOUSEHOLD_HOME": str(repo)},
        },
        separators=(",", ":"),
    )
    start_argv = [str(hh_bin), "web", "start"]
    start_shell = (
        f"{shlex.join(start_argv)}  # installs {svc_dst}"
        if svc_dst is not None
        else f"{shlex.quote(str(repo / '.venv' / 'bin' / 'hh-web'))}  # run directly in foreground"
    )
    mcp_argv = ["openclaw", "mcp", "set", "household", mcp_json]
    email_argv = [
        "openclaw", "cron", "add", "Email blocker monitor",
        "--every", "15m",
        "--command", f"{shlex.quote(str(hh_bin))} monitor run",
        "--command-cwd", str(repo),
    ]
    reminders_argv = [
        "openclaw", "cron", "add", "Task reminders",
        "--every", "5m",
        "--command", f"{shlex.quote(str(hh_bin))} monitor reminders",
        "--command-cwd", str(repo),
    ]
    digest_argv = [
        "openclaw", "cron", "add", "Morning briefing",
        "--every", "5m",
        "--command", f"{shlex.quote(str(hh_bin))} monitor digest",
        "--command-cwd", str(repo),
    ]
    backup_argv = [
        "openclaw", "cron", "add", "Daily SQLite backup",
        "--every", "24h",
        "--command", f"{shlex.quote(str(hh_bin))} backup run --keep 14",
        "--command-cwd", str(repo),
    ]
    return [
        {
            "label": svc_label,
            "argv": start_argv,
            "shell": start_shell,
        },
        {
            "label": "Expose hh-web over private Tailscale HTTPS",
            "argv": ["tailscale", "serve", "--bg", "8787"],
            "shell": "tailscale serve --bg 8787",
        },
        {
            "label": "Register Household MCP server in OpenClaw",
            "argv": mcp_argv,
            "shell": shlex.join(mcp_argv),
        },
        {
            "label": "Add Email blocker monitor cron (15m, zero-LLM)",
            "argv": email_argv,
            "shell": shlex.join(email_argv),
        },
        {
            "label": "Add Task reminders cron (5m, zero-LLM)",
            "argv": reminders_argv,
            "shell": shlex.join(reminders_argv),
        },
        {
            "label": "Add Morning briefing cron (5m, zero-LLM)",
            "argv": digest_argv,
            "shell": shlex.join(digest_argv),
        },
        {
            "label": "Add Daily SQLite backup cron (daily, 14-day rotation, zero-LLM)",
            "argv": backup_argv,
            "shell": shlex.join(backup_argv),
        },
    ]


def _parse_members(raw: str | list[str]) -> list[str]:
    parts = raw.split(",") if isinstance(raw, str) else list(raw)
    seen: set[str] = set()
    out: list[str] = []
    for item in parts:
        name = str(item).strip()
        if not name or name.lower() == SHARED_SCOPE.lower():
            continue
        low = name.lower()
        if low not in seen:
            seen.add(low)
            out.append(name)
    if not out:
        raise ValueError("At least one household member name is required (e.g. 'Alice, Bob').")
    return out


def run_init_wizard(
    *,
    home_dir: Path | str | None = None,
    members: str | list[str] | None = None,
    admin: str | None = None,
    timezone_name: str | None = None,
    vapid_subject: str | None = None,
    force: bool = False,
    dry_run: bool = False,
    install_services: bool = False,
    non_interactive: bool = False,
    input_fn: Callable[[str], str] = input,
    print_fn: Callable[[str], None] = print,
) -> dict[str, Any]:
    """Initialize a Household installation (config, SQLite DB, VAPID keys, service commands)."""
    repo_dir = Path(home_dir).expanduser().resolve() if home_dir else get_project_root()
    data_dir = repo_dir / "data"
    cfg_path = data_dir / "household_config.json"
    db_path = data_dir / "household.db"
    vapid_path = data_dir / "vapid_keys.json"

    existing_cfg: dict[str, Any] = {}
    if cfg_path.exists():
        try:
            loaded = json.loads(cfg_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                existing_cfg = loaded
        except Exception:
            existing_cfg = {}

    # 1. Gather members
    if members is None:
        if existing_cfg.get("members") and not force and non_interactive:
            resolved_members = _parse_members(existing_cfg["members"])
        elif non_interactive:
            raise ValueError("--members is required in non-interactive mode (e.g. --members Alice,Bob).")
        else:
            default_m = ", ".join(existing_cfg.get("members") or [])
            prompt = f"Household members (comma-separated){f' [{default_m}]' if default_m else ''}: "
            entered = input_fn(prompt).strip() or default_m
            resolved_members = _parse_members(entered)
    else:
        resolved_members = _parse_members(members)

    # 2. Gather admin member
    if admin is None:
        default_admin = existing_cfg.get("admin") or resolved_members[0]
        if default_admin.lower() not in {m.lower() for m in resolved_members}:
            default_admin = resolved_members[0]
        if non_interactive or len(resolved_members) == 1:
            resolved_admin = default_admin
        else:
            entered = input_fn(f"Admin member for system alerts [{default_admin}]: ").strip() or default_admin
            resolved_admin = next(
                (m for m in resolved_members if m.lower() == entered.lower()),
                resolved_members[0],
            )
    else:
        resolved_admin = next(
            (m for m in resolved_members if m.lower() == admin.strip().lower()),
            None,
        )
        if resolved_admin is None:
            raise ValueError(
                f"Admin '{admin}' must be one of the configured members: {', '.join(resolved_members)}"
            )

    # 3. Gather default IANA timezone
    detected_tz = detect_local_timezone()
    if timezone_name is None:
        if non_interactive:
            resolved_tz = detected_tz
        else:
            entered = input_fn(f"Default IANA timezone [{detected_tz}]: ").strip() or detected_tz
            resolved_tz = validate_timezone(entered).key
    else:
        resolved_tz = validate_timezone(timezone_name).key

    # 4. Gather optional VAPID subject / Tailscale HTTPS URL
    if vapid_subject is None:
        if non_interactive:
            resolved_subject: str | None = None
        else:
            detected_url = detect_tailscale_url() or ""
            hint = f" [{detected_url}]" if detected_url else " (e.g. https://host.tailnet.ts.net, or leave blank)"
            entered = input_fn(f"Tailscale HTTPS URL for push alerts (iOS/Android){hint}: ").strip() or detected_url
            resolved_subject = entered or None
    else:
        resolved_subject = vapid_subject.strip() or None

    if resolved_subject is not None and not (
        resolved_subject.startswith("https://") or resolved_subject.startswith("mailto:")
    ):
        raise ValueError(
            f"VAPID subject must start with 'https://' or 'mailto:' (got '{resolved_subject}')."
        )

    actions: list[str] = []
    config_payload = {"members": resolved_members, "admin": resolved_admin}

    if not dry_run:
        data_dir.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(data_dir, 0o700)
        except OSError:
            pass

        if not cfg_path.exists() or force or members is not None or admin is not None:
            cfg_path.write_text(json.dumps(config_payload, indent=2) + "\n", encoding="utf-8")
            actions.append(f"Wrote {cfg_path}")
        else:
            actions.append(f"Kept existing {cfg_path}")

        # Initialize DB + default timezone (temporarily point config path to our newly written file)
        prev_cfg_env = os.environ.get("HOUSEHOLD_CONFIG_PATH")
        os.environ["HOUSEHOLD_CONFIG_PATH"] = str(cfg_path)
        try:
            engine = HouseholdEngine(db_path=db_path)
            engine.set_timezone(resolved_tz, actor="init")
        finally:
            if prev_cfg_env is None:
                os.environ.pop("HOUSEHOLD_CONFIG_PATH", None)
            else:
                os.environ["HOUSEHOLD_CONFIG_PATH"] = prev_cfg_env
        actions.append(f"Initialized SQLite DB at {db_path} (timezone: {resolved_tz})")

        vapid_existed = vapid_path.exists()
        ensure_vapid_keys(vapid_path)
        if resolved_subject:
            update_vapid_subject(resolved_subject, keys_path=vapid_path)
        actions.append(
            f"{'Updated' if vapid_existed else 'Generated'} VAPID push keys at {vapid_path}"
        )
    else:
        actions.append(f"[dry-run] Would write {cfg_path}: {json.dumps(config_payload)}")
        actions.append(f"[dry-run] Would initialize {db_path} with timezone {resolved_tz}")
        actions.append(f"[dry-run] Would ensure VAPID keys at {vapid_path}")

    service_cmds = build_service_commands(repo_dir)
    installed_services: list[dict[str, Any]] = []

    if install_services:
        for cmd in service_cmds:
            if dry_run:
                installed_services.append({"label": cmd["label"], "dry_run": True, "ok": True})
                continue
            exe = cmd["argv"][0]
            if not (Path(exe).exists() or shutil.which(exe)):
                installed_services.append(
                    {"label": cmd["label"], "ok": False, "error": f"Command not found: {exe}"}
                )
                continue
            try:
                proc = subprocess.run(cmd["argv"], capture_output=True, text=True, timeout=30)
                installed_services.append(
                    {
                        "label": cmd["label"],
                        "ok": proc.returncode == 0,
                        "output": (proc.stdout or proc.stderr).strip(),
                    }
                )
            except (subprocess.TimeoutExpired, OSError) as exc:
                installed_services.append(
                    {"label": cmd["label"], "ok": False, "error": str(exc)}
                )

    return {
        "home_dir": str(repo_dir),
        "config_path": str(cfg_path),
        "db_path": str(db_path),
        "vapid_path": str(vapid_path),
        "config": config_payload,
        "timezone": resolved_tz,
        "vapid_subject": resolved_subject,
        "dry_run": dry_run,
        "actions": actions,
        "service_commands": [c["shell"] for c in service_cmds],
        "installed_services": installed_services,
    }

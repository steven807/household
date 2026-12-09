"""Configuration and default paths for Household Agent."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

SHARED_SCOPE: str = "Shared"


def get_project_root() -> Path:
    """Return the repository root (or HOUSEHOLD_HOME if set)."""
    env_home = os.environ.get("HOUSEHOLD_HOME")
    if env_home:
        return Path(env_home).expanduser().resolve()
    return Path(__file__).resolve().parents[2]


def get_db_path() -> Path:
    """Return the SQLite database path."""
    env_db = os.environ.get("HOUSEHOLD_DB_PATH")
    if env_db:
        return Path(env_db).expanduser().resolve()
    return get_project_root() / "data" / "household.db"


def get_config_path() -> Path:
    """Return the household JSON config path (data/household_config.json)."""
    env_cfg = os.environ.get("HOUSEHOLD_CONFIG_PATH")
    if env_cfg:
        return Path(env_cfg).expanduser().resolve()
    return get_project_root() / "data" / "household_config.json"


def _load_file_config() -> dict[str, Any]:
    path = get_config_path()
    if not path.exists():
        raise RuntimeError(
            f"Household config file not found at {path}. "
            'Create it with e.g. {"members": ["Alice", "Bob"], "primary_member": "Alice"}.'
        )
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        raise RuntimeError(f"Invalid JSON in household config file {path}: {exc}") from exc
    if not isinstance(data, dict):
        raise RuntimeError(f"Household config file {path} must contain a JSON object.")
    return data


def get_members() -> tuple[str, ...]:
    """Return configured household members (1..N) exclusively from data/household_config.json."""
    cfg = _load_file_config()
    cfg_members = cfg.get("members")
    if not isinstance(cfg_members, list):
        raise RuntimeError(
            f"Household config {get_config_path()} must specify a non-empty 'members' list."
        )
    seen: set[str] = set()
    out: list[str] = []
    for raw in cfg_members:
        name = str(raw).strip()
        if not name or name.lower() == SHARED_SCOPE.lower():
            continue
        low = name.lower()
        if low not in seen:
            seen.add(low)
            out.append(name)
    if not out:
        raise RuntimeError(
            f"Household config {get_config_path()} must contain at least one member name."
        )
    return tuple(out)


def get_shared_scope() -> str:
    """Return the built-in shared scope ('Shared')."""
    return SHARED_SCOPE


def get_scopes() -> tuple[str, ...]:
    """Return all scopes: configured members plus the built-in 'Shared' scope."""
    return (*get_members(), SHARED_SCOPE)


def get_admin() -> str:
    """Return the household admin member (for system alerts like Gmail re-auth), defaulting to first member."""
    members = get_members()
    cfg = _load_file_config()
    cfg_admin = str(cfg.get("admin") or "").strip()
    if cfg_admin:
        for m in members:
            if m.lower() == cfg_admin.lower():
                return m
    return members[0]


def resolve_member(name: str | None) -> str | None:
    """Match a name case-insensitively against configured members, or return None if not a member."""
    if name:
        low = name.strip().lower()
        for m in get_members():
            if m.lower() == low:
                return m
    return None


def get_household_config() -> dict[str, Any]:
    """Return the resolved household configuration dictionary for API/PWA consumers."""
    members = get_members()
    scopes = get_scopes()
    admin = get_admin()
    return {
        "members": list(members),
        "shared_scope": SHARED_SCOPE,
        "scopes": list(scopes),
        "admin": admin,
    }


def get_export_dir() -> Path:
    """Return the default directory for Markdown exports."""
    env_export = os.environ.get("HOUSEHOLD_EXPORT_DIR")
    if env_export:
        return Path(env_export).expanduser().resolve()
    return get_project_root() / "exports"

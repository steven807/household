"""Configuration and default paths for Household Agent."""

from __future__ import annotations

import json
import os
import secrets
import shutil
from pathlib import Path
from typing import Any

SHARED_SCOPE: str = "Shared"


def write_private_file(path: Path, content: str) -> None:
    """Atomically write UTF-8 text to `path` with mode 0600 (no world-readable window)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.parent / f".{path.name}.{os.getpid()}.{secrets.token_hex(6)}.tmp"
    fd = os.open(tmp_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(content)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, path)
    except BaseException:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise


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


def get_auth_path() -> Path:
    """Return the optional web auth config path (data/web_auth.json)."""
    env_auth = os.environ.get("HOUSEHOLD_AUTH_PATH")
    if env_auth:
        return Path(env_auth).expanduser().resolve()
    return get_project_root() / "data" / "web_auth.json"


def get_webhooks_path() -> Path:
    """Return the secret webhook token config path (data/webhooks.json)."""
    env_hooks = os.environ.get("HOUSEHOLD_WEBHOOKS_PATH")
    if env_hooks:
        return Path(env_hooks).expanduser().resolve()
    return get_project_root() / "data" / "webhooks.json"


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


def get_places() -> list[dict[str, str]]:
    """Return configured place definitions (defaulting to [{'slug': 'home', 'label': 'Home'}])."""
    try:
        cfg = _load_file_config()
    except RuntimeError:
        return [{"slug": "home", "label": "Home"}]
    raw_places = cfg.get("places")
    if not isinstance(raw_places, list) or not raw_places:
        return [{"slug": "home", "label": "Home"}]
    seen: set[str] = set()
    out: list[dict[str, str]] = []
    for item in raw_places:
        if isinstance(item, str):
            label = item.strip()
            raw_slug = label
        elif isinstance(item, dict):
            raw_slug = str(item.get("slug") or item.get("name") or item.get("label") or "").strip()
            label = str(item.get("label") or item.get("name") or raw_slug).strip()
        else:
            continue
        slug = "".join(ch if ch.isalnum() else "-" for ch in raw_slug.lower())
        while "--" in slug:
            slug = slug.replace("--", "-")
        slug = slug.strip("-")
        if not slug or slug in ("any", "anywhere", "inherit") or slug in seen:
            continue
        seen.add(slug)
        out.append({"slug": slug, "label": label or slug.replace("-", " ").title()})
    return out or [{"slug": "home", "label": "Home"}]


FEATURE_NAMES: tuple[str, ...] = ("agent", "gmail", "presence", "push")


def get_features() -> dict[str, bool]:
    """Return resolved optional feature flags (`agent`, `gmail`, `presence`, `push`).

    Auto-detects each feature from local configuration/binaries and applies any
    explicit boolean overrides from ``household_config.json["features"]``.
    """
    data_dir = get_project_root() / "data"
    raw = _load_file_config()

    openclaw_bin = os.environ.get("OPENCLAW_BIN", "openclaw")
    gmail_configured = (data_dir / "gmail_credentials.json").exists() or any(
        data_dir.glob("gmail_token*.json")
    )
    raw_places = raw.get("places")
    has_explicit_places = isinstance(raw_places, list) and len(raw_places) > 0
    presence_configured = (data_dir / "webhooks.json").exists() or has_explicit_places
    push_configured = (data_dir / "vapid_keys.json").exists()

    detected: dict[str, bool] = {
        "agent": bool(shutil.which(openclaw_bin)),
        "gmail": gmail_configured,
        "presence": presence_configured,
        "push": push_configured,
    }

    overrides = raw.get("features")
    if isinstance(overrides, dict):
        for name in FEATURE_NAMES:
            if isinstance(overrides.get(name), bool):
                detected[name] = overrides[name]

    return detected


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
        "places": get_places(),
        "features": get_features(),
    }


def get_export_dir() -> Path:
    """Return the default directory for Markdown exports."""
    env_export = os.environ.get("HOUSEHOLD_EXPORT_DIR")
    if env_export:
        return Path(env_export).expanduser().resolve()
    return get_project_root() / "exports"


def bootstrap_config_from_env() -> bool:
    """Create ``data/household_config.json`` from ``HOUSEHOLD_MEMBERS`` if no config exists yet.

    Intended for zero-friction container startup (e.g. ``HOUSEHOLD_MEMBERS=Alice,Bob``).
    Never overwrites an existing config file. Returns True if a new config file was written.
    """
    path = get_config_path()
    if path.exists():
        return False
    raw_members = os.environ.get("HOUSEHOLD_MEMBERS", "").strip()
    if not raw_members:
        return False
    seen: set[str] = set()
    members: list[str] = []
    for part in raw_members.split(","):
        name = part.strip()
        if not name or name.lower() == SHARED_SCOPE.lower():
            continue
        low = name.lower()
        if low not in seen:
            seen.add(low)
            members.append(name)
    if not members:
        return False
    raw_admin = os.environ.get("HOUSEHOLD_ADMIN", "").strip()
    admin = members[0]
    if raw_admin:
        for m in members:
            if m.lower() == raw_admin.lower():
                admin = m
                break
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {"members": members, "admin": admin}
    path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    return True

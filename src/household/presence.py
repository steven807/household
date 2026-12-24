"""Generic place-based member presence tracking and Geofency webhook helpers.

Webhook tokens are stored as SHA-256 hex digests in a separate secret file
(``data/webhooks.json``, mode ``0600``) so ``data/household_config.json`` and
``GET /api/config`` never expose credentials. GPS coordinates and raw network
identifiers sent by Geofency are discarded immediately and never persisted.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping

from household.config import get_members, get_webhooks_path, resolve_member, write_private_file
from household.db import connect, init_db

_WEBHOOKS_CACHE: dict[Path, tuple[tuple[int, int, int], dict[str, Any]]] = {}

_NON_SLUG_RE = re.compile(r"[^a-z0-9]+")
_TRUTHY_TEST_VALUES = {"1", "true", "yes", "test"}


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def generate_webhook_token() -> str:
    """Generate a high-entropy URL-safe webhook bearer token (256 bits)."""
    return secrets.token_urlsafe(32)


def normalize_place_slug(raw: str | None) -> str:
    """Normalize a place name (e.g. 'Home', 'My Office') to a lowercase slug."""
    if raw is None:
        raise ValueError("Place name is required.")
    slug = _NON_SLUG_RE.sub("-", str(raw).strip().lower()).strip("-")
    if not slug:
        raise ValueError("Place name must contain letters or digits.")
    if len(slug) > 64:
        slug = slug[:64].rstrip("-")
    return slug


def normalize_project_place(raw: str | None) -> str | None:
    """Normalize a project's default place (None for anywhere, else a place slug)."""
    if raw is None:
        return None
    s = str(raw).strip().lower()
    if not s or s in ("any", "anywhere", "none"):
        return None
    slug = normalize_place_slug(s)
    if slug in ("any", "anywhere", "inherit", "none"):
        return None
    return slug


def normalize_task_place(raw: str | None) -> str:
    """Normalize a task's place setting ('inherit', 'any', or a place slug)."""
    if raw is None:
        return "inherit"
    s = str(raw).strip().lower()
    if not s or s == "inherit":
        return "inherit"
    if s in ("any", "anywhere", "none"):
        return "any"
    slug = normalize_place_slug(s)
    if slug == "inherit":
        return "inherit"
    if slug in ("any", "anywhere", "none"):
        return "any"
    return slug


def resolve_effective_place(
    task_place: str,
    project_place: str | None,
    *,
    has_project: bool,
) -> str | None:
    """Resolve a task's effective required place slug (or None if doable anywhere)."""
    norm_task = normalize_task_place(task_place)
    if norm_task == "any":
        return None
    if norm_task == "inherit":
        return normalize_project_place(project_place) if has_project else None
    return norm_task


def _write_webhooks_file(path: Path, data: dict[str, Any]) -> None:
    write_private_file(path, json.dumps(data, indent=2) + "\n")
    _WEBHOOKS_CACHE.pop(path.resolve(), None)


def load_webhooks_config(path: Path | None = None) -> dict[str, Any]:
    """Load data/webhooks.json if present (cached by file signature). Returns {} if missing."""
    resolved = (path or get_webhooks_path()).resolve()
    try:
        st = resolved.stat()
    except FileNotFoundError:
        _WEBHOOKS_CACHE.pop(resolved, None)
        return {}
    except OSError:
        return {}
    sig = (st.st_mtime_ns, st.st_size, st.st_ino)
    cached = _WEBHOOKS_CACHE.get(resolved)
    if cached is not None and cached[0] == sig:
        return dict(cached[1])
    try:
        raw = json.loads(resolved.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        return {}
    if not isinstance(raw, dict):
        return {}
    _WEBHOOKS_CACHE[resolved] = (sig, raw)
    return dict(raw)


def set_geofency_token(
    member: str,
    *,
    token: str | None = None,
    path: Path | None = None,
) -> tuple[dict[str, Any], str]:
    """Set or rotate a member's Geofency webhook token. Returns (status, plaintext_token)."""
    canonical = resolve_member(member)
    if canonical is None:
        valid = ", ".join(get_members())
        raise ValueError(f"Unknown household member {member!r}. Valid members: {valid}")
    plain = (token or "").strip() or generate_webhook_token()
    if len(plain) < 16:
        raise ValueError("Webhook token must be at least 16 characters long.")
    resolved = path or get_webhooks_path()
    data = dict(load_webhooks_config(resolved))
    geofency_map = data.get("geofency")
    if not isinstance(geofency_map, dict):
        geofency_map = {}
    else:
        geofency_map = dict(geofency_map)
    geofency_map[canonical] = {
        "token_sha256": _hash_token(plain),
        "updated_at": _utc_now_iso(),
    }
    data["geofency"] = geofency_map
    _write_webhooks_file(resolved, data)
    return (get_geofency_status(resolved), plain)


def revoke_geofency_token(member: str, *, path: Path | None = None) -> bool:
    """Revoke a member's Geofency webhook token. Returns True if a token was removed."""
    resolved = path or get_webhooks_path()
    data = dict(load_webhooks_config(resolved))
    geofency_map = data.get("geofency")
    if not isinstance(geofency_map, dict):
        return False
    canonical = resolve_member(member) or member.strip()
    removed = False
    new_map: dict[str, Any] = {}
    for key, val in geofency_map.items():
        if key.lower() == canonical.lower():
            removed = True
        else:
            new_map[key] = val
    if not removed:
        return False
    data["geofency"] = new_map
    _write_webhooks_file(resolved, data)
    return True


def get_geofency_status(path: Path | None = None) -> dict[str, Any]:
    """Return safe status metadata for configured Geofency webhook tokens (no secrets)."""
    resolved = (path or get_webhooks_path()).resolve()
    data = load_webhooks_config(resolved)
    raw_geofency = data.get("geofency")
    geofency_map: dict[str, Any] = raw_geofency if isinstance(raw_geofency, dict) else {}
    members_status: dict[str, dict[str, Any]] = {}
    configured_lookup = {str(k).lower(): v for k, v in geofency_map.items() if isinstance(v, dict)}
    for m in get_members():
        entry = configured_lookup.get(m.lower())
        has_hash = bool(entry and entry.get("token_sha256"))
        members_status[m] = {
            "configured": has_hash,
            "updated_at": entry.get("updated_at") if has_hash and entry else None,
        }
    return {
        "path": str(resolved),
        "members": members_status,
    }


def verify_geofency_token(token: str | None, *, path: Path | None = None) -> str | None:
    """Verify a plaintext token against configured member digests. Returns canonical member or None."""
    if not token or not isinstance(token, str):
        return None
    stripped = token.strip()
    if not stripped:
        return None
    data = load_webhooks_config(path)
    geofency_map = data.get("geofency")
    if not isinstance(geofency_map, dict) or not geofency_map:
        return None
    candidate_digest = _hash_token(stripped)
    matched: str | None = None
    # Iterate all entries without early exit to avoid leaking member order via timing.
    for raw_member, entry in geofency_map.items():
        if not isinstance(entry, dict):
            continue
        expected = entry.get("token_sha256")
        if not expected or not isinstance(expected, str):
            continue
        if hmac.compare_digest(candidate_digest, expected):
            resolved = resolve_member(str(raw_member))
            if resolved is not None and matched is None:
                matched = resolved
    return matched


def parse_geofency_event(
    payload: Mapping[str, Any],
    *,
    is_test_query: bool = False,
) -> dict[str, Any]:
    """Parse a Geofency webhook payload while discarding GPS coordinates and device identifiers.

    Accepts classic ``entry`` (``"1"``/``"0"``/``1``/``0``/bool) as well as ``trigger``
    (``"enter"``/``"exit"``/``"test"``). Returns a sanitized dict with keys:
    ``is_test``, ``present`` (bool | None), ``place`` (str | None), ``device_date`` (str | None).
    """
    raw_test = payload.get("test")
    is_test = is_test_query or (
        raw_test is True
        or (isinstance(raw_test, str) and raw_test.strip().lower() in _TRUTHY_TEST_VALUES)
    )

    raw_name = payload.get("name")
    if raw_name is None:
        raw_name = payload.get("location")
    place: str | None = None
    if raw_name is not None and str(raw_name).strip():
        place = normalize_place_slug(str(raw_name))

    raw_date = payload.get("date")
    device_date: str | None = None
    if raw_date is not None and str(raw_date).strip():
        device_date = str(raw_date).strip()[:64]

    raw_trigger = str(payload.get("trigger") or "").strip().lower()
    if raw_trigger == "test":
        is_test = True

    if is_test:
        return {
            "is_test": True,
            "present": None,
            "place": place,
            "device_date": device_date,
        }

    present: bool | None = None
    if "entry" in payload and payload.get("entry") is not None:
        raw_entry = payload.get("entry")
        if isinstance(raw_entry, bool):
            present = raw_entry
        elif isinstance(raw_entry, (int, float)) and raw_entry in (0, 1):
            present = bool(int(raw_entry))
        else:
            s = str(raw_entry).strip().lower()
            if s in ("1", "true", "enter", "entry"):
                present = True
            elif s in ("0", "false", "exit", "leave"):
                present = False
            elif s == "test":
                return {
                    "is_test": True,
                    "present": None,
                    "place": place,
                    "device_date": device_date,
                }
            else:
                raise ValueError(f"Invalid Geofency entry value: {raw_entry!r}")
    elif raw_trigger in ("enter", "entry"):
        present = True
    elif raw_trigger in ("exit", "leave"):
        present = False

    if present is None:
        raise ValueError("Geofency payload must include 'entry' (1/0) or 'trigger' (enter/exit).")
    if place is None:
        raise ValueError("Geofency payload must include a non-empty location 'name'.")

    return {
        "is_test": False,
        "present": present,
        "place": place,
        "device_date": device_date,
    }


def record_presence(
    member: str,
    place: str,
    *,
    present: bool,
    source: str = "geofency",
    device_date: str | None = None,
    db_path: Path | str | None = None,
) -> dict[str, Any]:
    """Upsert a member's presence for a place and append an audit event to activity_log."""
    canonical = resolve_member(member)
    if canonical is None:
        raise ValueError(f"Unknown household member: {member!r}")
    slug = normalize_place_slug(place)
    now = _utc_now_iso()
    present_int = 1 if present else 0
    action = "enter" if present else "exit"
    init_db(db_path)
    conn = connect(db_path)
    try:
        with conn:
            prev = conn.execute(
                "SELECT present FROM member_presence WHERE member = ? AND place = ?",
                (canonical, slug),
            ).fetchone()
            changed = prev is None or int(prev["present"]) != present_int
            conn.execute(
                """
                INSERT INTO member_presence (member, place, present, source, updated_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(member, place) DO UPDATE SET
                    present = excluded.present,
                    source = excluded.source,
                    updated_at = excluded.updated_at
                """,
                (canonical, slug, present_int, source, now),
            )
            note = f"{source.title()} {action}: {slug}" + ("" if changed else " (unchanged)")
            if device_date:
                note = f"{note} (device: {device_date})"
            details: dict[str, Any] = {
                "member": canonical,
                "place": slug,
                "present": bool(present),
                "changed": changed,
                "note": note,
            }
            if device_date:
                details["device_date"] = device_date
            conn.execute(
                "INSERT INTO activity_log (entity_type, entity_id, action, actor, details, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (
                    "presence",
                    f"{canonical}:{slug}",
                    action,
                    source,
                    json.dumps(details, ensure_ascii=False),
                    now,
                ),
            )
    finally:
        conn.close()
    return {
        "member": canonical,
        "place": slug,
        "present": bool(present),
        "source": source,
        "updated_at": now,
        "changed": changed,
    }


def record_presence_test(
    member: str,
    *,
    place: str | None = None,
    source: str = "geofency",
    device_date: str | None = None,
    db_path: Path | str | None = None,
) -> dict[str, Any]:
    """Log a Geofency test ping to activity_log without modifying member_presence."""
    canonical = resolve_member(member)
    if canonical is None:
        raise ValueError(f"Unknown household member: {member!r}")
    slug = normalize_place_slug(place) if place else None
    now = _utc_now_iso()
    note = f"{source.title()} test ping" + (f": {slug}" if slug else "")
    if device_date:
        note = f"{note} (device: {device_date})"
    details: dict[str, Any] = {"member": canonical, "note": note}
    if slug:
        details["place"] = slug
    if device_date:
        details["device_date"] = device_date
    init_db(db_path)
    conn = connect(db_path)
    try:
        with conn:
            conn.execute(
                "INSERT INTO activity_log (entity_type, entity_id, action, actor, details, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (
                    "presence",
                    f"{canonical}:{slug}" if slug else canonical,
                    "test",
                    source,
                    json.dumps(details, ensure_ascii=False),
                    now,
                ),
            )
    finally:
        conn.close()
    return {
        "ok": True,
        "test": True,
        "member": canonical,
        "place": slug,
        "received_at": now,
    }


def set_manual_presence(
    member: str,
    place: str,
    *,
    present: bool,
    expected_updated_at: str | None = None,
    db_path: Path | str | None = None,
) -> dict[str, Any]:
    """Manually override a member's presence for a place with stale-write protection.

    If ``expected_updated_at`` is older than the stored row's ``updated_at`` (e.g. a
    newer Geofency webhook arrived), the stored row is preserved and ``stale=True``
    is returned so stale overrides never clobber fresh webhook events.
    """
    canonical = resolve_member(member)
    if canonical is None:
        valid = ", ".join(get_members())
        raise ValueError(f"Unknown household member {member!r}. Valid members: {valid}")
    slug = normalize_place_slug(place)
    init_db(db_path)
    now = _utc_now_iso()
    present_int = 1 if present else 0
    action = "enter" if present else "exit"
    conn = connect(db_path)
    conn.isolation_level = None
    try:
        conn.execute("BEGIN IMMEDIATE")
        try:
            existing = conn.execute(
                "SELECT member, place, present, source, updated_at FROM member_presence "
                "WHERE member = ? AND place = ?",
                (canonical, slug),
            ).fetchone()
            if (
                expected_updated_at is not None
                and existing is not None
                and str(existing["updated_at"]) > expected_updated_at
            ):
                conn.execute("COMMIT")
                return {
                    "member": str(existing["member"]),
                    "place": str(existing["place"]),
                    "present": bool(existing["present"]),
                    "source": str(existing["source"]),
                    "updated_at": str(existing["updated_at"]),
                    "changed": False,
                    "stale": True,
                }
            changed = existing is None or int(existing["present"]) != present_int
            conn.execute(
                """
                INSERT INTO member_presence (member, place, present, source, updated_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(member, place) DO UPDATE SET
                    present = excluded.present,
                    source = excluded.source,
                    updated_at = excluded.updated_at
                """,
                (canonical, slug, present_int, "manual", now),
            )
            note = f"Manual {action}: {slug}" + ("" if changed else " (unchanged)")
            details: dict[str, Any] = {
                "member": canonical,
                "place": slug,
                "present": bool(present),
                "changed": changed,
                "note": note,
            }
            conn.execute(
                "INSERT INTO activity_log (entity_type, entity_id, action, actor, details, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (
                    "presence",
                    f"{canonical}:{slug}",
                    action,
                    "manual",
                    json.dumps(details, ensure_ascii=False),
                    now,
                ),
            )
            conn.execute("COMMIT")
        except BaseException:
            conn.execute("ROLLBACK")
            raise
    finally:
        conn.close()
    return {
        "member": canonical,
        "place": slug,
        "present": bool(present),
        "source": "manual",
        "updated_at": now,
        "changed": changed,
        "stale": False,
    }


def _redact_url(raw_url: str) -> str:
    """Return scheme://host/path without query parameters, credentials, or fragments."""
    try:
        parsed = urllib.parse.urlsplit(raw_url)
    except Exception:
        return "<invalid-url>"
    host = parsed.hostname or ""
    if parsed.port is not None:
        host = f"{host}:{parsed.port}"
    return f"{parsed.scheme}://{host}{parsed.path}"


def add_geofency_forward(
    member: str,
    url: str,
    *,
    name: str = "hubitat",
    method: str = "POST",
    path: Path | None = None,
) -> dict[str, Any]:
    """Configure (or replace) a webhook forwarding target for a member in data/webhooks.json."""
    canonical = resolve_member(member)
    if canonical is None:
        valid = ", ".join(get_members())
        raise ValueError(f"Unknown household member {member!r}. Valid members: {valid}")
    clean_url = (url or "").strip()
    parsed = urllib.parse.urlsplit(clean_url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("Forward URL must start with http:// or https:// and include a host.")
    clean_name = normalize_place_slug(name)
    clean_method = (method or "POST").strip().upper()
    if clean_method not in ("POST", "GET"):
        raise ValueError("Forward method must be POST or GET.")

    resolved = path or get_webhooks_path()
    data = dict(load_webhooks_config(resolved))
    raw_fwd = data.get("geofency_forward")
    fwd_map: dict[str, Any] = dict(raw_fwd) if isinstance(raw_fwd, dict) else {}
    existing = fwd_map.get(canonical)
    entries: list[dict[str, Any]] = (
        [dict(e) for e in existing if isinstance(e, dict)] if isinstance(existing, list) else []
    )
    entries = [e for e in entries if str(e.get("name") or "").lower() != clean_name.lower()]
    now = _utc_now_iso()
    entries.append(
        {
            "name": clean_name,
            "url": clean_url,
            "method": clean_method,
            "updated_at": now,
        }
    )
    fwd_map[canonical] = entries
    data["geofency_forward"] = fwd_map
    _write_webhooks_file(resolved, data)
    return {
        "member": canonical,
        "name": clean_name,
        "method": clean_method,
        "url_redacted": _redact_url(clean_url),
        "updated_at": now,
    }


def remove_geofency_forward(
    member: str,
    *,
    name: str | None = None,
    path: Path | None = None,
) -> int:
    """Remove forwarding target(s) for a member. Returns count removed."""
    resolved = path or get_webhooks_path()
    data = dict(load_webhooks_config(resolved))
    raw_fwd = data.get("geofency_forward")
    if not isinstance(raw_fwd, dict):
        return 0
    canonical = resolve_member(member) or member.strip()
    target_name = normalize_place_slug(name) if name is not None else None
    removed = 0
    new_map: dict[str, Any] = {}
    for key, val in raw_fwd.items():
        if key.lower() != canonical.lower():
            new_map[key] = val
            continue
        if not isinstance(val, list):
            continue
        kept: list[dict[str, Any]] = []
        for entry in val:
            if not isinstance(entry, dict):
                continue
            if target_name is None or str(entry.get("name") or "").lower() == target_name.lower():
                removed += 1
            else:
                kept.append(entry)
        if kept:
            new_map[key] = kept
    if removed:
        data["geofency_forward"] = new_map
        _write_webhooks_file(resolved, data)
    return removed


def list_geofency_forwards(
    *,
    member: str | None = None,
    path: Path | None = None,
) -> list[dict[str, Any]]:
    """List configured forwarding targets with query parameters/tokens redacted."""
    data = load_webhooks_config(path)
    raw_fwd = data.get("geofency_forward")
    if not isinstance(raw_fwd, dict):
        return []
    want_member = (resolve_member(member) or member.strip()).lower() if member else None
    out: list[dict[str, Any]] = []
    for raw_member, entries in raw_fwd.items():
        if want_member and str(raw_member).lower() != want_member:
            continue
        if not isinstance(entries, list):
            continue
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            out.append(
                {
                    "member": str(raw_member),
                    "name": str(entry.get("name") or "target"),
                    "method": str(entry.get("method") or "POST").upper(),
                    "url_redacted": _redact_url(str(entry.get("url") or "")),
                    "updated_at": entry.get("updated_at"),
                }
            )
    return out


def get_geofency_forward_targets(member: str, *, path: Path | None = None) -> list[dict[str, Any]]:
    """Return raw forwarding target definitions for internal background delivery only."""
    data = load_webhooks_config(path)
    raw_fwd = data.get("geofency_forward")
    if not isinstance(raw_fwd, dict):
        return []
    canonical = resolve_member(member) or member.strip()
    for key, val in raw_fwd.items():
        if key.lower() == canonical.lower() and isinstance(val, list):
            return [e for e in val if isinstance(e, dict) and e.get("url")]
    return []


def forward_geofency_webhook(
    member: str,
    place: str,
    *,
    event_action: str,
    raw_body: bytes,
    content_type: str,
    targets: list[dict[str, Any]],
    db_path: Path | str | None = None,
    timeout: float = 5.0,
) -> list[dict[str, Any]]:
    """Best-effort tee of an incoming Geofency webhook to configured downstream targets.

    Forwards the raw payload strictly in memory (never persisting GPS/token data) and
    logs redacted delivery status to ``activity_log``.
    """
    results: list[dict[str, Any]] = []
    for target in targets:
        name = str(target.get("name") or "target")
        url = str(target.get("url") or "")
        method = str(target.get("method") or "POST").upper()
        redacted = _redact_url(url)
        now = _utc_now_iso()
        ok = False
        status_code: int | None = None
        err_msg = ""
        try:
            headers: dict[str, str] = {"User-Agent": "Household-Webhook-Tee/1.0"}
            req_data: bytes | None = None
            if method == "POST":
                req_data = raw_body
                if content_type:
                    headers["Content-Type"] = content_type
            req = urllib.request.Request(url, data=req_data, headers=headers, method=method)

            class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
                def redirect_request(
                    self,
                    req: Any,
                    fp: Any,
                    code: int,
                    msg: str,
                    headers: Any,
                    newurl: str,
                ) -> None:
                    return None

            opener = urllib.request.build_opener(_NoRedirectHandler())
            with opener.open(req, timeout=timeout) as resp:
                status_code = int(getattr(resp, "status", 200))
                ok = 200 <= status_code < 400
        except urllib.error.HTTPError as exc:
            status_code = int(exc.code)
            err_msg = f"HTTP {exc.code}"
        except Exception as exc:
            # Never leak full URL/query token in exception strings.
            err_msg = type(exc).__name__

        note = (
            f"Tee {name} ({event_action} {place}): HTTP {status_code}"
            if ok
            else f"Tee {name} ({event_action} {place}) failed: {err_msg or f'HTTP {status_code}'}"
        )
        details: dict[str, Any] = {
            "member": member,
            "place": place,
            "target": name,
            "target_url": redacted,
            "event_action": event_action,
            "note": note,
        }
        if status_code is not None:
            details["status"] = status_code
        if err_msg:
            details["error"] = err_msg
        try:
            init_db(db_path)
            conn = connect(db_path)
            try:
                with conn:
                    conn.execute(
                        "INSERT INTO activity_log (entity_type, entity_id, action, actor, details, created_at) "
                        "VALUES (?, ?, ?, ?, ?, ?)",
                        (
                            "presence",
                            f"{member}:{place}",
                            "forward_ok" if ok else "forward_error",
                            f"tee:{name}",
                            json.dumps(details, ensure_ascii=False),
                            now,
                        ),
                    )
            finally:
                conn.close()
        except Exception:
            pass
        results.append({"name": name, "ok": ok, "status": status_code, "error": err_msg})
    return results


def list_presence(
    *,
    member: str | None = None,
    place: str | None = None,
    db_path: Path | str | None = None,
) -> list[dict[str, Any]]:
    """List current presence records ordered by member and place."""
    init_db(db_path)
    clauses: list[str] = []
    params: list[Any] = []
    if member is not None:
        canonical = resolve_member(member)
        if canonical is None:
            return []
        clauses.append("member = ?")
        params.append(canonical)
    if place is not None:
        clauses.append("place = ?")
        params.append(normalize_place_slug(place))
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    conn = connect(db_path)
    try:
        rows = conn.execute(
            f"SELECT member, place, present, source, updated_at FROM member_presence {where} "
            "ORDER BY member, place",
            params,
        ).fetchall()
    finally:
        conn.close()
    return [
        {
            "member": str(r["member"]),
            "place": str(r["place"]),
            "present": bool(r["present"]),
            "source": str(r["source"]),
            "updated_at": str(r["updated_at"]),
        }
        for r in rows
    ]
